/* Khóa học C++ cùng Thầy Sinh — single-page app (no build step).
   Server-side JSON store is the source of truth. Firebase (client SDK) is
   only a best-effort mirror for progress: init is in try/catch and every
   Firebase call is guarded, so the app works fully offline / without it. */
'use strict';

/* ---------------------------------------------------------------- Firebase */
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBHg6XQ2XPv9D-HeWp9NMfe-3IInOG8CgM',
  authDomain: 'khoa-hoc-cpp-thay-sinh.firebaseapp.com',
  projectId: 'khoa-hoc-cpp-thay-sinh',
  storageBucket: 'khoa-hoc-cpp-thay-sinh.firebasestorage.app',
  messagingSenderId: '432443425603',
  appId: '1:432443425603:web:f85f619b5d68d5858965f6',
};
let firebaseOn = false;
let firestoreDb = null;
try {
  if (typeof firebase !== 'undefined' && firebase.initializeApp) {
    firebase.initializeApp(FIREBASE_CONFIG);
    if (firebase.firestore) {
      firestoreDb = firebase.firestore();
      firebaseOn = true;
    }
  }
} catch (e) {
  console.warn('Firebase init failed (app keeps working on server store):', e);
  firebaseOn = false;
}
function mirrorProgressToFirebase(username, progress) {
  if (!firebaseOn || !firestoreDb) return;
  try {
    firestoreDb.collection('progress').doc(username).set({
      progress,
      updatedAt: new Date().toISOString(),
    }, { merge: true }).catch((e) => console.warn('Firestore mirror failed (ignored):', e));
  } catch (e) {
    console.warn('Firestore mirror failed (ignored):', e);
  }
}

/* ---------------------------------------------------------------- State */
const state = {
  token: localStorage.getItem('cpp_token') || null,
  username: localStorage.getItem('cpp_username') || null,
  role: localStorage.getItem('cpp_role') || null,
  displayName: localStorage.getItem('cpp_display') || null,
  lessons: [],       // lesson summaries
  progress: {},      // {lessonId: {quizScore, quizTotal, passed}}
  currentLesson: null,
  narrationIdx: 0,
  quiz: null,        // shuffled quiz state
  bulkAccounts: [],
  autoplayTimer: null,   // lesson narration auto-advance timer
  autoplayOn: false,
  practiceById: {},      // {problemId: problem incl. solution}
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Lý thuyết trong data là một đoạn dài; tách thành từng ý riêng cho dễ đọc:
// mỗi câu một dòng, thuật ngữ đầu câu in đậm dạng mã, phần "N mẫu ứng dụng:
// (1)... (2)..." tách thành danh sách có số thứ tự thật thay vì ghi (1) (2)
// inline trong đoạn văn.
function termHtml(sentence) {
  const i = sentence.indexOf(':');
  if (i > 0 && i <= 45) return '<code>' + esc(sentence.slice(0, i)) + '</code>' + esc(sentence.slice(i));
  // Không có dấu ":" thì vẫn tô dạng mã cho thuật ngữ đầu câu nếu nó là mã,
  // ví dụ "find(key) trả iterator..." -> find(key) hiện dạng mã.
  const first = sentence.split(/\s+/, 1)[0] || '';
  if (/[(\[<]/.test(first) || first.includes('::')) return '<code>' + esc(first) + '</code>' + esc(sentence.slice(first.length));
  return esc(sentence);
}
function renderTheory(theory) {
  if (!theory) return '';
  const sentences = String(theory).split(/(?<=\.)\s+(?=[A-ZÀ-Ỹa-z0-9\(\[])/).map((s) => s.trim()).filter(Boolean);
  const items = [];
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    // "(N)" chỉ tính là số thứ tự mẫu khi đứng đầu câu hoặc sau khoảng trắng/dấu ":"
    // — "O(1)" trong "trung bình O(1)" không phải số thứ tự.
    const m = s.match(/(?:^|[\s:])\(\d+\)/);
    if (m) {
      const at = m.index + m[0].indexOf('(');
      // Khối "N mẫu ứng dụng: (1)... (2)...": phần trước "(1)" là lời dẫn,
      // mỗi "(N)" tiếp theo là một mẫu, kể cả khi nó nằm ở câu sau.
      const intro = s.slice(0, at).trim();
      const pats = [s.slice(at).replace(/^\(\d+\)\s*/, '').trim()];
      while (i + 1 < sentences.length && /^\(\d+\)\s*/.test(sentences[i + 1])) {
        i++;
        pats.push(sentences[i].replace(/^\(\d+\)\s*/, '').trim());
      }
      items.push('<li>' + termHtml(intro) + '<ol class="patterns">' + pats.map((p) => '<li>' + termHtml(p) + '</li>').join('') + '</ol></li>');
    } else {
      items.push('<li>' + termHtml(s) + '</li>');
    }
  }
  return '<ul class="theory-list">' + items.join('') + '</ul>';
}

function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  return fetch(path, { ...opts, headers }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && state.token) {
      // Session expired (e.g. server redeployed): clear login and ask to log in again.
      state.token = state.username = state.role = state.displayName = null;
      localStorage.removeItem('cpp_token');
      localStorage.removeItem('cpp_username');
      localStorage.removeItem('cpp_role');
      localStorage.removeItem('cpp_display');
      refreshAuthUI();
      throw new Error('Phiên đăng nhập đã hết hạn — vui lòng đăng nhập lại rồi thử đổi mật khẩu.');
    }
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    return data;
  });
}

/* ---------------------------------------------------------------- Views */
const VIEWS = ['home', 'course', 'lesson', 'contact', 'teacher', 'auth'];
function showView(name) {
  if (name !== 'lesson') { stopAutoplay(); stopLessonBlink(); }
  for (const v of VIEWS) {
    const el = $('view-' + v);
    if (el) el.hidden = v !== name;
  }
  if (name === 'course') renderCourse();
  // Cảnh demo trang chủ: rời trang chủ thì dừng vòng lặp, quay lại chạy tiếp.
  if (window.__demoSceneCtl) {
    if (name === 'home') window.__demoSceneCtl.start();
    else window.__demoSceneCtl.stop();
  }
  // Hoạt cảnh Liên hệ: chỉ chạy khi đang ở trang Liên hệ.
  if (window.__contactSceneCtl) {
    if (name === 'contact') window.__contactSceneCtl.start();
    else window.__contactSceneCtl.stop();
  }
  window.scrollTo(0, 0);
}
document.querySelectorAll('[data-view]').forEach((b) => {
  b.addEventListener('click', () => showView(b.dataset.view));
});
$('brandHome').addEventListener('click', () => showView('home'));
$('startBtn').addEventListener('click', () => {
  if (!state.token) showView('auth');
  else showView('course');
});

/* ---------------------------------------------------------------- Auth UI */
function refreshAuthUI() {
  const logged = !!state.token;
  $('loginBtn').hidden = logged;
  $('logoutBtn').hidden = !logged;
  $('userBox').hidden = !logged;
  $('teacherNavBtn').hidden = !(logged && state.role === 'teacher');
  if (logged) {
    $('userBox').textContent = `👋 ${state.displayName || state.username} (${state.role === 'teacher' ? 'Giáo viên' : 'Học sinh'})`;
    $('homeLoginHint').textContent = 'Bạn đã đăng nhập. Chúc bạn học tốt!';
  } else {
    $('homeLoginHint').textContent = 'Bạn cần đăng nhập mới học được. Học sinh dùng tài khoản do giáo viên cấp.';
  }
}
$('loginBtn').addEventListener('click', () => showView('auth'));
$('logoutBtn').addEventListener('click', () => {
  state.token = state.username = state.role = state.displayName = null;
  state.progress = {};
  localStorage.removeItem('cpp_token');
  localStorage.removeItem('cpp_username');
  localStorage.removeItem('cpp_role');
  localStorage.removeItem('cpp_display');
  refreshAuthUI();
  showView('home');
});
$('doLoginBtn').addEventListener('click', async () => {
  const username = $('authUser').value.trim();
  const password = $('authPass').value;
  $('authMsg').textContent = '';
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    state.token = data.token;
    state.username = data.username;
    state.role = data.role;
    state.displayName = data.displayName;
    localStorage.setItem('cpp_token', data.token);
    localStorage.setItem('cpp_username', data.username);
    localStorage.setItem('cpp_role', data.role);
    localStorage.setItem('cpp_display', data.displayName);
    refreshAuthUI();
    setAuthTeacher('wave', 'Chào mừng em trở lại lớp học!');
    await loadProgress();
    await loadLessons();
    showView('course');
  } catch (e) {
    $('authMsg').textContent = 'Đăng nhập thất bại: ' + e.message;
    setAuthTeacher('shake', 'Hình như sai rồi, em kiểm tra lại tên đăng nhập và mật khẩu nhé!');
  }
});

/* ---------------------------------------------------------------- Interactive login teacher */
const AUTH_BUBBLES = {
  idle: 'Chào em! Đăng nhập để vào lớp học C++ nhé!',
  user: 'Nhập tên đăng nhập Thầy đã cấp nhé!',
  pass: 'Nhập mật khẩu nào, Thầy không nhìn đâu!',
  wave: 'Chào mừng em trở lại lớp học!',
  shake: 'Hình như sai rồi, em kiểm tra lại tên đăng nhập và mật khẩu nhé!',
};
function setAuthTeacher(state, bubble) {
  const wrap = $('authTeacherWrap');
  const img = document.querySelector('.auth-teacher');
  const bub = $('authBubble');
  if (!wrap || !img || !bub) return;
  wrap.classList.remove('lean-user', 'lean-pass', 'shake');
  img.classList.remove('typing');
  void wrap.offsetWidth; // restart the shake animation if it runs again
  if (state === 'user') wrap.classList.add('lean-user');
  if (state === 'pass') wrap.classList.add('lean-pass');
  if (state === 'shake') wrap.classList.add('shake');
  // 'wave' needs no extra class: the image already waves gently by default.
  bub.textContent = bubble || AUTH_BUBBLES[state] || AUTH_BUBBLES.idle;
}
$('authUser').addEventListener('focus', () => setAuthTeacher('user'));
$('authPass').addEventListener('focus', () => setAuthTeacher('pass'));
$('authUser').addEventListener('blur', () => { if (document.activeElement !== $('authPass')) setAuthTeacher('idle'); });
$('authPass').addEventListener('blur', () => { if (document.activeElement !== $('authUser')) setAuthTeacher('idle'); });
$('authUser').addEventListener('input', () => { document.querySelector('.auth-teacher').classList.add('typing'); });
$('authPass').addEventListener('input', () => { document.querySelector('.auth-teacher').classList.add('typing'); });
$('authUser').addEventListener('blur', () => { document.querySelector('.auth-teacher').classList.remove('typing'); });
$('authPass').addEventListener('blur', () => { document.querySelector('.auth-teacher').classList.remove('typing'); });

/* ---------------------------------------------------------------- Password recovery */
let resetToken = null;
let recoveryEmail = 'lopttgdtxtn@gmail.com';
async function loadRecoveryEmail() {
  try {
    const data = await api('/api/auth/recovery-email');
    if (data.email) recoveryEmail = data.email; // kept in memory only, never shown on the page
  } catch (_) { /* keep the default address */ }
}
$('forgotToggleBtn').addEventListener('click', () => {
  $('forgotBox').hidden = !$('forgotBox').hidden;
});
$('forgotBtn').addEventListener('click', async () => {
  const username = $('forgotUser').value.trim();
  $('forgotMsg').innerHTML = '';
  if (!username) { $('forgotMsg').textContent = 'Nhập tên đăng nhập cần đặt lại mật khẩu.'; return; }
  $('forgotMsg').textContent = 'Đang tạo liên kết đặt lại…';
  try {
    const data = await api('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ username }),
    });
    if (!data.resetUrl) {
      $('forgotMsg').textContent = 'Nếu tài khoản tồn tại, liên kết đặt lại đã được tạo.';
      return;
    }
    // Rebuild the link on the current origin. The server may return an
    // http:// URL (it sits behind a proxy); opening that from this https
    // page forces a full navigation + redirect to https and the #reset=
    // fragment is dropped, so the reset form never shows. A same-origin
    // link only changes the hash, and the hashchange handler opens the
    // form immediately in this tab.
    const tokenMatch = String(data.resetUrl).match(/#reset=([A-Za-z0-9]+)/);
    const resetLink = tokenMatch ? location.origin + '/#reset=' + tokenMatch[1] : data.resetUrl;
    const mailto = 'mailto:' + encodeURIComponent(recoveryEmail)
      + '?subject=' + encodeURIComponent('Khôi phục mật khẩu khóa học C++ — ' + username)
      + '&body=' + encodeURIComponent('Liên kết đặt lại mật khẩu cho ' + username + ' (dùng 1 lần, hết hạn sau 30 phút):\n' + resetLink);
    $('forgotMsg').innerHTML = '<p>✅ Liên kết đặt lại đã tạo (dùng 1 lần, hết hạn sau 30 phút):</p>'
      + '<p><a href="' + esc(resetLink) + '">' + esc(resetLink) + '</a></p>'
      + '<p><a class="btn" href="' + mailto + '">Gửi liên kết này tới email khôi phục</a></p>'
      + '<p class="muted">Bạn bấm nút trên để gửi liên kết qua ứng dụng mail của mình, hoặc mở thẳng liên kết và đặt mật khẩu mới ngay.</p>';
  } catch (e) {
    $('forgotMsg').textContent = 'Thất bại: ' + e.message;
  }
});
$('resetBtn').addEventListener('click', async () => {
  const p1 = $('resetNewPass').value;
  const p2 = $('resetNewPass2').value;
  $('resetMsg').textContent = '';
  if (p1.length < 6) { $('resetMsg').textContent = 'Mật khẩu mới phải có tối thiểu 6 ký tự.'; return; }
  if (p1 !== p2) { $('resetMsg').textContent = 'Hai mật khẩu mới không khớp.'; return; }
  if (!resetToken) { $('resetMsg').textContent = 'Liên kết đặt lại không hợp lệ. Hãy yêu cầu liên kết mới.'; return; }
  try {
    const data = await api('/api/auth/reset-password-with-token', {
      method: 'POST',
      body: JSON.stringify({ token: resetToken, newPassword: p1 }),
    });
    $('resetMsg').textContent = '✅ Đã đặt lại mật khẩu cho ' + data.username + '. Đăng nhập lại bằng mật khẩu mới nhé.';
    resetToken = null;
    history.replaceState(null, '', location.pathname);
  } catch (e) {
    const msg = String(e.message || '');
    if (/expired/i.test(msg)) {
      $('resetMsg').textContent = 'Liên kết đặt lại đã hết hạn (30 phút). Hãy bấm "Quên mật khẩu?" để lấy liên kết mới.';
    } else if (/invalid|already used/i.test(msg)) {
      $('resetMsg').textContent = 'Liên kết đặt lại không hợp lệ hoặc đã được dùng rồi. Hãy bấm "Quên mật khẩu?" để lấy liên kết mới.';
    } else if (/at least 6/i.test(msg)) {
      $('resetMsg').textContent = 'Mật khẩu mới phải có tối thiểu 6 ký tự.';
    } else {
      $('resetMsg').textContent = 'Thất bại: ' + msg;
    }
  }
});
// A reset link looks like /#reset=<token>: show the reset form immediately.
// This must run both on first load AND on hashchange, because opening the
// link from the forgot-password message in the same tab only changes the
// hash without reloading the page (the original bug: nothing appeared).
function checkResetHash() {
  const m = (location.hash || '').match(/^#reset=([A-Za-z0-9]+)$/);
  if (!m) return;
  resetToken = m[1];
  $('resetMsg').textContent = '';
  $('resetBox').hidden = false;
  showView('auth');
  const box = $('resetBox');
  if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const first = $('resetNewPass');
  if (first) setTimeout(() => first.focus(), 60);
}
window.addEventListener('hashchange', checkResetHash);
loadRecoveryEmail();
checkResetHash();

/* ---------------------------------------------------------------- Data */
async function loadLessons() {
  try {
    state.lessons = await api('/api/lessons');
  } catch (e) {
    state.lessons = [];
    console.warn('Cannot load lessons:', e);
  }
}
async function loadProgress() {
  try {
    const data = await api('/api/progress');
    state.progress = data.progress || {};
  } catch (e) {
    state.progress = {};
  }
}
async function saveProgress() {
  try {
    await api('/api/progress', { method: 'POST', body: JSON.stringify({ progress: state.progress }) });
  } catch (e) {
    console.warn('Save progress failed:', e);
  }
  if (state.username) mirrorProgressToFirebase(state.username, state.progress);
}

function isUnlocked(lessonId) {
  if (lessonId === 1) return true;
  const prev = state.progress[String(lessonId - 1)] || state.progress[lessonId - 1];
  return !!(prev && prev.passed);
}

/* ---------------------------------------------------------------- Home demo scene
   Cảnh demo faux-UI thay khối hero cũ: vòng 12,5 giây, con trỏ thao tác
   như học sinh thật ở Bài 15 Map và Pair, chạy bằng requestAnimationFrame
   nội bộ + dự phòng CSS (.demo-scene.css-anim), không phụ thuộc CDN.
   Chạm vào cảnh để xem lại từ đầu; máy bật giảm chuyển động thì hiện
   khung poster tĩnh kèm nút "Xem demo". Thầy Sinh chớp mắt thật bằng
   hai ảnh chồng khít (teacher-smile.png dưới, teacher-blink.png trên,
   nạp sẵn từ đầu), chỉ bật/tắt opacity của ảnh trên. */
(function(){
  "use strict";
  /* Bộ máy hoạt cảnh nội bộ (requestAnimationFrame), không phụ thuộc
     thư viện ngoài/CDN: trang tự chạy ngay khi mở, chạm vào là chạy
     lại từ đầu. Lớp CSS css-anim chỉ là dự phòng nếu JS bị chặn. */
  var scene=document.getElementById("demoScene");
  if(!scene) return;
  var
      banner=document.getElementById("dsBanner"),
      practice=document.getElementById("dsPractice"),
      codeEl=document.getElementById("dsCode"),
      caret=document.getElementById("dsCaret"),
      cursor=document.getElementById("dsCursor"),
      ripple=document.getElementById("dsRipple"),
      result=document.getElementById("dsResult"),
      bubble=document.getElementById("dsBubble"),
      btnGrade=document.getElementById("dsBtnGrade"),
      btnSolution=document.getElementById("dsBtnSolution"),
      editor=document.getElementById("dsEditor"),
      dialogue=document.getElementById("dsDialogue"),
      teacher=document.getElementById("dsTeacher"),
      teacherBlink=document.getElementById("dsTeacherBlink"),
      progressFill=document.getElementById("dsProgressFill"),
      hint=document.getElementById("dsHint"),
      playBtn=document.getElementById("dsPlayBtn"),
      testRows=Array.prototype.slice.call(scene.querySelectorAll(".ds-test-row")),
      chips=Array.prototype.slice.call(scene.querySelectorAll("[data-chip]"))
        .map(function(el,i){
          return {el:el, rot:[-4,3,-3][i]||0, delay:1.25+i*.15, period:2*(1.9+i*.35)};
        });

  var LOOP=12.5; /* giây, một vòng demo */

  /* Mã mẫu theo token để tô sáng cú pháp trong lúc gõ */
  var TOKENS=[
    ["map","kw"],["<",""],["int","kw"],[", ",""],["int","kw"],["> cnt;",""],["\n",""],
    ["for","kw"],[" (",""],["int","kw"],[" x : a) cnt[x]++;",""],["\n",""],
    ["cout","fn"],[" << cnt.",""],["size","fn"],["();",""]
  ];
  var TOTAL=TOKENS.reduce(function(s,t){return s+t[0].length;},0);
  var lastChars=-1;
  function renderCode(chars){
    chars=Math.max(0,Math.min(TOTAL,Math.round(chars)));
    if(chars===lastChars) return;
    lastChars=chars;
    var html="", left=chars;
    for(var i=0;i<TOKENS.length && left>0;i++){
      var text=TOKENS[i][0], take=text.slice(0,left);
      left-=take.length;
      var esc=take.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/\n/g,"<br>");
      html+=TOKENS[i][1]?'<span class="'+TOKENS[i][1]+'">'+esc+"</span>":esc;
    }
    codeEl.innerHTML=html;
  }

  /* --- tiện ích nội suy --- */
  function clamp01(v){return v<0?0:v>1?1:v;}
  function seg(t,a,b){return clamp01((t-a)/(b-a));}
  function lerp(a,b,k){return a+(b-a)*k;}
  function easeInOut(k){return k<.5?2*k*k:1-Math.pow(-2*k+2,2)/2;}
  function easeOut(k){return 1-Math.pow(1-k,3);}
  function easeIn(k){return k*k*k;}
  function backOut(k,s){var u=k-1;return 1+(s+1)*u*u*u+s*u*u;}

  /* Tâm các phần tử (tọa độ trong scene), đo khi không có transform
     hiện cảnh để con trỏ bám đúng nút thật ở mọi kích thước màn hình. */
  var P=null;
  function center(el,fx,fy){
    var s=scene.getBoundingClientRect(), r=el.getBoundingClientRect();
    return {x:r.left-s.left+r.width*(fx==null?.5:fx),
            y:r.top-s.top+r.height*(fy==null?.5:fy)};
  }
  function measure(){
    var keep=[banner,practice,dialogue].map(function(el){return el.style.transform;});
    [banner,practice,dialogue].forEach(function(el){el.style.transform="none";});
    P={home:center(dialogue,.62,.45), edit:center(editor,.42,.55),
       grade:center(btnGrade), sol:center(btnSolution)};
    [banner,practice,dialogue].forEach(function(el,i){el.style.transform=keep[i];});
  }

  function move(t,a,b,from,to,ease){
    var k=(ease||easeInOut)(seg(t,a,b));
    return {x:lerp(from.x,to.x,k), y:lerp(from.y,to.y,k)};
  }
  function bob(t,a,b){ /* nhún nhẹ 5px trong khoảng a..b */
    return (t>a&&t<b)?-5*Math.sin(Math.PI*(t-a)/(b-a)):0;
  }
  function clickScale(t,start,depth){
    var k=seg(t,start,start+.22);
    return (t>=start&&t<=start+.22)?1-depth*Math.sin(Math.PI*k):1;
  }

  /* Vẽ một khung của vòng lặp tại thời điểm t (0..12,5s).
     Khung đầu = khung cuối = poster kể trọn câu chuyện nên nối vòng
     không giật: mã đầy đủ, thẻ Đúng hết 3/3 test hiện, Xem lời giải
     đã mở khóa, bong bóng sao hiện, tiến trình 100%, con trỏ ở nút
     Xem lời giải. */
  function renderLoop(t){
    /* mã gõ/xóa dần */
    var chars;
    if(t<1) chars=TOTAL;
    else if(t<2.2) chars=TOTAL*(1-easeInOut(seg(t,1,2.2)));
    else if(t<3.75) chars=0;
    else if(t<6.75) chars=TOTAL*seg(t,3.75,6.75);
    else chars=TOTAL;
    renderCode(chars);

    /* thanh tiến trình hộp thoại */
    var pw;
    if(t<1) pw=100;
    else if(t<2.2) pw=lerp(100,38,easeInOut(seg(t,1,2.2)));
    else if(t<8.45) pw=38;
    else if(t<9.25) pw=lerp(38,100,easeOut(seg(t,8.45,9.25)));
    else pw=100;
    progressFill.style.width=pw+"%";

    /* thẻ kết quả: rút đi khi tua lại, bật ra sau cú bấm Chấm bài */
    var ro,ry,rs;
    if(t<.9){ro=1;ry=0;rs=1;}
    else if(t<1.45){var k1=easeIn(seg(t,.9,1.45));ro=1-k1;ry=12*k1;rs=1-.05*k1;}
    else if(t<8.15){ro=0;ry=16;rs=.94;}
    else if(t<8.7){var k2=backOut(seg(t,8.15,8.7),1.6);ro=clamp01(seg(t,8.15,8.7)*1.6);ry=16*(1-k2);rs=.94+.06*k2;}
    else{ro=1;ry=0;rs=1;}
    result.style.opacity=ro;
    result.style.transform="translateY("+ry+"px) scale("+rs+")";
    result.style.visibility=ro<=0?"hidden":"visible";

    testRows.forEach(function(row,i){
      var o,x;
      if(t<.9){o=1;x=0;}
      else if(t<1.6){var kk=easeIn(seg(t,.9+i*.07,1.25+i*.07));o=1-kk;x=-12*kk;}
      else if(t<8.4+i*.16){o=0;x=-12;}
      else{var k3=easeOut(seg(t,8.4+i*.16,8.8+i*.16));o=k3;x=-12*(1-k3);}
      row.style.opacity=o;
      row.style.transform="translateX("+x+"px)";
    });

    /* bong bóng sao của Thầy Sinh */
    var bo,bs,br;
    if(t<.9){bo=1;bs=1;br=0;}
    else if(t<1.4){var k4=easeIn(seg(t,.9,1.4));bo=1-k4;bs=1-.6*k4;br=-10*k4;}
    else if(t<9.5){bo=0;bs=.4;br=-10;}
    else if(t<10){var k5=backOut(seg(t,9.5,10),2);bo=clamp01(seg(t,9.5,10)*1.8);bs=.4+.6*k5;br=-10*(1-k5);}
    else{bo=1;bs=1;br=0;}
    bubble.style.opacity=bo;
    bubble.style.transform="scale("+bs+") rotate("+br+"deg)";
    bubble.style.visibility=bo<=0?"hidden":"visible";

    /* nút Xem lời giải khóa/mở khóa + nảy nhẹ khi mở: mở khóa ngay khi
       thẻ Đúng hết 3/3 test hiện xong (8,5s), không chờ con trỏ tới */
    btnSolution.classList.toggle("ds-unlocked", t<1.15||t>=8.5);
    var solScale=(t>=8.5&&t<=8.86)?1+.07*Math.sin(Math.PI*seg(t,8.5,8.86)):1;
    btnSolution.style.transform="scale("+solScale+")";

    /* nút Chấm bài đổi màu khi bị bấm + vòng sóng */
    btnGrade.classList.toggle("ds-pressed", t>=7.62&&t<7.98);
    if(t>=7.64&&t<8.19){
      var rk=seg(t,7.64,8.19);
      ripple.style.opacity=.9*(1-rk);
      ripple.style.transform="translate("+P.grade.x+"px,"+P.grade.y+"px) translate(-50%,-50%) scale("+(.4+2.2*easeOut(rk))+")";
    }else{
      ripple.style.opacity=0;
    }

    /* con trỏ chuột hoạt hình */
    var pos, drift={x:P.edit.x+26,y:P.edit.y+34};
    if(t<.95) pos={x:P.sol.x,y:P.sol.y+bob(t,.05,.85)};
    else if(t<2.7) pos=move(t,.95,2.15,P.sol,P.home);
    else if(t<3.75) pos=move(t,2.7,3.55,P.home,P.edit);
    else if(t<6.85) pos=move(t,3.75,6.75,P.edit,drift,function(k){return k;});
    else if(t<9.6) pos=move(t,6.85,7.6,drift,P.grade);
    else if(t<10.45) pos=move(t,9.6,10.4,P.grade,P.sol);
    else pos={x:P.sol.x,y:P.sol.y+bob(t,10.45,11.25)};
    var cs=clickScale(t,3.57,.18)*clickScale(t,7.62,.22);
    cursor.style.transform="translate("+pos.x+"px,"+pos.y+"px) scale("+cs+")";
  }

  /* Hiện cảnh một lần khi mở trang + nhấp nhô nền của Thầy/chips.
     elapsed tính từ lúc bắt đầu phát, không theo vòng lặp. */
  var entranceDone=false;
  function renderEntrance(elapsed){
    if(!entranceDone){
      var kb=easeOut(seg(elapsed,0,.7));
      banner.style.opacity=kb;
      banner.style.transform="translateX("+(-26*(1-kb))+"px)";
      var kp=easeOut(seg(elapsed,.12,.82));
      practice.style.opacity=kp;
      practice.style.transform="translateY("+(22*(1-kp))+"px)";
      var kd=easeOut(seg(elapsed,.22,.92));
      dialogue.style.opacity=kd;
      dialogue.style.transform="translateY("+(18*(1-kd))+"px)";
      if(elapsed>1.6){
        entranceDone=true;
        [banner,practice,dialogue].forEach(function(el){
          el.style.opacity=""; el.style.transform="";
        });
      }
    }
    var tIn=easeOut(seg(elapsed,0,.9));
    var tFloat=elapsed>1.05?-4*(1-Math.cos(2*Math.PI*(elapsed-1.05)/4.4)):0;
    /* nghiêng đầu rất nhẹ (±0,7 độ), không xoay lộn/co giãn */
    var tTilt=elapsed>1.05?0.7*Math.sin(2*Math.PI*(elapsed-1.05)/5.6):0;
    teacher.style.transform="translateY("+(26*(1-tIn)+tFloat)+"px) rotate("+tTilt+"deg)";
    chips.forEach(function(ch){
      var k=backOut(seg(elapsed,ch.delay-.95,ch.delay-.4),1.8);
      var yIn=-16*(1-k);
      var yFloat=elapsed>ch.delay?-4.5*(1-Math.cos(2*Math.PI*(elapsed-ch.delay)/ch.period)):0;
      ch.el.style.opacity=clamp01(seg(elapsed,ch.delay-.95,ch.delay-.4)*1.6);
      ch.el.style.transform="translateY("+(yIn+yFloat)+"px) rotate("+ch.rot+"deg)";
    });
  }

  var reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var playing=false, startAt=0, entranceAt=0, rafId=null, pausedAt=null;
  var userOptIn=false; /* người xem đã chủ động bấm phát (máy giảm chuyển động) */

  /* --- Thầy Sinh chớp mắt thật: hai ảnh chồng khít, bật/tắt opacity ---
     Ảnh nhắm mắt đã nằm sẵn trong trang chồng đúng khung ảnh cười và
     được nạp trước (preload + decode); chớp mắt chỉ thêm/gỡ class
     ds-eyes-closed để đổi opacity, không đổi src nên không tải/giải mã
     lại, không nháy hình, không mất khung nhắm mắt. Chỉ chớp khi ảnh
     đã tải xong (tải lỗi thì giữ nguyên ảnh cười, không hiện ảnh vỡ).
     Nhịp tự nhiên 2,8–4,2 giây một lần, nhắm 150–220ms, khoảng 18%
     lần chớp đôi (mở ra ~140ms rồi nhắm lại). Chỉ chạy khi cảnh đang
     phát; máy bật giảm chuyển động thì không chớp. */
  var blinkReady=false, blinkTimers=[];
  (function preloadBlink(){
    if(!teacherBlink) return;
    function ready(){ if(teacherBlink.naturalWidth>0) blinkReady=true; }
    if(teacherBlink.complete) ready();
    teacherBlink.addEventListener("load",ready);
    teacherBlink.addEventListener("error",function(){ blinkReady=false; });
    if(teacherBlink.decode) teacherBlink.decode().then(ready).catch(function(){});
  })();
  function setEyesClosed(closed){
    teacher.classList.toggle("ds-eyes-closed", !!closed);
  }
  function blinkLater(fn,ms){ blinkTimers.push(setTimeout(fn,ms)); }
  function stopBlink(){
    blinkTimers.forEach(clearTimeout); blinkTimers=[];
    setEyesClosed(false);
  }
  function scheduleBlink(){
    stopBlink();
    if(!playing || reduced) return;
    blinkLater(function doBlink(){
      if(!playing) return;
      if(blinkReady && !document.hidden){
        var closed=150+Math.random()*60;
        setEyesClosed(true);
        blinkLater(function(){
          setEyesClosed(false);
          if(Math.random()<0.18){ /* thỉnh thoảng chớp hai cái liên tiếp */
            blinkLater(function(){
              if(!playing) return;
              setEyesClosed(true);
              blinkLater(function(){ setEyesClosed(false); },150+Math.random()*40);
            },140);
          }
        },closed);
      }
      blinkLater(doBlink,2800+Math.random()*1400);
    },2800+Math.random()*1400);
  }

  function frame(now){
    if(!playing) return;
    var t=((now-startAt)/1000)%LOOP;
    renderLoop(t);
    renderEntrance((now-entranceAt)/1000);
    rafId=requestAnimationFrame(frame);
  }
  function play(fromStart){
    var now=performance.now();
    if(fromStart||!playing) entranceAt=now;
    startAt=now;
    if(!playing){
      playing=true;
      playBtn.classList.remove("ds-show");
      hint.classList.add("ds-dim");
      rafId=requestAnimationFrame(frame);
      scheduleBlink();
    }
  }
  function poster(){ /* khung tĩnh trọn câu chuyện (giảm chuyển động) */
    stopBlink();
    measure();
    renderLoop(0);
    entranceDone=true;
    renderEntrance(999);
    cursor.style.display="none";
    caret.style.display="none";
  }

  /* JS đã sẵn sàng: gỡ lớp dự phòng CSS, tự điều khiển hoạt cảnh */
  scene.classList.remove("css-anim");
  measure();

  function homeVisible(){
    var home=document.getElementById("view-home");
    return !home || !home.hidden;
  }
  /* showView() gọi hai hàm này: rời trang chủ thì dừng hẳn vòng lặp
     và chớp mắt (không tốn CPU), quay lại thì chạy tiếp đúng nhịp. */
  window.__demoSceneCtl={
    start:function(){
      if(playing) return;
      if(reduced && !userOptIn){ poster(); playBtn.classList.add("ds-show"); return; }
      if(pausedAt!=null && startAt){
        var delta=performance.now()-pausedAt;
        startAt+=delta; entranceAt+=delta; pausedAt=null;
        playing=true;
        rafId=requestAnimationFrame(frame);
        scheduleBlink();
      }else{
        play(true);
      }
    },
    stop:function(){
      if(!playing) return;
      pausedAt=performance.now();
      playing=false;
      if(rafId) cancelAnimationFrame(rafId);
      stopBlink();
    }
  };

  if(!homeVisible()){
    poster(); /* mở thẳng trang khác (vd liên kết đặt lại mật khẩu): đứng yên */
  }else if(reduced){
    /* Máy bật giảm chuyển động: hiện poster + nút phát, người xem
       chủ động bấm mới chạy (chạm vào cảnh cũng chạy). */
    poster();
    playBtn.classList.add("ds-show");
  }else{
    play(true);
    setTimeout(function(){hint.classList.add("ds-dim");},6000);
  }

  /* Chạm/bấm vào cảnh: chạy lại từ đầu ngay, kể cả khi đang ở poster */
  scene.addEventListener("click",function(){
    userOptIn=true;
    cursor.style.display="";
    caret.style.display="";
    play(false);
    startAt=performance.now();
  });
  playBtn.addEventListener("click",function(ev){
    ev.stopPropagation();
    userOptIn=true;
    cursor.style.display="";
    caret.style.display="";
    entranceDone=false;
    play(true);
  });

  scene.addEventListener("keydown",function(ev){
    if(ev.target===scene && (ev.key==="Enter" || ev.key===" ")){
      ev.preventDefault(); scene.click();
    }
  });

  /* Ẩn tab thì dừng đồng hồ, quay lại chạy tiếp đúng nhịp */
  document.addEventListener("visibilitychange",function(){
    if(!playing) return;
    if(document.hidden){
      pausedAt=performance.now();
      if(rafId) cancelAnimationFrame(rafId);
      stopBlink();
    }else if(pausedAt!=null){
      var delta=performance.now()-pausedAt;
      startAt+=delta; entranceAt+=delta; pausedAt=null;
      rafId=requestAnimationFrame(frame);
      scheduleBlink();
    }
  });

  /* Font/ảnh tải xong có thể xê dịch nút: đo lại để con trỏ bám đúng */
  window.addEventListener("load",function(){ measure(); });
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ measure(); });

  var rz=null;
  window.addEventListener("resize",function(){
    clearTimeout(rz);
    rz=setTimeout(function(){
      measure();
      if(!playing&&reduced) poster();
    },180);
  });
})();

/* ---------------------------------------------------------------- Contact scene
   Hoạt cảnh Liên hệ cùng ngôn ngữ cảnh demo trang chủ: nền lớp học mờ,
   Thầy Sinh lớn bên phải chớp mắt thật (hai ảnh chồng khít đổi opacity,
   nhịp 2,8–4,2 giây, nhắm 150–220ms, thỉnh thoảng chớp đôi), nhấp nhô
   nhẹ không xoay lộn, hộp thoại kem lời thoại giới thiệu liên hệ chạy
   theo nhịp 4 câu, thẻ vệ tinh SIGMA SCHOOL/C++/ôn thi HSG-Chuyên Tin,
   cột thẻ bài học bên trái. Chạy bằng requestAnimationFrame nội bộ +
   dự phòng CSS (.contact-scene.css-anim), không thư viện CDN. Chạm để
   xem lại; giảm chuyển động thì khung tĩnh kèm nút "Xem hoạt cảnh". */
(function(){
  "use strict";
  var scene=document.getElementById("contactScene");
  if(!scene) return;
  var teacher=document.getElementById("ctTeacher"),
      teacherBlink=document.getElementById("ctTeacherBlink"),
      banner=document.getElementById("ctBanner"),
      bubble=document.getElementById("ctBubble"),
      dialogue=document.getElementById("ctDialogue"),
      progressFill=document.getElementById("ctProgressFill"),
      hint=document.getElementById("ctHint"),
      playBtn=document.getElementById("ctPlayBtn"),
      lines=Array.prototype.slice.call(scene.querySelectorAll(".ct-line")),
      chips=Array.prototype.slice.call(scene.querySelectorAll("[data-ct-chip]"))
        .map(function(el,i){
          return {el:el, rot:[-4,3,-3][i]||0, delay:1.25+i*.15, period:2*(1.9+i*.35)};
        });

  var LINE_SECONDS=4;                 /* mỗi câu thoại 4 giây */
  var LOOP=LINE_SECONDS*lines.length; /* vòng 16 giây, 4 câu */
  var reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var playing=false, startAt=0, entranceAt=0, rafId=null, pausedAt=null;
  var userOptIn=false, currentLine=-1;

  function clamp01(v){return v<0?0:v>1?1:v;}
  function seg(t,a,b){return clamp01((t-a)/(b-a));}
  function easeOut(k){return 1-Math.pow(1-k,3);}
  function backOut(k,s){var u=k-1;return 1+(s+1)*u*u*u+s*u*u;}

  function showLine(idx){
    if(idx===currentLine) return;
    currentLine=idx;
    lines.forEach(function(el,i){ el.classList.toggle("ct-on", i===idx); });
  }

  /* Vẽ một khung tại thời điểm t trong vòng lặp: câu thoại theo nhịp,
     thanh tiến trình chạy trong câu, Thầy nhấp nhô + nghiêng đầu rất
     nhẹ (±0,7 độ), chip trôi, bong bóng sao nhún khi đổi câu. */
  function renderLoop(t){
    var idx=Math.min(lines.length-1, Math.floor(t/LINE_SECONDS));
    showLine(idx);
    var inLine=(t-idx*LINE_SECONDS)/LINE_SECONDS;
    if(progressFill) progressFill.style.width=(inLine*100)+"%";
    var floatY=-4*(1-Math.cos(2*Math.PI*t/4.4));
    var tilt=0.7*Math.sin(2*Math.PI*t/5.6);
    teacher.style.transform="translateY("+floatY+"px) rotate("+tilt+"deg)";
    chips.forEach(function(ch){
      var yFloat=-4.5*(1-Math.cos(2*Math.PI*(t+ch.delay)/ch.period));
      ch.el.style.transform="translateY("+yFloat+"px) rotate("+ch.rot+"deg)";
    });
    if(bubble){
      var sinceChange=t-idx*LINE_SECONDS;
      var pop=sinceChange<0.6 ? 1+0.18*Math.sin(Math.PI*sinceChange/0.6) : 1;
      bubble.style.transform="scale("+pop+")";
    }
  }

  /* Vào cảnh: banner/panel trượt nhẹ, Thầy bước lên, chip bật vào. */
  function renderEntrance(elapsed){
    var k=easeOut(seg(elapsed,0,.9));
    banner.style.opacity=String(clamp01(seg(elapsed,0,.6)));
    banner.style.transform="translateX("+(-26*(1-k))+"px)";
    dialogue.style.opacity=String(clamp01(seg(elapsed,.25,.95)));
    dialogue.style.transform="translateY("+(22*(1-easeOut(seg(elapsed,.25,1.05))))+"px)";
    if(bubble) bubble.style.opacity=String(clamp01(seg(elapsed,.6,1.2)));
    chips.forEach(function(ch){
      ch.el.style.opacity=String(clamp01(seg(elapsed,ch.delay-.95,ch.delay-.4)*1.6));
    });
    if(elapsed<1.05){
      teacher.style.transform="translateY("+(26*(1-k))+"px)";
    }
  }

  /* Chớp mắt thật như trang chủ/bài học: chỉ bật/tắt opacity ảnh trên. */
  var blinkReady=false, blinkTimers=[];
  (function preloadBlink(){
    if(!teacherBlink) return;
    function ready(){ if(teacherBlink.naturalWidth>0) blinkReady=true; }
    if(teacherBlink.complete) ready();
    teacherBlink.addEventListener("load",ready);
    teacherBlink.addEventListener("error",function(){ blinkReady=false; });
    if(teacherBlink.decode) teacherBlink.decode().then(ready).catch(function(){});
  })();
  function setEyesClosed(closed){
    teacher.classList.toggle("ds-eyes-closed", !!closed);
  }
  function blinkLater(fn,ms){ blinkTimers.push(setTimeout(fn,ms)); }
  function stopBlink(){
    blinkTimers.forEach(clearTimeout); blinkTimers=[];
    setEyesClosed(false);
  }
  function scheduleBlink(){
    stopBlink();
    if(!playing || reduced) return;
    blinkLater(function doBlink(){
      if(!playing) return;
      if(blinkReady && !document.hidden){
        var closed=150+Math.random()*70;
        setEyesClosed(true);
        blinkLater(function(){
          setEyesClosed(false);
          if(Math.random()<0.18){
            blinkLater(function(){
              if(!playing) return;
              setEyesClosed(true);
              blinkLater(function(){ setEyesClosed(false); },150+Math.random()*40);
            },140);
          }
        },closed);
      }
      blinkLater(doBlink,2800+Math.random()*1400);
    },2800+Math.random()*1400);
  }

  function frame(now){
    if(!playing) return;
    var t=((now-startAt)/1000)%LOOP;
    renderLoop(t);
    renderEntrance((now-entranceAt)/1000);
    rafId=requestAnimationFrame(frame);
  }
  function play(fromStart){
    var now=performance.now();
    if(fromStart||!playing) entranceAt=now;
    startAt=now;
    currentLine=-1;
    if(!playing){
      playing=true;
      playBtn.classList.remove("ds-show");
      hint.classList.add("ds-dim");
      rafId=requestAnimationFrame(frame);
      scheduleBlink();
    }
  }
  function poster(){ /* khung tĩnh: câu chào đầu tiên + thông tin đủ đọc */
    stopBlink();
    showLine(0);
    if(progressFill) progressFill.style.width="100%";
    teacher.style.transform="";
    banner.style.opacity=""; banner.style.transform="";
    dialogue.style.opacity=""; dialogue.style.transform="";
    if(bubble){ bubble.style.opacity=""; bubble.style.transform=""; }
    chips.forEach(function(ch){ ch.el.style.opacity=""; ch.el.style.transform=""; });
  }

  scene.classList.remove("css-anim");

  function contactVisible(){
    var view=document.getElementById("view-contact");
    return !!view && !view.hidden;
  }
  /* showView() gọi hai hàm này: vào Liên hệ chạy, rời đi dừng hẳn. */
  window.__contactSceneCtl={
    start:function(){
      if(playing) return;
      if(reduced && !userOptIn){ poster(); playBtn.classList.add("ds-show"); return; }
      if(pausedAt!=null && startAt){
        var delta=performance.now()-pausedAt;
        startAt+=delta; entranceAt+=delta; pausedAt=null;
        playing=true;
        rafId=requestAnimationFrame(frame);
        scheduleBlink();
      }else{
        play(true);
      }
    },
    stop:function(){
      if(!playing) return;
      pausedAt=performance.now();
      playing=false;
      if(rafId) cancelAnimationFrame(rafId);
      stopBlink();
    }
  };

  if(contactVisible() && !reduced){
    play(true);
    setTimeout(function(){hint.classList.add("ds-dim");},6000);
  }else{
    poster();
    if(reduced) playBtn.classList.add("ds-show");
  }

  scene.addEventListener("click",function(){
    userOptIn=true;
    play(false);
    startAt=performance.now();
  });
  playBtn.addEventListener("click",function(ev){
    ev.stopPropagation();
    userOptIn=true;
    play(true);
  });
  scene.addEventListener("keydown",function(ev){
    if(ev.target===scene && (ev.key==="Enter" || ev.key===" ")){
      ev.preventDefault(); scene.click();
    }
  });
  document.addEventListener("visibilitychange",function(){
    if(!playing) return;
    if(document.hidden){
      pausedAt=performance.now();
      if(rafId) cancelAnimationFrame(rafId);
      stopBlink();
    }else if(pausedAt!=null){
      var delta=performance.now()-pausedAt;
      startAt+=delta; entranceAt+=delta; pausedAt=null;
      rafId=requestAnimationFrame(frame);
      scheduleBlink();
    }
  });
})();

/* ---------------------------------------------------------------- Course list */
const PART_NAMES = {
  I: 'Phần I — Lý thuyết cơ bản',
  II: 'Phần II — Số học',
  III: 'Phần III — Độ phức tạp và STL',
  IV: 'Phần IV — Kỹ thuật tối ưu và thuật toán trọng tâm',
  V: 'Phần V — Thuật toán nâng cao',
};
async function renderCourse() {
  const box = $('courseList');
  if (!state.token) {
    box.innerHTML = '<div class="card"><p>Bạn cần <b>đăng nhập</b> mới xem được danh mục bài học.</p><button class="btn primary" onclick="document.getElementById(\'loginBtn\').click()">Đăng nhập</button></div>';
    return;
  }
  if (!state.lessons.length) await loadLessons();
  if (!state.lessons.length) {
    box.innerHTML = '<div class="card"><p>Không tải được danh mục. Kiểm tra kết nối mạng rồi thử lại.</p></div>';
    return;
  }
  let html = '';
  for (const part of ['I', 'II', 'III', 'IV', 'V']) {
    const items = state.lessons.filter((l) => l.part === part);
    if (!items.length) continue;
    html += `<h3 class="part-title">${PART_NAMES[part]}</h3>`;
    for (const l of items) {
      const unlocked = isUnlocked(l.id);
      const done = state.progress[l.id] && state.progress[l.id].passed;
      html += `<div class="lesson-row ${unlocked ? '' : 'locked'}">
        <div class="lesson-num">${l.id}</div>
        <div class="lesson-title">Bài ${l.id}. ${esc(l.title)}</div>
        ${done ? '<span class="badge">✓ Đã qua</span>' : ''}
        ${!unlocked ? '<span class="badge lock">🔒 Khóa — qua bài trước (đạt 2/3 số câu) để mở</span>' : ''}
        <button class="btn ${unlocked ? 'primary' : ''}" data-lesson="${l.id}" ${unlocked ? '' : 'disabled'}>${done ? 'Ôn lại' : 'Học ngay'}</button>
      </div>`;
    }
  }
  box.innerHTML = html;
  box.querySelectorAll('[data-lesson]').forEach((b) => {
    b.addEventListener('click', () => openLesson(Number(b.dataset.lesson)));
  });
}

/* ---------------------------------------------------------------- Lesson view */
function highlightCpp(code) {
  const e = esc(code);
  const re = /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*")|(#[^\n]*)|\b(#include|using|namespace|int|long|double|float|char|bool|void|string|vector|map|set|pair|auto|const|return|if|else|for|while|do|break|continue|switch|case|default|struct|class|public|private|template|typename|static|cin|cout|endl|true|false|nullptr|new|delete|this)\b|(\b\d[\d']*(?:\.\d+)?\b)/g;
  return e.replace(re, (m, com, str, pre, kw, num) => {
    if (com) return `<span class="cm">${com}</span>`;
    if (str) return `<span class="st">${str}</span>`;
    if (pre) return `<span class="pp">${pre}</span>`;
    if (kw) return `<span class="kw">${kw}</span>`;
    if (num) return `<span class="nu">${num}</span>`;
    return m;
  });
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------------------------------------------------------------- Illustrations per narration line */
function normText(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
}
// Whole-word/token matching on normalised text: a keyword matches only as a
// whole token (or a run of consecutive tokens for multi-word phrases).
// The old substring matcher misfired systematically: bare `hang` matched
// `hàng` (row), `hàng đợi` (queue) and `hàng trăm` (digit place) instead of
// `hằng số`; `ham` matched inside `tham lam` / `thăm`; `mang` matched `mạng`
// (network). Those bare keywords are dropped, and `gia tri` (too generic —
// it fired on any DP line mentioning a value) is dropped from variable-box.
// Exception: after diacritic stripping, `mảng` (array) and `mạng` (network)
// both normalise to `mang`, so that one keyword is checked against the raw
// (diacritic-preserving) token instead.
// Token gốc (giữ dấu) kèm dạng đã bỏ dấu, để lấy lại đúng cụm từ khóa như
// Thầy vừa nói ("số nguyên tố", "vòng lặp"...) mà nhấn trong chú thích.
function rawTokensOf(text) {
  return (String(text || '').match(/[\p{L}\p{N}]+/gu) || [])
    .map((raw) => ({ raw, norm: normText(raw) }));
}
// Vị trí (chỉ số token) đầu tiên mà từ khóa khớp, hoặc -1. Khớp nguyên
// token / dãy token liên tiếp trên dạng bỏ dấu, trừ hai từ đơn dễ nhầm
// khi bỏ dấu: `mang` chỉ khớp "mảng" (không phải "mạng"), `bien` chỉ
// khớp "biến" (không phải "biên" trong biên trái/phải, kiểm tra biên).
const RAW_ONLY_KEYWORDS = { mang: 'mảng', bien: 'biến' };
function keywordAt(toks, word) {
  const parts = word.split(' ');
  for (let i = 0; i + parts.length <= toks.length; i++) {
    const ok = parts.every((p, j) => (parts.length === 1 && RAW_ONLY_KEYWORDS[p])
      ? toks[i + j].raw.toLowerCase() === RAW_ONLY_KEYWORDS[p]
      : toks[i + j].norm === p);
    if (ok) return i;
  }
  return -1;
}
// Order matters: first match wins, so the specific concept images come
// before the generic variable-box / loop-array ones.
// Deliberately NOT used as keywords (too generic — they fire on unrelated
// lines): `sap xep` (any mention of sorting, e.g. binary search needing a
// sorted array) and `so lon` (any "số lớn hơn / lớn nhất" comparison).
const ILLUSTRATIONS = [
  { words: ['eratosthenes', 'so nguyen to', 'nguyen to', 'sang so'], src: '/img/illustrations/sieve-primes.jpg', caption: 'Sàng Eratosthenes: giữ lại số nguyên tố, gạch bỏ mọi bội của nó.' },
  { words: ['euclid', 'gcd', 'ucln', 'bcnn', 'uoc chung', 'boi chung', 'chia het'], src: '/img/illustrations/gcd-euclid.jpg', caption: 'Thuật toán Euclid: lấy số dư rồi chia tiếp cho tới khi dư bằng 0.' },
  { words: ['modulo', 'dong du', 'dong ho', 'chia du', 'nghiem dao', 'mod m'], src: '/img/illustrations/modulo-clock.jpg', caption: 'Đồng dư giống như đồng hồ: quá 12 giờ lại quay về 1 giờ.' },
  { words: ['cin', 'cout', 'getline', 'freopen', 'nhap xuat'], src: '/img/illustrations/io-stream.jpg', caption: 'cin hút dữ liệu vào, cout đẩy dữ liệu ra màn hình.' },
  { words: ['comparator', 'cmp', 'tieu chi sap xep'], src: '/img/illustrations/comparator-scale.jpg', caption: 'Comparator là thước đo riêng: xếp theo tiêu chí mình chọn.' },
  { words: ['bignum', 'chu so', 'doan tau'], src: '/img/illustrations/bignum-digits.jpg', caption: 'Số lớn như một đoàn tàu dài: so từng chữ số một.' },
  { words: ['tran so', 'ep kieu', 'long long', 'overflow', 'vuot khoi'], src: '/img/illustrations/overflow-meter.jpg', caption: 'Chọn sai cỡ hộp thì số tràn ra ngoài: ép kiểu trước khi tính.' },
  { words: ['tan suat', 'tan xuat', 'dem tan', 'mode', 'danh dau', 'mang danh dau'], src: '/img/illustrations/frequency-bars.jpg', caption: 'Đếm tần suất: mỗi giá trị có một ngăn, cứ gặp là bỏ thêm một bi.' },
  { words: ['tham lam', 'greedy', 'dong xu', 'doi tien'], src: '/img/illustrations/greedy-coins.jpg', caption: 'Tham lam: mỗi bước chọn ngay đồng xu lớn nhất còn lấy được.' },
  { words: ['de quy', 'quay lui', 'backtracking', 'fibonacci', 'goi lai chinh minh'], src: '/img/illustrations/recursion-tree.jpg', caption: 'Đệ quy: bài toán lớn tách thành các bài toán nhỏ giống hệt nó.' },
  { words: ['quy hoach', 'knapsack', 'bang dp', 'day con', 'dp'], src: '/img/illustrations/dp-table.jpg', caption: 'Quy hoạch động: điền từng ô của bảng từ các ô đã tính trước.' },
  { words: ['do thi', 'bfs', 'dfs', 'dijkstra', 'loang', 'thanh phan lien thong'], src: '/img/illustrations/graph-nodes.jpg', caption: 'Đồ thị: BFS lan ra từng lớp, đỉnh gần tới trước, đỉnh xa tới sau.' },
  { words: ['pair', 'cap doi'], src: '/img/illustrations/pair-boxes.jpg', caption: 'Pair là hai giá trị đi cùng nhau trong một cặp.' },
  { words: ['map', 'tu dien', 'dictionary', 'tra cuu'], src: '/img/illustrations/map-table.jpg', caption: 'Map tra cứu giá trị theo khóa, giống như tra từ điển.' },
  { words: ['nga ba', 're nhanh', 'if else', 'switch', 'toan tu 3 ngoi', '3 ngoi', 'case', 'nhanh else', 'nguong', 'loai gioi', 'in ra gioi', 'in ra kha', 'if'], src: '/img/illustrations/branching-flowchart.jpg', caption: 'Rẽ nhánh: máy hỏi từng điều kiện rồi chọn đúng một đường đi.' },
  { words: ['nguyen am', 'hat cuom', 'chuoi con', 'substr', 'toupper', 'tolower', 'isalpha', 'isdigit', 'banana', 'npos', 'string'], src: '/img/illustrations/string-beads.jpg', caption: 'Chuỗi là dãy hạt cườm xâu trên sợi dây: mỗi hạt là một ký tự, có vị trí riêng.' },
  { words: ['luy thua', 'binh phuong lien tiep', 'so mu', 'binh phuong co so', '2 mu 10', '3 mu', 'log b'], src: '/img/illustrations/binary-power.jpg', caption: 'Lũy thừa nhị phân: leo 10 bậc bằng các bước nhảy 1, 2, 4, 8 — bình phương liên tiếp rồi nhân các mảnh cần thiết.' },
  { words: ['bien', 'hang so', 'kieu du lieu', 'chiec hop'], src: '/img/illustrations/variable-box.jpg', caption: 'Biến là một chiếc hộp có dán nhãn, trong hộp đựng một giá trị.' },
  { words: ['vong lap', 'mang', 'chi so', 'lap lai', 'duyet', 'tim kiem', 'for', 'while', 'stack', 'queue', 'con tro'], src: '/img/illustrations/loop-array.jpg', caption: 'Mảng là dãy các ô có chỉ số; vòng lặp duyệt từng ô một.' },
];
/* Khớp minh họa cho một câu giảng: minh họa đầu tiên trong danh sách có
   từ khóa xuất hiện trong câu (thứ tự danh sách giữ nguyên như trước),
   kèm từ khóa chính của câu lấy nguyên văn có dấu từ chính câu giảng.
   Ưu tiên cụm có sẵn trong chú thích (để nhấn ngay trong chú thích),
   rồi cụm nhiều từ/dài hơn ("tần suất" hơn "đếm tần"), hòa thì cụm xuất
   hiện sớm nhất trong câu. */
function illustrationMatch(text) {
  const toks = rawTokensOf(text);
  for (const ill of ILLUSTRATIONS) {
    let best = null;
    for (const word of ill.words) {
      const at = keywordAt(toks, word);
      if (at < 0) continue;
      const len = word.split(' ').length;
      const keyword = toks.slice(at, at + len).map((t) => t.raw).join(' ');
      const cand = {
        at, len, keyword,
        inCaption: ill.caption.toLowerCase().includes(keyword.toLowerCase()) ? 1 : 0,
      };
      if (!best || cand.inCaption > best.inCaption ||
          (cand.inCaption === best.inCaption && (cand.len > best.len ||
            (cand.len === best.len && (cand.keyword.length > best.keyword.length ||
              (cand.keyword.length === best.keyword.length && cand.at < best.at)))))) {
        best = cand;
      }
    }
    if (best) return { ill, keyword: best.keyword };
  }
  return null;
}
function illustrationFor(text) {
  const m = illustrationMatch(text);
  return m ? m.ill : null;
}
/* Chú thích minh họa với từ khóa chính được nhấn: chú thích có sẵn cụm
   đó thì tô đậm ngay trong câu; không có thì gắn chip từ khóa ở đầu. */
function illustrationCaptionHtml(ill, keyword) {
  const caption = ill.caption;
  if (keyword) {
    const at = caption.toLowerCase().indexOf(keyword.toLowerCase());
    if (at >= 0) {
      return esc(caption.slice(0, at)) + '<strong class="stage-ill-key">' +
        esc(caption.slice(at, at + keyword.length)) + '</strong>' +
        esc(caption.slice(at + keyword.length));
    }
    return '<span class="stage-ill-key-chip">' + esc(keyword) + '</span> ' + esc(caption);
  }
  return esc(caption);
}
/* Minh họa chính của bài (dải đầu mục lý thuyết): khớp tiêu đề tính
   2 điểm, mỗi câu giảng khớp tính 1 điểm; hòa thì minh họa đứng trước
   trong danh sách (khái niệm cụ thể trước khái niệm chung) thắng. Bài
   nào không khớp gì cả thì không có dải minh họa. */
function mainIllustrationFor(lesson) {
  const score = new Map();
  const add = (ill, w) => { if (ill) score.set(ill.src, (score.get(ill.src) || 0) + w); };
  add(illustrationFor(lesson.title), 2);
  (lesson.narration || []).forEach((line) => add(illustrationFor(line), 1));
  let best = null;
  for (const ill of ILLUSTRATIONS) {
    const s = score.get(ill.src) || 0;
    if (s > 0 && (!best || s > best.score)) best = { ill, score: s };
  }
  return best ? best.ill : null;
}
/* Từ khóa của câu giảng hiện tại để gắn chip khi câu không khớp minh họa
   riêng: ưu tiên mốc chạy vết "i = 1" / "sum = 55", rồi identifier của mã
   mẫu được nhắc trong câu (dài nhất trước), rồi cụm trong ngoặc kép. */
function narrationKeywordFor(lesson, text) {
  const trace = String(text || '').match(/\b([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)/);
  if (trace) return trace[1] + ' = ' + trace[2];
  const codeIds = new Set((String(lesson.code || '').match(/[A-Za-z_]\w*/g) || [])
    .filter((w) => w.length >= 2 && !/^(include|bits|stdc|using|namespace|std|main|ios|sync_with_stdio|cin|cout|tie|return|int|long|double|char|bool|void|if|else|for|while|true|false|nullptr)$/.test(w)));
  const mentioned = [...codeIds]
    .filter((w) => new RegExp('\\b' + w + '\\b').test(text))
    .sort((a, b) => b.length - a.length);
  if (mentioned.length) return mentioned[0];
  const quoted = String(text || '').match(/['‘]([^'’]{2,24})['’]/);
  if (quoted) return quoted[1];
  const titleMatch = illustrationMatch(lesson.title);
  return titleMatch ? titleMatch.keyword : 'Minh họa của bài';
}
/* Minh họa cho dải trên sân khấu ở một câu giảng: LUÔN có minh họa để dải
   giữ nguyên chiều cao, bố cục không nhảy giữa các câu. Câu khớp riêng
   thì dùng minh họa đó; câu không khớp thì giữ minh họa gần nhất phía
   trước (chưa có thì minh họa chính của bài, bài không khớp gì cả thì
   minh họa vòng lặp/mảng chung) kèm chip từ khóa của câu hiện tại. */
function stageIllustrationFor(lesson, idx) {
  const direct = illustrationMatch(lesson.narration[idx]);
  if (direct) return { ill: direct.ill, keyword: direct.keyword, fallback: false };
  let ill = null;
  for (let i = idx - 1; i >= 0 && !ill; i--) {
    const m = illustrationMatch(lesson.narration[i]);
    if (m) ill = m.ill;
  }
  if (!ill) ill = mainIllustrationFor(lesson) || ILLUSTRATIONS[ILLUSTRATIONS.length - 1];
  return { ill, keyword: narrationKeywordFor(lesson, lesson.narration[idx]), fallback: true };
}
/* Dải minh họa nhỏ ở đầu mục 1 Lý thuyết (không đổi chữ lý thuyết).
   Chuyển động khi cuộn tới + ảnh nhấp nhô nhẹ nằm ở CSS (.theory-ill),
   tắt khi giảm chuyển động. */
function theoryIllustrationHtml(lesson) {
  const ill = mainIllustrationFor(lesson);
  if (!ill) return '';
  return `<figure class="theory-ill">
      <img class="theory-ill-img" src="${ill.src}" alt="Minh họa chính của bài: ${esc(ill.caption)}" decoding="async">
      <figcaption class="theory-ill-caption"><span class="theory-ill-label">Minh họa chính của bài</span>${esc(ill.caption)}</figcaption>
    </figure>`;
}

/* ---------------------------------------------------------------- Per-lesson stage backgrounds (by part) */
const PART_BACKGROUNDS = {
  I: '/img/classroom.jpg',                    // Phần I — Lý thuyết cơ bản: lớp học
  II: '/img/backgrounds/library.jpg',         // Phần II — Số học: thư viện
  III: '/img/backgrounds/computer-lab.jpg',   // Phần III — Độ phức tạp & STL: phòng máy
  IV: '/img/backgrounds/data-tech.jpg',       // Phần IV — Tối ưu & thuật toán: dữ liệu
  V: '/img/backgrounds/nature.jpg',           // Phần V — Thuật toán nâng cao: núi non
};
function backgroundFor(lesson) {
  return (lesson && PART_BACKGROUNDS[lesson.part]) || '/img/classroom.jpg';
}

/* ---------------------------------------------------------------- Narration auto-play */
function stopAutoplay() {
  if (state.autoplayTimer) { clearInterval(state.autoplayTimer); state.autoplayTimer = null; }
  state.autoplayOn = false;
  const b = $('autoPlayBtn');
  if (b) b.textContent = 'Tự chạy';
}
function startAutoplay() {
  stopAutoplay();
  state.autoplayOn = true;
  const b = $('autoPlayBtn');
  if (b) b.textContent = 'Dừng';
  state.autoplayTimer = setInterval(() => {
    const l = state.currentLesson;
    if (!l || document.querySelector('#view-lesson').hidden) { stopAutoplay(); return; }
    if (state.narrationIdx < l.narration.length - 1) {
      state.narrationIdx++;
      renderLesson();
    } else {
      stopAutoplay(); // last line: stop and show theory
    }
  }, 6000);
}

/* ------------------------------------------------- Khung minh họa sinh động
   Khung chung cho mọi bài, theo mẫu Bài 15 Long đã duyệt (artifact
   mau-bai-15-map-va-pair-tuong-tac): Thầy Sinh chớp mắt thật (hai ảnh
   smile/blink chồng sẵn, bật/tắt opacity), cửa sổ mã minh họa tự gõ từng
   dòng theo câu giảng, dải minh họa động phía trên cửa sổ mã khi câu
   giảng khớp ILLUSTRATIONS, và dải minh họa chính ở đầu mục lý thuyết.
   Riêng Bài 15 còn có mục "Thử thay đổi tham số" trong lý thuyết (đếm
   tần suất bằng map; đếm cặp tổng K, tra map trước khi chèn) — phần lab
   đó vẫn mang tiền tố l15. Lý thuyết, mã đầy đủ, trắc nghiệm 12 câu và
   5 bài thực hành mỗi bài không đổi. */
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* --- Chớp mắt Thầy Sinh trong trang bài học (mọi bài) ---
   Nhịp 2,8–4,2 giây/lần, nhắm 150–220ms, ~18% chớp đôi. Chỉ đổi class
   trên body, CSS bật opacity ảnh nhắm mắt (sân khấu + bong bóng mini).
   Giảm chuyển động hoặc rời trang bài học thì không chớp. */
let lessonBlinkTimers = [];
let lessonBlinkRunning = false;
function lessonBlinkLater(fn, ms) { lessonBlinkTimers.push(setTimeout(fn, ms)); }
function stopLessonBlink() {
  lessonBlinkTimers.forEach(clearTimeout);
  lessonBlinkTimers = [];
  lessonBlinkRunning = false;
  document.body.classList.remove('lesson-eyes-closed');
}
function startLessonBlink() {
  if (REDUCED_MOTION || lessonBlinkRunning) return;
  lessonBlinkRunning = true;
  const blinkOnce = (done) => {
    const img = document.querySelector('.teacher-blink-img');
    const view = $('view-lesson');
    if (img && img.naturalWidth > 0 && view && !view.hidden && !document.hidden) {
      document.body.classList.add('lesson-eyes-closed');
    }
    lessonBlinkLater(() => {
      document.body.classList.remove('lesson-eyes-closed');
      if (done) done();
    }, 150 + Math.random() * 70);
  };
  const schedule = () => {
    if (!lessonBlinkRunning) return;
    lessonBlinkLater(() => {
      blinkOnce(() => {
        if (!lessonBlinkRunning) return;
        if (Math.random() < 0.18) lessonBlinkLater(() => blinkOnce(schedule), 170);
        else schedule();
      });
    }, 2800 + Math.random() * 1400);
  };
  schedule();
}

/* --- Panel mã trên sân khấu: cửa sổ minh họa theo lời giảng (khung dùng chung) ---
   Nguyên tắc cho cả 31 bài: sân khấu chỉ hiện đoạn
   mã Thầy đang nói tới — dòng vừa giới thiệu ở câu giảng hiện tại được
   gõ từng ký tự và nhấn sáng, kèm tối đa vài dòng ngay trước làm ngữ cảnh
   (cửa sổ tối đa 9 dòng mã; phần trước thu gọn bằng dấu …). Panel có
   chiều cao cố định, không phình theo toàn bài và không thanh cuộn ở bất
   kỳ câu nào, kể cả câu cuối hay bài đã qua mở lại. Mã mẫu đầy đủ nằm ở
   mục "2. Mã mẫu đầy đủ" phía dưới, không hiện trọn trên sân khấu.
   Giảm chuyển động: cửa sổ hiện ngay, không gõ. */
const STAGE_CODE_WINDOW_LINES = 9;
let stageCodeTypeTimer = null;
let stageCodeShownLines = 0;
function stopStageCodeTyping() {
  if (stageCodeTypeTimer) { clearInterval(stageCodeTypeTimer); stageCodeTypeTimer = null; }
}
function stageCodeTarget(lesson, idx) {
  const total = lesson.code.replace(/\s+$/, '').split('\n').length;
  const n = lesson.narration.length;
  return Math.max(3, Math.min(total, Math.round(((idx + 1) / n) * total)));
}
/* Ánh xạ câu giảng → dòng mã sáng theo KHÁI NIỆM (bài chưa có lab riêng).
   Cách cũ chia tỉ lệ số câu/số dòng nên dòng sáng chậm hơn lời giảng:
   Bài 4 câu chạy vết i=1, i=2 sáng dòng int n;, câu nói vòng lặp sáng
   khai báo sum/dem, thân vòng lặp chưa hiện. Nay mỗi câu giảng được chấm
   điểm khớp với từng dòng mã: identifier/biến chạy vết được nhắc, từ
   khóa C++ được nhắc, khái niệm tiếng Việt (vòng lặp, điều kiện, nhập,
   in ra, đệ quy, đếm tần suất, quy hoạch động...) khớp mẫu dòng mã thể
   hiện khái niệm đó; dòng điểm cao nhất (kèm thân vòng lặp/hàm liên quan)
   được sáng, cửa sổ mã kết thúc không sớm hơn dòng sáng và không lùi
   lại. Khái niệm không có trong mã mẫu (break/continue, switch, find...)
   sáng dòng liên quan nhất (vòng lặp chính, chuỗi if-else, dòng string).
   Bài đã có lab Thử thay đổi tham số (9, 11, 15, 17, 22, 27, 29 — khớp
   bảng LESSON_LABS) giữ nguyên ánh xạ tỉ lệ đã duyệt, tránh hồi quy. */
const STAGE_LAB_LESSON_IDS = new Set([9, 11, 15, 17, 22, 27, 29]);
const STAGE_CODE_OVERRIDES = {
  // Bảng ánh xạ riêng cho câu đặc biệt (khái niệm không có trong mã mẫu,
  // thứ tự giảng ngược thứ tự mã, identifier mơ hồ) — rà soát 2026-12-12
  // Bài 1-8 kỹ, Bài 10/12/13/14/16/18/19/20/21/23/24/25/26/28/30/31
  // theo bảng rà soát từng câu (bài có lab riêng giữ ánh xạ tỉ lệ).
  // Giá trị: { idx câu giảng 0-based: [dòng sáng 1-based, span ≤ 9 dòng] }.
  1: { 0: [6], 5: [8, 9, 10], 10: [11], 13: [6, 11] },
  2: { 9: [7], 10: [7], 11: [7], 13: [4, 5, 8] },
  3: { 0: [8], 4: [11], 5: [8, 9, 10], 6: [8], 7: [8, 9, 10, 11], 8: [8, 9, 10, 11], 12: [8, 9, 10, 11] },
  5: { 5: [3], 6: [3] },
  6: { 2: [11, 12, 13, 14], 4: [11, 13], 8: [19] },
  7: { 6: [6], 7: [6], 8: [6], 10: [6] },
  8: { 0: [3, 4, 5], 1: [3, 4, 5], 2: [4], 11: [21] },
  10: { 0: [8], 1: [8], 2: [8], 3: [11], 4: [10, 11, 12], 5: [10], 6: [10], 7: [12], 8: [11], 9: [8, 9], 10: [8], 11: [11], 12: [11], 13: [11], 14: [11], 15: [8, 11], 16: [8, 11] },
  12: { 0: [3], 1: [5, 6], 2: [10, 11], 3: [6, 13], 4: [6, 11], 5: [6, 8, 9], 6: [10, 11], 7: [6, 13], 8: [3], 9: [5], 10: [10, 11], 11: [10, 11], 12: [8, 9], 13: [21], 14: [6, 13], 15: [6, 13] },
  13: { 0: [9], 1: [9], 2: [9], 3: [9, 14, 15], 4: [14, 15], 5: [9], 6: [14, 15, 19], 7: [9], 8: [9], 9: [14, 15], 10: [9], 11: [14, 15], 12: [19], 13: [15, 19] },
  14: { 0: [8], 3: [10], 4: [8], 5: [10], 6: [10], 7: [10], 8: [13], 9: [10, 13, 15], 10: [13, 15], 11: [13], 13: [10, 13] },
  16: { 0: [8, 9], 1: [13], 2: [13], 3: [8, 9, 13], 4: [9], 5: [13], 6: [13], 7: [9, 13], 8: [17, 18], 9: [17, 18, 21], 10: [17, 18, 21], 11: [18, 21], 12: [13], 13: [8], 14: [8], 15: [13, 17, 18] },
  18: { 0: [14], 1: [12], 2: [11, 12], 3: [28], 4: [26], 5: [26], 6: [14], 7: [24, 25, 26], 8: [28, 29], 9: [14], 10: [14], 11: [28], 12: [14], 13: [11], 14: [14], 15: [11, 14] },
  19: { 0: [10], 1: [8], 3: [11, 14], 4: [10], 5: [10], 6: [10], 7: [8, 11, 12], 8: [10], 9: [8], 10: [10], 11: [8], 12: [10], 13: [8, 10] },
  20: { 0: [6], 1: [7], 2: [16], 3: [16], 4: [13, 15], 5: [15, 16], 6: [17, 18], 7: [12, 17, 18], 8: [14, 15, 16, 17, 18], 9: [17, 18], 10: [12, 13, 17, 18], 11: [12], 12: [17, 18], 13: [13], 14: [14, 15, 16, 17, 18] },  21: { 0: [9, 10], 1: [8, 9, 10], 2: [10], 3: [11, 12, 13], 4: [12, 13, 15], 5: [10, 12], 6: [12, 13], 7: [8, 9], 8: [9, 10], 9: [8, 9], 10: [9], 11: [10], 12: [8, 9, 10], 13: [8, 9, 10] },
  23: { 0: [3], 1: [3], 2: [7, 8, 10], 3: [8, 9, 10], 4: [8, 9, 10], 5: [12, 13], 6: [22], 7: [12], 8: [7, 8, 10], 9: [19], 10: [8], 11: [8], 12: [12, 13], 13: [8], 14: [7, 13] },
  24: { 0: [6, 8], 1: [6, 8], 2: [11, 12, 13], 3: [10, 13], 4: [10], 5: [12, 13], 6: [9], 7: [12, 13], 8: [12, 13], 9: [13, 16], 10: [11, 13], 11: [12], 12: [10], 13: [12, 13] },
  25: { 0: [8], 1: [8, 11], 2: [12], 3: [13], 4: [14], 5: [13, 16], 6: [12], 7: [10, 12, 13, 14], 8: [12, 13, 14], 9: [12, 14], 10: [10, 14], 11: [12], 12: [8, 11], 13: [10, 12] },
  26: { 0: [16, 17], 1: [16, 17], 2: [12, 15], 3: [12, 16, 17], 4: [15, 16, 17], 5: [16, 17, 20], 6: [11], 7: [16, 17], 8: [16, 17], 9: [13, 14, 16, 17], 10: [15], 11: [11], 12: [12, 15], 13: [15, 16, 17] },
  28: { 0: [6, 9], 1: [9], 2: [9], 3: [9], 4: [13], 5: [13], 6: [13], 7: [9], 8: [12, 13], 9: [12, 13], 10: [12, 13], 11: [12, 13], 12: [12, 13], 13: [9], 14: [12], 15: [12, 13] },
  30: { 0: [21, 25], 1: [15, 16, 17], 2: [19, 21, 22], 3: [24, 25, 26, 27], 4: [12, 16, 17], 5: [22, 25, 26], 6: [22, 25, 26], 7: [22, 25, 26], 8: [21, 22, 23], 9: [22, 25], 10: [22, 23], 11: [15, 16], 12: [21, 22], 13: [21], 14: [15, 19, 23] },
  31: { 0: [7, 12], 1: [7], 2: [11], 3: [15, 21, 22], 4: [15, 17], 5: [7], 6: [12, 15], 7: [17, 21], 8: [4, 5], 9: [15, 21, 22], 10: [14, 20], 11: [12, 15], 12: [20, 21], 13: [7] },
};
const STAGE_CONCEPT_RULES = [
  { words: ['vong lap', 'lap lai', 'duyet', 'bien dem', 'lan lap', 'vong ngoai', 'vong trong', 'lap long'], code: /\b(for|while)\s*\(/, score: 10, body: 4 },
  { words: ['dieu kien', 'nguong', 'nga ba', 're nhanh'], code: /^\s*(else\s+)?if\s*\(|^\s*else\b/, score: 8 },
  { words: ['nhap du lieu', 'doc du lieu', 'doc so', 'doc dong', 'nhap vao'], code: /\bcin\s*>>|\bgetline\s*\(/, score: 8 },
  { words: ['in ra', 'in ket qua', 'xuat ra', 'hien ra'], code: /\bcout\s*<</, score: 8 },
  { words: ['khai bao', 'chiec hop', 'kieu du lieu'], code: /^\s*(long long|int|double|char|bool|string|vector<[^>]+>|map<[^>]+>|set<[^>]+>|pair<[^>]+>)\s+\w+/, score: 7 },
  { words: ['tham tri', 'tham chieu', 'nguyen mau', 'pham vi bien', 'goi ham'], code: null, score: 9, fn: true },
  { words: ['mang danh dau', 'dem tan suat', 'tan suat', 'danh dau'], code: /\bcnt\s*\[[^\]]*\]\s*(\+\+|=)|\bmark\s*\[/, score: 11 },
  { words: ['tong tien to', 'prefix'], code: /\bpref\s*\[/, score: 11 },
  { words: ['mang hieu', 'difference'], code: /\bdiff\s*\[/, score: 11 },
  { words: ['hai con tro', 'cua so truot', 'sliding'], code: /\b(l|r|left|right)\s*(\+\+|--|\+=|-=)/, score: 9 },
  { words: ['quy hoach', 'bang dp', 'trang thai', 'chuyen trang thai'], code: /\bdp\s*\[/, score: 11 },
  { words: ['ba lo', 'knapsack', 'suc chua'], code: /\bdp\s*\[|\bw\s*\[/, score: 10 },
  { words: ['day con tang'], code: /\bdp\s*\[|lower_bound/, score: 10 },
  { words: ['do thi', 'danh sach ke'], code: /\badj\s*\[/, score: 10 },
  { words: ['dijkstra', 'duong di ngan nhat', 'khoang cach'], code: /\bdist\s*\[|priority_queue/, score: 11 },
  { words: ['ucln', 'uoc chung lon nhat', 'euclid'], code: /\bgcd\w*\s*\(/, score: 11 },
  { words: ['bcnn', 'boi chung nho nhat'], code: /\/\s*g\w*\s*\*/, score: 12 },
  { words: ['dem uoc', 'cap uoc', 'uoc cua'], code: /\bdemUoc\s*\(|%\s*i\s*==\s*0/, score: 11 },
  { words: ['dong du', 'modulo', 'chia du', 'phan du', 'lay du'], code: /%/, score: 10 },
  { words: ['ep kieu'], code: /\(double\)|\(long long\)/, score: 12 },
  { words: ['tran so', 'vuot khoi'], code: /\blong long\b/, score: 9 },
  { words: ['can bac hai'], code: /\bi\s*\*\s*i\s*<=|sqrt\s*\(/, score: 10 },
  { words: ['sap xep'], code: /\bsort\s*\(/, score: 12 },
  { words: ['comparator', 'tieu chi sap xep'], code: /\bcmp\s*\(|bool\s+cmp/, score: 12 },
  { words: ['ngan xep'], code: /\bstack<|\.top\(\)|\.pop\(\)/, score: 10 },
  { words: ['hang doi uu tien'], code: /priority_queue/, score: 11 },
  { words: ['hang doi'], code: /\bqueue<|\.front\(\)/, score: 10 },
  { words: ['chuoi', 'ky tu'], code: /\bstring\b|getline\s*\(|\bs\s*\[/, score: 7 },
  { words: ['mang', 'chi so', 'phan tu'], code: /\bvector<|\ba\s*\[|\b\w+\s*\[\s*i\s*\]/, score: 7 },
  { words: ['do phuc tap'], code: /\b(for|while)\s*\(/, score: 8, body: 3 },
  { words: ['so nho', 'nho 1', 'muon 1'], code: /\bnho\s*=/, score: 11 },
  { words: ['dao nguoc', 'dao lai', 'lat nguoc'], code: /\breverse\s*\(/, score: 11 },
  { words: ['viet chu so', 'ghi chu so'], code: /push_back\s*\(\s*'0'/, score: 11 },
  { words: ['menh gia', 'to lon nhat', 'lay to'], code: /\bmenhGia\s*=|vector<int>\s+\w+\s*=\s*\{/, score: 11 },
  { words: ['hoan tac', 'bo danh dau', 'rut ra', 'quay lui bo'], code: /pop_back\s*\(\)|used\s*\[[^\]]*\]\s*=\s*0/, score: 11 },
  { words: ['danh dau', 'da dung', 'chua dung'], code: /\bused\s*\[/, score: 9 },
  { words: ['chuan hoa'], code: /\(\([^)]*%[^)]*\)\s*\+[^)]*\)\s*%/, score: 12 },
  { words: ['phan biet', 'loai trung', 'khong trung'], code: /\bset<|\bset\s+\w+/, score: 11 },
  { words: ['cua so truot', 'mo rong cua so', 'thu hep cua so'], code: /\bwhile\s*\(\s*l\s*<\s*r/, score: 9 },
  { words: ['tong doan', 'truy van'], code: /\bpref\s*\[[^\]]*\]\s*-\s*pref\s*\[/, score: 11 },
  { words: ['cong vao ca doan', 'cap nhat doan', 'cong v vao doan'], code: /\bdiff\s*\[[^\]]*\]\s*(\+=|-=)/, score: 11 },
];
const STAGE_KEYWORD_LINES = [
  'for', 'while', 'if', 'else', 'switch', 'case', 'break', 'continue',
  'return', 'const', 'struct', 'vector', 'string', 'map', 'pair', 'set',
  'queue', 'stack', 'sort', 'reverse', 'find', 'erase', 'insert', 'substr',
  'getline', 'freopen', 'toupper', 'tolower', 'isalpha', 'isdigit',
  'push_back', 'lower_bound', 'upper_bound', 'priority_queue', 'unordered_map',
  'int', 'double', 'char', 'bool', 'long',
];
const stageCodePlanCache = new WeakMap();
function stageCodeIndent(line) { return (line.match(/^\s*/) || [''])[0].length; }
function stageCodeStructure(lines) {
  const loops = []; // {head, body:[idx]}
  const fns = []; // {name, head, end}
  lines.forEach((line, i) => {
    if (/\b(for|while)\s*\(/.test(line) && !/^\s*\/\//.test(line)) {
      const body = [];
      if (/\{\s*$/.test(line) || /\{\s*[^}]*$/.test(line)) {
        const ind = stageCodeIndent(line);
        for (let j = i + 1; j < lines.length; j++) {
          if (stageCodeIndent(lines[j]) <= ind && /^\s*\}/.test(lines[j])) break;
          if (lines[j].trim() && !/^\s*\}\s*$/.test(lines[j])) body.push(j);
          if (body.length >= 6) break;
        }
      } else if (i + 1 < lines.length && lines[i + 1].trim()) {
        body.push(i + 1);
      }
      loops.push({ head: i, body });
    }
    const fm = line.match(/^([A-Za-z_][\w<>,\s\*&]*?)\b([A-Za-z_]\w*)\s*\([^;]*\)\s*\{\s*$/);
    if (fm && !/^(if|for|while|switch|else|main)$/.test(fm[2]) && !/^\s/.test(line)) {
      let depth = 0; let end = lines.length - 1;
      for (let j = i; j < lines.length; j++) {
        depth += (lines[j].match(/\{/g) || []).length - (lines[j].match(/\}/g) || []).length;
        if (j > i && depth <= 0) { end = j; break; }
      }
      fns.push({ name: fm[2], head: i, end });
    }
  });
  return { loops, fns };
}
function stageCodeConceptScores(lesson, lines, text) {
  const scores = new Array(lines.length).fill(0);
  // Bỏ comment cuối dòng khi khớp mẫu: a[0] trong comment không phải mã.
  const code = lines.map((l) => l.replace(/\s\/\/.*$/, ''));
  const toks = rawTokensOf(text);
  const norm = ' ' + normText(text) + ' ';
  const hasPhrase = (p) => keywordAt(toks, p) >= 0;
  const { loops, fns } = stageCodeStructure(lines);
  const loopBody = new Set(loops.flatMap((l) => l.body));
  const boiler = (line) => /^\s*#include|^\s*using namespace|ios::sync_with_stdio|cin\.tie/.test(line);
  const fastIo = hasPhrase('sync with stdio') || hasPhrase('cin tie') ||
    /sync_with_stdio|cin\.tie/.test(text) || hasPhrase('toi uu nhap xuat') ||
    hasPhrase('hai dong toi uu') || hasPhrase('dong toi uu') ||
    (hasPhrase('hai dong') && (hasPhrase('dong bo') || hasPhrase('cho nhau') || hasPhrase('nhanh hon')));
  const add = (i, s) => { if (i >= 0 && i < lines.length) scores[i] += s; };

  // Khái niệm tiếng Việt → mẫu dòng mã.
  for (const rule of STAGE_CONCEPT_RULES) {
    if (!rule.words.some(hasPhrase)) continue;
    lines.forEach((line, i) => {
      if (boiler(line)) return;
      if (rule.fn) {
        if (fns.some((f) => f.head === i)) add(i, rule.score);
        else if (/\breturn\b/.test(line) && !/return 0/.test(line)) add(i, 5);
      } else if (rule.code && rule.code.test(code[i])) {
        add(i, rule.score);
        if (rule.body && loopBody.has(i)) add(i, rule.body);
      }
    });
  }
  // Từ khóa C++ được nhắc nguyên văn trong câu giảng.
  for (const kw of STAGE_KEYWORD_LINES) {
    if (!new RegExp('\\b' + kw + '\\b').test(text)) continue;
    const isType = /^(int|double|char|bool|long|string|vector|map|pair|set|queue|stack)$/.test(kw);
    const hits = lines.map((line, i) => (new RegExp('\\b' + kw + '\\b').test(code[i]) && !boiler(line) &&
      !/int main\s*\(/.test(code[i]) &&
      (!isType || /^\s*(long long|int|double|char|bool|string|vector<[^>]+>|map<[^>]+>|set<[^>]+>|pair<[^>]+>|queue<[^>]+>|stack<[^>]+>)\s+\w+/.test(code[i]))) ? i : -1)
      .filter((i) => i >= 0);
    if (!hits.length) {
      // Khái niệm không có trong mã mẫu: sáng dòng liên quan nhất.
      if (kw === 'break' || kw === 'continue' || kw === 'while') loops.forEach((l) => add(l.head, 9));
      else if (kw === 'switch' || kw === 'case') lines.forEach((line, i) => { if (/^\s*(else\s+)?if\s*\(/.test(line)) add(i, 8); });
      else if (kw === 'const') lines.forEach((line, i) => { if (/^\s*(long long|int|double)\s+\w+/.test(line)) add(i, 8); });
      else if (kw === 'find' || kw === 'erase' || kw === 'insert' || kw === 'substr') {
        lines.forEach((line, i) => { if (/\bstring\b|\bs\s*\[/.test(line)) add(i, 8); });
      } else if (kw === 'freopen' || kw === 'getline') {
        lines.forEach((line, i) => { if (/\bcin\s*>>|getline\s*\(/.test(line) && !boiler(line)) add(i, 8); });
      }
      continue;
    }
    const s = hits.length <= 2 ? 11 : hits.length <= 4 ? 9 : 7;
    hits.forEach((i) => add(i, s));
  }
  if (/do-while|do while/.test(norm)) loops.forEach((l) => add(l.head, 10));
  if (fastIo) lines.forEach((line, i) => { if (/ios::sync_with_stdio|cin\.tie/.test(line)) add(i, 12); });
  if (hasPhrase('ham main') || hasPhrase('dau main')) {
    lines.forEach((line, i) => { if (/int main\s*\(/.test(line)) add(i, 8); });
  }
  // Identifier của mã mẫu được nhắc trong câu (kể cả một phần của tên
  // như gcd trong gcd_ll, dem trong demUoc).
  const idScore = {};
  const codeIds = [...new Set((lesson.code.match(/[A-Za-z_]\w*/g) || []))]
    .filter((w) => w.length >= 2 && !STAGE_KEYWORD_LINES.includes(w) && !/^(include|bits|stdc|using|namespace|std|main|ios|sync_with_stdio|tie|false|true|nullptr|fixed|setprecision|begin|end|size)$/.test(w));
  for (const id of codeIds) {
    const parts = id.split('_').filter((p) => p.length >= 2);
    const mentioned = new RegExp('\\b' + id + '\\b').test(text) ||
      parts.some((p) => p !== id && new RegExp('\\b' + p + '\\b', 'i').test(text));
    if (!mentioned) continue;
    const hits = lines.map((line, i) => (new RegExp('\\b' + id + '\\b').test(code[i]) && !boiler(line)) ? i : -1)
      .filter((i) => i >= 0);
    const s = hits.length <= 2 ? 10 : hits.length <= 4 ? 8 : 6;
    // Không cộng dồn nhiều identifier trên cùng một dòng (dòng cout nhắc
    // cả sum lẫn dem không được thắng dòng cập nhật sum/dem).
    hits.forEach((i) => { const room = 10 - (idScore[i] || 0); if (room > 0) { add(i, Math.min(s, room)); idScore[i] = (idScore[i] || 0) + Math.min(s, room); } });
  }
  // Biến chạy vết: "i = 1", "sum thành 3", "dem vẫn 0", "cnt[5] = 2"...
  const traceVars = new Set();
  for (const m of text.matchAll(/\b([A-Za-z_]\w*)\s*(?:=|thành|vẫn|tăng|giảm)/g)) traceVars.add(m[1]);
  for (const m of text.matchAll(/\b([A-Za-z_]\w*)\s*\[[^\]]*\]\s*(?:=|\+\+)/g)) traceVars.add(m[1]);
  const VAR_ALIASES = { max: ['mx'], min: ['mn'], dem: ['cnt', 'count'], tong: ['sum'], ketqua: ['ans', 'res'] };
  for (const v of [...traceVars]) {
    (VAR_ALIASES[v] || []).forEach((a) => { if (new RegExp('\\b' + a + '\\b').test(lesson.code)) traceVars.add(a); });
  }
  const isTrace = hasPhrase('chay tay') || hasPhrase('chay vet') || traceVars.size >= 2;
  if (traceVars.size) {
    lines.forEach((line, i) => {
      if (boiler(line)) return;
      for (const v of traceVars) {
        if (!new RegExp('\\b' + v + '\\b').test(code[i])) continue;
        if (new RegExp('\\b' + v + '\\s*(\\+\\+|--|\\+=|-=|\\*=|/=)').test(code[i]) ||
            new RegExp('\\b' + v + '\\s*\\[[^\\]]*\\]\\s*(\\+\\+|=)').test(code[i])) add(i, 12);
        else if (new RegExp('\\b' + v + '\\s*=[^=]').test(code[i]) &&
                 !/^\s*(long long|int|double|char|bool|string|vector|map|set|pair|auto)\b/.test(line)) add(i, 9);
        else if (/\b(for|while)\s*\(/.test(code[i])) add(i, 10);
        else add(i, 2);
      }
    });
    if (isTrace) {
      // Chạy vết trong vòng lặp/hàm: sáng cả đầu vòng lặp chứa dòng cập nhật.
      loops.forEach((l) => { if (l.body.some((i) => scores[i] >= 12)) add(l.head, 9); });
    }
  }
  // Số thập phân/ngưỡng và chữ trong chuỗi in ra khớp nguyên văn mã mẫu
  // (Bài 3: 8.5/6.5, "Giỏi" ↔ "Gioi").
  for (const m of text.matchAll(/\d+\.\d+/g)) {
    lines.forEach((line, i) => { if (line.includes(m[0])) add(i, 7); });
  }
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/"([^"\\]+)"/g)) {
      const words = normText(m[1]).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
      if (words.length && words.every((w) => norm.includes(' ' + w + ' ') || norm.includes(' ' + w + ','))) add(i, 8);
    }
  });
  // Đệ quy: hàm gọi lại chính nó + điều kiện dừng.
  if (hasPhrase('de quy') || hasPhrase('goi lai chinh minh') || hasPhrase('diem dung')) {
    for (const f of fns) {
      for (let i = f.head + 1; i <= f.end; i++) {
        if (new RegExp('\\b' + f.name + '\\s*\\(').test(lines[i])) add(i, 12);
        if (/^\s*if\s*\(.*\)\s*return/.test(lines[i])) add(i, 9);
      }
    }
  }
  // Phép toán chạy tay "7 + 3", "7 % 3" và ngưỡng so sánh "s >= 8":
  // dòng mã chứa đúng toán tử/ngưỡng đó là dòng thể hiện khái niệm.
  const arithOps = new Set([...text.matchAll(/\d\s*([+\-*\/%])\s*\d/g)].map((m) => m[1]));
  for (const op of arithOps) {
    const re = new RegExp('[A-Za-z_]\\w*\\s*\\' + op + '\\s*[A-Za-z_]');
    lines.forEach((line, i) => { if (re.test(code[i]) && !boiler(line)) add(i, 9); });
  }
  for (const m of text.matchAll(/(>=|<=|==|>|<)\s*(\d+(?:\.\d+)?)/g)) {
    const re = new RegExp(m[1].replace('>', '\\>').replace('<', '\\<') + '\\s*' + m[2].replace('.', '\\.') + '\\b');
    lines.forEach((line, i) => { if (re.test(code[i])) add(i, 8); });
  }
  // Dòng nhập/in/khai báo chỉ sáng khi câu giảng nói đúng việc đó; còn
  // lại bị trừ điểm để không thắng dòng thao tác của khái niệm chính.
  const mentionsInput = hasPhrase('nhap') || hasPhrase('doc du lieu') || hasPhrase('doc so') || hasPhrase('doc dong') || /\bcin\b|\bgetline\b|\bfreopen\b/.test(text);
  const mentionsOutput = hasPhrase('in ra') || hasPhrase('xuat') || hasPhrase('in ket qua') || /\bcout\b/.test(text);
  const mentionsDecl = hasPhrase('khai bao') || hasPhrase('kieu du lieu') || hasPhrase('chiec hop') ||
    hasPhrase('tran so') || hasPhrase('ban dau') || hasPhrase('khoi tao') || hasPhrase('mang') ||
    /\bconst\b|\blong long\b/.test(text);
  lines.forEach((line, i) => {
    if (/^\s*cin\s*>>/.test(code[i]) && !mentionsInput) scores[i] -= 9;
    if (/if\s*\(\s*!\(cin/.test(code[i])) scores[i] -= 12;
    if (/^\s*cout\s*<</.test(code[i]) && !mentionsOutput) scores[i] -= 4;
    if (/^\s*(long long|int|double|char|bool|string|vector<[^>]+>|map<[^>]+>|set<[^>]+>|pair<[^>]+>)\s+\w+/.test(code[i]) && !/int main\s*\(/.test(code[i]) && !mentionsDecl) scores[i] -= 6;
  });
  lines.forEach((line, i) => {
    if (boiler(line) && !fastIo) scores[i] = 0;
    // Comment, ngoặc đóng và return 0 cuối main không bao giờ là dòng sáng.
    if (/^\s*\/\//.test(line) || /^\s*\}\s*$/.test(line) || /^\s*return 0;\s*$/.test(line)) scores[i] = 0;
    if (/int main\s*\(/.test(code[i]) && !hasPhrase('ham main') && !hasPhrase('dau main')) scores[i] = 0;
  });
  return { scores, loops, fns };
}
function stageCodePlan(lesson, idx) {
  let plans = stageCodePlanCache.get(lesson);
  if (!plans) {
    const lines = lesson.code.replace(/\s+$/, '').split('\n');
    const total = lines.length;
    const n = lesson.narration.length;
    plans = [];
    if (STAGE_LAB_LESSON_IDS.has(lesson.id)) {
      for (let i = 0; i < n; i++) {
        const end = stageCodeTarget(lesson, i);
        const prev = i > 0 ? stageCodeTarget(lesson, i - 1) : 0;
        const freshStart = Math.max(0, Math.min(prev, end - 1));
        plans.push({ end, fresh: Array.from({ length: end - freshStart }, (_, k) => freshStart + k) });
      }
    } else {
      let prevEnd = 0;
      // Câu mở đầu chưa khớp khái niệm riêng: sáng dòng khái niệm chính
      // của bài (theo tiêu đề), không sáng boilerplate include/using/main.
      const titleScores = stageCodeConceptScores(lesson, lines, lesson.title).scores;
      const titleSeed = titleScores.indexOf(Math.max(...titleScores, 0));
      let prevFresh = titleScores[titleSeed] >= 7 ? [titleSeed]
        : [lines.findIndex((l, i) => i >= 3 && l.trim() && !/^\s*(ios::|cin\.tie|\/\/)/.test(l))].filter((i) => i >= 0);
      for (let i = 0; i < n; i++) {
        const base = stageCodeTarget(lesson, i);
        const override = STAGE_CODE_OVERRIDES[lesson.id] && STAGE_CODE_OVERRIDES[lesson.id][i];
        let fresh;
        if (override) {
          fresh = override.map((d) => d - 1).filter((d) => d >= 0 && d < total);
        } else {
          const { scores, loops, fns } = stageCodeConceptScores(lesson, lines, lesson.narration[i]);
          const maxScore = Math.max(...scores, 0);
          if (maxScore < 7) {
            fresh = prevFresh;
          } else {
            const seed = scores.indexOf(maxScore);
            const picked = new Set([seed]);
            const loop = loops.find((l) => l.head === seed);
            if (loop) loop.body.filter((b) => !/^\s*\}/.test(lines[b])).slice(0, 2).forEach((b) => picked.add(b));
            const owner = loops.find((l) => l.body.includes(seed));
            if (owner) picked.add(owner.head);
            const fn = fns.find((f) => f.head === seed);
            if (fn) [seed + 1, seed + 2].filter((b) => b <= fn.end && lines[b].trim()).forEach((b) => picked.add(b));
            const fnOf = fns.find((f) => seed > f.head && seed <= f.end);
            if (fnOf && /\breturn\b/.test(lines[seed])) picked.add(fnOf.head);
            lines.forEach((line, j) => {
              if (picked.size < 4 && scores[j] >= Math.max(11, maxScore - 2) && Math.abs(j - seed) <= 6) picked.add(j);
            });
            fresh = [...picked].sort((a, b) => a - b).slice(0, 4);
          }
        }
        let end = Math.max(base, prevEnd, (fresh.length ? fresh[fresh.length - 1] + 1 : base));
        if (i === n - 1) end = total; // cửa sổ neo quanh dòng sáng khái niệm của câu tổng kết
        plans.push({ end, fresh });
        prevEnd = end;
        if (fresh.length) prevFresh = fresh;
      }
    }
    stageCodePlanCache.set(lesson, plans);
  }
  return plans[idx];
}
function stageCodeLineHtml(lines, i, fresh) {
  return '<span class="stage-code-line ' + (fresh ? 'is-fresh' : 'is-context') + '">' +
    (lines[i] ? highlightCpp(lines[i]) : ' ') + '</span>';
}
function stageCodeWindowHtml(lines, shown, freshSet) {
  let html = '';
  if (shown.length && shown[0] > 0) {
    html += '<span class="stage-code-line stage-code-ellipsis" aria-label="Phần mã phía trước đã thu gọn">… (mã đầy đủ ở mục 2)</span>';
  }
  for (const i of shown) html += stageCodeLineHtml(lines, i, freshSet.has(i));
  return html;
}
function renderStageCodeTyping(lesson, idx, last, opts) {
  const pre = $('stageTypingCode');
  if (!pre || !lesson.code) return;
  const lines = lesson.code.replace(/\s+$/, '').split('\n');
  const total = lines.length;
  const plan = stageCodePlan(lesson, idx);
  const target = plan.end; // mốc mã đã giới thiệu tới câu này (không lùi)
  const freshSet = new Set(plan.fresh);
  stopStageCodeTyping();
  // Cửa sổ tối đa 9 dòng mã chứa dòng sáng của câu hiện tại, kết thúc ở
  // mốc target; dòng sáng nằm phía trước xa (câu lỗi/mẹo nhắc lại khái
  // niệm cũ) thì cửa sổ neo quanh dòng sáng. Dòng dài xuống dòng mềm trên
  // màn hẹp chiếm hơn một hàng nhìn thấy, nên đo DOM thật và bớt dần dòng
  // ngữ cảnh (không bớt dòng sáng) cho tới khi vừa chiều cao cố định của
  // panel — không bao giờ tràn hay xuất hiện thanh cuộn.
  let end = target;
  let start = Math.max(0, end - STAGE_CODE_WINDOW_LINES);
  if (plan.fresh.length && plan.fresh[0] < start) {
    start = Math.max(0, plan.fresh[0] - 1);
    end = Math.min(total, start + STAGE_CODE_WINDOW_LINES);
    if (end <= plan.fresh[plan.fresh.length - 1]) {
      end = plan.fresh[plan.fresh.length - 1] + 1;
      start = Math.max(0, end - STAGE_CODE_WINDOW_LINES);
    }
  }
  let shown = Array.from({ length: end - start }, (_, k) => start + k);
  const renderInstant = (upto) => {
    const list = upto === undefined ? shown : shown.filter((i) => i < upto);
    pre.innerHTML = stageCodeWindowHtml(lines, list, freshSet);
  };
  renderInstant();
  while (shown.length > 1 && pre.scrollHeight > pre.clientHeight) {
    const cut = shown.findIndex((i) => !freshSet.has(i));
    if (cut < 0) break; // chỉ còn dòng sáng: giữ nguyên, panel overflow hidden
    shown.splice(cut, 1);
    renderInstant();
  }
  // Font mã tải muộn có thể làm dòng xuống dòng mềm thêm: khi font sẵn
  // sàng, tính lại cửa sổ một lần cho vừa panel (hiện ngay, không gõ lại).
  if (document.fonts && document.fonts.ready && document.fonts.status !== 'loaded') {
    document.fonts.ready.then(() => {
      const l = state.currentLesson;
      if (l && l.id === lesson.id && state.narrationIdx === idx && $('stageTypingCode')) {
        renderStageCodeTyping(l, idx, last, { instant: true });
      }
    });
  }
  // Chỉ gõ các dòng mã mới xuất hiện ở cuối cửa sổ khi tiến câu; cửa sổ
  // nhảy/neo lại quanh dòng sáng cũ thì hiện ngay.
  const typingLines = shown.filter((i) => i >= stageCodeShownLines);
  const shouldType = !(opts && opts.instant) && !REDUCED_MOTION && !last &&
    typingLines.length > 0 && stageCodeShownLines >= start && stageCodeShownLines < end &&
    typingLines[0] === stageCodeShownLines;
  if (!shouldType) {
    // Câu cuối, bài đã qua mở lại, quay lại câu trước, giảm chuyển động
    // hoặc đổi bề ngang màn hình: hiện ngay cửa sổ của câu hiện tại.
    renderInstant();
    stageCodeShownLines = target;
    return;
  }
  // Ngữ cảnh hiện ngay, chỉ dòng mới của câu này được gõ từng ký tự.
  renderInstant(stageCodeShownLines);
  let pos = 0;
  let ch = 0;
  let base = pre.innerHTML;
  let pending = 0;
  for (const i of typingLines) pending += lines[i].length + 1;
  // Gõ xong phần mã mới trong khoảng 1,3 giây kể cả khi bấm câu nhanh.
  const step = Math.max(1, Math.ceil(pending / 140));
  stageCodeTypeTimer = setInterval(() => {
    let budget = step;
    while (budget > 0 && pos < typingLines.length) {
      const text = lines[typingLines[pos]];
      const take = Math.min(budget, text.length - ch);
      ch += take;
      budget -= take;
      if (ch >= text.length) {
        base += stageCodeLineHtml(lines, typingLines[pos], freshSet.has(typingLines[pos]));
        pos++;
        ch = 0;
        stageCodeShownLines = typingLines[pos - 1] + 1;
        budget -= 1;
      }
    }
    if (pos >= typingLines.length) {
      stopStageCodeTyping();
      renderInstant();
      stageCodeShownLines = target;
      return;
    }
    pre.innerHTML = base + '<span class="stage-code-line is-fresh">' +
      esc(lines[typingLines[pos]].slice(0, ch)) + '<span class="stage-code-cursor"></span></span>';
  }, 9);
}
/* Đổi bề ngang màn hình (xoay máy, thu cửa sổ): tính lại cửa sổ cho vừa
   panel cố định, hiện ngay không gõ lại. */
let stageCodeLastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === stageCodeLastWidth) return;
  stageCodeLastWidth = window.innerWidth;
  const l = state.currentLesson;
  if (l && $('stageTypingCode')) {
    renderStageCodeTyping(l, state.narrationIdx, state.narrationIdx >= l.narration.length - 1, { instant: true });
  }
});

/* --- Mục "Thử thay đổi tham số" (chỉ Bài 15, trong phần lý thuyết) --- */
function l15LabHtml() {
  const mini = `<div class="l15-mini" aria-hidden="true">
      <img src="/img/teacher-smile.png" alt="">
      <img class="l15-blink" src="/img/teacher-blink.png" alt="">
    </div>`;
  return `
    <div id="sec-lab15">
      <h3>Thử thay đổi tham số</h3>
      <p>Đổi số tùy ý rồi chạy từng bước để xem thuật toán nghĩ gì, hoặc bấm Hiện đáp án để xem kết quả ngay. Đổi tham số sẽ quay về bước 0.</p>

      <section class="l15-lab" aria-label="Trải nghiệm đếm tần suất bằng map">
        <div class="l15-lab-top">
          <div class="l15-badge">A</div>
          <div>
            <h4>Đếm tần suất bằng map</h4>
            <p>Chỉ một dòng <code>dem[x]++</code> cho mỗi phần tử: khóa là giá trị, giá trị đi kèm là số lần xuất hiện.
               Sửa bất kỳ ô nào trong dãy rồi chạy từng bước để xem bảng map đầy dần.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${mini}
          <div class="l15-bubble" id="l15BubbleA" aria-live="polite"></div>
        </div>
        <div class="l15-arr-zone">
          <div class="l15-arr-label">Dãy a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử</span></div>
          <div class="l15-arr" id="l15ArrA"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="l15AddA" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="l15RandA" type="button">🎲 Dãy ngẫu nhiên</button>
            <button class="l15-tool" id="l15ResetA" type="button">↺ Về dãy mẫu</button>
          </div>
        </div>
        <div class="l15-grid">
          <div class="l15-panel">
            <h4>Bảng map <span class="l15-mono">dem</span></h4>
            <p class="l15-sub">Khóa luôn tự sắp xếp tăng dần — đó là tính chất của <b>map</b>.</p>
            <div id="l15MapA"></div>
          </div>
          <div class="l15-panel">
            <h4>Chạy tay từng bước</h4>
            <p class="l15-sub">Xem từng phần tử được đếm vào map như thế nào, đúng như vòng lặp <span class="l15-mono">for (int x : a) dem[x]++;</span></p>
            <div class="l15-step-bar">
              <button class="btn primary" id="l15StepA" type="button">▶ Chạy từng bước</button>
              <button class="btn" id="l15AutoA" type="button" aria-pressed="false">Tự chạy</button>
              <button class="btn" id="l15StopA" type="button" disabled>Đặt lại</button>
              <button class="btn" id="l15RevealA" type="button">Hiện đáp án</button>
              <span class="l15-step-info" id="l15InfoA"></span>
            </div>
            <p class="l15-sub" id="l15NoteA">Bước 0: bảng map đang trống. Chạy từng bước để đếm dần, hoặc bấm Hiện đáp án.</p>
          </div>
        </div>
      </section>

      <section class="l15-lab" aria-label="Trải nghiệm đếm cặp có tổng bằng K">
        <div class="l15-lab-top">
          <div class="l15-badge">B</div>
          <div>
            <h4>Đếm cặp có tổng bằng K</h4>
            <p>Với mỗi <code>x</code>, số bạn đồng hành cần tìm là <code>K − x</code>. Ta hỏi map phụ:
               “đã thấy bao nhiêu số <code>K − x</code> rồi?” — <b>tra trước, chèn x sau</b>.
               Đổi dãy, đổi K, rồi chạy từng bước để thấy từng cặp sáng lên.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${mini}
          <div class="l15-bubble" id="l15BubbleB" aria-live="polite"></div>
        </div>
        <div class="l15-arr-zone">
          <div class="l15-arr-label">Dãy a <span class="l15-hint">— sửa số, thêm hoặc bớt phần tử tùy ý</span></div>
          <div class="l15-arr" id="l15ArrB"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="l15AddB" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="l15RandB" type="button">🎲 Dãy ngẫu nhiên</button>
            <button class="l15-tool" id="l15DupB" type="button">Thử dãy trùng 3 3 3 3 · K = 6</button>
            <button class="l15-tool" id="l15ResetB" type="button">↺ Về dãy mẫu</button>
          </div>
        </div>
        <div class="l15-k-zone">
          <label for="l15KNum">Tổng K =</label>
          <input type="number" id="l15KNum" value="6" min="-30" max="40" step="1" aria-label="Giá trị K">
          <input type="range" id="l15KRange" value="6" min="-10" max="24" step="1" aria-label="Kéo để đổi K">
          <span class="l15-k-formula" id="l15KFormula"></span>
        </div>
        <div class="l15-grid">
          <div class="l15-panel">
            <h4>Bảng map phụ <span class="l15-mono">daThay</span></h4>
            <p class="l15-sub">Chỉ chứa các phần tử <b>đã đi qua</b> — vì thế mỗi cặp chỉ được đếm đúng một lần.</p>
            <div id="l15MapB"></div>
          </div>
          <div class="l15-panel">
            <h4>Biến đếm cặp</h4>
            <p class="l15-sub" id="l15PreviewB"></p>
            <div class="l15-big-count">
              <div class="l15-so" id="l15CapSo">0</div>
              <div><b>cặp</b> đã tìm thấy<small id="l15CapSub">Bấm “Chạy từng bước” để bắt đầu đếm.</small></div>
            </div>
            <div class="l15-pair-list" id="l15PairList"></div>
            <div class="l15-step-bar">
              <button class="btn primary" id="l15StepB" type="button">▶ Chạy từng bước</button>
              <button class="btn" id="l15AutoB" type="button" aria-pressed="false">Tự chạy</button>
              <button class="btn" id="l15StopB" type="button" disabled>Đặt lại</button>
              <button class="btn" id="l15RevealB" type="button">Hiện đáp án</button>
              <span class="l15-step-info" id="l15InfoB"></span>
            </div>
          </div>
        </div>
        <div class="l15-warn">
          <b>Lỗi hay gặp nhất:</b> chèn <code>daThay[x]++</code> <b>trước</b> khi tra <code>daThay[K − x]</code>.
          Khi <code>x = K − x</code> (ví dụ x = 3, K = 6), phần tử sẽ tự ghép cặp với chính nó và đáp án bị thừa.
          Hãy thử dãy <b>3 3 3 3</b> với K = 6 ở trên: đáp án đúng là <b>6 cặp</b> = 0 + 1 + 2 + 3.
        </div>
      </section>

      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <p>Dùng chính hai mục tương tác ở trên để tự kiểm chứng, đừng đoán mò:</p>
        <ol>
          <li>Ở mục A, tạo dãy mà một giá trị xuất hiện đúng <code>4</code> lần — cột tần suất của khóa đó dài nhất chưa?</li>
          <li>Ở mục B, giữ dãy <code>1 5 7 -1 5</code> và kéo K từ <code>6</code> lên <code>12</code>: còn cặp nào không? Vì sao?</li>
          <li>Thêm một số <code>3</code> nữa vào dãy <code>3 3 3 3</code> (K = 6): số cặp tăng thêm bao nhiêu? Giải thích bằng bảng <code>daThay</code>.</li>
        </ol>
      </section>
    </div>`;
}

const L15_MAXN = 12;
const L15_SAMPLE_A = [2, 5, 2, 8, 5, 2];
const L15_SAMPLE_B = [1, 5, 7, -1, 5];
let l15ArrA = L15_SAMPLE_A.slice();
let l15ArrB = L15_SAMPLE_B.slice();
let l15K = 6;
let l15StepperA = null;
let l15StepperB = null;

function l15ClampVal(v) {
  v = parseInt(v, 10);
  if (isNaN(v)) return 0;
  return Math.max(-99, Math.min(99, v));
}
function l15FreqOf(arr, upto) {
  const m = new Map();
  const n = upto === undefined ? arr.length : upto;
  for (let i = 0; i < n; i++) m.set(arr[i], (m.get(arr[i]) || 0) + 1);
  return m;
}
function l15SortedEntries(m) {
  return Array.from(m.entries()).sort((a, b) => a[0] - b[0]);
}
function l15MapTableHTML(m, opts) {
  opts = opts || {};
  const entries = l15SortedEntries(m);
  if (!entries.length) return '<div class="l15-map-rong">' + (opts.empty || 'Map đang trống.') + '</div>';
  const max = Math.max.apply(null, entries.map((e) => e[1]));
  let html = '<table class="l15-map-table"><thead><tr><th>Khóa</th><th></th><th>Số lần</th>' +
    (opts.bar ? '<th>Tần suất</th>' : '') + '</tr></thead><tbody>';
  entries.forEach((e) => {
    const fresh = opts.freshKey === e[0];
    html += '<tr' + (fresh ? ' class="l15-vua-doi"' : '') + '>' +
      '<td><span class="l15-key-chip">' + e[0] + '</span></td>' +
      '<td class="l15-expr">' + opts.name + '[' + e[0] + '] =</td>' +
      '<td><span class="l15-count-num">' + e[1] + '</span></td>' +
      (opts.bar ? '<td><div class="l15-bar-track"><div class="l15-bar-fill" style="width:' +
        Math.round((e[1] / max) * 100) + '%"></div></div></td>' : '') +
      '</tr>';
  });
  return html + '</tbody></table>';
}
function l15RenderArr(container, arr, st, onChange) {
  container.innerHTML = '';
  arr.forEach((v, i) => {
    const cell = document.createElement('div');
    cell.className = 'l15-cell' +
      (st.current === i ? ' l15-dang-xet' : '') +
      (st.doneUpTo !== undefined && i < st.doneUpTo && st.current !== i ? ' l15-da-xet' : '') +
      (st.paired && st.paired.indexOf(i) !== -1 ? ' l15-cap-dung' : '');
    cell.innerHTML =
      '<span class="l15-tick">✓</span><span class="l15-idx">a[' + i + ']</span>' +
      '<span class="l15-box"><input type="number" value="' + v + '" min="-99" max="99" ' +
      'aria-label="Phần tử a[' + i + ']">' +
      '<button type="button" class="l15-xoa" aria-label="Bớt phần tử a[' + i + ']" title="Bớt phần tử này">×</button></span>';
    const input = cell.querySelector('input');
    // Cập nhật bảng ngay khi gõ (sự kiện input), không đợi rời ô: chỉ nhận
    // số nguyên hoàn chỉnh; ô rỗng, dấu "-" đang gõ dở hoặc giá trị không
    // hợp lệ thì giữ nguyên giá trị cũ, bảng không vỡ, gõ tiếp vẫn được.
    // onChange({live:true}) chỉ vẽ lại bảng/kết quả, không vẽ lại dãy ô
    // nhập nên con trỏ và focus không bị mất giữa chừng.
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!/^-?\d+$/.test(raw)) return;
      arr[i] = l15ClampVal(raw);
      onChange({ live: true, index: i });
    });
    // Rời ô (hoặc Enter): chuẩn hoá giá trị hiển thị (rỗng/không hợp lệ
    // thành 0, ngoài khoảng -99..99 thì kẹp lại) rồi vẽ lại toàn bộ.
    input.addEventListener('change', () => { arr[i] = l15ClampVal(input.value); onChange(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    cell.querySelector('.l15-xoa').addEventListener('click', () => {
      if (arr.length > 1) { arr.splice(i, 1); onChange(); }
    });
    container.appendChild(cell);
  });
}
function l15MakeStepper(cfg) {
  let pos = -1;
  let timer = null;
  let auto = false;
  function refresh() {
    const total = cfg.total();
    cfg.btn.textContent = pos < 0 ? '▶ Chạy từng bước'
      : (pos >= total - 1 ? '↺ Chạy lại từ đầu' : 'Bước tiếp →');
    cfg.stopBtn.disabled = pos < 0;
    cfg.autoBtn.textContent = auto ? '⏸ Dừng' : 'Tự chạy';
    cfg.autoBtn.setAttribute('aria-pressed', auto ? 'true' : 'false');
    if (cfg.revealBtn) cfg.revealBtn.disabled = total <= 0 || pos >= total - 1;
  }
  function setAuto(on) {
    auto = on;
    if (timer) { clearInterval(timer); timer = null; }
    if (on) {
      timer = setInterval(() => {
        if (pos >= cfg.total() - 1) { setAuto(false); refresh(); return; }
        advance();
      }, REDUCED_MOTION ? 1600 : 1400);
    }
    refresh();
  }
  function advance() {
    if (pos >= cfg.total() - 1) pos = -1;
    pos++;
    cfg.onStep(pos);
    refresh();
  }
  cfg.btn.addEventListener('click', () => { setAuto(false); advance(); });
  cfg.autoBtn.addEventListener('click', () => {
    if (auto) { setAuto(false); return; }
    if (pos >= cfg.total() - 1) { pos = -1; cfg.onReset(); }
    setAuto(true);
  });
  cfg.stopBtn.addEventListener('click', () => {
    setAuto(false); pos = -1; cfg.onReset(); refresh();
  });
  function reveal() {
    const total = cfg.total();
    if (total <= 0) return;
    setAuto(false);
    pos = total - 1;
    cfg.onStep(pos);
    refresh();
  }
  if (cfg.revealBtn) cfg.revealBtn.addEventListener('click', reveal);
  return {
    reset: () => { setAuto(false); pos = -1; refresh(); },
    destroy: () => { if (timer) { clearInterval(timer); timer = null; } auto = false; },
    reveal,
  };
}

function l15RenderA(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  /* Bước 0 (chưa chạy): map trống, chưa lộ tần suất cuối. */
  const upto = stepping ? stepPos + 1 : 0;
  const m = l15FreqOf(l15ArrA, upto);
  if (opts && opts.keepArr) {
    // Đang gõ dở: giữ nguyên dãy ô nhập (focus/con trỏ), chỉ bỏ vệt
    // đang-xét của bước chạy dở; bảng map vẽ lại ngay bên dưới.
    document.querySelectorAll('#l15ArrA .l15-cell').forEach((c) =>
      c.classList.remove('l15-dang-xet', 'l15-da-xet', 'l15-cap-dung'));
  } else {
    l15RenderArr($('l15ArrA'), l15ArrA,
      { current: stepping ? stepPos : -1, doneUpTo: stepping ? stepPos : undefined },
      (o) => { l15StepperA.reset(); l15RenderA(undefined, o && o.live ? { keepArr: true } : undefined); });
  }
  $('l15MapA').innerHTML = l15MapTableHTML(m, {
    name: 'dem', bar: true,
    freshKey: stepping ? l15ArrA[stepPos] : undefined,
    empty: 'Map đang trống — chưa đếm phần tử nào.',
  });
  const bubble = $('l15BubbleA');
  if (stepping) {
    const x = l15ArrA[stepPos];
    const before = l15FreqOf(l15ArrA, stepPos).get(x) || 0;
    bubble.innerHTML = 'Đang xét <code>a[' + stepPos + '] = ' + x + '</code>: ' +
      (before === 0
        ? 'khóa <b>' + x + '</b> chưa có trong map, <code>dem[' + x + ']</code> bắt đầu từ 0 rồi tăng lên <b>1</b>.'
        : '<code>dem[' + x + ']</code> tăng từ <b>' + before + '</b> lên <b>' + (before + 1) + '</b>.') +
      (stepPos === l15ArrA.length - 1 ? ' Hết dãy rồi — bảng map này chính là kết quả cuối cùng!' : '');
    $('l15InfoA').textContent = 'Bước ' + (stepPos + 1) + ' / ' + l15ArrA.length;
    $('l15NoteA').textContent = 'Bảng map đang hiện trạng thái sau bước ' + (stepPos + 1) +
      ' (mới đếm ' + upto + ' phần tử đầu). Sửa dãy sẽ quay về bước 0.';
  } else {
    bubble.innerHTML = 'Nhiệm vụ: đếm mỗi giá trị trong dãy <b>' + l15ArrA.length + ' phần tử</b> xuất hiện bao nhiêu lần bằng một dòng <code>dem[x]++</code> cho mỗi phần tử. ' +
      'Theo em, giá trị nào sẽ xuất hiện nhiều nhất? Bấm <b>Chạy từng bước</b> để xem Thầy đếm từng phần tử, hoặc <b>Hiện đáp án</b> để xem bảng map cuối cùng ngay.';
    $('l15InfoA').textContent = 'Bước 0 / ' + l15ArrA.length;
    $('l15NoteA').textContent = 'Bước 0: bảng map đang trống. Chạy từng bước để đếm dần, hoặc bấm Hiện đáp án.';
  }
}

/* Chạy thuật toán thật đến hết bước `upto` (số phần tử đã xử lý).
   Trả về {seen, cap, pairs:[{j,i}], last:{...}} — tra trước, chèn sau. */
function l15RunPairs(upto) {
  const seen = new Map();
  let cap = 0;
  const pairs = [];
  let last = null;
  for (let i = 0; i < upto; i++) {
    const x = l15ArrB[i];
    const need = l15K - x;
    const found = seen.get(need) || 0;
    for (let j = 0; j < i; j++) if (l15ArrB[j] === need) pairs.push({ j, i });
    cap += found;
    last = { i, x, need, found, capAfter: cap };
    seen.set(x, (seen.get(x) || 0) + 1); /* chèn SAU khi tra */
  }
  return { seen, cap, pairs, last };
}
function l15RenderB(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  const upto = stepping ? stepPos + 1 : 0;
  const st = l15RunPairs(upto);
  const total = l15RunPairs(l15ArrB.length).cap;
  const pairedIdx = [];
  if (stepping && st.last && st.last.found > 0) {
    pairedIdx.push(stepPos);
    st.pairs.forEach((p) => { if (p.i === stepPos) pairedIdx.push(p.j); });
  }
  if (opts && opts.keepArr) {
    document.querySelectorAll('#l15ArrB .l15-cell').forEach((c) =>
      c.classList.remove('l15-dang-xet', 'l15-da-xet', 'l15-cap-dung'));
  } else {
    l15RenderArr($('l15ArrB'), l15ArrB,
      { current: stepping ? stepPos : -1, doneUpTo: stepping ? stepPos : undefined, paired: pairedIdx },
      (o) => { l15StepperB.reset(); l15RenderB(undefined, o && o.live ? { keepArr: true } : undefined); });
  }
  $('l15MapB').innerHTML = l15MapTableHTML(st.seen, {
    name: 'daThay', bar: false,
    freshKey: stepping ? l15ArrB[stepPos] : undefined,
    empty: stepping ? 'Chưa có phần tử nào được chèn.'
      : 'Map phụ đang trống — bấm “Chạy từng bước” để bắt đầu chèn từng phần tử sau khi tra.',
  });
  $('l15KFormula').textContent = 'cần cặp (x, ' + l15K + ' − x)';
  /* Bước 0 chưa lộ tổng số cặp; chỉ khi đã chạy tới cuối mới hiện đáp án. */
  $('l15PreviewB').innerHTML = stepping && stepPos === l15ArrB.length - 1
    ? 'Đáp án của dãy và K hiện tại là <b>' + total + ' cặp</b> — vừa đếm xong ở bước cuối.'
    : 'Đếm số cặp (i &lt; j) có tổng bằng K. Bấm <b>Chạy từng bước</b> để đếm dần, hoặc <b>Hiện đáp án</b> để xem tổng số cặp ngay.';
  const capEl = $('l15CapSo');
  capEl.textContent = stepping ? st.cap : 0;
  if (stepping && st.last.found > 0 && !REDUCED_MOTION) {
    capEl.classList.remove('l15-nhay'); void capEl.offsetWidth; capEl.classList.add('l15-nhay');
  }
  $('l15CapSub').textContent = stepping
    ? (stepPos === l15ArrB.length - 1
      ? 'Đã xét hết dãy — đây là đáp án cuối cùng.'
      : 'Đang đếm… còn ' + (l15ArrB.length - stepPos - 1) + ' phần tử nữa.')
    : 'Bấm “Chạy từng bước” để bắt đầu đếm.';
  $('l15PairList').innerHTML = st.pairs.length
    ? st.pairs.map((p) =>
      '<span class="l15-pair-tag">a[' + p.j + '] + a[' + p.i + '] = ' +
      l15ArrB[p.j] + ' + ' + l15ArrB[p.i] + ' = ' + l15K + '</span>').join('')
    : '<span class="l15-pair-trong">' + (stepping ? 'Chưa tìm thấy cặp nào.' : 'Các cặp tìm được sẽ hiện ở đây.') + '</span>';
  const bubble = $('l15BubbleB');
  if (stepping) {
    const L = st.last;
    const selfTrap = L.x === L.need;
    bubble.innerHTML =
      'Xét <code>a[' + L.i + '] = ' + L.x + '</code>: cần bạn đồng hành <code>' + l15K + ' − ' + L.x +
      ' = ' + L.need + '</code>. Tra map phụ <b>trước</b>: <code>daThay[' + L.need + '] = ' + L.found + '</code>' +
      (L.found > 0
        ? ' → cộng thêm <b>' + L.found + ' cặp</b>, biến đếm thành <b>' + L.capAfter + '</b>. Các ô viền xanh đậm là những cặp vừa tìm thấy!'
        : ' → chưa có cặp nào với phần tử này.') +
      ' Sau đó mới chèn: <code>daThay[' + L.x + ']</code> tăng lên <b>' + st.seen.get(L.x) + '</b>.' +
      (selfTrap ? ' Chú ý: ở đây <code>x = K − x</code> nên <b>tra trước khi chèn</b> là điều kiện sống còn — chèn trước là tự ghép cặp với chính mình!' : '') +
      (stepPos === l15ArrB.length - 1 ? ' <b>Xong! Tổng cộng ' + st.cap + ' cặp.</b>' : '');
    $('l15InfoB').textContent = 'Bước ' + (stepPos + 1) + ' / ' + l15ArrB.length;
  } else {
    bubble.innerHTML = 'Nhiệm vụ: với <b>K = ' + l15K + '</b>, đếm xem dãy hiện tại có bao nhiêu cặp tổng bằng K. ' +
      'Bấm <b>Chạy từng bước</b> để xem vì sao Thầy luôn <b>tra map trước, chèn sau</b>, hoặc <b>Hiện đáp án</b> để xem tổng số cặp ngay.';
    $('l15InfoB').textContent = 'Bước 0 / ' + l15ArrB.length;
  }
}
function l15SetK(v) {
  const parsed = parseInt(v, 10);
  l15K = Math.max(-30, Math.min(40, isNaN(parsed) ? 0 : parsed));
  $('l15KNum').value = l15K;
  $('l15KRange').value = Math.max(-10, Math.min(24, l15K));
  l15StepperB.reset();
  l15RenderB();
}
function l15DestroyLabs() {
  if (l15StepperA) { l15StepperA.destroy(); l15StepperA = null; }
  if (l15StepperB) { l15StepperB.destroy(); l15StepperB = null; }
}
function l15InitLabs() {
  if (!$('l15ArrA')) return;
  l15StepperA = l15MakeStepper({
    btn: $('l15StepA'), autoBtn: $('l15AutoA'), stopBtn: $('l15StopA'), revealBtn: $('l15RevealA'),
    total: () => l15ArrA.length,
    onStep: (i) => l15RenderA(i),
    onReset: () => l15RenderA(),
  });
  $('l15AddA').addEventListener('click', () => {
    if (l15ArrA.length < L15_MAXN) { l15ArrA.push(1 + Math.floor(Math.random() * 9)); l15StepperA.reset(); l15RenderA(); }
  });
  $('l15RandA').addEventListener('click', () => {
    l15ArrA = Array.from({ length: 6 }, () => 1 + Math.floor(Math.random() * 9));
    l15StepperA.reset(); l15RenderA();
  });
  $('l15ResetA').addEventListener('click', () => {
    l15ArrA = L15_SAMPLE_A.slice(); l15StepperA.reset(); l15RenderA();
  });
  l15RenderA();

  l15StepperB = l15MakeStepper({
    btn: $('l15StepB'), autoBtn: $('l15AutoB'), stopBtn: $('l15StopB'), revealBtn: $('l15RevealB'),
    total: () => l15ArrB.length,
    onStep: (i) => l15RenderB(i),
    onReset: () => l15RenderB(),
  });
  $('l15KNum').value = l15K;
  $('l15KRange').value = Math.max(-10, Math.min(24, l15K));
  $('l15KNum').addEventListener('input', function () {
    if (this.value === '' || this.value === '-') return; /* đang gõ dở */
    l15SetK(this.value);
  });
  $('l15KNum').addEventListener('change', function () { l15SetK(this.value); });
  $('l15KRange').addEventListener('input', function () { l15SetK(this.value); });
  $('l15AddB').addEventListener('click', () => {
    if (l15ArrB.length < L15_MAXN) { l15ArrB.push(Math.floor(Math.random() * 11) - 2); l15StepperB.reset(); l15RenderB(); }
  });
  $('l15RandB').addEventListener('click', () => {
    l15ArrB = Array.from({ length: 6 }, () => Math.floor(Math.random() * 11) - 2);
    l15StepperB.reset(); l15RenderB();
  });
  $('l15DupB').addEventListener('click', () => { l15ArrB = [3, 3, 3, 3]; l15SetK(6); });
  $('l15ResetB').addEventListener('click', () => { l15ArrB = L15_SAMPLE_B.slice(); l15SetK(6); });
  l15RenderB();
}

/* --- Mục "Thử thay đổi tham số" Bài 9 / 11 / 17 / 22 / 27 / 29 (đợt 1) ---
   Cùng mẫu Bài 15 đã duyệt: lab nằm trong mục 1 Lý thuyết sau "Chạy tay
   từng bước", sửa tham số cập nhật ngay khi gõ (không mất focus, giá trị
   rỗng/tạm thời giữ cũ, rời ô thì chuẩn hoá + kẹp khoảng), nút Chạy từng
   bước / Bước tiếp / Quay lại / Làm lại, bong bóng Thầy Sinh giải thích
   trạng thái từng bước. Tông 6 màu trường qua biến CSS sẵn có, không CDN,
   giảm chuyển động thì không hiệu ứng thừa (CSS lo phần đó).
   Điểm gắn tổng quát: bảng LESSON_LABS theo lesson id ở cuối khối này —
   nhóm sau thêm bài chỉ cần viết html/init/destroy rồi đăng ký một dòng,
   renderLessonBody/buildLessonStage/renderLesson không phải sửa nữa. */

/* Thuật toán thuần của các lab (không đụng DOM) — kiểm chứng brute-force
   trích đúng đoạn này từ app.js để đối chiếu, nên đừng tách rời hai nơi. */
/* LAB-PURE-BEGIN */
function lab9SieveSteps(N) {
  const crossed = new Array(N + 1).fill(false);
  const steps = [];
  for (let p = 2; p * p <= N; p++) {
    if (crossed[p]) continue; /* p đã bị gạch => p là hợp số, bỏ qua */
    const multiples = [];
    const newly = [];
    for (let j = p * p; j <= N; j += p) {
      multiples.push(j);
      if (!crossed[j]) { crossed[j] = true; newly.push(j); }
    }
    steps.push({ p, multiples, newly, crossedAfter: crossed.slice() });
  }
  const primes = [];
  for (let i = 2; i <= N; i++) if (!crossed[i]) primes.push(i);
  return { steps, primes };
}
function lab17IsSorted(a) {
  for (let i = 1; i < a.length; i++) if (a[i] < a[i - 1]) return false;
  return true;
}
function lab17SearchSteps(a, x) {
  let l = 0;
  let r = a.length - 1;
  const steps = [];
  let found = -1;
  while (l <= r) {
    const mid = l + Math.floor((r - l) / 2); /* tránh tràn như lý thuyết */
    const cmp = a[mid] === x ? 0 : (a[mid] < x ? -1 : 1);
    steps.push({ l, r, mid, val: a[mid], cmp });
    if (cmp === 0) { found = mid; break; }
    if (cmp < 0) l = mid + 1; else r = mid - 1;
  }
  let lower = a.length;
  let upper = a.length;
  for (let i = 0; i < a.length; i++) {
    if (lower === a.length && a[i] >= x) lower = i;
    if (upper === a.length && a[i] > x) upper = i;
  }
  return { steps, found, lower, upper };
}
function lab11PowSteps(a, b, m) {
  let res = 1 % m;
  let base = ((a % m) + m) % m;
  const bits = b.toString(2);
  if (b === 0) return { steps: [{ i: -1, bit: 0, resBefore: res, baseBefore: base, resAfter: res, baseAfter: base }], result: res, bits };
  const steps = [];
  let bb = b;
  let i = 0;
  while (bb > 0) {
    const bit = bb & 1;
    const resBefore = res;
    const baseBefore = base;
    if (bit === 1) res = (res * base) % m;
    const resAfter = res;
    base = (base * base) % m;
    steps.push({ i, bit, resBefore, baseBefore, resAfter, baseAfter: base });
    bb >>= 1;
    i++;
  }
  return { steps, result: res, bits };
}
function lab11PowBrute(a, b, m) {
  let r = 1 % m;
  const base = ((a % m) + m) % m;
  for (let i = 0; i < b; i++) r = (r * base) % m;
  return r;
}
/* --- Bài 22: sắp xếp nổi bọt theo comparator ---
   cmpBefore(x, y, mode) đúng nghĩa comparator C++: trả true khi x phải
   đứng trước y. Mỗi bước là một lần so hai phần tử kề nhau a[j], a[j+1]:
   đổi chỗ khi cmpBefore(a[j+1], a[j]) đúng. Hết một lượt, phần tử ở cuối
   lượt đã đúng vị trí (lockedFrom là vị trí đầu tiên đã khóa). */
function lab22CmpBefore(x, y, mode) {
  if (mode === 'desc') return x > y;
  if (mode === 'abs') {
    if (Math.abs(x) !== Math.abs(y)) return Math.abs(x) < Math.abs(y);
    return x < y; /* trị tuyệt đối bằng nhau: số nhỏ hơn đứng trước */
  }
  if (mode === 'even') {
    const px = Math.abs(x) % 2;
    const py = Math.abs(y) % 2;
    if (px !== py) return px < py; /* chẵn (0) trước lẻ (1) */
    return x < y; /* cùng chẵn/lẻ: tăng dần */
  }
  return x < y; /* 'asc' */
}
function lab22SortSteps(arr, mode) {
  const a = arr.slice();
  const steps = [];
  let swaps = 0;
  for (let end = a.length - 1; end >= 1; end--) {
    for (let j = 0; j < end; j++) {
      const left = a[j];
      const right = a[j + 1];
      const swap = lab22CmpBefore(right, left, mode);
      if (swap) { a[j] = right; a[j + 1] = left; swaps++; }
      steps.push({
        pass: a.length - end, end, j, left, right, swap,
        arrAfter: a.slice(),
        lockedFrom: j === end - 1 ? end : end + 1,
      });
    }
  }
  return { steps, sorted: a.slice(), swaps, comparisons: steps.length };
}

/* --- Bài 27: BFS/DFS loang trên lưới đất (1) / nước (0) ---
   Đánh dấu khoảng cách ngay khi đưa ô vào hàng đợi/ngăn xếp để mỗi ô
   chỉ vào một lần. BFS: lấy từ đầu hàng đợi, dist là số bước ngắn nhất.
   DFS: lấy từ đỉnh ngăn xếp, dist là độ sâu theo cây loang. Thứ tự xét
   4 ô kề: trên, dưới, trái, phải (đúng dx/dy của mã mẫu); DFS đẩy vào
   ngăn xếp theo thứ tự ngược để ô trên được lấy ra trước. Bước 0 là
   khởi tạo (đưa ô bắt đầu vào), các bước sau mỗi bước lấy một ô ra xét. */
const LAB27_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
function lab27Steps(grid, start, mode) {
  const R = grid.length;
  const C = grid[0].length;
  const dist = grid.map((row) => row.map(() => -1));
  const processed = [];
  const doneSet = new Set();
  const key = (r, c) => r * C + c;
  const frontier = [[start[0], start[1]]];
  dist[start[0]][start[1]] = 0;
  const snap = (type, current, added) => ({
    type, current, added,
    frontier: frontier.map((p) => p.slice()),
    processed: processed.map((p) => p.slice()),
    dist: dist.map((row) => row.slice()),
  });
  const steps = [snap('init', null, [[start[0], start[1]]])];
  while (frontier.length) {
    const cur = mode === 'dfs' ? frontier.pop() : frontier.shift();
    processed.push(cur);
    doneSet.add(key(cur[0], cur[1]));
    const fresh = [];
    for (const d of LAB27_DIRS) {
      const nr = cur[0] + d[0];
      const nc = cur[1] + d[1];
      if (nr < 0 || nr >= R || nc < 0 || nc >= C) continue;
      if (!grid[nr][nc] || dist[nr][nc] !== -1) continue;
      dist[nr][nc] = dist[cur[0]][cur[1]] + 1;
      fresh.push([nr, nc]);
    }
    const pushOrder = mode === 'dfs' ? fresh.slice().reverse() : fresh;
    for (const p of pushOrder) frontier.push(p);
    steps.push(snap('pop', cur.slice(), fresh));
  }
  let maxDist = 0;
  for (const row of dist) for (const v of row) if (v > maxDist) maxDist = v;
  return { steps, dist, order: processed, visited: processed.length, maxDist };
}
function lab27Islands(grid) {
  const R = grid.length;
  const C = grid[0].length;
  const seen = grid.map((row) => row.map(() => false));
  const sizes = [];
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      if (!grid[r][c] || seen[r][c]) continue;
      let size = 0;
      const stack = [[r, c]];
      seen[r][c] = true;
      while (stack.length) {
        const cur = stack.pop();
        size++;
        for (const d of LAB27_DIRS) {
          const nr = cur[0] + d[0];
          const nc = cur[1] + d[1];
          if (nr < 0 || nr >= R || nc < 0 || nc >= C) continue;
          if (!grid[nr][nc] || seen[nr][nc]) continue;
          seen[nr][nc] = true;
          stack.push([nr, nc]);
        }
      }
      sizes.push(size);
    }
  }
  return { count: sizes.length, sizes };
}

/* --- Bài 29: BFS/DFS đồ thị vô hướng, đếm thành phần liên thông ---
   Đỉnh đánh số 1..n, danh sách kề sắp tăng dần. Loang từ đỉnh bắt đầu
   trước; hàng đợi/ngăn xếp rỗng mà còn đỉnh chưa thăm thì bắt đầu thành
   phần mới từ đỉnh chưa thăm nhỏ nhất. Mỗi thành phần có một bước khởi
   tạo (đưa đỉnh gốc vào) rồi mỗi bước lấy một đỉnh ra xét. Đánh dấu
   thành phần + khoảng cách ngay khi đưa đỉnh vào hàng đợi/ngăn xếp. */
function lab29Adjacency(n, edges) {
  const adj = Array.from({ length: n + 1 }, () => []);
  const seen = new Set();
  for (const e of edges) {
    const u = Math.min(e[0], e[1]);
    const v = Math.max(e[0], e[1]);
    if (u === v || u < 1 || v > n) continue;
    const k = u + '-' + v;
    if (seen.has(k)) continue;
    seen.add(k);
    adj[u].push(v);
    adj[v].push(u);
  }
  for (let u = 1; u <= n; u++) adj[u].sort((x, y) => x - y);
  return adj;
}
function lab29Steps(n, edges, start, mode) {
  const adj = lab29Adjacency(n, edges);
  const compOf = new Array(n + 1).fill(-1);
  const dist = new Array(n + 1).fill(-1);
  const order = [];
  const steps = [];
  let frontier = [];
  let comp = -1;
  const snap = (type, current, added, root) => ({
    type, current, added, root, comp,
    frontier: frontier.slice(),
    order: order.slice(),
    compOf: compOf.slice(),
    dist: dist.slice(),
  });
  const roots = [start];
  for (let u = 1; u <= n; u++) if (u !== start) roots.push(u);
  for (const root of roots) {
    if (compOf[root] !== -1) continue;
    comp++;
    compOf[root] = comp;
    dist[root] = 0;
    frontier = [root];
    steps.push(snap('init', null, [root], root));
    while (frontier.length) {
      const u = mode === 'dfs' ? frontier.pop() : frontier.shift();
      order.push(u);
      const fresh = [];
      for (const v of adj[u]) {
        if (compOf[v] !== -1) continue;
        compOf[v] = comp;
        dist[v] = dist[u] + 1;
        fresh.push(v);
      }
      const pushOrder = mode === 'dfs' ? fresh.slice().reverse() : fresh;
      for (const v of pushOrder) frontier.push(v);
      steps.push(snap('pop', u, fresh, root));
    }
  }
  const components = [];
  for (let c = 0; c <= comp; c++) {
    components.push(order.filter((u) => compOf[u] === c).sort((x, y) => x - y));
  }
  return { steps, adj, order, compOf, dist, compCount: comp + 1, components };
}

/* --- Bài 16: tổng tiền tố + mảng hiệu (chỉ số 1-based như bài giảng) ---
   arr là mảng JS 0-based nhưng vị trí hiển thị là 1..n. pref[0] = 0,
   pref[i] = pref[i-1] + a[i]; tổng đoạn [l, r] = pref[r] - pref[l-1].
   Mảng hiệu: diff[l] += v, diff[r+1] -= v (diff cỡ n+2 để có diff[n+1]
   khi r = n), cộng dồn diff rồi cộng vào a được mảng khôi phục. */
function lab16Steps(arr, l, r, v, mode) {
  const n = arr.length;
  const pref = [0];
  for (let i = 1; i <= n; i++) pref.push(pref[i - 1] + arr[i - 1]);
  const diff = new Array(n + 2).fill(0);
  diff[l] += v;
  diff[r + 1] -= v;
  const restored = [];
  let cur = 0;
  for (let i = 1; i <= n; i++) { cur += diff[i]; restored.push(arr[i - 1] + cur); }
  const steps = [];
  if (mode === 'diff') {
    steps.push({ type: 'markL', diffShown: diff.map((x, i) => (i === l ? x : 0)), cur: 0, restoredShown: [] });
    steps.push({ type: 'markR', diffShown: diff.slice(), cur: 0, restoredShown: [] });
    let c = 0;
    const shown = [];
    for (let i = 1; i <= n; i++) {
      c += diff[i];
      shown.push(arr[i - 1] + c);
      steps.push({ type: 'recover', i, diffShown: diff.slice(), cur: c, restoredShown: shown.slice() });
    }
  } else {
    for (let i = 1; i <= n; i++) steps.push({ type: 'build', i, prefShown: pref.slice(0, i + 1) });
    steps.push({ type: 'query', i: n, prefShown: pref.slice() });
  }
  return { steps, pref, diff, restored, segSum: pref[r] - pref[l - 1] };
}

/* --- Bài 18: hai con trỏ đếm cặp tổng K + cửa sổ trượt tổng ≤ S ---
   Đếm cặp: mảng đã sắp xếp tăng dần; a[l] + a[r] = K thì đếm số lượng
   trùng hai đầu rồi nhân cntL*cntR (a[l] = a[r] thì cnt*(cnt-1)/2),
   đúng lưu ý số trùng của bài giảng. Cửa sổ: số không âm, r mở rộng,
   tổng vượt S thì l thu hẹp (trừ phần tử bị loại) tới khi hợp lệ. */
function lab18PairSteps(a, K) {
  let l = 0;
  let r = a.length - 1;
  let total = 0;
  const pairs = [];
  const steps = [];
  while (l < r) {
    const sum = a[l] + a[r];
    if (sum === K) {
      let cntL = 0;
      let cntR = 0;
      const addedPairs = [];
      if (a[l] === a[r]) {
        const cnt = r - l + 1;
        for (let i = l; i <= r; i++) for (let j = i + 1; j <= r; j++) addedPairs.push([i, j]);
        steps.push({ l, r, sum, action: 'matchAll', cntL: cnt, cntR: cnt, added: cnt * (cnt - 1) / 2, addedPairs, totalAfter: total + cnt * (cnt - 1) / 2, lAfter: l, rAfter: r });
        total += cnt * (cnt - 1) / 2;
        pairs.push(...addedPairs);
        break;
      }
      while (l + cntL <= r && a[l + cntL] === a[l]) cntL++;
      while (r - cntR >= l && a[r - cntR] === a[r]) cntR++;
      for (let i = l; i < l + cntL; i++) for (let j = r - cntR + 1; j <= r; j++) addedPairs.push([i, j]);
      total += cntL * cntR;
      pairs.push(...addedPairs);
      steps.push({ l, r, sum, action: 'match', cntL, cntR, added: cntL * cntR, addedPairs, totalAfter: total, lAfter: l + cntL, rAfter: r - cntR });
      l += cntL;
      r -= cntR;
    } else if (sum < K) {
      steps.push({ l, r, sum, action: 'incL', cntL: 0, cntR: 0, added: 0, addedPairs: [], totalAfter: total, lAfter: l + 1, rAfter: r });
      l++;
    } else {
      steps.push({ l, r, sum, action: 'decR', cntL: 0, cntR: 0, added: 0, addedPairs: [], totalAfter: total, lAfter: l, rAfter: r - 1 });
      r--;
    }
  }
  return { steps, total, pairs };
}
function lab18WindowSteps(a, S) {
  let l = 0;
  let sum = 0;
  let best = { len: 0, l: 0, r: -1, sum: 0 };
  const steps = [];
  const snapBest = () => ({ len: best.len, l: best.l, r: best.r, sum: best.sum });
  for (let r = 0; r < a.length; r++) {
    sum += a[r];
    const valid = sum <= S;
    if (valid && r - l + 1 > best.len) best = { len: r - l + 1, l, r, sum };
    steps.push({ type: 'expand', l, r, sum, valid, best: snapBest() });
    while (sum > S && l <= r) {
      const removed = a[l];
      sum -= removed;
      l++;
      const nowValid = sum <= S;
      if (nowValid && l <= r && r - l + 1 > best.len) best = { len: r - l + 1, l, r, sum };
      steps.push({ type: 'shrink', l, r, sum, removed, removedIdx: l - 1, valid: nowValid, best: snapBest() });
    }
  }
  return { steps, best };
}

/* --- Bài 19: tham lam đổi tiền + xếp lịch hoạt động ---
   Đổi tiền: sắp mệnh giá giảm dần, lặp lấy tờ lớn nhất còn vừa (từng tờ
   như chạy tay trong bài). Đáp án tối ưu tính bằng DP để đối chiếu —
   tham lam KHÔNG luôn tối ưu (phản ví dụ 1, 3, 4 đổi 6 của bài giảng).
   Xếp lịch: sắp theo giờ kết thúc tăng dần, chọn việc bắt đầu >= giờ
   kết thúc của việc đã chọn trước (kết thúc sớm nhất, không phải bắt
   đầu sớm nhất); với bài này tham lam cho tối ưu. */
function lab19CoinSteps(denoms, amount) {
  const ds = [...new Set(denoms)].sort((x, y) => y - x);
  let rem = amount;
  const taken = [];
  const steps = [];
  while (rem > 0) {
    const d = ds.find((x) => x <= rem);
    if (d === undefined) {
      steps.push({ type: 'stuck', coin: null, remBefore: rem, remAfter: rem, taken: taken.slice() });
      break;
    }
    taken.push(d);
    steps.push({ type: 'take', coin: d, remBefore: rem, remAfter: rem - d, taken: taken.slice() });
    rem -= d;
  }
  return { steps, denoms: ds, taken, count: taken.length, rem, ok: rem === 0 };
}
function lab19CoinOptimal(denoms, amount) {
  const ds = [...new Set(denoms)].filter((d) => d > 0);
  const dp = new Array(amount + 1).fill(Infinity);
  const pick = new Array(amount + 1).fill(null);
  dp[0] = 0;
  for (let x = 1; x <= amount; x++) {
    for (const d of ds) {
      if (d <= x && dp[x - d] + 1 < dp[x]) { dp[x] = dp[x - d] + 1; pick[x] = d; }
    }
  }
  if (!isFinite(dp[amount])) return { count: null, coins: null };
  const coins = [];
  let x = amount;
  while (x > 0) { coins.push(pick[x]); x -= pick[x]; }
  coins.sort((a, b) => b - a);
  return { count: dp[amount], coins };
}
function lab19ActivitySteps(jobs) {
  const order = jobs.map((j, i) => ({ start: j[0], end: j[1], idx: i }))
    .sort((a, b) => (a.end - b.end) || (a.start - b.start) || (a.idx - b.idx));
  let lastEnd = -Infinity;
  const chosen = [];
  const steps = [];
  for (const job of order) {
    const take = job.start >= lastEnd;
    const lastEndBefore = lastEnd;
    if (take) { chosen.push(job.idx); lastEnd = job.end; }
    steps.push({ job: { start: job.start, end: job.end, idx: job.idx }, take, lastEndBefore, lastEndAfter: lastEnd, chosen: chosen.slice() });
  }
  return { steps, order, chosen, count: chosen.length };
}

/* --- Bài 20: quay lui liệt kê hoán vị 1..n (n nhỏ để cây không bùng nổ) ---
   Ba bước của bài giảng: thử một lựa chọn (used[i] = 1, push), đệ quy
   đi tiếp, hoàn tác (pop, used[i] = 0). Mỗi bước ghi lại đường đi hiện
   tại, các kết quả đã sinh, nút đã vào (visited) và nút đã quay lui
   xong (finished) để tô cây thử-quay lui. */
function lab20PermSteps(n) {
  const steps = [];
  const results = [];
  const path = [];
  const used = new Array(n + 1).fill(false);
  const visited = [];
  const finished = [];
  const snap = (type, val) => ({
    type, val, path: path.slice(), used: used.slice(),
    results: results.map((r) => r.slice()),
    visited: visited.slice(), finished: finished.slice(),
  });
  function bt() {
    if (path.length === n) {
      results.push(path.slice());
      steps.push(snap('result', null));
      return;
    }
    for (let i = 1; i <= n; i++) {
      if (used[i]) continue;
      used[i] = true;
      path.push(i);
      visited.push(path.join('-'));
      steps.push(snap('try', i));
      bt();
      path.pop();
      used[i] = false;
      finished.push(path.concat(i).join('-'));
      steps.push(snap('back', i));
    }
  }
  bt();
  let fact = 1;
  for (let i = 2; i <= n; i++) fact *= i;
  return { steps, results, fact };
}

/* --- Bài 24: knapsack 0/1, bảng dp[i][w] hai chiều ---
   dp[i][w] = giá trị lớn nhất dùng i món đầu, sức chứa w. Mỗi ô so hai
   lựa chọn: không lấy món i (dp[i-1][w]) và lấy món i
   (dp[i-1][w-wi] + vi, chỉ khi wi <= w); bằng nhau thì giữ không lấy.
   Bảng hai chiều để nhìn rõ hai lựa chọn và truy vết; mã mẫu của bài
   nén thành một chiều duyệt sức chứa giảm dần cho cùng đáp án.
   Bước 0 khởi tạo hàng 0 món, sau đó điền từng ô theo hàng, cuối cùng
   truy vết từ dp[n][W] ngược lên: dp[i][cap] khác dp[i-1][cap] thì
   món i đã được lấy. items là mảng [trọng lượng, giá trị]. */
function lab24KnapsackSteps(items, W) {
  const n = items.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(W + 1).fill(0));
  const steps = [{ type: 'init' }];
  for (let i = 1; i <= n; i++) {
    const wi = items[i - 1][0];
    const vi = items[i - 1][1];
    for (let cap = 0; cap <= W; cap++) {
      const skip = dp[i - 1][cap];
      const take = wi <= cap ? dp[i - 1][cap - wi] + vi : null;
      const choice = take !== null && take > skip ? 'take'
        : (take !== null && take === skip ? 'tie' : 'skip');
      dp[i][cap] = choice === 'take' ? take : skip;
      steps.push({ type: 'cell', i, cap, wi, vi, skip, take, choice, value: dp[i][cap] });
    }
  }
  let cap = W;
  const chosen = [];
  const traceCells = [[n, W]];
  for (let i = n; i >= 1; i--) {
    const wi = items[i - 1][0];
    const vi = items[i - 1][1];
    const capBefore = cap;
    const take = dp[i][cap] !== dp[i - 1][cap];
    if (take) { chosen.push(i); cap -= wi; }
    traceCells.push([i - 1, cap]);
    steps.push({
      type: 'trace', i, wi, vi, take, capBefore, capAfter: cap,
      value: dp[i][capBefore], above: dp[i - 1][capBefore],
      chosenSoFar: chosen.slice().sort((x, y) => x - y),
      traceShown: traceCells.map((c) => c.slice()),
    });
  }
  chosen.sort((x, y) => x - y);
  let totalW = 0;
  for (const i of chosen) totalW += items[i - 1][0];
  return { steps, dp, chosen, totalW, totalV: dp[n][W], best: dp[n][W], traceCells };
}

/* --- Bài 25: LIS hai cách của bài giảng ---
   Cách O(n^2): dp[i] = 1 + max{dp[j] : j < i, a[j] < a[i]} (tăng nghiêm
   ngặt), prev[i] là j đạt max đó để truy vết một dãy thật.
   Cách nhanh O(n log n): mảng d, d[k] là phần tử kết thúc nhỏ nhất của
   dãy tăng dài k+1; mỗi x thay vị trí lower_bound (đầu tiên >= x) hoặc
   thêm vào cuối. d chỉ cho đúng ĐỘ DÀI, chưa chắc là dãy con thật
   (bài giảng: [2, 3, 1] cho d = [1, 3] nhưng LIS thật là [2, 3]) nên
   dãy tô sáng luôn lấy từ truy vết dp. */
function lab25LisSteps(a, mode) {
  const n = a.length;
  const dp = new Array(n).fill(1);
  const prev = new Array(n).fill(-1);
  const dpSteps = [];
  for (let i = 0; i < n; i++) {
    const candidates = [];
    let best = 0;
    let bestJ = -1;
    for (let j = 0; j < i; j++) {
      if (a[j] < a[i]) {
        candidates.push(j);
        if (dp[j] >= best) { best = dp[j]; bestJ = j; } /* hòa thì nối sau vị trí muộn hơn: mẫu bài giảng ra [2, 3, 7] */
      }
    }
    dp[i] = best + 1;
    prev[i] = bestJ;
    dpSteps.push({ type: 'dp', i, candidates, bestJ, dpShown: dp.slice(0, i + 1) });
  }
  let end = n ? 0 : -1;
  for (let i = 1; i < n; i++) if (dp[i] > dp[end]) end = i;
  const seqIdx = [];
  for (let k = end; k !== -1; k = prev[k]) seqIdx.push(k);
  seqIdx.reverse();
  const d = [];
  const dSteps = [];
  a.forEach((x, i) => {
    let pos = d.findIndex((v) => v >= x); /* lower_bound: tăng nghiêm ngặt */
    if (pos === -1) pos = d.length;
    const replaced = pos < d.length ? d[pos] : null;
    if (pos === d.length) d.push(x); else d[pos] = x;
    dSteps.push({ type: 'd', i, x, pos, replaced, dAfter: d.slice() });
  });
  return {
    steps: mode === 'd' ? dSteps : dpSteps,
    dp, prev, length: n ? dp[end] : 0,
    seqIdx, seq: seqIdx.map((i) => a[i]),
    dFinal: d.slice(), dpSteps, dSteps,
  };
}

/* --- Bài 26: DP trên lưới đếm đường (chỉ đi xuống / sang phải) ---
   dp[i][j] = dp[i-1][j] + dp[i][j-1]; ô chặn dp = 0; dp[0][0] = 1 nếu
   ô bắt đầu không bị chặn (bị chặn thì mọi ô bằng 0, đúng bài giảng).
   Điền theo hàng tăng dần, cột tăng dần vì ô trên và ô trái phải có
   trước. Sau khi điền, truy vết một đường đi từ đích ngược về bắt đầu:
   ưu tiên đi lên ô trên nếu dp ở đó > 0, không thì sang ô trái.
   blocked là mảng hai chiều boolean. */
function lab26GridSteps(blocked) {
  const R = blocked.length;
  const C = blocked[0].length;
  const dp = Array.from({ length: R }, () => new Array(C).fill(0));
  const steps = [];
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      const up = i > 0 ? dp[i - 1][j] : null;
      const left = j > 0 ? dp[i][j - 1] : null;
      if (blocked[i][j]) {
        dp[i][j] = 0;
        steps.push({ type: 'blocked', i, j, up, left, value: 0 });
      } else if (i === 0 && j === 0) {
        dp[i][j] = 1;
        steps.push({ type: 'start', i, j, up, left, value: 1 });
      } else {
        dp[i][j] = (up || 0) + (left || 0);
        steps.push({ type: 'cell', i, j, up, left, value: dp[i][j] });
      }
    }
  }
  const path = [];
  if (dp[R - 1][C - 1] > 0) {
    let i = R - 1;
    let j = C - 1;
    while (true) {
      path.push([i, j]);
      if (i === 0 && j === 0) break;
      if (i > 0 && dp[i - 1][j] > 0) i--; else j--;
    }
    path.reverse();
    const rev = path.slice().reverse();
    rev.forEach((p, k) => {
      steps.push({
        type: 'trace', i: p[0], j: p[1], fromEnd: k,
        pathShown: rev.slice(0, k + 1).map((q) => q.slice()),
      });
    });
  }
  return { steps, dp, path, total: dp[R - 1][C - 1] };
}

/* --- Bài 30: Dijkstra với hàng đợi ưu tiên (đồ thị vô hướng như mã mẫu) ---
   dist[s] = 0, còn lại vô cùng; lấy (d, u) nhỏ nhất ra khỏi hàng đợi,
   d khác dist[u] là bản ghi cũ thì bỏ qua, ngược lại chốt u và nới lỏng
   từng cạnh kề: dist[v] > d + w thì cập nhật + đẩy bản ghi mới vào.
   Trọng số âm: KHÔNG chạy (Dijkstra không dùng được, phải Bellman-Ford
   như bài giảng) — trả negative để giao diện cảnh báo. Mỗi bước ghi
   dist, hàng đợi (sắp tăng dần để nhìn, đỉnh hàng đợi là phần tử đầu),
   tập đỉnh đã chốt và prev để truy vết đường ngắn nhất. */
function lab30DijkstraSteps(n, edges, source) {
  const adj = Array.from({ length: n + 1 }, () => []);
  const negEdges = edges.filter((e) => e[2] < 0).map((e) => e.slice());
  for (const e of edges) {
    if (e[0] === e[1] || e[0] < 1 || e[1] < 1 || e[0] > n || e[1] > n) continue;
    adj[e[0]].push([e[1], e[2]]);
    adj[e[1]].push([e[0], e[2]]);
  }
  for (let u = 1; u <= n; u++) adj[u].sort((x, y) => x[0] - y[0]);
  if (negEdges.length) {
    return { negative: true, negEdges, adj, steps: [], dist: null, prev: null, settledOrder: [] };
  }
  const dist = new Array(n + 1).fill(Infinity);
  const prev = new Array(n + 1).fill(-1);
  const settled = [];
  dist[source] = 0;
  const pq = [[0, source]];
  const snap = (type, extra) => Object.assign({
    type,
    dist: dist.slice(),
    pq: pq.slice().sort((x, y) => (x[0] - y[0]) || (x[1] - y[1])).map((p) => p.slice()),
    settled: settled.slice(),
    prev: prev.slice(),
  }, extra || {});
  const steps = [snap('init', { u: source })];
  while (pq.length) {
    let mi = 0;
    for (let k = 1; k < pq.length; k++) {
      if (pq[k][0] < pq[mi][0] || (pq[k][0] === pq[mi][0] && pq[k][1] < pq[mi][1])) mi = k;
    }
    const top = pq.splice(mi, 1)[0];
    const d = top[0];
    const u = top[1];
    if (d !== dist[u]) { /* bản ghi cũ trong hàng đợi: bỏ qua */
      steps.push(snap('stale', { u, d }));
      continue;
    }
    settled.push(u);
    steps.push(snap('pop', { u, d }));
    for (const e of adj[u]) {
      const v = e[0];
      const w = e[1];
      const old = dist[v];
      const updated = d + w < old;
      if (updated) {
        dist[v] = d + w;
        prev[v] = u;
        pq.push([dist[v], v]);
      }
      steps.push(snap('relax', { u, v, w, old, newDist: dist[v], updated }));
    }
  }
  return { negative: false, negEdges: [], adj, steps, dist, prev, settledOrder: settled.slice() };
}
function lab30Path(prev, dist, source, target) {
  if (!dist || dist[target] === Infinity) return [];
  const path = [];
  let cur = target;
  while (cur !== -1) {
    path.push(cur);
    if (cur === source) break;
    cur = prev[cur];
  }
  if (path[path.length - 1] !== source) return [];
  return path.reverse();
}

/* --- Bài 1: biến, kiểu dữ liệu, ép kiểu, tràn số ---
   Phép chia nguyên của C++ cắt phần thập phân về phía 0 (Math.trunc),
   phép % lấy dấu của số bị chia — đúng như JS. Tích long long và phép
   nhân tràn int dùng BigInt để không mất chính xác: tràn int minh họa
   giá trị vòng bù-2 32-bit thường thấy (C++ coi tràn số nguyên có dấu
   là hành vi không xác định, nên kết quả thật "sai bét, không đoán
   được" như bài giảng; lab chỉ minh họa một dạng sai điển hình). */
function lab1Calc(a, b, x) {
  const tong = a + b;
  const hieu = a - b;
  const tich = (BigInt(a) * BigInt(b)).toString();
  const divZero = b === 0;
  const thuongNguyen = divZero ? null : Math.trunc(a / b);
  const du = divZero ? null : a % b;
  const thuongThuc = divZero ? null : a / b;
  const bay = thuongNguyen; /* double d = a / b: chia nguyên trước, gán sau */
  const cat = Math.trunc(x); /* int cat = x: cắt phần thập phân về phía 0 */
  const steps = [
    { type: 'decl' },
    { type: 'tong', value: tong },
    { type: 'hieu', value: hieu },
    { type: 'tich', value: tich },
  ];
  if (divZero) {
    steps.push({ type: 'divzero' });
  } else {
    steps.push({ type: 'thuongNguyen', value: thuongNguyen });
    steps.push({ type: 'du', value: du });
    steps.push({ type: 'thuongThuc', value: thuongThuc });
    steps.push({ type: 'bay', value: bay });
  }
  steps.push({ type: 'cat', value: cat });
  return { steps, tong, hieu, tich, thuongNguyen, du, thuongThuc, bay, cat, divZero };
}
const LAB1_INT_MAX = 2147483647;
const LAB1_INT_MIN = -2147483648;
function lab1Overflow(p, q) {
  const prod = BigInt(p) * BigInt(q);
  const overflow = prod > BigInt(LAB1_INT_MAX) || prod < BigInt(LAB1_INT_MIN);
  const wrapped = Number(BigInt.asIntN(32, prod));
  const steps = [
    { type: 'decl' },
    { type: 'mulInt', overflow, wrapped },
    { type: 'mulLL' },
  ];
  return { steps, prod: prod.toString(), overflow, wrapped };
}

/* --- Bài 3: rẽ nhánh if-else / switch / bẫy dấu = ---
   Xếp loại đúng chuỗi điều kiện của mã mẫu: s>=8 Gioi, s>=6.5 Kha,
   s>=5 Trung binh, else Yeu. order 'asc' là thứ tự sai của câu trắc
   nghiệm (kiểm tra ngưỡng thấp trước); hasElse=false minh họa thiếu
   nhánh else: mọi điều kiện sai thì không in gì. switch: case 1 in A,
   case 2 in B, case 3 in C, default in "khac"; forgetBreak=true bỏ
   break ở case 1 nên n=1 rơi xuyên thành AB như bài giảng. */
function lab3Classify(s, order, hasElse) {
  const chain = order === 'asc'
    ? [{ t: 5, label: 'Trung binh' }, { t: 6.5, label: 'Kha' }, { t: 8, label: 'Gioi' }]
    : [{ t: 8, label: 'Gioi' }, { t: 6.5, label: 'Kha' }, { t: 5, label: 'Trung binh' }];
  const steps = [];
  let result = null;
  let chosen = -1;
  for (let i = 0; i < chain.length; i++) {
    const ok = s >= chain[i].t;
    steps.push({ type: 'check', i, t: chain[i].t, label: chain[i].label, ok });
    if (ok) { chosen = i; result = chain[i].label; break; }
  }
  if (chosen < 0) {
    steps.push({ type: 'else', hasElse: !!hasElse });
    result = hasElse ? 'Yeu' : null;
  }
  return { steps, result, chosen, chain };
}
const LAB3_CASES = [
  { v: 1, out: 'A' },
  { v: 2, out: 'B' },
  { v: 3, out: 'C' },
];
function lab3Switch(n, forgetBreak) {
  let matched = -1;
  for (let i = 0; i < LAB3_CASES.length; i++) if (LAB3_CASES[i].v === n) matched = i;
  const steps = [{ type: 'match', matched }];
  let output = '';
  if (matched < 0) {
    steps.push({ type: 'run', caseIdx: -1, out: 'khac', breakAfter: true });
    output = 'khac';
  } else {
    for (let i = matched; i < LAB3_CASES.length; i++) {
      const breakAfter = !(forgetBreak && i === 0);
      steps.push({ type: 'run', caseIdx: i, out: LAB3_CASES[i].out, breakAfter });
      output += LAB3_CASES[i].out;
      if (breakAfter) break;
    }
  }
  return { steps, matched, output };
}
function lab3Assign(a0) {
  /* if (a = 5): gán a=5 rồi điều kiện nhận 5 (khác 0) nên luôn đúng.
     if (a == 5): chỉ so sánh, a giữ nguyên. */
  const steps = [
    { type: 'start', a: a0 },
    { type: 'assign', a: 5, cond: true },
    { type: 'compare', a: a0, cond: a0 === 5 },
  ];
  return { steps, assignRuns: true, compareRuns: a0 === 5 };
}

/* --- Bài 4: vòng lặp for / while / break / continue ---
   Bài toán mẫu: sum = 1+...+n, dem = số lượng số chẵn. Bước khởi tạo,
   mỗi vòng một bước, bước cuối là lần kiểm tra điều kiện thất bại
   (i = n+1). while quên i++: mô phỏng an toàn, dừng sau cap vòng
   (mặc định 12) và đánh dấu capped — chương trình thật chạy mãi. */
const LAB4_CAP = 12;
function lab4LoopSteps(n) {
  const steps = [{ type: 'init', i: 1, sum: 0, dem: 0 }];
  let sum = 0;
  let dem = 0;
  for (let i = 1; i <= n; i++) {
    sum += i;
    const even = i % 2 === 0;
    if (even) dem++;
    steps.push({ type: 'iter', i, sum, dem, even });
  }
  steps.push({ type: 'end', i: n + 1, sum, dem });
  return { steps, sum, dem, formula: (n * (n + 1)) / 2, demFormula: Math.floor(n / 2) };
}
function lab4WhileSteps(n, forgetInc, cap) {
  const limit = cap || LAB4_CAP;
  const steps = [{ type: 'init', i: 1, sum: 0, dem: 0 }];
  let i = 1;
  let sum = 0;
  let dem = 0;
  let rounds = 0;
  while (i <= n) {
    sum += i;
    const even = i % 2 === 0;
    if (even) dem++;
    rounds++;
    steps.push({ type: 'iter', i, sum, dem, even, round: rounds });
    if (forgetInc) {
      if (rounds >= limit) {
        steps.push({ type: 'capped', i, sum, dem, cap: limit });
        return { steps, sum, dem, capped: true, rounds };
      }
      continue; /* quên i++: i đứng yên, điều kiện mãi đúng */
    }
    i++;
  }
  steps.push({ type: 'end', i, sum, dem });
  return { steps, sum, dem, capped: false, rounds };
}
function lab4BreakCont(n, k, mode) {
  const steps = [];
  const printed = [];
  for (let i = 1; i <= n; i++) {
    if (i === k && mode === 'continue') {
      steps.push({ type: 'iter', i, action: 'skip' });
      continue;
    }
    if (i === k && mode === 'break') {
      steps.push({ type: 'iter', i, action: 'stop' });
      break;
    }
    printed.push(i);
    steps.push({ type: 'iter', i, action: 'print' });
  }
  return { steps, printed, output: printed.join('') };
}

/* --- Bài 6: mảng, tìm max/min, mảng đánh dấu, đảo chuỗi ---
   max/min khởi tạo bằng a[0] như bài giảng; trapMax0 là kết quả khi
   khởi tạo max = 0 (sai khi mảng toàn số âm vì 0 không có trong
   mảng). Đếm bằng cnt[x]++ trên miền giá trị 0..9; chế độ đánh dấu
   dùng seen[x] = true (chỉ ghi "đã thấy", khác đếm "thấy mấy lần"). */
function lab6MaxMinSteps(a) {
  let mx = a[0];
  let mn = a[0];
  let mxIdx = 0;
  let mnIdx = 0;
  const steps = [{ type: 'init', i: 0, mx, mn, mxIdx, mnIdx }];
  for (let i = 1; i < a.length; i++) {
    const upMx = a[i] > mx;
    const upMn = a[i] < mn;
    if (upMx) { mx = a[i]; mxIdx = i; }
    if (upMn) { mn = a[i]; mnIdx = i; }
    steps.push({ type: 'iter', i, val: a[i], mx, mn, mxIdx, mnIdx, upMx, upMn });
  }
  const trapMax0 = Math.max(0, ...a);
  return { steps, mx, mn, mxIdx, mnIdx, trapMax0, trapWrong: trapMax0 !== mx };
}
function lab6CountSteps(a, mode) {
  const cnt = new Array(10).fill(0);
  const seen = new Array(10).fill(false);
  const steps = [{ type: 'init', cnt: cnt.slice(), seen: seen.slice() }];
  a.forEach((x, i) => {
    cnt[x]++;
    seen[x] = true;
    steps.push({ type: 'iter', i, x, cnt: cnt.slice(), seen: seen.slice() });
  });
  let distinct = 0;
  let maxFreq = 0;
  for (let v = 0; v < 10; v++) {
    if (seen[v]) distinct++;
    if (cnt[v] > maxFreq) maxFreq = cnt[v];
  }
  const modes = [];
  for (let v = 0; v < 10; v++) if (cnt[v] === maxFreq && maxFreq > 0) modes.push(v);
  return { steps, cnt, seen, distinct, maxFreq, modes, mode };
}
function lab6ReverseSteps(s) {
  const steps = [{ type: 'init', out: '' }];
  let out = '';
  for (let i = s.length - 1; i >= 0; i--) {
    out += s[i];
    steps.push({ type: 'iter', i, ch: s[i], out });
  }
  return { steps, reversed: out };
}


/* --- Bài 8: GCD Euclid / LCM / đếm ước O(sqrt N) ---
   Euclid đúng mã mẫu: while (b != 0) { r = a % b; a = b; b = r; }.
   Số bước trừ dần (trừ số bé khỏi số lớn tới khi bằng nhau) bằng
   tổng các thương q của Euclid trừ 1: mỗi phép chia a = q*b + r
   tương ứng q lần trừ, lần trừ cuối cùng dừng khi hai số bằng nhau
   nên bớt 1. Kiểm chứng brute-force đối chiếu mô phỏng trừ trực tiếp.
   BCNN = a / g * b (chia trước) tính bằng BigInt cho khỏi tràn. */
function lab8GcdSteps(a, b) {
  const steps = [];
  let x = a;
  let y = b;
  while (y !== 0) {
    const r = x % y;
    const q = Math.floor(x / y);
    steps.push({ type: 'mod', x, y, q, r });
    x = y;
    y = r;
  }
  steps.push({ type: 'done', g: x });
  let subSteps = null;
  if (a > 0 && b > 0) {
    subSteps = steps.reduce((s, st) => (st.type === 'mod' ? s + st.q : s), 0) - 1;
  }
  const lcm = x === 0 ? null : (BigInt(a) / BigInt(x) * BigInt(b)).toString();
  return { steps, g: x, lcm, euclidSteps: steps.length - 1, subSteps };
}
/* Đếm ước tới sqrt(n): i là ước thì n/i cũng là ước; i*i == n
   (số chính phương) chỉ đếm một lần. */
function lab8DivSteps(n) {
  const steps = [{ type: 'init' }];
  const divisors = [];
  const lim = Math.floor(Math.sqrt(n));
  for (let i = 1; i <= lim; i++) {
    const isDiv = n % i === 0;
    const pair = isDiv ? n / i : null;
    const square = isDiv && pair === i;
    if (isDiv) {
      divisors.push(i);
      if (!square) divisors.push(pair);
    }
    steps.push({ type: 'iter', i, isDiv, pair, square, count: divisors.length });
  }
  divisors.sort((p, q) => p - q);
  steps.push({ type: 'done' });
  return { steps, divisors, count: divisors.length, lim };
}

/* --- Bài 10: phép toán đồng dư (modulo) ---
   Mọi phép tính dùng BigInt: tích hai số đã mod m tới (m-1)^2 có thể
   vượt 2^53 khi m lớn (bài giảng khuyên __int128). Dư kiểu C++ của
   BigInt % giữ dấu số bị chia, đúng như C++: -3 % 5 = -3. Chuẩn hoá
   về [0, m-1] bằng ((x % m) + m) % m. */
function lab10Norm(x, m) {
  const r = x % m;
  return r < 0n ? r + m : r;
}
function lab10ModSteps(a, b, m) {
  const A = BigInt(a);
  const B = BigInt(b);
  const M = BigInt(m);
  const aCpp = A % M;
  const bCpp = B % M;
  const am = lab10Norm(A, M);
  const bm = lab10Norm(B, M);
  const sumRaw = am + bm;
  const sum = sumRaw % M;
  const diffRaw = am - bm;
  const diff = lab10Norm(diffRaw, M);
  const prodRaw = am * bm;
  const prod = prodRaw % M;
  const steps = [
    { type: 'normA', cpp: aCpp.toString(), norm: am.toString() },
    { type: 'normB', cpp: bCpp.toString(), norm: bm.toString() },
    { type: 'sum', raw: sumRaw.toString(), value: sum.toString(), sub: sumRaw >= M },
    { type: 'diff', raw: diffRaw.toString(), value: diff.toString(), add: diffRaw < 0n },
    { type: 'prod', raw: prodRaw.toString(), value: prod.toString() },
  ];
  return {
    steps, am: am.toString(), bm: bm.toString(),
    sum: sum.toString(), diff: diff.toString(), prod: prod.toString(),
  };
}
/* Lũy thừa mod xem trước (chi tiết ở Bài 11): bình phương liên tiếp
   a^1, a^2, a^4, ... (đều mod m), tách b thành tổng các lũy thừa 2
   rồi nhân các lũy thừa được chọn, lấy mod sau mỗi lần nhân. */
function lab10PowSteps(a, b, m) {
  const M = BigInt(m);
  const base = lab10Norm(BigInt(a), M);
  const powers = [];
  let cur = base;
  for (let k = 0; Math.pow(2, k) <= b; k++) {
    powers.push({ exp: Math.pow(2, k), value: cur.toString(), chosen: ((b >> k) & 1) === 1 });
    cur = (cur * cur) % M;
  }
  const steps = powers.map((p) => ({ type: 'power', exp: p.exp, value: p.value, chosen: p.chosen }));
  let acc = 1n % M;
  powers.forEach((p) => {
    if (!p.chosen) return;
    acc = (acc * BigInt(p.value)) % M;
    steps.push({ type: 'mul', exp: p.exp, value: p.value, acc: acc.toString() });
  });
  steps.push({ type: 'done' });
  return { steps, powers, result: acc.toString(), base: base.toString() };
}

/* --- Bài 12: số lớn BigNum bằng string ---
   Cộng/trừ/nhân với số nhỏ đều tính từ phải sang trái từng cột như
   tính tay, chuỗi kết quả xây ngược rồi đảo lại. So sánh: dài hơn
   thì lớn hơn, dài bằng nhau so từng chữ số từ trái sang. */
function lab12Strip(s) {
  return s.replace(/^0+(?=\d)/, '');
}
function lab12Compare(a, b) {
  const x = lab12Strip(a);
  const y = lab12Strip(b);
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return x < y ? -1 : (x > y ? 1 : 0);
}
function lab12AddSteps(a, b) {
  const x = lab12Strip(a);
  const y = lab12Strip(b);
  const steps = [];
  const out = [];
  let i = x.length - 1;
  let j = y.length - 1;
  let carry = 0;
  while (i >= 0 || j >= 0 || carry) {
    const da = i >= 0 ? Number(x[i]) : 0;
    const db = j >= 0 ? Number(y[j]) : 0;
    const s = da + db + carry;
    const digit = s % 10;
    const nc = Math.floor(s / 10);
    steps.push({
      type: 'col', pos: out.length, da, db, carryIn: carry, sum: s, digit,
      carryOut: nc, aDone: i < 0, bDone: j < 0, extra: i < 0 && j < 0,
    });
    out.push(digit);
    carry = nc;
    i--;
    j--;
  }
  return { steps, result: lab12Strip(out.slice().reverse().join('')), built: out.join('') };
}
function lab12SubSteps(a, b) {
  const x = lab12Strip(a);
  const y = lab12Strip(b);
  const cmp = lab12Compare(x, y);
  const neg = cmp < 0;
  const big = neg ? y : x;
  const small = neg ? x : y;
  const steps = [{ type: 'compare', cmp, neg }];
  const out = [];
  let i = big.length - 1;
  let j = small.length - 1;
  let borrow = 0;
  while (i >= 0) {
    const da = Number(big[i]);
    const db = j >= 0 ? Number(small[j]) : 0;
    let d = da - borrow - db;
    let nb = 0;
    if (d < 0) { d += 10; nb = 1; }
    steps.push({
      type: 'col', pos: out.length, da, db, borrowIn: borrow, digit: d,
      borrowOut: nb, bDone: j < 0,
    });
    out.push(d);
    borrow = nb;
    i--;
    j--;
  }
  const mag = lab12Strip(out.slice().reverse().join(''));
  const result = neg && mag !== '0' ? '-' + mag : mag;
  return { steps, result, neg, big, small, built: out.join('') };
}
function lab12MulSteps(a, k) {
  const x = lab12Strip(a);
  if (k === 0) return { steps: [{ type: 'zero' }], result: '0', built: '0' };
  const steps = [];
  const out = [];
  let carry = 0;
  for (let i = x.length - 1; i >= 0; i--) {
    const da = Number(x[i]);
    const s = da * k + carry;
    const digit = s % 10;
    const nc = Math.floor(s / 10);
    steps.push({
      type: 'col', pos: out.length, da, k, carryIn: carry, sum: s, digit,
      carryOut: nc, extra: false,
    });
    out.push(digit);
    carry = nc;
  }
  while (carry > 0) {
    const digit = carry % 10;
    const nc = Math.floor(carry / 10);
    steps.push({
      type: 'col', pos: out.length, da: 0, k, carryIn: carry, sum: carry, digit,
      carryOut: nc, extra: true,
    });
    out.push(digit);
    carry = nc;
  }
  return { steps, result: lab12Strip(out.slice().reverse().join('')), built: out.join('') };
}

/* --- Bài 21: mảng đánh dấu — đếm tần suất ---
   Đếm: gặp x thì cnt[x]++. Tìm số xuất hiện nhiều nhất: quét các
   ngăn từ nhỏ lên, chỉ đổi kỷ lục khi lớn hơn hẳn (>) nên khi hòa
   đáp án là số nhỏ nhất trong các số cùng tần suất cao nhất — đúng
   mã mẫu và lời giảng. Số xuất hiện ít nhất (trong các số có mặt)
   quét tương tự với < hẳn. Kiểm tra trùng: cnt[x] > 1; số thiếu
   trong 1..n: cnt[i] == 0. */
function lab21FreqSteps(arr) {
  const steps = [{ type: 'init' }];
  const cnt = new Map();
  arr.forEach((x, i) => {
    cnt.set(x, (cnt.get(x) || 0) + 1);
    steps.push({ type: 'count', i, x, c: cnt.get(x) });
  });
  const values = Array.from(cnt.keys()).sort((p, q) => p - q);
  let best = null;
  let bestCnt = 0;
  let least = null;
  let leastCnt = Infinity;
  values.forEach((v) => {
    const c = cnt.get(v);
    const upBest = c > bestCnt;
    if (upBest) { best = v; bestCnt = c; }
    const upLeast = c < leastCnt;
    if (upLeast) { least = v; leastCnt = c; }
    steps.push({ type: 'scan', v, c, upBest, upLeast, best, bestCnt, least, leastCnt });
  });
  const modes = values.filter((v) => cnt.get(v) === bestCnt);
  const leasts = values.filter((v) => cnt.get(v) === leastCnt);
  const dups = values.filter((v) => cnt.get(v) > 1);
  const missing = [];
  for (let v = 1; v <= arr.length; v++) if (!cnt.has(v)) missing.push(v);
  const cntObj = {};
  cnt.forEach((c, v) => { cntObj[v] = c; });
  return {
    steps, values, cnt: cntObj, mode: best, modeCnt: bestCnt, modes,
    least, leastCnt, leasts, dups, missing, distinct: values.length,
  };
}

/* --- Bài 2: nhập xuất cin/cout, fast IO, bẫy getline ---
   Mô hình bộ đệm nhập đúng ngữ nghĩa C++:
   - cin >> x bỏ qua mọi khoảng trắng (space, '\n', '\t') rồi đọc một
     token; đọc số nguyên dừng ở ký tự không phải chữ số/dấu.
   - getline(cin, s) đọc từ vị trí con trỏ hiện tại tới '\n' kế tiếp
     (lấy cả khoảng trắng), rồi bỏ ký tự '\n' đó. Ngay sau cin >> n,
     con trỏ đứng ngay trước '\n' còn sót nên getline nhận chuỗi rỗng.
   - cin.ignore() bỏ đúng một ký tự kế tiếp (thường là '\n' còn sót).
   Tổng dùng BigInt để khớp long long của mã mẫu khi số lớn. */
function lab2Tokens(raw) {
  const tokens = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(raw)) !== null) tokens.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return tokens;
}
function lab2IsIntToken(t) { return /^-?\d+$/.test(t); }
function lab2ReadInt(raw, pos) {
  let p = pos;
  while (p < raw.length && /\s/.test(raw[p])) p++;
  if (p >= raw.length) return { ok: false, reason: 'eof', pos: p };
  const start = p;
  if (raw[p] === '+' || raw[p] === '-') p++;
  let digits = 0;
  while (p < raw.length && raw[p] >= '0' && raw[p] <= '9') { p++; digits++; }
  if (digits === 0) return { ok: false, reason: 'bad', pos: start, bad: raw.slice(start, start + 8) };
  const text = raw.slice(start, p);
  const v = BigInt(text);
  if (v > 9223372036854775807n || v < -9223372036854775808n) {
    return { ok: false, reason: 'overflow', pos: p, text };
  }
  return { ok: true, text, value: v, start, end: p, pos: p };
}
function lab2SumSteps(raw, fastIO) {
  const steps = [{ type: 'fastio', fastIO: !!fastIO }];
  const reads = [];
  const rn = lab2ReadInt(raw, 0);
  if (!rn.ok) {
    steps.push({ type: 'failN', reason: rn.reason });
    return { steps, reads, n: null, values: [], sum: null, ok: false, printed: null, restStart: rn.pos };
  }
  const n = Number(rn.value);
  reads.push({ text: rn.text, start: rn.start, end: rn.end, kind: 'n' });
  steps.push({ type: 'readN', n, readIdx: 0 });
  let pos = rn.pos;
  let sum = 0n;
  const values = [];
  let ok = true;
  let failInfo = null;
  let indeterminate = false;
  for (let i = 0; i < Math.max(0, n); i++) {
    const rx = lab2ReadInt(raw, pos);
    if (!rx.ok) {
      /* cin >> x thất bại (đã đối chiếu g++ thật):
         - 'bad' (ký tự không phải số): máy ghi 0 vào x, luồng lỗi,
           các lần đọc sau bị bỏ qua nên sum giữ phần đã đọc.
         - 'overflow': máy ghi giá trị biên long long vào x, luồng lỗi,
           các vòng sau x giữ nguyên giá trị biên nên sum cộng thêm
           giá trị biên ở mỗi vòng còn lại.
         - 'eof' (hết dữ liệu): sentry thất bại ngay từ đầu, x chưa
           khởi tạo giữ giá trị rác không xác định, sum từ đó không
           đoán được — lab báo không xác định thay vì bịa một con số. */
      ok = false;
      failInfo = { i, reason: rx.reason };
      if (rx.reason === 'eof') {
        indeterminate = true;
        steps.push({ type: 'failX', i, reason: 'eof', sum: sum.toString() });
      } else if (rx.reason === 'overflow') {
        const clamp = rx.text && rx.text.charAt(0) === '-' ? -9223372036854775808n : 9223372036854775807n;
        for (let k = i; k < Math.max(0, n); k++) sum = BigInt.asIntN(64, sum + clamp);
        steps.push({ type: 'failX', i, reason: 'overflow', x: clamp.toString(), sum: sum.toString() });
      } else {
        steps.push({ type: 'failX', i, reason: 'bad', bad: rx.bad || null, sum: sum.toString() });
      }
      break;
    }
    const before = sum;
    sum = BigInt.asIntN(64, sum + rx.value); /* sum là long long: tràn thì vòng quanh như máy thật */
    values.push(rx.text);
    reads.push({ text: rx.text, start: rx.start, end: rx.end, kind: 'x' });
    steps.push({ type: 'readX', i, x: rx.text, before: before.toString(), sum: sum.toString(), readIdx: reads.length - 1 });
    pos = rx.pos;
  }
  steps.push({ type: 'print', sum: indeterminate ? null : sum.toString(), incomplete: !ok, indeterminate });
  return {
    steps, reads, n, values, sum: sum.toString(), ok, failInfo, indeterminate,
    printed: indeterminate ? null : sum.toString(), restStart: pos,
    leftoverText: raw.slice(pos).trim(),
  };
}
/* Ba cách đọc dòng sau cin >> n trên cùng bộ đệm "<n>\n<line>\n":
   'trap' getline ngay (s rỗng), 'word' cin >> s (một từ đầu tiên),
   'fix' cin.ignore() rồi getline (trọn dòng). */
function lab2LineSteps(n, line, strategy) {
  const buf = String(n) + '\n' + line + '\n';
  const afterN = String(n).length; /* con trỏ đứng ngay trước '\n' sót */
  const steps = [{ type: 'readN', n, pos: afterN }];
  let s = null;
  let pos = afterN;
  if (strategy === 'trap') {
    s = '';
    pos = afterN + 1; /* getline gặp '\n' ngay, bỏ nó và dừng */
    steps.push({ type: 'getlineTrap', s, pos });
  } else if (strategy === 'word') {
    const rest = buf.slice(afterN);
    const m = /\S+/.exec(rest);
    s = m ? m[0] : '';
    pos = m ? afterN + m.index + m[0].length : buf.length;
    steps.push({ type: 'readWord', s, pos, skipped: m ? m.index : rest.length });
  } else {
    pos = afterN + 1; /* cin.ignore() bỏ '\n' còn sót */
    steps.push({ type: 'ignore', pos });
    s = line;
    pos = buf.length;
    steps.push({ type: 'getlineFix', s, pos });
  }
  steps.push({ type: 'print', s });
  return { steps, s, buf, afterN };
}

/* --- Bài 5: hàm — gọi đệ quy gcd_ll, giá trị trả về, tham trị/tham chiếu ---
   gcd_ll đúng mã mẫu: if (b == 0) return a; return gcd_ll(b, a % b).
   Mỗi bước 'call' đẩy một khung ngăn xếp, bước 'base' là khung chạm
   điều kiện dừng b == 0, các bước 'return' gỡ khung và trao giá trị
   về cho khung gọi. a, b không âm (miền bài giảng dùng). */
function lab5GcdSteps(a, b) {
  const frames = [];
  let x = a;
  let y = b;
  while (true) {
    frames.push({ a: x, b: y });
    if (y === 0) break;
    const r = x % y;
    x = y;
    y = r;
  }
  const g = frames[frames.length - 1].a;
  const steps = [];
  frames.forEach((f, d) => {
    steps.push({ type: f.b === 0 ? 'base' : 'call', depth: d, a: f.a, b: f.b, r: f.b === 0 ? null : f.a % f.b });
  });
  for (let d = frames.length - 1; d >= 0; d--) {
    steps.push({ type: 'return', depth: d, a: frames[d].a, b: frames[d].b, value: g });
  }
  const mx = Math.max(a, b);
  steps.push({ type: 'max', a, b, value: mx, cond: a > b });
  steps.push({ type: 'print', g, mx });
  return { steps, frames, g, mx };
}
/* Đối chiếu f(int x) và f(int &x) cùng gán x = newVal:
   tham trị sửa bản sao (a gốc giữ nguyên), tham chiếu sửa chính a. */
function lab5RefSteps(a0, newVal) {
  const steps = [
    { type: 'start', aVal: a0, aRef: a0, xVal: null, xRef: null },
    { type: 'call', aVal: a0, aRef: a0, xVal: a0, xRef: a0 },
    { type: 'assign', aVal: a0, aRef: newVal, xVal: newVal, xRef: newVal },
    { type: 'after', aVal: a0, aRef: newVal, xVal: null, xRef: null },
  ];
  return { steps, valueFinal: a0, refFinal: newVal };
}

/* --- Bài 7: xử lý chuỗi — hạt ký tự, find/substr/erase/insert ---
   Ngữ nghĩa đúng std::string: find trả vị trí đầu tiên hoặc npos
   (lab dùng -1 nội bộ, hiển thị string::npos); substr(pos, len) lấy
   len ký tự từ pos (pos > size là lỗi out_of_range); erase(pos, len)
   xóa đoạn rồi dồn đuôi sang trái; insert(pos, t) chèn t tại pos
   (pos == size là nối cuối, pos > size là lỗi). Đếm nguyên âm không
   phân biệt hoa thường như mã mẫu (tolower rồi so a e i o u). */
function lab7IsVowel(c) {
  const l = c.toLowerCase();
  return l === 'a' || l === 'e' || l === 'i' || l === 'o' || l === 'u';
}
function lab7CharKind(c) {
  return {
    isalpha: /[A-Za-z]/.test(c),
    isdigit: /[0-9]/.test(c),
    isspace: c === ' ' || c === '\t',
    upper: c.toUpperCase(),
    lower: c.toLowerCase(),
  };
}
function lab7VowelSteps(s) {
  const steps = [];
  let dem = 0;
  let up = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const vowel = lab7IsVowel(c);
    if (vowel) dem++;
    up += c.toUpperCase();
    steps.push({ type: 'char', i, c, vowel, dem, up });
  }
  steps.push({ type: 'done', dem, up });
  return { steps, dem, up };
}
function lab7FindSteps(s, t) {
  const steps = [];
  let found = -1;
  if (t.length === 0) {
    steps.push({ type: 'empty' });
    return { steps, found: 0 };
  }
  for (let i = 0; i + t.length <= s.length; i++) {
    let matched = 0;
    while (matched < t.length && s[i + matched] === t[matched]) matched++;
    const ok = matched === t.length;
    steps.push({ type: 'try', i, matched, ok });
    if (ok) { found = i; break; }
  }
  if (t.length > s.length) steps.push({ type: 'toolong' });
  steps.push({ type: 'done', found });
  return { steps, found };
}
function lab7SubstrSteps(s, pos, len) {
  if (pos > s.length) {
    return { steps: [{ type: 'error', pos, size: s.length }], result: null, error: true };
  }
  const take = Math.max(0, Math.min(len, s.length - pos));
  const steps = [{ type: 'check', pos, len, take, size: s.length }];
  let out = '';
  for (let k = 0; k < take; k++) {
    out += s[pos + k];
    steps.push({ type: 'take', idx: pos + k, c: s[pos + k], out });
  }
  steps.push({ type: 'done', result: out });
  return { steps, result: out, error: false, take };
}
function lab7EraseSteps(s, pos, len) {
  if (pos > s.length) {
    return { steps: [{ type: 'error', pos, size: s.length }], result: null, error: true };
  }
  const del = Math.max(0, Math.min(len, s.length - pos));
  const result = s.slice(0, pos) + s.slice(pos + del);
  const steps = [
    { type: 'check', pos, len, del, size: s.length },
    { type: 'mark', pos, del, result },
    { type: 'shift', pos, del, result },
    { type: 'done', result },
  ];
  return { steps, result, error: false, del };
}
function lab7InsertSteps(s, pos, t) {
  if (pos > s.length) {
    return { steps: [{ type: 'error', pos, size: s.length }], result: null, error: true };
  }
  const result = s.slice(0, pos) + t + s.slice(pos);
  const steps = [
    { type: 'check', pos, size: s.length },
    { type: 'gap', pos, result },
    { type: 'done', result },
  ];
  return { steps, result, error: false };
}
function lab7OpSteps(s, t, pos, len, op) {
  if (op === 'find') return lab7FindSteps(s, t);
  if (op === 'substr') return lab7SubstrSteps(s, pos, len);
  if (op === 'erase') return lab7EraseSteps(s, pos, len);
  return lab7InsertSteps(s, pos, t);
}

/* --- Bài 13: độ phức tạp — đếm phép tính theo n ---
   Máy làm khoảng 10^8 phép tính đơn giản/giây như bài giảng.
   O(log n) đếm đúng số lần chia đôi của vòng while (n > 1) n /= 2
   (n = 32 cho 5). O(n log n) dùng n * log2(n) làm tròn. O(n^2) dùng
   BigInt. Một vòng lặp / vòng lồng / chia đôi / sort trong vòng lặp
   đếm thật từng bước với n nhỏ để đối chiếu công thức. */
const LAB13_OPS_PER_SEC = 100000000;
function lab13Halving(n) {
  let cnt = 0;
  let x = n;
  const seq = [n];
  while (x > 1) { x = Math.floor(x / 2); cnt++; seq.push(x); }
  return { cnt, seq };
}
function lab13Ops(n) {
  const halv = lab13Halving(n).cnt;
  const log2n = n > 1 ? Math.log2(n) : 0;
  const classes = [
    { key: 'o1', label: 'O(1)', ops: 1, opsText: '1' },
    { key: 'olog', label: 'O(log n)', ops: halv, opsText: String(halv) },
    { key: 'on', label: 'O(n)', ops: n, opsText: String(n) },
    { key: 'onlog', label: 'O(n log n)', ops: Math.round(n * log2n), opsText: String(Math.round(n * log2n)) },
    { key: 'on2', label: 'O(n²)', ops: null, opsText: (BigInt(n) * BigInt(n)).toString() },
  ];
  classes.forEach((c) => {
    const opsNum = c.key === 'on2' ? Number(BigInt(n) * BigInt(n)) : c.ops;
    c.seconds = opsNum / LAB13_OPS_PER_SEC;
    c.fits = c.seconds <= 1;
  });
  return { classes, halv, log2n };
}
function lab13LoopSteps(n, mode) {
  const steps = [];
  let total = 0;
  if (mode === 'single') {
    steps.push({ type: 'init', dem: 0 });
    for (let i = 1; i <= n; i++) { total++; steps.push({ type: 'iter', i, dem: total }); }
    steps.push({ type: 'done', dem: total });
    return { steps, total, formula: 'n = ' + n };
  }
  if (mode === 'nested') {
    steps.push({ type: 'init', dem: 0 });
    for (let i = 0; i < n; i++) {
      total += n;
      steps.push({ type: 'row', i, dem: total });
    }
    steps.push({ type: 'done', dem: total });
    return { steps, total, formula: 'n × n = ' + n + ' × ' + n + ' = ' + total };
  }
  if (mode === 'halving') {
    const h = lab13Halving(n);
    steps.push({ type: 'init', x: n, cnt: 0 });
    let x = n;
    let cnt = 0;
    while (x > 1) {
      const before = x;
      x = Math.floor(x / 2);
      cnt++;
      steps.push({ type: 'halve', before, x, cnt });
    }
    total = cnt;
    steps.push({ type: 'done', dem: total, x });
    return { steps, total, formula: 'số lần chia đôi = ' + total, seq: h.seq };
  }
  /* sortInLoop: mỗi vòng sort tốn n log n đơn vị (log đếm bằng số lần chia đôi). */
  const per = n * lab13Halving(n).cnt;
  steps.push({ type: 'init', dem: 0, per });
  for (let i = 1; i <= n; i++) {
    total += per;
    steps.push({ type: 'sortIter', i, per, dem: total });
  }
  steps.push({ type: 'done', dem: total });
  return { steps, total, per, formula: 'n × (n log n) = ' + n + ' × ' + per + ' = ' + total };
}
/* --- Bài 14: STL cơ bản — vector, sort/comparator, set/multiset ---
   vector: push_back thêm vào cuối, pop_back xóa cuối (pop_back trên
   vector rỗng là hành vi không xác định nên lab dừng và cảnh báo).
   sort: lab cho xem dãy lớn dần theo kiểu chèn từng phần tử vào phần
   đã sắp (insertion view) để thấy comparator quyết định vị trí;
   std::sort bên trong nhanh hơn nhưng kết quả cuối giống hệt với mọi
   comparator hợp lệ. Comparator đúng phải thỏa cmp(a, a) == false;
   cmp dùng a <= b vi phạm nên lab chỉ minh họa vi phạm, không chạy
   sort bằng comparator sai (kết quả không xác định). set: insert tự
   sắp xếp và loại trùng, count(x) là 0/1, erase(x) xóa x; multiset
   giữ trùng, count đếm số bản sao, erase(x) xóa mọi bản sao của x. */
function lab14VecSteps(arr, pops) {
  const steps = [{ type: 'init', arrAfter: [] }];
  const cur = [];
  arr.forEach((x) => {
    cur.push(x);
    steps.push({ type: 'push', x, arrAfter: cur.slice() });
  });
  for (let k = 0; k < pops; k++) {
    if (cur.length === 0) {
      steps.push({ type: 'popEmpty', arrAfter: [] });
      break;
    }
    const removed = cur.pop();
    steps.push({ type: 'pop', x: removed, arrAfter: cur.slice() });
  }
  steps.push({
    type: 'done', arrAfter: cur.slice(), size: cur.length,
    first: cur.length ? cur[0] : null,
  });
  return { steps, final: cur.slice() };
}
function lab14CmpBeforeNum(x, y, mode) {
  return mode === 'desc' ? x > y : x < y; /* 'asc' là mặc định của sort */
}
function lab14SortStepsNum(arr, mode) {
  const sorted = [];
  const steps = [{ type: 'init', sortedAfter: [], restAfter: arr.slice() }];
  let totalCmp = 0;
  arr.forEach((x, idx) => {
    const cmps = [];
    let pos = sorted.length;
    for (let j = sorted.length - 1; j >= 0; j--) {
      const before = lab14CmpBeforeNum(x, sorted[j], mode);
      cmps.push({ y: sorted[j], before });
      totalCmp++;
      if (before) pos = j; else break;
    }
    sorted.splice(pos, 0, x);
    steps.push({
      type: 'place', x, pos, cmps,
      sortedAfter: sorted.slice(), restAfter: arr.slice(idx + 1),
    });
  });
  steps.push({ type: 'done', sortedAfter: sorted.slice(), restAfter: [] });
  return { steps, sorted: sorted.slice(), totalCmp };
}
function lab14CmpBeforePair(p, q, mode) {
  if (mode === 'student') {
    if (p.f !== q.f) return p.f > q.f; /* điểm cao đứng trước */
    return p.s < q.s; /* điểm bằng nhau: tên đứng trước */
  }
  /* pair mặc định: so first trước, first bằng nhau mới so second */
  if (p.f !== q.f) return p.f < q.f;
  return p.s < q.s;
}
function lab14SortStepsPair(pairs, mode) {
  const sorted = [];
  const copy = (p) => ({ f: p.f, s: p.s });
  const steps = [{ type: 'init', sortedAfter: [], restAfter: pairs.map(copy) }];
  let totalCmp = 0;
  pairs.forEach((p, idx) => {
    const cmps = [];
    let pos = sorted.length;
    for (let j = sorted.length - 1; j >= 0; j--) {
      const before = lab14CmpBeforePair(p, sorted[j], mode);
      cmps.push({ y: copy(sorted[j]), before });
      totalCmp++;
      if (before) pos = j; else break;
    }
    sorted.splice(pos, 0, copy(p));
    steps.push({
      type: 'place', x: copy(p), pos, cmps,
      sortedAfter: sorted.map(copy), restAfter: pairs.slice(idx + 1).map(copy),
    });
  });
  steps.push({ type: 'done', sortedAfter: sorted.map(copy), restAfter: [] });
  return { steps, sorted: sorted.map(copy), totalCmp };
}
function lab14BadCmpSteps(arr) {
  const v = arr.length ? arr[0] : 2;
  return {
    steps: [
      { type: 'ask', v, bad: true }, /* cmp(v, v) với a <= b trả true */
      { type: 'good', v, bad: false }, /* a < b và a > b đều trả false */
      { type: 'verdict', v },
    ],
    v,
  };
}
function lab14SetSteps(arr, x, multi) {
  const steps = [{ type: 'init', stateAfter: [] }];
  const state = [];
  arr.forEach((v) => {
    const has = state.includes(v);
    const accepted = !(has && !multi);
    if (accepted) {
      let pos = state.length;
      for (let j = 0; j < state.length; j++) {
        if (v < state[j]) { pos = j; break; }
      }
      state.splice(pos, 0, v);
    }
    steps.push({
      type: 'insert', v, accepted, stateAfter: state.slice(),
      countV: state.filter((e) => e === v).length,
    });
  });
  const countX = state.filter((e) => e === x).length;
  steps.push({ type: 'count', x, countX, stateAfter: state.slice() });
  const afterErase = state.filter((e) => e !== x);
  steps.push({ type: 'erase', x, removed: countX, stateAfter: afterErase.slice() });
  steps.push({
    type: 'done', stateAfter: afterErase.slice(), size: afterErase.length,
    sizeBeforeErase: state.length, countX,
  });
  return { steps, final: afterErase.slice(), beforeErase: state.slice(), countX };
}

/* --- Bài 23: xử lý xâu và số lớn ---
   Nhân số lớn với số nhỏ, cộng và trừ nối tiếp Bài 12 (dùng lại
   lab12MulSteps/lab12AddSteps/lab12SubSteps) rồi thêm bước đảo ngược
   và bước kết luận. So sánh: bỏ số 0 ở đầu, dài hơn thì lớn hơn, dài
   bằng nhau so từng ký tự từ trái tới chỗ khác đầu tiên. Dấu hiệu
   chia hết: 2/5/10 nhìn chữ số cuối, 4 nhìn hai chữ số cuối, 3/9
   xét tổng chữ số, 11 xét hiệu tổng chữ số ở vị trí lẻ và chẵn đếm
   từ phải (hàng đơn vị là vị trí 1). Bước cuối kiểm lại bằng phép
   chia thật từng chữ số (dư = (dư * 10 + chữ số) % d). */
function lab23MulSteps(a, k) {
  const run = lab12MulSteps(a, k);
  const steps = run.steps.slice();
  if (k !== 0) steps.push({ type: 'reverse', built: run.built, result: run.result });
  steps.push({ type: 'done', result: run.result });
  return { steps, result: run.result, built: run.built, x: lab12Strip(a) };
}
function lab23CmpSteps(a, b) {
  const x = lab12Strip(a);
  const y = lab12Strip(b);
  const steps = [{ type: 'strip', x, y, stripped: x !== a || y !== b }];
  if (x.length !== y.length) {
    const cmp = x.length < y.length ? -1 : 1;
    steps.push({ type: 'len', lx: x.length, ly: y.length, cmp });
    steps.push({ type: 'done', cmp, by: 'len', diffAt: -1 });
    return { steps, cmp, x, y, diffAt: -1, by: 'len' };
  }
  steps.push({ type: 'len', lx: x.length, ly: y.length, cmp: 0 });
  let cmp = 0;
  let diffAt = -1;
  for (let i = 0; i < x.length; i++) {
    const c = x[i] === y[i] ? 0 : (x[i] < y[i] ? -1 : 1);
    steps.push({ type: 'char', i, cx: x[i], cy: y[i], c });
    if (c !== 0) { cmp = c; diffAt = i; break; }
  }
  steps.push({ type: 'done', cmp, by: diffAt >= 0 ? 'char' : 'equal', diffAt });
  return { steps, cmp, x, y, diffAt, by: diffAt >= 0 ? 'char' : 'equal' };
}
function lab23AddSteps(a, b) {
  const run = lab12AddSteps(a, b);
  return {
    steps: run.steps.concat([{ type: 'done', result: run.result }]),
    result: run.result, built: run.built,
  };
}
function lab23SubSteps(a, b) {
  const run = lab12SubSteps(a, b);
  return {
    steps: run.steps.concat([{ type: 'done', result: run.result }]),
    result: run.result, built: run.built, neg: run.neg,
    big: run.big, small: run.small,
  };
}
function lab23DivSteps(a, d) {
  const x = lab12Strip(a);
  const steps = [];
  let divisible = false;
  let detail = {};
  if (d === 2 || d === 5 || d === 10) {
    const last = Number(x[x.length - 1]);
    divisible = d === 2 ? last % 2 === 0 : (d === 5 ? (last === 0 || last === 5) : last === 0);
    steps.push({ type: 'last', last, d });
    detail = { last };
  } else if (d === 4) {
    const last2 = Number(x.slice(-2));
    divisible = last2 % 4 === 0;
    steps.push({ type: 'last2', last2, rem: last2 % 4, d });
    detail = { last2 };
  } else if (d === 3 || d === 9) {
    let sum = 0;
    for (let i = 0; i < x.length; i++) {
      sum += Number(x[i]);
      steps.push({ type: 'sumdigit', i, digit: Number(x[i]), sum });
    }
    divisible = sum % d === 0;
    detail = { sum };
  } else { /* d === 11 */
    let le = 0;
    let chan = 0;
    for (let p = 1; p <= x.length; p++) {
      const digit = Number(x[x.length - p]);
      if (p % 2 === 1) le += digit; else chan += digit;
      steps.push({ type: 'alt', pos: p, digit, le, chan, diff: le - chan });
    }
    divisible = (le - chan) % 11 === 0;
    detail = { le, chan, diff: le - chan };
  }
  let rem = 0;
  for (let i = 0; i < x.length; i++) rem = (rem * 10 + Number(x[i])) % d;
  steps.push({ type: 'done', divisible, rem, d });
  return { steps, divisible, rem, x, detail };
}

/* --- Bài 28: DP nâng cao — Kadane và LCS ---
   Kadane: cur = max(a[i], cur + a[i]); hòa (cur + a[i] == a[i], tức
   cur == 0) thì nối tiếp đoạn cũ, best chỉ đổi khi cur lớn hơn hẳn
   nên đoạn tối ưu được giữ là đoạn đạt kỷ lục đầu tiên. LCS:
   dp[i][j] dùng s[i-1], t[j-1]; giống nhau thì dp[i-1][j-1] + 1,
   khác nhau lấy max của ô trên và ô trái (hòa thì theo ô trên).
   Truy vết đi ngược từ dp[n][m]: giống nhau lấy ký tự rồi đi chéo,
   khác nhau đi về phía ô lớn hơn (hòa đi lên). */
function lab28KadaneSteps(a) {
  const steps = [];
  let cur = a[0];
  let curL = 0;
  let best = a[0];
  let bestL = 0;
  let bestR = 0;
  steps.push({ type: 'init', i: 0, cur, curL, best, bestL, bestR });
  for (let i = 1; i < a.length; i++) {
    const extend = cur + a[i];
    const fresh = a[i];
    const prevCur = cur;
    const prevL = curL;
    const chose = extend >= fresh ? 'extend' : 'fresh';
    if (chose === 'extend') cur = extend;
    else { cur = fresh; curL = i; }
    let bestChanged = false;
    if (cur > best) { best = cur; bestL = curL; bestR = i; bestChanged = true; }
    steps.push({
      type: 'step', i, extend, fresh, chose, prevCur, prevL,
      cur, curL, best, bestL, bestR, bestChanged,
    });
  }
  steps.push({ type: 'done', best, bestL, bestR, seg: a.slice(bestL, bestR + 1) });
  return { steps, best, bestL, bestR };
}
function lab28LcsSteps(s, t) {
  const n = s.length;
  const m = t.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  const steps = [{ type: 'init' }];
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const eq = s[i - 1] === t[j - 1];
      let src;
      let val;
      if (eq) { val = dp[i - 1][j - 1] + 1; src = 'diag'; }
      else if (dp[i - 1][j] >= dp[i][j - 1]) { val = dp[i - 1][j]; src = 'up'; }
      else { val = dp[i][j - 1]; src = 'left'; }
      dp[i][j] = val;
      steps.push({
        type: 'fill', i, j, eq, src, val,
        up: dp[i - 1][j], left: dp[i][j - 1], diag: dp[i - 1][j - 1],
      });
    }
  }
  const path = [];
  const chars = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (s[i - 1] === t[j - 1]) {
      path.push([i, j]);
      chars.push(s[i - 1]);
      steps.push({ type: 'take', i, j, ch: s[i - 1] });
      i--; j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      steps.push({ type: 'up', i, j });
      i--;
    } else {
      steps.push({ type: 'left', i, j });
      j--;
    }
  }
  const lcs = chars.reverse().join('');
  steps.push({ type: 'done', len: dp[n][m], lcs });
  return { steps, dp, lcs, path };
}

/* --- Bài 31: tổng hợp và luyện đề — nhận dạng dạng bài ---
   Thuật toán thuần cho các bước giải mẫu ngắn của từng tình huống:
   Euclid lấy dư, thử chia tới căn n, lũy thừa nhanh theo bit bằng
   BigInt (b tới 10^18), đếm bậc thang, DP đếm đường trên lưới,
   Dijkstra chốt đỉnh dist nhỏ nhất, và bài tổng hợp sàng + tổng +
   Euclid của chính bài giảng (tái dùng lab9SieveSteps). */
function lab31GcdSteps(a, b) {
  const steps = [];
  let x = a;
  let y = b;
  while (y !== 0) {
    const r = x % y;
    steps.push({ type: 'mod', a: x, b: y, r });
    x = y;
    y = r;
  }
  steps.push({ type: 'done', g: x });
  return { steps, g: x };
}
function lab31TrialSteps(n) {
  const steps = [];
  let divisor = 0;
  for (let d = 2; d * d <= n; d++) {
    const rem = n % d;
    steps.push({ type: 'try', d, rem });
    if (rem === 0) { divisor = d; break; }
  }
  const prime = divisor === 0 && n >= 2;
  steps.push({ type: 'done', prime, divisor });
  return { steps, prime, divisor };
}
function lab31PowSteps(a, b, m) {
  const mod = BigInt(m);
  let res = 1n % mod;
  let base = ((BigInt(a) % mod) + mod) % mod;
  let bb = BigInt(b);
  const bits = bb.toString(2);
  const steps = [];
  let i = 0;
  if (bb === 0n) {
    steps.push({
      type: 'bit', i: 0, bit: 0, resBefore: res.toString(),
      baseBefore: base.toString(), resAfter: res.toString(),
      baseAfter: base.toString(),
    });
  }
  while (bb > 0n) {
    const bit = Number(bb & 1n);
    const resBefore = res;
    const baseBefore = base;
    if (bit === 1) res = (res * base) % mod;
    const resAfter = res;
    base = (base * base) % mod;
    steps.push({
      type: 'bit', i, bit, resBefore: resBefore.toString(),
      baseBefore: baseBefore.toString(), resAfter: resAfter.toString(),
      baseAfter: base.toString(),
    });
    bb >>= 1n;
    i++;
  }
  steps.push({ type: 'done', result: res.toString(), bits });
  return { steps, result: res.toString(), bits };
}
function lab31StairsSteps(n) {
  const ways = [1];
  const steps = [{ type: 'base', i: 0, val: 1 }];
  if (n >= 1) {
    ways[1] = 1;
    steps.push({ type: 'base', i: 1, val: 1 });
  }
  for (let i = 2; i <= n; i++) {
    ways[i] = ways[i - 1] + ways[i - 2];
    steps.push({ type: 'fill', i, val: ways[i], a: ways[i - 1], b: ways[i - 2] });
  }
  steps.push({ type: 'done', val: ways[n] });
  return { steps, ways, result: ways[n] };
}
function lab31GridWaysSteps(r, c) {
  const dp = Array.from({ length: r }, () => new Array(c).fill(0));
  const steps = [];
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) {
      dp[i][j] = (i === 0 && j === 0)
        ? 1
        : (i > 0 ? dp[i - 1][j] : 0) + (j > 0 ? dp[i][j - 1] : 0);
      steps.push({
        type: 'fill', i, j, val: dp[i][j],
        up: i > 0 ? dp[i - 1][j] : null, left: j > 0 ? dp[i][j - 1] : null,
      });
    }
  }
  steps.push({ type: 'done', val: dp[r - 1][c - 1] });
  return { steps, dp, result: dp[r - 1][c - 1] };
}
function lab31DijkstraSteps(n, edges, start, target) {
  const dist = new Array(n + 1).fill(Infinity);
  dist[start] = 0;
  const prev = new Array(n + 1).fill(0);
  const settled = new Array(n + 1).fill(false);
  const steps = [{ type: 'init', dist: dist.slice(), settled: settled.slice() }];
  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    for (let v = 1; v <= n; v++) {
      if (!settled[v] && (u === -1 || dist[v] < dist[u])) u = v;
    }
    if (u === -1 || dist[u] === Infinity) break;
    settled[u] = true;
    const relax = [];
    if (u !== target) {
      edges.forEach((e) => {
        let v = -1;
        if (e[0] === u) v = e[1];
        else if (e[1] === u) v = e[0];
        else return;
        const nd = dist[u] + e[2];
        const improved = nd < dist[v];
        if (improved) { dist[v] = nd; prev[v] = u; }
        relax.push({ u, v, w: e[2], nd, improved, distV: dist[v] });
      });
    }
    steps.push({
      type: 'settle', u, du: dist[u], relax,
      dist: dist.slice(), settled: settled.slice(),
    });
    if (u === target) break;
  }
  const path = [];
  if (dist[target] !== Infinity) {
    let cur = target;
    while (cur !== 0) {
      path.push(cur);
      if (cur === start) break;
      cur = prev[cur];
    }
    path.reverse();
  }
  steps.push({ type: 'done', distT: dist[target], path });
  return { steps, dist, path };
}
function lab31CompositeSteps(n) {
  const sieve = lab9SieveSteps(n);
  const steps = [];
  sieve.steps.forEach((s) => {
    steps.push({
      type: 'sieve', p: s.p, multiples: s.multiples,
      newly: s.newly, crossedAfter: s.crossedAfter,
    });
  });
  const primes = sieve.primes;
  const tong = primes.reduce((acc, v) => acc + v, 0);
  steps.push({ type: 'sum', primes: primes.slice(), dem: primes.length, tong });
  const g = lab31GcdSteps(n, tong);
  g.steps.forEach((s) => {
    if (s.type === 'mod') steps.push({ type: 'gcd', a: s.a, b: s.b, r: s.r });
  });
  steps.push({ type: 'done', dem: primes.length, tong, g: g.g });
  return { steps, primes, dem: primes.length, tong, g: g.g };
}

/* LAB-PURE-END */

/* Bong bóng Thầy Sinh mini dùng chung (cùng class với lab Bài 15 để
   chớp mắt theo body.lesson-eyes-closed). */
function labMiniHtml() {
  return `<div class="l15-mini" aria-hidden="true">
      <img src="/img/teacher-smile.png" alt="">
      <img class="l15-blink" src="/img/teacher-blink.png" alt="">
    </div>`;
}

/* Bộ chạy từng bước dùng chung cho lab: Chạy từng bước / Bước tiếp /
   Quay lại / Làm lại / Hiện đáp án. pos = -1 là BƯỚC 0: trạng thái ban
   đầu khi mở lab, chưa hiện đáp án cuối (bảng/kết quả cuối ẩn, bong bóng
   Thầy chỉ giới thiệu nhiệm vụ). Chạy từng bước hiện dần từng bước;
   nút Hiện đáp án nhảy thẳng tới bước cuối để xem đủ đáp án. Đổi tham
   số (reset) và Làm lại đều quay về bước 0. */
const LAB_STEP0_RESULT = 'Kết quả chưa hiện — bấm <b>Chạy từng bước</b> để xem từng bước, hoặc <b>Hiện đáp án</b> để xem ngay.';
function makeLabStepper(cfg) {
  let pos = -1;
  function refresh() {
    const total = cfg.total();
    cfg.btn.textContent = pos < 0 ? '▶ Chạy từng bước'
      : (pos >= total - 1 ? '↺ Chạy lại từ đầu' : 'Bước tiếp →');
    cfg.backBtn.disabled = pos < 0;
    cfg.resetBtn.disabled = pos < 0;
    if (cfg.revealBtn) {
      cfg.revealBtn.disabled = total <= 0 || pos >= total - 1 ||
        (cfg.revealDisabled ? cfg.revealDisabled() : false);
    }
  }
  function reveal() {
    const total = cfg.total();
    if (total <= 0) return;
    pos = total - 1;
    cfg.onStep(pos);
    refresh();
  }
  cfg.btn.addEventListener('click', () => {
    if (cfg.total() <= 0) return;
    if (pos >= cfg.total() - 1) pos = 0; else pos++;
    cfg.onStep(pos);
    refresh();
  });
  cfg.backBtn.addEventListener('click', () => {
    if (pos < 0) return;
    pos--;
    if (pos < 0) cfg.onReset(); else cfg.onStep(pos);
    refresh();
  });
  cfg.resetBtn.addEventListener('click', () => {
    pos = -1;
    cfg.onReset();
    refresh();
  });
  if (cfg.revealBtn) cfg.revealBtn.addEventListener('click', reveal);
  refresh();
  return {
    reset: () => { pos = -1; refresh(); },
    destroy: () => { pos = -1; },
    pos: () => pos,
    refresh,
    reveal,
  };
}

/* Ô nhập số nguyên cập nhật ngay khi gõ, theo đúng mẫu Bài 15: chỉ nhận
   số nguyên hoàn chỉnh nằm trong [min, max]; ô rỗng, dấu "-" đang gõ dở
   hoặc giá trị ngoài khoảng (đang gõ dở, ví dụ gõ "3" trước khi thành
   "30") thì giữ nguyên giá trị cũ. Rời ô (hoặc Enter): chuẩn hoá hiển thị
   (rỗng/không hợp lệ -> giá trị cũ, ngoài khoảng -> kẹp lại). Không vẽ
   lại chính ô nhập khi đang gõ nên focus/con trỏ không bị mất. */
function bindLabNum(input, opts) {
  input.addEventListener('input', () => {
    const raw = input.value.trim();
    if (!/^-?\d+$/.test(raw)) return;
    const v = parseInt(raw, 10);
    if (v < opts.min || v > opts.max) return; /* tạm thời: giữ cũ */
    if (v !== opts.get()) opts.set(v);
  });
  input.addEventListener('change', () => {
    let v = parseInt(input.value, 10);
    if (isNaN(v)) v = opts.get();
    v = Math.max(opts.min, Math.min(opts.max, v));
    input.value = v;
    if (v !== opts.get()) opts.set(v);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}

/* ================= Bài 9: sàng Eratosthenes ================= */
let lab9N = 30;
let lab9Stepper = null;

function lab9LabHtml() {
  return `
    <div id="sec-lab9">
      <h3>Thử thay đổi tham số</h3>
      <p>Đổi N tùy ý rồi chạy từng bước để xem sàng gạch bội số như thế nào, hoặc bấm Hiện đáp án để xem danh sách nguyên tố ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm sàng Eratosthenes">
        <div class="l15-lab-top">
          <div class="l15-badge">9</div>
          <div>
            <h4>Sàng Eratosthenes tìm số nguyên tố tới N</h4>
            <p>Giữ lại số nguyên tố <code>p</code>, gạch mọi bội số của <code>p</code> bắt đầu từ <code>p*p</code>.
               Số nào không bị gạch tới cuối chính là số nguyên tố.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab9Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <label for="lab9NNum">N =</label>
          <input type="number" id="lab9NNum" value="30" min="10" max="60" step="1" aria-label="Giá trị N">
          <input type="range" id="lab9NRange" value="30" min="10" max="60" step="1" aria-label="Kéo để đổi N">
          <span class="labx-formula">lưới số từ 2 tới N (N từ 10 tới 60 cho vừa màn hình)</span>
          <button class="l15-tool" id="lab9ResetSample" type="button">↺ Về mẫu N = 30</button>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Lưới số <span class="l15-hint">— ô xanh đậm là số nguyên tố, ô gạch chéo là hợp số đã bị sàng loại</span></div>
          <div class="labx-sieve" id="lab9Grid"></div>
          <div class="labx-legend">
            <span><i class="labx-sw labx-sw-p"></i> p đang xét</span>
            <span><i class="labx-sw labx-sw-new"></i> vừa bị gạch ở bước này</span>
            <span><i class="labx-sw labx-sw-crossed"></i> đã bị gạch từ trước</span>
            <span><i class="labx-sw labx-sw-prime"></i> nguyên tố (kết quả cuối)</span>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab9Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab9Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab9Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab9Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab9Info"></span>
        </div>
        <div class="labx-result" id="lab9Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt N = 50 rồi chạy từng bước: bước <code>p = 7</code> gạch thêm số nào? Vì sao chỉ cần xét <code>p</code> tới khi <code>p*p ≤ N</code>?</li>
          <li>Vì sao khi xét <code>p = 5</code>, Thầy bắt đầu gạch từ <code>25</code> mà không gạch <code>10, 15, 20</code> nữa?</li>
          <li>Tìm N nhỏ nhất (trong khoảng 10..60) để có đúng <code>15</code> số nguyên tố.</li>
        </ol>
      </section>
    </div>`;
}

function lab9Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  const run = lab9SieveSteps(lab9N);
  const step = stepping ? run.steps[stepPos] : null;
  const primeSet = new Set(run.primes);
  let grid = '';
  for (let v = 2; v <= lab9N; v++) {
    let cls = 'labx-num';
    if (stepping) {
      if (v === step.p) cls += ' is-p';
      else if (step.newly.indexOf(v) !== -1) cls += ' is-new';
      else if (step.crossedAfter[v]) cls += ' is-crossed';
      if (step.multiples.indexOf(v) !== -1 && v !== step.p) cls += ' is-multiple';
      /* Bước cuối: số chưa bị gạch chính là nguyên tố — tô xanh đậm. */
      if (stepPos === run.steps.length - 1 && primeSet.has(v) && v !== step.p) cls += ' is-prime';
    }
    /* Bước 0: lưới trung tính, chưa gạch ô nào, chưa lộ nguyên tố. */
    grid += '<span class="' + cls + '">' + v + '</span>';
  }
  $('lab9Grid').innerHTML = grid;
  const bubble = $('lab9Bubble');
  const result = $('lab9Result');
  if (stepping) {
    const p = step.p;
    const crossedCount = step.crossedAfter.filter(Boolean).length;
    let why;
    if (p === 2) {
      why = 'Bắt đầu gạch từ <code>2×2 = 4</code> vì 2 là số nguyên tố phải giữ lại, bội số đầu tiên cần loại là <code>2×2</code>.';
    } else {
      why = 'Vì sao bắt đầu từ <code>' + p + '×' + p + ' = ' + (p * p) + '</code>? Các bội nhỏ hơn như <code>' +
        p + '×2 = ' + (2 * p) + '</code>' + (p > 3 ? ', <code>' + p + '×3 = ' + (3 * p) + '</code>' : '') +
        ' đều đã bị gạch khi xét thừa số nguyên tố nhỏ hơn rồi, gạch lại chỉ tốn công.';
    }
    bubble.innerHTML = '<code>p = ' + p + '</code> chưa bị gạch nên <b>' + p + ' là số nguyên tố</b> — tô xanh đậm và giữ lại. ' +
      'Gạch các bội của ' + p + ' từ <code>' + (p * p) + '</code>: vừa gạch thêm <b>' + step.newly.join(', ') + '</b>' +
      (step.multiples.length > step.newly.length
        ? ' (các bội ' + step.multiples.filter((j) => step.newly.indexOf(j) === -1).join(', ') + ' đã bị gạch từ trước nên chỉ viền cam).'
        : '.') +
      ' ' + why +
      (stepPos === run.steps.length - 1
        ? ' <b>Dừng ở đây:</b> số tiếp theo cần xét đã có bình phương lớn hơn N = ' + lab9N +
          ' (hợp số nào tới N cũng có thừa số nguyên tố ≤ √N). Mọi số chưa bị gạch đều là nguyên tố!'
        : '');
    $('lab9Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length + ' (p = ' + p + ')';
    result.innerHTML = stepPos === run.steps.length - 1
      ? '<b>Kết quả:</b> các số nguyên tố tới ' + lab9N + ' là <b>' + run.primes.join(', ') +
        '</b> — đếm được <b>' + run.primes.length + ' số nguyên tố</b>.'
      : 'Đã gạch <b>' + crossedCount + ' hợp số</b>, còn <b>' + (lab9N - 1 - crossedCount) +
        ' số</b> chưa bị gạch (trong đó có các nguyên tố và hợp số chờ bước sau).';
  } else {
    bubble.innerHTML = 'Nhiệm vụ: tìm mọi số nguyên tố tới <b>N = ' + lab9N + '</b> bằng sàng Eratosthenes. ' +
      'Bấm <b>Chạy từng bước</b> để xem Thầy gạch bội số của từng <code>p</code>, hoặc <b>Hiện đáp án</b> để xem danh sách nguyên tố ngay.';
    $('lab9Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab9SetN(v, fromSlider) {
  lab9N = v;
  if (!fromSlider) $('lab9NRange').value = v;
  if (fromSlider) $('lab9NNum').value = v;
  if (lab9Stepper) lab9Stepper.reset();
  lab9Render();
}
function lab9Destroy() {
  if (lab9Stepper) { lab9Stepper.destroy(); lab9Stepper = null; }
}
function lab9Init() {
  if (!$('lab9Grid')) return;
  lab9Destroy();
  lab9Stepper = makeLabStepper({
    btn: $('lab9Step'), backBtn: $('lab9Back'), resetBtn: $('lab9Reset'), revealBtn: $('lab9Reveal'),
    total: () => lab9SieveSteps(lab9N).steps.length,
    onStep: (i) => lab9Render(i),
    onReset: () => lab9Render(),
  });
  $('lab9NNum').value = lab9N;
  $('lab9NRange').value = lab9N;
  bindLabNum($('lab9NNum'), { min: 10, max: 60, get: () => lab9N, set: (v) => lab9SetN(v, false) });
  $('lab9NRange').addEventListener('input', function () { lab9SetN(parseInt(this.value, 10), true); });
  $('lab9ResetSample').addEventListener('click', () => { $('lab9NNum').value = 30; lab9SetN(30, false); });
  lab9Render();
}

/* ================= Bài 17: tìm kiếm nhị phân ================= */
const LAB17_SAMPLE = [1, 3, 5, 7, 9, 11, 13];
let lab17Arr = LAB17_SAMPLE.slice();
let lab17X = 7;
let lab17Stepper = null;

function lab17LabHtml() {
  return `
    <div id="sec-lab17">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa mảng và giá trị x rồi chạy từng bước để xem khoảng <code>[l, r]</code> thu hẹp dần như thế nào, hoặc bấm Hiện đáp án để xem kết luận ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm tìm kiếm nhị phân">
        <div class="l15-lab-top">
          <div class="l15-badge">17</div>
          <div>
            <h4>Tìm kiếm nhị phân trên mảng đã sắp xếp</h4>
            <p>Mỗi bước nhìn vào phần tử giữa <code>a[mid]</code>: bằng <code>x</code> thì xong, nhỏ hơn thì bỏ nửa trái,
               lớn hơn thì bỏ nửa phải. Chỉ đúng khi mảng <b>đã sắp xếp tăng dần</b>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab17Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <label for="lab17XNum">Tìm x =</label>
          <input type="number" id="lab17XNum" value="7" min="-99" max="99" step="1" aria-label="Giá trị x cần tìm">
          <input type="range" id="lab17XRange" value="7" min="-5" max="20" step="1" aria-label="Kéo để đổi x">
          <span class="labx-formula">mid = l + (r − l) / 2</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Mảng a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử; khoảng [l, r] đang xét tô màu, ngoài khoảng mờ đi</span></div>
          <div class="l15-arr" id="lab17Arr"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab17Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab17Rand" type="button">🎲 Mảng ngẫu nhiên (đã sắp xếp)</button>
            <button class="l15-tool" id="lab17Miss" type="button">Thử x không có trong mảng</button>
            <button class="l15-tool" id="lab17ResetSample" type="button">↺ Về mảng mẫu</button>
          </div>
          <div class="l15-warn labx-warn" id="lab17Warn" hidden>
            <b>Mảng chưa sắp xếp tăng dần!</b> Tìm kiếm nhị phân chỉ đúng trên mảng đã sắp xếp —
            chạy tiếp sẽ cho kết luận sai. Em sửa lại các ô, hoặc bấm nút dưới đây để Thầy sắp xếp giúp.
            <div class="l15-arr-tools">
              <button class="l15-tool" id="lab17Sort" type="button">Sắp xếp lại tăng dần</button>
            </div>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab17Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab17Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab17Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab17Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab17Info"></span>
        </div>
        <div class="labx-result" id="lab17Result" aria-live="polite"></div>
        <div class="labx-bounds" id="lab17Bounds"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Tạo mảng có một giá trị lặp lại 3 lần rồi tìm giá trị đó: <code>lower_bound</code> và <code>upper_bound</code> chênh nhau bao nhiêu?</li>
          <li>Tìm một <code>x</code> lớn hơn mọi phần tử: <code>lower_bound</code> trả về vị trí nào? Vì sao code mẫu in <code>-1</code>?</li>
          <li>Cố tình sửa một ô làm mảng mất thứ tự rồi đoán xem vì sao thuật toán có thể kết luận sai.</li>
        </ol>
      </section>
    </div>`;
}

function lab17RenderArr(step, foundIdx, keepArr) {
  const container = $('lab17Arr');
  if (keepArr) {
    /* Đang gõ dở: giữ nguyên ô nhập (focus/con trỏ), chỉ bỏ vệt bước cũ. */
    container.querySelectorAll('.labx-bcell').forEach((c) => {
      c.classList.remove('is-in', 'is-out', 'is-mid', 'is-found');
      const tag = c.querySelector('.labx-tag');
      if (tag) tag.textContent = '';
    });
    return;
  }
  container.innerHTML = '';
  lab17Arr.forEach((v, i) => {
    const cell = document.createElement('div');
    let cls = 'labx-bcell';
    let tag = '';
    if (step) {
      cls += (i >= step.l && i <= step.r) ? ' is-in' : ' is-out';
      if (i === step.mid) { cls += ' is-mid'; tag = 'mid'; }
      if (i === step.l) tag = tag ? tag + ' · l' : 'l';
      if (i === step.r) tag = tag ? tag + ' · r' : 'r';
    }
    if (foundIdx === i) { cls += ' is-found'; tag = tag ? tag + ' · ✓' : '✓ tìm thấy'; }
    cell.className = cls;
    cell.innerHTML =
      '<span class="l15-idx">a[' + i + ']</span>' +
      '<span class="labx-bbox"><input type="number" value="' + v + '" min="-99" max="99" ' +
      'aria-label="Phần tử a[' + i + ']">' +
      '<button type="button" class="l15-xoa" aria-label="Bớt phần tử a[' + i + ']" title="Bớt phần tử này">×</button></span>' +
      '<span class="labx-tag">' + tag + '</span>';
    const input = cell.querySelector('input');
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!/^-?\d+$/.test(raw)) return;
      lab17Arr[i] = Math.max(-99, Math.min(99, parseInt(raw, 10)));
      if (lab17Stepper) lab17Stepper.reset();
      lab17Render(undefined, { keepArr: true });
    });
    input.addEventListener('change', () => {
      let nv = parseInt(input.value, 10);
      if (isNaN(nv)) nv = lab17Arr[i];
      lab17Arr[i] = Math.max(-99, Math.min(99, nv));
      if (lab17Stepper) lab17Stepper.reset();
      lab17Render();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    cell.querySelector('.l15-xoa').addEventListener('click', () => {
      if (lab17Arr.length > 3) {
        lab17Arr.splice(i, 1);
        if (lab17Stepper) lab17Stepper.reset();
        lab17Render();
      }
    });
    container.appendChild(cell);
  });
}

function lab17Render(stepPos, opts) {
  const sorted = lab17IsSorted(lab17Arr);
  const run = lab17SearchSteps(lab17Arr, lab17X);
  const stepping = sorted && stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  /* Bước 0 chưa lộ vị trí tìm thấy. */
  const foundShown = stepping
    ? (step.cmp === 0 ? step.mid : -1)
    : -1;
  lab17RenderArr(step, foundShown, !!(opts && opts.keepArr));
  $('lab17Warn').hidden = sorted;
  $('lab17Step').disabled = !sorted;
  const bubble = $('lab17Bubble');
  const result = $('lab17Result');
  const bounds = $('lab17Bounds');
  if (!sorted) {
    bubble.innerHTML = 'Khoan đã — mảng <b>chưa sắp xếp tăng dần</b> nên Thầy chưa chạy tìm kiếm nhị phân được. ' +
      'Em sửa các ô cho đúng thứ tự, hoặc bấm <b>Sắp xếp lại tăng dần</b> ở khung cảnh báo phía dưới.';
    $('lab17Info').textContent = '';
    result.innerHTML = '<b>Chưa kết luận được:</b> mảng chưa sắp xếp.';
    bounds.innerHTML = '';
    return;
  }
  const count = run.upper - run.lower;
  /* lower/upper bound là một phần đáp án: chỉ hiện ở bước cuối. */
  const atEnd = stepping && stepPos === run.steps.length - 1;
  bounds.innerHTML = atEnd
    ? '<span class="labx-bound"><code>lower_bound(x)</code> = <b>' + run.lower + '</b>' +
      (run.lower < lab17Arr.length ? ' (a[' + run.lower + '] = ' + lab17Arr[run.lower] + ', phần tử đầu tiên ≥ x)' : ' (= n, mọi phần tử đều &lt; x)') + '</span>' +
      '<span class="labx-bound"><code>upper_bound(x)</code> = <b>' + run.upper + '</b>' +
      (run.upper < lab17Arr.length ? ' (a[' + run.upper + '] = ' + lab17Arr[run.upper] + ', phần tử đầu tiên &gt; x)' : ' (= n, không có phần tử &gt; x)') + '</span>' +
      '<span class="labx-bound">x xuất hiện <b>' + count + ' lần</b> (= upper − lower)</span>'
    : '<span class="labx-bound"><code>lower_bound(x)</code> và <code>upper_bound(x)</code> sẽ hiện khi chạy tới bước cuối.</span>';
  const conclusion = run.found >= 0
    ? '<b>Kết luận:</b> tìm thấy <b>x = ' + lab17X + '</b> tại vị trí <b>a[' + run.found + ']</b>' +
      (run.lower !== run.found
        ? ' (lần xuất hiện đầu tiên ở a[' + run.lower + '] theo lower_bound).'
        : '.')
    : '<b>Kết luận:</b> <b>không có</b> x = ' + lab17X + ' trong mảng. Nếu chèn x vào để giữ thứ tự thì chèn tại vị trí <b>' +
      run.lower + '</b> (chính là lower_bound).';
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    let decide;
    if (step.cmp === 0) {
      decide = '<code>a[' + step.mid + '] = ' + step.val + '</code> <b>bằng đúng x</b> — tìm thấy tại vị trí <b>' + step.mid + '</b>!';
    } else if (step.cmp < 0) {
      decide = '<code>a[' + step.mid + '] = ' + step.val + ' &lt; x = ' + lab17X + '</code> nên x (nếu có) phải nằm <b>bên phải</b>: ' +
        'bỏ nửa trái, đặt <code>l = mid + 1 = ' + (step.mid + 1) + '</code>.';
    } else {
      decide = '<code>a[' + step.mid + '] = ' + step.val + ' &gt; x = ' + lab17X + '</code> nên x (nếu có) phải nằm <b>bên trái</b>: ' +
        'bỏ nửa phải, đặt <code>r = mid − 1 = ' + (step.mid - 1) + '</code>.';
    }
    bubble.innerHTML = 'Khoảng đang xét <code>[l, r] = [' + step.l + ', ' + step.r + ']</code>, ' +
      '<code>mid = ' + step.l + ' + (' + step.r + ' − ' + step.l + ') / 2 = ' + step.mid + '</code>. ' + decide +
      (lastStep && step.cmp !== 0
        ? ' Sau bước này <code>l &gt; r</code>, khoảng rỗng — <b>x không có trong mảng</b>.'
        : '');
    $('lab17Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      ' (l = ' + step.l + ', r = ' + step.r + ', mid = ' + step.mid + ')';
    result.innerHTML = lastStep ? conclusion
      : 'Khoảng còn lại sau bước này: <b>' +
        (step.cmp < 0 ? '[' + (step.mid + 1) + ', ' + step.r + ']' : '[' + step.l + ', ' + (step.mid - 1) + ']') +
        '</b> — bấm <b>Bước tiếp</b> để thu hẹp nữa.';
  } else {
    bubble.innerHTML = 'Nhiệm vụ: tìm <b>x = ' + lab17X + '</b> trong mảng ' + lab17Arr.length + ' phần tử đã sắp xếp. ' +
      'Theo em, x có trong mảng không, và thuật toán cần mấy lần so sánh ở giữa? ' +
      'Bấm <b>Chạy từng bước</b> để xem khoảng <code>[l, r]</code> thu hẹp, hoặc <b>Hiện đáp án</b> để xem kết luận ngay.';
    $('lab17Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab17SetX(v, fromSlider) {
  lab17X = v;
  if (!fromSlider) $('lab17XRange').value = Math.max(-5, Math.min(20, v));
  if (fromSlider) $('lab17XNum').value = v;
  if (lab17Stepper) lab17Stepper.reset();
  lab17Render();
}
function lab17Destroy() {
  if (lab17Stepper) { lab17Stepper.destroy(); lab17Stepper = null; }
}
function lab17Init() {
  if (!$('lab17Arr')) return;
  lab17Destroy();
  lab17Stepper = makeLabStepper({
    btn: $('lab17Step'), backBtn: $('lab17Back'), resetBtn: $('lab17Reset'), revealBtn: $('lab17Reveal'), revealDisabled: () => !lab17IsSorted(lab17Arr),
    total: () => lab17SearchSteps(lab17Arr, lab17X).steps.length,
    onStep: (i) => lab17Render(i),
    onReset: () => lab17Render(),
  });
  $('lab17XNum').value = lab17X;
  $('lab17XRange').value = Math.max(-5, Math.min(20, lab17X));
  bindLabNum($('lab17XNum'), { min: -99, max: 99, get: () => lab17X, set: (v) => lab17SetX(v, false) });
  $('lab17XRange').addEventListener('input', function () { lab17SetX(parseInt(this.value, 10), true); });
  $('lab17Add').addEventListener('click', () => {
    if (lab17Arr.length < 12) {
      lab17Arr.push(Math.min(99, lab17Arr[lab17Arr.length - 1] + 2));
      lab17Stepper.reset(); lab17Render();
    }
  });
  $('lab17Rand').addEventListener('click', () => {
    const s = new Set();
    while (s.size < 7) s.add(Math.floor(Math.random() * 30) - 5);
    lab17Arr = Array.from(s).sort((x, y) => x - y);
    lab17Stepper.reset(); lab17Render();
  });
  $('lab17Miss').addEventListener('click', () => {
    let cand = lab17Arr[0] - 1;
    for (let v = lab17Arr[0]; v <= lab17Arr[lab17Arr.length - 1]; v++) {
      if (lab17Arr.indexOf(v) === -1) { cand = v; break; }
    }
    $('lab17XNum').value = cand;
    lab17SetX(cand, false);
  });
  $('lab17ResetSample').addEventListener('click', () => {
    lab17Arr = LAB17_SAMPLE.slice();
    $('lab17XNum').value = 7;
    lab17SetX(7, false);
  });
  $('lab17Sort').addEventListener('click', () => {
    lab17Arr.sort((x, y) => x - y);
    lab17Stepper.reset(); lab17Render();
  });
  lab17Render();
}

/* ================= Bài 11: lũy thừa nhanh a^b mod m ================= */
let lab11A = 2;
let lab11B = 10;
let lab11M = 1000;
let lab11Stepper = null;

function lab11LabHtml() {
  return `
    <div id="sec-lab11">
      <h3>Thử thay đổi tham số</h3>
      <p>Đổi a, b, m tùy ý rồi chạy từng bước theo từng bit của b để xem <code>res</code> và <code>base</code> biến đổi, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm lũy thừa nhanh">
        <div class="l15-lab-top">
          <div class="l15-badge">11</div>
          <div>
            <h4>Lũy thừa nhanh a<sup>b</sup> mod m theo bit của b</h4>
            <p>Viết <code>b</code> ở hệ nhị phân: bit nào bằng 1 thì nhân <code>res</code> với <code>base</code> tương ứng,
               sau mỗi bit lại bình phương <code>base</code>. Chỉ cần số bước bằng số bit của b, tức <code>O(log b)</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab11Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <label for="lab11ANum">a =</label>
          <input type="number" id="lab11ANum" value="2" min="0" max="1000000" step="1" aria-label="Cơ số a">
          <label for="lab11BNum">b =</label>
          <input type="number" id="lab11BNum" value="10" min="0" max="1000000" step="1" aria-label="Số mũ b">
          <label for="lab11MNum">m =</label>
          <input type="number" id="lab11MNum" value="1000" min="1" max="1000000" step="1" aria-label="Mô-đun m">
          <span class="labx-formula">a, b, m ≤ 10<sup>6</sup> để tích hai số nhỏ hơn m không tràn số nguyên của trình duyệt</span>
        </div>
        <div class="l15-arr-tools">
          <button class="l15-tool" id="lab11Preset1" type="button">Mẫu: 2<sup>10</sup> mod 1000</button>
          <button class="l15-tool" id="lab11Preset2" type="button">Thử 3<sup>5</sup> mod 7</button>
          <button class="l15-tool" id="lab11Preset3" type="button">Thử b = 0</button>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">b ở hệ nhị phân <span class="l15-hint">— xét từ bit thấp nhất (bên phải) lên; ô cam đỏ là bit đang xét</span></div>
          <div class="labx-bits" id="lab11Bits"></div>
          <div class="l15-grid">
            <div class="l15-panel">
              <h4>Biến <span class="l15-mono">res</span> (kết quả đang gom)</h4>
              <div class="labx-big" id="lab11Res">1</div>
              <p class="l15-sub" id="lab11ResSub"></p>
            </div>
            <div class="l15-panel">
              <h4>Biến <span class="l15-mono">base</span> (= a<sup>2<sup>i</sup></sup> mod m)</h4>
              <div class="labx-big" id="lab11Base">2</div>
              <p class="l15-sub" id="lab11BaseSub"></p>
            </div>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab11Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab11Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab11Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab11Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab11Info"></span>
        </div>
        <div class="labx-result" id="lab11Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt <code>b = 13</code> (nhị phân <code>1101</code>): <code>res</code> được nhân ở những bit nào? Vì sao <code>13 = 8 + 4 + 1</code>?</li>
          <li>Thử <code>m = 1</code>: kết quả luôn là bao nhiêu, vì sao?</li>
          <li>Đặt <code>b = 1000000</code>: thuật toán cần bao nhiêu bước, so với nhân lặp <code>b</code> lần thì chênh thế nào?</li>
        </ol>
      </section>
    </div>`;
}

function lab11CheckText(run) {
  const pow = Math.pow(lab11A, lab11B);
  if (Number.isSafeInteger(pow)) {
    return 'Đối chiếu trực tiếp: <code>' + lab11A + '<sup>' + lab11B + '</sup> = ' + pow +
      '</code>, <code>' + pow + ' mod ' + lab11M + ' = ' + (pow % lab11M) + '</code> — khớp!';
  }
  return 'Số <code>' + lab11A + '<sup>' + lab11B + '</sup></code> quá lớn để tính trực tiếp, ' +
    'đối chiếu bằng nhân lặp lấy mod từng lần cho <b>' + lab11PowBrute(lab11A, lab11B, lab11M) + '</b> — khớp!';
}
function lab11Render(stepPos) {
  const run = lab11PowSteps(lab11A, lab11B, lab11M);
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  /* Dải bit: hiện từ bit cao xuống bit thấp, ghi kèm lũy thừa 2^i. */
  const bits = run.bits.split('');
  let bitsHtml = '<span class="labx-bits-eq">b = ' + lab11B + ' = </span>';
  bits.forEach((ch, idx) => {
    const i = bits.length - 1 - idx;
    const cls = 'labx-bit' + (ch === '1' ? ' is-one' : '') +
      (step && step.i === i ? ' is-current' : '') +
      (step && step.i > i ? ' is-done' : '');
    bitsHtml += '<span class="' + cls + '"><b>' + ch + '</b><small>2<sup>' + i + '</sup></small></span>';
  });
  $('lab11Bits').innerHTML = bitsHtml;
  const bubble = $('lab11Bubble');
  const result = $('lab11Result');
  if (stepping && lab11B === 0) {
    $('lab11Res').textContent = run.result;
    $('lab11Base').textContent = ((lab11A % lab11M) + lab11M) % lab11M;
    $('lab11ResSub').textContent = 'res = 1 % m ngay từ đầu, vòng lặp không chạy lần nào.';
    $('lab11BaseSub').textContent = 'base = a % m, không cần dùng tới.';
    bubble.innerHTML = '<code>b = 0</code> nên vòng lặp <code>while (b &gt; 0)</code> không chạy lần nào: ' +
      'kết quả là <code>res = 1 % ' + lab11M + ' = ' + run.result + '</code>, đúng quy ước <code>a<sup>0</sup> = 1</code> trong code mẫu.';
    $('lab11Info').textContent = 'Bước 1 / 1 (b = 0)';
    result.innerHTML = '<b>Kết quả:</b> ' + lab11A + '<sup>0</sup> mod ' + lab11M + ' = <b>' + run.result + '</b>. ' + lab11CheckText(run);
    return;
  }
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    $('lab11Res').textContent = step.resAfter;
    $('lab11Base').textContent = step.baseAfter;
    $('lab11ResSub').innerHTML = step.bit === 1
      ? 'Vừa nhân: ' + step.resBefore + ' × ' + step.baseBefore + ' mod ' + lab11M + ' = ' + step.resAfter + '.'
      : 'Bit bằng 0 nên res giữ nguyên ' + step.resAfter + '.';
    $('lab11BaseSub').innerHTML = 'Vừa bình phương: ' + step.baseBefore + '<sup>2</sup> mod ' + lab11M + ' = ' + step.baseAfter +
      ' (chuẩn bị cho bit 2<sup>' + (step.i + 1) + '</sup>).';
    bubble.innerHTML = 'Xét bit <code>2<sup>' + step.i + '</sup></code> của b: bit này bằng <b>' + step.bit + '</b>, ' +
      'lúc này <code>base = ' + lab11A + '<sup>' + Math.pow(2, step.i) + '</sup> mod ' + lab11M + ' = ' + step.baseBefore + '</code>. ' +
      (step.bit === 1
        ? 'Bit bằng 1 nghĩa là <code>a<sup>b</sup></code> chứa thừa số <code>a<sup>' + Math.pow(2, step.i) + '</sup></code>, ' +
          'nên nhân vào: <code>res = ' + step.resBefore + ' × ' + step.baseBefore + ' mod ' + lab11M + ' = ' + step.resAfter + '</code>. '
        : 'Bit bằng 0 nghĩa là <code>a<sup>b</sup></code> không chứa thừa số <code>a<sup>' + Math.pow(2, step.i) + '</sup></code>, ' +
          '<code>res</code> giữ nguyên <b>' + step.resAfter + '</b>. ') +
      'Sau đó bình phương base: <code>base = ' + step.baseBefore + '<sup>2</sup> mod ' + lab11M + ' = ' + step.baseAfter + '</code>' +
      (lastStep ? '. <b>Hết bit — res chính là đáp án!</b>' : ' để sẵn sàng cho bit tiếp theo.');
    $('lab11Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length + ' (bit 2^' + step.i + ' = ' + step.bit + ')';
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> ' + lab11A + '<sup>' + lab11B + '</sup> mod ' + lab11M + ' = <b>' + run.result + '</b>. ' + lab11CheckText(run)
      : 'Đang gom: <code>res = ' + step.resAfter + '</code>, còn ' + (run.steps.length - stepPos - 1) + ' bit nữa.';
  } else {
    /* Bước 0: chỉ hiện giá trị khởi tạo res = 1 % m, base = a % m. */
    $('lab11Res').textContent = 1 % lab11M;
    $('lab11Base').textContent = ((lab11A % lab11M) + lab11M) % lab11M;
    $('lab11ResSub').textContent = 'res khởi tạo = 1 % m, chưa nhân thừa số nào.';
    $('lab11BaseSub').textContent = 'base ban đầu = a % m = ' + (((lab11A % lab11M) + lab11M) % lab11M) + '.';
    bubble.innerHTML = 'Nhiệm vụ: tính <code>' + lab11A + '<sup>' + lab11B + '</sup> mod ' + lab11M + '</code> bằng cách xét từng bit của b = ' + lab11B +
      ' (nhị phân <code>' + run.bits + '</code>) thay vì nhân lặp ' + lab11B + ' lần. ' +
      'Bấm <b>Chạy từng bước</b> để xem res gom dần theo từng bit, hoặc <b>Hiện đáp án</b> để xem kết quả ngay.';
    $('lab11Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab11SyncInputs() {
  $('lab11ANum').value = lab11A;
  $('lab11BNum').value = lab11B;
  $('lab11MNum').value = lab11M;
}
function lab11Changed() {
  if (lab11Stepper) lab11Stepper.reset();
  lab11Render();
}
function lab11Destroy() {
  if (lab11Stepper) { lab11Stepper.destroy(); lab11Stepper = null; }
}
function lab11Init() {
  if (!$('lab11Bits')) return;
  lab11Destroy();
  lab11Stepper = makeLabStepper({
    btn: $('lab11Step'), backBtn: $('lab11Back'), resetBtn: $('lab11Reset'), revealBtn: $('lab11Reveal'),
    total: () => lab11PowSteps(lab11A, lab11B, lab11M).steps.length,
    onStep: (i) => lab11Render(i),
    onReset: () => lab11Render(),
  });
  lab11SyncInputs();
  bindLabNum($('lab11ANum'), { min: 0, max: 1000000, get: () => lab11A, set: (v) => { lab11A = v; lab11Changed(); } });
  bindLabNum($('lab11BNum'), { min: 0, max: 1000000, get: () => lab11B, set: (v) => { lab11B = v; lab11Changed(); } });
  bindLabNum($('lab11MNum'), { min: 1, max: 1000000, get: () => lab11M, set: (v) => { lab11M = v; lab11Changed(); } });
  const preset = (a, b, m) => () => { lab11A = a; lab11B = b; lab11M = m; lab11SyncInputs(); lab11Changed(); };
  $('lab11Preset1').addEventListener('click', preset(2, 10, 1000));
  $('lab11Preset2').addEventListener('click', preset(3, 5, 7));
  $('lab11Preset3').addEventListener('click', preset(2, 0, 1000));
  lab11Render();
}

/* ================= Bài 22: sắp xếp với comparator ================= */
const LAB22_SAMPLE = [5, -2, 8, 1, -7, 4];
const LAB22_MODES = [
  { id: 'asc', label: 'Tăng dần', code: 'bool cmp(int x, int y) {\n    return x < y;   // x nhỏ hơn thì đứng trước\n}' },
  { id: 'desc', label: 'Giảm dần', code: 'bool cmp(int x, int y) {\n    return x > y;   // x lớn hơn thì đứng trước\n}' },
  { id: 'abs', label: 'Theo trị tuyệt đối', code: 'bool cmp(int x, int y) {\n    if (abs(x) != abs(y)) return abs(x) < abs(y);\n    return x < y;   // |x| = |y|: số nhỏ hơn đứng trước\n}' },
  { id: 'even', label: 'Chẵn trước, lẻ sau', code: 'bool cmp(int x, int y) {\n    if (x % 2 != y % 2) return x % 2 == 0;  // chẵn trước\n    return x < y;   // cùng chẵn/lẻ: tăng dần\n}' },
];
let lab22Arr = LAB22_SAMPLE.slice();
let lab22Mode = 'asc';
let lab22Stepper = null;

function lab22LabHtml() {
  return `
    <div id="sec-lab22">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa mảng và đổi tiêu chí <code>cmp</code> rồi chạy từng bước để xem
         hai phần tử kề nhau được so sánh và đổi chỗ theo comparator như thế nào, hoặc bấm Hiện đáp án để xem thứ tự đích ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm sắp xếp với comparator">
        <div class="l15-lab-top">
          <div class="l15-badge">22</div>
          <div>
            <h4>Sắp xếp theo comparator: cmp(x, y) đúng nghĩa là x đứng trước y</h4>
            <p>Thầy minh họa bằng nổi bọt cho dễ nhìn: so hai ô kề nhau, nếu ô phải phải đứng trước ô trái
               theo <code>cmp</code> thì đổi chỗ. Hết mỗi lượt, ô cuối lượt đã đúng vị trí và đổi màu xanh đậm.
               <code>sort()</code> thật nhanh hơn nhưng vẫn hỏi <code>cmp</code> đúng câu hỏi này.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab22Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Tiêu chí cmp:</span>
          <div class="laby-seg" id="lab22Modes" role="group" aria-label="Chọn tiêu chí comparator">
            ${LAB22_MODES.map((m) => '<button type="button" data-mode="' + m.id + '">' + m.label + '</button>').join('')}
          </div>
        </div>
        <pre class="laby-code" id="lab22Cmp" aria-label="Đoạn mã comparator tương ứng"></pre>
        <div class="labx-zone">
          <div class="l15-arr-label">Mảng a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử; hai ô cam đỏ là cặp đang so sánh, ô xanh đậm đã đúng vị trí</span></div>
          <div class="l15-arr" id="lab22Arr"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab22Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab22Rand" type="button">🎲 Mảng ngẫu nhiên</button>
            <button class="l15-tool" id="lab22ResetSample" type="button">↺ Về mảng mẫu</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab22Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab22Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab22Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab22Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab22Info"></span>
        </div>
        <div class="labx-result" id="lab22Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Chọn <b>Theo trị tuyệt đối</b> với mảng mẫu: vì sao <code>-2</code> đứng trước <code>4</code> còn <code>-7</code> lại đứng sau <code>5</code>?</li>
          <li>Chọn <b>Chẵn trước, lẻ sau</b> rồi sửa một ô thành số chẵn âm, ví dụ <code>-4</code>: nó xếp ở đâu trong nhóm chẵn? Vì sao <code>x % 2 == 0</code> vẫn đúng với số âm trong C++?</li>
          <li>Thử viết comparator dùng <code>&lt;=</code> thay vì <code>&lt;</code> trong đầu: khi <code>x = y</code>, <code>cmp(x, y)</code> và <code>cmp(y, x)</code> cùng đúng — điều đó phá vỡ quy tắc nào của bài?</li>
        </ol>
      </section>
    </div>`;
}

function lab22Reason(x, y, swap) {
  /* x = ô trái, y = ô phải; đổi chỗ khi cmp(y, x) đúng. */
  const verdict = swap
    ? 'nên <code>cmp(' + y + ', ' + x + ')</code> <b>đúng</b> — ' + y + ' phải đứng trước ' + x + ', <b>đổi chỗ</b>.'
    : 'nên <code>cmp(' + y + ', ' + x + ')</code> <b>sai</b> — ' + y + ' không đứng trước ' + x + ', <b>giữ nguyên</b>.';
  if (lab22Mode === 'desc') {
    return 'Tiêu chí giảm dần hỏi: ' + y + ' có lớn hơn ' + x + ' không? ' +
      (swap ? y + ' &gt; ' + x + ' ' : y + ' ≤ ' + x + ' ') + verdict;
  }
  if (lab22Mode === 'abs') {
    if (Math.abs(x) !== Math.abs(y)) {
      return 'So trị tuyệt đối: <code>|' + y + '| = ' + Math.abs(y) + '</code> với <code>|' + x + '| = ' + Math.abs(x) + '</code>, ' +
        (swap ? Math.abs(y) + ' &lt; ' + Math.abs(x) + ' ' : Math.abs(y) + ' &gt; ' + Math.abs(x) + ' ') + verdict;
    }
    return 'Trị tuyệt đối bằng nhau (<code>|' + x + '| = |' + y + '| = ' + Math.abs(x) + '</code>) nên xét tiêu chí phụ: ' +
      (swap ? y + ' &lt; ' + x + ' ' : y + ' ≥ ' + x + ' ') + verdict;
  }
  if (lab22Mode === 'even') {
    const px = Math.abs(x) % 2;
    const py = Math.abs(y) % 2;
    const name = (v) => (Math.abs(v) % 2 === 0 ? 'chẵn' : 'lẻ');
    if (px !== py) {
      return x + ' là số ' + name(x) + ', ' + y + ' là số ' + name(y) + ': chẵn phải đứng trước lẻ, ' + verdict;
    }
    return 'Cả hai đều là số ' + name(x) + ' nên xét tiêu chí phụ tăng dần: ' +
      (swap ? y + ' &lt; ' + x + ' ' : y + ' ≥ ' + x + ' ') + verdict;
  }
  return 'Tiêu chí tăng dần hỏi: ' + y + ' có nhỏ hơn ' + x + ' không? ' +
    (swap ? y + ' &lt; ' + x + ' ' : y + ' ≥ ' + x + ' ') + verdict;
}

function lab22RenderArr(values, step, keepArr) {
  const container = $('lab22Arr');
  if (keepArr) {
    container.querySelectorAll('.labx-bcell').forEach((c) => {
      c.classList.remove('is-cmp', 'is-locked', 'is-swapped');
      const tag = c.querySelector('.labx-tag');
      if (tag) tag.textContent = '';
    });
    return;
  }
  const stepping = !!step;
  container.innerHTML = '';
  values.forEach((v, i) => {
    const cell = document.createElement('div');
    let cls = 'labx-bcell laby-sortcell';
    let tag = '';
    if (step) {
      if (i >= step.lockedFrom) { cls += ' is-locked'; tag = '✓ đúng chỗ'; }
      if (i === step.j || i === step.j + 1) {
        cls += ' is-cmp' + (step.swap ? ' is-swapped' : '');
        if (i < step.lockedFrom) tag = i === step.j ? 'đang so' : (step.swap ? '⇄ đổi chỗ' : 'đang so');
      }
    }
    cell.className = cls;
    cell.innerHTML =
      '<span class="l15-idx">a[' + i + ']</span>' +
      '<span class="labx-bbox"><input type="number" value="' + v + '" min="-99" max="99" ' +
      (stepping ? 'disabled ' : '') + 'aria-label="Phần tử a[' + i + ']">' +
      '<button type="button" class="l15-xoa" ' + (stepping ? 'disabled ' : '') +
      'aria-label="Bớt phần tử a[' + i + ']" title="Bớt phần tử này">×</button></span>' +
      '<span class="labx-tag">' + tag + '</span>';
    const input = cell.querySelector('input');
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!/^-?\d+$/.test(raw)) return; /* rỗng / "-" đang gõ dở: giữ cũ */
      lab22Arr[i] = Math.max(-99, Math.min(99, parseInt(raw, 10)));
      if (lab22Stepper) lab22Stepper.reset();
      lab22Render(undefined, { keepArr: true });
    });
    input.addEventListener('change', () => {
      let nv = parseInt(input.value, 10);
      if (isNaN(nv)) nv = lab22Arr[i];
      lab22Arr[i] = Math.max(-99, Math.min(99, nv));
      if (lab22Stepper) lab22Stepper.reset();
      lab22Render();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    cell.querySelector('.l15-xoa').addEventListener('click', () => {
      if (lab22Arr.length > 3) {
        lab22Arr.splice(i, 1);
        if (lab22Stepper) lab22Stepper.reset();
        lab22Render();
      }
    });
    container.appendChild(cell);
  });
}

function lab22Render(stepPos, opts) {
  const run = lab22SortSteps(lab22Arr, lab22Mode);
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  const modeLabel = LAB22_MODES.find((m) => m.id === lab22Mode).label.toLowerCase();
  $('lab22Cmp').textContent = LAB22_MODES.find((m) => m.id === lab22Mode).code +
    '\nsort(a.begin(), a.end(), cmp);';
  document.querySelectorAll('#lab22Modes button').forEach((b) => {
    const on = b.dataset.mode === lab22Mode;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  lab22RenderArr(stepping ? step.arrAfter : lab22Arr, step, !!(opts && opts.keepArr));
  const bubble = $('lab22Bubble');
  const result = $('lab22Result');
  const finalText = '<b>Kết quả (' + modeLabel + '):</b> [' + run.sorted.join(', ') + '] — ' +
    run.comparisons + ' lần so sánh, ' + run.swaps + ' lần đổi chỗ.';
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    const passDone = step.j === step.end - 1;
    bubble.innerHTML = 'Lượt ' + step.pass + ': so <code>a[' + step.j + '] = ' + step.left + '</code> với ' +
      '<code>a[' + (step.j + 1) + '] = ' + step.right + '</code>. ' + lab22Reason(step.left, step.right, step.swap) +
      (passDone && !lastStep
        ? ' Hết lượt này: phần tử ở <code>a[' + step.end + ']</code> đã <b>đúng vị trí cuối cùng</b> (xanh đậm), lượt sau không cần xét tới nữa.'
        : '') +
      (lastStep ? ' <b>Xong!</b> Mọi phần tử đã đúng thứ tự theo comparator.' : '');
    $('lab22Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      ' (lượt ' + step.pass + ', so a[' + step.j + '] với a[' + (step.j + 1) + '])';
    result.innerHTML = lastStep ? finalText
      : 'Mảng hiện tại: [' + step.arrAfter.join(', ') + ']' +
        (step.lockedFrom < lab22Arr.length
          ? ' — từ <code>a[' + step.lockedFrom + ']</code> trở đi đã đúng chỗ.'
          : ' — chưa ô nào khóa vị trí.');
  } else {
    bubble.innerHTML = 'Nhiệm vụ: xếp mảng [' + lab22Arr.join(', ') + '] theo tiêu chí <b>' + modeLabel + '</b> bằng cách hỏi <code>cmp</code> từng cặp kề nhau. ' +
      'Theo em, mảng cuối cùng sẽ trông thế nào? Bấm <b>Chạy từng bước</b> để xem từng cặp được hỏi <code>cmp</code> ra sao, hoặc <b>Hiện đáp án</b> để xem thứ tự đích ngay.';
    $('lab22Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab22Changed() {
  if (lab22Stepper) lab22Stepper.reset();
  lab22Render();
}
function lab22Destroy() {
  if (lab22Stepper) { lab22Stepper.destroy(); lab22Stepper = null; }
}
function lab22Init() {
  if (!$('lab22Arr')) return;
  lab22Destroy();
  lab22Stepper = makeLabStepper({
    btn: $('lab22Step'), backBtn: $('lab22Back'), resetBtn: $('lab22Reset'), revealBtn: $('lab22Reveal'),
    total: () => lab22SortSteps(lab22Arr, lab22Mode).steps.length,
    onStep: (i) => lab22Render(i),
    onReset: () => lab22Render(),
  });
  document.querySelectorAll('#lab22Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab22Mode = b.dataset.mode; lab22Changed(); });
  });
  $('lab22Add').addEventListener('click', () => {
    if (lab22Arr.length < 9) {
      lab22Arr.push(Math.floor(Math.random() * 19) - 9);
      lab22Changed();
    }
  });
  $('lab22Rand').addEventListener('click', () => {
    lab22Arr = Array.from({ length: 7 }, () => Math.floor(Math.random() * 22) - 9);
    lab22Changed();
  });
  $('lab22ResetSample').addEventListener('click', () => {
    lab22Arr = LAB22_SAMPLE.slice();
    lab22Changed();
  });
  lab22Render();
}

/* ================= Bài 27: BFS/DFS loang trên lưới ================= */
const LAB27_PRESETS = {
  island: {
    label: 'Đảo tách biệt',
    grid: [
      [1, 1, 1, 0, 0],
      [1, 0, 0, 1, 0],
      [1, 0, 0, 1, 0],
      [0, 0, 0, 0, 0],
      [0, 1, 1, 1, 0],
    ],
    start: [0, 0],
  },
  detour: {
    label: 'Đường vòng có khe',
    grid: [
      [1, 1, 1, 0, 1],
      [1, 0, 1, 0, 1],
      [1, 0, 1, 0, 1],
      [1, 0, 1, 1, 1],
      [1, 1, 1, 0, 1],
    ],
    start: [0, 0],
  },
};
let lab27Grid = LAB27_PRESETS.island.grid.map((r) => r.slice());
let lab27Start = LAB27_PRESETS.island.start.slice();
let lab27Mode = 'bfs';
let lab27Tool = 'toggle';
let lab27Stepper = null;

function lab27LabHtml() {
  return `
    <div id="sec-lab27">
      <h3>Thử thay đổi tham số</h3>
      <p>Bấm ô để đổi đất/nước, đổi điểm bắt đầu, chọn BFS loang hay DFS rồi chạy từng bước để xem hàng đợi/ngăn xếp biến đổi thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm BFS DFS trên lưới">
        <div class="l15-lab-top">
          <div class="l15-badge">27</div>
          <div>
            <h4>Loang trên lưới: BFS dùng hàng đợi, DFS dùng ngăn xếp</h4>
            <p>Ô đất kề nhau (trên, dưới, trái, phải) thuộc cùng một đảo. BFS lấy ô từ <b>đầu hàng đợi</b>
               nên loang theo từng lớp khoảng cách; DFS lấy ô từ <b>đỉnh ngăn xếp</b> nên đi sâu một hướng trước.
               Số trong ô là khoảng cách (BFS) hoặc độ sâu (DFS) tính từ điểm bắt đầu. DFS ở đây dùng ngăn xếp và đánh dấu ngay khi đưa ô vào, nên thứ tự có thể khác DFS đệ quy ở vài ô nhưng vẫn thăm đúng đảo.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab27Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Cách loang:</span>
          <div class="laby-seg" id="lab27Modes" role="group" aria-label="Chọn BFS hoặc DFS">
            <button type="button" data-mode="bfs">BFS (hàng đợi)</button>
            <button type="button" data-mode="dfs">DFS (ngăn xếp)</button>
          </div>
          <span class="laby-param-label">Kích thước:</span>
          <div class="laby-seg" id="lab27Sizes" role="group" aria-label="Chọn kích thước lưới">
            <button type="button" data-size="4">4×4</button>
            <button type="button" data-size="5">5×5</button>
            <button type="button" data-size="6">6×6</button>
          </div>
          <span class="laby-param-label">Bấm ô để:</span>
          <div class="laby-seg" id="lab27Tools" role="group" aria-label="Chọn thao tác khi bấm ô">
            <button type="button" data-tool="toggle">Đổi đất / nước</button>
            <button type="button" data-tool="start">Chọn điểm bắt đầu</button>
          </div>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Lưới đất / nước <span class="l15-hint">— tọa độ (hàng, cột) tính từ 0 như trong mã mẫu; viền đỏ đô là điểm bắt đầu, ô cam đỏ đang xét, màu đổi theo lớp khoảng cách</span></div>
          <div class="laby-grid-wrap"><div class="laby-grid" id="lab27Grid"></div></div>
          <div class="labx-legend">
            <span><i class="labx-sw laby-sw-land"></i> đất chưa thăm</span>
            <span><i class="labx-sw laby-sw-water"></i> nước</span>
            <span><i class="labx-sw laby-sw-frontier"></i> đang chờ trong hàng đợi/ngăn xếp</span>
            <span><i class="labx-sw laby-sw-current"></i> đang xét</span>
            <span><i class="labx-sw laby-sw-visited"></i> đã thăm (số = khoảng cách/độ sâu)</span>
          </div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab27PresetIsland" type="button">Mẫu: đảo tách biệt</button>
            <button class="l15-tool" id="lab27PresetDetour" type="button">Mẫu: đường vòng có khe</button>
          </div>
        </div>
        <div class="laby-frontier">
          <div class="l15-arr-label" id="lab27FrontierLabel">Hàng đợi</div>
          <div class="laby-chips" id="lab27Frontier"></div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab27Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab27Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab27Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab27Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab27Info"></span>
        </div>
        <div class="labx-result" id="lab27Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu <b>đảo tách biệt</b>, lưới có mấy đảo? Vì sao loang từ điểm bắt đầu chỉ thăm được một phần số ô đất?</li>
          <li>Chuyển sang mẫu <b>đường vòng có khe</b>, chạy BFS rồi DFS: thứ tự thăm khác nhau thế nào, và vì sao chỉ BFS mới cho khoảng cách ngắn nhất?</li>
          <li>Tự vẽ một đảo hình chữ U rồi đoán: ô ở đáy chữ U có khoảng cách BFS bằng bao nhiêu?</li>
        </ol>
      </section>
    </div>`;
}

function lab27SegSync(id, attr, value) {
  document.querySelectorAll('#' + id + ' button').forEach((b) => {
    const on = b.dataset[attr] === String(value);
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function lab27CellName(p) { return '(' + p[0] + ',' + p[1] + ')'; }

function lab27Render(stepPos) {
  const run = lab27Steps(lab27Grid, lab27Start, lab27Mode);
  const islands = lab27Islands(lab27Grid);
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  /* Bước 0: chưa loang ô nào — không hiện khoảng cách hay ô đã thăm. */
  const distShown = stepping ? step.dist : lab27Grid.map((row) => row.map(() => -1));
  const processedSet = new Set((stepping ? step.processed : []).map((p) => p[0] + ',' + p[1]));
  const frontierShown = stepping ? step.frontier : [];
  const frontierSet = new Set(frontierShown.map((p) => p[0] + ',' + p[1]));
  const currentKey = step && step.current ? step.current[0] + ',' + step.current[1] : null;
  const isBfs = lab27Mode === 'bfs';
  const distWord = isBfs ? 'khoảng cách' : 'độ sâu';

  lab27SegSync('lab27Modes', 'mode', lab27Mode);
  lab27SegSync('lab27Sizes', 'size', lab27Grid.length);
  lab27SegSync('lab27Tools', 'tool', lab27Tool);

  const gridEl = $('lab27Grid');
  gridEl.style.setProperty('--laby-cols', lab27Grid.length);
  gridEl.innerHTML = '';
  lab27Grid.forEach((row, r) => {
    row.forEach((land, c) => {
      const k = r + ',' + c;
      const cell = document.createElement('button');
      cell.type = 'button';
      let cls = 'laby-cell ' + (land ? 'is-land' : 'is-water');
      if (r === lab27Start[0] && c === lab27Start[1]) cls += ' is-start';
      if (land && distShown[r][c] >= 0) {
        cls += ' is-found laby-layer-' + (distShown[r][c] % 4);
        if (processedSet.has(k)) cls += ' is-visited';
        if (frontierSet.has(k)) cls += ' is-frontier';
      }
      if (k === currentKey) cls += ' is-current';
      cell.className = cls;
      cell.textContent = !land ? '≈' : (distShown[r][c] >= 0 ? String(distShown[r][c]) : '');
      cell.setAttribute('aria-label', 'Ô (' + r + ',' + c + ') ' + (land ? 'đất' : 'nước') +
        (r === lab27Start[0] && c === lab27Start[1] ? ', điểm bắt đầu' : '') +
        (land && distShown[r][c] >= 0 ? ', ' + distWord + ' ' + distShown[r][c] : ''));
      cell.addEventListener('click', () => lab27CellClick(r, c));
      gridEl.appendChild(cell);
    });
  });

  $('lab27FrontierLabel').innerHTML = isBfs
    ? 'Hàng đợi <span class="l15-hint">— lấy từ đầu (trái), thêm vào cuối (phải)</span>'
    : 'Ngăn xếp <span class="l15-hint">— đáy ở trái, lấy từ đỉnh (phải)</span>';
  $('lab27Frontier').innerHTML = frontierShown.length
    ? frontierShown.map((p, i) => '<span class="laby-chip' +
        (!isBfs && i === frontierShown.length - 1 ? ' is-top' : '') +
        (isBfs && i === 0 ? ' is-top' : '') + '">' + lab27CellName(p) + '</span>').join('')
    : '<span class="laby-chips-empty">' + (stepping ? '(rỗng — loang xong)' : '(bấm Chạy từng bước để xem ' +
        (isBfs ? 'hàng đợi' : 'ngăn xếp') + ' biến đổi)') + '</span>';

  const bubble = $('lab27Bubble');
  const result = $('lab27Result');
  const finalText = '<b>Kết quả:</b> từ điểm bắt đầu ' + lab27CellName(lab27Start) + ' thăm được <b>' +
    run.visited + ' ô đất</b> (kích thước đảo chứa điểm bắt đầu), ' + distWord + ' xa nhất là <b>' +
    run.maxDist + '</b>. Cả lưới có <b>' + islands.count + ' đảo</b>' +
    (islands.count > 1 ? ' (kích thước ' + islands.sizes.join(', ') + ') — các đảo còn lại không tới được từ điểm bắt đầu.' : '.');
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (step.type === 'init') {
      bubble.innerHTML = 'Khởi tạo: đánh dấu điểm bắt đầu <code>' + lab27CellName(lab27Start) + '</code> với ' +
        distWord + ' <code>0</code> rồi đưa vào ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') +
        '. Đánh dấu ngay khi đưa vào để mỗi ô chỉ vào một lần.';
    } else {
      const cur = step.current;
      bubble.innerHTML = (isBfs ? 'Lấy ô ở <b>đầu hàng đợi</b>' : 'Lấy ô ở <b>đỉnh ngăn xếp</b>') +
        ' là <code>' + lab27CellName(cur) + '</code> (' + distWord + ' ' + step.dist[cur[0]][cur[1]] + ') ra xét. ' +
        (step.added.length
          ? 'Các ô đất kề chưa thăm ' + step.added.map((p) => '<code>' + lab27CellName(p) + '</code>').join(', ') +
            ' được ghi ' + distWord + ' <code>' + (step.dist[cur[0]][cur[1]] + 1) + '</code> và đưa vào ' +
            (isBfs ? 'cuối hàng đợi' : 'ngăn xếp') + '.'
          : 'Bốn ô kề đều là nước, ngoài lưới hoặc đã thăm nên không thêm ô nào.') +
        (lastStep ? ' <b>' + (isBfs ? 'Hàng đợi' : 'Ngăn xếp') + ' rỗng — loang xong đảo này!</b>' : '');
    }
    $('lab27Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      (step.current ? ' (đang xét ' + lab27CellName(step.current) + ')' : ' (khởi tạo)');
    result.innerHTML = lastStep ? finalText
      : 'Đã thăm <b>' + step.processed.length + ' ô</b>, còn <b>' +
        step.frontier.length + ' ô</b> đang chờ trong ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + '.';
  } else {
    bubble.innerHTML = 'Nhiệm vụ: loang ' + (isBfs ? '<b>BFS</b> (hàng đợi)' : '<b>DFS</b> (ngăn xếp)') + ' từ điểm bắt đầu <code>' + lab27CellName(lab27Start) +
      '</code> để thăm hết đảo chứa điểm bắt đầu. Theo em, đảo này có bao nhiêu ô và cả lưới có mấy đảo? ' +
      'Bấm <b>Chạy từng bước</b> để xem ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + ' chạy, hoặc <b>Hiện đáp án</b> để xem kết quả ngay.';
    $('lab27Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab27Changed() {
  if (lab27Stepper) lab27Stepper.reset();
  lab27Render();
}
function lab27CellClick(r, c) {
  if (lab27Tool === 'start') {
    lab27Grid[r][c] = 1; /* điểm bắt đầu phải là đất */
    lab27Start = [r, c];
    lab27Changed();
    return;
  }
  if (lab27Grid[r][c] === 1) {
    /* Không cho xóa ô đất cuối cùng; xóa điểm bắt đầu thì dời sang ô đất đầu tiên còn lại. */
    let landCount = 0;
    lab27Grid.forEach((row) => row.forEach((v) => { landCount += v; }));
    if (landCount <= 1) return;
    lab27Grid[r][c] = 0;
    if (r === lab27Start[0] && c === lab27Start[1]) {
      outer: for (let i = 0; i < lab27Grid.length; i++) {
        for (let j = 0; j < lab27Grid.length; j++) {
          if (lab27Grid[i][j]) { lab27Start = [i, j]; break outer; }
        }
      }
    }
  } else {
    lab27Grid[r][c] = 1;
  }
  lab27Changed();
}
function lab27Destroy() {
  if (lab27Stepper) { lab27Stepper.destroy(); lab27Stepper = null; }
}
function lab27Init() {
  if (!$('lab27Grid')) return;
  lab27Destroy();
  lab27Stepper = makeLabStepper({
    btn: $('lab27Step'), backBtn: $('lab27Back'), resetBtn: $('lab27Reset'), revealBtn: $('lab27Reveal'),
    total: () => lab27Steps(lab27Grid, lab27Start, lab27Mode).steps.length,
    onStep: (i) => lab27Render(i),
    onReset: () => lab27Render(),
  });
  document.querySelectorAll('#lab27Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab27Mode = b.dataset.mode; lab27Changed(); });
  });
  document.querySelectorAll('#lab27Tools button').forEach((b) => {
    b.addEventListener('click', () => { lab27Tool = b.dataset.tool; lab27Render(lab27Stepper.pos() >= 0 ? lab27Stepper.pos() : undefined); });
  });
  document.querySelectorAll('#lab27Sizes button').forEach((b) => {
    b.addEventListener('click', () => {
      const size = parseInt(b.dataset.size, 10);
      const old = lab27Grid;
      lab27Grid = Array.from({ length: size }, (_, r) =>
        Array.from({ length: size }, (_, c) => (old[r] && old[r][c]) || 0));
      if (lab27Start[0] >= size || lab27Start[1] >= size || !lab27Grid[lab27Start[0]][lab27Start[1]]) {
        let found = null;
        for (let i = 0; i < size && !found; i++) {
          for (let j = 0; j < size; j++) if (lab27Grid[i][j]) { found = [i, j]; break; }
        }
        if (!found) { lab27Grid[0][0] = 1; found = [0, 0]; }
        lab27Start = found;
      }
      lab27Changed();
    });
  });
  const preset = (name) => () => {
    lab27Grid = LAB27_PRESETS[name].grid.map((r) => r.slice());
    lab27Start = LAB27_PRESETS[name].start.slice();
    lab27Changed();
  };
  $('lab27PresetIsland').addEventListener('click', preset('island'));
  $('lab27PresetDetour').addEventListener('click', preset('detour'));
  lab27Render();
}

/* ================= Bài 29: BFS/DFS đồ thị, thành phần liên thông ================= */
let lab29N = 5;
let lab29Edges = [[1, 2], [2, 3], [4, 5]];
let lab29Start = 1;
let lab29Mode = 'bfs';
let lab29Tool = 'edge';
let lab29Pending = null;
let lab29Stepper = null;

function lab29LabHtml() {
  return `
    <div id="sec-lab29">
      <h3>Thử thay đổi tham số</h3>
      <p>Bấm hai đỉnh để thêm/bớt cạnh, đổi đỉnh bắt đầu, chọn BFS hay DFS rồi chạy từng bước để xem hàng đợi/ngăn xếp, hoặc bấm Hiện đáp án để xem thứ tự thăm và số thành phần liên thông ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm BFS DFS đồ thị">
        <div class="l15-lab-top">
          <div class="l15-badge">29</div>
          <div>
            <h4>Đồ thị vô hướng: loang hết một thành phần rồi sang thành phần mới</h4>
            <p>Cạnh <code>u-v</code> nghĩa là <code>adj[u]</code> chứa <code>v</code> và <code>adj[v]</code> chứa <code>u</code>.
               Loang từ đỉnh bắt đầu; hàng đợi/ngăn xếp rỗng mà còn đỉnh chưa thăm thì bắt đầu thành phần mới —
               <b>số lần bắt đầu chính là số thành phần liên thông</b>. Mỗi thành phần một màu. DFS ở đây dùng ngăn xếp và đánh dấu ngay khi đưa đỉnh vào, nên thứ tự có thể khác DFS đệ quy ở vài đỉnh nhưng vẫn đúng thành phần.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab29Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Cách loang:</span>
          <div class="laby-seg" id="lab29Modes" role="group" aria-label="Chọn BFS hoặc DFS">
            <button type="button" data-mode="bfs">BFS (hàng đợi)</button>
            <button type="button" data-mode="dfs">DFS (ngăn xếp)</button>
          </div>
          <span class="laby-param-label">Bấm đỉnh để:</span>
          <div class="laby-seg" id="lab29Tools" role="group" aria-label="Chọn thao tác khi bấm đỉnh">
            <button type="button" data-tool="edge">Thêm / bớt cạnh (bấm 2 đỉnh)</button>
            <button type="button" data-tool="start">Chọn đỉnh bắt đầu</button>
          </div>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Đồ thị <span class="l15-hint" id="lab29Hint">— bấm đỉnh thứ nhất rồi đỉnh thứ hai để thêm cạnh, bấm lại đúng cặp đó để xóa cạnh</span></div>
          <div class="laby-graph-wrap"><svg class="laby-graph" id="lab29Svg" viewBox="0 0 340 280" role="group" aria-label="Đồ thị, bấm vào đỉnh để sửa"></svg></div>
          <div class="l15-arr-label">Danh sách cạnh <span class="l15-hint">— bấm × trên cạnh để xóa nhanh</span></div>
          <div class="laby-chips" id="lab29EdgeList"></div>
          <div class="laby-adj" id="lab29Adj"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab29AddVertex" type="button">+ Thêm đỉnh</button>
            <button class="l15-tool" id="lab29RemoveVertex" type="button">− Bớt đỉnh cuối</button>
            <button class="l15-tool" id="lab29PresetSample" type="button">Mẫu bài học: 2 thành phần</button>
            <button class="l15-tool" id="lab29PresetConnected" type="button">Mẫu: một thành phần</button>
            <button class="l15-tool" id="lab29PresetThree" type="button">Mẫu: ba thành phần</button>
          </div>
        </div>
        <div class="laby-frontier">
          <div class="l15-arr-label" id="lab29FrontierLabel">Hàng đợi</div>
          <div class="laby-chips" id="lab29Frontier"></div>
          <div class="l15-arr-label" style="margin-top:12px">Thứ tự thăm</div>
          <div class="laby-chips" id="lab29Order"></div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab29Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab29Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab29Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab29Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab29Info"></span>
        </div>
        <div class="labx-result" id="lab29Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu bài học, thêm cạnh <code>3-4</code>: số thành phần còn mấy? Xóa cạnh <code>2-3</code> thì sao?</li>
          <li>Thêm một đỉnh mới mà không nối cạnh nào: đỉnh cô lập có tính là một thành phần liên thông không?</li>
          <li>Ở mẫu <b>một thành phần</b>, chạy BFS và DFS từ cùng một đỉnh: thứ tự thăm khác nhau ở đâu, và đỉnh nào được thăm cuối cùng trong mỗi cách?</li>
        </ol>
      </section>
    </div>`;
}

function lab29VertexPos(u) {
  const angle = -Math.PI / 2 + (2 * Math.PI * (u - 1)) / lab29N;
  return [170 + 118 * Math.cos(angle), 140 + 102 * Math.sin(angle)];
}
function lab29HasEdge(u, v) {
  const a = Math.min(u, v);
  const b = Math.max(u, v);
  return lab29Edges.some((e) => e[0] === a && e[1] === b);
}

function lab29Render(stepPos) {
  const run = lab29Steps(lab29N, lab29Edges, lab29Start, lab29Mode);
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  /* Bước 0: chưa thăm đỉnh nào — không tô thành phần, chưa có thứ tự thăm. */
  const compShown = stepping ? step.compOf : new Array(lab29N + 1).fill(-1);
  const orderShown = stepping ? step.order : [];
  const frontierShown = stepping ? step.frontier : [];
  const frontierSet = new Set(frontierShown);
  const isBfs = lab29Mode === 'bfs';

  lab27SegSync('lab29Modes', 'mode', lab29Mode);
  lab27SegSync('lab29Tools', 'tool', lab29Tool);
  $('lab29Hint').textContent = lab29Tool === 'edge'
    ? (lab29Pending
      ? '— đã chọn đỉnh ' + lab29Pending + ', bấm đỉnh thứ hai để ' +
        'thêm/xóa cạnh (bấm lại đỉnh ' + lab29Pending + ' để hủy chọn)'
      : '— bấm đỉnh thứ nhất rồi đỉnh thứ hai để thêm cạnh, bấm lại đúng cặp đó để xóa cạnh')
    : '— bấm một đỉnh để đặt làm đỉnh bắt đầu (viền đỏ đô)';

  let svg = '';
  for (const e of lab29Edges) {
    const p1 = lab29VertexPos(e[0]);
    const p2 = lab29VertexPos(e[1]);
    const hot = step && step.current !== null &&
      ((step.current === e[0] && step.added.indexOf(e[1]) !== -1) ||
       (step.current === e[1] && step.added.indexOf(e[0]) !== -1));
    svg += '<line class="laby-edge' + (hot ? ' is-hot' : '') + '" x1="' + p1[0].toFixed(1) +
      '" y1="' + p1[1].toFixed(1) + '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) + '"/>';
  }
  for (let u = 1; u <= lab29N; u++) {
    const p = lab29VertexPos(u);
    let cls = 'laby-vertex';
    if (compShown[u] >= 0) cls += ' laby-comp-' + (compShown[u] % 6);
    if (frontierSet.has(u)) cls += ' is-frontier';
    if (step && step.current === u) cls += ' is-current';
    if (u === lab29Start) cls += ' is-start';
    if (u === lab29Pending) cls += ' is-pending';
    svg += '<g class="' + cls + '" data-vertex="' + u + '" tabindex="0" role="button" aria-label="Đỉnh ' + u +
      (u === lab29Start ? ', đỉnh bắt đầu' : '') + '">' +
      '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="' +
      (step && step.current === u ? 26 : 22) + '"/>' +
      '<text x="' + p[0].toFixed(1) + '" y="' + (p[1] + 6).toFixed(1) + '">' + u + '</text></g>';
  }
  $('lab29Svg').innerHTML = svg;
  document.querySelectorAll('#lab29Svg .laby-vertex').forEach((g) => {
    const u = parseInt(g.dataset.vertex, 10);
    g.addEventListener('click', () => lab29VertexClick(u));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lab29VertexClick(u); }
    });
  });

  $('lab29EdgeList').innerHTML = lab29Edges.length
    ? lab29Edges.map((e) => '<span class="laby-chip laby-edge-chip">' + e[0] + '–' + e[1] +
        '<button type="button" class="laby-chip-x" data-edge="' + e[0] + '-' + e[1] +
        '" aria-label="Xóa cạnh ' + e[0] + '–' + e[1] + '">×</button></span>').join('')
    : '<span class="laby-chips-empty">(chưa có cạnh nào — mỗi đỉnh là một thành phần riêng)</span>';
  document.querySelectorAll('#lab29EdgeList .laby-chip-x').forEach((b) => {
    b.addEventListener('click', () => {
      const parts = b.dataset.edge.split('-').map(Number);
      lab29Edges = lab29Edges.filter((e) => !(e[0] === parts[0] && e[1] === parts[1]));
      lab29Pending = null;
      lab29Changed();
    });
  });
  $('lab29Adj').innerHTML = '<b>Danh sách kề:</b> ' + Array.from({ length: lab29N }, (_, i) => i + 1)
    .map((u) => '<code>adj[' + u + '] = {' + run.adj[u].join(', ') + '}</code>').join(' · ');

  $('lab29FrontierLabel').innerHTML = isBfs
    ? 'Hàng đợi <span class="l15-hint">— lấy từ đầu (trái), thêm vào cuối (phải)</span>'
    : 'Ngăn xếp <span class="l15-hint">— đáy ở trái, lấy từ đỉnh (phải)</span>';
  $('lab29Frontier').innerHTML = frontierShown.length
    ? frontierShown.map((u, i) => '<span class="laby-chip' +
        ((isBfs && i === 0) || (!isBfs && i === frontierShown.length - 1) ? ' is-top' : '') +
        '">' + u + '</span>').join('')
    : '<span class="laby-chips-empty">' + (stepping ? '(rỗng)' : '(bấm Chạy từng bước để xem ' +
        (isBfs ? 'hàng đợi' : 'ngăn xếp') + ' biến đổi)') + '</span>';
  $('lab29Order').innerHTML = orderShown.length
    ? orderShown.map((u) => '<span class="laby-chip laby-comp-' + (run.compOf[u] % 6) + '">' + u + '</span>').join('')
    : '<span class="laby-chips-empty">(chưa thăm đỉnh nào)</span>';

  const bubble = $('lab29Bubble');
  const result = $('lab29Result');
  const compText = run.components.map((c, i) => 'thành phần ' + (i + 1) + ' {' + c.join(', ') + '}').join('; ');
  const finalText = '<b>Kết quả:</b> đồ thị có <b>' + run.compCount + ' thành phần liên thông</b> (' + compText +
    '). Thứ tự thăm ' + (isBfs ? 'BFS' : 'DFS') + ' từ đỉnh ' + lab29Start + ': <b>' + run.order.join(' → ') + '</b>.';
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (step.type === 'init') {
      bubble.innerHTML = (step.comp === 0
        ? 'Bắt đầu <b>thành phần 1</b> từ đỉnh bắt đầu <code>' + step.root + '</code>: '
        : (isBfs ? 'Hàng đợi' : 'Ngăn xếp') + ' đã rỗng mà còn đỉnh chưa thăm, nên bắt đầu <b>thành phần ' +
          (step.comp + 1) + '</b> từ đỉnh chưa thăm nhỏ nhất là <code>' + step.root + '</code>: ') +
        'đánh dấu và đưa vào ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + '.';
    } else {
      const seenNbrs = run.adj[step.current].filter((v) => step.added.indexOf(v) === -1);
      bubble.innerHTML = (isBfs ? 'Lấy đỉnh ở <b>đầu hàng đợi</b>' : 'Lấy đỉnh ở <b>đỉnh ngăn xếp</b>') +
        ' là <code>' + step.current + '</code> ra thăm. ' +
        (step.added.length
          ? 'Đỉnh kề chưa thăm ' + step.added.map((v) => '<code>' + v + '</code>').join(', ') +
            ' được đánh dấu thành phần ' + (step.comp + 1) + ' và đưa vào ' +
            (isBfs ? 'cuối hàng đợi' : 'ngăn xếp') + '.'
          : 'Không còn đỉnh kề chưa thăm.') +
        (seenNbrs.length && step.added.length
          ? ' (Đỉnh kề ' + seenNbrs.join(', ') + ' đã thăm rồi nên bỏ qua.)'
          : '') +
        (lastStep ? ' <b>Đã thăm hết ' + lab29N + ' đỉnh!</b>' : '');
    }
    $('lab29Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      ' (thành phần ' + (step.comp + 1) + (step.current !== null ? ', đang xét đỉnh ' + step.current : ', khởi tạo') + ')';
    result.innerHTML = lastStep ? finalText
      : 'Đã thăm <b>' + step.order.length + ' / ' + lab29N + ' đỉnh</b>' +
        (step.order.length ? ': ' + step.order.join(' → ') : '') + '.';
  } else {
    bubble.innerHTML = 'Nhiệm vụ: chạy ' + (isBfs ? '<b>BFS</b>' : '<b>DFS</b>') + ' từ đỉnh <code>' + lab29Start +
      '</code> để thăm hết các đỉnh và đếm thành phần liên thông. Theo em, thứ tự thăm sẽ thế nào và đồ thị có mấy thành phần? ' +
      'Bấm <b>Chạy từng bước</b> để xem ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + ' chạy, hoặc <b>Hiện đáp án</b> để xem kết quả ngay.';
    $('lab29Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab29Changed() {
  if (lab29Stepper) lab29Stepper.reset();
  lab29Render();
}
function lab29VertexClick(u) {
  if (lab29Tool === 'start') {
    lab29Start = u;
    lab29Pending = null;
    lab29Changed();
    return;
  }
  if (lab29Pending === null) {
    lab29Pending = u;
    lab29Render(lab29Stepper && lab29Stepper.pos() >= 0 ? lab29Stepper.pos() : undefined);
    return;
  }
  if (lab29Pending === u) {
    lab29Pending = null;
    lab29Render(lab29Stepper && lab29Stepper.pos() >= 0 ? lab29Stepper.pos() : undefined);
    return;
  }
  const a = Math.min(lab29Pending, u);
  const b = Math.max(lab29Pending, u);
  if (lab29HasEdge(a, b)) {
    lab29Edges = lab29Edges.filter((e) => !(e[0] === a && e[1] === b));
  } else {
    lab29Edges.push([a, b]);
    lab29Edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  }
  lab29Pending = null;
  lab29Changed();
}
function lab29Destroy() {
  if (lab29Stepper) { lab29Stepper.destroy(); lab29Stepper = null; }
  lab29Pending = null;
}
function lab29Init() {
  if (!$('lab29Svg')) return;
  lab29Destroy();
  lab29Stepper = makeLabStepper({
    btn: $('lab29Step'), backBtn: $('lab29Back'), resetBtn: $('lab29Reset'), revealBtn: $('lab29Reveal'),
    total: () => lab29Steps(lab29N, lab29Edges, lab29Start, lab29Mode).steps.length,
    onStep: (i) => lab29Render(i),
    onReset: () => lab29Render(),
  });
  document.querySelectorAll('#lab29Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab29Mode = b.dataset.mode; lab29Pending = null; lab29Changed(); });
  });
  document.querySelectorAll('#lab29Tools button').forEach((b) => {
    b.addEventListener('click', () => {
      lab29Tool = b.dataset.tool;
      lab29Pending = null;
      lab29Render(lab29Stepper.pos() >= 0 ? lab29Stepper.pos() : undefined);
    });
  });
  $('lab29AddVertex').addEventListener('click', () => {
    if (lab29N < 8) { lab29N++; lab29Pending = null; lab29Changed(); }
  });
  $('lab29RemoveVertex').addEventListener('click', () => {
    if (lab29N > 3) {
      lab29Edges = lab29Edges.filter((e) => e[0] !== lab29N && e[1] !== lab29N);
      lab29N--;
      if (lab29Start > lab29N) lab29Start = lab29N;
      lab29Pending = null;
      lab29Changed();
    }
  });
  const preset = (n, edges, start) => () => {
    lab29N = n;
    lab29Edges = edges.map((e) => e.slice());
    lab29Start = start;
    lab29Pending = null;
    lab29Changed();
  };
  $('lab29PresetSample').addEventListener('click', preset(5, [[1, 2], [2, 3], [4, 5]], 1));
  $('lab29PresetConnected').addEventListener('click', preset(6, [[1, 2], [1, 3], [2, 4], [3, 4], [4, 5], [4, 6]], 1));
  $('lab29PresetThree').addEventListener('click', preset(6, [[1, 2], [3, 4]], 1));
  lab29Render();
}


/* ================= Lab đợt 2 nhóm 1: Bài 16 / 18 / 19 / 20 =================
   Cùng mẫu đợt 1: sửa tham số cập nhật ngay khi gõ không mất focus
   (ô đang gõ không bị vẽ lại), Chạy từng bước / Bước tiếp / Quay lại /
   Làm lại qua makeLabStepper, bong bóng Thầy giải thích từng trạng thái. */

/* Hàng ô sửa được dùng chung cho lab đợt 2: values là mảng số, opts.cell(i)
   trả {cls, tag, label} để tô trạng thái; đang gõ (keepArr) thì chỉ bỏ vệt
   trạng thái cũ, không đụng ô nhập nên focus/con trỏ giữ nguyên. */
function labzRenderEditable(container, values, opts) {
  if (opts.keepArr) {
    container.querySelectorAll('.labx-bcell').forEach((c) => {
      c.className = 'labx-bcell labz-cell';
      const tag = c.querySelector('.labx-tag');
      if (tag) tag.textContent = '';
    });
    return;
  }
  container.innerHTML = '';
  values.forEach((v, i) => {
    const info = opts.cell ? opts.cell(i) : {};
    const cell = document.createElement('div');
    cell.className = 'labx-bcell labz-cell' + (info.cls ? ' ' + info.cls : '');
    cell.innerHTML =
      '<span class="l15-idx">' + (info.label || ('a[' + i + ']')) + '</span>' +
      '<span class="labx-bbox"><input type="number" value="' + v + '" min="' + opts.min + '" max="' + opts.max + '" ' +
      (opts.disabled ? 'disabled ' : '') + 'aria-label="' + (info.aria || ('Phần tử ' + i)) + '">' +
      (opts.onRemove
        ? '<button type="button" class="l15-xoa" ' + (opts.disabled ? 'disabled ' : '') +
          'aria-label="Bớt phần tử này" title="Bớt phần tử này">×</button>'
        : '') +
      '</span><span class="labx-tag">' + (info.tag || '') + '</span>';
    const input = cell.querySelector('input');
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!/^-?\d+$/.test(raw)) return; /* rỗng / "-" đang gõ dở: giữ cũ */
      values[i] = Math.max(opts.min, Math.min(opts.max, parseInt(raw, 10)));
      opts.onChange(true);
    });
    input.addEventListener('change', () => {
      let nv = parseInt(input.value, 10);
      if (isNaN(nv)) nv = values[i];
      values[i] = Math.max(opts.min, Math.min(opts.max, nv));
      opts.onChange(false);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    if (opts.onRemove) {
      cell.querySelector('.l15-xoa').addEventListener('click', () => opts.onRemove(i));
    }
    container.appendChild(cell);
  });
}
/* Hàng ô chỉ đọc (pref/diff/kết quả khôi phục...) cùng bề rộng ô sửa được. */
function labzRowHtml(cells) {
  return cells.map((c) => c.spacer
    ? '<span class="labz-spacer" aria-hidden="true"></span>'
    : '<span class="labz-rocell' + (c.cls ? ' ' + c.cls : '') + '">' +
      '<span class="l15-idx">' + c.label + '</span>' +
      '<span class="labz-robox">' + c.value + '</span>' +
      '<span class="labx-tag">' + (c.tag || '') + '</span></span>').join('');
}
function labzSegSync(id, attr, value) {
  document.querySelectorAll('#' + id + ' button').forEach((b) => {
    const on = b.dataset[attr] === String(value);
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

/* ================= Bài 16: prefix sum + difference array ================= */
const LAB16_SAMPLE = [1, 2, 3, 4, 5];
let lab16Arr = LAB16_SAMPLE.slice();
let lab16Mode = 'prefix';
let lab16L = 2;
let lab16R = 5;
let lab16V = 10;
let lab16Stepper = null;

function lab16LabHtml() {
  return `
    <div id="sec-lab16">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa mảng, đoạn <code>[l, r]</code> và số cộng <code>v</code> rồi chạy từng bước để xem <code>pref</code> dựng từng ô và mảng hiệu khôi phục từng vị trí, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm tổng tiền tố và mảng hiệu">
        <div class="l15-lab-top">
          <div class="l15-badge">16</div>
          <div>
            <h4>Tổng tiền tố hỏi đoạn, mảng hiệu cập nhật đoạn</h4>
            <p>Chỉ số tính từ 1 như bài giảng: <code>pref[0] = 0</code>, <code>pref[i] = pref[i-1] + a[i]</code>,
               tổng đoạn <code>[l, r] = pref[r] − pref[l-1]</code> chỉ một phép trừ <code>O(1)</code>.
               Cộng <code>v</code> vào cả đoạn thì ghi <code>diff[l] += v</code>, <code>diff[r+1] −= v</code> rồi cộng dồn.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab16Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab16Modes" role="group" aria-label="Chọn tổng tiền tố hay mảng hiệu">
            <button type="button" data-mode="prefix">Tổng tiền tố</button>
            <button type="button" data-mode="diff">Mảng hiệu</button>
          </div>
          <label for="lab16LNum">l =</label>
          <input type="number" id="lab16LNum" value="2" min="1" max="8" step="1" aria-label="Đầu đoạn l">
          <label for="lab16RNum">r =</label>
          <input type="number" id="lab16RNum" value="5" min="1" max="8" step="1" aria-label="Cuối đoạn r">
          <span id="lab16VWrap" hidden>
            <label for="lab16VNum">cộng v =</label>
            <input type="number" id="lab16VNum" value="10" min="-99" max="99" step="1" aria-label="Số cộng vào đoạn v">
          </span>
          <span class="labx-formula" id="lab16Formula"></span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Mảng a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử; đoạn [l, r] tô kem đậm</span></div>
          <div class="l15-arr labz-arr" id="lab16Arr"></div>
          <div class="l15-arr-label labz-rowlabel" id="lab16Row2Label"></div>
          <div class="l15-arr labz-arr" id="lab16Row2"></div>
          <div id="lab16Row3Wrap" hidden>
            <div class="l15-arr-label labz-rowlabel">Mảng khôi phục <span class="l15-hint">— a[i] + tổng dồn diff tới i</span></div>
            <div class="l15-arr labz-arr" id="lab16Row3"></div>
          </div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab16Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab16Rand" type="button">🎲 Mảng ngẫu nhiên</button>
            <button class="l15-tool" id="lab16PresetDiff" type="button">Mẫu mảng hiệu của bài: [2, 5, 1, 4] cộng 10 vào [2, 3]</button>
            <button class="l15-tool" id="lab16ResetSample" type="button">↺ Về mẫu [1, 2, 3, 4, 5]</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab16Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab16Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab16Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab16Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab16Info"></span>
        </div>
        <div class="labx-result" id="lab16Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt đoạn <code>[1, 3]</code> rồi <code>[2, 5]</code> trên mảng mẫu: vì sao đáp án là <code>pref[3] − pref[0] = 6</code> và <code>pref[5] − pref[1] = 14</code>? Nếu trừ <code>pref[l]</code> thay vì <code>pref[l-1]</code> thì sai ở đâu?</li>
          <li>Sang chế độ <b>Mảng hiệu</b>, đặt <code>r</code> bằng cuối mảng: dấu trừ triệt tiêu ghi ở <code>diff</code> vị trí nào? Vì sao phải khai báo <code>diff</code> cỡ <code>n + 2</code>?</li>
          <li>Sửa một ô của <code>a</code> thành số âm rồi hỏi tổng một đoạn chứa nó: công thức một phép trừ còn đúng không, vì sao?</li>
        </ol>
      </section>
    </div>`;
}

function lab16ClampLR() {
  const n = lab16Arr.length;
  lab16L = Math.max(1, Math.min(n, lab16L));
  lab16R = Math.max(1, Math.min(n, lab16R));
  if (lab16L > lab16R) { const t = lab16L; lab16L = lab16R; lab16R = t; }
}
function lab16SyncInputs() {
  $('lab16LNum').value = lab16L;
  $('lab16RNum').value = lab16R;
  $('lab16VNum').value = lab16V;
}
function lab16Render(stepPos, opts) {
  lab16ClampLR();
  const n = lab16Arr.length;
  const run = lab16Steps(lab16Arr, lab16L, lab16R, lab16V, lab16Mode);
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  const isDiff = lab16Mode === 'diff';
  labzSegSync('lab16Modes', 'mode', lab16Mode);
  $('lab16VWrap').hidden = !isDiff;
  $('lab16Row3Wrap').hidden = !isDiff;
  $('lab16Formula').textContent = isDiff
    ? 'diff[l] += v; diff[r+1] −= v; cộng dồn diff'
    : 'tổng [l, r] = pref[r] − pref[l−1] — O(1) mỗi truy vấn';
  $('lab16Row2Label').innerHTML = isDiff
    ? 'Mảng diff <span class="l15-hint">— chỉ hai dấu ghi tại l và r+1, còn lại bằng 0</span>'
    : 'Bảng cộng dồn pref <span class="l15-hint">— pref[0] = 0 đứng trước a[1]; ô cam đỏ đang dựng, hai ô xanh đậm là pref[r] và pref[l−1] khi trả lời</span>';
  labzRenderEditable($('lab16Arr'), lab16Arr, {
    min: -99, max: 99, disabled: stepping, keepArr: !!(opts && opts.keepArr),
    cell: (i) => ({
      label: 'a[' + (i + 1) + ']', aria: 'Phần tử a[' + (i + 1) + ']',
      cls: (i + 1 >= lab16L && i + 1 <= lab16R) ? 'is-seg' : '',
      tag: (i + 1 === lab16L ? 'l' : '') + (i + 1 === lab16R ? (lab16L === lab16R ? ' · r' : 'r') : ''),
    }),
    onChange: (keep) => { if (lab16Stepper) lab16Stepper.reset(); lab16Render(undefined, { keepArr: keep }); },
    onRemove: (i) => {
      if (lab16Arr.length > 3) { lab16Arr.splice(i, 1); lab16Changed(true); }
    },
  });
  if (!isDiff) {
    /* Bước 0: mới có pref[0] = 0, các ô còn lại chưa dựng. */
    const shown = stepping ? step.prefShown.length - 1 : 0;
    const cells = [];
    for (let i = 0; i <= n; i++) {
      let cls = '';
      let tag = '';
      if (i > shown) cls = 'is-pending';
      else if (stepping && step.type === 'build' && i === step.i) { cls = 'is-current'; tag = 'vừa dựng'; }
      else if (stepping && step.type === 'query' && (i === lab16R || i === lab16L - 1)) {
        cls = 'is-done'; tag = i === lab16R ? 'pref[r]' : 'pref[l−1]';
      }
      cells.push({ label: 'pref[' + i + ']', value: i > shown ? '?' : run.pref[i], cls, tag });
    }
    $('lab16Row2').innerHTML = labzRowHtml(cells);
  } else {
    /* Bước 0: diff toàn 0 (chưa ghi dấu), mảng mới chưa khôi phục ô nào. */
    const diffShown = stepping ? step.diffShown : new Array(n + 2).fill(0);
    const cells = [{ spacer: true }];
    for (let i = 1; i <= n + 1; i++) {
      let cls = '';
      let tag = '';
      if (i === lab16L && diffShown[i] !== 0) { cls = 'is-current'; tag = '+v bắt đầu'; }
      if (i === lab16R + 1 && diffShown[i] !== 0) { cls = 'is-done'; tag = '−v triệt tiêu'; }
      if (stepping && step.type === 'recover' && i === step.i) cls += ' is-seg';
      cells.push({ label: 'diff[' + i + ']', value: diffShown[i], cls, tag });
    }
    $('lab16Row2').innerHTML = labzRowHtml(cells);
    const recShown = stepping ? step.restoredShown : [];
    const rcells = [{ spacer: true }];
    for (let i = 1; i <= n; i++) {
      rcells.push({
        label: 'mới[' + i + ']',
        value: i <= recShown.length ? recShown[i - 1] : '?',
        cls: i > recShown.length ? 'is-pending'
          : (stepping && step.type === 'recover' && i === step.i ? 'is-current'
            : (i >= lab16L && i <= lab16R ? 'is-seg' : '')),
        tag: stepping && step.type === 'recover' && i === step.i ? 'vừa khôi phục' : '',
      });
    }
    $('lab16Row3').innerHTML = labzRowHtml(rcells);
  }
  const bubble = $('lab16Bubble');
  const result = $('lab16Result');
  const segText = lab16Arr.slice(lab16L - 1, lab16R).join(' + ');
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (!isDiff && step.type === 'build') {
      bubble.innerHTML = 'Dựng <code>pref[' + step.i + '] = pref[' + (step.i - 1) + '] + a[' + step.i + '] = ' +
        run.pref[step.i - 1] + ' + ' + lab16Arr[step.i - 1] + ' = ' + run.pref[step.i] + '</code>' +
        (step.i === 1 ? ' (nhớ <code>pref[0] = 0</code> để công thức đúng cả khi <code>l = 1</code>).' : '.') +
        ' Cộng dồn một lần hết <code>O(n)</code>, sau đó mỗi câu hỏi chỉ còn một phép trừ.';
      result.innerHTML = 'Đã dựng tới <code>pref[' + step.i + '] = ' + run.pref[step.i] + '</code>' +
        (step.i < n ? ' — bấm <b>Bước tiếp</b>.' : ' — bước sau Thầy trả lời truy vấn đoạn <b>[' + lab16L + ', ' + lab16R + ']</b>.');
    } else if (!isDiff && step.type === 'query') {
      bubble.innerHTML = 'Trả lời trong <code>O(1)</code>: tổng đoạn <code>[' + lab16L + ', ' + lab16R + '] = pref[' + lab16R +
        '] − pref[' + (lab16L - 1) + '] = ' + run.pref[lab16R] + ' − ' + run.pref[lab16L - 1] + ' = ' + run.segSum +
        '</code>. Kiểm lại tay: <code>' + segText + ' = ' + run.segSum + '</code> — khớp! ' +
        'Trừ <code>pref[l−1]</code> (tổng tới <b>trước</b> đoạn) chứ không phải <code>pref[l]</code>, đó là lỗi nhầm chỉ số hay mất điểm nhất.';
      result.innerHTML = '<b>Đáp án:</b> tổng đoạn [' + lab16L + ', ' + lab16R + '] = <b>' + run.segSum + '</b> (một phép trừ).';
    } else if (isDiff && step.type === 'markL') {
      bubble.innerHTML = 'Muốn cộng <code>v = ' + lab16V + '</code> vào cả đoạn <code>[' + lab16L + ', ' + lab16R +
        ']</code> mà không sửa từng ô: ghi dấu bắt đầu <code>diff[' + lab16L + '] += ' + lab16V + '</code>. ' +
        'Hiệu ứng cộng thêm sẽ tồn tại từ vị trí <code>l</code> trở đi khi cộng dồn.';
      result.innerHTML = 'Đã ghi <code>diff[' + lab16L + '] = ' + run.diff[lab16L] + '</code> — bước sau ghi dấu triệt tiêu.';
    } else if (isDiff && step.type === 'markR') {
      bubble.innerHTML = 'Ghi dấu kết thúc ngay <b>sau</b> đoạn: <code>diff[' + (lab16R + 1) + '] −= ' + lab16V +
        '</code> nên <code>diff[' + (lab16R + 1) + '] = ' + run.diff[lab16R + 1] + '</code>' +
        (lab16R === n ? ' (đoạn tới cuối mảng nên dấu trừ nằm ở <code>diff[n+1]</code> — phải khai báo <code>diff</code> cỡ <code>n + 2</code> mới có chỗ).' : '.') +
        ' Chỉ <b>hai dấu ghi</b> thay cho việc cộng vào từng ô của đoạn dài.';
      result.innerHTML = 'Hai dấu ghi xong: <code>diff = [' + run.diff.slice(1).join(', ') + ']</code> — bước sau cộng dồn để khôi phục.';
    } else if (isDiff && step.type === 'recover') {
      bubble.innerHTML = 'Cộng dồn tới vị trí <code>' + step.i + '</code>: tổng dồn <code>cur = ' + step.cur +
        '</code> nên giá trị mới là <code>a[' + step.i + '] + cur = ' + lab16Arr[step.i - 1] + ' + ' + step.cur +
        ' = ' + run.restored[step.i - 1] + '</code>' +
        (step.i >= lab16L && step.i <= lab16R
          ? ' (trong đoạn nên được cộng <code>v</code>).'
          : ' (ngoài đoạn: hiệu ứng chưa bắt đầu hoặc đã bị triệt tiêu).') +
        (lastStep ? ' <b>Khôi phục xong!</b>' : '');
      result.innerHTML = lastStep
        ? '<b>Mảng mới:</b> [' + run.restored.join(', ') + '] sau khi cộng ' + lab16V + ' vào đoạn [' + lab16L + ', ' + lab16R + '].'
        : 'Đã khôi phục tới vị trí <b>' + step.i + ' / ' + n + '</b>: [' + step.restoredShown.join(', ') + ', …].';
    }
    $('lab16Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      (!isDiff ? (step.type === 'query' ? ' (trả lời O(1))' : ' (dựng pref[' + step.i + '])')
        : (step.type === 'markL' ? ' (ghi diff[l])' : step.type === 'markR' ? ' (ghi diff[r+1])' : ' (khôi phục vị trí ' + step.i + ')'));
  } else {
    $('lab16Info').textContent = 'Bước 0 / ' + run.steps.length;
    if (!isDiff) {
      bubble.innerHTML = 'Nhiệm vụ: dựng bảng cộng dồn <code>pref</code> rồi trả lời tổng đoạn <code>[' + lab16L + ', ' + lab16R + ']</code> bằng một phép trừ <code>pref[r] − pref[l−1]</code>. ' +
        'Theo em, tổng đoạn này bằng bao nhiêu? Bấm <b>Chạy từng bước</b> để xem <code>pref</code> dựng từng ô, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    } else {
      bubble.innerHTML = 'Nhiệm vụ: cộng <code>' + lab16V + '</code> vào cả đoạn <code>[' + lab16L + ', ' + lab16R + ']</code> chỉ bằng hai dấu ghi trên mảng <code>diff</code>, rồi cộng dồn để khôi phục mảng mới. ' +
        'Bấm <b>Chạy từng bước</b> để xem từng dấu ghi và từng vị trí khôi phục, hoặc <b>Hiện đáp án</b> để xem mảng mới ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
  }
}
function lab16Changed(sync) {
  lab16ClampLR();
  if (sync) lab16SyncInputs();
  if (lab16Stepper) lab16Stepper.reset();
  lab16Render();
}
function lab16Destroy() {
  if (lab16Stepper) { lab16Stepper.destroy(); lab16Stepper = null; }
}
function lab16Init() {
  if (!$('lab16Arr')) return;
  lab16Destroy();
  lab16Stepper = makeLabStepper({
    btn: $('lab16Step'), backBtn: $('lab16Back'), resetBtn: $('lab16Reset'), revealBtn: $('lab16Reveal'),
    total: () => lab16Steps(lab16Arr, lab16L, lab16R, lab16V, lab16Mode).steps.length,
    onStep: (i) => lab16Render(i),
    onReset: () => lab16Render(),
  });
  lab16ClampLR();
  lab16SyncInputs();
  document.querySelectorAll('#lab16Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab16Mode = b.dataset.mode; lab16Changed(false); });
  });
  bindLabNum($('lab16LNum'), { min: 1, max: 8, get: () => lab16L, set: (v) => { lab16L = v; if (lab16L > lab16R) lab16R = lab16L; lab16Changed(true); } });
  bindLabNum($('lab16RNum'), { min: 1, max: 8, get: () => lab16R, set: (v) => { lab16R = v; if (lab16R < lab16L) lab16L = lab16R; lab16Changed(true); } });
  bindLabNum($('lab16VNum'), { min: -99, max: 99, get: () => lab16V, set: (v) => { lab16V = v; lab16Changed(false); } });
  $('lab16Add').addEventListener('click', () => {
    if (lab16Arr.length < 8) { lab16Arr.push(Math.floor(Math.random() * 9) + 1); lab16Changed(true); }
  });
  $('lab16Rand').addEventListener('click', () => {
    lab16Arr = Array.from({ length: 6 }, () => Math.floor(Math.random() * 15) - 4);
    lab16Changed(true);
  });
  $('lab16PresetDiff').addEventListener('click', () => {
    lab16Arr = [2, 5, 1, 4]; lab16Mode = 'diff'; lab16L = 2; lab16R = 3; lab16V = 10; lab16Changed(true);
  });
  $('lab16ResetSample').addEventListener('click', () => {
    lab16Arr = LAB16_SAMPLE.slice(); lab16Mode = 'prefix'; lab16L = 2; lab16R = 5; lab16V = 10; lab16Changed(true);
  });
  lab16Render();
}

/* ================= Bài 18: two pointers + sliding window ================= */
const LAB18_SAMPLE = [1, 2, 3, 4, 5];
let lab18Arr = LAB18_SAMPLE.slice();
let lab18Mode = 'pair';
let lab18K = 7;
let lab18S = 7;
let lab18Stepper = null;

function lab18LabHtml() {
  return `
    <div id="sec-lab18">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa mảng và <code>K</code> (đếm cặp) hoặc <code>S</code> (cửa sổ) rồi chạy từng bước để xem hai con trỏ <code>l, r</code> trượt một chiều như thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm hai con trỏ và cửa sổ trượt">
        <div class="l15-lab-top">
          <div class="l15-badge">18</div>
          <div>
            <h4>Hai con trỏ gặp nhau ở giữa, cửa sổ mở phải thu trái</h4>
            <p>Đếm cặp tổng <code>K</code>: mảng <b>đã sắp xếp</b>, tổng nhỏ thì tăng <code>l</code>, tổng lớn thì giảm <code>r</code>,
               bằng <code>K</code> thì đếm số lượng trùng hai đầu rồi nhân. Cửa sổ trượt: tìm đoạn dài nhất có tổng không quá
               <code>S</code> (số <b>không âm</b>), <code>r</code> mở rộng, vượt <code>S</code> thì <code>l</code> thu hẹp.
               Mỗi con trỏ chỉ đi một chiều nên cả hai đều <code>O(n)</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab18Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab18Modes" role="group" aria-label="Chọn đếm cặp hay cửa sổ trượt">
            <button type="button" data-mode="pair">Đếm cặp tổng K</button>
            <button type="button" data-mode="window">Cửa sổ tổng ≤ S</button>
          </div>
          <span id="lab18KWrap">
            <label for="lab18KNum">K =</label>
            <input type="number" id="lab18KNum" value="7" min="-99" max="99" step="1" aria-label="Tổng K cần đếm cặp">
          </span>
          <span id="lab18SWrap" hidden>
            <label for="lab18SNum">S =</label>
            <input type="number" id="lab18SNum" value="7" min="0" max="99" step="1" aria-label="Giới hạn tổng cửa sổ S">
          </span>
          <span class="labx-formula" id="lab18Formula"></span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Mảng a <span class="l15-hint" id="lab18ArrHint"></span></div>
          <div class="l15-arr labz-arr" id="lab18Arr"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab18Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab18Rand" type="button">🎲 Mảng ngẫu nhiên</button>
            <button class="l15-tool" id="lab18PresetDup" type="button">Thử số trùng [2, 2, 2, 5, 5], K = 7</button>
            <button class="l15-tool" id="lab18ResetSample" type="button">↺ Về mẫu [1, 2, 3, 4, 5]</button>
          </div>
          <div class="l15-warn labx-warn" id="lab18Warn" hidden></div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab18Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab18Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab18Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab18Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab18Info"></span>
        </div>
        <div class="labx-result" id="lab18Result" aria-live="polite"></div>
        <div class="labz-chips" id="lab18Chips"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Bấm <b>Thử số trùng [2, 2, 2, 5, 5], K = 7</b>: vì sao đáp án là <code>3 × 2 = 6</code> cặp chứ không phải 2? Đếm 1 cặp mỗi lần gặp rồi dời cả hai đầu sẽ thiếu thế nào?</li>
          <li>Sang <b>Cửa sổ tổng ≤ S</b> với mảng mẫu, <code>S = 7</code>: đoạn dài nhất là đoạn nào, dài bao nhiêu? Khi <code>r</code> tới số 4, <code>l</code> phải thu mấy lần?</li>
          <li>Cố tình sửa một ô làm mảng mất thứ tự ở chế độ đếm cặp, hoặc cho một số âm ở chế độ cửa sổ: Thầy cảnh báo điều gì, và vì sao thuật toán không còn đúng?</li>
        </ol>
      </section>
    </div>`;
}

function lab18Valid() {
  if (lab18Mode === 'pair') return lab17IsSorted(lab18Arr);
  return lab18Arr.every((x) => x >= 0);
}
function lab18Render(stepPos, opts) {
  const isPair = lab18Mode === 'pair';
  const valid = lab18Valid();
  const run = isPair ? lab18PairSteps(lab18Arr, lab18K) : lab18WindowSteps(lab18Arr, lab18S);
  const stepping = valid && stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  labzSegSync('lab18Modes', 'mode', lab18Mode);
  $('lab18KWrap').hidden = !isPair;
  $('lab18SWrap').hidden = isPair;
  $('lab18Formula').textContent = isPair
    ? 'l = 0, r = n−1; so a[l] + a[r] với K'
    : 'r mở rộng, tổng > S thì l thu hẹp';
  $('lab18ArrHint').textContent = isPair
    ? '— bấm vào ô để sửa số (giữ mảng tăng dần), dấu × để bớt; hai ô cam đỏ là a[l] và a[r] đang xét'
    : '— bấm vào ô để sửa số (không âm), dấu × để bớt; cửa sổ [l, r] tô kem đậm, viền đứt xanh là đoạn tốt nhất';
  $('lab18Step').disabled = !valid;
  const warn = $('lab18Warn');
  warn.hidden = valid;
  if (!valid) {
    warn.innerHTML = isPair
      ? '<b>Mảng chưa sắp xếp tăng dần!</b> Hai con trỏ dạng tổng cặp dựa vào thứ tự để quyết định tăng <code>l</code> hay giảm <code>r</code> — chạy tiếp sẽ cho đáp án sai. Em sửa lại các ô, hoặc <button class="l15-tool" id="lab18Sort" type="button">Sắp xếp lại tăng dần</button>'
      : '<b>Có số âm trong mảng!</b> Cửa sổ trượt với tổng chỉ đúng khi các số không âm: bỏ một số âm khỏi cửa sổ có thể làm tổng <b>tăng</b> lên, khung không còn thu hẹp đơn điệu nữa. Em sửa số âm thành số không âm rồi chạy tiếp.';
    const sortBtn = $('lab18Sort');
    if (sortBtn) sortBtn.addEventListener('click', () => {
      lab18Arr.sort((x, y) => x - y);
      lab18Changed();
    });
  }
  labzRenderEditable($('lab18Arr'), lab18Arr, {
    min: -99, max: 99, disabled: stepping, keepArr: !!(opts && opts.keepArr),
    cell: (i) => {
      let cls = '';
      let tag = '';
      if (isPair) {
        const l = stepping ? step.l : 0;
        const r = stepping ? step.r : lab18Arr.length - 1;
        if (valid && (i === l || i === r)) {
          cls = 'is-current' + (stepping && step.action.indexOf('match') === 0 ? ' is-match' : '');
          tag = i === l && i === r ? 'l · r' : (i === l ? 'l' : 'r');
        } else if (valid && stepping && (i < l || i > r)) cls = 'is-dim';
      } else {
        /* Bước 0 chưa có đoạn tốt nhất nào được ghi nhận. */
        const best = stepping ? step.best : { len: 0, l: 0, r: -1 };
        if (valid && best.len > 0 && i >= best.l && i <= best.r) { cls = 'is-best'; tag = 'tốt nhất'; }
        if (stepping && i >= step.l && i <= step.r) {
          cls = 'is-seg' + (best.len > 0 && i >= best.l && i <= best.r ? ' is-best' : '');
          tag = (i === step.l ? 'l' : '') + (i === step.r ? (i === step.l ? ' · r' : 'r') : '') || tag;
        }
        if (stepping && step.type === 'shrink' && i === step.removedIdx) { cls = 'is-current'; tag = 'vừa loại'; }
      }
      return { label: 'a[' + i + ']', aria: 'Phần tử a[' + i + ']', cls, tag };
    },
    onChange: (keep) => { if (lab18Stepper) lab18Stepper.reset(); lab18Render(undefined, { keepArr: keep }); },
    onRemove: (i) => {
      if (lab18Arr.length > 3) { lab18Arr.splice(i, 1); lab18Changed(); }
    },
  });
  const bubble = $('lab18Bubble');
  const result = $('lab18Result');
  const chips = $('lab18Chips');
  const pairChips = (pairs) => pairs.length
    ? pairs.map((p) => '<span class="laby-chip">(' + lab18Arr[p[0]] + ', ' + lab18Arr[p[1]] + ')</span>').join('')
    : '<span class="laby-chips-empty">(chưa đếm được cặp nào)</span>';
  if (!valid) {
    bubble.innerHTML = isPair
      ? 'Khoan đã — mảng <b>chưa sắp xếp tăng dần</b> nên Thầy chưa chạy hai con trỏ được. Sắp xếp trước, đó là điều kiện của thuật toán này.'
      : 'Khoan đã — mảng có <b>số âm</b> nên cửa sổ trượt theo tổng không còn đúng. Đây đúng là lỗi thứ ba trong bài giảng.';
    $('lab18Info').textContent = '';
    result.innerHTML = '<b>Chưa kết luận được:</b> ' + (isPair ? 'mảng chưa sắp xếp.' : 'có số âm trong cửa sổ.');
    chips.innerHTML = '';
    return;
  }
  if (isPair) {
    const finalText = '<b>Kết quả:</b> có <b>' + run.total + ' cặp</b> có tổng bằng K = ' + lab18K + '.';
    if (stepping) {
      const lastStep = stepPos === run.steps.length - 1;
      let decide;
      if (step.action === 'incL') {
        decide = '<code>a[' + step.l + '] + a[' + step.r + '] = ' + lab18Arr[step.l] + ' + ' + lab18Arr[step.r] + ' = ' + step.sum +
          ' &lt; K = ' + lab18K + '</code>: tổng đang nhỏ, muốn tăng tổng phải tăng số bên trái nên <code>l++</code> thành ' + step.lAfter +
          '. Số <code>' + lab18Arr[step.l] + '</code> không ghép được với ai nữa vì bạn ghép lớn nhất còn lại cũng chưa đủ.';
      } else if (step.action === 'decR') {
        decide = '<code>a[' + step.l + '] + a[' + step.r + '] = ' + lab18Arr[step.l] + ' + ' + lab18Arr[step.r] + ' = ' + step.sum +
          ' &gt; K = ' + lab18K + '</code>: tổng đang lớn, muốn giảm tổng phải giảm số bên phải nên <code>r--</code> thành ' + step.rAfter +
          '. Số <code>' + lab18Arr[step.r] + '</code> không ghép được với ai nữa vì bạn ghép nhỏ nhất còn lại cũng đã quá lớn.';
      } else if (step.action === 'match') {
        decide = '<code>a[' + step.l + '] + a[' + step.r + '] = ' + lab18Arr[step.l] + ' + ' + lab18Arr[step.r] + ' = K</code> — đúng! ' +
          'Đếm số lượng trùng hai đầu rồi nhân: số <code>' + lab18Arr[step.l] + '</code> xuất hiện <b>' + step.cntL + ' lần</b>, số <code>' +
          lab18Arr[step.r] + '</code> xuất hiện <b>' + step.cntR + ' lần</b> nên cộng <code>' + step.cntL + ' × ' + step.cntR + ' = ' + step.added +
          ' cặp</code>, rồi dời cả hai đầu qua hết số trùng. Chỉ đếm 1 cặp mỗi lần gặp sẽ thiếu khi có số trùng.';
      } else {
        decide = 'Hai đầu cùng giá trị <code>' + lab18Arr[step.l] + '</code> và <code>2 × ' + lab18Arr[step.l] + ' = K</code>: còn <b>' + step.cntL +
          ' số</b> bằng nhau nên số cặp là <code>' + step.cntL + ' × ' + (step.cntL - 1) + ' / 2 = ' + step.added + ' cặp</code> (mỗi cặp hai vị trí khác nhau đếm một lần).';
      }
      bubble.innerHTML = 'Hai con trỏ <code>l = ' + step.l + '</code>, <code>r = ' + step.r + '</code>. ' + decide +
        (lastStep ? ' <b>Hai con trỏ đã gặp nhau (l ≥ r) — dừng, đếm xong!</b>' : '');
      $('lab18Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length + ' (l = ' + step.l + ', r = ' + step.r + ')';
      result.innerHTML = lastStep ? finalText : 'Đã đếm <b>' + step.totalAfter + ' cặp</b> — bấm <b>Bước tiếp</b>.';
      const soFar = [];
      for (let s = 0; s <= stepPos; s++) soFar.push(...run.steps[s].addedPairs);
      chips.innerHTML = '<span class="labz-chips-label">Các cặp đã đếm:</span>' + pairChips(soFar);
    } else {
      bubble.innerHTML = 'Nhiệm vụ: mảng đã sắp xếp, đếm số cặp có tổng bằng <code>K = ' + lab18K + '</code> bằng hai con trỏ <code>l</code>, <code>r</code> thay vì hai vòng lặp lồng nhau. ' +
        'Theo em có bao nhiêu cặp? Bấm <b>Chạy từng bước</b> để xem hai con trỏ di chuyển, hoặc <b>Hiện đáp án</b> để xem ngay.';
      $('lab18Info').textContent = 'Bước 0 / ' + run.steps.length;
      result.innerHTML = LAB_STEP0_RESULT;
      chips.innerHTML = '<span class="labz-chips-label">Các cặp đã đếm:</span>' + pairChips([]);
    }
  } else {
    const bestText = run.best.len > 0
      ? 'đoạn dài nhất là <b>[' + lab18Arr.slice(run.best.l, run.best.r + 1).join(', ') + ']</b> (a[' + run.best.l + '..' + run.best.r +
        ']) dài <b>' + run.best.len + '</b>, tổng ' + run.best.sum + ' ≤ S = ' + lab18S
      : 'không có đoạn nào thỏa tổng ≤ S = ' + lab18S + ' (mọi phần tử đều lớn hơn S)';
    const finalText = '<b>Kết quả:</b> ' + bestText + '.';
    if (stepping) {
      const lastStep = stepPos === run.steps.length - 1;
      if (step.type === 'expand') {
        bubble.innerHTML = 'Mở rộng phải: đưa <code>a[' + step.r + '] = ' + lab18Arr[step.r] + '</code> vào cửa sổ <code>[' + step.l + ', ' + step.r +
          ']</code>, tổng cửa sổ thành <b>' + step.sum + '</b>. ' +
          (step.valid
            ? 'Tổng ≤ S = ' + lab18S + ' nên cửa sổ hợp lệ, dài <b>' + (step.r - step.l + 1) + '</b>' +
              (step.best.r === step.r && step.best.len === step.r - step.l + 1 ? ' — <b>kỷ lục mới</b>, ghi nhận làm đáp án tốt nhất (viền đứt xanh).' : ' (chưa dài hơn kỷ lục ' + step.best.len + ').')
            : 'Tổng <b>vượt S = ' + lab18S + '</b> — cửa sổ vi phạm, bước sau phải thu hẹp từ trái.');
      } else {
        bubble.innerHTML = 'Thu hẹp trái: loại <code>a[' + step.removedIdx + '] = ' + step.removed + '</code> khỏi cửa sổ và <b>trừ nó khỏi tổng</b> ' +
          '(quên trừ là lỗi hay gặp), tổng còn <b>' + step.sum + '</b>, cửa sổ thành <code>' +
          (step.l <= step.r ? '[' + step.l + ', ' + step.r + ']' : '(rỗng)') + '</code>. ' +
          (step.valid
            ? 'Tổng đã ≤ S = ' + lab18S + ', cửa sổ hợp lệ trở lại' +
              (step.l <= step.r ? ', dài <b>' + (step.r - step.l + 1) + '</b>.' : ' (rỗng vì chính a[' + step.r + '] đã lớn hơn S).')
            : 'Vẫn vượt S = ' + lab18S + ', phải thu hẹp tiếp.');
      }
      bubble.innerHTML += lastStep ? ' <b>Hết mảng — cửa sổ đã trượt xong!</b>' : '';
      $('lab18Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
        ' (' + (step.type === 'expand' ? 'mở r = ' + step.r : 'thu l = ' + step.l) + ', tổng = ' + step.sum + ')';
      result.innerHTML = lastStep ? finalText
        : 'Tốt nhất tới giờ: dài <b>' + step.best.len + '</b>' +
          (step.best.len > 0 ? ' (đoạn [' + lab18Arr.slice(step.best.l, step.best.r + 1).join(', ') + '])' : '') + ' — bấm <b>Bước tiếp</b>.';
      chips.innerHTML = '<span class="labz-chips-label">Tổng cửa sổ hiện tại:</span><span class="laby-chip">' + step.sum + ' / S = ' + lab18S + '</span>' +
        '<span class="labz-chips-label">Dài nhất tới giờ:</span><span class="laby-chip">' + step.best.len + '</span>';
    } else {
      bubble.innerHTML = 'Nhiệm vụ: dùng cửa sổ trượt tìm đoạn dài nhất có tổng không quá <code>S = ' + lab18S + '</code>. ' +
        'Cả <code>l</code> và <code>r</code> chỉ đi một chiều nên tổng số bước là <code>O(n)</code>. ' +
        'Bấm <b>Chạy từng bước</b> để xem mở phải thu trái, hoặc <b>Hiện đáp án</b> để xem đoạn dài nhất ngay.';
      $('lab18Info').textContent = 'Bước 0 / ' + run.steps.length;
      result.innerHTML = LAB_STEP0_RESULT;
      chips.innerHTML = '<span class="labz-chips-label">Tổng cửa sổ hiện tại:</span><span class="laby-chip">chưa mở cửa sổ</span>';
    }
  }
}
function lab18Changed() {
  if (lab18Stepper) lab18Stepper.reset();
  lab18Render();
}
function lab18Destroy() {
  if (lab18Stepper) { lab18Stepper.destroy(); lab18Stepper = null; }
}
function lab18Init() {
  if (!$('lab18Arr')) return;
  lab18Destroy();
  lab18Stepper = makeLabStepper({
    btn: $('lab18Step'), backBtn: $('lab18Back'), resetBtn: $('lab18Reset'), revealBtn: $('lab18Reveal'), revealDisabled: () => !lab18Valid(),
    total: () => (lab18Mode === 'pair' ? lab18PairSteps(lab18Arr, lab18K) : lab18WindowSteps(lab18Arr, lab18S)).steps.length,
    onStep: (i) => lab18Render(i),
    onReset: () => lab18Render(),
  });
  $('lab18KNum').value = lab18K;
  $('lab18SNum').value = lab18S;
  document.querySelectorAll('#lab18Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab18Mode = b.dataset.mode; lab18Changed(); });
  });
  bindLabNum($('lab18KNum'), { min: -99, max: 99, get: () => lab18K, set: (v) => { lab18K = v; lab18Changed(); } });
  bindLabNum($('lab18SNum'), { min: 0, max: 99, get: () => lab18S, set: (v) => { lab18S = v; lab18Changed(); } });
  $('lab18Add').addEventListener('click', () => {
    if (lab18Arr.length < 9) {
      lab18Arr.push(lab18Mode === 'pair' ? lab18Arr[lab18Arr.length - 1] + 1 : Math.floor(Math.random() * 6) + 1);
      lab18Changed();
    }
  });
  $('lab18Rand').addEventListener('click', () => {
    if (lab18Mode === 'pair') {
      lab18Arr = Array.from({ length: 7 }, () => Math.floor(Math.random() * 16) - 3).sort((x, y) => x - y);
    } else {
      lab18Arr = Array.from({ length: 7 }, () => Math.floor(Math.random() * 7) + 1);
    }
    lab18Changed();
  });
  $('lab18PresetDup').addEventListener('click', () => {
    lab18Arr = [2, 2, 2, 5, 5]; lab18Mode = 'pair'; lab18K = 7; $('lab18KNum').value = 7; lab18Changed();
  });
  $('lab18ResetSample').addEventListener('click', () => {
    lab18Arr = LAB18_SAMPLE.slice(); lab18K = 7; lab18S = 7;
    $('lab18KNum').value = 7; $('lab18SNum').value = 7; lab18Changed();
  });
  lab18Render();
}

/* ================= Bài 19: tham lam đổi tiền + xếp lịch ================= */
let lab19Mode = 'coin';
let lab19Denoms = [50, 20, 10, 5, 1];
let lab19Amount = 87;
let lab19Jobs = [[1, 4], [3, 5], [0, 6], [5, 7], [8, 9], [5, 9]];
let lab19Stepper = null;

function lab19LabHtml() {
  return `
    <div id="sec-lab19">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa mệnh giá, số tiền cần đổi hoặc danh sách việc rồi chạy từng bước để nghe Thầy giải thích vì sao chọn như vậy ở mỗi bước, hoặc bấm Hiện đáp án để xem lựa chọn tham lam ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm thuật toán tham lam">
        <div class="l15-lab-top">
          <div class="l15-badge">19</div>
          <div>
            <h4>Tham lam: chọn tốt nhất trước mắt, đi thẳng không quay lui</h4>
            <p>Đổi tiền: lặp lấy tờ <b>lớn nhất còn vừa</b>. Xếp lịch: sắp xếp theo <b>giờ kết thúc tăng dần</b> rồi chọn việc
               bắt đầu sau khi việc trước kết thúc. Nhưng nhớ điểm quan trọng nhất của bài: tham lam
               <b>không phải lúc nào cũng đúng</b> — lab này đối chiếu luôn với đáp án tối ưu để em tự thấy.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab19Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Bài toán:</span>
          <div class="laby-seg" id="lab19Modes" role="group" aria-label="Chọn đổi tiền hay xếp lịch">
            <button type="button" data-mode="coin">Đổi tiền</button>
            <button type="button" data-mode="activity">Xếp lịch hoạt động</button>
          </div>
          <span id="lab19AmountWrap">
            <label for="lab19AmountNum">Cần đổi</label>
            <input type="number" id="lab19AmountNum" value="87" min="1" max="99" step="1" aria-label="Số tiền cần đổi">
            <span class="labx-formula">nghìn đồng</span>
          </span>
        </div>
        <div class="labx-zone" id="lab19CoinZone">
          <div class="l15-arr-label">Mệnh giá <span class="l15-hint">— bấm vào ô để sửa, dấu × để bớt; thuật toán tự sắp giảm dần trước khi lấy tờ lớn nhất</span></div>
          <div class="l15-arr labz-arr" id="lab19Denoms"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab19AddDenom" type="button">+ Thêm mệnh giá</button>
            <button class="l15-tool" id="lab19PresetSample" type="button">Mẫu bài: 50, 20, 10, 5, 1 đổi 87</button>
            <button class="l15-tool" id="lab19PresetCounter" type="button">Phản ví dụ của bài: 1, 3, 4 đổi 6</button>
            <button class="l15-tool" id="lab19Preset25" type="button">Thử 25, 10, 5, 1 đổi 30</button>
          </div>
          <div class="l15-warn labx-warn" id="lab19CoinWarn" hidden></div>
          <div class="labz-chips" id="lab19Taken"></div>
        </div>
        <div class="labx-zone" id="lab19ActZone" hidden>
          <div class="l15-arr-label">Danh sách việc (bắt đầu, kết thúc) <span class="l15-hint">— sửa giờ ngay trong ô; trục thời gian phía dưới đã sắp theo giờ kết thúc tăng dần</span></div>
          <div class="labz-jobs" id="lab19Jobs"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab19AddJob" type="button">+ Thêm việc</button>
            <button class="l15-tool" id="lab19PresetJobs" type="button">↺ Về mẫu 6 việc của bài</button>
            <button class="l15-tool" id="lab19PresetTrap" type="button">Bẫy bắt đầu sớm: (1, 10), (2, 3), (3, 4)</button>
          </div>
          <div class="l15-warn labx-warn" id="lab19ActWarn" hidden></div>
          <div class="labz-timeline" id="lab19Timeline"></div>
          <div class="labx-legend">
            <span><i class="labx-sw labz-sw-chosen"></i> đã chọn</span>
            <span><i class="labx-sw labz-sw-skipped"></i> bỏ qua (trùng giờ)</span>
            <span><i class="labx-sw labz-sw-current"></i> đang xét</span>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab19Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab19Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab19Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab19Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab19Info"></span>
        </div>
        <div class="labx-result" id="lab19Result" aria-live="polite"></div>
        <div class="labx-bounds" id="lab19Compare"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Bấm <b>Phản ví dụ của bài: 1, 3, 4 đổi 6</b> rồi chạy từng bước: tham lam lấy tờ nào trước, tổng mấy tờ? Đáp án tối ưu là mấy tờ, gồm những tờ nào? Vì sao chọn tốt nhất trước mắt lại hỏng ở đây?</li>
          <li>Giữ mệnh giá <code>1, 3, 4</code> và đổi số tiền thành <code>10</code>: tham lam mấy tờ, tối ưu mấy tờ?</li>
          <li>Sang <b>Xếp lịch</b>, bấm <b>Bẫy bắt đầu sớm</b>: chọn theo giờ bắt đầu sớm nhất được mấy việc, chọn theo giờ kết thúc sớm nhất được mấy việc? Vì sao kết thúc sớm để lại nhiều thời gian nhất?</li>
        </ol>
      </section>
    </div>`;
}

function lab19JobName(idx) { return String.fromCharCode(65 + idx); }
function lab19CoinValid() {
  return new Set(lab19Denoms).size === lab19Denoms.length && lab19Denoms.every((d) => d >= 1);
}
function lab19ActValid() {
  return lab19Jobs.every((j) => j[1] > j[0]);
}
function lab19Valid() { return lab19Mode === 'coin' ? lab19CoinValid() : lab19ActValid(); }

function lab19RenderJobs(step, run, keepJobs) {
  const box = $('lab19Jobs');
  if (!keepJobs) {
    box.innerHTML = '';
    lab19Jobs.forEach((job, i) => {
      const row = document.createElement('div');
      row.className = 'labz-job-edit';
      row.innerHTML =
        '<span class="labz-job-name">Việc ' + lab19JobName(i) + '</span>' +
        '<label>bắt đầu <input type="number" value="' + job[0] + '" min="0" max="12" aria-label="Giờ bắt đầu việc ' + lab19JobName(i) + '"></label>' +
        '<label>kết thúc <input type="number" value="' + job[1] + '" min="0" max="12" aria-label="Giờ kết thúc việc ' + lab19JobName(i) + '"></label>' +
        '<button type="button" class="l15-xoa" aria-label="Bớt việc ' + lab19JobName(i) + '" title="Bớt việc này">×</button>';
      const inputs = row.querySelectorAll('input');
      inputs.forEach((input, k) => {
        input.addEventListener('input', () => {
          const raw = input.value.trim();
          if (!/^\d+$/.test(raw)) return;
          lab19Jobs[i][k] = Math.max(0, Math.min(12, parseInt(raw, 10)));
          if (lab19Stepper) lab19Stepper.reset();
          lab19Render(undefined, { keepJobs: true });
        });
        input.addEventListener('change', () => {
          let nv = parseInt(input.value, 10);
          if (isNaN(nv)) nv = lab19Jobs[i][k];
          lab19Jobs[i][k] = Math.max(0, Math.min(12, nv));
          if (lab19Stepper) lab19Stepper.reset();
          lab19Render();
        });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
      });
      row.querySelector('.l15-xoa').addEventListener('click', () => {
        if (lab19Jobs.length > 2) { lab19Jobs.splice(i, 1); lab19Changed(); }
      });
      box.appendChild(row);
    });
  }
  const maxT = Math.max(12, ...lab19Jobs.map((j) => j[1]));
  const decided = new Map();
  /* Bước 0: chưa việc nào được xét, chưa chọn/bỏ việc nào. */
  if (step) {
    for (const s of run.steps) {
      decided.set(s.job.idx, s.take ? 'chosen' : 'skipped');
      if (s === step) break;
    }
  }
  $('lab19Timeline').innerHTML = run.order.map((job) => {
    const state = decided.get(job.idx);
    const isCurrent = step && step.job.idx === job.idx;
    const cls = 'labz-tl-row' + (state === 'chosen' ? ' is-chosen' : state === 'skipped' ? ' is-skipped' : '') + (isCurrent ? ' is-current' : '');
    const left = (job.start / maxT) * 100;
    const width = Math.max(4, ((job.end - job.start) / maxT) * 100);
    return '<div class="' + cls + '"><span class="labz-tl-name">' + lab19JobName(job.idx) + '</span>' +
      '<span class="labz-tl-track"><span class="labz-tl-bar" style="left:' + left + '%;width:' + width + '%">' +
      job.start + '–' + job.end + '</span></span>' +
      '<span class="labz-tl-state">' + (state === 'chosen' ? '✓ chọn' : state === 'skipped' ? 'bỏ qua' : '') + '</span></div>';
  }).join('');
}

function lab19Render(stepPos, opts) {
  const isCoin = lab19Mode === 'coin';
  const valid = lab19Valid();
  labzSegSync('lab19Modes', 'mode', lab19Mode);
  $('lab19AmountWrap').hidden = !isCoin;
  $('lab19CoinZone').hidden = !isCoin;
  $('lab19ActZone').hidden = isCoin;
  $('lab19Step').disabled = !valid;
  const bubble = $('lab19Bubble');
  const result = $('lab19Result');
  const compare = $('lab19Compare');
  if (isCoin) {
    const run = lab19CoinSteps(lab19Denoms, lab19Amount);
    const opt = lab19CoinOptimal(lab19Denoms, lab19Amount);
    const stepping = valid && stepPos !== undefined && stepPos >= 0;
    const step = stepping ? run.steps[stepPos] : null;
    const warn = $('lab19CoinWarn');
    warn.hidden = valid;
    if (!valid) warn.innerHTML = '<b>Mệnh giá bị trùng!</b> Mỗi mệnh giá chỉ nên xuất hiện một lần — em sửa ô bị trùng thành mệnh giá khác rồi chạy tiếp.';
    labzRenderEditable($('lab19Denoms'), lab19Denoms, {
      min: 1, max: 99, disabled: stepping, keepArr: !!(opts && opts.keepArr),
      cell: (i) => ({
        label: 'tờ ' + (i + 1), aria: 'Mệnh giá thứ ' + (i + 1),
        cls: stepping && step && step.coin === lab19Denoms[i] ? 'is-current' : '',
        tag: stepping && step && step.coin === lab19Denoms[i] ? 'vừa lấy' : '',
      }),
      onChange: (keep) => { if (lab19Stepper) lab19Stepper.reset(); lab19Render(undefined, { keepArr: keep }); },
      onRemove: (i) => { if (lab19Denoms.length > 2) { lab19Denoms.splice(i, 1); lab19Changed(); } },
    });
    /* Bước 0: chưa lấy tờ nào, số tiền còn nguyên. */
    const takenShown = stepping ? step.taken : [];
    $('lab19Taken').innerHTML = '<span class="labz-chips-label">Đã lấy:</span>' +
      (takenShown.length
        ? takenShown.map((d) => '<span class="laby-chip">' + d + '</span>').join('')
        : '<span class="laby-chips-empty">(chưa lấy tờ nào)</span>') +
      '<span class="labz-chips-label">Còn lại:</span><span class="laby-chip">' +
      (stepping ? step.remAfter : lab19Amount) + '</span>';
    const greedyText = run.ok
      ? 'tham lam dùng <b>' + run.count + ' tờ</b> (' + run.taken.join(' + ') + ' = ' + lab19Amount + ')'
      : 'tham lam <b>không đổi hết được</b> (còn dư ' + run.rem + ' mà không tờ nào vừa)';
    const optText = opt.count === null
      ? 'không cách nào đổi đúng ' + lab19Amount + ' bằng các mệnh giá này'
      : 'tối ưu là <b>' + opt.count + ' tờ</b> (' + opt.coins.join(' + ') + ')';
    const greedyWrong = (run.ok && opt.count !== null && run.count > opt.count) || (!run.ok && opt.count !== null);
    /* Đối chiếu tham lam / tối ưu là kết luận cuối: chỉ hiện ở bước cuối. */
    const coinAtEnd = stepping && stepPos === run.steps.length - 1;
    compare.innerHTML = coinAtEnd
      ? '<span class="labx-bound">Tham lam: <b>' + (run.ok ? run.count + ' tờ' : 'không đổi hết') + '</b></span>' +
        '<span class="labx-bound">Tối ưu (đối chiếu bằng quy hoạch động): <b>' + (opt.count === null ? 'không đổi được' : opt.count + ' tờ') + '</b></span>' +
        '<span class="labx-bound">' + (greedyWrong
          ? '<b>Tham lam SAI ở ca này</b> — chọn tốt nhất trước mắt làm hỏng đáp án tối ưu!'
          : (opt.count === null ? 'Cả hai đều không đổi được.' : 'Ca này tham lam khớp tối ưu — nhưng khớp một ca chưa phải chứng minh.')) + '</span>'
      : '<span class="labx-bound">Đối chiếu tham lam với tối ưu sẽ hiện khi chạy tới bước cuối.</span>';
    if (!valid) {
      bubble.innerHTML = 'Khoan đã — mệnh giá đang bị trùng nên Thầy chưa chạy được.';
      $('lab19Info').textContent = '';
      result.innerHTML = '<b>Chưa kết luận được:</b> mệnh giá trùng.';
      return;
    }
    if (stepping) {
      const lastStep = stepPos === run.steps.length - 1;
      if (step.type === 'stuck') {
        bubble.innerHTML = 'Còn <b>' + step.remBefore + '</b> nhưng không tờ nào vừa (tờ nhỏ nhất là ' +
          Math.min(...run.denoms) + ') — tham lam <b>mắc kẹt</b>, không đổi hết được. Nó không quay lui thử cách khác đâu!';
      } else {
        bubble.innerHTML = 'Còn <b>' + step.remBefore + '</b>: tờ lớn nhất còn vừa là <code>' + step.coin +
          '</code> nên tham lam lấy ngay tờ <b>' + step.coin + '</b>, còn lại <b>' + step.remAfter + '</b>, đã lấy <b>' +
          step.taken.length + ' tờ</b>. Lý do tham lam: tờ càng lớn càng ít tờ — nhưng lý do này chỉ đúng khi hệ mệnh giá có tính chất tham lam.';
      }
      bubble.innerHTML += lastStep
        ? (greedyWrong
          ? ' <b>Xong — nhưng khoan:</b> ' + greedyText + ', trong khi ' + optText + '. Đây đúng là phản ví dụ của bài: <b>tham lam không luôn tối ưu</b>, phải chứng minh trước khi tin!'
          : ' <b>Đổi xong!</b> ' + greedyText + ', và ' + optText + ' — ca này tham lam đúng.')
        : '';
      $('lab19Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
        (step.coin ? ' (lấy tờ ' + step.coin + ')' : ' (mắc kẹt)');
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> ' + greedyText + '; ' + optText + '.'
        : 'Đã lấy <b>' + step.taken.length + ' tờ</b>, còn <b>' + step.remAfter + '</b> — bấm <b>Bước tiếp</b>.';
    } else {
      bubble.innerHTML = 'Nhiệm vụ: đổi <b>' + lab19Amount + '</b> bằng mệnh giá [' + run.denoms.join(', ') + '] theo kiểu tham lam — mỗi lần lấy tờ lớn nhất còn vừa. ' +
        'Theo em, tham lam có đổi được bằng số tờ ít nhất không? Bấm <b>Chạy từng bước</b> để lấy từng tờ, hoặc <b>Hiện đáp án</b> để xem kết quả và đối chiếu tối ưu ngay.';
      $('lab19Info').textContent = 'Bước 0 / ' + run.steps.length;
      result.innerHTML = LAB_STEP0_RESULT;
    }
  } else {
    const run = lab19ActivitySteps(lab19Jobs);
    const stepping = valid && stepPos !== undefined && stepPos >= 0;
    const step = stepping ? run.steps[stepPos] : null;
    const warn = $('lab19ActWarn');
    warn.hidden = valid;
    if (!valid) warn.innerHTML = '<b>Có việc kết thúc không sau giờ bắt đầu!</b> Giờ kết thúc phải lớn hơn giờ bắt đầu — em sửa lại ô giờ rồi chạy tiếp.';
    lab19RenderJobs(step, run, !!(opts && opts.keepJobs));
    const chosenNames = run.chosen.map((i) => lab19JobName(i)).join(', ');
    /* Số việc chọn được là kết luận cuối: chỉ hiện ở bước cuối. */
    const actAtEnd = stepping && stepPos === run.steps.length - 1;
    compare.innerHTML = actAtEnd
      ? '<span class="labx-bound">Tham lam kết thúc sớm nhất: <b>' + run.count + ' việc</b></span>' +
        '<span class="labx-bound">Thứ tự xét (theo giờ kết thúc): <b>' +
        run.order.map((j) => lab19JobName(j.idx) + '(' + j.start + '–' + j.end + ')').join(' → ') + '</b></span>' +
        '<span class="labx-bound">Với xếp lịch, tham lam này <b>cho tối ưu</b> (đã chứng minh được).</span>'
      : '<span class="labx-bound">Số việc chọn được sẽ hiện khi chạy tới bước cuối.</span>';
    if (!valid) {
      bubble.innerHTML = 'Khoan đã — có việc có giờ kết thúc không sau giờ bắt đầu nên Thầy chưa xếp được.';
      $('lab19Info').textContent = '';
      result.innerHTML = '<b>Chưa kết luận được:</b> giờ việc chưa hợp lệ.';
      return;
    }
    if (stepping) {
      const lastStep = stepPos === run.steps.length - 1;
      const job = step.job;
      bubble.innerHTML = 'Xét việc <b>' + lab19JobName(job.idx) + ' (' + job.start + '–' + job.end + ')</b> — việc kết thúc sớm nhất trong số chưa xét. ' +
        (step.take
          ? (step.lastEndBefore === -Infinity
            ? 'Chưa chọn việc nào nên <b>chọn ngay</b>: việc kết thúc sớm nhất để lại nhiều thời gian nhất cho các việc sau. '
            : 'Nó bắt đầu lúc ' + job.start + ' ≥ giờ kết thúc ' + step.lastEndBefore + ' của việc đã chọn trước nên không trùng giờ — <b>chọn</b>. ')
          : 'Nó bắt đầu lúc ' + job.start + ' &lt; giờ kết thúc ' + step.lastEndBefore + ' của việc đã chọn trước, tức là trùng giờ — <b>bỏ qua</b>, tham lam không quay lui đổi việc đã chọn. ') +
        'Đã chọn <b>' + step.chosen.length + ' việc</b>' +
        (step.chosen.length ? ' (' + step.chosen.map((i) => lab19JobName(i)).join(', ') + ')' : '') + '.' +
        (lastStep ? ' <b>Xếp xong — đây là số việc tối đa!</b>' : '');
      $('lab19Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length + ' (xét việc ' + lab19JobName(job.idx) + ')';
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> chọn được tối đa <b>' + run.count + ' việc</b>: ' + chosenNames + '.'
        : 'Đã chọn <b>' + step.chosen.length + ' việc</b> — bấm <b>Bước tiếp</b>.';
    } else {
      bubble.innerHTML = 'Nhiệm vụ: sắp xếp các việc theo <b>giờ kết thúc tăng dần</b> (không phải giờ bắt đầu!) rồi chọn việc nào bắt đầu sau khi việc trước kết thúc. ' +
        'Theo em chọn được tối đa mấy việc? Bấm <b>Chạy từng bước</b> để xét từng việc, hoặc <b>Hiện đáp án</b> để xem ngay.';
      $('lab19Info').textContent = 'Bước 0 / ' + run.steps.length;
      result.innerHTML = LAB_STEP0_RESULT;
    }
  }
}
function lab19Changed() {
  if (lab19Stepper) lab19Stepper.reset();
  lab19Render();
}
function lab19Destroy() {
  if (lab19Stepper) { lab19Stepper.destroy(); lab19Stepper = null; }
}
function lab19Init() {
  if (!$('lab19Denoms')) return;
  lab19Destroy();
  lab19Stepper = makeLabStepper({
    btn: $('lab19Step'), backBtn: $('lab19Back'), resetBtn: $('lab19Reset'), revealBtn: $('lab19Reveal'), revealDisabled: () => !lab19Valid(),
    total: () => (lab19Mode === 'coin'
      ? lab19CoinSteps(lab19Denoms, lab19Amount).steps.length
      : lab19ActivitySteps(lab19Jobs).steps.length),
    onStep: (i) => lab19Render(i),
    onReset: () => lab19Render(),
  });
  $('lab19AmountNum').value = lab19Amount;
  document.querySelectorAll('#lab19Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab19Mode = b.dataset.mode; lab19Changed(); });
  });
  bindLabNum($('lab19AmountNum'), { min: 1, max: 99, get: () => lab19Amount, set: (v) => { lab19Amount = v; lab19Changed(); } });
  $('lab19AddDenom').addEventListener('click', () => {
    if (lab19Denoms.length < 6) {
      let cand = 2;
      while (lab19Denoms.indexOf(cand) !== -1) cand++;
      lab19Denoms.push(cand);
      lab19Changed();
    }
  });
  const coinPreset = (denoms, amount) => () => {
    lab19Denoms = denoms.slice(); lab19Amount = amount; lab19Mode = 'coin';
    $('lab19AmountNum').value = amount; lab19Changed();
  };
  $('lab19PresetSample').addEventListener('click', coinPreset([50, 20, 10, 5, 1], 87));
  $('lab19PresetCounter').addEventListener('click', coinPreset([1, 3, 4], 6));
  $('lab19Preset25').addEventListener('click', coinPreset([25, 10, 5, 1], 30));
  $('lab19AddJob').addEventListener('click', () => {
    if (lab19Jobs.length < 7) { lab19Jobs.push([9, 11]); lab19Changed(); }
  });
  $('lab19PresetJobs').addEventListener('click', () => {
    lab19Jobs = [[1, 4], [3, 5], [0, 6], [5, 7], [8, 9], [5, 9]]; lab19Changed();
  });
  $('lab19PresetTrap').addEventListener('click', () => {
    lab19Jobs = [[1, 10], [2, 3], [3, 4]]; lab19Changed();
  });
  lab19Render();
}

/* ================= Bài 20: đệ quy + quay lui hoán vị ================= */
let lab20N = 3;
let lab20Stepper = null;

function lab20LabHtml() {
  return `
    <div id="sec-lab20">
      <h3>Thử thay đổi tham số</h3>
      <p>Đổi <code>n</code> rồi chạy từng bước để xem
         <b>thử → đệ quy → hoàn tác</b> diễn ra thế nào ở từng nhánh, hoặc bấm Hiện đáp án để xem đủ các hoán vị ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm quay lui liệt kê hoán vị">
        <div class="l15-lab-top">
          <div class="l15-badge">20</div>
          <div>
            <h4>Quay lui liệt kê mọi hoán vị của 1..n</h4>
            <p>Xây dãy từng vị trí một, mỗi số dùng một lần nhờ mảng <code>used[]</code>: <b>thử</b> một số chưa dùng,
               <b>đệ quy</b> đi tiếp, rồi <b>hoàn tác</b> (rút số ra, bỏ đánh dấu) để thử số khác.
               Đủ <code>n</code> số là trường hợp cơ sở — in ra một hoán vị. Lab giới hạn <code>n ≤ 4</code>
               (4! = 24 hoán vị) để cây vừa màn hình; bài giảng đã cảnh báo <code>n = 12</code> là gần 479 triệu trường hợp.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab20Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <label for="lab20NNum">n =</label>
          <input type="number" id="lab20NNum" value="3" min="2" max="4" step="1" aria-label="Giá trị n">
          <input type="range" id="lab20NRange" value="3" min="2" max="4" step="1" aria-label="Kéo để đổi n">
          <span class="labx-formula" id="lab20Formula"></span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Dãy đang xây <span class="l15-hint">— ô trống là vị trí chưa chọn; used[i] = 1 nghĩa là số i đang nằm trong dãy</span></div>
          <div class="l15-arr labz-arr" id="lab20Path"></div>
          <div class="labz-chips" id="lab20Used"></div>
          <div class="l15-arr-label labz-rowlabel">Cây thử-quay lui <span class="l15-hint">— mỗi nút là một dãy đang xây dở; cam đỏ là nhánh đang thử, xanh đậm là hoán vị đã sinh, mờ là nhánh đã quay lui xong</span></div>
          <div class="labz-tree" id="lab20Tree"></div>
          <div class="labz-chips" id="lab20Results"></div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab20Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab20Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab20Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab20Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab20Info"></span>
        </div>
        <div class="labx-result" id="lab20Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Với <code>n = 3</code>, chạy tới khi sinh ra hoán vị <code>[1, 3, 2]</code>: trước đó Thầy đã hoàn tác những số nào, theo thứ tự nào?</li>
          <li>Đặt <code>n = 4</code>: đoán trước số hoán vị và số bước thử-quay lui sẽ tăng thế nào so với <code>n = 3</code>, rồi kiểm chứng. Vì sao <code>n = 12</code> lại chạy không xong?</li>
          <li>Nếu quên dòng hoàn tác <code>used[i] = 0</code> thì chương trình in ra mấy hoán vị với <code>n = 3</code>? Chạy từng bước và chỉ ra nhánh đầu tiên bị mất lựa chọn.</li>
        </ol>
      </section>
    </div>`;
}

function lab20TreeNodes(n) {
  /* Mọi dãy con không trùng lặp, liệt kê theo thứ tự DFS của quay lui. */
  const nodes = [];
  const path = [];
  const used = new Array(n + 1).fill(false);
  (function dfs() {
    for (let i = 1; i <= n; i++) {
      if (used[i]) continue;
      used[i] = true;
      path.push(i);
      nodes.push(path.slice());
      dfs();
      path.pop();
      used[i] = false;
    }
  })();
  return nodes;
}
function lab20Render(stepPos) {
  const run = lab20PermSteps(lab20N);
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  $('lab20Formula').textContent = stepping
    ? 'số hoán vị = ' + lab20N + '! = ' + run.fact + ' — độ phức tạp O(n!)'
    : 'số hoán vị = n! — độ phức tạp O(n!)';
  const pathShown = stepping ? step.path : [];
  const pathCells = [];
  for (let i = 0; i < lab20N; i++) {
    pathCells.push({
      label: 'vị trí ' + (i + 1),
      value: i < pathShown.length ? pathShown[i] : '·',
      cls: i < pathShown.length
        ? (stepping && i === pathShown.length - 1 && step.type === 'try' ? 'is-current' : 'is-seg')
        : 'is-pending',
      tag: stepping && step.type === 'result' && i === lab20N - 1 ? 'đủ n số!' : '',
    });
  }
  $('lab20Path').innerHTML = labzRowHtml(pathCells);
  const usedShown = stepping ? step.used : new Array(lab20N + 1).fill(false);
  let usedHtml = '<span class="labz-chips-label">used[]:</span>';
  for (let i = 1; i <= lab20N; i++) {
    usedHtml += '<span class="laby-chip' + (usedShown[i] ? ' is-top' : '') + '">used[' + i + '] = ' + (usedShown[i] ? 1 : 0) + '</span>';
  }
  $('lab20Used').innerHTML = usedHtml;
  const visitedSet = new Set(stepping ? step.visited : []);
  const finishedSet = new Set(stepping ? step.finished : []);
  const resultKeys = new Set((stepping ? step.results : []).map((r) => r.join('-')));
  const currentKey = pathShown.join('-');
  /* Cây hiện dần: chỉ vẽ nút đã thăm tới bước hiện tại; bước 0 chưa vẽ nút nào
     (vẽ cả cây ngay từ đầu là lộ luôn mọi hoán vị ở lá). */
  const nodeShown = (key) => stepping && (visitedSet.has(key) || finishedSet.has(key) ||
    resultKeys.has(key) || key === currentKey ||
    (currentKey && currentKey.indexOf(key + '-') === 0) ||
    (step.type === 'back' && key === pathShown.concat(step.val).join('-')));
  $('lab20Tree').innerHTML = stepping
    ? lab20TreeNodes(lab20N).filter((node) => nodeShown(node.join('-'))).map((node) => {
    const key = node.join('-');
    let cls = 'labz-tnode';
    let state = '';
    if (key === currentKey && step.type !== 'back') {
      cls += step.type === 'result' ? ' is-result is-current-node' : ' is-current-node';
      state = step.type === 'result' ? '✓ vừa sinh' : 'đang thử';
    } else if (step.type === 'back' && key === pathShown.concat(step.val).join('-')) {
      cls += ' is-backtrack'; state = '↩ vừa hoàn tác';
    } else if (currentKey && currentKey.indexOf(key + '-') === 0) {
      cls += ' is-onpath'; state = 'trên đường đi';
    } else if (resultKeys.has(key)) {
      cls += ' is-result'; state = 'hoán vị';
    } else if (finishedSet.has(key)) {
      cls += ' is-finished'; state = 'đã quay lui';
    } else if (visitedSet.has(key)) {
      cls += ' is-onpath';
    }
    return '<div class="' + cls + '" style="margin-left:' + ((node.length - 1) * 26) + 'px">' +
      '<span class="labz-tnode-box">[' + node.join(', ') + ']</span>' +
      (state ? '<span class="labz-tnode-state">' + state + '</span>' : '') + '</div>';
  }).join('') : '<span class="laby-chips-empty">(cây quay lui sẽ hiện dần theo từng bước — bấm Chạy từng bước)</span>';
  const resultsShown = stepping ? step.results : [];
  $('lab20Results').innerHTML = '<span class="labz-chips-label">Hoán vị đã sinh' + (stepping ? ' (' + resultsShown.length + ' / ' + run.fact + ')' : '') + ':</span>' +
    (resultsShown.length
      ? resultsShown.map((r) => '<span class="laby-chip">' + r.join(' ') + '</span>').join('')
      : '<span class="laby-chips-empty">(chưa sinh hoán vị nào)</span>');
  const bubble = $('lab20Bubble');
  const result = $('lab20Result');
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (step.type === 'try') {
      bubble.innerHTML = '<b>Thử:</b> vị trí ' + step.path.length + ' chọn số <code>' + step.val + '</code> (chưa dùng) — đặt <code>used[' + step.val +
        '] = 1</code>, dãy thành <code>[' + step.path.join(', ') + ']</code>, rồi đệ quy đi tiếp xây vị trí sau.';
    } else if (step.type === 'result') {
      bubble.innerHTML = '<b>Trường hợp cơ sở:</b> dãy đã đủ ' + lab20N + ' số <code>[' + step.path.join(', ') +
        ']</code> — in ra hoán vị thứ <b>' + step.results.length + '</b> rồi quay lui thử nhánh khác. Không có điểm dừng này, đệ quy sẽ gọi mãi tới tràn ngăn xếp.';
    } else {
      bubble.innerHTML = '<b>Hoàn tác:</b> rút số <code>' + step.val + '</code> khỏi dãy, đặt lại <code>used[' + step.val +
        '] = 0</code> để các nhánh sau còn dùng được số này. Dãy còn <code>[' + (step.path.join(', ') || 'rỗng') +
        ']</code>. Quên hoàn tác là lỗi dễ gặp nhất: nhánh sau tưởng số đã dùng hết và mất lựa chọn.';
    }
    bubble.innerHTML += lastStep
      ? ' <b>Quay lui về dãy rỗng — liệt kê đủ ' + run.fact + ' hoán vị, đúng ' + lab20N + '! = ' + run.fact + '!</b>' : '';
    $('lab20Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      ' (' + (step.type === 'try' ? 'thử ' + step.val : step.type === 'result' ? 'sinh hoán vị' : 'hoàn tác ' + step.val) + ')';
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> ' + run.fact + ' hoán vị của 1..' + lab20N + ': ' + run.results.map((r) => '[' + r.join(', ') + ']').join(' ') + '.'
      : 'Đã sinh <b>' + step.results.length + ' / ' + run.fact + ' hoán vị</b>, dãy đang xây <code>[' + (step.path.join(', ') || 'rỗng') + ']</code> — bấm <b>Bước tiếp</b>.';
  } else {
    bubble.innerHTML = 'Nhiệm vụ: dùng quay lui liệt kê mọi hoán vị của <code>1..' + lab20N + '</code> — tại mỗi vị trí thử mọi số chưa dùng, đủ ' + lab20N + ' số thì sinh một hoán vị, rồi hoàn tác để thử nhánh khác. ' +
      'Bấm <b>Chạy từng bước</b> để đi theo từng nhánh của cây, hoặc <b>Hiện đáp án</b> để xem đủ các hoán vị ngay.';
    $('lab20Info').textContent = 'Bước 0 / ' + run.steps.length;
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab20SetN(v, fromSlider) {
  lab20N = v;
  if (!fromSlider) $('lab20NRange').value = v;
  if (fromSlider) $('lab20NNum').value = v;
  if (lab20Stepper) lab20Stepper.reset();
  lab20Render();
}
function lab20Destroy() {
  if (lab20Stepper) { lab20Stepper.destroy(); lab20Stepper = null; }
}
function lab20Init() {
  if (!$('lab20Tree')) return;
  lab20Destroy();
  lab20Stepper = makeLabStepper({
    btn: $('lab20Step'), backBtn: $('lab20Back'), resetBtn: $('lab20Reset'), revealBtn: $('lab20Reveal'),
    total: () => lab20PermSteps(lab20N).steps.length,
    onStep: (i) => lab20Render(i),
    onReset: () => lab20Render(),
  });
  $('lab20NNum').value = lab20N;
  $('lab20NRange').value = lab20N;
  bindLabNum($('lab20NNum'), { min: 2, max: 4, get: () => lab20N, set: (v) => lab20SetN(v, false) });
  $('lab20NRange').addEventListener('input', function () { lab20SetN(parseInt(this.value, 10), true); });
  lab20Render();
}


/* ================= Lab đợt 2 nhóm 2: Bài 24 / 25 / 26 / 30 =================
   Cùng mẫu đợt 1 + đợt 2 nhóm 1: sửa tham số cập nhật ngay khi gõ không
   mất focus (ô đang gõ không bị vẽ lại), Chạy từng bước / Bước tiếp /
   Quay lại / Làm lại qua makeLabStepper, bong bóng Thầy giải thích từng
   trạng thái, tông 6 màu trường qua biến CSS sẵn có, không CDN. */

/* ================= Bài 24: knapsack 0/1 ================= */
let lab24Items = [[2, 3], [3, 4], [4, 5]];
let lab24W = 5;
let lab24Stepper = null;

function lab24LabHtml() {
  return `
    <div id="sec-lab24">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa trọng lượng, giá trị từng món và sức chứa <code>W</code> rồi chạy từng bước để xem từng ô so hai lựa chọn <b>lấy / không lấy</b> rồi truy vết món đã chọn, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm knapsack 0/1">
        <div class="l15-lab-top">
          <div class="l15-badge">24</div>
          <div>
            <h4>Ba lô 0/1: mỗi món lấy hoặc không lấy, không lấy hai lần</h4>
            <p><code>dp[i][w]</code> là giá trị lớn nhất khi xét <code>i</code> món đầu với sức chứa <code>w</code>:
               <code>dp[i][w] = max(dp[i-1][w], dp[i-1][w-wi] + vi)</code> nếu món <code>i</code> vừa.
               Bảng hai chiều ở đây để nhìn rõ hai lựa chọn; mã mẫu nén thành một chiều và duyệt sức chứa
               <b>giảm dần</b> để một món không bị dùng hai lần.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab24Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <label for="lab24WNum">Sức chứa W =</label>
          <input type="number" id="lab24WNum" value="5" min="1" max="10" step="1" aria-label="Sức chứa ba lô W">
          <span class="labx-formula">dp[i][w] = max(không lấy, lấy) — O(n·W)</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Các món <span class="l15-hint">— sửa nặng / giá trị ngay trong ô, dấu × để bớt món; món được chọn tô xanh đậm</span></div>
          <div class="labz-jobs" id="lab24Items"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab24Add" type="button">+ Thêm món</button>
            <button class="l15-tool" id="lab24Rand" type="button">🎲 Món ngẫu nhiên</button>
            <button class="l15-tool" id="lab24PresetSample" type="button">Mẫu bài giảng: (2,3) (3,4) (4,5), W = 5</button>
            <button class="l15-tool" id="lab24PresetLight" type="button">Mẫu: hai món nhẹ thắng một món nặng</button>
          </div>
          <div class="l15-arr-label labz-rowlabel">Bảng dp <span class="l15-hint">— hàng là số món đã xét, cột là sức chứa; ô cam đỏ đang điền, hai ô viền đứt là hai lựa chọn, đường xanh đậm là truy vết</span></div>
          <div class="labw-table-wrap" id="lab24Table"></div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab24Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab24Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab24Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab24Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab24Info"></span>
        </div>
        <div class="labx-result" id="lab24Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu bài giảng, tăng <code>W</code> lên 7 rồi 9: đáp án đổi thành mấy, lấy những món nào? Vì sao <code>W = 6</code> vẫn chỉ được 7?</li>
          <li>Ở mẫu <b>hai món nhẹ</b>, món nặng nhất cũng giá cao nhất mà đáp án tối ưu lại không lấy nó. Tham lam lấy món giá cao nhất trước sai ở đâu?</li>
          <li>Thêm một món nặng hơn cả <code>W</code>: hàng của món đó trong bảng <code>dp</code> trông thế nào, và vì sao trong mã một chiều vòng lặp <code>for (cap = W; cap &gt;= w[i]; cap--)</code> tự bỏ qua món này?</li>
        </ol>
      </section>
    </div>`;
}

function lab24RenderItems(run, chosenShown, keepItems) {
  const box = $('lab24Items');
  if (keepItems) {
    box.querySelectorAll('.labz-job-edit').forEach((row, i) => {
      row.classList.toggle('labw-item-chosen', chosenShown.indexOf(i + 1) !== -1);
    });
    return;
  }
  box.innerHTML = '';
  lab24Items.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'labz-job-edit' + (chosenShown.indexOf(i + 1) !== -1 ? ' labw-item-chosen' : '');
    row.innerHTML =
      '<span class="labz-job-name">Món ' + (i + 1) + '</span>' +
      '<label>nặng <input type="number" value="' + item[0] + '" min="1" max="10" aria-label="Trọng lượng món ' + (i + 1) + '"></label>' +
      '<label>giá trị <input type="number" value="' + item[1] + '" min="1" max="20" aria-label="Giá trị món ' + (i + 1) + '"></label>' +
      '<button type="button" class="l15-xoa" aria-label="Bớt món ' + (i + 1) + '" title="Bớt món này">×</button>';
    const inputs = row.querySelectorAll('input');
    inputs.forEach((input, k) => {
      const lo = 1;
      const hi = k === 0 ? 10 : 20;
      input.addEventListener('input', () => {
        const raw = input.value.trim();
        if (!/^-?\d+$/.test(raw)) return; /* đang gõ dở: giữ cũ */
        const v = parseInt(raw, 10);
        if (v < lo || v > hi) return;
        lab24Items[i][k] = v;
        lab24Changed(true);
      });
      input.addEventListener('change', () => {
        let v = parseInt(input.value, 10);
        if (isNaN(v)) v = lab24Items[i][k];
        lab24Items[i][k] = Math.max(lo, Math.min(hi, v));
        lab24Changed(false);
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    });
    row.querySelector('.l15-xoa').addEventListener('click', () => {
      if (lab24Items.length > 1) { lab24Items.splice(i, 1); lab24Changed(false); }
    });
    box.appendChild(row);
  });
}

function lab24Render(stepPos, opts) {
  const run = lab24KnapsackSteps(lab24Items, lab24W);
  const n = lab24Items.length;
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  const fillSteps = 1 + n * (lab24W + 1); /* bước init + điền ô; sau đó là truy vết */
  const inTrace = stepping && stepPos >= fillSteps;
  /* Bước 0: chưa chọn món nào, chưa có đường truy vết. */
  const chosenShown = stepping && inTrace ? step.chosenSoFar : [];
  lab24RenderItems(run, chosenShown, !!(opts && opts.keepItems));

  const traceSet = new Set((stepping && inTrace ? step.traceShown : []).map((c) => c[0] + ',' + c[1]));
  let html = '<table class="labw-table" aria-label="Bảng dp knapsack"><thead><tr><th>dp[i][w]</th>';
  for (let cap = 0; cap <= lab24W; cap++) html += '<th>w=' + cap + '</th>';
  html += '</tr></thead><tbody>';
  for (let i = 0; i <= n; i++) {
    html += '<tr><th>' + (i === 0 ? '0 món' : 'Món ' + i + ' (' + lab24Items[i - 1][0] + ',' + lab24Items[i - 1][1] + ')') + '</th>';
    for (let cap = 0; cap <= lab24W; cap++) {
      /* Bước 0: mọi ô đều '?' kể cả hàng 0 (hàng 0 là bước khởi tạo). */
      const shown = stepping && (i === 0 ||
        (1 + (i - 1) * (lab24W + 1) + cap) <= stepPos);
      let cls = '';
      if (!shown) cls = 'is-pending';
      else if (stepping && step.type === 'cell' && step.i === i && step.cap === cap) cls = 'is-current';
      else if (stepping && step.type === 'cell' && i === step.i - 1 &&
        (cap === step.cap || (step.take !== null && cap === step.cap - step.wi))) cls = 'is-src';
      else if (stepping && step.type === 'trace' && i === step.i && cap === step.capBefore) cls = 'is-current';
      else if (traceSet.has(i + ',' + cap)) cls = 'is-trace';
      if (stepping && stepPos >= fillSteps - 1 && i === n && cap === lab24W) cls += ' is-final';
      html += '<td class="' + cls + '">' + (shown ? run.dp[i][cap] : '?') + '</td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  $('lab24Table').innerHTML = html;

  const bubble = $('lab24Bubble');
  const result = $('lab24Result');
  const chosenText = run.chosen.length
    ? 'lấy ' + run.chosen.map((i) => 'món ' + i + ' (nặng ' + lab24Items[i - 1][0] +
      ', giá trị ' + lab24Items[i - 1][1] + ')').join(' + ')
    : 'không lấy món nào';
  const finalText = '<b>Đáp án:</b> giá trị lớn nhất là <b>' + run.best + '</b> — ' + chosenText +
    '; tổng nặng <b>' + run.totalW + ' / ' + lab24W + '</b>, tổng giá trị <b>' + run.totalV + '</b>.';
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (step.type === 'init') {
      bubble.innerHTML = 'Chưa xét món nào thì giá trị bằng <code>0</code> ở mọi sức chứa: hàng <code>dp[0][w] = 0</code>. ' +
        'Từ đây xét từng món một, mỗi ô chỉ cần hàng ngay phía trên — đó là lý do mã mẫu nén được thành một chiều.';
      result.innerHTML = 'Hàng khởi tạo xong — bấm <b>Bước tiếp</b> để điền ô đầu tiên của món 1.';
    } else if (step.type === 'cell') {
      const takeText = step.take === null
        ? 'Lấy món ' + step.i + ' thì <b>không vừa</b>: món nặng <code>' + step.wi + '</code> &gt; sức chứa <code>' + step.cap + '</code>.'
        : 'Lấy món ' + step.i + ' được <code>dp[' + (step.i - 1) + '][' + (step.cap - step.wi) + '] + ' + step.vi +
          ' = ' + (step.take - step.vi) + ' + ' + step.vi + ' = ' + step.take + '</code>.';
      const why = step.choice === 'take'
        ? 'Lấy <b>lớn hơn</b> nên chọn lấy: <code>dp[' + step.i + '][' + step.cap + '] = ' + step.value + '</code>.'
        : (step.choice === 'tie'
          ? 'Hai lựa chọn <b>bằng nhau</b> nên giữ không lấy cũng tối ưu: <code>dp[' + step.i + '][' + step.cap + '] = ' + step.value + '</code>.'
          : 'Không lấy <b>lớn hơn hoặc bằng</b> nên giữ nguyên: <code>dp[' + step.i + '][' + step.cap + '] = ' + step.value + '</code>.');
      bubble.innerHTML = 'Điền <code>dp[' + step.i + '][' + step.cap + ']</code> (xét ' + step.i + ' món đầu, sức chứa ' + step.cap + '). ' +
        'Không lấy món ' + step.i + ' được <code>dp[' + (step.i - 1) + '][' + step.cap + '] = ' + step.skip + '</code>. ' +
        takeText + ' ' + why;
      result.innerHTML = 'Đã điền tới <code>dp[' + step.i + '][' + step.cap + '] = ' + step.value + '</code>' +
        (stepPos === fillSteps - 1 ? ' — bảng đầy, bước sau Thầy <b>truy vết</b> món đã chọn từ ô cuối.' : ' — bấm <b>Bước tiếp</b>.');
    } else {
      bubble.innerHTML = 'Truy vết tại <code>dp[' + step.i + '][' + step.capBefore + '] = ' + step.value + '</code>: so với ô ngay trên ' +
        '<code>dp[' + (step.i - 1) + '][' + step.capBefore + '] = ' + step.above + '</code>. ' +
        (step.take
          ? 'Hai ô <b>khác nhau</b> nên món ' + step.i + ' (nặng ' + step.wi + ', giá trị ' + step.vi + ') <b>đã được lấy</b>; ' +
            'sức chứa còn lại <code>' + step.capBefore + ' − ' + step.wi + ' = ' + step.capAfter + '</code>, đi tiếp lên hàng trên.'
          : 'Hai ô <b>bằng nhau</b> nên món ' + step.i + ' <b>không được lấy</b> trong cách tối ưu này; giữ nguyên sức chứa ' +
            step.capAfter + ' và đi lên hàng trên.') +
        (lastStep ? ' <b>Truy vết xong!</b>' : '');
      result.innerHTML = lastStep ? finalText
        : 'Đã xác định lấy: <b>' + (step.chosenSoFar.length ? step.chosenSoFar.map((i) => 'món ' + i).join(', ') : '(chưa món nào)') + '</b>.';
    }
    $('lab24Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      (step.type === 'init' ? ' (khởi tạo hàng 0)'
        : step.type === 'cell' ? ' (điền dp[' + step.i + '][' + step.cap + '])'
          : ' (truy vết món ' + step.i + ')');
  } else {
    $('lab24Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: với sức chứa <code>W = ' + lab24W + '</code>, chọn các món sao cho tổng nặng không quá W mà tổng giá trị lớn nhất. ' +
      'Bảng <code>dp[i][w]</code> sẽ điền từng ô: mỗi ô so sánh lấy món i với không lấy. ' +
      'Bấm <b>Chạy từng bước</b> để điền từng ô rồi truy vết món đã chọn, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab24Changed(keepItems) {
  if (lab24Stepper) lab24Stepper.reset();
  lab24Render(undefined, { keepItems: !!keepItems });
}
function lab24Destroy() {
  if (lab24Stepper) { lab24Stepper.destroy(); lab24Stepper = null; }
}
function lab24Init() {
  if (!$('lab24Table')) return;
  lab24Destroy();
  lab24Stepper = makeLabStepper({
    btn: $('lab24Step'), backBtn: $('lab24Back'), resetBtn: $('lab24Reset'), revealBtn: $('lab24Reveal'),
    total: () => lab24KnapsackSteps(lab24Items, lab24W).steps.length,
    onStep: (i) => lab24Render(i),
    onReset: () => lab24Render(),
  });
  $('lab24WNum').value = lab24W;
  bindLabNum($('lab24WNum'), {
    min: 1, max: 10, get: () => lab24W,
    set: (v) => { lab24W = v; lab24Changed(false); },
  });
  $('lab24Add').addEventListener('click', () => {
    if (lab24Items.length < 6) {
      lab24Items.push([1 + Math.floor(Math.random() * 5), 1 + Math.floor(Math.random() * 9)]);
      lab24Changed(false);
    }
  });
  $('lab24Rand').addEventListener('click', () => {
    lab24Items = Array.from({ length: 4 }, () => [
      1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 12)]);
    lab24W = 8;
    $('lab24WNum').value = lab24W;
    lab24Changed(false);
  });
  $('lab24PresetSample').addEventListener('click', () => {
    lab24Items = [[2, 3], [3, 4], [4, 5]]; lab24W = 5;
    $('lab24WNum').value = lab24W; lab24Changed(false);
  });
  $('lab24PresetLight').addEventListener('click', () => {
    lab24Items = [[4, 9], [3, 7], [3, 7]]; lab24W = 6;
    $('lab24WNum').value = lab24W; lab24Changed(false);
  });
  lab24Render();
}

/* ================= Bài 25: LIS ================= */
let lab25Arr = [10, 9, 2, 5, 3, 7];
let lab25Mode = 'dp';
let lab25Stepper = null;

function lab25LabHtml() {
  return `
    <div id="sec-lab25">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa từng ô của mảng rồi chạy từng bước theo
         cách <code>dp[i]</code> <code>O(n²)</code> hay cách nhanh mảng <code>d</code> + <code>lower_bound</code> <code>O(n log n)</code> của bài giảng, hoặc bấm Hiện đáp án để xem độ dài LIS ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm dãy con tăng dài nhất">
        <div class="l15-lab-top">
          <div class="l15-badge">25</div>
          <div>
            <h4>Dãy con tăng dài nhất: giữ thứ tự, được bỏ qua số ở giữa</h4>
            <p><code>dp[i]</code> là độ dài dãy tăng dài nhất <b>kết thúc đúng tại i</b>:
               <code>dp[i] = 1 + max{dp[j] : j &lt; i, a[j] &lt; a[i]}</code> (tăng nghiêm ngặt).
               Cách nhanh giữ mảng <code>d</code> với <code>d[k]</code> là số kết thúc nhỏ nhất của dãy tăng dài <code>k+1</code>;
               <code>d</code> cho đúng độ dài nhưng <b>chưa chắc là một dãy con thật</b>, nên dãy tô xanh đậm luôn lấy từ truy vết <code>dp</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab25Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Cách tính:</span>
          <div class="laby-seg" id="lab25Modes" role="group" aria-label="Chọn cách dp hay mảng d">
            <button type="button" data-mode="dp">dp[i] — O(n²)</button>
            <button type="button" data-mode="d">Mảng d + lower_bound — O(n log n)</button>
          </div>
          <span class="labx-formula" id="lab25Formula"></span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Mảng a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử; một LIS thật tô xanh đậm</span></div>
          <div class="l15-arr labz-arr" id="lab25Arr"></div>
          <div class="l15-arr-label labz-rowlabel" id="lab25Row2Label"></div>
          <div class="l15-arr labz-arr" id="lab25Row2"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab25Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab25Rand" type="button">🎲 Mảng ngẫu nhiên</button>
            <button class="l15-tool" id="lab25PresetSample" type="button">Mẫu bài giảng: [10, 9, 2, 5, 3, 7]</button>
            <button class="l15-tool" id="lab25PresetTrap" type="button">Mẫu: d không phải dãy con [2, 3, 1]</button>
            <button class="l15-tool" id="lab25PresetDup" type="button">Mẫu số trùng: [1, 2, 2, 3]</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab25Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab25Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab25Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab25Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab25Info"></span>
        </div>
        <div class="labx-result" id="lab25Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu <b>d không phải dãy con</b> [2, 3, 1], chạy cách mảng <code>d</code>: <code>d</code> cuối cùng là gì, vì sao nó không phải dãy con của mảng gốc mà độ dài vẫn đúng?</li>
          <li>Ở mẫu số trùng [1, 2, 2, 3], LIS tăng nghiêm ngặt dài mấy? Nếu đề cho phép bằng nhau (dãy không giảm) thì đáp án mấy, và phải đổi <code>lower_bound</code> thành gì?</li>
          <li>Tạo một mảng giảm dần hoàn toàn: <code>dp[i]</code> và mảng <code>d</code> trông thế nào, độ dài LIS bằng mấy?</li>
        </ol>
      </section>
    </div>`;
}

function lab25Render(stepPos, opts) {
  const run = lab25LisSteps(lab25Arr, lab25Mode);
  const n = lab25Arr.length;
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  const isD = lab25Mode === 'd';
  const lastStep = stepping && stepPos === run.steps.length - 1;
  labzSegSync('lab25Modes', 'mode', lab25Mode);
  $('lab25Formula').textContent = isD
    ? 'pos = lower_bound(d, x); thay d[pos] = x hoặc thêm vào cuối'
    : 'dp[i] = 1 + max{dp[j] : j < i, a[j] < a[i]}';
  $('lab25Row2Label').innerHTML = isD
    ? 'Mảng d <span class="l15-hint">— d[k] là số kết thúc nhỏ nhất của dãy tăng dài k+1; độ dài d là đáp án</span>'
    : 'Bảng dp <span class="l15-hint">— dp[i] là độ dài dãy tăng dài nhất kết thúc đúng tại a[i]</span>';

  labzRenderEditable($('lab25Arr'), lab25Arr, {
    min: -99, max: 99, disabled: stepping, keepArr: !!(opts && opts.keepArr),
    cell: (i) => {
      let cls = '';
      let tag = '';
      if (stepping && step.i === i) { cls = 'is-current'; tag = isD ? 'x đang xét' : 'đang tính dp'; }
      else if (stepping && !isD && step.bestJ === i) { cls = 'labw-cell-chosen'; tag = 'nối sau đây'; }
      else if (stepping && !isD && step.candidates.indexOf(i) !== -1) { cls = 'is-seg'; tag = 'nối được'; }
      else if (lastStep && run.seqIdx.indexOf(i) !== -1) { cls = 'labw-cell-chosen'; tag = 'trong LIS'; }
      return { label: 'a[' + i + ']', aria: 'Phần tử a[' + i + ']', cls, tag };
    },
    onChange: (keep) => { if (lab25Stepper) lab25Stepper.reset(); lab25Render(undefined, { keepArr: keep }); },
    onRemove: (i) => { if (lab25Arr.length > 2) { lab25Arr.splice(i, 1); lab25Changed(); } },
  });

  if (!isD) {
    /* Bước 0: chưa tính dp ô nào. */
    const shown = stepping ? step.i : -1;
    $('lab25Row2').innerHTML = labzRowHtml(lab25Arr.map((v, i) => ({
      label: 'dp[' + i + ']',
      value: i <= shown ? run.dp[i] : '?',
      cls: i > shown ? 'is-pending'
        : (stepping && i === step.i ? 'is-current'
          : (lastStep && run.seqIdx.indexOf(i) !== -1 ? 'is-done' : '')),
      tag: stepping && i === step.i ? 'vừa tính' : '',
    })));
  } else {
    const dShown = stepping ? step.dAfter : [];
    $('lab25Row2').innerHTML = dShown.length
      ? labzRowHtml(dShown.map((v, k) => ({
        label: 'd[' + k + ']', value: v,
        cls: stepping && k === step.pos ? 'is-current' : '',
        tag: stepping && k === step.pos ? (step.replaced === null ? 'thêm cuối' : 'vừa thay') : 'dài ' + (k + 1),
      })))
      : '<span class="laby-chips-empty">(d đang rỗng)</span>';
  }

  const bubble = $('lab25Bubble');
  const result = $('lab25Result');
  const finalText = '<b>Đáp án:</b> độ dài LIS là <b>' + run.length + '</b>, một dãy đạt độ dài đó là <b>[' +
    run.seq.join(', ') + ']</b> (tô xanh đậm trên mảng gốc)' +
    (isD ? '; mảng <code>d</code> cuối cùng là [' + run.dFinal.join(', ') + '] — độ dài ' + run.dFinal.length +
      ' khớp đáp án, nhưng bản thân <code>d</code> chưa chắc là dãy con thật.' : '.');
  if (stepping) {
    if (!isD) {
      const candText = step.candidates.length
        ? 'Nối được sau ' + step.candidates.map((j) => '<code>a[' + j + ']=' + lab25Arr[j] + '</code> (dp=' + run.dp[j] + ')').join(', ') +
          '; tốt nhất là nối sau <code>a[' + step.bestJ + ']=' + lab25Arr[step.bestJ] + '</code> nên <code>dp[' + step.i + '] = ' +
          run.dp[step.bestJ] + ' + 1 = ' + run.dp[step.i] + '</code>.'
        : 'Không có <code>j &lt; ' + step.i + '</code> nào với <code>a[j] &lt; ' + lab25Arr[step.i] + '</code>, nên dãy kết thúc tại đây chỉ gồm mình nó: <code>dp[' + step.i + '] = 1</code>.';
      bubble.innerHTML = 'Tính <code>dp[' + step.i + ']</code> cho <code>a[' + step.i + '] = ' + lab25Arr[step.i] + '</code>: nhìn lại mọi vị trí trước. ' +
        candText + (lastStep ? ' <b>Xong!</b> Đáp án là <code>max dp[i] = ' + run.length + '</code>, truy vết ngược theo vị trí đã nối cho dãy [' + run.seq.join(', ') + '].' : '');
      result.innerHTML = lastStep ? finalText
        : 'Đã tính tới <code>dp[' + step.i + '] = ' + run.dp[step.i] + '</code>; độ dài tốt nhất tới đây là <b>' +
          Math.max.apply(null, run.dp.slice(0, step.i + 1)) + '</b>.';
    } else {
      bubble.innerHTML = 'Xét <code>x = a[' + step.i + '] = ' + step.x + '</code>: <code>lower_bound</code> tìm vị trí đầu tiên trong <code>d</code> lớn hơn hoặc bằng <code>' + step.x + '</code>. ' +
        (step.replaced === null
          ? '<code>' + step.x + '</code> lớn hơn mọi số trong <code>d</code> nên <b>thêm vào cuối</b>: dãy tăng dài nhất dài thêm một, <code>d = [' + step.dAfter.join(', ') + ']</code>.'
          : 'Vị trí đó là <code>d[' + step.pos + '] = ' + step.replaced + '</code>, <b>thay bằng ' + step.x + '</b>: số kết thúc nhỏ hơn thì dễ nối tiếp hơn, <code>d = [' + step.dAfter.join(', ') + ']</code>.') +
        (lastStep ? ' <b>Xong!</b> Độ dài <code>d</code> là ' + run.dFinal.length + ', đúng độ dài LIS. Nhớ: <code>d</code> chưa chắc là dãy con thật — dãy tô xanh đậm [' + run.seq.join(', ') + '] mới là một LIS thật (truy vết từ <code>dp</code>).' : '');
      result.innerHTML = lastStep ? finalText
        : 'Sau khi xét <code>x = ' + step.x + '</code>: <code>d = [' + step.dAfter.join(', ') + ']</code>, độ dài hiện tại <b>' + step.dAfter.length + '</b>.';
    }
    $('lab25Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      ' (' + (isD ? 'xét x = a[' + step.i + ']' : 'tính dp[' + step.i + ']') + ')';
  } else {
    $('lab25Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: tìm dãy con tăng dài nhất (LIS) của dãy [' + lab25Arr.join(', ') + '] ' +
      (isD
        ? 'bằng mảng <code>d</code>: <code>d[k]</code> là số kết thúc nhỏ nhất của dãy tăng dài k+1, độ dài của <code>d</code> là đáp án. '
        : 'bằng bảng <code>dp</code>: <code>dp[i]</code> là độ dài dãy tăng dài nhất kết thúc đúng tại <code>a[i]</code>, đáp án là giá trị lớn nhất trong bảng. ') +
      'Theo em, LIS dài bao nhiêu? Bấm <b>Chạy từng bước</b> để tính từng ô, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab25Changed() {
  if (lab25Stepper) lab25Stepper.reset();
  lab25Render();
}
function lab25Destroy() {
  if (lab25Stepper) { lab25Stepper.destroy(); lab25Stepper = null; }
}
function lab25Init() {
  if (!$('lab25Arr')) return;
  lab25Destroy();
  lab25Stepper = makeLabStepper({
    btn: $('lab25Step'), backBtn: $('lab25Back'), resetBtn: $('lab25Reset'), revealBtn: $('lab25Reveal'),
    total: () => lab25LisSteps(lab25Arr, lab25Mode).steps.length,
    onStep: (i) => lab25Render(i),
    onReset: () => lab25Render(),
  });
  document.querySelectorAll('#lab25Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab25Mode = b.dataset.mode; lab25Changed(); });
  });
  $('lab25Add').addEventListener('click', () => {
    if (lab25Arr.length < 9) { lab25Arr.push(Math.floor(Math.random() * 15)); lab25Changed(); }
  });
  $('lab25Rand').addEventListener('click', () => {
    lab25Arr = Array.from({ length: 7 }, () => Math.floor(Math.random() * 16));
    lab25Changed();
  });
  $('lab25PresetSample').addEventListener('click', () => { lab25Arr = [10, 9, 2, 5, 3, 7]; lab25Changed(); });
  $('lab25PresetTrap').addEventListener('click', () => { lab25Arr = [2, 3, 1]; lab25Mode = 'd'; lab25Changed(); });
  $('lab25PresetDup').addEventListener('click', () => { lab25Arr = [1, 2, 2, 3]; lab25Changed(); });
  lab25Render();
}

/* ================= Bài 26: DP trên lưới ================= */
let lab26Rows = 3;
let lab26Cols = 3;
let lab26Blocked = [[false, false, false], [false, true, false], [false, false, false]];
let lab26Stepper = null;

function lab26LabHtml() {
  return `
    <div id="sec-lab26">
      <h3>Thử thay đổi tham số</h3>
      <p>Đổi kích thước lưới, bấm vào ô để đặt/gỡ chướng ngại rồi chạy từng bước
         để xem bảng điền theo hàng và truy vết một đường đi từ đích ngược về điểm bắt đầu, hoặc bấm Hiện đáp án để xem số đường ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm DP trên lưới">
        <div class="l15-lab-top">
          <div class="l15-badge">26</div>
          <div>
            <h4>Đếm đường trên lưới: mỗi ô bằng ô trên cộng ô trái</h4>
            <p>Chỉ đi <b>xuống</b> hoặc <b>sang phải</b> từ góc trên-trái tới góc dưới-phải.
               <code>dp[i][j]</code> là số đường tới ô <code>(i, j)</code>: bước cuối chỉ từ ô trên xuống hoặc ô trái sang nên
               <code>dp[i][j] = dp[i-1][j] + dp[i][j-1]</code>. Ô chặn có <code>dp = 0</code>, điền theo hàng tăng dần, cột tăng dần
               vì ô trên và ô trái phải được tính trước. Số đường tăng rất nhanh nên mã mẫu dùng <code>long long</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab26Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <label for="lab26RowsNum">Số hàng</label>
          <input type="number" id="lab26RowsNum" value="3" min="2" max="6" step="1" aria-label="Số hàng của lưới">
          <label for="lab26ColsNum">Số cột</label>
          <input type="number" id="lab26ColsNum" value="3" min="2" max="6" step="1" aria-label="Số cột của lưới">
          <span class="labx-formula">dp[i][j] = trên + trái; ô chặn = 0</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Lưới dp <span class="l15-hint">— bấm vào ô để đặt/gỡ chướng ngại (✕); đường đi truy vết tô xanh đậm</span></div>
          <div class="laby-grid-wrap"><div class="laby-grid labw-grid" id="lab26Grid"></div></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab26PresetSample" type="button">Mẫu bài giảng: 3×3 chặn ô giữa</button>
            <button class="l15-tool" id="lab26PresetEmpty" type="button">Mẫu: lưới trống 4×4</button>
            <button class="l15-tool" id="lab26PresetWall" type="button">Mẫu: tường chắn hết đường</button>
            <button class="l15-tool" id="lab26Rand" type="button">🎲 Chướng ngại ngẫu nhiên</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab26Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab26Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab26Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab26Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab26Info"></span>
        </div>
        <div class="labx-result" id="lab26Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở lưới trống 4×4 đáp án là 20 đường. Giải thích bằng cách chọn vị trí các bước xuống trong tổng số bước, rồi kiểm chứng lưới trống 3×3 cho 6 đường như bài giảng.</li>
          <li>Đặt chướng ngại ngay ô bắt đầu hoặc ô đích: đáp án thành mấy, vì sao? Đặt chướng ngại ở hàng đầu tiên thì các ô phía sau nó trên cùng hàng có <code>dp</code> bằng mấy?</li>
          <li>Ở mẫu <b>tường chắn hết đường</b>, gỡ một ô tường duy nhất: số đường thành mấy? Vì sao mọi đường đi đều buộc phải qua ô vừa gỡ?</li>
        </ol>
      </section>
    </div>`;
}

function lab26Resize(rows, cols) {
  const next = [];
  for (let i = 0; i < rows; i++) {
    next.push([]);
    for (let j = 0; j < cols; j++) {
      next[i].push(!!(lab26Blocked[i] && lab26Blocked[i][j]));
    }
  }
  lab26Rows = rows;
  lab26Cols = cols;
  lab26Blocked = next;
}

function lab26Render(stepPos) {
  const run = lab26GridSteps(lab26Blocked);
  const R = lab26Rows;
  const C = lab26Cols;
  const stepping = stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  const fillSteps = R * C;
  const inTrace = stepping && stepPos >= fillSteps;
  /* Bước 0: chưa có đường truy vết nào. */
  const pathSet = new Set((stepping && inTrace ? step.pathShown : []).map((p) => p[0] + ',' + p[1]));

  const grid = $('lab26Grid');
  grid.style.setProperty('--laby-cols', C);
  grid.innerHTML = '';
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      const blocked = lab26Blocked[i][j];
      /* Bước 0: mọi ô chưa điền đều hiện '?'. */
      const shown = stepping && ((i * C + j) <= stepPos || inTrace);
      const cell = document.createElement('button');
      cell.type = 'button';
      let cls = 'laby-cell labw-cell' + (blocked ? ' is-blocked' : ' is-land');
      if (stepping && !inTrace && step.i === i && step.j === j) cls += ' is-current';
      else if (stepping && !inTrace && step.type === 'cell' &&
        ((i === step.i - 1 && j === step.j) || (i === step.i && j === step.j - 1))) cls += ' is-src';
      else if (pathSet.has(i + ',' + j)) cls += ' is-path';
      if (!shown) cls += ' is-pending';
      if (i === 0 && j === 0) cls += ' is-start';
      if (i === R - 1 && j === C - 1) cls += ' is-goal';
      cell.className = cls;
      const tag = i === 0 && j === 0 ? 'bắt đầu' : (i === R - 1 && j === C - 1 ? 'đích' : '');
      cell.innerHTML = '<b>' + (blocked ? '✕' : (shown ? run.dp[i][j] : '?')) + '</b>' +
        (tag ? '<small>' + tag + '</small>' : '');
      cell.setAttribute('aria-label', 'Ô (' + i + ', ' + j + ')' +
        (blocked ? ' đang bị chặn, bấm để gỡ' : (shown ? ', dp = ' + run.dp[i][j] : ', chưa điền') + ', bấm để đặt chướng ngại'));
      cell.addEventListener('click', () => {
        lab26Blocked[i][j] = !lab26Blocked[i][j];
        lab26Changed();
      });
      grid.appendChild(cell);
    }
  }

  const bubble = $('lab26Bubble');
  const result = $('lab26Result');
  const pathText = run.path.map((p) => '(' + p[0] + ',' + p[1] + ')').join(' → ');
  const finalText = run.total > 0
    ? '<b>Đáp án:</b> có <b>' + run.total + ' đường</b> từ (0,0) tới (' + (R - 1) + ',' + (C - 1) +
      '). Một đường đi (tô xanh đậm): <b>' + pathText + '</b>.'
    : '<b>Đáp án:</b> <b>0 đường</b> — chướng ngại đã chắn hết mọi lối đi xuống/phải từ (0,0) tới (' +
      (R - 1) + ',' + (C - 1) + ').';
  if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (step.type === 'start') {
      bubble.innerHTML = 'Ô bắt đầu <code>dp[0][0] = 1</code>: có đúng một cách đứng ở đó mà chưa đi đâu. ' +
        'Mọi ô khác sẽ cộng số đường từ ô trên và ô trái.';
      result.innerHTML = 'Đã đặt <code>dp[0][0] = 1</code> — bấm <b>Bước tiếp</b>.';
    } else if (step.type === 'blocked') {
      bubble.innerHTML = 'Ô <code>(' + step.i + ',' + step.j + ')</code> bị chặn nên <code>dp[' + step.i + '][' + step.j + '] = 0</code>: ' +
        'không đường nào đi qua tường được. Quên đặt 0 ở đây là đường đi xuyên qua tường — lỗi bài giảng đã nhắc.' +
        (step.i === 0 && step.j === 0 ? ' Chặn ngay ô bắt đầu thì mọi ô còn lại cũng bằng 0.' : '') +
        (step.i === R - 1 && step.j === C - 1 ? ' Chặn ngay ô đích thì đáp án là 0 đường.' : '');
      result.innerHTML = 'Ô (' + step.i + ',' + step.j + ') bị chặn: <code>dp = 0</code>.';
    } else if (step.type === 'cell') {
      const upText = step.up === null ? 'không có ô trên (hàng đầu, chỉ đi thẳng sang phải)'
        : 'ô trên <code>dp[' + (step.i - 1) + '][' + step.j + '] = ' + step.up + '</code>';
      const leftText = step.left === null ? 'không có ô trái (cột đầu, chỉ đi thẳng xuống)'
        : 'ô trái <code>dp[' + step.i + '][' + (step.j - 1) + '] = ' + step.left + '</code>';
      bubble.innerHTML = 'Điền <code>dp[' + step.i + '][' + step.j + ']</code>: ' + upText + ' cộng ' + leftText +
        ' bằng <code>' + (step.up || 0) + ' + ' + (step.left || 0) + ' = ' + step.value + '</code> đường tới ô này.' +
        (stepPos === fillSteps - 1 && run.total > 0 ? ' Bảng đầy — bước sau Thầy <b>truy vết một đường đi</b> từ đích ngược về.' : '') +
        (stepPos === fillSteps - 1 && run.total === 0 ? ' Ô đích bằng 0: không còn đường nào.' : '');
      result.innerHTML = stepPos === fillSteps - 1 ? finalText
        : 'Đã điền tới ô (' + step.i + ',' + step.j + '): <code>dp = ' + step.value + '</code>.';
    } else {
      bubble.innerHTML = 'Truy vết ngược từ đích: đang ở ô <code>(' + step.i + ',' + step.j + ')</code> với <code>dp = ' + run.dp[step.i][step.j] + '</code>. ' +
        (step.i === 0 && step.j === 0
          ? '<b>Về tới điểm bắt đầu!</b> Đọc ngược lại là một đường đi hợp lệ chỉ xuống/phải.'
          : 'Ô này tới được từ ô trên hoặc ô trái có <code>dp &gt; 0</code>, Thầy lùi về ô đó (ưu tiên ô trên) và đi tiếp.');
      result.innerHTML = lastStep ? finalText
        : 'Đường truy vết đã lùi được <b>' + step.pathShown.length + ' ô</b> từ đích.';
    }
    $('lab26Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      (inTrace ? ' (truy vết đường đi)' : ' (điền ô (' + step.i + ',' + step.j + '))');
  } else {
    $('lab26Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: đếm số đường đi chỉ xuống/phải từ (0,0) tới (' + (R - 1) + ',' + (C - 1) + ') trên lưới ' + R + '×' + C +
      ' này — mỗi ô cộng số đường từ ô trên và ô trái, ô bị chặn bằng 0. Theo em có bao nhiêu đường? ' +
      'Bấm <b>Chạy từng bước</b> để điền từng ô rồi truy vết một đường đi, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab26Changed() {
  if (lab26Stepper) lab26Stepper.reset();
  lab26Render();
}
function lab26Destroy() {
  if (lab26Stepper) { lab26Stepper.destroy(); lab26Stepper = null; }
}
function lab26Init() {
  if (!$('lab26Grid')) return;
  lab26Destroy();
  lab26Stepper = makeLabStepper({
    btn: $('lab26Step'), backBtn: $('lab26Back'), resetBtn: $('lab26Reset'), revealBtn: $('lab26Reveal'),
    total: () => lab26GridSteps(lab26Blocked).steps.length,
    onStep: (i) => lab26Render(i),
    onReset: () => lab26Render(),
  });
  $('lab26RowsNum').value = lab26Rows;
  $('lab26ColsNum').value = lab26Cols;
  bindLabNum($('lab26RowsNum'), {
    min: 2, max: 6, get: () => lab26Rows,
    set: (v) => { lab26Resize(v, lab26Cols); lab26Changed(); },
  });
  bindLabNum($('lab26ColsNum'), {
    min: 2, max: 6, get: () => lab26Cols,
    set: (v) => { lab26Resize(lab26Rows, v); lab26Changed(); },
  });
  const preset = (rows, cols, blockedCells) => () => {
    lab26Blocked = Array.from({ length: rows }, () => new Array(cols).fill(false));
    lab26Rows = rows;
    lab26Cols = cols;
    for (const p of blockedCells) lab26Blocked[p[0]][p[1]] = true;
    $('lab26RowsNum').value = rows;
    $('lab26ColsNum').value = cols;
    lab26Changed();
  };
  $('lab26PresetSample').addEventListener('click', preset(3, 3, [[1, 1]]));
  $('lab26PresetEmpty').addEventListener('click', preset(4, 4, []));
  $('lab26PresetWall').addEventListener('click', preset(4, 4, [[0, 2], [1, 2], [2, 2], [3, 2]]));
  $('lab26Rand').addEventListener('click', () => {
    for (let i = 0; i < lab26Rows; i++) {
      for (let j = 0; j < lab26Cols; j++) {
        lab26Blocked[i][j] = Math.random() < 0.22;
      }
    }
    lab26Blocked[0][0] = false;
    lab26Blocked[lab26Rows - 1][lab26Cols - 1] = false;
    lab26Changed();
  });
  lab26Render();
}

/* ================= Bài 30: Dijkstra ================= */
let lab30N = 4;
let lab30Edges = [[1, 2, 1], [1, 3, 4], [2, 3, 2], [3, 4, 1]];
let lab30Source = 1;
let lab30Target = 4;
let lab30Tool = 'edge';
let lab30Pending = null;
let lab30Stepper = null;

function lab30LabHtml() {
  return `
    <div id="sec-lab30">
      <h3>Thử thay đổi tham số</h3>
      <p>Bấm hai đỉnh để thêm/bớt cạnh, sửa trọng số ngay trong danh sách cạnh, chọn đỉnh nguồn và đỉnh đích rồi chạy từng bước để xem hàng đợi ưu tiên lấy đỉnh, chốt đỉnh và nới lỏng từng cạnh, hoặc bấm Hiện đáp án để xem khoảng cách ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm thuật toán Dijkstra">
        <div class="l15-lab-top">
          <div class="l15-badge">30</div>
          <div>
            <h4>Dijkstra: luôn chốt đỉnh có khoảng cách nhỏ nhất chưa xử lý</h4>
            <p><code>dist[s] = 0</code>, các đỉnh khác bằng vô cùng. Hàng đợi ưu tiên lấy ra <code>(d, u)</code> nhỏ nhất;
               <code>d</code> khác <code>dist[u]</code> là bản ghi cũ thì bỏ qua, ngược lại <b>chốt</b> <code>u</code> (khoảng cách đã tối ưu
               vì mọi trọng số <b>không âm</b>) rồi nới lỏng các cạnh kề: <code>dist[v] &gt; d + w</code> thì cập nhật và đẩy vào hàng đợi.
               Có cạnh âm thì Dijkstra sai — phải dùng Bellman-Ford như bài giảng.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab30Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Bấm đỉnh để:</span>
          <div class="laby-seg" id="lab30Tools" role="group" aria-label="Chọn thao tác khi bấm đỉnh">
            <button type="button" data-tool="edge">Thêm / bớt cạnh (bấm 2 đỉnh)</button>
            <button type="button" data-tool="source">Chọn đỉnh nguồn</button>
            <button type="button" data-tool="target">Chọn đỉnh đích</button>
          </div>
          <span class="labx-formula" id="lab30Formula"></span>
        </div>
        <div class="l15-warn labx-warn" id="lab30Warn" hidden></div>
        <div class="labx-zone">
          <div class="l15-arr-label">Đồ thị có trọng số <span class="l15-hint" id="lab30Hint"></span></div>
          <div class="laby-graph-wrap"><svg class="laby-graph" id="lab30Svg" viewBox="0 0 340 280" role="group" aria-label="Đồ thị có trọng số, bấm vào đỉnh để sửa"></svg></div>
          <div class="l15-arr-label">Danh sách cạnh <span class="l15-hint">— sửa trọng số ngay trong ô (thử số âm để xem cảnh báo), bấm × để xóa cạnh</span></div>
          <div class="laby-chips" id="lab30EdgeList"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab30AddVertex" type="button">+ Thêm đỉnh</button>
            <button class="l15-tool" id="lab30RemoveVertex" type="button">− Bớt đỉnh cuối</button>
            <button class="l15-tool" id="lab30PresetSample" type="button">Mẫu bài giảng: 4 đỉnh, nguồn 1</button>
            <button class="l15-tool" id="lab30PresetBig" type="button">Mẫu: 6 đỉnh nhiều đường vòng</button>
            <button class="l15-tool" id="lab30PresetNeg" type="button">Mẫu cạnh âm của bài giảng</button>
          </div>
        </div>
        <div class="laby-frontier">
          <div class="l15-arr-label">Hàng đợi ưu tiên <span class="l15-hint">— cặp (khoảng cách, đỉnh), nhỏ nhất ở đầu và được lấy ra trước</span></div>
          <div class="laby-chips" id="lab30Pq"></div>
          <div class="l15-arr-label" style="margin-top:12px">Khoảng cách dist <span class="l15-hint">— đỉnh đã chốt có dấu ✓, ∞ là chưa biết đường tới</span></div>
          <div class="laby-chips" id="lab30Dist"></div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab30Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab30Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab30Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab30Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab30Info"></span>
        </div>
        <div class="labx-result" id="lab30Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu bài giảng, cạnh <code>1–3</code> nặng 4 mà <code>dist[3]</code> cuối cùng chỉ là 3. Đường nào cho 3, và bản ghi cũ nào trong hàng đợi bị bỏ qua?</li>
          <li>Ở mẫu <b>cạnh âm</b>, giải thích vì sao Dijkstra chốt đỉnh 3 quá sớm. Sửa trọng số âm thành 0 thì thuật toán chạy lại được và <code>dist</code> bằng mấy?</li>
          <li>Xóa mọi cạnh nối tới đỉnh đích: <code>dist</code> của nó là gì, mã mẫu in ra gì cho đỉnh không tới được?</li>
        </ol>
      </section>
    </div>`;
}

function lab30VertexPos(u) {
  const angle = -Math.PI / 2 + (2 * Math.PI * (u - 1)) / lab30N;
  return [170 + 118 * Math.cos(angle), 140 + 102 * Math.sin(angle)];
}
function lab30HasEdge(u, v) {
  const a = Math.min(u, v);
  const b = Math.max(u, v);
  return lab30Edges.some((e) => e[0] === a && e[1] === b);
}
function lab30FmtDist(d) { return d === Infinity ? '∞' : String(d); }

function lab30RenderEdges(run, keepEdges) {
  const box = $('lab30EdgeList');
  if (keepEdges) return; /* đang gõ trọng số: không vẽ lại ô nhập, giữ focus */
  box.innerHTML = '';
  if (!lab30Edges.length) {
    box.innerHTML = '<span class="laby-chips-empty">(chưa có cạnh nào — bấm hai đỉnh để thêm cạnh)</span>';
    return;
  }
  lab30Edges.forEach((e, idx) => {
    const chip = document.createElement('span');
    chip.className = 'laby-chip laby-edge-chip labw-edge-chip' + (e[2] < 0 ? ' is-neg' : '');
    chip.innerHTML = e[0] + '–' + e[1] + ' nặng ' +
      '<input type="number" value="' + e[2] + '" min="-9" max="20" aria-label="Trọng số cạnh ' + e[0] + ' đến ' + e[1] + '">' +
      '<button type="button" class="laby-chip-x" aria-label="Xóa cạnh ' + e[0] + '–' + e[1] + '">×</button>';
    const input = chip.querySelector('input');
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!/^-?\d+$/.test(raw)) return; /* "-" đang gõ dở: giữ cũ */
      const v = parseInt(raw, 10);
      if (v < -9 || v > 20) return;
      lab30Edges[idx][2] = v;
      lab30Changed(true);
    });
    input.addEventListener('change', () => {
      let v = parseInt(input.value, 10);
      if (isNaN(v)) v = lab30Edges[idx][2];
      lab30Edges[idx][2] = Math.max(-9, Math.min(20, v));
      lab30Changed(false);
    });
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); });
    chip.querySelector('.laby-chip-x').addEventListener('click', () => {
      lab30Edges.splice(idx, 1);
      lab30Pending = null;
      lab30Changed(false);
    });
    box.appendChild(chip);
  });
}

function lab30Render(stepPos, opts) {
  const run = lab30DijkstraSteps(lab30N, lab30Edges, lab30Source);
  const stepping = !run.negative && stepPos !== undefined && stepPos >= 0;
  const step = stepping ? run.steps[stepPos] : null;
  /* Bước 0: dist mới khởi tạo (nguồn 0, còn lại ∞), chưa chốt đỉnh nào,
     chưa tô đường ngắn nhất. */
  const initDist = Array.from({ length: lab30N + 1 }, (_, u) => (u === lab30Source ? 0 : Infinity));
  const distShown = run.negative ? null : (stepping ? step.dist : initDist);
  const settledShown = stepping ? step.settled : [];
  const path = run.negative ? [] : lab30Path(run.prev, run.dist, lab30Source, lab30Target);
  const pathEdges = new Set();
  for (let k = 1; k < path.length; k++) {
    pathEdges.add(Math.min(path[k - 1], path[k]) + '-' + Math.max(path[k - 1], path[k]));
  }
  const showPath = stepping && stepPos === run.steps.length - 1;

  labzSegSync('lab30Tools', 'tool', lab30Tool);
  $('lab30Formula').textContent = 'nguồn ' + lab30Source + ' → đích ' + lab30Target +
    (run.negative ? ' — có cạnh âm, Dijkstra không dùng được' : '');
  $('lab30Hint').textContent = lab30Tool === 'edge'
    ? (lab30Pending
      ? '— đã chọn đỉnh ' + lab30Pending + ', bấm đỉnh thứ hai để thêm cạnh nặng 1 / xóa cạnh (bấm lại đỉnh ' + lab30Pending + ' để hủy chọn)'
      : '— bấm đỉnh thứ nhất rồi đỉnh thứ hai để thêm cạnh, bấm lại đúng cặp đó để xóa cạnh')
    : (lab30Tool === 'source'
      ? '— bấm một đỉnh để đặt làm nguồn (viền đỏ đô, dist = 0)'
      : '— bấm một đỉnh để đặt làm đích (viền đứt, đường ngắn nhất tô xanh đậm)');
  const warn = $('lab30Warn');
  if (run.negative) {
    warn.hidden = false;
    warn.innerHTML = '<b>Cảnh báo cạnh âm:</b> cạnh ' +
      run.negEdges.map((e) => e[0] + '–' + e[1] + ' nặng ' + e[2]).join(', ') +
      ' có trọng số âm nên <b>Dijkstra không dùng được</b> — đỉnh lấy ra khỏi hàng đợi chưa chắc đã tối ưu, ' +
      'kết quả có thể sai. Bài giảng dặn: có cạnh âm thì dùng <b>Bellman-Ford</b>. ' +
      'Sửa trọng số thành không âm để chạy tiếp.';
  } else {
    warn.hidden = true;
    warn.innerHTML = '';
  }
  $('lab30Step').disabled = run.negative;
  if (run.negative) { $('lab30Back').disabled = true; $('lab30Reset').disabled = true; }

  let svg = '';
  for (const e of lab30Edges) {
    const p1 = lab30VertexPos(e[0]);
    const p2 = lab30VertexPos(e[1]);
    const mx = (p1[0] + p2[0]) / 2;
    const my = (p1[1] + p2[1]) / 2;
    let cls = 'laby-edge labw-edge';
    if (e[2] < 0) cls += ' is-neg';
    else if (stepping && step.type === 'relax' &&
      ((step.u === e[0] && step.v === e[1]) || (step.u === e[1] && step.v === e[0]))) cls += ' is-hot';
    else if (showPath && pathEdges.has(e[0] + '-' + e[1])) cls += ' is-path';
    svg += '<line class="' + cls + '" x1="' + p1[0].toFixed(1) + '" y1="' + p1[1].toFixed(1) +
      '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) + '"/>' +
      '<text class="labw-weight' + (e[2] < 0 ? ' is-neg' : '') + '" x="' + mx.toFixed(1) +
      '" y="' + (my - 5).toFixed(1) + '">' + e[2] + '</text>';
  }
  const pqSet = new Set(stepping ? step.pq.map((p) => p[1]) : []);
  for (let u = 1; u <= lab30N; u++) {
    const p = lab30VertexPos(u);
    let cls = 'laby-vertex labw-vertex';
    if (settledShown.indexOf(u) !== -1) cls += ' is-settled';
    if (pqSet.has(u) && settledShown.indexOf(u) === -1) cls += ' is-frontier';
    if (stepping && step.u === u && (step.type === 'pop' || step.type === 'relax' || step.type === 'stale')) cls += ' is-current';
    if (stepping && step.type === 'relax' && step.v === u) cls += ' is-relax-target';
    if (u === lab30Source) cls += ' is-start';
    if (u === lab30Target) cls += ' is-target';
    if (u === lab30Pending) cls += ' is-pending';
    svg += '<g class="' + cls + '" data-vertex="' + u + '" tabindex="0" role="button" aria-label="Đỉnh ' + u +
      (u === lab30Source ? ', đỉnh nguồn' : '') + (u === lab30Target ? ', đỉnh đích' : '') + '">' +
      '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="' +
      (stepping && step.u === u ? 26 : 22) + '"/>' +
      '<text x="' + p[0].toFixed(1) + '" y="' + (p[1] + 6).toFixed(1) + '">' + u + '</text>' +
      (distShown ? '<text class="labw-dist-label" x="' + p[0].toFixed(1) + '" y="' +
        (p[1] + (p[1] > 190 ? -34 : 40)).toFixed(1) +
        '">dist=' + lab30FmtDist(distShown[u]) + '</text>' : '') +
      '</g>';
  }
  $('lab30Svg').innerHTML = svg;
  document.querySelectorAll('#lab30Svg .laby-vertex').forEach((g) => {
    const u = parseInt(g.dataset.vertex, 10);
    g.addEventListener('click', () => lab30VertexClick(u));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lab30VertexClick(u); }
    });
  });

  lab30RenderEdges(run, !!(opts && opts.keepEdges));

  $('lab30Pq').innerHTML = run.negative
    ? '<span class="laby-chips-empty">(không chạy Dijkstra khi có cạnh âm)</span>'
    : (stepping
      ? (step.pq.length
        ? step.pq.map((p, i) => '<span class="laby-chip' + (i === 0 ? ' is-top' : '') + '">(' + p[0] + ', ' + p[1] + ')</span>').join('')
        : '<span class="laby-chips-empty">(rỗng — đã xét hết các đỉnh tới được)</span>')
      : '<span class="laby-chips-empty">(bấm Chạy từng bước để xem hàng đợi ưu tiên biến đổi)</span>');
  $('lab30Dist').innerHTML = run.negative
    ? '<span class="laby-chips-empty">(chưa tính được bằng Dijkstra)</span>'
    : Array.from({ length: lab30N }, (_, i) => i + 1).map((u) =>
      '<span class="laby-chip' + (settledShown.indexOf(u) !== -1 ? ' labw-chip-settled' : '') +
      (stepping && step.u === u ? ' is-top' : '') + '">dist[' + u + '] = ' + lab30FmtDist(distShown[u]) +
      (settledShown.indexOf(u) !== -1 ? ' ✓' : '') + '</span>').join('');

  const bubble = $('lab30Bubble');
  const result = $('lab30Result');
  const distText = run.negative ? ''
    : Array.from({ length: lab30N }, (_, i) => lab30FmtDist(run.dist[i + 1])).join(' ');
  const finalText = run.negative
    ? '<b>Chưa có đáp án:</b> có cạnh âm nên không chạy Dijkstra. Sửa trọng số âm thành không âm, hoặc nhớ rằng bài toán này phải giải bằng Bellman-Ford.'
    : '<b>Kết quả:</b> khoảng cách từ nguồn ' + lab30Source + ' là <b>dist = [' + distText + ']</b>. ' +
      (path.length
        ? 'Đường ngắn nhất tới đích ' + lab30Target + ': <b>' + path.join(' → ') + '</b>, dài <b>' + run.dist[lab30Target] + '</b>.'
        : 'Đỉnh đích ' + lab30Target + ' <b>không tới được</b> từ nguồn (dist = ∞, mã mẫu in -1).');
  if (run.negative) {
    $('lab30Info').textContent = '';
    bubble.innerHTML = 'Đồ thị có cạnh âm nên Thầy <b>không chạy Dijkstra</b>: thuật toán chốt đỉnh có <code>dist</code> nhỏ nhất ' +
      'vì tin rằng không đường nào ngắn hơn được nữa — niềm tin đó chỉ đúng khi mọi trọng số không âm. ' +
      'Ví dụ bài giảng: cạnh 1→3 nặng 1, 1→2 nặng 2, 2→3 nặng −2 thì đường thật ngắn nhất từ 1 tới 3 là <code>2 + (−2) = 0</code> qua đỉnh 2, ' +
      'nhưng Dijkstra chốt đỉnh 3 ở khoảng cách 1 trước khi xét cạnh âm. Có cạnh âm thì dùng <b>Bellman-Ford</b>.';
    result.innerHTML = finalText;
  } else if (stepping) {
    const lastStep = stepPos === run.steps.length - 1;
    if (step.type === 'init') {
      bubble.innerHTML = 'Khởi tạo: <code>dist[' + lab30Source + '] = 0</code>, các đỉnh khác bằng vô cùng. ' +
        'Đẩy <code>(0, ' + lab30Source + ')</code> vào hàng đợi ưu tiên.';
      result.innerHTML = 'Hàng đợi: <b>(0, ' + lab30Source + ')</b> — bấm <b>Bước tiếp</b> để lấy đỉnh nhỏ nhất ra.';
    } else if (step.type === 'pop') {
      bubble.innerHTML = 'Lấy cặp nhỏ nhất <code>(' + step.d + ', ' + step.u + ')</code> ra khỏi hàng đợi và <b>chốt đỉnh ' + step.u +
        '</b>: khoảng cách ' + step.d + ' đã tối ưu, vì mọi đường khác đều phải qua một đỉnh có <code>dist</code> lớn hơn hoặc bằng ' +
        'và cộng thêm trọng số không âm. Giờ nới lỏng các cạnh kề của ' + step.u + '.' +
        (lastStep ? ' <b>Xong!</b>' : '');
      result.innerHTML = lastStep ? finalText
        : 'Đã chốt: <b>' + step.settled.join(', ') + '</b>.';
    } else if (step.type === 'stale') {
      bubble.innerHTML = 'Lấy ra bản ghi <code>(' + step.d + ', ' + step.u + ')</code> nhưng <code>dist[' + step.u + '] = ' +
        lab30FmtDist(step.dist[step.u]) + '</code> đã nhỏ hơn: đây là <b>bản ghi cũ</b> từ lần cập nhật trước, bỏ qua như mẹo trong bài giảng.' +
        (lastStep ? ' <b>Xong!</b>' : '');
      result.innerHTML = lastStep ? finalText : 'Bỏ qua bản ghi cũ (' + step.d + ', ' + step.u + ').';
    } else {
      bubble.innerHTML = 'Nới lỏng cạnh <code>' + step.u + '–' + step.v + '</code> nặng ' + step.w + ': đi qua ' + step.u +
        ' tới ' + step.v + ' tốn <code>dist[' + step.u + '] + ' + step.w + ' = ' + (step.newDist === step.old && !step.updated ? step.dist[step.u] + step.w : step.newDist) + '</code>, ' +
        (step.updated
          ? 'nhỏ hơn <code>dist[' + step.v + '] = ' + lab30FmtDist(step.old) + '</code> đã biết nên <b>cập nhật dist[' + step.v + '] = ' + step.newDist +
            '</b> và đẩy <code>(' + step.newDist + ', ' + step.v + ')</code> vào hàng đợi.'
          : 'không nhỏ hơn <code>dist[' + step.v + '] = ' + lab30FmtDist(step.old) + '</code> đã biết nên giữ nguyên.') +
        (lastStep ? ' <b>Xong!</b>' : '');
      result.innerHTML = lastStep ? finalText
        : 'dist hiện tại: <b>[' + Array.from({ length: lab30N }, (_, i) => lab30FmtDist(step.dist[i + 1])).join(' ') + ']</b>.';
    }
    $('lab30Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      (step.type === 'init' ? ' (khởi tạo)'
        : step.type === 'pop' ? ' (chốt đỉnh ' + step.u + ')'
          : step.type === 'stale' ? ' (bỏ bản ghi cũ)'
            : ' (nới lỏng ' + step.u + '–' + step.v + ')');
  } else {
    $('lab30Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: chạy Dijkstra từ nguồn <code>' + lab30Source + '</code> để tìm khoảng cách ngắn nhất tới mọi đỉnh và đường ngắn nhất tới đích ' + lab30Target + '. ' +
      'Theo em, đích ' + lab30Target + ' cách nguồn bao nhiêu? Bấm <b>Chạy từng bước</b> để xem hàng đợi ưu tiên chốt từng đỉnh, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab30Changed(keepEdges) {
  if (lab30Stepper) lab30Stepper.reset();
  lab30Render(undefined, { keepEdges: !!keepEdges });
}
function lab30VertexClick(u) {
  if (lab30Tool === 'source' || lab30Tool === 'target') {
    if (lab30Tool === 'source') lab30Source = u; else lab30Target = u;
    lab30Pending = null;
    lab30Changed(false);
    return;
  }
  if (lab30Pending === null || lab30Pending === u) {
    lab30Pending = lab30Pending === u ? null : u;
    lab30Render(lab30Stepper && lab30Stepper.pos() >= 0 ? lab30Stepper.pos() : undefined);
    return;
  }
  const a = Math.min(lab30Pending, u);
  const b = Math.max(lab30Pending, u);
  if (lab30HasEdge(a, b)) {
    lab30Edges = lab30Edges.filter((e) => !(e[0] === a && e[1] === b));
  } else {
    lab30Edges.push([a, b, 1]);
    lab30Edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  }
  lab30Pending = null;
  lab30Changed(false);
}
function lab30Destroy() {
  if (lab30Stepper) { lab30Stepper.destroy(); lab30Stepper = null; }
  lab30Pending = null;
}
function lab30Init() {
  if (!$('lab30Svg')) return;
  lab30Destroy();
  lab30Stepper = makeLabStepper({
    btn: $('lab30Step'), backBtn: $('lab30Back'), resetBtn: $('lab30Reset'), revealBtn: $('lab30Reveal'), revealDisabled: () => lab30DijkstraSteps(lab30N, lab30Edges, lab30Source).negative,
    total: () => lab30DijkstraSteps(lab30N, lab30Edges, lab30Source).steps.length,
    onStep: (i) => lab30Render(i),
    onReset: () => lab30Render(),
  });
  document.querySelectorAll('#lab30Tools button').forEach((b) => {
    b.addEventListener('click', () => {
      lab30Tool = b.dataset.tool;
      lab30Pending = null;
      lab30Render(lab30Stepper.pos() >= 0 ? lab30Stepper.pos() : undefined);
    });
  });
  $('lab30AddVertex').addEventListener('click', () => {
    if (lab30N < 7) { lab30N++; lab30Pending = null; lab30Changed(false); }
  });
  $('lab30RemoveVertex').addEventListener('click', () => {
    if (lab30N > 3) {
      lab30Edges = lab30Edges.filter((e) => e[0] !== lab30N && e[1] !== lab30N);
      lab30N--;
      if (lab30Source > lab30N) lab30Source = lab30N;
      if (lab30Target > lab30N) lab30Target = lab30N;
      lab30Pending = null;
      lab30Changed(false);
    }
  });
  const preset = (n, edges, source, target) => () => {
    lab30N = n;
    lab30Edges = edges.map((e) => e.slice());
    lab30Source = source;
    lab30Target = target;
    lab30Pending = null;
    lab30Changed(false);
  };
  $('lab30PresetSample').addEventListener('click', preset(4, [[1, 2, 1], [1, 3, 4], [2, 3, 2], [3, 4, 1]], 1, 4));
  $('lab30PresetBig').addEventListener('click', preset(6,
    [[1, 2, 2], [1, 3, 5], [2, 3, 1], [2, 4, 4], [3, 4, 1], [3, 5, 6], [4, 5, 2], [4, 6, 5], [5, 6, 1]], 1, 6));
  $('lab30PresetNeg').addEventListener('click', preset(3, [[1, 3, 1], [1, 2, 2], [2, 3, -2]], 1, 3));
  lab30Render();
}


/* ================= Đợt 3 nhóm 1: Bài 1 / 3 / 4 / 6 =================
   Cùng khung đợt 1-2: sửa tham số cập nhật ngay không mất focus,
   Chạy từng bước / Bước tiếp / Quay lại / Làm lại, bong bóng Thầy
   giải thích từng trạng thái, thử thách nhỏ. Thuật toán thuần nằm
   trong khối LAB-PURE ở trên (lab1Calc, lab3Classify, lab4LoopSteps,
   lab6MaxMinSteps...) để kiểm chứng brute-force trích đúng mã chạy. */

/* Ô nhập số thập phân cập nhật ngay khi gõ (điểm, số thực x): nhận
   "8", "8.", "8.5", "-3.9" khi nằm trong [min, max]; rỗng/dở dang
   thì giữ giá trị cũ. Rời ô: chuẩn hoá + kẹp khoảng. Không vẽ lại
   chính ô nhập nên focus không mất. */
function bindLabDec(input, opts) {
  input.addEventListener('input', () => {
    const raw = input.value.trim();
    if (!/^-?\d+(\.\d*)?$/.test(raw)) return;
    const v = parseFloat(raw);
    if (isNaN(v) || v < opts.min || v > opts.max) return;
    if (v !== opts.get()) opts.set(v);
  });
  input.addEventListener('change', () => {
    let v = parseFloat(input.value);
    if (isNaN(v)) v = opts.get();
    v = Math.max(opts.min, Math.min(opts.max, v));
    input.value = v;
    if (v !== opts.get()) opts.set(v);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}

/* Khối mã mini có dòng đang chạy sáng lên (dùng chung đợt 3 nhóm 1). */
function labqCodeHtml(lines, active) {
  return '<pre class="labq-code">' + lines.map((ln, i) =>
    '<span class="labq-line' + (i === active ? ' is-active' : '') + '">' +
    (ln ? esc(ln) : ' ') + '</span>').join('') + '</pre>';
}
/* Hàng hộp biến: mỗi hộp ghi kiểu + tên + giá trị ('?' khi chưa gán). */
function labqVarsHtml(vars) {
  return '<div class="labq-vars">' + vars.map((v) =>
    '<span class="labq-var' + (v.cls ? ' ' + v.cls : '') + '">' +
    '<small>' + esc(v.type) + ' ' + esc(v.name) + '</small>' +
    '<b>' + esc(String(v.value)) + '</b>' +
    (v.tag ? '<span class="labx-tag">' + esc(v.tag) + '</span>' : '') +
    '</span>').join('') + '</div>';
}
function labqFmtReal(v) {
  return v === null || v === undefined ? '—' : Number(v).toFixed(5);
}

/* ================= Bài 1: biến, kiểu dữ liệu, ép kiểu ================= */
let lab1Mode = 'calc';
let lab1A = 7;
let lab1B = 3;
let lab1X = 3.9;
let lab1P = 1000000000;
let lab1Q = 1000000000;
let lab1Stepper = null;

function lab1LabHtml() {
  return `
    <div id="sec-lab1">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa <code>a</code>, <code>b</code> và số thực <code>x</code> rồi chạy từng bước để xem máy gán từng hộp, chia nguyên khác chia thực ở đâu và vì sao nhân hai số <code>int</code> lớn lại tràn, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm biến, kiểu dữ liệu và ép kiểu">
        <div class="l15-lab-top">
          <div class="l15-badge">1</div>
          <div>
            <h4>Hộp biến, ép kiểu và tràn số</h4>
            <p>Biến là chiếc hộp có dán nhãn kiểu: hộp <code>int</code> đựng <code>3.9</code> thì cắt còn <code>3</code>.
               Chia hai số nguyên ra số nguyên; muốn thương thực phải ép kiểu <b>trước khi chia</b>:
               <code>(double)a / b</code>. Hộp <code>int</code> chứa tới khoảng 2 tỉ, hộp <code>long long</code> tới khoảng 9 tỉ tỉ.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab1Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab1Modes" role="group" aria-label="Chọn phép tính ép kiểu hay tràn số">
            <button type="button" data-mode="calc">Phép tính &amp; ép kiểu</button>
            <button type="button" data-mode="overflow">Tràn số int</button>
          </div>
        </div>
        <div class="labx-params" id="lab1CalcParams">
          <label for="lab1ANum">a =</label>
          <input type="number" id="lab1ANum" value="7" min="-99" max="99" step="1" aria-label="Giá trị a">
          <input type="range" id="lab1ARange" value="7" min="-20" max="20" step="1" aria-label="Kéo để đổi a">
          <label for="lab1BNum">b =</label>
          <input type="number" id="lab1BNum" value="3" min="-99" max="99" step="1" aria-label="Giá trị b">
          <input type="range" id="lab1BRange" value="3" min="-20" max="20" step="1" aria-label="Kéo để đổi b">
          <label for="lab1XNum">x =</label>
          <input type="text" inputmode="decimal" id="lab1XNum" value="3.9" aria-label="Số thực x để cắt phần thập phân">
        </div>
        <div class="labx-params" id="lab1OverParams" hidden>
          <label for="lab1PNum">p =</label>
          <input type="number" id="lab1PNum" value="1000000000" min="-2147483648" max="2147483647" step="1" aria-label="Giá trị p">
          <label for="lab1QNum">q =</label>
          <input type="number" id="lab1QNum" value="1000000000" min="-2147483648" max="2147483647" step="1" aria-label="Giá trị q">
          <span class="labx-formula">int chứa từ −2.147.483.648 tới 2.147.483.647</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab1VarsLabel">Các hộp biến <span class="l15-hint">— nhãn trên hộp là kiểu, số trong hộp là giá trị hiện tại</span></div>
          <div id="lab1Vars"></div>
          <div id="lab1BarWrap" hidden>
            <div class="l15-arr-label labz-rowlabel">Độ lớn tích so với hộp int</div>
            <div class="labq-bar"><div class="labq-bar-fill" id="lab1BarFill"></div></div>
            <p class="labq-bar-note" id="lab1BarNote"></p>
          </div>
          <div id="lab1Code"></div>
          <div class="l15-arr-tools" id="lab1CalcTools">
            <button class="l15-tool" id="lab1PresetSample" type="button">↺ Mẫu bài giảng a = 7, b = 3, x = 3.9</button>
            <button class="l15-tool" id="lab1PresetTrap" type="button">Bẫy 5 / 2: a = 5, b = 2</button>
            <button class="l15-tool" id="lab1PresetNeg" type="button">Số âm: a = −7, b = 3</button>
            <button class="l15-tool" id="lab1PresetZero" type="button">Chia cho 0: b = 0</button>
          </div>
          <div class="l15-arr-tools" id="lab1OverTools" hidden>
            <button class="l15-tool" id="lab1PresetBig" type="button">Mẫu bài giảng: 1 tỉ × 1 tỉ</button>
            <button class="l15-tool" id="lab1PresetEdge" type="button">Sát giới hạn: 46341 × 46341</button>
            <button class="l15-tool" id="lab1PresetFit" type="button">Vừa đủ: 46340 × 46340</button>
            <button class="l15-tool" id="lab1PresetSmall" type="button">Nhỏ: 100 × 200</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab1Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab1Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab1Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab1Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab1Info"></span>
        </div>
        <div class="labx-result" id="lab1Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt <code>a = 7, b = 2</code>: hộp <code>a / b</code> và hộp <code>d = a / b</code> (kiểu <code>double</code>) chứa gì? Vì sao hộp <code>double</code> lại không chứa <code>3.5</code>?</li>
          <li>Đặt <code>x = −3.9</code> rồi chạy tới bước cuối: <code>(int)x</code> bằng <code>−3</code> hay <code>−4</code>? Máy cắt phần thập phân hay làm tròn?</li>
          <li>Sang chế độ <b>Tràn số int</b>: tìm một cặp <code>p = q</code> vừa đủ không tràn, rồi tăng mỗi số thêm 1 xem điều gì xảy ra. Vì sao phải ép kiểu <code>(long long)</code> <b>trước</b> khi nhân?</li>
        </ol>
      </section>
    </div>`;
}

function lab1CalcLines() {
  return [
    'int a = ' + lab1A + ', b = ' + lab1B + ';',
    'int tong = a + b;',
    'int hieu = a - b;',
    'long long tich = (long long)a * b;',
    'int thuong = a / b;        // chia nguyên: cắt phần thập phân',
    'int du = a % b;            // số dư',
    'double thuc = (double)a / b;  // ép kiểu TRƯỚC khi chia',
    'double d = a / b;          // BẪY: chia nguyên trước, gán sau',
    'int cat = (int)' + lab1X + ';         // gán số thực cho int',
  ];
}
function lab1OverLines() {
  return [
    'int p = ' + lab1P + ', q = ' + lab1Q + ';',
    'int tichInt = p * q;                 // nhân bằng int',
    'long long tichLL = (long long)p * q;  // ép kiểu TRƯỚC khi nhân',
  ];
}
const LAB1_CALC_LINE = { decl: 0, tong: 1, hieu: 2, tich: 3, divzero: 4, thuongNguyen: 4, du: 5, thuongThuc: 6, bay: 7, cat: 8 };
const LAB1_OVER_LINE = { decl: 0, mulInt: 1, mulLL: 2 };

function lab1Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab1Modes', 'mode', lab1Mode);
  $('lab1CalcParams').hidden = lab1Mode !== 'calc';
  $('lab1OverParams').hidden = lab1Mode !== 'overflow';
  $('lab1CalcTools').hidden = lab1Mode !== 'calc';
  $('lab1OverTools').hidden = lab1Mode !== 'overflow';
  $('lab1BarWrap').hidden = lab1Mode !== 'overflow';
  const bubble = $('lab1Bubble');
  const result = $('lab1Result');
  if (lab1Mode === 'calc') {
    const run = lab1Calc(lab1A, lab1B, lab1X);
    const step = stepping ? run.steps[stepPos] : null;
    const doneTypes = new Set();
    if (stepping) for (let i = 0; i <= stepPos; i++) doneTypes.add(run.steps[i].type);
    /* Bước 0: chưa hộp tính toán nào được gán (chỉ a, b là đầu vào). */
    const has = (t) => stepping && doneTypes.has(t);
    const cur = stepping ? step.type : '';
    const box = (type, name, value, t) => ({
      type, name,
      value: has(t) ? value : '?',
      cls: cur === t ? 'is-current' : (has(t) ? 'is-filled' : ''),
      tag: cur === t ? 'vừa gán' : '',
    });
    $('lab1Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'a', value: lab1A, cls: cur === 'decl' ? 'is-current' : 'is-filled', tag: cur === 'decl' ? 'khai báo' : '' },
      { type: 'int', name: 'b', value: lab1B, cls: cur === 'decl' ? 'is-current' : 'is-filled', tag: cur === 'decl' ? 'khai báo' : '' },
      box('int', 'tong', run.tong, 'tong'),
      box('int', 'hieu', run.hieu, 'hieu'),
      box('long long', 'tich', run.tich, 'tich'),
      box('int', 'thuong', run.divZero ? 'lỗi!' : run.thuongNguyen, run.divZero ? 'divzero' : 'thuongNguyen'),
      box('int', 'du', run.divZero ? 'lỗi!' : run.du, run.divZero ? 'divzero' : 'du'),
      box('double', 'thuc', run.divZero ? 'lỗi!' : labqFmtReal(run.thuongThuc), run.divZero ? 'divzero' : 'thuongThuc'),
      box('double', 'd', run.divZero ? 'lỗi!' : labqFmtReal(run.bay), run.divZero ? 'divzero' : 'bay'),
      box('int', 'cat', run.cat, 'cat'),
    ]);
    $('lab1Code').innerHTML = labqCodeHtml(lab1CalcLines(), stepping ? LAB1_CALC_LINE[step.type] : -1);
    if (stepping) {
      $('lab1Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      const a = lab1A; const b = lab1B;
      if (step.type === 'decl') {
        bubble.innerHTML = 'Khai báo hai hộp <code>int a = ' + a + '</code> và <code>int b = ' + b + '</code>. ' +
          'Nhãn <code>int</code> dặn máy: hai hộp này chỉ đựng số nguyên. Các hộp còn lại chưa được gán nên đang hiện <code>?</code> — bấm <b>Bước tiếp</b> để máy gán từng hộp.';
      } else if (step.type === 'tong') {
        bubble.innerHTML = '<code>tong = a + b = ' + a + ' + ' + b + ' = ' + run.tong + '</code>. Phép cộng hai số nguyên cho số nguyên, hộp <code>int tong</code> đựng vừa.';
      } else if (step.type === 'hieu') {
        bubble.innerHTML = '<code>hieu = a − b = ' + a + ' − ' + b + ' = ' + run.hieu + '</code>.';
      } else if (step.type === 'tich') {
        bubble.innerHTML = '<code>tich = (long long)a * b = ' + run.tich + '</code>. Thầy ép <code>a</code> sang <code>long long</code> <b>trước khi nhân</b> nên phép nhân diễn ra trong hộp lớn — sang chế độ <b>Tràn số int</b> để xem nếu quên ép kiểu thì sao.';
      } else if (step.type === 'divzero') {
        bubble.innerHTML = '<b>Cảnh báo: b = 0!</b> Cả <code>a / b</code> lẫn <code>a % b</code> đều là <b>chia cho 0</b> — chương trình C++ thật sẽ lỗi và dừng ngay tại đây (hành vi không xác định). Lab bỏ qua bốn bước chia để trang không treo, nhưng khi làm bài em phải tự kiểm tra <code>b != 0</code> trước khi chia.';
      } else if (step.type === 'thuongNguyen') {
        bubble.innerHTML = '<code>thuong = a / b = ' + a + ' / ' + b + ' = ' + run.thuongNguyen + '</code>. Cả hai số đều là <code>int</code> nên máy <b>chia nguyên</b>: phần thập phân bị cắt bỏ (cắt về phía 0)' +
          (a < 0 || b < 0 ? ' — chú ý với số âm: <code>' + a + ' / ' + b + '</code> cắt về phía 0 thành <code>' + run.thuongNguyen + '</code>, không làm tròn xuống.' : '.');
      } else if (step.type === 'du') {
        bubble.innerHTML = '<code>du = a % b = ' + a + ' % ' + b + ' = ' + run.du + '</code> — phần dư của phép chia nguyên. Kiểm tra lại: <code>' + run.thuongNguyen + ' × ' + b + ' + ' + run.du + ' = ' + a + '</code>. Phép <code>%</code> chỉ dùng cho số nguyên.';
      } else if (step.type === 'thuongThuc') {
        bubble.innerHTML = '<code>thuc = (double)a / b = ' + labqFmtReal(run.thuongThuc) + '</code>. Vì sao ép kiểu hiệu quả? Máy chia theo kiểu của hai số nó cầm trên tay: <code>(double)a</code> biến một bên thành số thực nên máy <b>chia thực</b> ngay, giữ được phần thập phân.';
      } else if (step.type === 'bay') {
        bubble.innerHTML = '<b>Bẫy của bài giảng:</b> <code>double d = a / b</code> cho <code>d = ' + labqFmtReal(run.bay) + '</code> chứ không phải <code>' + labqFmtReal(run.thuongThuc) + '</code>! Máy chia <code>' + a + ' / ' + b + '</code> <b>trước</b> — cả hai đều <code>int</code> nên ra <code>' + run.thuongNguyen + '</code> — rồi mới gán kết quả nguyên đó cho hộp <code>double</code>. Muốn thương thực phải ép kiểu trước khi chia như bước trên.';
      } else if (step.type === 'cat') {
        bubble.innerHTML = '<code>cat = (int)' + lab1X + ' = ' + run.cat + '</code>. Hộp <code>int</code> không đựng được phần thập phân nên máy <b>cắt bỏ</b> phần sau dấu phẩy (cắt về phía 0, không làm tròn): <code>' + lab1X + '</code> thành <code>' + run.cat + '</code>. Muốn giữ phần thập phân phải dùng hộp <code>double</code>.';
      }
      const lastStep = stepPos === run.steps.length - 1;
      result.innerHTML = lastStep
        ? (run.divZero
          ? '<b>Kết quả:</b> tong = <b>' + run.tong + '</b>, hieu = <b>' + run.hieu + '</b>, tich = <b>' + run.tich +
            '</b>, cat = <b>' + run.cat + '</b>. Bốn phép chia <b>không thực hiện được</b> vì b = 0 — chương trình thật sẽ dừng lỗi ở đó.'
          : '<b>Kết quả:</b> tong = <b>' + run.tong + '</b>, hieu = <b>' + run.hieu + '</b>, tich = <b>' + run.tich +
            '</b>, thuong nguyên = <b>' + run.thuongNguyen + '</b>, du = <b>' + run.du + '</b>, thuc = <b>' + labqFmtReal(run.thuongThuc) +
            '</b> — đúng thứ tự in của mã mẫu. Hộp bẫy <code>d</code> chứa <b>' + labqFmtReal(run.bay) + '</b>, hộp <code>cat</code> chứa <b>' + run.cat + '</b>.')
        : 'Máy đang gán từng hộp theo thứ tự mã chạy. Hộp cam đỏ là hộp vừa được gán ở bước này.';
    } else {
      $('lab1Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: máy chạy đoạn mã với <code>a = ' + lab1A + ', b = ' + lab1B + ', x = ' + lab1X + '</code> và gán từng hộp biến. ' +
        'Theo em, hộp bẫy <code>double d = a / b</code> sẽ chứa thương thực hay thương nguyên? Bấm <b>Chạy từng bước</b> để xem máy gán từng hộp, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- chế độ tràn số --- */
  const run = lab1Overflow(lab1P, lab1Q);
  const step = stepping ? run.steps[stepPos] : null;
  const cur = stepping ? step.type : '';
  const prodNum = Number(BigInt(run.prod));
  const ratio = Math.abs(prodNum) / LAB1_INT_MAX;
  /* Bước 0: thanh đo chưa chạy, chưa lộ tích có tràn hay không. */
  $('lab1BarFill').style.width = stepping ? Math.min(100, ratio * 100) + '%' : '0%';
  $('lab1BarFill').classList.toggle('is-over', stepping && run.overflow);
  $('lab1BarNote').textContent = !stepping
    ? 'Thanh đo độ lớn của tích so với sức chứa hộp int sẽ chạy khi bấm Chạy từng bước.'
    : run.overflow
      ? 'Tích đúng ' + run.prod + ' lớn gấp khoảng ' + (ratio >= 100 ? Math.round(ratio) : ratio.toFixed(2)) +
        ' lần giới hạn int (2.147.483.647) — hộp int đựng không vừa.'
      : 'Tích đúng ' + run.prod + ' nằm trong khoảng int [−2.147.483.648, 2.147.483.647] — hộp int đựng vừa.';
  $('lab1Vars').innerHTML = labqVarsHtml([
    { type: 'int', name: 'p', value: lab1P, cls: cur === 'decl' ? 'is-current' : 'is-filled', tag: cur === 'decl' ? 'khai báo' : '' },
    { type: 'int', name: 'q', value: lab1Q, cls: cur === 'decl' ? 'is-current' : 'is-filled', tag: cur === 'decl' ? 'khai báo' : '' },
    {
      type: 'int', name: 'tichInt',
      value: (stepping && (cur === 'mulInt' || cur === 'mulLL')) ? run.wrapped : '?',
      cls: cur === 'mulInt' ? 'is-current' : (stepping && cur === 'mulLL' ? (run.overflow ? 'is-wrong' : 'is-filled') : ''),
      tag: run.overflow && stepping && cur !== 'decl' ? 'TRÀN — sai!' : (cur === 'mulInt' ? 'vừa nhân' : ''),
    },
    {
      type: 'long long', name: 'tichLL',
      value: (stepping && cur === 'mulLL') ? run.prod : '?',
      cls: cur === 'mulLL' ? 'is-current' : '',
      tag: cur === 'mulLL' ? 'vừa nhân' : '',
    },
  ]);
  $('lab1Code').innerHTML = labqCodeHtml(lab1OverLines(), stepping ? LAB1_OVER_LINE[step.type] : -1);
  if (stepping) {
    $('lab1Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'decl') {
      bubble.innerHTML = 'Hai hộp <code>int p = ' + lab1P + '</code>, <code>int q = ' + lab1Q + '</code> — từng số một thì đựng vừa hộp <code>int</code>. Vấn đề nằm ở <b>tích</b> của chúng, bấm <b>Bước tiếp</b> để nhân thử.';
    } else if (step.type === 'mulInt') {
      bubble.innerHTML = run.overflow
        ? '<code>p * q</code> nhân bằng <code>int</code>: tích đúng là <code>' + run.prod + '</code>, vượt xa giới hạn <code>2.147.483.647</code> nên <b>tràn số</b>! Hộp <code>int</code> không chứa nổi — C++ coi tràn số nguyên có dấu là hành vi không xác định, kết quả "sai bét, không đoán được" như bài giảng. Số <code>' + run.wrapped + '</code> trong hộp là dạng sai điển hình khi máy vòng quanh bù-2 (thậm chí thành số âm dù hai số đều dương!).'
        : '<code>p * q = ' + run.prod + '</code> vẫn nằm trong khoảng <code>int</code> nên hộp <code>tichInt</code> chứa đúng. Nhưng chỉ cần hai số lớn thêm một chút là tràn — thử preset <b>Sát giới hạn</b> xem.';
    } else if (step.type === 'mulLL') {
      bubble.innerHTML = '<code>(long long)p * q = ' + run.prod + '</code> — đúng! Ép kiểu <code>p</code> sang <code>long long</code> <b>trước khi nhân</b> thì phép nhân diễn ra trong hộp lớn (chứa tới khoảng 9 tỉ tỉ). Nhớ mẹo của bài: <b>cứ nghi ngờ tràn số là chuyển sang long long</b>.';
    }
    result.innerHTML = stepPos === run.steps.length - 1
      ? '<b>Kết quả:</b> tích đúng là <b>' + run.prod + '</b>. Nhân bằng <code>int</code>: <b>' + run.wrapped + '</b>' +
        (run.overflow ? ' (tràn, sai)' : ' (vừa, đúng)') + '. Nhân bằng <code>long long</code>: <b>' + run.prod + '</b> (đúng).'
      : 'Thanh ở trên cho thấy độ lớn của tích so với sức chứa hộp <code>int</code>.';
  } else {
    $('lab1Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: nhân <code>p = ' + lab1P + '</code> với <code>q = ' + lab1Q + '</code> bằng <code>int</code> và bằng <code>long long</code>. ' +
      'Theo em, tích có vừa hộp <code>int</code> (tối đa 2.147.483.647) không? Bấm <b>Chạy từng bước</b> để xem từng phép nhân, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab1SyncInputs() {
  $('lab1ANum').value = lab1A;
  $('lab1ARange').value = Math.max(-20, Math.min(20, lab1A));
  $('lab1BNum').value = lab1B;
  $('lab1BRange').value = Math.max(-20, Math.min(20, lab1B));
  $('lab1XNum').value = lab1X;
  $('lab1PNum').value = lab1P;
  $('lab1QNum').value = lab1Q;
}
function lab1Changed(sync) {
  if (sync) lab1SyncInputs();
  if (lab1Stepper) lab1Stepper.reset();
  lab1Render();
}
function lab1Destroy() {
  if (lab1Stepper) { lab1Stepper.destroy(); lab1Stepper = null; }
}
function lab1Init() {
  if (!$('lab1Vars')) return;
  lab1Destroy();
  lab1Stepper = makeLabStepper({
    btn: $('lab1Step'), backBtn: $('lab1Back'), resetBtn: $('lab1Reset'), revealBtn: $('lab1Reveal'),
    total: () => lab1Mode === 'calc' ? lab1Calc(lab1A, lab1B, lab1X).steps.length : lab1Overflow(lab1P, lab1Q).steps.length,
    onStep: (i) => lab1Render(i),
    onReset: () => lab1Render(),
  });
  document.querySelectorAll('#lab1Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab1Mode = b.dataset.mode; lab1Changed(false); });
  });
  bindLabNum($('lab1ANum'), { min: -99, max: 99, get: () => lab1A, set: (v) => { lab1A = v; $('lab1ARange').value = Math.max(-20, Math.min(20, v)); lab1Changed(false); } });
  bindLabNum($('lab1BNum'), { min: -99, max: 99, get: () => lab1B, set: (v) => { lab1B = v; $('lab1BRange').value = Math.max(-20, Math.min(20, v)); lab1Changed(false); } });
  $('lab1ARange').addEventListener('input', function () { lab1A = parseInt(this.value, 10); $('lab1ANum').value = lab1A; lab1Changed(false); });
  $('lab1BRange').addEventListener('input', function () { lab1B = parseInt(this.value, 10); $('lab1BNum').value = lab1B; lab1Changed(false); });
  bindLabDec($('lab1XNum'), { min: -999.9, max: 999.9, get: () => lab1X, set: (v) => { lab1X = v; lab1Changed(false); } });
  bindLabNum($('lab1PNum'), { min: LAB1_INT_MIN, max: LAB1_INT_MAX, get: () => lab1P, set: (v) => { lab1P = v; lab1Changed(false); } });
  bindLabNum($('lab1QNum'), { min: LAB1_INT_MIN, max: LAB1_INT_MAX, get: () => lab1Q, set: (v) => { lab1Q = v; lab1Changed(false); } });
  $('lab1PresetSample').addEventListener('click', () => { lab1A = 7; lab1B = 3; lab1X = 3.9; lab1Changed(true); });
  $('lab1PresetTrap').addEventListener('click', () => { lab1A = 5; lab1B = 2; lab1Changed(true); });
  $('lab1PresetNeg').addEventListener('click', () => { lab1A = -7; lab1B = 3; lab1Changed(true); });
  $('lab1PresetZero').addEventListener('click', () => { lab1B = 0; lab1Changed(true); });
  $('lab1PresetBig').addEventListener('click', () => { lab1P = 1000000000; lab1Q = 1000000000; lab1Changed(true); });
  $('lab1PresetEdge').addEventListener('click', () => { lab1P = 46341; lab1Q = 46341; lab1Changed(true); });
  $('lab1PresetFit').addEventListener('click', () => { lab1P = 46340; lab1Q = 46340; lab1Changed(true); });
  $('lab1PresetSmall').addEventListener('click', () => { lab1P = 100; lab1Q = 200; lab1Changed(true); });
  lab1SyncInputs();
  lab1Render();
}

/* ================= Bài 3: rẽ nhánh ================= */
let lab3Mode = 'classify';
let lab3S = 8.5;
let lab3Order = 'desc';
let lab3Else = true;
let lab3N = 1;
let lab3Forget = false;
let lab3A0 = 3;
let lab3Stepper = null;

function lab3LabHtml() {
  return `
    <div id="sec-lab3">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa điểm số, thứ tự ngưỡng hay giá trị <code>n</code> rồi chạy từng bước để xem máy hỏi từng điều kiện và rẽ vào đúng một nhánh như thế nào, hoặc bấm Hiện đáp án để xem đường máy chọn ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm rẽ nhánh if-else và switch">
        <div class="l15-lab-top">
          <div class="l15-badge">3</div>
          <div>
            <h4>Máy chọn đường: if-else, switch và bẫy dấu =</h4>
            <p>Xếp loại theo mã mẫu: <code>s &gt;= 8</code> Giỏi, <code>s &gt;= 6.5</code> Khá, <code>s &gt;= 5</code> Trung bình, còn lại Yếu.
               Máy hỏi từ trên xuống, gặp điều kiện <b>đúng đầu tiên</b> thì vào nhánh đó và dừng — nên thứ tự ngưỡng rất quan trọng.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab3Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab3Modes" role="group" aria-label="Chọn xếp loại, switch hay bẫy dấu bằng">
            <button type="button" data-mode="classify">Xếp loại if-else</button>
            <button type="button" data-mode="switch">switch &amp; break</button>
            <button type="button" data-mode="assign">Bẫy dấu =</button>
          </div>
        </div>
        <div class="labx-params" id="lab3ClassifyParams">
          <label for="lab3SNum">điểm s =</label>
          <input type="text" inputmode="decimal" id="lab3SNum" value="8.5" aria-label="Điểm số s">
          <input type="range" id="lab3SRange" value="8.5" min="0" max="10" step="0.1" aria-label="Kéo để đổi điểm">
          <span class="laby-param-label">Thứ tự ngưỡng:</span>
          <div class="laby-seg" id="lab3OrderSeg" role="group" aria-label="Chọn thứ tự kiểm tra ngưỡng">
            <button type="button" data-order="desc">Đúng: cao → thấp</button>
            <button type="button" data-order="asc">Sai: thấp → cao</button>
          </div>
          <span class="laby-param-label">Nhánh else:</span>
          <div class="laby-seg" id="lab3ElseSeg" role="group" aria-label="Chọn có hay thiếu nhánh else">
            <button type="button" data-else="1">Có else</button>
            <button type="button" data-else="0">Thiếu else</button>
          </div>
        </div>
        <div class="labx-params" id="lab3SwitchParams" hidden>
          <label for="lab3NNum">n =</label>
          <input type="number" id="lab3NNum" value="1" min="0" max="9" step="1" aria-label="Giá trị n">
          <input type="range" id="lab3NRange" value="1" min="0" max="5" step="1" aria-label="Kéo để đổi n">
          <span class="laby-param-label">break ở case 1:</span>
          <div class="laby-seg" id="lab3BreakSeg" role="group" aria-label="Chọn có break hay quên break">
            <button type="button" data-forget="0">Có break</button>
            <button type="button" data-forget="1">Quên break</button>
          </div>
        </div>
        <div class="labx-params" id="lab3AssignParams" hidden>
          <label for="lab3ANum">a ban đầu =</label>
          <input type="number" id="lab3ANum" value="3" min="-99" max="99" step="1" aria-label="Giá trị a ban đầu">
          <input type="range" id="lab3ARange" value="3" min="-9" max="9" step="1" aria-label="Kéo để đổi a">
          <span class="labx-formula">so sánh if (a = 5) với if (a == 5)</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab3ZoneLabel">Sơ đồ chọn đường <span class="l15-hint">— máy hỏi từ trên xuống, nhánh xanh đậm là đường máy chọn</span></div>
          <div id="lab3Zone"></div>
          <div id="lab3Code"></div>
          <div class="l15-arr-tools" id="lab3ClassifyTools">
            <button class="l15-tool" id="lab3Preset85" type="button">Mẫu bài giảng s = 8.5</button>
            <button class="l15-tool" id="lab3Preset72" type="button">s = 7.2</button>
            <button class="l15-tool" id="lab3Preset4" type="button">s = 4</button>
            <button class="l15-tool" id="lab3PresetEdge" type="button">Đúng biên s = 6.5</button>
          </div>
          <div class="l15-arr-tools" id="lab3SwitchTools" hidden>
            <button class="l15-tool" id="lab3PresetN1" type="button">n = 1</button>
            <button class="l15-tool" id="lab3PresetN2" type="button">n = 2</button>
            <button class="l15-tool" id="lab3PresetN5" type="button">n = 5 (vào default)</button>
          </div>
          <div class="l15-arr-tools" id="lab3AssignTools" hidden>
            <button class="l15-tool" id="lab3PresetA3" type="button">a = 3</button>
            <button class="l15-tool" id="lab3PresetA5" type="button">a = 5</button>
            <button class="l15-tool" id="lab3PresetA0" type="button">a = 0</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab3Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab3Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab3Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab3Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab3Info"></span>
        </div>
        <div class="labx-result" id="lab3Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt <code>s = 8.5</code> rồi đổi <b>Thứ tự ngưỡng</b> sang "Sai: thấp → cao": máy in loại gì? Vì sao nhánh Giỏi không bao giờ tới lượt?</li>
          <li>Tắt nhánh <b>else</b> rồi đặt <code>s = 4</code>: chương trình in gì? Nhánh <code>else</code> đóng vai trò gì trong mã mẫu?</li>
          <li>Sang <b>switch</b>, đặt <code>n = 1</code> và chọn "Quên break": kết quả in ra là gì? Đặt <code>n = 2</code> thì quên break ở case 1 còn ảnh hưởng không, vì sao?</li>
        </ol>
      </section>
    </div>`;
}

function lab3ClassifyLines() {
  const chain = lab3Order === 'asc'
    ? [{ t: 5, label: 'Trung binh' }, { t: 6.5, label: 'Kha' }, { t: 8, label: 'Gioi' }]
    : [{ t: 8, label: 'Gioi' }, { t: 6.5, label: 'Kha' }, { t: 5, label: 'Trung binh' }];
  const lines = ['double s = ' + lab3S + ';'];
  chain.forEach((c, i) => {
    lines.push((i === 0 ? 'if' : 'else if') + ' (s >= ' + c.t + ') cout << "' + c.label + '";');
  });
  if (lab3Else) lines.push('else cout << "Yeu";');
  else lines.push('// (thiếu else: mọi điều kiện sai thì không in gì)');
  return lines;
}
function lab3SwitchLines() {
  return [
    'int n = ' + lab3N + ';',
    'switch (n) {',
    '  case 1: cout << "A";' + (lab3Forget ? '  // QUÊN break!' : ' break;'),
    '  case 2: cout << "B"; break;',
    '  case 3: cout << "C"; break;',
    '  default: cout << "khac";',
    '}',
  ];
}
function lab3AssignLines() {
  return [
    'int a = ' + lab3A0 + ';',
    'if (a = 5)  { /* nhánh 1 */ }  // dấu = : GÁN',
    'if (a == 5) { /* nhánh 2 */ }  // dấu == : SO SÁNH',
  ];
}

function lab3Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab3Modes', 'mode', lab3Mode);
  $('lab3ClassifyParams').hidden = lab3Mode !== 'classify';
  $('lab3SwitchParams').hidden = lab3Mode !== 'switch';
  $('lab3AssignParams').hidden = lab3Mode !== 'assign';
  $('lab3ClassifyTools').hidden = lab3Mode !== 'classify';
  $('lab3SwitchTools').hidden = lab3Mode !== 'switch';
  $('lab3AssignTools').hidden = lab3Mode !== 'assign';
  const bubble = $('lab3Bubble');
  const result = $('lab3Result');
  const zone = $('lab3Zone');
  if (lab3Mode === 'classify') {
    const run = lab3Classify(lab3S, lab3Order, lab3Else);
    const step = stepping ? run.steps[stepPos] : null;
    /* Bước 0: máy chưa hỏi điều kiện nào. */
    const checkedUpTo = stepping ? stepPos : -1;
    const rows = run.chain.map((c, i) => {
      let cls = 'labq-branch';
      let state = 'chưa hỏi';
      const st = run.steps[i];
      const asked = st && st.type === 'check' && i <= checkedUpTo;
      if (asked && st.ok) { cls += ' is-chosen'; state = 'ĐÚNG → vào nhánh này, dừng'; }
      else if (asked) { cls += ' is-false'; state = 'SAI → hỏi tiếp'; }
      else if (stepping && run.chosen >= 0 && i > run.chosen && checkedUpTo >= run.chosen) { cls += ' is-skipped'; state = 'không hỏi nữa'; }
      if (stepping && step.type === 'check' && step.i === i) cls += ' is-current';
      return '<div class="' + cls + '"><span class="labq-branch-cond">' + (i === 0 ? 'if' : 'else if') +
        ' (s &gt;= ' + c.t + ')</span><span class="labq-branch-arrow">→</span>' +
        '<span class="labq-branch-label">' + c.label + '</span>' +
        '<span class="labq-branch-state">' + state + '</span></div>';
    });
    let elseCls = 'labq-branch is-else';
    let elseState = 'chưa tới';
    if (run.chosen < 0) {
      const elseReached = stepping && step.type === 'else';
      if (elseReached && lab3Else) { elseCls += ' is-chosen'; elseState = 'mọi điều kiện đều sai → vào else'; }
      else if (elseReached) { elseCls += ' is-missing'; elseState = 'THIẾU else → không in gì!'; }
      if (stepping && step.type === 'else') elseCls += ' is-current';
    } else if (stepping && checkedUpTo >= run.chosen) {
      elseCls += ' is-skipped'; elseState = 'không cần tới';
    }
    rows.push('<div class="' + elseCls + '"><span class="labq-branch-cond">else</span><span class="labq-branch-arrow">→</span>' +
      '<span class="labq-branch-label">Yeu</span><span class="labq-branch-state">' + elseState + '</span></div>');
    zone.innerHTML = rows.join('');
    $('lab3ZoneLabel').innerHTML = 'Sơ đồ chọn đường <span class="l15-hint">— máy hỏi từ trên xuống, nhánh xanh đậm là đường máy chọn</span>';
    const activeLine = !stepping ? -1 : (step.type === 'check' ? step.i + 1 : run.chain.length + 1);
    $('lab3Code').innerHTML = labqCodeHtml(lab3ClassifyLines(), activeLine);
    if (stepping) {
      $('lab3Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'check') {
        bubble.innerHTML = 'Máy hỏi: <code>' + lab3S + ' &gt;= ' + step.t + '</code> đúng không? ' +
          (step.ok
            ? '<b>Đúng!</b> Máy vào nhánh này, in <code>"' + step.label + '"</code> và <b>dừng luôn</b> — các nhánh phía dưới không được hỏi nữa. Đó là lý do một điểm số chỉ nhận đúng một loại.'
            : '<b>Sai.</b> Máy bỏ qua nhánh này và hỏi tiếp điều kiện phía dưới.');
      } else {
        bubble.innerHTML = lab3Else
          ? 'Mọi điều kiện đều sai nên máy rơi xuống <code>else</code> — đường đi cuối cùng, chỉ chạy khi không nhánh nào phía trên đúng — và in <code>"Yeu"</code>.'
          : '<b>Mọi điều kiện đều sai mà không có <code>else</code></b> nên chương trình <b>không in gì cả</b>! Thiếu <code>else</code> là bẫy lặng lẽ: học sinh điểm dưới 5 sẽ không nhận được loại nào. Mã mẫu luôn có <code>else</code> để mọi điểm đều có kết quả.';
      }
      const lastStep = stepPos === run.steps.length - 1;
      result.innerHTML = lastStep
        ? (run.result
          ? '<b>Kết quả:</b> s = ' + lab3S + ' → in <b>"' + run.result + '"</b>' +
            (lab3Order === 'asc' && run.result === 'Trung binh' && lab3S >= 8
              ? ' — <b>sai loại!</b> Vì kiểm tra ngưỡng thấp trước nên điểm cao cũng thỏa nhánh đầu tiên. Phải kiểm tra ngưỡng cao trước, thấp sau như mã mẫu.'
              : '.')
          : '<b>Kết quả:</b> s = ' + lab3S + ' → <b>không in gì</b> vì thiếu nhánh else.')
        : 'Máy đang hỏi từng điều kiện từ trên xuống. Nhánh cam đỏ là điều kiện đang được hỏi.';
    } else {
      $('lab3Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: máy xét điểm <code>s = ' + lab3S + '</code> qua chuỗi <code>if / else if / else</code> để in loại. ' +
        'Theo em, máy sẽ in loại gì? Bấm <b>Chạy từng bước</b> để nghe máy hỏi từng điều kiện, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  if (lab3Mode === 'switch') {
    const run = lab3Switch(lab3N, lab3Forget);
    const step = stepping ? run.steps[stepPos] : null;
    /* Bước 0: switch chưa nhảy tới case nào. */
    const runUpTo = stepping ? stepPos : -1;
    const rows = LAB3_CASES.map((c, i) => {
      let cls = 'labq-branch';
      let state = stepping ? 'không khớp' : 'chưa chạy';
      const stIdx = run.steps.findIndex((s) => s.type === 'run' && s.caseIdx === i);
      const ran = stIdx >= 0 && stIdx <= runUpTo;
      if (ran) {
        const st = run.steps[stIdx];
        cls += st.breakAfter ? ' is-chosen' : ' is-fall';
        state = 'in "' + c.out + '"' + (st.breakAfter ? ' → break, thoát switch' : ' → không có break, RƠI XUYÊN xuống case dưới!');
      } else if (stepping && run.matched === i) {
        cls += ' is-current'; state = 'khớp n = ' + lab3N + ', sắp chạy';
      } else if (stepping && run.matched >= 0 && i < run.matched) {
        cls += ' is-skipped'; state = 'bỏ qua (switch nhảy thẳng tới case khớp)';
      }
      if (stepping && step.type === 'run' && step.caseIdx === i) cls += ' is-current';
      if (stepping && step.type === 'match' && run.matched === i) cls += ' is-current';
      return '<div class="' + cls + '"><span class="labq-branch-cond">case ' + c.v + ':</span>' +
        '<span class="labq-branch-arrow">→</span><span class="labq-branch-label">"' + c.out + '"' +
        (lab3Forget && i === 0 ? ' (thiếu break)' : '') + '</span>' +
        '<span class="labq-branch-state">' + state + '</span></div>';
    });
    let defCls = 'labq-branch is-else';
    let defState = 'chỉ chạy khi không case nào khớp';
    if (run.matched < 0) {
      const ran = stepping && runUpTo >= 1;
      if (ran) { defCls += ' is-chosen'; defState = 'không case nào khớp → vào default'; }
      if (stepping && step.type === 'run' && step.caseIdx === -1) defCls += ' is-current';
    } else if (stepping) defCls += ' is-skipped';
    rows.push('<div class="' + defCls + '"><span class="labq-branch-cond">default:</span><span class="labq-branch-arrow">→</span>' +
      '<span class="labq-branch-label">"khac"</span><span class="labq-branch-state">' + defState + '</span></div>');
    zone.innerHTML = rows.join('');
    $('lab3ZoneLabel').innerHTML = 'Các case của switch <span class="l15-hint">— switch nhảy thẳng tới case khớp, gặp break mới thoát</span>';
    const activeLine = !stepping ? -1 : (step.type === 'match' ? 1 : (step.caseIdx < 0 ? 5 : step.caseIdx + 2));
    $('lab3Code').innerHTML = labqCodeHtml(lab3SwitchLines(), activeLine);
    const shownOut = stepping
      ? run.steps.slice(0, stepPos + 1).filter((s) => s.type === 'run').map((s) => s.out).join('')
      : run.output;
    if (stepping) {
      $('lab3Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'match') {
        bubble.innerHTML = run.matched >= 0
          ? '<code>switch (n)</code> với <code>n = ' + lab3N + '</code>: máy <b>nhảy thẳng</b> tới <code>case ' + lab3N + '</code>, bỏ qua các case phía trên. Khác <code>if-else</code> hỏi lần lượt, <code>switch</code> so một biến với các giá trị cụ thể.'
          : '<code>n = ' + lab3N + '</code> không khớp case nào (1, 2, 3) nên máy nhảy vào <code>default</code> — đường dự phòng của switch.';
      } else if (step.caseIdx < 0) {
        bubble.innerHTML = '<code>default</code> in <code>"khac"</code> rồi kết thúc switch.';
      } else {
        bubble.innerHTML = '<code>case ' + LAB3_CASES[step.caseIdx].v + '</code> in <code>"' + step.out + '"</code>' +
          (step.breakAfter
            ? ' rồi gặp <code>break</code> — thoát khỏi switch ngay, các case dưới không chạy.'
            : ' nhưng <b>không có <code>break</code></b> nên máy <b>rơi xuyên</b> xuống case tiếp theo và chạy tiếp như thể case đó cũng khớp! Đây là bẫy kinh điển của switch: mỗi case nhớ viết <code>break</code>, trừ khi cố tình muốn rơi xuyên.');
      }
      result.innerHTML = stepPos === run.steps.length - 1
        ? '<b>Kết quả:</b> chương trình in <b>"' + run.output + '"</b>' +
          (lab3Forget && run.output === 'AB' ? ' — đúng bẫy của bài giảng: quên break ở case 1 nên in thêm B.' : '.')
        : 'Đã in tới đây: <b>"' + (shownOut || '(chưa in gì)') + '"</b>.';
    } else {
      $('lab3Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: <code>switch (n)</code> với <code>n = ' + lab3N + '</code>' + (lab3Forget ? ' và <b>quên break ở case 1</b>' : '') +
        ' sẽ in ra chữ gì? Bấm <b>Chạy từng bước</b> để xem switch nhảy tới case khớp, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- bẫy dấu = --- */
  const run = lab3Assign(lab3A0);
  const step = stepping ? run.steps[stepPos] : null;
  const aShown = stepping && stepPos >= 1 ? 5 : lab3A0;
  zone.innerHTML = labqVarsHtml([
    {
      type: 'int', name: 'a', value: aShown,
      cls: stepping && step.type === 'assign' ? 'is-current' : 'is-filled',
      tag: stepping && step.type === 'assign' ? 'vừa bị gán thành 5!' : 'ban đầu ' + lab3A0,
    },
  ]) +
    '<div class="labq-branch' + (stepping && step.type === 'assign' ? ' is-fall is-current' : '') + '">' +
    '<span class="labq-branch-cond">if (a = 5)</span><span class="labq-branch-arrow">→</span>' +
    '<span class="labq-branch-label">GÁN rồi coi là ĐÚNG</span>' +
    '<span class="labq-branch-state">' + (!stepping || stepPos < 1 ? 'chưa xét' : 'a thành 5, điều kiện nhận 5 ≠ 0 → nhánh luôn chạy') + '</span></div>' +
    '<div class="labq-branch' + (stepping && step.type === 'compare' ? ' is-current' : '') + (run.compareRuns && stepping && stepPos >= 2 ? ' is-chosen' : '') + '">' +
    '<span class="labq-branch-cond">if (a == 5)</span><span class="labq-branch-arrow">→</span>' +
    '<span class="labq-branch-label">SO SÁNH, a giữ nguyên</span>' +
    '<span class="labq-branch-state">' + (!stepping || stepPos < 2 ? 'chưa xét' : (run.compareRuns ? lab3A0 + ' == 5 đúng → vào nhánh' : lab3A0 + ' == 5 sai → bỏ qua nhánh')) + '</span></div>';
  $('lab3ZoneLabel').innerHTML = 'Hộp a và hai cách viết điều kiện <span class="l15-hint">— một dấu = là gán, hai dấu == mới là so sánh</span>';
  $('lab3Code').innerHTML = labqCodeHtml(lab3AssignLines(), !stepping ? -1 : (step.type === 'start' ? 0 : step.type === 'assign' ? 1 : 2));
  if (stepping) {
    $('lab3Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'start') {
      bubble.innerHTML = 'Ban đầu hộp <code>a</code> chứa <code>' + lab3A0 + '</code>. Ta xét hai cách viết điều kiện trên cùng giá trị ban đầu này: <code>if (a = 5)</code> và <code>if (a == 5)</code>.';
    } else if (step.type === 'assign') {
      bubble.innerHTML = '<code>if (a = 5)</code>: dấu <code>=</code> là <b>phép gán</b> — máy gán luôn <code>a = 5</code> (hộp a vừa đổi thành 5!) rồi lấy giá trị vừa gán là <code>5</code> làm điều kiện. <code>5</code> khác 0 nên điều kiện <b>luôn đúng</b>, nhánh if chạy bất kể a ban đầu là bao nhiêu. Đây không phải kiểm tra!';
    } else {
      bubble.innerHTML = '<code>if (a == 5)</code> với <code>a = ' + lab3A0 + '</code> ban đầu: dấu <code>==</code> chỉ <b>so sánh</b>, hộp a không bị đụng vào. ' +
        (run.compareRuns
          ? 'Vì <code>' + lab3A0 + ' == 5</code> đúng nên nhánh chạy — lần này cả hai cách viết cho cùng kết quả "vào nhánh", nhưng cách viết sai vẫn đã âm thầm sửa a.'
          : 'Vì <code>' + lab3A0 + ' == 5</code> sai nên nhánh bị bỏ qua — đúng ý "kiểm tra a có bằng 5 không". Cách viết một dấu = ở bước trước đã cho kết quả ngược lại!');
    }
    result.innerHTML = stepPos === run.steps.length - 1
      ? '<b>Kết quả:</b> <code>if (a = 5)</code> luôn vào nhánh (và sửa a thành 5); <code>if (a == 5)</code> ' +
        (run.compareRuns ? 'vào nhánh vì a = 5 thật.' : 'bỏ qua nhánh vì a = ' + lab3A0 + ' ≠ 5.') +
        ' Muốn kiểm tra bằng nhau luôn viết <b>==</b>.'
      : 'Chú ý hộp <code>a</code>: cách viết sai sẽ sửa luôn giá trị trong hộp.';
  } else {
    $('lab3Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: với <code>a = ' + lab3A0 + '</code>, hai cách viết <code>if (a = 5)</code> và <code>if (a == 5)</code> khác nhau thế nào? ' +
      'Bấm <b>Chạy từng bước</b> để xem hộp a có bị sửa ngay trong điều kiện không, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab3SyncInputs() {
  $('lab3SNum').value = lab3S;
  $('lab3SRange').value = lab3S;
  $('lab3NNum').value = lab3N;
  $('lab3NRange').value = Math.min(5, lab3N);
  $('lab3ANum').value = lab3A0;
  $('lab3ARange').value = Math.max(-9, Math.min(9, lab3A0));
}
function lab3Changed(sync) {
  labzSegSync('lab3OrderSeg', 'order', lab3Order);
  labzSegSync('lab3ElseSeg', 'else', lab3Else ? '1' : '0');
  labzSegSync('lab3BreakSeg', 'forget', lab3Forget ? '1' : '0');
  if (sync) lab3SyncInputs();
  if (lab3Stepper) lab3Stepper.reset();
  lab3Render();
}
function lab3Destroy() {
  if (lab3Stepper) { lab3Stepper.destroy(); lab3Stepper = null; }
}
function lab3Init() {
  if (!$('lab3Zone')) return;
  lab3Destroy();
  lab3Stepper = makeLabStepper({
    btn: $('lab3Step'), backBtn: $('lab3Back'), resetBtn: $('lab3Reset'), revealBtn: $('lab3Reveal'),
    total: () => lab3Mode === 'classify'
      ? lab3Classify(lab3S, lab3Order, lab3Else).steps.length
      : lab3Mode === 'switch' ? lab3Switch(lab3N, lab3Forget).steps.length : lab3Assign(lab3A0).steps.length,
    onStep: (i) => lab3Render(i),
    onReset: () => lab3Render(),
  });
  document.querySelectorAll('#lab3Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab3Mode = b.dataset.mode; lab3Changed(false); });
  });
  document.querySelectorAll('#lab3OrderSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab3Order = b.dataset.order; lab3Changed(false); });
  });
  document.querySelectorAll('#lab3ElseSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab3Else = b.dataset.else === '1'; lab3Changed(false); });
  });
  document.querySelectorAll('#lab3BreakSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab3Forget = b.dataset.forget === '1'; lab3Changed(false); });
  });
  bindLabDec($('lab3SNum'), { min: 0, max: 10, get: () => lab3S, set: (v) => { lab3S = v; $('lab3SRange').value = v; lab3Changed(false); } });
  $('lab3SRange').addEventListener('input', function () { lab3S = parseFloat(this.value); $('lab3SNum').value = lab3S; lab3Changed(false); });
  bindLabNum($('lab3NNum'), { min: 0, max: 9, get: () => lab3N, set: (v) => { lab3N = v; $('lab3NRange').value = Math.min(5, v); lab3Changed(false); } });
  $('lab3NRange').addEventListener('input', function () { lab3N = parseInt(this.value, 10); $('lab3NNum').value = lab3N; lab3Changed(false); });
  bindLabNum($('lab3ANum'), { min: -99, max: 99, get: () => lab3A0, set: (v) => { lab3A0 = v; $('lab3ARange').value = Math.max(-9, Math.min(9, v)); lab3Changed(false); } });
  $('lab3ARange').addEventListener('input', function () { lab3A0 = parseInt(this.value, 10); $('lab3ANum').value = lab3A0; lab3Changed(false); });
  $('lab3Preset85').addEventListener('click', () => { lab3S = 8.5; lab3Changed(true); });
  $('lab3Preset72').addEventListener('click', () => { lab3S = 7.2; lab3Changed(true); });
  $('lab3Preset4').addEventListener('click', () => { lab3S = 4; lab3Changed(true); });
  $('lab3PresetEdge').addEventListener('click', () => { lab3S = 6.5; lab3Changed(true); });
  $('lab3PresetN1').addEventListener('click', () => { lab3N = 1; lab3Changed(true); });
  $('lab3PresetN2').addEventListener('click', () => { lab3N = 2; lab3Changed(true); });
  $('lab3PresetN5').addEventListener('click', () => { lab3N = 5; lab3Changed(true); });
  $('lab3PresetA3').addEventListener('click', () => { lab3A0 = 3; lab3Changed(true); });
  $('lab3PresetA5').addEventListener('click', () => { lab3A0 = 5; lab3Changed(true); });
  $('lab3PresetA0').addEventListener('click', () => { lab3A0 = 0; lab3Changed(true); });
  lab3SyncInputs();
  lab3Changed(false);
}


/* ================= Bài 4: vòng lặp ================= */
let lab4Mode = 'for';
let lab4N = 10;
let lab4K = 3;
let lab4BC = 'continue';
let lab4Fix = false;
let lab4Stepper = null;

function lab4LabHtml() {
  return `
    <div id="sec-lab4">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa <code>n</code> rồi chạy từng bước để xem <code>i</code>, <code>sum</code>, <code>dem</code> đổi sau mỗi vòng,
         đối chiếu <code>for</code> với <code>while</code> và thử bẫy vòng lặp vô hạn một cách an toàn, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm vòng lặp for và while">
        <div class="l15-lab-top">
          <div class="l15-badge">4</div>
          <div>
            <h4>Tính tổng và đếm số chẵn bằng vòng lặp</h4>
            <p>Bài toán mẫu: <code>sum = 1 + 2 + … + n</code>, <code>dem</code> đếm số chẵn. <code>for</code> dùng khi biết trước số lần lặp,
               <code>while</code> khi chỉ biết điều kiện dừng — cả hai cho cùng kết quả nếu viết đúng. Quên tăng biến đếm trong <code>while</code> thì máy chạy mãi không dừng!</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab4Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab4Modes" role="group" aria-label="Chọn for, đối chiếu while, bẫy vô hạn hay break continue">
            <button type="button" data-mode="for">for từng vòng</button>
            <button type="button" data-mode="compare">for đối chiếu while</button>
            <button type="button" data-mode="trap">Bẫy vô hạn (an toàn)</button>
            <button type="button" data-mode="breakcont">break &amp; continue</button>
          </div>
        </div>
        <div class="labx-params" id="lab4NParams">
          <label for="lab4NNum">n =</label>
          <input type="number" id="lab4NNum" value="10" min="0" max="30" step="1" aria-label="Giá trị n">
          <input type="range" id="lab4NRange" value="10" min="0" max="30" step="1" aria-label="Kéo để đổi n">
          <span class="labx-formula">sum = n(n+1)/2 · dem = ⌊n/2⌋</span>
        </div>
        <div class="labx-params" id="lab4TrapParams" hidden>
          <span class="laby-param-label">Dòng i++ trong while:</span>
          <div class="laby-seg" id="lab4FixSeg" role="group" aria-label="Chọn quên i cộng cộng hay đã sửa">
            <button type="button" data-fix="0">Quên i++ (bẫy)</button>
            <button type="button" data-fix="1">Đã thêm i++ (sửa đúng)</button>
          </div>
          <span class="labx-formula">lab tự dừng sau ${LAB4_CAP} vòng để không treo trang</span>
        </div>
        <div class="labx-params" id="lab4BCParams" hidden>
          <label for="lab4KNum">gặp i ==</label>
          <input type="number" id="lab4KNum" value="3" min="1" max="12" step="1" aria-label="Giá trị i kích hoạt">
          <div class="laby-seg" id="lab4BCSeg" role="group" aria-label="Chọn continue hay break">
            <button type="button" data-bc="continue">continue (bỏ qua)</button>
            <button type="button" data-bc="break">break (thoát hẳn)</button>
          </div>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Biến của vòng lặp <span class="l15-hint">— i là biến đếm, sum cộng dồn, dem đếm số chẵn</span></div>
          <div id="lab4Vars"></div>
          <div class="l15-arr-label labz-rowlabel" id="lab4TableLabel">Bảng chạy tay từng vòng</div>
          <div id="lab4Table"></div>
          <div id="lab4Code"></div>
          <div class="labx-warn l15-warn" id="lab4Warn" hidden></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab4PresetSample" type="button">↺ Mẫu bài giảng n = 10</button>
            <button class="l15-tool" id="lab4Preset5" type="button">n = 5</button>
            <button class="l15-tool" id="lab4Preset0" type="button">n = 0 (không vòng nào)</button>
            <button class="l15-tool" id="lab4Preset100" type="button">n = 30 (dài)</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab4Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab4Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab4Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab4Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab4Info"></span>
        </div>
        <div class="labx-result" id="lab4Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt <code>n = 5</code> rồi chạy từng bước: sau vòng <code>i = 3</code>, <code>sum</code> và <code>dem</code> bằng bao nhiêu? Vì sao <code>dem</code> không tăng ở vòng đó?</li>
          <li>Sang <b>Bẫy vô hạn</b>: khi quên <code>i++</code>, vì sao điều kiện <code>i &lt;= n</code> không bao giờ sai? Bấm "Đã thêm i++" xem vòng lặp kết thúc thế nào.</li>
          <li>Sang <b>break &amp; continue</b> với <code>n = 5, i == 3</code>: hai lựa chọn in ra hai dãy nào khác nhau? Vì sao <code>continue</code> vẫn in số 4, 5 còn <code>break</code> thì không?</li>
        </ol>
      </section>
    </div>`;
}

function lab4ForLines() {
  return [
    'long long sum = 0; int dem = 0;',
    'for (int i = 1; i <= ' + lab4N + '; i++) {',
    '    sum += i;',
    '    if (i % 2 == 0) dem++;',
    '}',
    'cout << sum << "\\n" << dem;',
  ];
}
function lab4WhileLines(fix) {
  return [
    'long long sum = 0; int dem = 0;',
    'int i = 1;',
    'while (i <= ' + lab4N + ') {',
    '    sum += i;',
    '    if (i % 2 == 0) dem++;',
    fix ? '    i++;' : '    // QUÊN i++ !!!',
    '}',
  ];
}
function lab4BCLines() {
  return [
    'for (int i = 1; i <= ' + lab4N + '; i++) {',
    '    if (i == ' + lab4K + ') ' + lab4BC + ';',
    '    cout << i;',
    '}',
  ];
}
function lab4TableHtml(run, stepPos, stepping) {
  /* Bảng hiện dần: chỉ vẽ các vòng đã chạy tới bước hiện tại;
     bước 0 chưa có vòng nào. */
  const shown = stepping ? stepPos : -1;
  let html = '<table class="labq-table"><thead><tr><th>Vòng (i)</th><th>sum += i</th><th>i chẵn?</th><th>dem</th></tr></thead><tbody>';
  if (shown < 0) {
    html += '<tr class="is-pending"><td colspan="4">Chưa chạy vòng nào — bấm Chạy từng bước để xem bảng chạy tay đầy dần.</td></tr>';
  }
  run.steps.forEach((s, idx) => {
    if (idx > shown) return;
    if (s.type === 'init') {
      html += '<tr class="' + (idx === shown ? 'is-current' : (idx < shown || !stepping ? 'is-done' : 'is-pending')) + '">' +
        '<td>khởi tạo</td><td>sum = 0</td><td>—</td><td>dem = 0</td></tr>';
    } else if (s.type === 'iter') {
      const prevSum = s.sum - s.i;
      html += '<tr class="' + (idx === shown ? 'is-current' : (idx < shown || !stepping ? 'is-done' : 'is-pending')) + '">' +
        '<td>i = ' + s.i + (s.round && run.capped ? ' (lần ' + s.round + ')' : '') + '</td>' +
        '<td>' + prevSum + ' + ' + s.i + ' = <b>' + s.sum + '</b></td>' +
        '<td>' + (s.even ? 'chẵn → dem++' : 'lẻ') + '</td>' +
        '<td>dem = <b>' + s.dem + '</b></td></tr>';
    } else if (s.type === 'end') {
      html += '<tr class="' + (idx === shown ? 'is-current' : (idx < shown || !stepping ? 'is-done' : 'is-pending')) + '">' +
        '<td>i = ' + s.i + '</td><td colspan="3">điều kiện i &lt;= ' + lab4N + ' sai → dừng vòng lặp</td></tr>';
    } else if (s.type === 'capped') {
      html += '<tr class="is-wrong"><td colspan="4">lab tự dừng sau ' + s.cap + ' vòng — i vẫn = ' + s.i + ', vòng lặp thật sẽ chạy mãi!</td></tr>';
    }
  });
  return html + '</tbody></table>';
}

function lab4Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab4Modes', 'mode', lab4Mode);
  labzSegSync('lab4FixSeg', 'fix', lab4Fix ? '1' : '0');
  labzSegSync('lab4BCSeg', 'bc', lab4BC);
  $('lab4TrapParams').hidden = lab4Mode !== 'trap';
  $('lab4BCParams').hidden = lab4Mode !== 'breakcont';
  const bubble = $('lab4Bubble');
  const result = $('lab4Result');
  const warn = $('lab4Warn');
  warn.hidden = true;
  if (lab4Mode === 'breakcont') {
    const run = lab4BreakCont(lab4N, lab4K, lab4BC);
    const step = stepping ? run.steps[stepPos] : null;
    /* Bước 0: chưa vòng nào chạy, chưa in số nào. */
    const upto = stepping ? stepPos : -1;
    $('lab4Vars').innerHTML = '<div class="labq-vars">' + run.steps.map((s, idx) => {
      let cls = 'labq-var';
      let tag = '';
      if (idx <= upto) {
        if (s.action === 'print') { cls += ' is-filled'; tag = 'đã in'; }
        else if (s.action === 'skip') { cls += ' is-wrong'; tag = 'continue: bỏ qua'; }
        else { cls += ' is-wrong'; tag = 'break: thoát'; }
      }
      if (stepping && idx === stepPos) cls += ' is-current';
      return '<span class="' + cls + '"><small>i</small><b>' + s.i + '</b>' +
        (tag ? '<span class="labx-tag">' + tag + '</span>' : '') + '</span>';
    }).join('') + '</div>';
    const printedSoFar = run.steps.slice(0, upto + 1).filter((s) => s.action === 'print').map((s) => s.i);
    $('lab4TableLabel').textContent = 'Dãy đã in ra màn hình';
    $('lab4Table').innerHTML = '<div class="labq-output">' + (printedSoFar.length ? esc(printedSoFar.join('')) : '(chưa in gì)') + '</div>';
    $('lab4Code').innerHTML = labqCodeHtml(lab4BCLines(), !stepping ? -1 : (step.action === 'print' ? 2 : 1));
    if (stepping) {
      $('lab4Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.action === 'print') {
        bubble.innerHTML = '<code>i = ' + step.i + '</code>: điều kiện <code>i == ' + lab4K + '</code> sai nên máy chạy xuống <code>cout &lt;&lt; i</code> và in <code>' + step.i + '</code>.';
      } else if (step.action === 'skip') {
        bubble.innerHTML = '<code>i = ' + step.i + '</code> đúng bằng ' + lab4K + ' nên gặp <code>continue</code>: máy <b>bỏ qua phần còn lại</b> của vòng này (không in số ' + step.i + ') và nhảy sang vòng sau với <code>i++</code>.';
      } else {
        bubble.innerHTML = '<code>i = ' + step.i + '</code> đúng bằng ' + lab4K + ' nên gặp <code>break</code>: máy <b>thoát hẳn vòng lặp ngay lập tức</b> — các vòng sau không chạy nữa. <code>break</code> là nút thoát khẩn cấp, khác <code>continue</code> chỉ bỏ qua một vòng.';
      }
      result.innerHTML = stepPos === run.steps.length - 1
        ? '<b>Kết quả:</b> chương trình in <b>' + (run.output || '(không in gì)') + '</b>' +
          (lab4BC === 'continue' && lab4K >= 1 && lab4K <= lab4N ? ' — số ' + lab4K + ' bị bỏ qua, các số sau vẫn in.' : '') +
          (lab4BC === 'break' && lab4K >= 1 && lab4K <= lab4N ? ' — dừng ngay tại i = ' + lab4K + ', các số sau không được in.' : '') +
          (lab4K > lab4N ? ' — i không bao giờ bằng ' + lab4K + ' nên ' + lab4BC + ' không kích hoạt lần nào.' : '')
        : 'Đã in tới đây: <b>' + (printedSoFar.join('') || '(chưa in gì)') + '</b>.';
    } else {
      $('lab4Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: vòng <code>for</code> in các số từ 1 tới ' + lab4N + ', nhưng khi <code>i == ' + lab4K + '</code> thì ' +
        (lab4BC === 'continue' ? '<code>continue</code> bỏ qua lần in đó.' : '<code>break</code> thoát hẳn vòng lặp.') +
        ' Theo em, chương trình in ra dãy số nào? Bấm <b>Chạy từng bước</b> để xem từng vòng, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  const isTrap = lab4Mode === 'trap';
  const run = isTrap ? lab4WhileSteps(lab4N, !lab4Fix) : lab4LoopSteps(lab4N);
  const step = stepping ? run.steps[stepPos] : null;
  /* Bước 0: chưa khởi tạo biến nào. */
  const curStep = stepping ? step : { i: '?', sum: '?', dem: '?' };
  $('lab4Vars').innerHTML = labqVarsHtml([
    { type: 'int', name: 'i', value: curStep.i, cls: stepping && step.type === 'iter' ? 'is-current' : (stepping ? 'is-filled' : ''), tag: isTrap && !lab4Fix && stepping && step.type === 'iter' ? 'không đổi!' : '' },
    { type: 'long long', name: 'sum', value: curStep.sum, cls: stepping && step.type === 'iter' ? 'is-current' : (stepping ? 'is-filled' : ''), tag: stepping && step.type === 'iter' ? 'vừa cộng' : '' },
    { type: 'int', name: 'dem', value: curStep.dem, cls: stepping && step.type === 'iter' && step.even ? 'is-current' : (stepping ? 'is-filled' : ''), tag: stepping && step.type === 'iter' && step.even ? 'vừa tăng' : '' },
  ]);
  $('lab4TableLabel').textContent = 'Bảng chạy tay từng vòng';
  $('lab4Table').innerHTML = lab4TableHtml(run, stepping ? stepPos : -1, stepping);
  if (lab4Mode === 'compare') {
    const forLine = !stepping ? -1 : (step.type === 'init' ? 0 : step.type === 'iter' ? 2 : 1);
    const whileLine = !stepping ? -1 : (step.type === 'init' ? 1 : step.type === 'iter' ? 3 : 2);
    $('lab4Code').innerHTML = '<div class="labq-two-col">' +
      '<div><div class="labq-col-title">Cách 1: for (biết trước số lần)</div>' + labqCodeHtml(lab4ForLines(), forLine) + '</div>' +
      '<div><div class="labq-col-title">Cách 2: while (biết điều kiện dừng)</div>' + labqCodeHtml(lab4WhileLines(true), whileLine) + '</div></div>';
  } else if (isTrap) {
    $('lab4Code').innerHTML = labqCodeHtml(lab4WhileLines(lab4Fix),
      !stepping ? -1 : (step.type === 'init' ? 1 : step.type === 'iter' ? (lab4Fix ? 5 : 3) : 2));
  } else {
    $('lab4Code').innerHTML = labqCodeHtml(lab4ForLines(),
      !stepping ? -1 : (step.type === 'init' ? 0 : step.type === 'iter' ? 2 : 1));
  }
  if (isTrap && run.capped && stepping && step.type === 'capped') {
    warn.hidden = false;
    warn.innerHTML = '<b>Cảnh báo vòng lặp vô hạn:</b> lab đã tự dừng sau ' + LAB4_CAP + ' vòng để trang không treo. ' +
      'Chương trình C++ thật với đoạn mã này sẽ chạy mãi không dừng (i đứng yên ở 1, điều kiện i &lt;= ' + lab4N + ' luôn đúng) — ' +
      'phải bấm dừng chương trình mới thoát. Cách sửa: thêm <code>i++</code> trong thân vòng lặp.';
  }
  if (stepping) {
    $('lab4Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'init') {
      bubble.innerHTML = lab4Mode === 'compare'
        ? 'Khởi tạo giống nhau ở cả hai cách: <code>sum = 0, dem = 0</code> và biến đếm <code>i = 1</code>. <code>for</code> gom khởi tạo vào dòng đầu vòng lặp, <code>while</code> phải viết <code>i = 1</code> riêng ở trên — nhưng từ đây hai cách chạy từng vòng giống hệt nhau.'
        : 'Khởi tạo: <code>sum = 0</code> (chưa cộng số nào), <code>dem = 0</code> (chưa đếm số chẵn nào), biến đếm <code>i = 1</code>.';
    } else if (step.type === 'iter') {
      if (isTrap && !lab4Fix) {
        bubble.innerHTML = 'Vòng thứ ' + step.round + ': <code>i</code> vẫn bằng <b>1</b> vì thân vòng lặp <b>quên <code>i++</code></b>! Máy lại cộng <code>sum += 1</code> thành <code>' + step.sum + '</code>, rồi kiểm tra <code>1 &lt;= ' + lab4N + '</code> — vẫn đúng, nên quay lại vòng nữa… Điều kiện không bao giờ sai thì vòng lặp không bao giờ dừng.';
      } else {
        bubble.innerHTML = 'Vòng <code>i = ' + step.i + '</code>: <code>sum = ' + (step.sum - step.i) + ' + ' + step.i + ' = ' + step.sum + '</code>. ' +
          (step.even
            ? step.i + ' là số chẵn (<code>' + step.i + ' % 2 == 0</code>) nên <code>dem</code> tăng thành <code>' + step.dem + '</code>.'
            : step.i + ' là số lẻ nên <code>dem</code> giữ nguyên <code>' + step.dem + '</code>.') +
          (lab4Mode === 'compare' ? ' Ở cách <code>while</code>, cuối vòng này dòng <code>i++</code> chạy để i thành ' + (step.i + 1) + ' — <code>for</code> tự làm việc đó ở phần bước nhảy.' : ' Sau đó <code>i++</code> đưa i thành ' + (step.i + 1) + '.');
      }
    } else if (step.type === 'capped') {
      bubble.innerHTML = '<b>Lab dừng tại đây sau ' + step.cap + ' vòng.</b> <code>i</code> vẫn bằng 1, <code>sum</code> đã phình thành ' + step.sum + ' và sẽ tăng mãi. Chương trình thật không có "phanh" này: nó chạy tới khi em tự bấm dừng. Bài học của Thầy: <b>luôn kiểm tra biến đếm có tăng sau mỗi vòng không</b>.';
    } else if (step.type === 'end') {
      bubble.innerHTML = 'Sau vòng cuối, <code>i = ' + step.i + '</code>: điều kiện <code>i &lt;= ' + lab4N + '</code> <b>sai</b> nên vòng lặp dừng. ' +
        (lab4N === 0 ? 'Với n = 0, điều kiện sai ngay từ đầu nên thân vòng lặp không chạy lần nào — sum và dem giữ nguyên 0.' : '') +
        ' Kết quả: <code>sum = ' + step.sum + '</code>, <code>dem = ' + step.dem + '</code>.';
    }
    const lastStep = stepPos === run.steps.length - 1;
    result.innerHTML = lastStep
      ? (run.capped
        ? '<b>Kết quả:</b> không có kết quả cuối — vòng lặp vô hạn bị lab cắt sau ' + LAB4_CAP + ' vòng (sum tạm = ' + run.sum + ', i vẫn = 1). Thêm <code>i++</code> để sửa.'
        : '<b>Kết quả:</b> sum = <b>' + run.sum + '</b>, dem = <b>' + run.dem + '</b>' +
          (lab4Mode === 'compare' ? ' — <b>for và while cho cùng kết quả</b>, đối chiếu khớp.' : '') +
          ' Kiểm tra bằng công thức: n(n+1)/2 = ' + lab4N + '×' + (lab4N + 1) + '/2 = <b>' + (lab4N * (lab4N + 1)) / 2 + '</b>, ⌊n/2⌋ = <b>' + Math.floor(lab4N / 2) + '</b> — khớp.')
      : 'Hàng cam đỏ trong bảng là vòng vừa chạy xong. Máy không biết chán: nó lặp đúng quy tắc bao nhiêu vòng cũng được.';
  } else {
    $('lab4Info').textContent = 'Bước 0 / ' + run.steps.length;
    if (isTrap) {
      bubble.innerHTML = 'Nhiệm vụ: đoạn <code>while</code> dưới đây tính tổng 1..' + lab4N + ' và đếm số chẵn' + (lab4Fix ? ' (đã có <code>i++</code> trong thân vòng lặp).' : '.') +
        ' Theo em, vòng lặp này có dừng không, và <code>sum</code>, <code>dem</code> cuối cùng bằng bao nhiêu? ' +
        'Bấm <b>Chạy từng bước</b> để xem <code>i</code> có tăng sau mỗi vòng không, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    } else {
      bubble.innerHTML = 'Nhiệm vụ: tính tổng <code>sum = 1 + 2 + … + ' + lab4N + '</code> và đếm số chẵn <code>dem</code> trong 1..' + lab4N + ' bằng vòng lặp. ' +
        (lab4Mode === 'compare' ? 'Hai cột mã <code>for</code> và <code>while</code> sẽ chạy song song — theo em hai cách có cho cùng kết quả không? ' : '') +
        'Bấm <b>Chạy từng bước</b> để xem bảng chạy tay đầy dần, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
  }
}
function lab4SyncInputs() {
  $('lab4NNum').value = lab4N;
  $('lab4NRange').value = lab4N;
  $('lab4KNum').value = lab4K;
}
function lab4Changed(sync) {
  if (sync) lab4SyncInputs();
  if (lab4Stepper) lab4Stepper.reset();
  lab4Render();
}
function lab4Destroy() {
  if (lab4Stepper) { lab4Stepper.destroy(); lab4Stepper = null; }
}
function lab4Init() {
  if (!$('lab4Vars')) return;
  lab4Destroy();
  lab4Stepper = makeLabStepper({
    btn: $('lab4Step'), backBtn: $('lab4Back'), resetBtn: $('lab4Reset'), revealBtn: $('lab4Reveal'),
    total: () => lab4Mode === 'breakcont'
      ? lab4BreakCont(lab4N, lab4K, lab4BC).steps.length
      : lab4Mode === 'trap' ? lab4WhileSteps(lab4N, !lab4Fix).steps.length
        : lab4LoopSteps(lab4N).steps.length,
    onStep: (i) => lab4Render(i),
    onReset: () => lab4Render(),
  });
  document.querySelectorAll('#lab4Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab4Mode = b.dataset.mode; lab4Changed(false); });
  });
  document.querySelectorAll('#lab4FixSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab4Fix = b.dataset.fix === '1'; lab4Changed(false); });
  });
  document.querySelectorAll('#lab4BCSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab4BC = b.dataset.bc; lab4Changed(false); });
  });
  bindLabNum($('lab4NNum'), { min: 0, max: 30, get: () => lab4N, set: (v) => { lab4N = v; $('lab4NRange').value = v; lab4Changed(false); } });
  $('lab4NRange').addEventListener('input', function () { lab4N = parseInt(this.value, 10); $('lab4NNum').value = lab4N; lab4Changed(false); });
  bindLabNum($('lab4KNum'), { min: 1, max: 12, get: () => lab4K, set: (v) => { lab4K = v; lab4Changed(false); } });
  $('lab4PresetSample').addEventListener('click', () => { lab4N = 10; lab4Changed(true); });
  $('lab4Preset5').addEventListener('click', () => { lab4N = 5; lab4Changed(true); });
  $('lab4Preset0').addEventListener('click', () => { lab4N = 0; lab4Changed(true); });
  $('lab4Preset100').addEventListener('click', () => { lab4N = 30; lab4Changed(true); });
  lab4SyncInputs();
  lab4Render();
}

/* ================= Bài 6: mảng, đánh dấu, chuỗi ================= */
const LAB6_SAMPLE = [3, 1, 4, 1, 5];
const LAB6_CNT_SAMPLE = [3, 5, 1, 5, 2];
let lab6Mode = 'maxmin';
let lab6Arr = LAB6_SAMPLE.slice();
let lab6CntArr = LAB6_CNT_SAMPLE.slice();
let lab6MarkMode = 'count';
let lab6Str = 'hello';
let lab6Stepper = null;

function lab6LabHtml() {
  return `
    <div id="sec-lab6">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa từng ô của mảng rồi chạy từng bước để xem máy duyệt mảng,
         cập nhật <code>max</code>/<code>min</code> và tăng ô đếm <code>cnt[x]</code> như thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm mảng và mảng đánh dấu">
        <div class="l15-lab-top">
          <div class="l15-badge">6</div>
          <div>
            <h4>Duyệt mảng: tìm max/min và đếm bằng mảng đánh dấu</h4>
            <p>Mảng là dãy hộp đánh số từ 0: <code>a[0]</code> là hộp đầu tiên, mảng <code>n</code> phần tử thì hộp cuối là <code>a[n-1]</code>.
               Tìm lớn nhất/nhỏ nhất thì lấy <code>a[0]</code> làm mốc. Đếm số lần xuất hiện của giá trị nhỏ thì tăng <code>cnt[x]</code> mỗi lần gặp <code>x</code> — hỏi một giá trị chỉ cần nhìn đúng một ô.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab6Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab6Modes" role="group" aria-label="Chọn tìm max min, đếm đánh dấu hay đảo chuỗi">
            <button type="button" data-mode="maxmin">Tìm max / min</button>
            <button type="button" data-mode="count">Đếm bằng mảng đánh dấu</button>
            <button type="button" data-mode="reverse">Đảo ngược chuỗi</button>
          </div>
          <span id="lab6MarkWrap" hidden>
            <span class="laby-param-label">Cách ghi:</span>
            <span class="laby-seg" id="lab6MarkSeg" role="group" aria-label="Chọn đếm cộng cộng hay đánh dấu true">
              <button type="button" data-mark="count">Đếm cnt[x]++</button>
              <button type="button" data-mark="mark">Đánh dấu seen[x] = true</button>
            </span>
          </span>
        </div>
        <div class="labx-params" id="lab6StrParams" hidden>
          <label for="lab6StrInput">chuỗi s =</label>
          <input type="text" id="lab6StrInput" value="hello" maxlength="12" aria-label="Chuỗi cần đảo ngược">
          <span class="labx-formula">chữ cái và số, tối đa 12 ký tự; s[0] là ký tự đầu tiên</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab6ArrLabel">Mảng a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử</span></div>
          <div class="l15-arr labz-arr" id="lab6Arr"></div>
          <div id="lab6Row2Wrap">
            <div class="l15-arr-label labz-rowlabel" id="lab6Row2Label"></div>
            <div id="lab6Row2"></div>
          </div>
          <div id="lab6Code"></div>
          <div class="labx-warn l15-warn" id="lab6Warn" hidden></div>
          <div class="l15-arr-tools" id="lab6ArrTools">
            <button class="l15-tool" id="lab6Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab6Rand" type="button">🎲 Mảng ngẫu nhiên</button>
            <button class="l15-tool" id="lab6PresetSample" type="button">↺ Mẫu bài giảng [3, 1, 4, 1, 5]</button>
            <button class="l15-tool" id="lab6PresetNeg" type="button">Toàn số âm [−5, −2, −9, −7]</button>
          </div>
          <div class="l15-arr-tools" id="lab6CntTools" hidden>
            <button class="l15-tool" id="lab6CntAdd" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab6CntRand" type="button">🎲 Mảng ngẫu nhiên</button>
            <button class="l15-tool" id="lab6CntPresetSample" type="button">↺ Mẫu bài giảng [3, 5, 1, 5, 2]</button>
            <button class="l15-tool" id="lab6CntPresetMany" type="button">Trùng nhiều [7, 7, 7, 2, 2]</button>
          </div>
          <div class="l15-arr-tools" id="lab6StrTools" hidden>
            <button class="l15-tool" id="lab6PresetHello" type="button">↺ Mẫu bài giảng "hello"</button>
            <button class="l15-tool" id="lab6PresetAbc" type="button">"abc"</button>
            <button class="l15-tool" id="lab6PresetCode" type="button">"code123"</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab6Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab6Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab6Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab6Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab6Info"></span>
        </div>
        <div class="labx-result" id="lab6Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Bấm preset <b>Toàn số âm</b> rồi chạy từng bước: nếu khởi tạo <code>max = 0</code> thì đáp án sai thế nào? Vì sao lấy <code>a[0]</code> làm mốc luôn đúng?</li>
          <li>Sang <b>Đếm bằng mảng đánh dấu</b>, chuyển qua lại giữa <code>cnt[x]++</code> và <code>seen[x] = true</code>: hai cách trả lời được hai câu hỏi khác nhau nào?</li>
          <li>Sang <b>Đảo ngược chuỗi</b> với <code>s = "abc"</code>: máy lấy ký tự ở chỉ số nào trước? Chuỗi dài <code>n</code> thì ký tự cuối ở chỉ số bao nhiêu?</li>
        </ol>
      </section>
    </div>`;
}

function lab6MaxMinLines() {
  return [
    'long long mx = a[0], mn = a[0];  // lấy a[0] làm mốc',
    'for (int i = 1; i < n; i++) {',
    '    mx = max(mx, a[i]);',
    '    mn = min(mn, a[i]);',
    '}',
  ];
}
function lab6CountLines() {
  return lab6MarkMode === 'mark'
    ? [
      'vector<bool> seen(10, false);',
      'for (int i = 0; i < n; i++)',
      '    seen[a[i]] = true;   // chỉ ghi "đã thấy"',
    ]
    : [
      'vector<int> cnt(10, 0);',
      'for (int i = 0; i < n; i++)',
      '    cnt[a[i]]++;         // đếm "thấy mấy lần"',
    ];
}
function lab6ReverseLines() {
  return [
    'string s = "' + lab6Str + '";',
    'reverse(s.begin(), s.end());  // đảo ngược thứ tự ký tự',
    'cout << s;',
  ];
}

function lab6Render(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab6Modes', 'mode', lab6Mode);
  labzSegSync('lab6MarkSeg', 'mark', lab6MarkMode);
  $('lab6MarkWrap').hidden = lab6Mode !== 'count';
  $('lab6StrParams').hidden = lab6Mode !== 'reverse';
  $('lab6ArrTools').hidden = lab6Mode !== 'maxmin';
  $('lab6CntTools').hidden = lab6Mode !== 'count';
  $('lab6StrTools').hidden = lab6Mode !== 'reverse';
  $('lab6Row2Wrap').hidden = lab6Mode === 'reverse';
  const bubble = $('lab6Bubble');
  const result = $('lab6Result');
  const warn = $('lab6Warn');
  warn.hidden = true;
  const keepArr = !!(opts && opts.keepArr);
  if (lab6Mode === 'maxmin') {
    const run = lab6MaxMinSteps(lab6Arr);
    const step = stepping ? run.steps[stepPos] : null;
    /* Bước 0: chưa đặt mốc max/min nào. */
    const cur = stepping ? step : { mx: '?', mn: '?', mxIdx: -1, mnIdx: -1 };
    $('lab6ArrLabel').innerHTML = 'Mảng a <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử; ô xanh đậm là max hiện tại, ô đỏ đô là min hiện tại</span>';
    labzRenderEditable($('lab6Arr'), lab6Arr, {
      min: -99, max: 99, disabled: stepping, keepArr,
      cell: (i) => {
        let cls = '';
        let tag = '';
        if (stepping && i === step.i) { cls = 'is-current'; tag = 'đang xét'; }
        else if (i === cur.mxIdx && i === cur.mnIdx) { cls = 'labq-is-both'; tag = 'max = min'; }
        else if (i === cur.mxIdx) { cls = 'labq-is-max'; tag = 'max'; }
        else if (i === cur.mnIdx) { cls = 'labq-is-min'; tag = 'min'; }
        else if (stepping && i < step.i) cls = 'is-seg';
        return { label: 'a[' + i + ']', aria: 'Phần tử a[' + i + ']', cls, tag };
      },
      onChange: (keep) => { if (lab6Stepper) lab6Stepper.reset(); lab6Render(undefined, { keepArr: keep }); },
      onRemove: (i) => { if (lab6Arr.length > 3) { lab6Arr.splice(i, 1); lab6Changed(true); } },
    });
    $('lab6Row2Label').innerHTML = 'Hai mốc đang giữ <span class="l15-hint">— khởi tạo bằng a[0], cập nhật khi gặp phần tử lớn hơn / nhỏ hơn</span>';
    $('lab6Row2').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'mx', value: cur.mx, cls: stepping && step.upMx ? 'is-current' : (stepping ? 'is-filled' : ''), tag: stepping && step.upMx ? 'vừa cập nhật' : (stepping ? 'từ a[' + cur.mxIdx + ']' : 'chưa đặt mốc') },
      { type: 'long long', name: 'mn', value: cur.mn, cls: stepping && step.upMn ? 'is-current' : (stepping ? 'is-filled' : ''), tag: stepping && step.upMn ? 'vừa cập nhật' : (stepping ? 'từ a[' + cur.mnIdx + ']' : 'chưa đặt mốc') },
    ]);
    $('lab6Code').innerHTML = labqCodeHtml(lab6MaxMinLines(), !stepping ? -1 : (step.type === 'init' ? 0 : 2));
    if (run.trapWrong && stepping) {
      warn.hidden = false;
      warn.innerHTML = '<b>Bẫy khởi tạo max = 0:</b> mảng này toàn số âm nên nếu khởi tạo <code>max = 0</code> đáp án sẽ là <code>0</code> — sai, vì 0 không hề có trong mảng! Khởi tạo <code>mx = a[0]</code> cho đáp án đúng <code>' + run.mx + '</code>.';
    }
    if (stepping) {
      $('lab6Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'init') {
        bubble.innerHTML = 'Khởi tạo hai mốc bằng phần tử đầu tiên: <code>mx = mn = a[0] = ' + lab6Arr[0] + '</code>. Vì sao không khởi tạo <code>max = 0</code>? Nếu mảng toàn số âm, 0 không có trong mảng mà vẫn "thắng" mọi phần tử — đáp án sai. Lấy <code>a[0]</code> làm mốc thì luôn đúng.';
      } else {
        bubble.innerHTML = 'Xét <code>a[' + step.i + '] = ' + step.val + '</code>: ' +
          (step.upMx ? 'lớn hơn mốc <code>mx</code> cũ nên <code>mx</code> cập nhật thành <code>' + step.mx + '</code>. ' : 'không lớn hơn <code>mx = ' + step.mx + '</code> nên mốc max giữ nguyên. ') +
          (step.upMn ? 'Nhỏ hơn mốc <code>mn</code> cũ nên <code>mn</code> cập nhật thành <code>' + step.mn + '</code>.' : 'Không nhỏ hơn <code>mn = ' + step.mn + '</code> nên mốc min giữ nguyên.');
      }
      result.innerHTML = stepPos === run.steps.length - 1
        ? '<b>Kết quả:</b> số lớn nhất là <b>' + run.mx + '</b> (ở a[' + run.mxIdx + ']), số nhỏ nhất là <b>' + run.mn + '</b> (ở a[' + run.mnIdx + ']).'
        : 'Đã xét tới <code>a[' + step.i + ']</code>: mx = <b>' + step.mx + '</b>, mn = <b>' + step.mn + '</b>.';
    } else {
      $('lab6Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: duyệt mảng <code>[' + lab6Arr.join(', ') + ']</code> một lần để tìm số lớn nhất và nhỏ nhất, giữ hai mốc <code>mx</code>, <code>mn</code> khởi tạo bằng <code>a[0]</code>. ' +
        'Theo em, hai mốc cuối cùng là bao nhiêu? Bấm <b>Chạy từng bước</b> để duyệt từng phần tử, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  if (lab6Mode === 'count') {
    const run = lab6CountSteps(lab6CntArr, lab6MarkMode);
    const step = stepping ? run.steps[stepPos] : null;
    /* Bước 0: hàng đếm/đánh dấu ở trạng thái khởi tạo (toàn 0 / false). */
    const cur = stepping ? step : run.steps[0];
    const isMark = lab6MarkMode === 'mark';
    $('lab6ArrLabel').innerHTML = 'Mảng a (giá trị 0..9) <span class="l15-hint">— bấm vào ô để sửa số, dấu × để bớt phần tử; ô cam đỏ đang được đếm</span>';
    labzRenderEditable($('lab6Arr'), lab6CntArr, {
      min: 0, max: 9, disabled: stepping, keepArr,
      cell: (i) => {
        let cls = '';
        let tag = '';
        if (stepping && step.type === 'iter' && i === step.i) { cls = 'is-current'; tag = 'đang đếm'; }
        else if (stepping && step.type === 'iter' && i < step.i) cls = 'is-seg';
        return { label: 'a[' + i + ']', aria: 'Phần tử a[' + i + ']', cls, tag };
      },
      onChange: (keep) => { if (lab6Stepper) lab6Stepper.reset(); lab6Render(undefined, { keepArr: keep }); },
      onRemove: (i) => { if (lab6CntArr.length > 3) { lab6CntArr.splice(i, 1); lab6Changed(true); } },
    });
    $('lab6Row2Label').innerHTML = isMark
      ? 'Mảng đánh dấu seen[0..9] <span class="l15-hint">— gặp x thì ghi seen[x] = true, chỉ biết "đã thấy" hay chưa</span>'
      : 'Mảng đếm cnt[0..9] <span class="l15-hint">— gặp x thì tăng cnt[x] lên 1; hỏi x xuất hiện mấy lần chỉ cần nhìn ô cnt[x]</span>';
    const cells = [];
    for (let v = 0; v < 10; v++) {
      let cls = '';
      let tag = '';
      const val = isMark ? (cur.seen[v] ? 'true' : 'false') : cur.cnt[v];
      if (stepping && step.type === 'iter' && v === step.x) { cls = 'is-current'; tag = isMark ? 'vừa đánh dấu' : 'vừa ++'; }
      else if (isMark ? cur.seen[v] : cur.cnt[v] > 0) cls = 'is-done';
      cells.push({ label: (isMark ? 'seen[' : 'cnt[') + v + ']', value: val, cls, tag });
    }
    $('lab6Row2').innerHTML = '<div class="l15-arr labz-arr">' + labzRowHtml(cells) + '</div>';
    $('lab6Code').innerHTML = labqCodeHtml(lab6CountLines(), !stepping ? -1 : (step.type === 'init' ? 0 : 2));
    if (stepping) {
      $('lab6Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'init') {
        bubble.innerHTML = isMark
          ? 'Khởi tạo <code>seen</code> toàn <code>false</code>: chưa thấy giá trị nào. Mỗi lần gặp <code>x</code> ta ghi <code>seen[x] = true</code> — cách này chỉ trả lời được "x có xuất hiện không?", không đếm được mấy lần.'
          : 'Khởi tạo <code>cnt</code> toàn 0: chưa đếm phần tử nào. Mỗi lần gặp <code>x</code> ta tăng <code>cnt[x]</code> lên 1 — thay vì tìm kiếm, ta đếm bằng cách nhìn đúng một ô.';
      } else {
        bubble.innerHTML = isMark
          ? 'Gặp <code>a[' + step.i + '] = ' + step.x + '</code>: ghi <code>seen[' + step.x + '] = true</code>' +
            (step.cnt[step.x] > 1 ? ' (ô này đã true từ lần gặp trước — đánh dấu không phân biệt gặp 1 lần hay nhiều lần).' : '.')
          : 'Gặp <code>a[' + step.i + '] = ' + step.x + '</code>: tăng <code>cnt[' + step.x + ']</code> thành <code>' + step.cnt[step.x] + '</code>' +
            (step.cnt[step.x] > 1 ? ' — đây là lần thứ ' + step.cnt[step.x] + ' gặp giá trị ' + step.x + '.' : ' — lần đầu gặp giá trị ' + step.x + '.');
      }
      result.innerHTML = stepPos === run.steps.length - 1
        ? (isMark
          ? '<b>Kết quả:</b> có <b>' + run.distinct + ' giá trị khác nhau</b> xuất hiện: ' +
            run.seen.map((s2, v) => s2 ? v : null).filter((v) => v !== null).join(', ') + '. Đánh dấu chỉ cho biết xuất hiện hay không — muốn biết số lần phải dùng <code>cnt[x]++</code>.'
          : '<b>Kết quả:</b> ' + run.cnt.map((c, v) => c > 0 ? 'cnt[' + v + '] = <b>' + c + '</b>' : null).filter(Boolean).join(', ') +
            '. Giá trị xuất hiện nhiều nhất: <b>' + run.modes.join(', ') + '</b> (' + run.maxFreq + ' lần).')
        : 'Đã xử lý ' + step.i + ' phần tử đầu tiên; ô cam đỏ trong hàng đếm là ô vừa đổi.';
    } else {
      $('lab6Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = isMark
        ? 'Nhiệm vụ: duyệt mảng <code>[' + lab6CntArr.join(', ') + ']</code> và đánh dấu <code>seen[x] = true</code> mỗi khi gặp x để biết giá trị nào xuất hiện. ' +
          'Bấm <b>Chạy từng bước</b> để đánh dấu từng phần tử, hoặc <b>Hiện đáp án</b> để xem ngay.'
        : 'Nhiệm vụ: duyệt mảng <code>[' + lab6CntArr.join(', ') + ']</code> và tăng <code>cnt[x]</code> mỗi khi gặp x để đếm tần suất. ' +
          'Theo em, giá trị nào xuất hiện nhiều nhất? Bấm <b>Chạy từng bước</b> để đếm từng phần tử, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- đảo ngược chuỗi --- */
  const run = lab6ReverseSteps(lab6Str);
  const step = stepping ? run.steps[stepPos] : null;
  $('lab6ArrLabel').innerHTML = 'Chuỗi s <span class="l15-hint">— ký tự đánh chỉ số từ 0 như mảng; ô cam đỏ là ký tự đang lấy</span>';
  const cells = [];
  for (let i = 0; i < lab6Str.length; i++) {
    let cls = '';
    let tag = '';
    if (stepping && step.type === 'iter' && i === step.i) { cls = 'is-current'; tag = 'đang lấy'; }
    else if (stepping && step.type === 'iter' && i > step.i) cls = 'is-done';
    cells.push({ label: 's[' + i + ']', value: lab6Str[i], cls, tag });
  }
  $('lab6Arr').innerHTML = labzRowHtml(cells);
  $('lab6Code').innerHTML = labqCodeHtml(lab6ReverseLines(), !stepping ? -1 : (step.type === 'init' ? 0 : 1));
  /* Bước 0: chưa lấy ký tự nào, chuỗi đảo đang rỗng. */
  const outShown = stepping ? step.out : '';
  if (stepping) {
    $('lab6Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'init') {
      bubble.innerHTML = 'Chuỗi <code>s = "' + lab6Str + '"</code> dài <code>' + lab6Str.length + '</code> ký tự, đánh chỉ số từ 0: <code>s[0] = \'' + lab6Str[0] + '\'</code>, ký tự cuối ở <code>s[' + (lab6Str.length - 1) + ']</code>. Đảo ngược là xếp các ký tự theo thứ tự ngược lại — máy lấy từ ký tự cuối trước.';
    } else {
      bubble.innerHTML = 'Lấy <code>s[' + step.i + '] = \'' + step.ch + '\'</code> nối vào kết quả: <code>"' + step.out + '"</code>' +
        (step.i === 0 ? ' — đã lấy tới ký tự đầu tiên, đảo ngược xong!' : '. Tiếp theo lấy ký tự ở chỉ số ' + (step.i - 1) + '.');
    }
    result.innerHTML = stepPos === run.steps.length - 1
      ? '<b>Kết quả:</b> "' + lab6Str + '" đảo ngược thành <b>"' + run.reversed + '"</b> — đúng như <code>reverse(s.begin(), s.end())</code> trong mã mẫu.'
      : 'Chuỗi đảo đang dựng: <b>"' + outShown + '"</b>.';
  } else {
    $('lab6Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: đảo ngược chuỗi <code>"' + lab6Str + '"</code> bằng cách lấy từng ký tự từ cuối về đầu. ' +
      'Bấm <b>Chạy từng bước</b> để xem máy lấy từng ký tự, hoặc <b>Hiện đáp án</b> để xem chuỗi đảo ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab6Changed(rebuild) {
  if (lab6Stepper) lab6Stepper.reset();
  lab6Render(undefined, { keepArr: !rebuild });
}
function lab6Destroy() {
  if (lab6Stepper) { lab6Stepper.destroy(); lab6Stepper = null; }
}
function lab6Init() {
  if (!$('lab6Arr')) return;
  lab6Destroy();
  lab6Stepper = makeLabStepper({
    btn: $('lab6Step'), backBtn: $('lab6Back'), resetBtn: $('lab6Reset'), revealBtn: $('lab6Reveal'),
    total: () => lab6Mode === 'maxmin' ? lab6MaxMinSteps(lab6Arr).steps.length
      : lab6Mode === 'count' ? lab6CountSteps(lab6CntArr, lab6MarkMode).steps.length
        : lab6ReverseSteps(lab6Str).steps.length,
    onStep: (i) => lab6Render(i),
    onReset: () => lab6Render(),
  });
  document.querySelectorAll('#lab6Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab6Mode = b.dataset.mode; lab6Changed(true); });
  });
  document.querySelectorAll('#lab6MarkSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab6MarkMode = b.dataset.mark; lab6Changed(true); });
  });
  $('lab6StrInput').addEventListener('input', function () {
    const v = this.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
    if (v !== this.value) this.value = v;
    if (!v) return; /* rỗng tạm thời: giữ chuỗi cũ */
    lab6Str = v;
    lab6Changed(true);
  });
  $('lab6StrInput').addEventListener('change', function () {
    if (!this.value) this.value = lab6Str;
  });
  $('lab6Add').addEventListener('click', () => {
    if (lab6Arr.length < 8) { lab6Arr.push(0); lab6Changed(true); }
  });
  $('lab6Rand').addEventListener('click', () => {
    lab6Arr = lab6Arr.map(() => Math.floor(Math.random() * 19) - 9);
    lab6Changed(true);
  });
  $('lab6PresetSample').addEventListener('click', () => { lab6Arr = LAB6_SAMPLE.slice(); lab6Changed(true); });
  $('lab6PresetNeg').addEventListener('click', () => { lab6Arr = [-5, -2, -9, -7]; lab6Changed(true); });
  $('lab6CntAdd').addEventListener('click', () => {
    if (lab6CntArr.length < 8) { lab6CntArr.push(0); lab6Changed(true); }
  });
  $('lab6CntRand').addEventListener('click', () => {
    lab6CntArr = lab6CntArr.map(() => Math.floor(Math.random() * 10));
    lab6Changed(true);
  });
  $('lab6CntPresetSample').addEventListener('click', () => { lab6CntArr = LAB6_CNT_SAMPLE.slice(); lab6Changed(true); });
  $('lab6CntPresetMany').addEventListener('click', () => { lab6CntArr = [7, 7, 7, 2, 2]; lab6Changed(true); });
  $('lab6PresetHello').addEventListener('click', () => { lab6Str = 'hello'; $('lab6StrInput').value = lab6Str; lab6Changed(true); });
  $('lab6PresetAbc').addEventListener('click', () => { lab6Str = 'abc'; $('lab6StrInput').value = lab6Str; lab6Changed(true); });
  $('lab6PresetCode').addEventListener('click', () => { lab6Str = 'code123'; $('lab6StrInput').value = lab6Str; lab6Changed(true); });
  $('lab6StrInput').value = lab6Str;
  lab6Render();
}

/* ================= Lab đợt 3 nhóm 2: Bài 8 / 10 / 12 / 21 =================
   Cùng mẫu đợt 1-3 nhóm 1: sửa tham số cập nhật ngay khi gõ không mất
   focus, Chạy từng bước / Bước tiếp / Quay lại / Làm lại qua
   makeLabStepper, bong bóng Thầy giải thích từng trạng thái. */

/* ================= Bài 8: GCD Euclid, LCM, đếm ước ================= */
let lab8Mode = 'gcd';
let lab8A = 12;
let lab8B = 18;
let lab8N = 12;
let lab8Stepper = null;

function lab8LabHtml() {
  return `
    <div id="sec-lab8">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa <code>a</code>, <code>b</code> rồi chạy từng bước để xem thuật toán Euclid
         lấy dư rồi đổi vai thu nhỏ hai số như thế nào, và vì sao cách trừ dần chậm hơn nhiều, hoặc bấm Hiện đáp án để xem ƯCLN, BCNN ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm thuật toán Euclid và đếm ước">
        <div class="l15-lab-top">
          <div class="l15-badge">8</div>
          <div>
            <h4>Euclid: lấy dư rồi đổi vai — và đếm ước tới căn bậc hai</h4>
            <p><code>gcd(a, b) = gcd(b, a % b)</code>, dừng khi số thứ hai bằng 0: số lớn được thay bằng số dư nhỏ hơn
               nên hai số thu nhỏ rất nhanh, chỉ khoảng <code>O(log)</code> bước. BCNN tính bằng
               <code>a / gcd * b</code> — <b>chia trước, nhân sau</b> để khỏi tràn. Đếm ước của <code>n</code> chỉ cần
               duyệt <code>i</code> tới <code>√n</code> vì ước đi thành cặp <code>i</code> và <code>n / i</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab8Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab8Modes" role="group" aria-label="Chọn GCD Euclid hay đếm ước">
            <button type="button" data-mode="gcd">ƯCLN / BCNN (Euclid)</button>
            <button type="button" data-mode="div">Đếm ước tới √n</button>
          </div>
        </div>
        <div class="labx-params" id="lab8GcdParams">
          <label for="lab8ANum">a =</label>
          <input type="number" id="lab8ANum" value="12" min="0" max="999999999" step="1" aria-label="Giá trị a">
          <label for="lab8BNum">b =</label>
          <input type="number" id="lab8BNum" value="18" min="0" max="999999999" step="1" aria-label="Giá trị b">
          <span class="labx-formula">while (b != 0) { r = a % b; a = b; b = r; }</span>
        </div>
        <div class="labx-params" id="lab8DivParams" hidden>
          <label for="lab8NNum">n =</label>
          <input type="number" id="lab8NNum" value="12" min="1" max="10000" step="1" aria-label="Số cần đếm ước">
          <span class="labx-formula">for (i = 1; i * i &lt;= n; i++) — lab giới hạn n ≤ 10000 cho vừa bước chạy, bài giảng dùng tới 10¹² vẫn nhanh vì chỉ 10⁶ vòng</span>
        </div>
        <div class="labx-zone">
          <div id="lab8Vars"></div>
          <div id="lab8Zone"></div>
          <div id="lab8Code"></div>
          <div class="labx-warn l15-warn" id="lab8Warn" hidden></div>
          <div class="l15-arr-tools" id="lab8GcdTools">
            <button class="l15-tool" id="lab8PresetSample" type="button">↺ Mẫu bài giảng: 12 và 18</button>
            <button class="l15-tool" id="lab8Preset48" type="button">Giảng chạy tay: 48 và 18</button>
            <button class="l15-tool" id="lab8PresetZero" type="button">Biên: b = 0 (12 và 0)</button>
            <button class="l15-tool" id="lab8PresetEqual" type="button">Bằng nhau: 24 và 24</button>
            <button class="l15-tool" id="lab8PresetBig" type="button">Số lớn: 987654321 và 123456789</button>
            <button class="l15-tool" id="lab8PresetFib" type="button">Fibonacci 6765 và 4181 (Euclid nhiều bước)</button>
          </div>
          <div class="l15-arr-tools" id="lab8DivTools" hidden>
            <button class="l15-tool" id="lab8DivPreset12" type="button">↺ Mẫu bài giảng: n = 12</button>
            <button class="l15-tool" id="lab8DivPreset36" type="button">Chính phương: n = 36</button>
            <button class="l15-tool" id="lab8DivPreset97" type="button">Nguyên tố: n = 97</button>
            <button class="l15-tool" id="lab8DivPreset360" type="button">Nhiều ước: n = 360</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab8Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab8Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab8Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab8Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab8Info"></span>
        </div>
        <div class="labx-result" id="lab8Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Bấm <b>Số lớn</b> rồi so hai thanh số bước: Euclid cần mấy bước, trừ dần cần mấy bước? Vì sao một phép chia lấy dư thay được rất nhiều phép trừ?</li>
          <li>Đặt <code>a = 7, b = 0</code> rồi <code>a = 0, b = 7</code>: ƯCLN bằng mấy trong từng trường hợp? Vì sao vòng lặp dừng ngay hoặc đổi vai một lần là xong?</li>
          <li>Sang <b>Đếm ước</b> với <code>n = 36</code>: vì sao ước 6 chỉ đếm một lần mà 36 vẫn có 9 ước (số lẻ)? Số chính phương nào cũng có số ước lẻ — vì sao?</li>
        </ol>
      </section>
    </div>`;
}

function lab8GcdLines() {
  return [
    'long long gcd_ll(long long a, long long b) {',
    '    while (b != 0) {',
    '        long long r = a % b;',
    '        a = b; b = r;   // đổi vai',
    '    }',
    '    return a;',
    '}',
  ];
}
function lab8DivLines() {
  return [
    'int dem = 0;',
    'for (long long i = 1; i * i <= n; i++)',
    '    if (n % i == 0)',
    '        dem += (i * i == n) ? 1 : 2;',
  ];
}

function lab8BarHtml(label, steps, maxSteps, cls) {
  const w = maxSteps > 0 ? Math.max(2, Math.round(100 * Math.log10(1 + steps) / Math.log10(1 + maxSteps))) : 2;
  return '<p class="labq-bar-note">' + label + ': <b>' + steps.toLocaleString('vi-VN') + ' bước</b></p>' +
    '<div class="labq-bar"><div class="labq-bar-fill' + (cls ? ' ' + cls : '') + '" style="width:' + w + '%"></div></div>';
}

function lab8Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab8Modes', 'mode', lab8Mode);
  $('lab8GcdParams').hidden = lab8Mode !== 'gcd';
  $('lab8DivParams').hidden = lab8Mode !== 'div';
  $('lab8GcdTools').hidden = lab8Mode !== 'gcd';
  $('lab8DivTools').hidden = lab8Mode !== 'div';
  const bubble = $('lab8Bubble');
  const result = $('lab8Result');
  const warn = $('lab8Warn');
  warn.hidden = true;

  if (lab8Mode === 'gcd') {
    const run = lab8GcdSteps(lab8A, lab8B);
    const step = stepping ? run.steps[stepPos] : null;
    const lastStep = stepping && stepPos === run.steps.length - 1;
    const modSteps = run.steps.filter((s) => s.type === 'mod');
    const curX = stepping ? (step.type === 'mod' ? step.x : step.g) : lab8A;
    const curY = stepping ? (step.type === 'mod' ? step.y : 0) : lab8B;
    $('lab8Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'a', value: curX, cls: stepping && step.type === 'mod' ? 'is-current' : 'is-filled', tag: stepping && step.type === 'mod' ? 'đang xét' : '' },
      { type: 'long long', name: 'b', value: curY, cls: stepping && step.type === 'mod' ? 'is-current' : 'is-filled', tag: stepping && step.type === 'done' ? 'b = 0: dừng' : '' },
      { type: 'long long', name: 'r = a % b', value: stepping && step.type === 'mod' ? step.r : '—', cls: stepping && step.type === 'mod' ? 'is-current' : '', tag: stepping && step.type === 'mod' ? 'số dư' : '' },
    ]);
    /* Bảng hiện dần theo từng lần lấy dư; bước 0 chưa có hàng nào
       (vẽ sẵn cả bảng là lộ luôn số bước và ƯCLN). */
    let rows = modSteps.filter((s, i) => stepping && (i <= stepPos || lastStep)).map((s, i) => {
      const cls = i === stepPos && !lastStep ? 'is-current' : 'is-done';
      return '<tr class="' + cls + '"><td>' + (i + 1) + '</td><td>' + s.x + '</td><td>' + s.y + '</td>' +
        '<td>' + s.x + ' = ' + s.q + '×' + s.y + ' + <b>' + s.r + '</b></td>' +
        '<td>gcd(' + s.y + ', ' + s.r + ')</td></tr>';
    }).join('');
    if (!stepping) {
      rows = '<tr class="is-pending"><td colspan="5">Chưa lấy dư lần nào — bấm Chạy từng bước để xem bảng đầy dần.</td></tr>';
    } else if (!modSteps.length) {
      rows = '<tr class="is-done"><td>—</td><td>' + lab8A + '</td><td>0</td><td>b = 0 ngay từ đầu, vòng lặp không chạy lần nào</td><td>gcd = a</td></tr>';
    }
    /* Đối chiếu số bước Euclid / trừ dần là kết luận cuối: hiện ở bước cuối. */
    const cmpHtml = !lastStep
      ? '<p class="labq-bar-note">Đối chiếu số bước của Euclid với cách trừ dần sẽ hiện khi chạy tới bước cuối.</p>'
      : run.subSteps === null
        ? '<p class="labq-bar-note">Cách trừ dần không áp dụng khi một số bằng 0 (trừ 0 mãi không đổi); Euclid xử lý ngay bằng điều kiện dừng <code>b != 0</code>.</p>'
        : lab8BarHtml('Euclid (chia lấy dư)', run.euclidSteps, Math.max(run.euclidSteps, run.subSteps), '') +
          lab8BarHtml('Trừ dần (số lớn trừ số bé)', run.subSteps, Math.max(run.euclidSteps, run.subSteps), 'is-over') +
          '<p class="labq-bar-note">Thanh vẽ theo thang log cho vừa màn hình — con số bước mới là thật. Một phép chia lấy dư gói gọn cả một loạt phép trừ.</p>';
    $('lab8Zone').innerHTML =
      '<div class="l15-arr-label">Bảng chạy Euclid <span class="l15-hint">— mỗi hàng một lần lấy dư rồi đổi vai: gcd(a, b) = gcd(b, a % b)</span></div>' +
      '<table class="labq-table"><thead><tr><th>Bước</th><th>a</th><th>b</th><th>a = q×b + r</th><th>Cặp mới</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="labr-cmp">' + cmpHtml + '</div>';
    $('lab8Code').innerHTML = labqCodeHtml(lab8GcdLines(), !stepping ? -1 : (step.type === 'done' ? 5 : 2));
    const gText = '<b>ƯCLN(' + lab8A + ', ' + lab8B + ') = ' + run.g + '</b>';
    const lcmText = run.lcm === null
      ? 'BCNN không xác định theo công thức khi ƯCLN = 0 (mã mẫu sẽ chia cho 0).'
      : '<b>BCNN = ' + lab8A + ' / ' + run.g + ' × ' + lab8B + ' = ' + run.lcm + '</b> (chia trước: ' + lab8A + ' / ' + run.g + ' = ' + (lab8A / run.g) + ' rồi mới nhân ' + lab8B + ', tránh tràn).';
    if (lab8A === 0 && lab8B === 0 && stepping) {
      warn.hidden = false;
      warn.innerHTML = '<b>Trường hợp biên:</b> <code>gcd(0, 0)</code> không xác định trong toán học (số nào cũng là ước chung của 0 và 0). Vòng lặp Euclid trả về 0, nhưng mã mẫu tính BCNN bằng <code>a / g * b</code> sẽ <b>chia cho 0</b> — đề thi thường không cho cả hai số cùng bằng 0.';
    }
    if (stepping) {
      $('lab8Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'mod') {
        bubble.innerHTML = '<code>' + step.x + ' = ' + step.q + '×' + step.y + ' + ' + step.r + '</code> nên <code>' + step.x + ' % ' + step.y + ' = ' + step.r + '</code>. ' +
          'Mọi ước chung của ' + step.x + ' và ' + step.y + ' cũng là ước chung của ' + step.y + ' và ' + step.r + ' (và ngược lại) nên ƯCLN không đổi: ' +
          '<code>gcd(' + step.x + ', ' + step.y + ') = gcd(' + step.y + ', ' + step.r + ')</code> — đổi vai, hai số thu nhỏ dần.' +
          (step.r === 0 ? ' Số dư bằng 0: bước sau vòng lặp dừng.' : '');
        result.innerHTML = 'Đang ở cặp <code>(' + step.y + ', ' + step.r + ')</code> sau ' + (stepPos + 1) + ' lần lấy dư.';
      } else {
        bubble.innerHTML = '<code>b = 0</code> nên vòng lặp <code>while (b != 0)</code> dừng: <b>ƯCLN là số còn lại a = ' + run.g + '</b>. ' +
          'Toàn bộ chỉ tốn <b>' + run.euclidSteps + ' lần chia lấy dư</b>' +
          (run.subSteps !== null ? ', trong khi trừ dần cần tới <b>' + run.subSteps.toLocaleString('vi-VN') + ' lần trừ</b> — đó là lý do Euclid nhanh cỡ O(log).' : '.');
        result.innerHTML = '<b>Kết quả:</b> ' + gText + '. ' + lcmText;
      }
    } else {
      $('lab8Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: tìm ƯCLN của <code>' + lab8A + '</code> và <code>' + lab8B + '</code> bằng Euclid: lặp lấy dư rồi đổi vai <code>gcd(a, b) = gcd(b, a % b)</code> tới khi số dư bằng 0. ' +
        'Theo em, ƯCLN bằng bao nhiêu và cần mấy lần lấy dư? Bấm <b>Chạy từng bước</b> để lấy dư từng lần, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  /* --- đếm ước --- */
  const run = lab8DivSteps(lab8N);
  const step = stepping ? run.steps[stepPos] : null;
  const lastStep = stepping && stepPos === run.steps.length - 1;
  /* Bước 0: chưa thử i nào, dem = 0. */
  const shownCount = stepping ? (step.type === 'iter' ? step.count : (step.type === 'done' ? run.count : 0)) : 0;
  const curI = stepping && step.type === 'iter' ? step.i : null;
  $('lab8Vars').innerHTML = labqVarsHtml([
    { type: 'long long', name: 'n', value: lab8N, cls: 'is-filled', tag: '√n ≈ ' + Math.sqrt(lab8N).toFixed(2) },
    { type: 'long long', name: 'i', value: curI === null ? '—' : curI, cls: curI === null ? '' : 'is-current', tag: curI === null ? '' : 'đang thử' },
    { type: 'int', name: 'dem', value: shownCount, cls: stepping && step.type === 'iter' && step.isDiv ? 'is-current' : 'is-filled', tag: 'số ước tới đây' },
  ]);
  const found = [];
  run.steps.forEach((s) => {
    if (s.type !== 'iter' || !s.isDiv) return;
    if (!stepping) return;
    if (s.i > (curI === null ? 0 : curI) && !lastStep) return;
    found.push(s.i);
    if (!s.square) found.push(s.pair);
  });
  found.sort((p, q) => p - q);
  const chips = found.length
    ? found.map((d) => '<span class="labr-chip' + (stepping && step.type === 'iter' && (d === step.i || d === step.pair) ? ' is-new' : ' is-on') + '">' + d + '</span>').join('')
    : '<span class="laby-chips-empty">(chưa tìm thấy ước nào)</span>';
  $('lab8Zone').innerHTML =
    '<div class="l15-arr-label">Các ước đã tìm thấy <span class="l15-hint">— i là ước thì n / i cũng là ước, nên mỗi lần trúng được một cặp</span></div>' +
    '<div class="labr-chips">' + chips + '</div>' +
    '<div class="labr-cmp">' +
    lab8BarHtml('Duyệt tới √n (bài giảng)', run.lim, lab8N, '') +
    lab8BarHtml('Duyệt tới n (cách chậm)', lab8N, lab8N, 'is-over') +
    '<p class="labq-bar-note">Với n = 10¹², cách chậm cần 10¹² vòng còn cách tới căn chỉ 10⁶ vòng.</p></div>';
  $('lab8Code').innerHTML = labqCodeHtml(lab8DivLines(), !stepping ? -1 : (step.type === 'init' ? 0 : (step.type === 'iter' ? (step.isDiv ? 3 : 2) : 1)));
  if (stepping) {
    $('lab8Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length + (curI ? ' (i = ' + curI + ')' : '');
    if (step.type === 'init') {
      bubble.innerHTML = 'Chỉ duyệt <code>i</code> từ 1 tới <code>√' + lab8N + ' ≈ ' + Math.sqrt(lab8N).toFixed(2) + '</code>, tức <code>i = 1..' + run.lim + '</code>. Vì sao đủ? Ước luôn đi thành cặp <code>i</code> và <code>n / i</code> — một số ≤ √n, số kia ≥ √n — nên bắt được số nhỏ là biết luôn số lớn.';
      result.innerHTML = 'Chuẩn bị duyệt <code>i = 1..' + run.lim + '</code> thay vì 1..' + lab8N + '.';
    } else if (step.type === 'iter') {
      bubble.innerHTML = step.isDiv
        ? (step.square
          ? '<code>' + lab8N + ' % ' + step.i + ' == 0</code> và <code>' + step.i + '×' + step.i + ' = ' + lab8N + '</code>: đây là số chính phương, cặp ước trùng nhau nên chỉ đếm <b>1 lần</b>. <code>dem = ' + step.count + '</code>.'
          : '<code>' + lab8N + ' % ' + step.i + ' == 0</code> nên <code>' + step.i + '</code> là ước, và cặp của nó <code>' + lab8N + ' / ' + step.i + ' = ' + step.pair + '</code> cũng là ước: đếm thêm <b>2</b>. <code>dem = ' + step.count + '</code>.')
        : '<code>' + lab8N + ' % ' + step.i + ' = ' + (lab8N % step.i) + ' ≠ 0</code> nên ' + step.i + ' không phải ước, <code>dem</code> giữ nguyên ' + step.count + '.';
      result.innerHTML = 'Đã thử tới <code>i = ' + step.i + '</code>: tìm thấy <b>' + step.count + ' ước</b>.';
    } else {
      bubble.innerHTML = '<b>Xong!</b> ' + lab8N + ' có <b>' + run.count + ' ước</b>: ' + run.divisors.join(', ') + '. Chỉ cần ' + run.lim + ' vòng lặp thay vì ' + lab8N + ' vòng.';
      result.innerHTML = '<b>Kết quả:</b> ' + lab8N + ' có <b>' + run.count + ' ước</b>: ' + run.divisors.join(', ') + '.';
    }
  } else {
    $('lab8Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: đếm số ước của <b>' + lab8N + '</b> bằng cách chỉ thử <code>i</code> tới √n — i là ước thì n / i cũng là ước. ' +
      'Theo em, ' + lab8N + ' có bao nhiêu ước? Bấm <b>Chạy từng bước</b> để thử từng <code>i</code>, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab8Changed() {
  if (lab8Stepper) lab8Stepper.reset();
  lab8Render();
}
function lab8SyncInputs() {
  $('lab8ANum').value = lab8A;
  $('lab8BNum').value = lab8B;
  $('lab8NNum').value = lab8N;
}
function lab8Destroy() {
  if (lab8Stepper) { lab8Stepper.destroy(); lab8Stepper = null; }
}
function lab8Init() {
  if (!$('lab8Zone')) return;
  lab8Destroy();
  lab8Stepper = makeLabStepper({
    btn: $('lab8Step'), backBtn: $('lab8Back'), resetBtn: $('lab8Reset'), revealBtn: $('lab8Reveal'),
    total: () => lab8Mode === 'gcd' ? lab8GcdSteps(lab8A, lab8B).steps.length : lab8DivSteps(lab8N).steps.length,
    onStep: (i) => lab8Render(i),
    onReset: () => lab8Render(),
  });
  document.querySelectorAll('#lab8Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab8Mode = b.dataset.mode; lab8Changed(); });
  });
  bindLabNum($('lab8ANum'), { min: 0, max: 999999999, get: () => lab8A, set: (v) => { lab8A = v; lab8Changed(); } });
  bindLabNum($('lab8BNum'), { min: 0, max: 999999999, get: () => lab8B, set: (v) => { lab8B = v; lab8Changed(); } });
  bindLabNum($('lab8NNum'), { min: 1, max: 10000, get: () => lab8N, set: (v) => { lab8N = v; lab8Changed(); } });
  const setGcd = (a, b) => { lab8A = a; lab8B = b; lab8SyncInputs(); lab8Changed(); };
  $('lab8PresetSample').addEventListener('click', () => setGcd(12, 18));
  $('lab8Preset48').addEventListener('click', () => setGcd(48, 18));
  $('lab8PresetZero').addEventListener('click', () => setGcd(12, 0));
  $('lab8PresetEqual').addEventListener('click', () => setGcd(24, 24));
  $('lab8PresetBig').addEventListener('click', () => setGcd(987654321, 123456789));
  $('lab8PresetFib').addEventListener('click', () => setGcd(6765, 4181));
  const setDiv = (n) => { lab8N = n; lab8SyncInputs(); lab8Changed(); };
  $('lab8DivPreset12').addEventListener('click', () => setDiv(12));
  $('lab8DivPreset36').addEventListener('click', () => setDiv(36));
  $('lab8DivPreset97').addEventListener('click', () => setDiv(97));
  $('lab8DivPreset360').addEventListener('click', () => setDiv(360));
  lab8SyncInputs();
  lab8Render();
}

/* ================= Bài 10: phép toán đồng dư (modulo) ================= */
let lab10Mode = 'mod';
let lab10A = 123456789;
let lab10B = 987654321;
let lab10M = 1000000007;
let lab10PowA = 3;
let lab10PowB = 13;
let lab10PowM = 7;
let lab10Stepper = null;

function lab10LabHtml() {
  return `
    <div id="sec-lab10">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa <code>a</code>, <code>b</code>, <code>m</code> rồi chạy từng bước để xem
         máy lấy dư từng số trước rồi mới cộng, trừ, nhân, và chuẩn hoá số âm về khoảng <code>[0, m-1]</code> ra sao, hoặc bấm Hiện đáp án để xem ba kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm phép toán đồng dư">
        <div class="l15-lab-top">
          <div class="l15-badge">10</div>
          <div>
            <h4>Đồng hồ mod m: lấy dư sau mỗi phép toán</h4>
            <p>Như đồng hồ 12 giờ: 13 giờ chính là 1 giờ vì <code>13 % 12 = 1</code>. Quy tắc vàng: <b>lấy mod sau mỗi phép toán</b>
               để số không phình to — <code>(a + b) % m = ((a % m) + (b % m)) % m</code>, tương tự với trừ và nhân.
               Số âm trong C++ cho dư âm (<code>-3 % 5 = -3</code>) nên phải chuẩn hoá bằng <code>((x % m) + m) % m</code>.
               Chia theo modulo không chia trực tiếp được — cần nghịch đảo modulo.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab10Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab10Modes" role="group" aria-label="Chọn cộng trừ nhân mod hay lũy thừa mod">
            <button type="button" data-mode="mod">Cộng / trừ / nhân mod</button>
            <button type="button" data-mode="pow">Lũy thừa mod (xem trước Bài 11)</button>
          </div>
        </div>
        <div class="labx-params" id="lab10ModParams">
          <label for="lab10ANum">a =</label>
          <input type="number" id="lab10ANum" value="123456789" min="-999999999" max="999999999" step="1" aria-label="Giá trị a">
          <label for="lab10BNum">b =</label>
          <input type="number" id="lab10BNum" value="987654321" min="-999999999" max="999999999" step="1" aria-label="Giá trị b">
          <label for="lab10MNum">m =</label>
          <input type="number" id="lab10MNum" value="1000000007" min="2" max="2000000000" step="1" aria-label="Mô đun m">
          <span class="labx-formula">am = ((a % m) + m) % m — đồng hồ vẽ khi m ≤ 36</span>
        </div>
        <div class="labx-params" id="lab10PowParams" hidden>
          <label for="lab10PowANum">a =</label>
          <input type="number" id="lab10PowANum" value="3" min="-999999" max="999999" step="1" aria-label="Cơ số a">
          <label for="lab10PowBNum">b =</label>
          <input type="number" id="lab10PowBNum" value="13" min="0" max="1000000000" step="1" aria-label="Số mũ b">
          <label for="lab10PowMNum">m =</label>
          <input type="number" id="lab10PowMNum" value="7" min="2" max="2000000000" step="1" aria-label="Mô đun m">
          <span class="labx-formula">a^b mod m bằng bình phương liên tiếp — chi tiết đầy đủ ở Bài 11</span>
        </div>
        <div class="labx-zone">
          <div id="lab10Vars"></div>
          <div id="lab10Zone"></div>
          <div id="lab10Code"></div>
          <div class="l15-arr-tools" id="lab10ModTools">
            <button class="l15-tool" id="lab10PresetSample" type="button">↺ Mẫu bài giảng: a, b lớn, m = 10⁹+7</button>
            <button class="l15-tool" id="lab10PresetClock" type="button">Đồng hồ 12 giờ: 13 và 5, m = 12</button>
            <button class="l15-tool" id="lab10PresetNeg" type="button">Số âm: −3 và 5, m = 5</button>
            <button class="l15-tool" id="lab10Preset100" type="button">(123 + 456) mod 100</button>
          </div>
          <div class="l15-arr-tools" id="lab10PowTools" hidden>
            <button class="l15-tool" id="lab10PowPreset1" type="button">↺ Mẫu giảng: 3¹³ mod 7</button>
            <button class="l15-tool" id="lab10PowPreset2" type="button">Mẫu giảng: 2¹⁰ mod 1000</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab10Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab10Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab10Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab10Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab10Info"></span>
        </div>
        <div class="labx-result" id="lab10Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Bấm <b>Số âm</b>: C++ tính <code>-3 % 5</code> ra mấy, và công thức <code>((x % m) + m) % m</code> biến nó thành mấy? Vì sao kết quả mod không được để âm?</li>
          <li>Ở <b>Đồng hồ 12 giờ</b>, đặt <code>a = 25, b = 11</code>: <code>(a + b) % 12</code> bằng mấy? Nhìn đồng hồ: 25 giờ là mấy giờ, cộng thêm 11 giờ nữa quay tới đâu?</li>
          <li>Sang <b>Lũy thừa mod</b> với <code>2¹⁰ mod 1000</code>: 10 tách thành tổng lũy thừa 2 nào, và vì sao chỉ cần khoảng log b bước thay vì nhân 10 lần?</li>
        </ol>
      </section>
    </div>`;
}

function lab10ModLines() {
  return [
    'long long am = ((a % m) + m) % m;',
    'long long bm = ((b % m) + m) % m;',
    'cout << (am + bm) % m << "\\n";',
    'cout << (long long)((__int128)am * bm % m) << "\\n";',
    'cout << (am - bm + m) % m << "\\n";',
  ];
}
function lab10ClockHtml(m, marks) {
  /* marks: {value: cls} — vẽ đồng hồ m vạch, 0 ở trên cùng, đi theo chiều kim đồng hồ. */
  const C = 110;
  const R = 84;
  let s = '<svg class="labr-clock" viewBox="0 0 220 220" role="img" aria-label="Đồng hồ mod ' + m + '">';
  s += '<circle class="labr-clock-face" cx="' + C + '" cy="' + C + '" r="102"></circle>';
  for (let k = 0; k < m; k++) {
    const ang = (-90 + 360 * k / m) * Math.PI / 180;
    const x = (C + R * Math.cos(ang)).toFixed(1);
    const y = (C + R * Math.sin(ang)).toFixed(1);
    const cls = marks[k] ? ' ' + marks[k] : '';
    s += '<g class="labr-tick' + cls + '"><circle cx="' + x + '" cy="' + y + '" r="' + (m <= 12 ? 15 : 11) + '"></circle>' +
      '<text x="' + x + '" y="' + y + '">' + k + '</text></g>';
  }
  s += '<text class="labr-clock-center" x="' + C + '" y="' + (C + 5) + '">mod ' + m + '</text></svg>';
  return s;
}
function lab10RangeHtml(m, marks) {
  /* marks: [{value, cls, label}] — thanh khoảng [0, m) cho m lớn. */
  const pct = (v) => Math.min(100, Math.max(0, 100 * Number(v) / m));
  let s = '<div class="labr-range"><div class="labr-range-track">';
  marks.forEach((mk) => {
    s += '<span class="labr-range-mark ' + mk.cls + '" style="left:' + pct(mk.value) + '%" title="' + mk.label + ' = ' + mk.value + '"></span>';
  });
  s += '</div><div class="labr-range-ends"><span>0</span><span>m − 1 = ' + (m - 1) + '</span></div></div>';
  return s;
}

function lab10Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab10Modes', 'mode', lab10Mode);
  $('lab10ModParams').hidden = lab10Mode !== 'mod';
  $('lab10PowParams').hidden = lab10Mode !== 'pow';
  $('lab10ModTools').hidden = lab10Mode !== 'mod';
  $('lab10PowTools').hidden = lab10Mode !== 'pow';
  const bubble = $('lab10Bubble');
  const result = $('lab10Result');

  if (lab10Mode === 'mod') {
    const run = lab10ModSteps(lab10A, lab10B, lab10M);
    const step = stepping ? run.steps[stepPos] : null;
    const lastStep = stepping && stepPos === run.steps.length - 1;
    const amN = Number(run.am);
    const bmN = Number(run.bm);
    /* Mỗi hộp chỉ hiện giá trị khi bước tính nó đã chạy; bước 0 toàn '?'. */
    const reached = (t) => stepping && run.steps.findIndex((s) => s.type === t) <= stepPos;
    $('lab10Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'am', value: reached('normA') ? run.am : '?', cls: stepping && step.type === 'normA' ? 'is-current' : (reached('normA') ? 'is-filled' : ''), tag: 'a mod m' },
      { type: 'long long', name: 'bm', value: reached('normB') ? run.bm : '?', cls: stepping && step.type === 'normB' ? 'is-current' : (reached('normB') ? 'is-filled' : ''), tag: 'b mod m' },
      { type: 'long long', name: '(a+b)%m', value: reached('sum') ? run.sum : '?', cls: stepping && step.type === 'sum' ? 'is-current' : (reached('sum') ? 'is-filled' : ''), tag: '' },
      { type: 'long long', name: '(a*b)%m', value: reached('prod') ? run.prod : '?', cls: stepping && step.type === 'prod' ? 'is-current' : (reached('prod') ? 'is-filled' : ''), tag: '__int128' },
      { type: 'long long', name: '(a-b)%m', value: reached('diff') ? run.diff : '?', cls: stepping && step.type === 'diff' ? 'is-current' : (reached('diff') ? 'is-filled' : ''), tag: 'không âm' },
    ]);
    let marks = {};
    let rangeMarks = [];
    if (stepping) {
      const focus = step.type === 'normA' ? amN : step.type === 'normB' ? bmN : Number(step.value);
      marks[focus] = 'is-focus';
      if (step.type !== 'normA') marks[amN] = marks[amN] || 'is-a';
      if (step.type !== 'normB' && step.type !== 'normA') marks[bmN] = marks[bmN] || 'is-b';
      if (step.type !== 'normA') rangeMarks.push({ value: run.am, cls: 'is-a', label: 'am' });
      if (step.type !== 'normB' && step.type !== 'normA') rangeMarks.push({ value: run.bm, cls: 'is-b', label: 'bm' });
      rangeMarks.push({ value: String(focus), cls: 'is-focus', label: 'kết quả bước này' });
    }
    /* Bước 0: đồng hồ trống, chưa đánh dấu am/bm. */
    const viz = lab10M <= 36
      ? '<div class="labr-clock-wrap">' + lab10ClockHtml(lab10M, marks) + '</div>' +
        '<div class="labx-legend"><span><i class="labx-sw labr-sw-a"></i> am' + (reached('normA') ? ' = ' + run.am : '') + '</span>' +
        '<span><i class="labx-sw labr-sw-b"></i> bm' + (reached('normB') ? ' = ' + run.bm : '') + '</span>' +
        '<span><i class="labx-sw labr-sw-focus"></i> giá trị bước đang xét</span></div>'
      : '<p class="labq-bar-note">m = ' + lab10M.toLocaleString('vi-VN') + ' có quá nhiều vạch để vẽ đồng hồ — thanh dưới đây là khoảng [0, m−1], chấm xanh đậm là am, chấm đỏ đô là bm' +
        (stepping ? ', chấm cam đỏ là giá trị của bước đang xét' : '') + '. Thu nhỏ m xuống ≤ 36 để xem đồng hồ.</p>' +
        lab10RangeHtml(lab10M, rangeMarks);
    $('lab10Zone').innerHTML =
      '<div class="l15-arr-label">Đồng hồ mod ' + lab10M + ' <span class="l15-hint">— số cứ quay vòng sau mỗi m: m giờ chính là 0 giờ</span></div>' + viz;
    const lineMap = { normA: 0, normB: 1, sum: 2, prod: 3, diff: 4 };
    $('lab10Code').innerHTML = labqCodeHtml(lab10ModLines(), stepping ? lineMap[step.type] : -1);
    const finalText = '<b>Kết quả:</b> (' + lab10A + ' + ' + lab10B + ') % ' + lab10M + ' = <b>' + run.sum + '</b>; ' +
      '(' + lab10A + ' × ' + lab10B + ') % ' + lab10M + ' = <b>' + run.prod + '</b>; ' +
      '(' + lab10A + ' − ' + lab10B + ') % ' + lab10M + ' = <b>' + run.diff + '</b> — đúng thứ tự in của mã mẫu.';
    if (stepping) {
      $('lab10Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'normA' || step.type === 'normB') {
        const isA = step.type === 'normA';
        const v = isA ? lab10A : lab10B;
        const neg = Number(step.cpp) < 0;
        bubble.innerHTML = 'Chuẩn hoá <code>' + (isA ? 'a' : 'b') + ' = ' + v + '</code>: C++ tính <code>' + v + ' % ' + lab10M + ' = ' + step.cpp + '</code>' +
          (neg
            ? ' — <b>dư âm</b> vì phép <code>%</code> giữ dấu số bị chia! Cộng thêm m: <code>(' + step.cpp + ' + ' + lab10M + ') % ' + lab10M + ' = ' + step.norm + '</code>, đưa về khoảng [0, m−1]. Trên đồng hồ, đi ngược ' + Math.abs(v % lab10M) + ' vạch cũng tới đúng vạch ' + step.norm + '.'
            : ', đã nằm trong [0, m−1] nên <code>' + (isA ? 'am' : 'bm') + ' = ' + step.norm + '</code>. Phần nguyên đã chia hết cho m nên không ảnh hưởng tới dư của tổng/tích sau này.');
        result.innerHTML = '<code>' + (isA ? 'am' : 'bm') + ' = ' + step.norm + '</code> (từ ' + v + ' % ' + lab10M + ' = ' + step.cpp + ' kiểu C++).';
      } else if (step.type === 'sum') {
        bubble.innerHTML = 'Cộng hai số đã lấy dư: <code>' + run.am + ' + ' + run.bm + ' = ' + step.raw + '</code>' +
          (step.sub ? ', lớn hơn hoặc bằng m nên trừ m một lần (lấy dư): <code>' + step.raw + ' % ' + lab10M + ' = ' + step.value + '</code> — trên đồng hồ là quay qua vạch 0 rồi dừng ở ' + step.value + '.' : ', nhỏ hơn m nên giữ nguyên: <code>' + step.value + '</code>.');
        result.innerHTML = '(a + b) % m = <b>' + step.value + '</b>.';
      } else if (step.type === 'diff') {
        bubble.innerHTML = 'Trừ hai số đã lấy dư: <code>' + run.am + ' − ' + run.bm + ' = ' + step.raw + '</code>' +
          (step.add ? ' — âm! Cộng thêm m: <code>' + step.raw + ' + ' + lab10M + ' = ' + step.value + '</code>. Kết quả mod không bao giờ để âm.' : ', không âm nên giữ nguyên: <code>' + step.value + '</code>.');
        result.innerHTML = '(a − b) % m = <b>' + step.value + '</b>.';
      } else {
        bubble.innerHTML = 'Nhân hai số đã lấy dư: <code>' + run.am + ' × ' + run.bm + ' = ' + step.raw + '</code>, lấy dư cho m được <code>' + step.value + '</code>. ' +
          'Tích của hai số đã mod m có thể tới (m−1)² nên mã mẫu dùng <code>__int128</code> cho chắc — với m = 10⁹+7 tích chỉ khoảng 10,8% giới hạn long long, nhưng m trên ~3,04×10⁹ sẽ tràn.' +
          (lastStep ? ' <b>Xong!</b> Cả ba kết quả đều tính từ am, bm — không cần nhân hai số gốc khổng lồ.' : '');
        result.innerHTML = finalText;
      }
    } else {
      $('lab10Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: với <code>m = ' + lab10M + '</code>, chuẩn hoá <code>a</code>, <code>b</code> về khoảng [0, m−1] trên đồng hồ rồi tính cộng, nhân, trừ mod m. ' +
        'Bấm <b>Chạy từng bước</b> để xem từng phép tính, hoặc <b>Hiện đáp án</b> để xem cả ba kết quả ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  /* --- lũy thừa mod (xem trước Bài 11) --- */
  const run = lab10PowSteps(lab10PowA, lab10PowB, lab10PowM);
  const step = stepping ? run.steps[stepPos] : null;
  const lastStep = stepping && stepPos === run.steps.length - 1;
  const accShown = stepping
    ? (step.type === 'mul' ? step.acc : (step.type === 'done' ? run.result : '1'))
    : '1';
  /* Bước 0: chưa bình phương lũy thừa nào, chưa lộ đáp án. */
  const powerReached = (exp) => stepping && run.steps.findIndex((s) => s.type === 'power' && s.exp === exp) <= stepPos;
  $('lab10Vars').innerHTML = labqVarsHtml([
    { type: 'long long', name: 'a mod m', value: powerReached(1) || (stepping && step.type !== 'power') ? run.base : '?', cls: 'is-filled', tag: 'cơ số đã rút' },
    { type: 'long long', name: 'ans', value: accShown, cls: stepping && step.type === 'mul' ? 'is-current' : 'is-filled', tag: 'tích đang gom' },
    { type: 'long long', name: 'a^b mod m', value: lastStep ? run.result : '?', cls: lastStep ? 'is-filled' : '', tag: 'đáp án' },
  ]);
  const powersShown = run.powers.filter((p) => powerReached(p.exp));
  const chips = !run.powers.length
    ? (lastStep
      ? '<span class="laby-chips-empty">(số mũ 0: không cần lũy thừa nào, đáp án là 1 % m)</span>'
      : '<span class="laby-chips-empty">(chưa tính lũy thừa nào)</span>')
    : powersShown.length
      ? powersShown.map((p) => {
        let cls = 'labr-chip';
        let tag = '';
        if (stepping && step.type === 'power' && step.exp === p.exp) { cls += ' is-new'; tag = 'vừa bình phương'; }
        else if (p.chosen) { cls += ' is-on'; tag = 'được chọn'; }
        return '<span class="' + cls + '">' + lab10PowA + '<sup>' + p.exp + '</sup> = ' + p.value + (tag ? ' <small>(' + tag + ')</small>' : '') + '</span>';
      }).join('')
      : '<span class="laby-chips-empty">(chưa tính lũy thừa nào)</span>';
  const chosenText = run.powers.filter((p) => p.chosen).map((p) => p.exp).join(' + ') || '0';
  $('lab10Zone').innerHTML =
    '<div class="l15-arr-label">Các lũy thừa bình phương liên tiếp (đều mod ' + lab10PowM + ')' +
    (lastStep ? ' <span class="l15-hint">— ' + lab10PowB + ' = ' + chosenText + ' nên nhân các ô xanh đậm</span>' : '') + '</div>' +
    '<div class="labr-chips">' + chips + '</div>' +
    '<p class="labq-bar-note">Nhân trực tiếp cần ' + lab10PowB.toLocaleString('vi-VN') + ' lần nhân; bình phương liên tiếp chỉ cần khoảng log₂(' + lab10PowB + ') lũy thừa. Chi tiết đầy đủ ở <b>Bài 11</b>.</p>';
  $('lab10Code').innerHTML = labqCodeHtml([
    '// xem trước — Bài 11 giảng kỹ lũy thừa nhanh',
    'ans = 1; base = a % m;',
    'while (b > 0) {',
    '    if (b % 2 == 1) ans = ans * base % m;',
    '    base = base * base % m; b /= 2;',
    '}',
  ], !stepping ? -1 : (step.type === 'power' ? 4 : (step.type === 'mul' ? 3 : 1)));
  if (stepping) {
    $('lab10Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'power') {
      bubble.innerHTML = 'Bình phương liên tiếp: <code>' + lab10PowA + '<sup>' + step.exp + '</sup> mod ' + lab10PowM + ' = ' + step.value + '</code>' +
        (step.exp === 1 ? ' (lũy thừa đầu tiên là chính cơ số đã rút).' : ' — lấy lũy thừa trước bình phương rồi lấy dư ngay, số không bao giờ phình to.') +
        (step.chosen ? ' Số mũ ' + lab10PowB + ' có chứa ' + step.exp + ' trong tổng lũy thừa 2 nên lũy thừa này <b>được chọn</b> để nhân vào đáp án.' : ' Số mũ ' + lab10PowB + ' không chứa ' + step.exp + ' nên lũy thừa này chỉ để bình phương tiếp, không nhân vào đáp án.');
      result.innerHTML = 'Đã có <code>' + lab10PowA + '<sup>' + step.exp + '</sup> ≡ ' + step.value + ' (mod ' + lab10PowM + ')</code>.';
    } else if (step.type === 'mul') {
      bubble.innerHTML = 'Nhân lũy thừa được chọn <code>' + lab10PowA + '<sup>' + step.exp + '</sup> ≡ ' + step.value + '</code> vào tích đang gom, lấy dư ngay: <code>ans = ' + step.acc + '</code>.';
      result.innerHTML = 'Tích đang gom: <code>ans = ' + step.acc + '</code>.';
    } else {
      bubble.innerHTML = '<b>Xong!</b> <code>' + lab10PowA + '<sup>' + lab10PowB + '</sup> mod ' + lab10PowM + ' = ' + run.result + '</code> — chỉ cần ' + run.powers.length + ' lũy thừa thay vì nhân ' + lab10PowB.toLocaleString('vi-VN') + ' lần. Sang <b>Bài 11</b> để học kỹ lũy thừa nhanh.';
      result.innerHTML = '<b>Kết quả:</b> ' + lab10PowA + '<sup>' + lab10PowB + '</sup> mod ' + lab10PowM + ' = <b>' + run.result + '</b>.';
    }
  } else {
    $('lab10Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ (xem trước Bài 11): tính <code>' + lab10PowA + '<sup>' + lab10PowB + '</sup> mod ' + lab10PowM + '</code> bằng bình phương liên tiếp — tách số mũ thành tổng các lũy thừa của 2, nhân các lũy thừa được chọn, lấy dư sau mỗi lần nhân. ' +
      'Bấm <b>Chạy từng bước</b> để xem từng lũy thừa, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab10Changed() {
  if (lab10Stepper) lab10Stepper.reset();
  lab10Render();
}
function lab10SyncInputs() {
  $('lab10ANum').value = lab10A;
  $('lab10BNum').value = lab10B;
  $('lab10MNum').value = lab10M;
  $('lab10PowANum').value = lab10PowA;
  $('lab10PowBNum').value = lab10PowB;
  $('lab10PowMNum').value = lab10PowM;
}
function lab10Destroy() {
  if (lab10Stepper) { lab10Stepper.destroy(); lab10Stepper = null; }
}
function lab10Init() {
  if (!$('lab10Zone')) return;
  lab10Destroy();
  lab10Stepper = makeLabStepper({
    btn: $('lab10Step'), backBtn: $('lab10Back'), resetBtn: $('lab10Reset'), revealBtn: $('lab10Reveal'),
    total: () => lab10Mode === 'mod'
      ? lab10ModSteps(lab10A, lab10B, lab10M).steps.length
      : lab10PowSteps(lab10PowA, lab10PowB, lab10PowM).steps.length,
    onStep: (i) => lab10Render(i),
    onReset: () => lab10Render(),
  });
  document.querySelectorAll('#lab10Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab10Mode = b.dataset.mode; lab10Changed(); });
  });
  bindLabNum($('lab10ANum'), { min: -999999999, max: 999999999, get: () => lab10A, set: (v) => { lab10A = v; lab10Changed(); } });
  bindLabNum($('lab10BNum'), { min: -999999999, max: 999999999, get: () => lab10B, set: (v) => { lab10B = v; lab10Changed(); } });
  bindLabNum($('lab10MNum'), { min: 2, max: 2000000000, get: () => lab10M, set: (v) => { lab10M = v; lab10Changed(); } });
  bindLabNum($('lab10PowANum'), { min: -999999, max: 999999, get: () => lab10PowA, set: (v) => { lab10PowA = v; lab10Changed(); } });
  bindLabNum($('lab10PowBNum'), { min: 0, max: 1000000000, get: () => lab10PowB, set: (v) => { lab10PowB = v; lab10Changed(); } });
  bindLabNum($('lab10PowMNum'), { min: 2, max: 2000000000, get: () => lab10PowM, set: (v) => { lab10PowM = v; lab10Changed(); } });
  const setMod = (a, b, m) => { lab10A = a; lab10B = b; lab10M = m; lab10SyncInputs(); lab10Changed(); };
  $('lab10PresetSample').addEventListener('click', () => setMod(123456789, 987654321, 1000000007));
  $('lab10PresetClock').addEventListener('click', () => setMod(13, 5, 12));
  $('lab10PresetNeg').addEventListener('click', () => setMod(-3, 5, 5));
  $('lab10Preset100').addEventListener('click', () => setMod(123, 456, 100));
  const setPow = (a, b, m) => { lab10PowA = a; lab10PowB = b; lab10PowM = m; lab10SyncInputs(); lab10Changed(); };
  $('lab10PowPreset1').addEventListener('click', () => setPow(3, 13, 7));
  $('lab10PowPreset2').addEventListener('click', () => setPow(2, 10, 1000));
  lab10SyncInputs();
  lab10Render();
}

/* ================= Bài 12: số lớn BigNum bằng string ================= */
let lab12Mode = 'add';
let lab12A = '999';
let lab12B = '1';
let lab12K = 3;
let lab12Stepper = null;

function lab12LabHtml() {
  return `
    <div id="sec-lab12">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa hai số lớn (gõ chuỗi chữ số dài tùy ý) rồi chạy từng bước để xem máy cộng, trừ,
         nhân từng cột từ phải sang trái, nhớ và mượn ra sao như tính tay hồi tiểu học, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm số lớn BigNum">
        <div class="l15-lab-top">
          <div class="l15-badge">12</div>
          <div>
            <h4>Số lớn bằng string: tính tay từng cột, nhớ đảo ngược kết quả</h4>
            <p>Số dài hàng nghìn chữ số không vừa kiểu dữ liệu nào nên lưu bằng <b>chuỗi</b>, mỗi chữ số một toa tàu.
               Cộng từ phải sang trái: cộng hai chữ số cùng cột cộng số nhớ, viết chữ số đơn vị, nhớ phần chục.
               Chuỗi kết quả xây ngược nên phải <b>đảo ngược</b> ở cuối. So sánh số lớn: dài hơn thì lớn hơn,
               dài bằng nhau mới so từng chữ số từ trái sang. Lab cho gõ tối đa 24 chữ số cho vừa màn hình —
               thuật toán chạy y hệt với 1000 chữ số.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab12Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Phép tính:</span>
          <div class="laby-seg" id="lab12Modes" role="group" aria-label="Chọn cộng trừ hay nhân số lớn">
            <button type="button" data-mode="add">Cộng hai số lớn</button>
            <button type="button" data-mode="sub">Trừ hai số lớn</button>
            <button type="button" data-mode="mul">Nhân với số nhỏ</button>
          </div>
        </div>
        <div class="labx-params">
          <label for="lab12AInput">a =</label>
          <input type="text" class="labr-biginput" id="lab12AInput" value="999" maxlength="24" inputmode="numeric" aria-label="Số lớn a (chuỗi chữ số)">
          <span id="lab12BWrap">
            <label for="lab12BInput">b =</label>
            <input type="text" class="labr-biginput" id="lab12BInput" value="1" maxlength="24" inputmode="numeric" aria-label="Số lớn b (chuỗi chữ số)">
          </span>
          <span id="lab12KWrap" hidden>
            <label for="lab12KNum">× k =</label>
            <input type="number" id="lab12KNum" value="3" min="0" max="99" step="1" aria-label="Số nhỏ k">
          </span>
          <span class="labx-formula">chỉ chữ số 0-9, tối đa 24 chữ số; cột nào hết chữ số thì coi như 0</span>
        </div>
        <div class="labx-zone">
          <div id="lab12Vars"></div>
          <div id="lab12Zone"></div>
          <div id="lab12Code"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab12Preset999" type="button">↺ Mẫu bài giảng: 999 + 1</button>
            <button class="l15-tool" id="lab12Preset123" type="button">Giảng chạy tay: 123 + 987</button>
            <button class="l15-tool" id="lab12PresetLong" type="button">Số rất dài: 999…9 (21 số 9) + 1</button>
            <button class="l15-tool" id="lab12PresetSub" type="button">Trừ mượn: 1000 − 1</button>
            <button class="l15-tool" id="lab12PresetNeg" type="button">Trừ ra âm: 123 − 987</button>
            <button class="l15-tool" id="lab12PresetMul" type="button">Nhân: 12345 × 3</button>
            <button class="l15-tool" id="lab12PresetMul6" type="button">Nhân câu trắc nghiệm: 987654321987654321 × 6</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab12Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab12Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab12Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab12Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab12Info"></span>
        </div>
        <div class="labx-result" id="lab12Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Chạy <b>999 + 1</b> từng bước: bước cuối cùng khác các bước trước ở chỗ nào? Nếu quên xử lý số nhớ còn lại sau khi hết chữ số, kết quả sai thành gì?</li>
          <li>Đặt <code>a = 10000000000</code> (11 chữ số), <code>b = 9999999999</code> (10 chữ số) ở phép trừ: số nào lớn hơn, vì sao không cần so từng chữ số? Rồi đổi b thành 10000000001: lúc này so sánh thế nào?</li>
          <li>Ở phép trừ <b>123 − 987</b>: máy so sánh trước, đổi vai trừ số lớn trừ số bé rồi thêm dấu trừ — vì sao không trừ thẳng 123 − 987 từng cột?</li>
        </ol>
      </section>
    </div>`;
}

function lab12AddLines() {
  return [
    'int i = a.size() - 1, j = b.size() - 1, nho = 0;',
    'while (i >= 0 || j >= 0 || nho) {',
    '    int s = nho;',
    '    if (i >= 0) s += a[i--] - \'0\';',
    '    if (j >= 0) s += b[j--] - \'0\';',
    '    res.push_back(char(\'0\' + s % 10));',
    '    nho = s / 10;',
    '}',
    'reverse(res.begin(), res.end());',
  ];
}
function lab12SubLines() {
  return [
    '// so sánh trước: dài hơn thì lớn hơn;',
    '// dài bằng nhau so từng chữ số từ trái',
    '// trừ số lớn trừ số bé, mượn 1 khi thiếu',
    'int d = da - muon - db;',
    'if (d < 0) { d += 10; muon = 1; } else muon = 0;',
    '// bỏ số 0 ở đầu; a < b thì thêm dấu -',
  ];
}
function lab12MulLines() {
  return [
    'int nho = 0;',
    'for (int i = a.size() - 1; i >= 0; i--) {',
    '    int s = (a[i] - \'0\') * k + nho;',
    '    res.push_back(char(\'0\' + s % 10));',
    '    nho = s / 10;',
    '}',
    'while (nho) { res.push_back(...); nho /= 10; }',
    'reverse(res.begin(), res.end());',
  ];
}

/* Bảng cột tính tay: hàng nhớ/mượn, hàng a, hàng b (kèm dấu phép tính),
   gạch ngang, hàng kết quả. Cột pos đếm từ phải (0 = hàng đơn vị). */
function lab12ColsHtml(cfg) {
  const cols = cfg.cols;
  const colCls = (p) => {
    if (!cfg.stepping) return '';
    if (p === cfg.curPos) return ' is-current';
    if (p < cfg.curPos) return ' is-done';
    return ' is-pending';
  };
  const row = (cells, rowCls) => '<div class="labr-colrow' + (rowCls ? ' ' + rowCls : '') + '" style="grid-template-columns:repeat(' + cols + ',34px)">' + cells + '</div>';
  let carryCells = '';
  let aCells = '';
  let bCells = '';
  let rCells = '';
  for (let p = cols - 1; p >= 0; p--) {
    const carry = cfg.carryAt(p);
    carryCells += '<span class="labr-cell is-carry' + colCls(p) + '">' + (carry === null || carry === 0 ? '' : carry) + '</span>';
    aCells += '<span class="labr-cell' + colCls(p) + '">' + cfg.aAt(p) + '</span>';
    bCells += '<span class="labr-cell' + colCls(p) + '">' + cfg.bAt(p) + '</span>';
    rCells += '<span class="labr-cell is-result' + colCls(p) + '">' + cfg.rAt(p) + '</span>';
  }
  return '<div class="labr-cols-wrap"><div class="labr-cols">' +
    '<div class="labr-oprow"><span class="labr-sign"></span><div class="labr-colrow is-labels" style="grid-template-columns:repeat(' + cols + ',34px)">' +
    Array.from({ length: cols }, (_, i) => '<span class="labr-collabel">' + (i === cols - 1 ? 'đơn vị' : '') + '</span>').join('') + '</div></div>' +
    '<div class="labr-oprow"><span class="labr-sign"></span>' + row(carryCells) + '</div>' +
    '<div class="labr-oprow"><span class="labr-sign"></span>' + row(aCells) + '</div>' +
    '<div class="labr-oprow"><span class="labr-sign">' + cfg.op + '</span>' + row(bCells) + '</div>' +
    '<div class="labr-oprow"><span class="labr-sign"></span><div class="labr-rule" style="width:' + (cols * 38 - 4) + 'px"></div></div>' +
    '<div class="labr-oprow">' + (cfg.resultSign ? '<span class="labr-sign is-negsign">' + cfg.resultSign + '</span>' : '<span class="labr-sign"></span>') + row(rCells) + '</div>' +
    '</div></div>';
}

function lab12Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab12Modes', 'mode', lab12Mode);
  $('lab12BWrap').hidden = lab12Mode === 'mul';
  $('lab12KWrap').hidden = lab12Mode !== 'mul';
  const bubble = $('lab12Bubble');
  const result = $('lab12Result');
  const a = lab12Strip(lab12A);
  const b = lab12Strip(lab12B);

  if (lab12Mode === 'add') {
    const run = lab12AddSteps(a, b);
    /* Cột phụ do số nhớ cuối chỉ xuất hiện khi bước chạy tới nó;
       bước 0 hàng kết quả toàn '?' và chưa có số nhớ nào. */
    const baseCols = Math.max(a.length, b.length);
    const cols = stepping && stepPos >= baseCols ? run.steps.length : baseCols;
    const step = stepping ? run.steps[stepPos] : null;
    const curPos = stepping ? step.pos : -1;
    const lastStep = stepping && stepPos === run.steps.length - 1;
    $('lab12Vars').innerHTML = labqVarsHtml([
      { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
      { type: 'string', name: 'b', value: b, cls: 'is-filled', tag: b.length + ' chữ số' },
      { type: 'int', name: 'nho', value: stepping ? step.carryIn + ' → ' + step.carryOut : '0/1', cls: stepping && step.carryOut ? 'is-current' : 'is-filled', tag: stepping ? 'nhớ sang cột trái' : 'chỉ 0 hoặc 1' },
      { type: 'string', name: 'res (ngược)', value: stepping ? run.built.slice(0, stepPos + 1) : '(rỗng)', cls: 'is-filled', tag: 'xây từ phải sang trái' },
    ]);
    $('lab12Zone').innerHTML =
      '<div class="l15-arr-label">Đặt tính cộng <span class="l15-hint">— số nhỏ phía trên cột là số nhớ mang vào; cột cam đỏ đang cộng</span></div>' +
      lab12ColsHtml({
        cols, stepping, curPos, op: '+',
        carryAt: (p) => (stepping && p <= curPos && p < run.steps.length ? run.steps[p].carryIn : null),
        aAt: (p) => (p < a.length ? a[a.length - 1 - p] : ''),
        bAt: (p) => (p < b.length ? b[b.length - 1 - p] : ''),
        rAt: (p) => (stepping && p <= curPos ? run.steps[p].digit : '?'),
      });
    $('lab12Code').innerHTML = labqCodeHtml(lab12AddLines(), !stepping ? -1 : (lastStep && step.extra ? 1 : 5));
    if (stepping) {
      $('lab12Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length + ' (cột ' + (step.pos + 1) + ' từ phải)';
      const colName = step.pos === 0 ? 'hàng đơn vị' : step.pos === 1 ? 'hàng chục' : step.pos === 2 ? 'hàng trăm' : 'cột thứ ' + (step.pos + 1) + ' từ phải';
      bubble.innerHTML = step.extra
        ? 'Hết chữ số ở cả hai số mà còn <code>nho = ' + step.carryIn + '</code>: điều kiện <code>|| nho</code> trong vòng lặp giữ máy chạy thêm một vòng, viết thêm <b>' + step.digit + '</b> ở cột mới. Quên bước này là lỗi hay gặp nhất với <code>999 + 1</code>!'
        : 'Cộng ' + colName + ': <code>' + step.da + ' + ' + step.db + (step.carryIn ? ' + nhớ ' + step.carryIn : '') + ' = ' + step.sum + '</code>' +
          (step.aDone || step.bDone ? ' (số ngắn hơn đã hết chữ số ở cột này nên coi như 0)' : '') +
          ' → viết <b>' + step.digit + '</b>' + (step.carryOut ? ', nhớ <b>1</b> sang cột bên trái.' : ', không nhớ.') +
          ' Số nhớ chỉ là 0 hoặc 1 vì 9 + 9 + 1 = 19 là lớn nhất.' +
          (lastStep ? ' <b>Xong!</b> Đảo ngược chuỗi xây ngược <code>"' + run.built + '"</code> được <b>' + run.result + '</b>.' : '');
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> ' + a + ' + ' + b + ' = <b>' + run.result + '</b> (đảo ngược "' + run.built + '").'
        : 'Chuỗi đang xây ngược: <code>"' + run.built.slice(0, stepPos + 1) + '"</code> — đọc ngược lại là phần đuôi của đáp án.';
    } else {
      $('lab12Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: cộng hai số lớn <code>' + a + ' + ' + b + '</code> từng cột từ phải sang trái, nhớ phần chục sang cột trái. ' +
        'Bấm <b>Chạy từng bước</b> để cộng từng cột, hoặc <b>Hiện đáp án</b> để xem tổng ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  if (lab12Mode === 'sub') {
    const run = lab12SubSteps(a, b);
    const colSteps = run.steps.filter((s) => s.type === 'col');
    const cols = colSteps.length;
    const step = stepping ? run.steps[stepPos] : null;
    const isCompare = stepping && step.type === 'compare';
    const curPos = stepping && !isCompare ? step.pos : -1;
    const lastStep = stepping && stepPos === run.steps.length - 1;
    /* Bước 0 chưa so sánh xong: đặt tính theo a − b nguyên trạng, chưa đổi vai. */
    const showBig = stepping && !isCompare;
    $('lab12Vars').innerHTML = labqVarsHtml([
      { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
      { type: 'string', name: 'b', value: b, cls: 'is-filled', tag: b.length + ' chữ số' },
      { type: 'int', name: 'muon', value: stepping && !isCompare ? step.borrowIn + ' → ' + step.borrowOut : '0/1', cls: stepping && !isCompare && step.borrowOut ? 'is-current' : 'is-filled', tag: 'mượn 1 = 10 đơn vị' },
      { type: 'string', name: 'res (ngược)', value: stepping && !isCompare ? run.built.slice(0, step.pos + 1) : '(rỗng)', cls: 'is-filled', tag: 'xây từ phải sang trái' },
    ]);
    const topNum = showBig ? run.big : a;
    const botNum = showBig ? run.small : b;
    $('lab12Zone').innerHTML =
      '<div class="l15-arr-label">Đặt tính trừ <span class="l15-hint">— số nhỏ phía trên cột là số mượn mang vào; trừ từng cột từ phải sang trái</span></div>' +
      lab12ColsHtml({
        cols, stepping: stepping && !isCompare, curPos, op: '−',
        resultSign: run.neg && lastStep ? '−' : '',
        carryAt: (p) => (stepping && !isCompare && p <= curPos && p < colSteps.length ? colSteps[p].borrowIn : null),
        aAt: (p) => (p < topNum.length ? topNum[topNum.length - 1 - p] : ''),
        bAt: (p) => (p < botNum.length ? botNum[botNum.length - 1 - p] : ''),
        rAt: (p) => (stepping && showBig && p <= curPos ? colSteps[p].digit : '?'),
      });
    $('lab12Code').innerHTML = labqCodeHtml(lab12SubLines(), !stepping ? -1 : (isCompare ? 0 : 4));
    const cmpText = a.length !== b.length
      ? 'So độ dài trước: <code>a</code> có ' + a.length + ' chữ số, <code>b</code> có ' + b.length + ' chữ số — số dài hơn thì lớn hơn, không cần so từng chữ số.'
      : 'Hai số dài bằng nhau (' + a.length + ' chữ số) nên so từng chữ số từ trái sang: ' +
        (run.steps[0].cmp === 0 ? 'mọi chữ số giống nhau, hai số bằng nhau.' : 'chữ số khác nhau đầu tiên quyết định số lớn hơn.');
    if (stepping) {
      $('lab12Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (isCompare) {
        bubble.innerHTML = '<b>Bước so sánh trước khi trừ.</b> ' + cmpText + ' Kết luận: ' +
          (step.cmp === 0 ? '<code>a = b</code>, hiệu bằng 0.' : run.neg
            ? '<code>a &lt; b</code> nên kết quả âm: máy đổi vai tính <code>' + run.big + ' − ' + run.small + '</code> rồi thêm dấu trừ ở cuối. Trừ thẳng từng cột sẽ mượn mãi không hết.'
            : '<code>a ≥ b</code>, trừ thẳng <code>a − b</code> từng cột được.');
        result.innerHTML = 'Đã so sánh xong: ' + (step.cmp === 0 ? 'a = b' : run.neg ? 'a &lt; b (kết quả sẽ âm)' : 'a ≥ b') + '.';
      } else {
        const colName = step.pos === 0 ? 'hàng đơn vị' : step.pos === 1 ? 'hàng chục' : step.pos === 2 ? 'hàng trăm' : 'cột thứ ' + (step.pos + 1) + ' từ phải';
        const eff = step.da - step.borrowIn;
        bubble.innerHTML = 'Trừ ' + colName + ': <code>' + step.da + (step.borrowIn ? ' − mượn ' + step.borrowIn : '') + ' − ' + step.db + '</code>' +
          (step.borrowOut
            ? ' không đủ trừ nên <b>mượn 1</b> từ cột bên trái (1 chục = 10 đơn vị): <code>(' + eff + ' + 10) − ' + step.db + ' = ' + step.digit + '</code>, ghi nhớ mượn 1 cho cột sau.'
            : ' = <b>' + step.digit + '</b>, không phải mượn.') +
          (step.bDone ? ' Số trừ đã hết chữ số ở cột này nên coi như 0.' : '') +
          (lastStep ? ' <b>Xong!</b> Đảo ngược "' + run.built + '" rồi bỏ số 0 ở đầu' + (run.neg ? ', thêm dấu trừ vì a &lt; b' : '') + ' được <b>' + run.result + '</b>.' : '');
        result.innerHTML = lastStep
          ? '<b>Kết quả:</b> ' + a + ' − ' + b + ' = <b>' + run.result + '</b>.'
          : 'Chuỗi đang xây ngược: <code>"' + run.built.slice(0, step.pos + 1) + '"</code>.';
      }
    } else {
      $('lab12Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: trừ hai số lớn <code>' + a + ' − ' + b + '</code>. Trước hết máy phải so sánh hai số để biết trừ thẳng hay đổi vai rồi thêm dấu trừ. ' +
        'Bấm <b>Chạy từng bước</b> để xem bước so sánh và mượn từng cột, hoặc <b>Hiện đáp án</b> để xem hiệu ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  /* --- nhân với số nhỏ --- */
  const run = lab12MulSteps(a, lab12K);
  const step = stepping ? run.steps[stepPos] : null;
  const lastStep = stepping && stepPos === run.steps.length - 1;
  if (lab12K === 0) {
    $('lab12Vars').innerHTML = labqVarsHtml([
      { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
      { type: 'int', name: 'k', value: 0, cls: 'is-filled', tag: 'số nhỏ' },
    ]);
    $('lab12Code').innerHTML = labqCodeHtml(lab12MulLines(), -1);
    if (stepping) {
      $('lab12Zone').innerHTML = '<p class="labq-bar-note">Nhân với 0: mọi chữ số nhân 0 đều bằng 0, kết quả là <b>0</b> — không cần chạy cột nào.</p>';
      bubble.innerHTML = '<code>' + a + ' × 0 = 0</code>. Đặt k khác 0 để xem nhân từng cột.';
      result.innerHTML = '<b>Kết quả:</b> ' + a + ' × 0 = <b>0</b>.';
      $('lab12Info').textContent = 'Bước 1 / 1';
    } else {
      $('lab12Zone').innerHTML = '<p class="labq-bar-note">Số nhỏ k đang bằng 0 — bấm Chạy từng bước để xem máy xử lý trường hợp này.</p>';
      bubble.innerHTML = 'Nhiệm vụ: nhân số lớn <code>' + a + '</code> với số nhỏ <code>k = 0</code>. Theo em, kết quả là bao nhiêu? Bấm <b>Chạy từng bước</b> hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
      $('lab12Info').textContent = 'Bước 0 / 1';
    }
    return;
  }
  /* Cột phụ do số nhớ cuối chỉ xuất hiện khi bước chạy tới nó. */
  const cols = stepping && stepPos >= a.length ? run.steps.length : a.length;
  const curPos = stepping ? step.pos : -1;
  $('lab12Vars').innerHTML = labqVarsHtml([
    { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
    { type: 'int', name: 'k', value: lab12K, cls: 'is-filled', tag: 'số nhỏ' },
    { type: 'int', name: 'nho', value: stepping ? step.carryIn + ' → ' + step.carryOut : '—', cls: stepping && step.carryOut ? 'is-current' : 'is-filled', tag: 'nhân lớn thì nhớ lớn' },
    { type: 'string', name: 'res (ngược)', value: stepping ? run.built.slice(0, stepPos + 1) : '(rỗng)', cls: 'is-filled', tag: 'xây từ phải sang trái' },
  ]);
  $('lab12Zone').innerHTML =
    '<div class="l15-arr-label">Đặt tính nhân <span class="l15-hint">— nhân từng chữ số với k từ phải sang trái, cộng số nhớ, viết chữ số đơn vị</span></div>' +
    lab12ColsHtml({
      cols, stepping, curPos, op: '×',
      carryAt: (p) => (stepping && p <= curPos && p < run.steps.length ? run.steps[p].carryIn : null),
      aAt: (p) => (p < a.length ? a[a.length - 1 - p] : ''),
      bAt: (p) => (p === 0 ? String(lab12K) : ''),
      rAt: (p) => (stepping && p <= curPos ? run.steps[p].digit : '?'),
    });
  $('lab12Code').innerHTML = labqCodeHtml(lab12MulLines(), !stepping ? -1 : (step.extra ? 6 : 3));
  if (stepping) {
    $('lab12Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    bubble.innerHTML = step.extra
      ? 'Hết chữ số mà còn <code>nho = ' + step.carryIn + '</code>: viết tiếp chữ số <b>' + step.digit + '</b> của số nhớ' + (step.carryOut ? ', vẫn còn nhớ ' + step.carryOut + ' viết tiếp cột sau.' : ' — nhớ đã hết.')
      : 'Nhân cột ' + (step.pos + 1) + ' từ phải: <code>' + step.da + ' × ' + lab12K + (step.carryIn ? ' + nhớ ' + step.carryIn : '') + ' = ' + step.sum + '</code> → viết <b>' + step.digit + '</b>' +
        (step.carryOut ? ', nhớ <b>' + step.carryOut + '</b> sang cột trái (nhân với số nhỏ lớn hơn 9 thì số nhớ có thể lớn hơn 1).' : ', không nhớ.') +
        (lastStep ? ' <b>Xong!</b> Đảo ngược "' + run.built + '" được <b>' + run.result + '</b>.' : '');
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> ' + a + ' × ' + lab12K + ' = <b>' + run.result + '</b>.'
      : 'Chuỗi đang xây ngược: <code>"' + run.built.slice(0, stepPos + 1) + '"</code>.';
  } else {
    $('lab12Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: nhân số lớn <code>' + a + '</code> với số nhỏ <code>k = ' + lab12K + '</code> từng cột từ phải sang trái, cộng số nhớ rồi viết chữ số đơn vị. ' +
      'Bấm <b>Chạy từng bước</b> để nhân từng cột, hoặc <b>Hiện đáp án</b> để xem tích ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab12Changed() {
  if (lab12Stepper) lab12Stepper.reset();
  lab12Render();
}
function lab12SyncInputs() {
  $('lab12AInput').value = lab12A;
  $('lab12BInput').value = lab12B;
  $('lab12KNum').value = lab12K;
}
function lab12Destroy() {
  if (lab12Stepper) { lab12Stepper.destroy(); lab12Stepper = null; }
}
function lab12Init() {
  if (!$('lab12Zone')) return;
  lab12Destroy();
  lab12Stepper = makeLabStepper({
    btn: $('lab12Step'), backBtn: $('lab12Back'), resetBtn: $('lab12Reset'), revealBtn: $('lab12Reveal'),
    total: () => lab12Mode === 'add' ? lab12AddSteps(lab12A, lab12B).steps.length
      : lab12Mode === 'sub' ? lab12SubSteps(lab12A, lab12B).steps.length
        : lab12MulSteps(lab12A, lab12K).steps.length,
    onStep: (i) => lab12Render(i),
    onReset: () => lab12Render(),
  });
  document.querySelectorAll('#lab12Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab12Mode = b.dataset.mode; lab12Changed(); });
  });
  const bindBig = (input, get, set) => {
    input.addEventListener('input', () => {
      const v = input.value.replace(/[^0-9]/g, '').slice(0, 24);
      if (v !== input.value) input.value = v;
      if (!v) return; /* rỗng tạm thời: giữ số cũ */
      set(lab12Strip(v));
    });
    input.addEventListener('change', () => { input.value = get(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  };
  bindBig($('lab12AInput'), () => lab12A, (v) => { lab12A = v; lab12Changed(); });
  bindBig($('lab12BInput'), () => lab12B, (v) => { lab12B = v; lab12Changed(); });
  bindLabNum($('lab12KNum'), { min: 0, max: 99, get: () => lab12K, set: (v) => { lab12K = v; lab12Changed(); } });
  const setLab12 = (mode, a, b, k) => {
    lab12Mode = mode;
    lab12A = a;
    if (b !== undefined) lab12B = b;
    if (k !== undefined) lab12K = k;
    lab12SyncInputs();
    lab12Changed();
  };
  $('lab12Preset999').addEventListener('click', () => setLab12('add', '999', '1'));
  $('lab12Preset123').addEventListener('click', () => setLab12('add', '123', '987'));
  $('lab12PresetLong').addEventListener('click', () => setLab12('add', '999999999999999999999', '1'));
  $('lab12PresetSub').addEventListener('click', () => setLab12('sub', '1000', '1'));
  $('lab12PresetNeg').addEventListener('click', () => setLab12('sub', '123', '987'));
  $('lab12PresetMul').addEventListener('click', () => setLab12('mul', '12345', undefined, 3));
  $('lab12PresetMul6').addEventListener('click', () => setLab12('mul', '987654321987654321', undefined, 6));
  lab12SyncInputs();
  lab12Render();
}

/* ================= Bài 21: mảng đánh dấu — đếm tần suất ================= */
const LAB21_SAMPLE = [1, 2, 2, 3, 3, 3, 2];
let lab21Arr = LAB21_SAMPLE.slice();
let lab21Stepper = null;

function lab21LabHtml() {
  return `
    <div id="sec-lab21">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa từng ô của dãy rồi chạy từng bước để xem máy bỏ bi vào từng ngăn
         <code>cnt[x]</code> rồi quét các ngăn từ nhỏ lên tìm số xuất hiện nhiều nhất, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm mảng đánh dấu đếm tần suất">
        <div class="l15-lab-top">
          <div class="l15-badge">21</div>
          <div>
            <h4>Ngăn tủ cnt[x]: giá trị là địa chỉ ngăn</h4>
            <p>Hình dung các ngăn tủ đánh số theo giá trị: gặp <code>x</code> thì bỏ một viên bi vào ngăn <code>cnt[x]</code>
               (<code>cnt[x]++</code>). Đếm xong, quét các ngăn từ nhỏ lên, chỉ đổi kỷ lục khi gặp ngăn <b>nhiều hơn hẳn</b>
               nên khi hòa, đáp án là số nhỏ nhất trong các số cùng tần suất cao nhất. Ngăn có hơn 1 bi là số bị trùng;
               ngăn 0 bi trong <code>1..n</code> là số thiếu. Bài giảng dùng 101 ngăn 0..100 — lab rút gọn miền giá trị
               cho vừa màn hình, giá trị âm được dời chỉ số bằng offset như lời giảng.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab21Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label">Dãy a <span class="l15-hint">— bấm vào ô để sửa số (từ −9 tới 12), dấu × để bớt phần tử; ô cam đỏ đang được đếm</span></div>
          <div class="l15-arr labz-arr" id="lab21Arr"></div>
          <div class="l15-arr-label labz-rowlabel" id="lab21BinsLabel"></div>
          <div class="l15-arr labz-arr" id="lab21Bins"></div>
          <div id="lab21Vars"></div>
          <div id="lab21Code"></div>
          <div class="labx-warn l15-warn" id="lab21Warn" hidden></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab21Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab21Rand" type="button">🎲 Dãy ngẫu nhiên</button>
            <button class="l15-tool" id="lab21PresetSample" type="button">↺ Mẫu bài giảng [1, 2, 2, 3, 3, 3, 2]</button>
            <button class="l15-tool" id="lab21PresetTie" type="button">Hòa nhau [5, 5, 1, 1, 2]</button>
            <button class="l15-tool" id="lab21PresetNeg" type="button">Có số âm [−2, −2, 0, 3, 3, 3]</button>
            <button class="l15-tool" id="lab21PresetMiss" type="button">Thiếu &amp; trùng [1, 2, 4, 4, 6]</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab21Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab21Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab21Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab21Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab21Info"></span>
        </div>
        <div class="labx-result" id="lab21Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu bài giảng, số 2 và số 3 cùng xuất hiện 3 lần — vì sao đáp án là 2? Nếu vòng quét đổi kỷ lục khi <code>cnt[v] &gt;= bestCnt</code> (lớn hơn hoặc bằng) thì đáp án thành số nào?</li>
          <li>Bấm <b>Thiếu &amp; trùng</b>: số nào bị trùng (ngăn hơn 1 bi), số nào thiếu trong 1..5 (ngăn 0 bi)?</li>
          <li>Bấm <b>Có số âm</b>: giá trị −2 bỏ vào ngăn chỉ số mấy sau khi dời offset? Vì sao không dùng thẳng <code>cnt[-2]</code> được, và khi nào nên bỏ mảng đánh dấu để dùng map (Bài 15)?</li>
        </ol>
      </section>
    </div>`;
}

function lab21Lines() {
  return [
    'vector<int> cnt(MAXV + 1, 0);',
    'for (int i = 0; i < n; i++) cnt[a[i]]++;',
    'int best = 0, bestCnt = 0;',
    'for (int v = 0; v <= MAXV; v++)',
    '    if (cnt[v] > bestCnt) { bestCnt = cnt[v]; best = v; }',
  ];
}

function lab21Render(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  const keepArr = !!(opts && opts.keepArr);
  const run = lab21FreqSteps(lab21Arr);
  const step = stepping ? run.steps[stepPos] : null;
  const lastStep = stepping && stepPos === run.steps.length - 1;
  const lo = Math.min(0, Math.min.apply(null, lab21Arr));
  const hi = Math.max(9, Math.max.apply(null, lab21Arr));
  const offset = -lo;
  /* Số bi trong ngăn v tại thời điểm đang hiển thị (bước 0: mọi ngăn 0 bi). */
  const countAt = (v) => {
    if (!stepping) return 0;
    if (step.type === 'init') return 0;
    if (step.type === 'count') {
      let c = 0;
      for (let i = 0; i <= step.i; i++) if (lab21Arr[i] === v) c++;
      return c;
    }
    return run.cnt[v] || 0;
  };
  labzRenderEditable($('lab21Arr'), lab21Arr, {
    min: -9, max: 12, disabled: stepping, keepArr,
    cell: (i) => {
      let cls = '';
      let tag = '';
      if (stepping && step.type === 'count' && i === step.i) { cls = 'is-current'; tag = 'đang đếm'; }
      else if (stepping && step.type === 'count' && i < step.i) cls = 'is-seg';
      else if (stepping && step.type === 'scan') cls = 'is-seg';
      return { label: 'a[' + i + ']', aria: 'Phần tử a[' + i + ']', cls, tag };
    },
    onChange: (keep) => { if (lab21Stepper) lab21Stepper.reset(); lab21Render(undefined, { keepArr: keep }); },
    onRemove: (i) => { if (lab21Arr.length > 3) { lab21Arr.splice(i, 1); lab21Changed(true); } },
  });
  $('lab21BinsLabel').innerHTML = 'Các ngăn cnt <span class="l15-hint">— gặp x thì cnt[x]++; ngăn xanh đậm đang giữ kỷ lục nhiều nhất' +
    (offset ? '; giá trị âm dời chỉ số: ngăn của x là cnt[x + ' + offset + ']' : '') + '</span>';
  const binCells = [];
  for (let v = lo; v <= hi; v++) {
    const c = countAt(v);
    let cls = '';
    let tag = '';
    if (stepping && step.type === 'count' && v === step.x) { cls = 'is-current'; tag = 'vừa ++'; }
    else if (stepping && step.type === 'scan' && v === step.v) { cls = 'is-current'; tag = 'đang quét'; }
    else if (lastStep && v === run.mode) { cls = 'is-done'; tag = 'nhiều nhất'; }
    else if (stepping && step.type === 'scan' && v === step.best) { cls = 'is-done'; tag = 'kỷ lục'; }
    else if (c > 0) cls = 'is-seg';
    binCells.push({ label: 'cnt[' + v + ']', value: c, cls, tag });
  }
  $('lab21Bins').innerHTML = labzRowHtml(binCells);
  const bestShown = stepping && step.type === 'scan' ? step.best : run.mode;
  const bestCntShown = stepping && step.type === 'scan' ? step.bestCnt : run.modeCnt;
  const leastShown = stepping && step.type === 'scan' ? step.least : run.least;
  const leastCntShown = stepping && step.type === 'scan' ? step.leastCnt : run.leastCnt;
  /* Bước 0 và giai đoạn đếm: chưa quét ngăn nào nên chưa có kỷ lục. */
  const scanShown = stepping && step.type === 'scan';
  $('lab21Vars').innerHTML = labqVarsHtml([
    { type: 'int', name: 'best', value: scanShown ? bestShown : '—', cls: scanShown && step.upBest ? 'is-current' : 'is-filled', tag: scanShown && step.upBest ? 'vừa đổi kỷ lục' : 'số nhiều nhất' },
    { type: 'int', name: 'bestCnt', value: scanShown ? bestCntShown : '—', cls: 'is-filled', tag: 'số lần' },
    { type: 'int', name: 'ít nhất', value: scanShown ? leastShown : '—', cls: scanShown && step.upLeast ? 'is-current' : 'is-filled', tag: scanShown ? leastCntShown + ' lần' : '' },
  ]);
  $('lab21Code').innerHTML = labqCodeHtml(lab21Lines(), !stepping ? -1 : (step.type === 'init' ? 0 : step.type === 'count' ? 1 : 4));
  const warn = $('lab21Warn');
  warn.hidden = true;
  if (offset) {
    warn.hidden = false;
    warn.innerHTML = '<b>Có giá trị âm:</b> số âm không làm chỉ số mảng được (<code>cnt[-2]</code> là lỗi). Lab dời chỉ số bằng offset ' + offset + ': giá trị <code>x</code> vào ngăn <code>cnt[x + ' + offset + ']</code>. Cách khác là dùng <code>map</code> (Bài 15) — không cần biết trước miền giá trị.';
  }
  const bubble = $('lab21Bubble');
  const result = $('lab21Result');
  const tieText = run.modes.length > 1
    ? ' (hòa với ' + run.modes.filter((v) => v !== run.mode).join(', ') + ' cùng ' + run.modeCnt + ' lần — quét từ nhỏ lên, chỉ đổi khi lớn hơn hẳn nên đáp án là số nhỏ nhất)'
    : '';
  const finalText = '<b>Kết quả:</b> số xuất hiện nhiều nhất là <b>' + run.mode + '</b> (' + run.modeCnt + ' lần)' + tieText +
    '; ít nhất (trong các số có mặt) là <b>' + run.least + '</b> (' + run.leastCnt + ' lần)' +
    (run.leasts.length > 1 ? ' (hòa với ' + run.leasts.filter((v) => v !== run.least).join(', ') + ')' : '') +
    '. Số bị trùng (cnt &gt; 1): ' + (run.dups.length ? run.dups.join(', ') : 'không có') +
    '. Số thiếu trong 1..' + lab21Arr.length + ' (cnt = 0): ' + (run.missing.length ? run.missing.join(', ') : 'không có') + '.';
  if (stepping) {
    $('lab21Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length +
      (step.type === 'count' ? ' (đếm a[' + step.i + '])' : step.type === 'scan' ? ' (quét ngăn ' + step.v + ')' : '');
    if (step.type === 'init') {
      bubble.innerHTML = 'Khởi tạo mọi ngăn bằng 0 — quên khởi tạo là đếm từ giá trị rác, sai ngay từ đầu. Giờ duyệt dãy một lần: gặp <code>x</code> thì <code>cnt[x]++</code>, mỗi số chỉ tốn đúng một phép cộng vào ngăn của nó.';
      result.innerHTML = 'Mọi ngăn đang 0 bi.';
    } else if (step.type === 'count') {
      bubble.innerHTML = 'Gặp <code>a[' + step.i + '] = ' + step.x + '</code>: bỏ một bi vào ngăn ' + step.x + (offset ? ' (chỉ số mảng là ' + step.x + ' + ' + offset + ' = ' + (step.x + offset) + ' sau khi dời offset)' : '') +
        ' → <code>cnt[' + step.x + '] = ' + step.c + '</code>' +
        (step.c > 1 ? ' — lần thứ ' + step.c + ' gặp giá trị ' + step.x + ', ngăn này đã có hơn 1 bi nên ' + step.x + ' là số bị trùng.' : ' — lần đầu gặp giá trị ' + step.x + '.');
      result.innerHTML = 'Đã đếm ' + (step.i + 1) + ' / ' + lab21Arr.length + ' phần tử.';
    } else {
      bubble.innerHTML = 'Quét ngăn <code>' + step.v + '</code>: có <code>' + step.c + '</code> bi. ' +
        (step.upBest
          ? 'Nhiều hơn hẳn kỷ lục trước đó nên kỷ lục đổi thành <code>best = ' + step.best + ', bestCnt = ' + step.bestCnt + '</code>.'
          : step.c === step.bestCnt
            ? '<b>Bằng kỷ lục</b> ' + step.bestCnt + ' nhưng không lớn hơn hẳn, điều kiện <code>cnt[v] &gt; bestCnt</code> sai nên kỷ lục giữ nguyên ở số ' + step.best + ' — vì quét từ nhỏ lên, khi hòa đáp án là số nhỏ hơn.'
            : 'Không hơn kỷ lục ' + step.bestCnt + ' nên kỷ lục giữ nguyên ở số ' + step.best + '.') +
        (step.upLeast ? ' Đây cũng là số ít nhất tới đây (' + step.leastCnt + ' lần).' : '') +
        (lastStep ? ' <b>Xong!</b> Quét hết các ngăn chỉ tốn O(MAXV) — không cần sắp xếp, không cần tìm kiếm.' : '');
      result.innerHTML = lastStep ? finalText
        : 'Kỷ lục tới đây: số <b>' + step.best + '</b> (' + step.bestCnt + ' lần); ít nhất tới đây: số <b>' + step.least + '</b> (' + step.leastCnt + ' lần).';
    }
  } else {
    $('lab21Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: đếm tần suất dãy <code>[' + lab21Arr.join(', ') + ']</code> bằng mảng ngăn <code>cnt</code> — gặp x thì bỏ một bi vào ngăn x — rồi quét các ngăn để tìm số xuất hiện nhiều nhất, ít nhất, số bị trùng và số thiếu. ' +
      'Theo em, số nào nhiều nhất? Bấm <b>Chạy từng bước</b> để đếm rồi quét, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab21Changed(rebuild) {
  if (lab21Stepper) lab21Stepper.reset();
  lab21Render(undefined, { keepArr: !rebuild });
}
function lab21Destroy() {
  if (lab21Stepper) { lab21Stepper.destroy(); lab21Stepper = null; }
}
function lab21Init() {
  if (!$('lab21Arr')) return;
  lab21Destroy();
  lab21Stepper = makeLabStepper({
    btn: $('lab21Step'), backBtn: $('lab21Back'), resetBtn: $('lab21Reset'), revealBtn: $('lab21Reveal'),
    total: () => lab21FreqSteps(lab21Arr).steps.length,
    onStep: (i) => lab21Render(i),
    onReset: () => lab21Render(),
  });
  $('lab21Add').addEventListener('click', () => {
    if (lab21Arr.length < 10) { lab21Arr.push(0); lab21Changed(true); }
  });
  $('lab21Rand').addEventListener('click', () => {
    lab21Arr = lab21Arr.map(() => Math.floor(Math.random() * 8));
    lab21Changed(true);
  });
  $('lab21PresetSample').addEventListener('click', () => { lab21Arr = LAB21_SAMPLE.slice(); lab21Changed(true); });
  $('lab21PresetTie').addEventListener('click', () => { lab21Arr = [5, 5, 1, 1, 2]; lab21Changed(true); });
  $('lab21PresetNeg').addEventListener('click', () => { lab21Arr = [-2, -2, 0, 3, 3, 3]; lab21Changed(true); });
  $('lab21PresetMiss').addEventListener('click', () => { lab21Arr = [1, 2, 4, 4, 6]; lab21Changed(true); });
  lab21Render();
}


/* ================= Đợt 4 nhóm 1: Bài 2 / 5 / 7 / 13 =================
   Cùng khung các đợt trước: sửa tham số cập nhật ngay không mất focus,
   Chạy từng bước / Bước tiếp / Quay lại / Làm lại / Hiện đáp án qua
   makeLabStepper (mở ở bước 0 chưa lộ đáp án), bong bóng Thầy giải
   thích từng trạng thái, thử thách nhỏ. Thuật toán thuần nằm trong
   khối LAB-PURE ở trên (lab2SumSteps, lab5GcdSteps, lab7OpSteps,
   lab13Ops...) để kiểm chứng brute-force trích đúng mã chạy. */

/* ================= Bài 2: nhập xuất cin/cout ================= */
let lab2Mode = 'sum';
let lab2Raw = '5\n1 2 3 4 5';
let lab2Fast = true;
let lab2LineN = 5;
let lab2LineText = 'Hello World';
let lab2Strategy = 'trap';
let lab2Stepper = null;

function lab2LabHtml() {
  return `
    <div id="sec-lab2">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa dữ liệu nhập rồi chạy từng bước để xem <code>cin</code> hút từng giá trị vào hộp biến và <code>cout</code> đẩy kết quả ra như thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm nhập xuất cin cout">
        <div class="l15-lab-top">
          <div class="l15-badge">2</div>
          <div>
            <h4>Vòi cin và ống cout: dữ liệu chảy qua bộ đệm</h4>
            <p><code>cin &gt;&gt; x</code> bỏ qua mọi khoảng trắng và dấu xuống dòng rồi hút một giá trị vào hộp <code>x</code>;
               <code>cout &lt;&lt; sum &lt;&lt; '\\n'</code> đẩy kết quả ra màn hình. Hai dòng
               <code>ios::sync_with_stdio(false); cin.tie(nullptr);</code> ở đầu <code>main</code> gỡ hai sợi dây buộc
               <code>cin/cout</code> với nhập xuất cũ của C nên đọc ghi nhanh hơn hẳn — kết quả không đổi, chỉ tốc độ đổi.
               Bẫy kinh điển: sau <code>cin &gt;&gt; n</code>, ký tự <code>'\\n'</code> còn sót trong bộ đệm làm
               <code>getline</code> nhận chuỗi rỗng nếu quên <code>cin.ignore()</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab2Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab2Modes" role="group" aria-label="Chọn tính tổng hay bẫy getline">
            <button type="button" data-mode="sum">Đọc n số, tính tổng</button>
            <button type="button" data-mode="line">Bẫy getline sau cin &gt;&gt; n</button>
          </div>
        </div>
        <div class="labx-params" id="lab2SumParams">
          <label for="lab2Raw">Dữ liệu nhập:</label>
          <textarea class="labt-raw" id="lab2Raw" rows="2" maxlength="160" aria-label="Dữ liệu nhập cho chương trình tính tổng">5
1 2 3 4 5</textarea>
          <span class="laby-param-label">Fast IO:</span>
          <div class="laby-seg" id="lab2FastSeg" role="group" aria-label="Bật tắt hai dòng tối ưu tốc độ">
            <button type="button" data-fast="1">Bật (2 dòng tối ưu)</button>
            <button type="button" data-fast="0">Tắt</button>
          </div>
        </div>
        <div class="labx-params" id="lab2LineParams" hidden>
          <label for="lab2LineNNum">n =</label>
          <input type="number" id="lab2LineNNum" value="5" min="-99" max="999" step="1" aria-label="Số n nhập trước">
          <label for="lab2LineText">Dòng chữ:</label>
          <input type="text" class="labt-text" id="lab2LineText" value="Hello World" maxlength="30" aria-label="Dòng chữ có khoảng trắng">
          <span class="laby-param-label">Cách đọc:</span>
          <div class="laby-seg" id="lab2StrategySeg" role="group" aria-label="Chọn cách đọc dòng sau khi nhập n">
            <button type="button" data-strategy="trap">getline ngay (bẫy)</button>
            <button type="button" data-strategy="word">cin &gt;&gt; s</button>
            <button type="button" data-strategy="fix">ignore + getline</button>
          </div>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab2ZoneLabel"></div>
          <div id="lab2Stream"></div>
          <div id="lab2Vars"></div>
          <div id="lab2Code"></div>
          <div class="labx-warn l15-warn" id="lab2Warn" hidden></div>
          <div class="l15-arr-tools" id="lab2SumTools">
            <button class="l15-tool" id="lab2PresetSample" type="button">↺ Mẫu bài giảng: 5 rồi 1 2 3 4 5</button>
            <button class="l15-tool" id="lab2PresetLines" type="button">Mỗi số một dòng</button>
            <button class="l15-tool" id="lab2PresetOneLine" type="button">Tất cả trên một dòng</button>
            <button class="l15-tool" id="lab2PresetShort" type="button">Thiếu dữ liệu: n = 4, chỉ có 2 số</button>
            <button class="l15-tool" id="lab2PresetBig" type="button">Số lớn: tổng vượt int</button>
          </div>
          <div class="l15-arr-tools" id="lab2LineTools" hidden>
            <button class="l15-tool" id="lab2PresetHello" type="button">↺ Mẫu: n = 5, dòng "Hello World"</button>
            <button class="l15-tool" id="lab2PresetName" type="button">Tên có dấu cách: "Sigma School"</button>
            <button class="l15-tool" id="lab2PresetOneWord" type="button">Một từ: "Hello"</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab2Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab2Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab2Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab2Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab2Info"></span>
        </div>
        <div class="labx-result" id="lab2Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Bấm <b>Mỗi số một dòng</b> rồi <b>Tất cả trên một dòng</b>: vì sao tổng vẫn như nhau? <code>cin &gt;&gt;</code> bỏ qua những ký tự nào khi đọc số?</li>
          <li>Sang chế độ <b>Bẫy getline</b>, giữ nguyên dữ liệu và lần lượt chọn ba cách đọc: cách nào lấy được trọn <code>Hello World</code>, cách nào chỉ lấy <code>Hello</code>, cách nào lấy chuỗi rỗng? Vì sao?</li>
          <li>Ở chế độ tính tổng, tắt <b>Fast IO</b> rồi chạy lại: kết quả có đổi không? Với <code>n</code> tới <code>10^6</code> số, vì sao bài giảng dặn viết hai dòng tối ưu ngay đầu <code>main</code>?</li>
        </ol>
      </section>
    </div>`;
}

function lab2SumLines() {
  const head = lab2Fast
    ? ['ios::sync_with_stdio(false);', 'cin.tie(nullptr);']
    : ['// (chưa có hai dòng tối ưu tốc độ)'];
  return head.concat([
    'int n;',
    "if (!(cin >> n)) return 0;",
    'long long sum = 0, x;',
    'for (int i = 0; i < n; i++) { cin >> x; sum += x; }',
    "cout << sum << '\\n';",
  ]);
}
function lab2SumLineOf(type) {
  const off = lab2Fast ? 2 : 1;
  if (type === 'fastio') return 0;
  if (type === 'readN' || type === 'failN') return off + 1;
  if (type === 'readX' || type === 'failX') return off + 3;
  return off + 4;
}
function lab2LineLines() {
  const tail = lab2Strategy === 'trap'
    ? ['getline(cin, s);   // đọc ngay sau cin >> n']
    : lab2Strategy === 'word'
      ? ['cin >> s;          // đọc một từ']
      : ['cin.ignore();      // bỏ ký tự \\n còn sót', 'getline(cin, s);   // đọc trọn dòng'];
  return [
    'int n; string s;',
    'cin >> n;',
  ].concat(tail).concat([
    "cout << '[' << s << ']';",
  ]);
}
function lab2LineLineOf(type) {
  if (type === 'readN') return 1;
  if (type === 'ignore') return 2;
  if (type === 'print') return lab2LineLines().length - 1;
  return lab2Strategy === 'fix' ? 3 : 2;
}
function lab2StreamHtml(run, step) {
  /* Hiện dữ liệu nhập dạng chip từng giá trị đã đọc + phần còn lại. */
  let html = '<div class="labt-stream">';
  run.reads.forEach((r, i) => {
    let cls = 'labt-tok';
    if (step) {
      if (step.type === 'readN' && i === 0) cls += ' is-current';
      else if (step.type === 'readX' && i === step.readIdx) cls += ' is-current';
      else if ((step.type === 'readX' && i < step.readIdx) || step.type === 'print' || step.type === 'failX') cls += ' is-done';
      else if (step.type === 'readN' && i > 0) cls += ' is-pending';
    }
    html += '<span class="' + cls + '"><small>' + (r.kind === 'n' ? 'n' : 'x') + '</small><b>' + esc(r.text) + '</b></span>';
    if (i < run.reads.length - 1) html += '<span class="labt-arrow" aria-hidden="true">→</span>';
  });
  if (run.leftoverText) {
    html += '<span class="labt-leftover">còn lại trong bộ đệm: <code>' + esc(run.leftoverText) + '</code> (chương trình không đọc nữa)</span>';
  }
  if (run.reads.length === 0) html += '<span class="labt-leftover">chưa đọc được giá trị nào</span>';
  return html + '</div>';
}
function lab2BufHtml(run, step) {
  /* Bộ đệm "<n>\n<line>\n": ký tự đã qua mờ đi, con trỏ đứng ở ký tự sắp đọc. */
  const pos = step ? step.pos : 0;
  let html = '<div class="labt-buf" aria-label="Bộ đệm nhập">';
  for (let i = 0; i < run.buf.length; i++) {
    const c = run.buf[i];
    const disp = c === '\n' ? '\\n' : (c === ' ' ? '␣' : esc(c));
    let cls = 'labt-bufchar';
    if (step) {
      if (i < pos) cls += ' is-done';
      if (i === pos) cls += ' is-current';
      if (c === '\n' && i === run.afterN) cls += ' is-leftover';
    }
    html += '<span class="' + cls + '">' + disp + '</span>';
  }
  html += '<span class="labt-bufchar is-eof">EOF</span></div>';
  html += '<p class="labt-note">Ký tự <code>\\n</code> viền đỏ là dấu xuống dòng còn sót sau <code>cin &gt;&gt; n</code>; ô cam đỏ là vị trí con trỏ đọc đang đứng.</p>';
  return html;
}

function lab2Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab2Modes', 'mode', lab2Mode);
  labzSegSync('lab2FastSeg', 'fast', lab2Fast ? '1' : '0');
  labzSegSync('lab2StrategySeg', 'strategy', lab2Strategy);
  $('lab2SumParams').hidden = lab2Mode !== 'sum';
  $('lab2LineParams').hidden = lab2Mode !== 'line';
  $('lab2SumTools').hidden = lab2Mode !== 'sum';
  $('lab2LineTools').hidden = lab2Mode !== 'line';
  const bubble = $('lab2Bubble');
  const result = $('lab2Result');
  const warn = $('lab2Warn');
  warn.hidden = true;
  if (lab2Mode === 'sum') {
    $('lab2ZoneLabel').innerHTML = 'Luồng dữ liệu <span class="l15-hint">— chip cam đỏ là giá trị vừa được <code>cin</code> hút vào, chip mờ là đã đọc xong</span>';
    const run = lab2SumSteps(lab2Raw, lab2Fast);
    const step = stepping ? run.steps[stepPos] : null;
    $('lab2Stream').innerHTML = lab2StreamHtml(run, stepping ? step : null);
    const doneTypes = new Set();
    if (stepping) for (let i = 0; i <= stepPos; i++) doneTypes.add(run.steps[i].type + ':' + (run.steps[i].i === undefined ? '' : run.steps[i].i));
    let nVal = '?'; let xVal = '?'; let sumVal = '?';
    if (stepping) {
      if (step.type === 'readN' || step.type === 'readX' || step.type === 'failX' || step.type === 'print') nVal = run.n;
      if (step.type === 'readX') { xVal = step.x; sumVal = step.sum; }
      if (step.type === 'readN') sumVal = '0';
      if (step.type === 'failX') {
        if (step.reason === 'eof') { xVal = 'rác!'; sumVal = '?'; }
        else if (step.reason === 'overflow') { xVal = step.x; sumVal = step.sum; }
        else { xVal = '0 (đọc lỗi)'; sumVal = step.sum; }
      }
      if (step.type === 'print') {
        sumVal = run.indeterminate ? '?' : run.sum;
        xVal = run.indeterminate ? 'rác!'
          : run.values.length ? run.values[run.values.length - 1]
            : (run.ok ? '—' : (run.failInfo && run.failInfo.reason === 'overflow' ? 'giá trị biên' : '0 (đọc lỗi)'));
      }
    }
    $('lab2Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'n', value: nVal, cls: stepping && step.type === 'readN' ? 'is-current' : (nVal !== '?' ? 'is-filled' : ''), tag: stepping && step.type === 'readN' ? 'vừa đọc' : '' },
      { type: 'long long', name: 'x', value: xVal, cls: stepping && (step.type === 'readX' || step.type === 'failX') ? 'is-current' : (xVal !== '?' ? 'is-filled' : ''), tag: stepping && step.type === 'readX' ? 'vừa đọc' : '' },
      { type: 'long long', name: 'sum', value: sumVal, cls: stepping && step.type === 'readX' ? 'is-current' : (sumVal !== '?' ? 'is-filled' : ''), tag: stepping && step.type === 'readX' ? 'sum += x' : '' },
    ]);
    $('lab2Code').innerHTML = labqCodeHtml(lab2SumLines(), stepping ? lab2SumLineOf(step.type) : -1);
    if (stepping) {
      $('lab2Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'fastio') {
        bubble.innerHTML = lab2Fast
          ? 'Hai dòng đầu <code>main</code>: <code>ios::sync_with_stdio(false)</code> gỡ sợi dây đồng bộ với nhập xuất cũ của C, <code>cin.tie(nullptr)</code> gỡ sợi dây buộc <code>cin</code> phải chờ <code>cout</code>. Kết quả in ra <b>không đổi</b>, chỉ đọc ghi nhanh hơn hẳn — cứu bạn khỏi TLE khi có hàng triệu số.'
          : '<b>Chưa có hai dòng tối ưu:</b> <code>cin/cout</code> vẫn bị đồng bộ với C và chờ nhau sau mỗi lần dùng nên chậm hơn hẳn. Với vài số thì không sao, nhưng <code>n</code> tới <code>10^6</code> số rất dễ TLE. Bật <b>Fast IO</b> ở trên để đối chiếu — kết quả vẫn vậy, chỉ nhanh hơn.';
      } else if (step.type === 'readN') {
        bubble.innerHTML = '<code>cin &gt;&gt; n</code> hút giá trị đầu tiên: <code>n = ' + run.n + '</code>. Trước khi hút, <code>cin</code> bỏ qua mọi khoảng trắng và dấu xuống dòng nên số nằm cùng dòng hay khác dòng đều đọc như nhau.' +
          (run.n <= 0 ? ' <code>n ≤ 0</code> nên vòng <code>for (i = 0; i &lt; n; i++)</code> không chạy lần nào, <code>sum</code> giữ nguyên 0.' : ' Vòng lặp sẽ đọc tiếp đúng <code>' + run.n + '</code> số nữa.');
      } else if (step.type === 'readX') {
        bubble.innerHTML = 'Lần đọc thứ ' + (step.i + 1) + ': <code>cin &gt;&gt; x</code> hút <code>x = ' + step.x + '</code>, rồi <code>sum += x</code>: <code>' + step.before + ' + ' + step.x + ' = ' + step.sum + '</code>. <code>sum</code> là <code>long long</code> nên cộng nhiều số lớn vẫn không tràn như <code>int</code>.';
      } else if (step.type === 'failN') {
        bubble.innerHTML = '<b>Không đọc được n:</b> dữ liệu nhập trống hoặc bắt đầu bằng chữ nên <code>cin &gt;&gt; n</code> thất bại, điều kiện <code>if (!(cin &gt;&gt; n)) return 0;</code> đúng và chương trình <b>dừng ngay, không in gì</b>. Hãy sửa dữ liệu nhập cho bắt đầu bằng một số nguyên.';
      } else if (step.type === 'failX') {
        if (step.reason === 'eof') {
          bubble.innerHTML = '<b>Hết dữ liệu ở lần đọc thứ ' + (step.i + 1) + ':</b> bộ đệm chỉ còn khoảng trắng nên <code>cin &gt;&gt; x</code> thất bại ngay từ đầu — <code>x</code> chưa từng được khởi tạo nên giữ <b>giá trị rác không xác định</b>, và <code>sum</code> từ đó không đoán được nữa. Thầy đã chạy thử bằng g++ thật: chương trình in ra một con số rác khác nhau tùy máy. Bài học: đề bài đúng luôn cho đủ <code>n</code> số; muốn chắc chắn, kiểm tra <code>if (!(cin &gt;&gt; x))</code> như cách mã mẫu kiểm tra <code>n</code>.';
        } else if (step.reason === 'overflow') {
          bubble.innerHTML = '<b>Số vượt quá long long ở lần đọc thứ ' + (step.i + 1) + ':</b> <code>cin &gt;&gt; x</code> ghi giá trị biên <code>' + step.x + '</code> vào <code>x</code> và luồng vào trạng thái lỗi — các vòng sau <code>x</code> giữ nguyên giá trị biên nên <code>sum</code> cộng thêm nó ở mỗi vòng còn lại, thành <code>' + step.sum + '</code> (cộng dồn vượt quá <code>long long</code> thì <code>sum</code> tràn, vòng quanh thành số âm như máy thật). Đây là lý do bài giảng dặn dùng <code>long long</code> và để ý giới hạn dữ liệu.';
        } else {
          bubble.innerHTML = '<b>Gặp ký tự không phải số ở lần đọc thứ ' + (step.i + 1) + '</b>' + (step.bad ? ' (<code>' + esc(step.bad) + '</code>)' : '') + ': <code>cin &gt;&gt; x</code> ghi <code>0</code> vào <code>x</code> và luồng vào trạng thái lỗi — các lần đọc sau đều bị bỏ qua nên <code>sum</code> đứng yên ở <code>' + step.sum + '</code>, tổng của phần đã đọc được.';
        }
      } else if (step.type === 'print') {
        bubble.innerHTML = run.indeterminate
          ? '<code>cout &lt;&lt; sum &lt;&lt; \'\\n\'</code> vẫn in ra một con số — nhưng là <b>giá trị rác không xác định</b> vì <code>x</code> chưa khởi tạo đã bị cộng vào <code>sum</code> khi dữ liệu thiếu. Lab không bịa con số đó: hãy bổ sung đủ <code>' + run.n + '</code> số vào dữ liệu nhập rồi chạy lại.'
          : '<code>cout &lt;&lt; sum &lt;&lt; \'\\n\'</code> đẩy kết quả ra màn hình: <b>' + run.sum + '</b>.' +
            (step.incomplete ? ' Lưu ý dữ liệu có chỗ đọc lỗi nên đây là tổng tính theo đúng hành vi của <code>cin</code> khi gặp lỗi.' : ' Đúng như chạy tay: cộng lần lượt ' + run.values.join(' + ') + ' = ' + run.sum + '.') +
            (run.leftoverText ? ' Phần <code>' + esc(run.leftoverText) + '</code> còn nằm trong bộ đệm vì chương trình chỉ đọc đúng <code>n</code> số rồi dừng.' : '');
      }
      const lastStep = stepPos === run.steps.length - 1;
      result.innerHTML = lastStep
        ? (run.n === null
          ? '<b>Kết quả:</b> chương trình dừng ở <code>if (!(cin &gt;&gt; n)) return 0;</code> nên <b>không in gì</b>.'
          : run.indeterminate
            ? '<b>Kết quả:</b> dữ liệu thiếu so với <code>n = ' + run.n + '</code> — chương trình thật in <b>giá trị rác không xác định</b> (x chưa khởi tạo). Phần đã đọc được cộng thành ' + run.sum + ', nhưng con số in ra không đoán được.'
            : '<b>Kết quả:</b> chương trình in ra <b>' + run.printed + '</b>' + (run.ok ? ' — tổng của ' + run.values.length + ' số đã đọc.' : ' — theo đúng hành vi của cin khi dữ liệu có chỗ đọc lỗi.'))
        : 'Dữ liệu đang chảy từ bộ đệm vào các hộp biến. Hộp cam đỏ vừa được <code>cin</code> hút vào ở bước này.';
      if (step.type === 'failN' || step.type === 'failX') {
        warn.hidden = false;
        warn.innerHTML = '<b>Cảnh báo dữ liệu:</b> ' + (step.type === 'failN'
          ? 'không đọc được <code>n</code> — chương trình thật dừng ngay tại <code>return 0</code>.'
          : step.reason === 'eof'
            ? 'thiếu số so với <code>n = ' + run.n + '</code> — <code>x</code> chưa khởi tạo giữ giá trị rác, kết quả in ra không xác định.'
            : step.reason === 'overflow'
              ? 'có số vượt quá <code>long long</code> — <code>x</code> nhận giá trị biên và luồng vào trạng thái lỗi.'
              : 'gặp ký tự không phải số — <code>x</code> nhận 0, luồng vào trạng thái lỗi, tổng chỉ tính phần đã đọc.');
      }
    } else {
      $('lab2Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: chương trình đọc <code>n</code> rồi đọc <code>n</code> số và in tổng. Dữ liệu nhập hiện tại nằm ở ô phía trên — em sửa tùy ý (thử để mỗi số một dòng, hoặc thiếu số). Bấm <b>Chạy từng bước</b> để xem <code>cin</code> hút từng giá trị, hoặc <b>Hiện đáp án</b> để xem tổng ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- chế độ bẫy getline --- */
  $('lab2ZoneLabel').innerHTML = 'Bộ đệm nhập <span class="l15-hint">— dữ liệu là <code>n</code> rồi xuống dòng rồi dòng chữ; con trỏ đọc di chuyển qua từng ký tự</span>';
  const run = lab2LineSteps(lab2LineN, lab2LineText, lab2Strategy);
  const step = stepping ? run.steps[stepPos] : null;
  $('lab2Stream').innerHTML = lab2BufHtml(run, stepping ? step : null);
  let sVal = '?';
  if (stepping && (step.type === 'getlineTrap' || step.type === 'readWord' || step.type === 'getlineFix' || step.type === 'print')) {
    sVal = run.s === '' ? '"" (rỗng)' : '"' + run.s + '"';
  }
  $('lab2Vars').innerHTML = labqVarsHtml([
    { type: 'int', name: 'n', value: stepping ? lab2LineN : '?', cls: stepping && step.type === 'readN' ? 'is-current' : (stepping ? 'is-filled' : ''), tag: stepping && step.type === 'readN' ? 'vừa đọc' : '' },
    { type: 'string', name: 's', value: sVal, cls: sVal !== '?' ? 'is-current' : '', tag: sVal !== '?' ? 'vừa đọc' : '' },
  ]);
  $('lab2Code').innerHTML = labqCodeHtml(lab2LineLines(), stepping ? lab2LineLineOf(step.type) : -1);
  if (stepping) {
    $('lab2Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'readN') {
      bubble.innerHTML = '<code>cin &gt;&gt; n</code> hút số <code>' + lab2LineN + '</code> và <b>dừng ngay trước ký tự <code>\\n</code></b> ở cuối dòng số. Ký tự xuống dòng đó vẫn còn nằm trong bộ đệm (ô viền đỏ) — đây là nguồn gốc của cái bẫy ở bước sau.';
    } else if (step.type === 'getlineTrap') {
      bubble.innerHTML = '<b>Bẫy!</b> <code>getline(cin, s)</code> đọc từ vị trí con trỏ tới <code>\\n</code> kế tiếp — mà <code>\\n</code> còn sót nằm ngay tại đó nên <code>getline</code> dừng lập tức: <code>s</code> nhận <b>chuỗi rỗng</b>, dòng chữ thật vẫn nằm nguyên trong bộ đệm chưa ai đọc.';
    } else if (step.type === 'readWord') {
      bubble.innerHTML = '<code>cin &gt;&gt; s</code> bỏ qua mọi khoảng trắng (kể cả <code>\\n</code> còn sót) rồi hút <b>một từ</b>: <code>s = "' + esc(run.s) + '"</code>. Nó dừng ở khoảng trắng đầu tiên nên phần còn lại của dòng bị bỏ lại trong bộ đệm — muốn cả dòng có dấu cách thì phải dùng <code>getline</code>.';
    } else if (step.type === 'ignore') {
      bubble.innerHTML = '<code>cin.ignore()</code> bỏ qua đúng một ký tự kế tiếp — chính là <code>\\n</code> còn sót sau số <code>n</code>. Con trỏ giờ đứng ở đầu dòng chữ thật, sẵn sàng cho <code>getline</code> ở bước sau.';
    } else if (step.type === 'getlineFix') {
      bubble.innerHTML = '<code>getline(cin, s)</code> đọc trọn cả dòng kể cả khoảng trắng: <code>s = "' + esc(run.s) + '"</code>. Đây là cách chuẩn của bài giảng: đọc số bằng <code>cin &gt;&gt;</code> xong, muốn đọc cả dòng thì <code>cin.ignore()</code> một lần rồi mới <code>getline</code>.';
    } else if (step.type === 'print') {
      bubble.innerHTML = '<code>cout &lt;&lt; \'[\' &lt;&lt; s &lt;&lt; \']\'</code> in ra <b>[' + esc(run.s) + ']</b>.' +
        (lab2Strategy === 'trap' ? ' Hai dấu ngoặc dính nhau vì <code>s</code> rỗng — dấu hiệu quen thuộc của bẫy quên <code>cin.ignore()</code>.' : '');
    }
    const lastStep = stepPos === run.steps.length - 1;
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> <code>s = "' + esc(run.s) + '"</code>, chương trình in <b>[' + esc(run.s) + ']</b>.' +
        (lab2Strategy === 'trap' ? ' Dòng chữ thật chưa hề được đọc — hãy chuyển sang <b>ignore + getline</b> để đối chiếu.' : '')
      : 'Con trỏ đọc đang di chuyển trong bộ đệm. Để ý ký tự <code>\\n</code> viền đỏ còn sót sau số <code>n</code>.';
  } else {
    $('lab2Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: nhập <code>n = ' + lab2LineN + '</code> rồi đọc dòng chữ <code>"' + esc(lab2LineText) + '"</code>. Theo em, cách đọc đang chọn sẽ lấy được gì vào <code>s</code>? Bấm <b>Chạy từng bước</b> để xem con trỏ đọc di chuyển trong bộ đệm, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab2Changed() {
  if (lab2Stepper) lab2Stepper.reset();
  lab2Render();
}
function lab2Destroy() {
  if (lab2Stepper) { lab2Stepper.destroy(); lab2Stepper = null; }
}
function lab2Init() {
  if (!$('lab2Stream')) return;
  lab2Destroy();
  lab2Stepper = makeLabStepper({
    btn: $('lab2Step'), backBtn: $('lab2Back'), resetBtn: $('lab2Reset'), revealBtn: $('lab2Reveal'),
    total: () => lab2Mode === 'sum' ? lab2SumSteps(lab2Raw, lab2Fast).steps.length : lab2LineSteps(lab2LineN, lab2LineText, lab2Strategy).steps.length,
    onStep: (i) => lab2Render(i),
    onReset: () => lab2Render(),
  });
  document.querySelectorAll('#lab2Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab2Mode = b.dataset.mode; lab2Changed(); });
  });
  document.querySelectorAll('#lab2FastSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab2Fast = b.dataset.fast === '1'; lab2Changed(); });
  });
  document.querySelectorAll('#lab2StrategySeg button').forEach((b) => {
    b.addEventListener('click', () => { lab2Strategy = b.dataset.strategy; lab2Changed(); });
  });
  $('lab2Raw').value = lab2Raw;
  $('lab2Raw').addEventListener('input', function () { lab2Raw = this.value; lab2Changed(); });
  bindLabNum($('lab2LineNNum'), { min: -99, max: 999, get: () => lab2LineN, set: (v) => { lab2LineN = v; lab2Changed(); } });
  $('lab2LineText').value = lab2LineText;
  $('lab2LineText').addEventListener('input', function () { lab2LineText = this.value; lab2Changed(); });
  const setRaw = (raw) => { lab2Raw = raw; $('lab2Raw').value = raw; lab2Changed(); };
  $('lab2PresetSample').addEventListener('click', () => setRaw('5\n1 2 3 4 5'));
  $('lab2PresetLines').addEventListener('click', () => setRaw('5\n1\n2\n3\n4\n5'));
  $('lab2PresetOneLine').addEventListener('click', () => setRaw('5 1 2 3 4 5'));
  $('lab2PresetShort').addEventListener('click', () => setRaw('4\n10 20'));
  $('lab2PresetBig').addEventListener('click', () => setRaw('3\n1000000000 1000000000 1000000000'));
  const setLine = (n, text) => {
    lab2LineN = n; lab2LineText = text;
    $('lab2LineNNum').value = n; $('lab2LineText').value = text;
    lab2Changed();
  };
  $('lab2PresetHello').addEventListener('click', () => setLine(5, 'Hello World'));
  $('lab2PresetName').addEventListener('click', () => setLine(3, 'Sigma School'));
  $('lab2PresetOneWord').addEventListener('click', () => setLine(7, 'Hello'));
  lab2Render();
}

/* ================= Bài 5: hàm, tham trị / tham chiếu ================= */
let lab5Mode = 'call';
let lab5A = 12;
let lab5B = 18;
let lab5A0 = 5;
let lab5New = 10;
let lab5Stepper = null;

function lab5LabHtml() {
  return `
    <div id="sec-lab5">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa <code>a</code>, <code>b</code> rồi chạy từng bước để xem hàm được gọi, chồng khung ngăn xếp và trao giá trị trả về như thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm hàm và tham chiếu">
        <div class="l15-lab-top">
          <div class="l15-badge">5</div>
          <div>
            <h4>Cái máy hàm: bỏ nguyên liệu vào, nhận kết quả ra</h4>
            <p>Hàm đóng gói một việc nhỏ: <code>gcd_ll(a, b)</code> tính ƯCLN bằng Euclid đệ quy
               (<code>if (b == 0) return a;</code> là điều kiện dừng), <code>max_ll(a, b)</code> trả về số lớn hơn bằng
               <code>return a &gt; b ? a : b;</code>. Mỗi lần gọi hàm, máy chồng một khung mới lên ngăn xếp;
               <code>return</code> gỡ khung và trao giá trị về cho nơi gọi. Tham trị <code>f(int x)</code> đưa
               <b>bản photocopy</b> — sửa trong hàm không đổi bản gốc; tham chiếu <code>f(int &amp;x)</code> đưa
               <b>bản gốc</b> — sửa trong hàm là đổi luôn biến ngoài hàm.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab5Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab5Modes" role="group" aria-label="Chọn gọi hàm đệ quy hay tham trị tham chiếu">
            <button type="button" data-mode="call">Gọi hàm &amp; giá trị trả về</button>
            <button type="button" data-mode="ref">Tham trị đối chiếu tham chiếu</button>
          </div>
        </div>
        <div class="labx-params" id="lab5CallParams">
          <label for="lab5ANum">a =</label>
          <input type="number" id="lab5ANum" value="12" min="0" max="9999" step="1" aria-label="Giá trị a">
          <input type="range" id="lab5ARange" value="12" min="0" max="60" step="1" aria-label="Kéo để đổi a">
          <label for="lab5BNum">b =</label>
          <input type="number" id="lab5BNum" value="18" min="0" max="9999" step="1" aria-label="Giá trị b">
          <input type="range" id="lab5BRange" value="18" min="0" max="60" step="1" aria-label="Kéo để đổi b">
        </div>
        <div class="labx-params" id="lab5RefParams" hidden>
          <label for="lab5A0Num">a ban đầu =</label>
          <input type="number" id="lab5A0Num" value="5" min="-99" max="99" step="1" aria-label="Giá trị a ban đầu">
          <input type="range" id="lab5A0Range" value="5" min="-20" max="20" step="1" aria-label="Kéo để đổi a ban đầu">
          <label for="lab5NewNum">x = (trong hàm)</label>
          <input type="number" id="lab5NewNum" value="10" min="-99" max="99" step="1" aria-label="Giá trị gán cho x trong hàm">
          <input type="range" id="lab5NewRange" value="10" min="-20" max="20" step="1" aria-label="Kéo để đổi giá trị gán">
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab5ZoneLabel"></div>
          <div id="lab5Stage"></div>
          <div id="lab5Vars"></div>
          <div id="lab5Code"></div>
          <div class="l15-arr-tools" id="lab5CallTools">
            <button class="l15-tool" id="lab5PresetSample" type="button">↺ Mẫu bài giảng: a = 12, b = 18</button>
            <button class="l15-tool" id="lab5PresetCoprime" type="button">Nguyên tố cùng nhau: 17, 5</button>
            <button class="l15-tool" id="lab5PresetZero" type="button">Chạm điều kiện dừng ngay: 9, 0</button>
            <button class="l15-tool" id="lab5PresetEqual" type="button">Hai số bằng nhau: 24, 24</button>
          </div>
          <div class="l15-arr-tools" id="lab5RefTools" hidden>
            <button class="l15-tool" id="lab5PresetRefSample" type="button">↺ Mẫu bài giảng: a = 5, x = 10</button>
            <button class="l15-tool" id="lab5PresetSame" type="button">Gán trùng giá trị: a = 7, x = 7</button>
            <button class="l15-tool" id="lab5PresetNeg" type="button">Số âm: a = −3, x = 8</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab5Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab5Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab5Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab5Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab5Info"></span>
        </div>
        <div class="labx-result" id="lab5Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Đặt <code>a = 30, b = 12</code>: ngăn xếp chồng tối đa mấy khung <code>gcd_ll</code>? Khung nào chạm điều kiện dừng <code>b == 0</code>?</li>
          <li>Sang chế độ <b>Tham trị đối chiếu tham chiếu</b>, đặt <code>a = 7, x = 7</code>: sau khi gọi, hai hộp <code>a</code> có khác nhau không? Vì sao trường hợp này dễ làm em tưởng nhầm hai cách truyền giống hệt nhau?</li>
          <li>Nếu hàm <code>gcd_ll</code> quên dòng <code>if (b == 0) return a;</code> thì điều gì xảy ra? Còn hàm kiểu <code>int</code> mà quên <code>return</code> thì nơi gọi nhận được gì?</li>
        </ol>
      </section>
    </div>`;
}

function lab5CallLines() {
  return [
    'long long gcd_ll(long long a, long long b) {',
    '    if (b == 0) return a;',
    '    return gcd_ll(b, a % b);',
    '}',
    'long long max_ll(long long a, long long b) {',
    '    return a > b ? a : b;',
    '}',
    "cout << gcd_ll(a, b) << '\\n';",
    "cout << max_ll(a, b) << '\\n';",
  ];
}
function lab5CallLineOf(step) {
  if (step.type === 'call') return step.depth === 0 ? 7 : 2;
  if (step.type === 'base') return 1;
  if (step.type === 'return') return 1;
  if (step.type === 'max') return 5;
  return 8;
}
function lab5StackHtml(run, step) {
  /* Khung ngăn xếp: khung dưới chờ, khung trên cùng đang chạy.
     Bước 0: ngăn xếp trống, main chưa gọi hàm nào. */
  let visible = 0;
  let returning = -1;
  if (step) {
    if (step.type === 'call' || step.type === 'base') visible = step.depth + 1;
    else if (step.type === 'return') { visible = step.depth + 1; returning = step.depth; }
    else visible = 0;
  }
  let html = '<div class="labt-stack">';
  if (visible === 0) {
    html += '<div class="labt-frame is-main"><b>main</b><span>' +
      (step && step.type === 'print'
        ? 'đã in ƯCLN = ' + run.g + ' và số lớn hơn = ' + run.mx + ' — ngăn xếp trống, chương trình kết thúc'
        : step && step.type === 'max'
          ? 'đã nhận ƯCLN = ' + run.g + ' từ gcd_ll, đang gọi max_ll(' + run.frames[0].a + ', ' + run.frames[0].b + ')'
          : 'chưa gọi hàm nào — ngăn xếp đang trống') + '</span></div>';
  } else {
    for (let d = 0; d < visible; d++) {
      const f = run.frames[d];
      const isTop = d === visible - 1;
      let cls = 'labt-frame';
      if (isTop) cls += ' is-current';
      if (d === returning) cls += ' is-returning';
      let note = 'đang chờ khung con trả kết quả';
      if (isTop && step.type === 'call') note = 'b = ' + f.b + ' khác 0 nên gọi gcd_ll(' + f.b + ', ' + f.a + ' % ' + f.b + ')';
      if (isTop && step.type === 'base') note = 'b == 0: chạm điều kiện dừng, sắp return ' + f.a;
      if (d === returning) note = 'return ' + run.g + ' — trao giá trị về khung gọi rồi khung này biến mất';
      html += '<div class="' + cls + '"><b>gcd_ll(' + f.a + ', ' + f.b + ')</b><span>' + note + '</span></div>';
    }
    html += '<div class="labt-frame is-main"><b>main</b><span>đang chờ gcd_ll(' + run.frames[0].a + ', ' + run.frames[0].b + ') trả kết quả</span></div>';
  }
  return html + '</div>';
}
function lab5RefPanelHtml(title, sig, aVal, xVal, phase, isRef) {
  const xShown = xVal === null ? '?' : xVal;
  const xGone = phase === 'after';
  let aCls = 'labt-box';
  let xCls = 'labt-box';
  if (phase === 'assign') xCls += ' is-current';
  if (phase === 'assign' && isRef) aCls += ' is-current';
  if (phase === 'call') xCls += ' is-current';
  if (xGone) xCls += ' is-gone';
  return '<div class="labt-refpanel' + (isRef ? ' is-ref' : '') + '">' +
    '<div class="labt-refhead"><code>' + esc(sig) + '</code></div>' +
    '<div class="labt-refboxes">' +
    '<span class="' + aCls + '"><small>int a — ngoài hàm</small><b>' + aVal + '</b>' +
    (isRef && (phase === 'call' || phase === 'assign') ? '<span class="labx-tag">x chính là hộp này</span>' : '') + '</span>' +
    '<span class="labt-link" aria-hidden="true">' + (isRef ? '⇄' : '⇢') + '</span>' +
    '<span class="' + xCls + '"><small>' + (isRef ? 'int &amp;x — trong hàm' : 'int x — trong hàm') + '</small><b>' + (xGone ? 'đã mất' : xShown) + '</b>' +
    (phase === 'call' ? '<span class="labx-tag">' + (isRef ? 'cùng một hộp' : 'bản photocopy') + '</span>' : '') +
    (phase === 'assign' ? '<span class="labx-tag">vừa gán x = ' + xShown + '</span>' : '') + '</span>' +
    '</div><p class="labt-note">' + title + '</p></div>';
}

function lab5Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab5Modes', 'mode', lab5Mode);
  $('lab5CallParams').hidden = lab5Mode !== 'call';
  $('lab5RefParams').hidden = lab5Mode !== 'ref';
  $('lab5CallTools').hidden = lab5Mode !== 'call';
  $('lab5RefTools').hidden = lab5Mode !== 'ref';
  const bubble = $('lab5Bubble');
  const result = $('lab5Result');
  if (lab5Mode === 'call') {
    $('lab5ZoneLabel').innerHTML = 'Ngăn xếp lời gọi <span class="l15-hint">— khung cam đỏ đang chạy, khung dưới đang chờ kết quả trả về</span>';
    const run = lab5GcdSteps(lab5A, lab5B);
    const step = stepping ? run.steps[stepPos] : null;
    $('lab5Stage').innerHTML = lab5StackHtml(run, stepping ? step : null);
    let gVal = '?'; let mxVal = '?';
    if (stepping) {
      if (step.type === 'max' || step.type === 'print') { gVal = run.g; mxVal = step.type === 'print' ? run.mx : '?'; }
      if (step.type === 'return' && step.depth === 0) gVal = run.g;
    }
    $('lab5Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'a', value: lab5A, cls: 'is-filled' },
      { type: 'long long', name: 'b', value: lab5B, cls: 'is-filled' },
      { type: 'long long', name: 'gcd_ll(a, b)', value: gVal, cls: gVal !== '?' ? 'is-current' : '', tag: gVal !== '?' ? 'giá trị trả về' : '' },
      { type: 'long long', name: 'max_ll(a, b)', value: mxVal, cls: mxVal !== '?' ? 'is-current' : '', tag: mxVal !== '?' ? 'giá trị trả về' : '' },
    ]);
    $('lab5Code').innerHTML = labqCodeHtml(lab5CallLines(), stepping ? lab5CallLineOf(step) : -1);
    if (stepping) {
      $('lab5Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'call' && step.depth === 0) {
        bubble.innerHTML = '<code>main</code> gọi <code>gcd_ll(' + step.a + ', ' + step.b + ')</code>: máy chồng khung đầu tiên lên ngăn xếp, sao chép hai giá trị vào hai tham số <code>a, b</code> của hàm. Trong khung, <code>b = ' + step.b + '</code> khác 0 nên chưa dừng — bấm <b>Bước tiếp</b> để hàm tự gọi chính nó với số nhỏ hơn.';
      } else if (step.type === 'call') {
        bubble.innerHTML = 'Khung <code>gcd_ll(' + run.frames[step.depth - 1].a + ', ' + run.frames[step.depth - 1].b + ')</code> tính <code>' + run.frames[step.depth - 1].a + ' % ' + run.frames[step.depth - 1].b + ' = ' + step.b + '</code> rồi gọi <code>gcd_ll(' + step.a + ', ' + step.b + ')</code> — khung mới chồng lên trên, khung cũ <b>đứng chờ</b> kết quả. Vì mọi ước chung của hai số cũng là ước chung của số bé và phần dư nên bài toán thu nhỏ dần mà đáp án không đổi.';
      } else if (step.type === 'base') {
        bubble.innerHTML = 'Khung <code>gcd_ll(' + step.a + ', 0)</code>: <code>b == 0</code> nên chạm <b>điều kiện dừng</b> — hàm sắp <code>return ' + step.a + '</code>. Đệ quy bắt buộc có điểm dừng này; thiếu nó, hàm gọi chính nó mãi tới khi tràn ngăn xếp.';
      } else if (step.type === 'return') {
        bubble.innerHTML = step.depth === run.frames.length - 1
          ? 'Khung sâu nhất <code>return ' + run.g + '</code>: giá trị trả về được trao cho khung gọi nó, rồi khung này biến mất khỏi ngăn xếp (biến cục bộ của nó cũng mất theo).'
          : 'Khung <code>gcd_ll(' + step.a + ', ' + step.b + ')</code> nhận <code>' + run.g + '</code> từ khung con và <code>return ' + run.g + '</code> tiếp lên trên — giá trị trả về leo ngược ngăn xếp về <code>main</code>.';
      } else if (step.type === 'max') {
        bubble.innerHTML = '<code>main</code> đã nhận ƯCLN = <code>' + run.g + '</code>. Giờ gọi <code>max_ll(' + lab5A + ', ' + lab5B + ')</code>: điều kiện <code>a &gt; b</code> là <code>' + lab5A + ' &gt; ' + lab5B + '</code> — ' + (step.cond ? 'đúng nên <code>return a</code>' : 'sai nên <code>return b</code>') + ', tức <code>' + run.mx + '</code>. Hàm <code>void</code> thì không trả về gì, còn hàm có kiểu trả về mà quên <code>return</code> sẽ trao về giá trị rác — luôn viết <code>return</code>.';
      } else if (step.type === 'print') {
        bubble.innerHTML = 'Hai lệnh <code>cout</code> in hai giá trị trả về: dòng đầu ƯCLN <b>' + run.g + '</b>, dòng sau số lớn hơn <b>' + run.mx + '</b>. Toàn bộ quá trình chỉ viết một hàm <code>gcd_ll</code> rồi gọi lại — đó là sức mạnh của việc đóng gói: viết một lần, dùng khắp nơi, mã chính gọn như dàn ý.';
      }
      const lastStep = stepPos === run.steps.length - 1;
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> <code>gcd_ll(' + lab5A + ', ' + lab5B + ') = <b>' + run.g + '</b></code>, <code>max_ll(' + lab5A + ', ' + lab5B + ') = <b>' + run.mx + '</b></code>. Chương trình in <b>' + run.g + '</b> rồi <b>' + run.mx + '</b> trên hai dòng. Ngăn xếp sâu tối đa <b>' + run.frames.length + ' khung</b>.'
        : 'Ngăn xếp đang chồng thêm hoặc gỡ bớt từng khung. Khung cam đỏ là khung đang chạy.';
    } else {
      $('lab5Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: <code>main</code> gọi <code>gcd_ll(' + lab5A + ', ' + lab5B + ')</code> rồi <code>max_ll(' + lab5A + ', ' + lab5B + ')</code>. Theo em, ƯCLN bằng bao nhiêu và ngăn xếp chồng mấy khung? Bấm <b>Chạy từng bước</b> để xem từng lời gọi, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- chế độ tham trị / tham chiếu --- */
  $('lab5ZoneLabel').innerHTML = 'Hai hộp biến đối chiếu <span class="l15-hint">— cùng một lệnh <code>x = ' + lab5New + '</code> trong hàm, hai số phận khác nhau cho hộp <code>a</code> ngoài hàm</span>';
  const run = lab5RefSteps(lab5A0, lab5New);
  const step = stepping ? run.steps[stepPos] : null;
  const phase = stepping ? step.type : 'start0';
  const aVal = stepping ? step.aVal : lab5A0;
  const aRef = stepping ? step.aRef : lab5A0;
  const xVal = stepping ? step.xVal : null;
  const xRef = stepping ? step.xRef : null;
  $('lab5Stage').innerHTML = '<div class="labq-two-col">' +
    lab5RefPanelHtml('Tham trị: hàm cầm bản photocopy, sửa bản sao không chạm bản gốc.', 'void f(int x) { x = ' + lab5New + '; }', aVal, xVal, phase, false) +
    lab5RefPanelHtml('Tham chiếu: x chính là a, sửa trong hàm là đổi luôn ngoài hàm.', 'void f(int &x) { x = ' + lab5New + '; }', aRef, xRef, phase, true) +
    '</div>';
  $('lab5Vars').innerHTML = '';
  const lineOf = { start: 2, call: 0, assign: 1, after: 3 };
  const mkLines = (sig) => [sig, '    x = ' + lab5New + ';', 'int a = ' + lab5A0 + '; f(a);', 'cout << a;'];
  $('lab5Code').innerHTML = '<div class="labq-two-col">' +
    '<div><div class="labq-col-title">Tham trị</div>' + labqCodeHtml(mkLines('void f(int x) {'), stepping ? lineOf[phase] : -1) + '</div>' +
    '<div><div class="labq-col-title">Tham chiếu</div>' + labqCodeHtml(mkLines('void f(int &x) {'), stepping ? lineOf[phase] : -1) + '</div></div>';
  if (stepping) {
    $('lab5Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'start') {
      bubble.innerHTML = 'Cả hai chương trình đều bắt đầu với <code>int a = ' + lab5A0 + '</code> trong <code>main</code>. Hộp <code>x</code> trong hàm chưa tồn tại — nó chỉ sinh ra khi hàm được gọi ở bước sau.';
    } else if (step.type === 'call') {
      bubble.innerHTML = 'Gọi <code>f(a)</code>: bên tham trị, máy <b>photocopy</b> giá trị <code>' + lab5A0 + '</code> vào hộp <code>x</code> riêng của hàm. Bên tham chiếu, <code>x</code> không phải hộp mới — nó là <b>tên gọi khác của chính hộp <code>a</code></b> (dấu <code>&amp;</code> trong khai báo).';
    } else if (step.type === 'assign') {
      bubble.innerHTML = 'Cùng một lệnh <code>x = ' + lab5New + '</code>: bên tham trị chỉ bản sao đổi thành <code>' + lab5New + '</code>, hộp <code>a</code> ngoài hàm vẫn <code>' + lab5A0 + '</code>. Bên tham chiếu, gán cho <code>x</code> tức gán cho <code>a</code> nên <code>a</code> thành <code>' + lab5New + '</code> ngay lập tức. Muốn hàm đổi giá trị gốc thì dùng <code>&amp;</code>, còn không cứ tham trị cho an toàn.';
    } else if (step.type === 'after') {
      bubble.innerHTML = 'Hàm kết thúc: hộp <code>x</code> cục bộ <b>biến mất</b> (biến khai báo trong hàm chỉ sống trong hàm). <code>cout &lt;&lt; a</code> in <code>' + run.valueFinal + '</code> ở bản tham trị và <code>' + run.refFinal + '</code> ở bản tham chiếu — khác nhau chỉ vì một dấu <code>&amp;</code>.';
    }
    const lastStep = stepPos === run.steps.length - 1;
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> tham trị in <b>' + run.valueFinal + '</b> (a gốc không đổi), tham chiếu in <b>' + run.refFinal + '</b> (a gốc bị sửa trong hàm).' +
        (lab5A0 === lab5New ? ' Hai kết quả trùng nhau lần này chỉ vì giá trị gán bằng đúng giá trị ban đầu — đổi số gán khác đi sẽ thấy khác biệt.' : '')
      : 'Hai hộp <code>a</code> đang được đối chiếu sau cùng một lệnh gán trong hàm.';
  } else {
    $('lab5Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: <code>a = ' + lab5A0 + '</code>, hàm gán <code>x = ' + lab5New + '</code>. Theo em, sau khi gọi <code>f(a)</code>, hộp <code>a</code> ngoài hàm chứa gì ở mỗi bản? Bấm <b>Chạy từng bước</b> để đối chiếu hai hộp biến, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab5SyncInputs() {
  $('lab5ANum').value = lab5A;
  $('lab5ARange').value = Math.min(60, lab5A);
  $('lab5BNum').value = lab5B;
  $('lab5BRange').value = Math.min(60, lab5B);
  $('lab5A0Num').value = lab5A0;
  $('lab5A0Range').value = Math.max(-20, Math.min(20, lab5A0));
  $('lab5NewNum').value = lab5New;
  $('lab5NewRange').value = Math.max(-20, Math.min(20, lab5New));
}
function lab5Changed(sync) {
  if (sync) lab5SyncInputs();
  if (lab5Stepper) lab5Stepper.reset();
  lab5Render();
}
function lab5Destroy() {
  if (lab5Stepper) { lab5Stepper.destroy(); lab5Stepper = null; }
}
function lab5Init() {
  if (!$('lab5Stage')) return;
  lab5Destroy();
  lab5Stepper = makeLabStepper({
    btn: $('lab5Step'), backBtn: $('lab5Back'), resetBtn: $('lab5Reset'), revealBtn: $('lab5Reveal'),
    total: () => lab5Mode === 'call' ? lab5GcdSteps(lab5A, lab5B).steps.length : lab5RefSteps(lab5A0, lab5New).steps.length,
    onStep: (i) => lab5Render(i),
    onReset: () => lab5Render(),
  });
  document.querySelectorAll('#lab5Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab5Mode = b.dataset.mode; lab5Changed(false); });
  });
  bindLabNum($('lab5ANum'), { min: 0, max: 9999, get: () => lab5A, set: (v) => { lab5A = v; $('lab5ARange').value = Math.min(60, v); lab5Changed(false); } });
  bindLabNum($('lab5BNum'), { min: 0, max: 9999, get: () => lab5B, set: (v) => { lab5B = v; $('lab5BRange').value = Math.min(60, v); lab5Changed(false); } });
  $('lab5ARange').addEventListener('input', function () { lab5A = parseInt(this.value, 10); $('lab5ANum').value = lab5A; lab5Changed(false); });
  $('lab5BRange').addEventListener('input', function () { lab5B = parseInt(this.value, 10); $('lab5BNum').value = lab5B; lab5Changed(false); });
  bindLabNum($('lab5A0Num'), { min: -99, max: 99, get: () => lab5A0, set: (v) => { lab5A0 = v; $('lab5A0Range').value = Math.max(-20, Math.min(20, v)); lab5Changed(false); } });
  bindLabNum($('lab5NewNum'), { min: -99, max: 99, get: () => lab5New, set: (v) => { lab5New = v; $('lab5NewRange').value = Math.max(-20, Math.min(20, v)); lab5Changed(false); } });
  $('lab5A0Range').addEventListener('input', function () { lab5A0 = parseInt(this.value, 10); $('lab5A0Num').value = lab5A0; lab5Changed(false); });
  $('lab5NewRange').addEventListener('input', function () { lab5New = parseInt(this.value, 10); $('lab5NewNum').value = lab5New; lab5Changed(false); });
  const setCall = (a, b) => { lab5A = a; lab5B = b; lab5Changed(true); };
  $('lab5PresetSample').addEventListener('click', () => setCall(12, 18));
  $('lab5PresetCoprime').addEventListener('click', () => setCall(17, 5));
  $('lab5PresetZero').addEventListener('click', () => setCall(9, 0));
  $('lab5PresetEqual').addEventListener('click', () => setCall(24, 24));
  const setRef = (a0, nv) => { lab5A0 = a0; lab5New = nv; lab5Changed(true); };
  $('lab5PresetRefSample').addEventListener('click', () => setRef(5, 10));
  $('lab5PresetSame').addEventListener('click', () => setRef(7, 7));
  $('lab5PresetNeg').addEventListener('click', () => setRef(-3, 8));
  lab5SyncInputs();
  lab5Render();
}

/* ================= Bài 7: xử lý chuỗi ================= */
let lab7Mode = 'beads';
let lab7S = 'Hello World';
let lab7OpS = 'banana';
let lab7T = 'na';
let lab7Op = 'find';
let lab7Pos = 2;
let lab7Len = 3;
let lab7Stepper = null;

function lab7LabHtml() {
  return `
    <div id="sec-lab7">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa chuỗi và vị trí rồi chạy từng bước để xem từng hạt ký tự được xét, cắt, tìm và xóa như thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm xử lý chuỗi">
        <div class="l15-lab-top">
          <div class="l15-badge">7</div>
          <div>
            <h4>Dãy hạt cườm: mỗi hạt là một ký tự</h4>
            <p>Chuỗi là dãy hạt xâu trên sợi dây, đánh số từ <code>0</code>. Hộp đồ nghề của bài:
               <code>s.size()</code> đếm hạt, <code>s[i]</code> lấy hạt thứ <code>i</code>,
               <code>s.find(t)</code> tìm chuỗi con (không thấy thì trả <code>string::npos</code>),
               <code>s.substr(pos, len)</code> cắt <code>len</code> hạt từ <code>pos</code>,
               <code>s.erase(pos, len)</code> xóa đoạn, <code>s.insert(pos, t)</code> chèn thêm hạt.
               Hàm ký tự <code>toupper</code>, <code>tolower</code>, <code>isalpha</code>, <code>isdigit</code>
               xét từng hạt một khi duyệt chuỗi.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab7Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab7Modes" role="group" aria-label="Chọn đếm nguyên âm hay thao tác chuỗi">
            <button type="button" data-mode="beads">Hạt ký tự: đếm nguyên âm &amp; viết hoa</button>
            <button type="button" data-mode="ops">find / substr / erase / insert</button>
          </div>
        </div>
        <div class="labx-params" id="lab7BeadsParams">
          <label for="lab7S">Chuỗi s =</label>
          <input type="text" class="labt-text labt-text-wide" id="lab7S" value="Hello World" maxlength="24" aria-label="Chuỗi để đếm nguyên âm">
          <span class="labx-formula">gõ chữ, số và dấu cách tùy ý (tối đa 24 ký tự)</span>
        </div>
        <div class="labx-params" id="lab7OpsParams" hidden>
          <label for="lab7OpS">s =</label>
          <input type="text" class="labt-text" id="lab7OpS" value="banana" maxlength="18" aria-label="Chuỗi chính s">
          <label for="lab7T">t =</label>
          <input type="text" class="labt-text labt-text-sm" id="lab7T" value="na" maxlength="10" aria-label="Chuỗi con t">
          <span class="laby-param-label">Thao tác:</span>
          <div class="laby-seg" id="lab7OpSeg" role="group" aria-label="Chọn thao tác chuỗi">
            <button type="button" data-op="find">s.find(t)</button>
            <button type="button" data-op="substr">substr</button>
            <button type="button" data-op="erase">erase</button>
            <button type="button" data-op="insert">insert</button>
          </div>
        </div>
        <div class="labx-params" id="lab7PosParams" hidden>
          <label for="lab7PosNum">pos =</label>
          <input type="number" id="lab7PosNum" value="2" min="0" max="30" step="1" aria-label="Vị trí bắt đầu pos">
          <input type="range" id="lab7PosRange" value="2" min="0" max="18" step="1" aria-label="Kéo để đổi pos">
          <span id="lab7LenWrap">
            <label for="lab7LenNum">len =</label>
            <input type="number" id="lab7LenNum" value="3" min="0" max="30" step="1" aria-label="Độ dài len">
            <input type="range" id="lab7LenRange" value="3" min="0" max="18" step="1" aria-label="Kéo để đổi len">
          </span>
          <span class="labx-formula" id="lab7PosNote"></span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab7ZoneLabel"></div>
          <div id="lab7Beads"></div>
          <div id="lab7Vars"></div>
          <div id="lab7Code"></div>
          <div class="labx-warn l15-warn" id="lab7Warn" hidden></div>
          <div class="l15-arr-tools" id="lab7BeadsTools">
            <button class="l15-tool" id="lab7PresetSample" type="button">↺ Mẫu bài giảng: "Hello World"</button>
            <button class="l15-tool" id="lab7PresetSigma" type="button">Trắc nghiệm: "Sigma"</button>
            <button class="l15-tool" id="lab7PresetDigits" type="button">Có chữ số: "a1b2e3"</button>
            <button class="l15-tool" id="lab7PresetNoVowel" type="button">Không nguyên âm: "xyz"</button>
          </div>
          <div class="l15-arr-tools" id="lab7OpsTools" hidden>
            <button class="l15-tool" id="lab7PresetBanana" type="button">↺ Mẫu: banana tìm "na"</button>
            <button class="l15-tool" id="lab7PresetSub" type="button">substr: "Hello" cắt (1, 3)</button>
            <button class="l15-tool" id="lab7PresetErase" type="button">erase: "Hello" xóa (1, 2)</button>
            <button class="l15-tool" id="lab7PresetInsert" type="button">insert: "Hello" chèn "!" cuối</button>
            <button class="l15-tool" id="lab7PresetMiss" type="button">Không thấy: banana tìm "xy"</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab7Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab7Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab7Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab7Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab7Info"></span>
        </div>
        <div class="labx-result" id="lab7Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở chế độ hạt ký tự, gõ <code>Sigma</code>: hạt nào làm <code>dem</code> tăng? Vì sao chữ <code>S</code> hoa không bị đếm nhầm?</li>
          <li>Sang <code>substr</code> với <code>s = "Hello", pos = 1, len = 3</code>: kết quả là gì? Nếu em hiểu nhầm tham số thứ hai là vị trí kết thúc thì em sẽ cắt ra chuỗi nào?</li>
          <li>Bấm <b>Không thấy</b> rồi chạy hết: <code>find</code> trả về gì? Vì sao bài giảng dặn so với <code>string::npos</code> chứ không so với <code>-1</code>?</li>
        </ol>
      </section>
    </div>`;
}

function lab7BeadHtml(s, stateOf) {
  let html = '<div class="labt-beads">';
  for (let i = 0; i < s.length; i++) {
    const st = stateOf(i);
    const c = s[i] === ' ' ? '␣' : esc(s[i]);
    html += '<span class="labt-bead' + (st.cls ? ' ' + st.cls : '') + '"><b>' + c + '</b><small>' + i + '</small>' +
      (st.tag ? '<span class="labx-tag">' + esc(st.tag) + '</span>' : '') + '</span>';
  }
  if (s.length === 0) html += '<span class="labt-leftover">chuỗi rỗng — không có hạt nào</span>';
  return html + '</div>';
}
function lab7BeadsLines() {
  return [
    'getline(cin, s);',
    'int dem = 0;',
    'string up = s;',
    'for (size_t i = 0; i < s.size(); i++) {',
    '    char c = tolower((unsigned char)s[i]);',
    "    if (c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u') dem++;",
    '    up[i] = toupper((unsigned char)s[i]);',
    '}',
    "cout << dem << '\\n' << up << '\\n';",
  ];
}
function lab7OpsLines() {
  if (lab7Op === 'find') {
    return [
      'size_t vt = s.find(t);',
      'if (vt == string::npos) cout << "khong thay";',
      'else cout << vt;',
    ];
  }
  if (lab7Op === 'substr') return ['string kq = s.substr(' + lab7Pos + ', ' + lab7Len + ');', 'cout << kq;'];
  if (lab7Op === 'erase') return ['s.erase(' + lab7Pos + ', ' + lab7Len + ');', 'cout << s;'];
  return ['s.insert(' + lab7Pos + ', t);', 'cout << s;'];
}
function lab7OpsLineOf(step) {
  if (lab7Op === 'find') {
    if (step.type === 'done') return step.found >= 0 ? 2 : 1;
    return 0;
  }
  return step.type === 'done' ? 1 : 0;
}
function lab7ResultBeadsHtml(text, hotFrom, hotTo) {
  let html = '<div class="labt-beads">';
  for (let i = 0; i < text.length; i++) {
    const hot = i >= hotFrom && i < hotTo;
    html += '<span class="labt-bead is-done' + (hot ? ' is-hot' : '') + '"><b>' + (text[i] === ' ' ? '␣' : esc(text[i])) + '</b><small>' + i + '</small></span>';
  }
  if (text.length === 0) html += '<span class="labt-leftover">chuỗi rỗng</span>';
  return html + '</div>';
}

function lab7Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab7Modes', 'mode', lab7Mode);
  labzSegSync('lab7OpSeg', 'op', lab7Op);
  $('lab7BeadsParams').hidden = lab7Mode !== 'beads';
  $('lab7OpsParams').hidden = lab7Mode !== 'ops';
  $('lab7PosParams').hidden = lab7Mode !== 'ops' || lab7Op === 'find';
  $('lab7LenWrap').hidden = lab7Op === 'insert' || lab7Op === 'find';
  $('lab7BeadsTools').hidden = lab7Mode !== 'beads';
  $('lab7OpsTools').hidden = lab7Mode !== 'ops';
  $('lab7PosNote').textContent = lab7Op === 'substr'
    ? 'substr(pos, len): lấy len ký tự từ pos — tham số thứ hai là độ dài, không phải vị trí kết thúc'
    : lab7Op === 'erase' ? 'erase(pos, len): xóa len ký tự từ pos rồi dồn đuôi sang trái'
      : lab7Op === 'insert' ? 'insert(pos, t): chèn t vào trước vị trí pos; pos = size là nối cuối' : '';
  const bubble = $('lab7Bubble');
  const result = $('lab7Result');
  const warn = $('lab7Warn');
  warn.hidden = true;
  if (lab7Mode === 'beads') {
    $('lab7ZoneLabel').innerHTML = 'Dãy hạt của s <span class="l15-hint">— số dưới hạt là chỉ số <code>i</code>, hạt xanh đậm là nguyên âm đã đếm, <code>␣</code> là dấu cách</span>';
    const run = lab7VowelSteps(lab7S);
    const step = stepping ? run.steps[stepPos] : null;
    $('lab7Beads').innerHTML = lab7BeadHtml(lab7S, (i) => {
      if (!stepping) return {};
      if (step.type === 'done') return { cls: lab7IsVowel(lab7S[i]) ? 'is-vowel' : 'is-done' };
      if (i === step.i) return { cls: 'is-current', tag: 's[' + i + ']' };
      if (i < step.i) return { cls: lab7IsVowel(lab7S[i]) ? 'is-vowel' : 'is-done' };
      return { cls: 'is-pending' };
    });
    let demVal = '?'; let upVal = '?';
    if (stepping) {
      demVal = step.dem;
      upVal = step.type === 'done' ? (step.up === '' ? '"" (rỗng)' : '"' + step.up + '"')
        : '"' + step.up + '·'.repeat(Math.max(0, lab7S.length - step.up.length)) + '"';
    }
    $('lab7Vars').innerHTML = labqVarsHtml([
      { type: 'size_t', name: 's.size()', value: lab7S.length, cls: 'is-filled' },
      { type: 'int', name: 'dem', value: demVal, cls: stepping && step.type === 'char' && step.vowel ? 'is-current' : (demVal !== '?' ? 'is-filled' : ''), tag: stepping && step.type === 'char' && step.vowel ? 'dem++' : '' },
      { type: 'string', name: 'up', value: upVal, cls: stepping && step.type === 'char' ? 'is-current' : (upVal !== '?' ? 'is-filled' : ''), tag: stepping && step.type === 'char' ? 'toupper' : '' },
    ]);
    $('lab7Code').innerHTML = labqCodeHtml(lab7BeadsLines(), stepping ? (step.type === 'done' ? 8 : (step.vowel ? 5 : 6)) : -1);
    if (stepping) {
      $('lab7Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'char') {
        const kind = lab7CharKind(step.c);
        const kindText = kind.isalpha ? '<code>isalpha</code> đúng (chữ cái)' : kind.isdigit ? '<code>isdigit</code> đúng (chữ số)' : kind.isspace ? '<code>isspace</code> đúng (khoảng trắng)' : 'không phải chữ cái, chữ số hay khoảng trắng';
        bubble.innerHTML = 'Hạt <code>s[' + step.i + '] = \'' + (step.c === ' ' ? '␣' : esc(step.c)) + '\'</code>: ' + kindText + '. ' +
          (step.vowel
            ? '<code>tolower</code> cho <code>\'' + kind.lower + '\'</code> thuộc nhóm <code>a e i o u</code> nên <code>dem++</code> thành <b>' + step.dem + '</b>. '
            : '<code>tolower</code> cho <code>\'' + (step.c === ' ' ? '␣' : esc(kind.lower)) + '\'</code> không thuộc nhóm nguyên âm nên <code>dem</code> giữ nguyên <b>' + step.dem + '</b>. ') +
          'Đồng thời <code>up[' + step.i + '] = toupper(s[' + step.i + ']) = \'' + (step.c === ' ' ? '␣' : esc(kind.upper)) + '\'</code> — chuỗi viết hoa lớn dần từng hạt.';
      } else {
        bubble.innerHTML = 'Duyệt hết <code>' + lab7S.length + '</code> hạt: có <b>' + run.dem + ' nguyên âm</b> và chuỗi viết hoa là <b>"' + esc(run.up) + '"</b>. Hai lệnh <code>cout</code> in số nguyên âm trước, chuỗi hoa sau — đúng như chạy tay với <code>Hello World</code> trong bài giảng (3 nguyên âm, <code>HELLO WORLD</code>).';
      }
      const lastStep = stepPos === run.steps.length - 1;
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> chương trình in <b>' + run.dem + '</b> rồi <b>' + esc(run.up) + '</b> trên hai dòng.'
        : 'Máy đang duyệt từng hạt từ trái sang phải. Hộp <code>up</code> dùng dấu <code>·</code> cho hạt chưa xét tới.';
    } else {
      $('lab7Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: đếm nguyên âm trong <code>"' + esc(lab7S) + '"</code> và viết hoa toàn bộ. Theo em, có mấy nguyên âm? Bấm <b>Chạy từng bước</b> để duyệt từng hạt, hoặc <b>Hiện đáp án</b> để xem ngay. Nhớ: chuỗi có dấu cách phải đọc bằng <code>getline</code>, <code>cin &gt;&gt; s</code> chỉ lấy được một từ.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- chế độ thao tác chuỗi --- */
  const opName = { find: 's.find(t)', substr: 's.substr(pos, len)', erase: 's.erase(pos, len)', insert: 's.insert(pos, t)' }[lab7Op];
  $('lab7ZoneLabel').innerHTML = 'Dãy hạt của s = "' + esc(lab7OpS) + '" <span class="l15-hint">— thao tác <code>' + opName + '</code>' + (lab7Op === 'find' || lab7Op === 'insert' ? ' với t = "' + esc(lab7T) + '"' : '') + '</span>';
  const run = lab7OpSteps(lab7OpS, lab7T, lab7Pos, lab7Len, lab7Op);
  const step = stepping ? run.steps[stepPos] : null;
  const lastStep = stepping && stepPos === run.steps.length - 1;
  if (run.error) {
    $('lab7Beads').innerHTML = lab7BeadHtml(lab7OpS, () => ({}));
    $('lab7Vars').innerHTML = labqVarsHtml([
      { type: 'size_t', name: 's.size()', value: lab7OpS.length, cls: 'is-filled' },
      { type: 'size_t', name: 'pos', value: lab7Pos, cls: 'is-wrong', tag: 'vượt size!' },
    ]);
    $('lab7Code').innerHTML = labqCodeHtml(lab7OpsLines(), stepping ? 0 : -1);
    if (stepping) {
      $('lab7Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      bubble.innerHTML = '<b>Lỗi:</b> <code>pos = ' + lab7Pos + '</code> lớn hơn <code>s.size() = ' + lab7OpS.length + '</code> nên thao tác này ném lỗi <code>out_of_range</code> và chương trình thật dừng ngay. Vị trí hợp lệ là <code>0..' + lab7OpS.length + '</code> — hãy kéo <code>pos</code> về khoảng đó rồi chạy lại.';
      result.innerHTML = '<b>Kết quả:</b> không có kết quả — <code>pos</code> vượt quá độ dài chuỗi.';
      warn.hidden = false;
      warn.innerHTML = '<b>Cảnh báo:</b> <code>pos = ' + lab7Pos + ' &gt; s.size() = ' + lab7OpS.length + '</code> — C++ ném <code>out_of_range</code>. Kéo <code>pos</code> xuống <code>' + lab7OpS.length + '</code> hoặc nhỏ hơn.';
    } else {
      $('lab7Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: thực hiện <code>' + opName + '</code> trên <code>s = "' + esc(lab7OpS) + '"</code>. Kiểm tra <code>pos</code> so với <code>s.size()</code> trước khi bấm <b>Chạy từng bước</b>, hoặc bấm <b>Hiện đáp án</b> để xem điều gì xảy ra.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  if (lab7Op === 'find') {
    $('lab7Beads').innerHTML = lab7BeadHtml(lab7OpS, (i) => {
      if (!stepping || step.type !== 'try') {
        if (lastStep && run.found >= 0 && i >= run.found && i < run.found + lab7T.length) return { cls: 'is-vowel', tag: i === run.found ? 'vt = ' + run.found : '' };
        return {};
      }
      if (i >= step.i && i < step.i + step.matched) return { cls: 'is-vowel', tag: i === step.i ? 'thử tại ' + step.i : '' };
      if (i === step.i + step.matched && !step.ok) return { cls: 'is-current', tag: 'lệch ở đây' };
      if (i >= step.i && i < step.i + lab7T.length) return { cls: 'is-pending' };
      return {};
    });
    let vtVal = '?';
    if (lastStep) vtVal = run.found >= 0 ? run.found : 'string::npos';
    $('lab7Vars').innerHTML = labqVarsHtml([
      { type: 'string', name: 't', value: '"' + lab7T + '"', cls: 'is-filled' },
      { type: 'size_t', name: 'vt = s.find(t)', value: vtVal, cls: vtVal !== '?' ? 'is-current' : '', tag: vtVal !== '?' ? 'giá trị trả về' : '' },
    ]);
    $('lab7Code').innerHTML = labqCodeHtml(lab7OpsLines(), stepping ? lab7OpsLineOf(step) : -1);
    if (stepping) {
      $('lab7Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'empty') {
        bubble.innerHTML = '<code>t</code> rỗng: <code>s.find("")</code> trả về <code>0</code> ngay — chuỗi rỗng khớp ở mọi vị trí, và vị trí đầu tiên là 0.';
      } else if (step.type === 'try') {
        bubble.innerHTML = step.ok
          ? 'Thử tại <code>i = ' + step.i + '</code>: <code>s.substr(' + step.i + ', ' + lab7T.length + ') = "' + esc(lab7T) + '"</code> khớp hoàn toàn! <code>find</code> dừng ngay và trả về <b>' + step.i + '</b> — vị trí đầu tiên, dù phía sau còn chỗ khớp nữa cũng không xét.'
          : 'Thử tại <code>i = ' + step.i + '</code>: khớp được ' + step.matched + ' ký tự đầu' + (step.matched > 0 ? ' (<code>"' + esc(lab7T.slice(0, step.matched)) + '"</code>)' : '') + ' rồi lệch ở <code>s[' + (step.i + step.matched) + '] = \'' + esc(lab7OpS[step.i + step.matched]) + '\'</code> so với <code>t[' + step.matched + '] = \'' + esc(lab7T[step.matched]) + '\'</code> nên trượt sang vị trí kế tiếp.';
      } else if (step.type === 'toolong') {
        bubble.innerHTML = '<code>t</code> dài hơn <code>s</code> (' + lab7T.length + ' &gt; ' + lab7OpS.length + ') nên không vị trí nào chứa nổi — <code>find</code> kết luận không thấy ngay.';
      } else if (step.type === 'done') {
        bubble.innerHTML = run.found >= 0
          ? '<code>vt = ' + run.found + '</code> khác <code>string::npos</code> nên nhánh <code>else</code> in ra <b>' + run.found + '</b>. Trong <code>banana</code>, <code>"na"</code> xuất hiện lần đầu ở vị trí 2 như bài giảng — và còn ở vị trí 4 nữa, nhưng <code>find</code> chỉ báo lần đầu.'
          : 'Thử hết mọi vị trí đều lệch: <code>vt == string::npos</code> nên chương trình in <code>khong thay</code>. Vì vị trí là số không âm (kiểu <code>size_t</code>) nên C++ dùng hằng rất lớn <code>string::npos</code> làm dấu hiệu "không thấy" — so với <code>-1</code> tuy chạy được nhưng sai kiểu, cách chuẩn là so với <code>string::npos</code>.';
      }
      result.innerHTML = lastStep
        ? (run.found >= 0
          ? '<b>Kết quả:</b> <code>s.find(t) = <b>' + run.found + '</b></code> — <code>"' + esc(lab7T) + '"</code> xuất hiện lần đầu tại vị trí ' + run.found + ' trong <code>"' + esc(lab7OpS) + '"</code>.'
          : '<b>Kết quả:</b> <code>s.find(t) = <b>string::npos</b></code> — không tìm thấy <code>"' + esc(lab7T) + '"</code> trong <code>"' + esc(lab7OpS) + '"</code>.')
        : 'Máy đang thử từng vị trí bắt đầu, so từng ký tự với <code>t</code>.';
    } else {
      $('lab7Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: tìm <code>"' + esc(lab7T) + '"</code> trong <code>"' + esc(lab7OpS) + '"</code> bằng <code>s.find(t)</code>. Theo em, nó xuất hiện lần đầu ở vị trí nào — hay không xuất hiện? Bấm <b>Chạy từng bước</b> để xem máy thử từng vị trí, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  if (lab7Op === 'substr') {
    $('lab7Beads').innerHTML = lab7BeadHtml(lab7OpS, (i) => {
      if (!stepping) return {};
      if (step.type === 'check') return i >= lab7Pos && i < lab7Pos + run.take ? { cls: 'is-pending', tag: i === lab7Pos ? 'bắt đầu cắt' : '' } : {};
      if (step.type === 'take') {
        if (i === step.idx) return { cls: 'is-current', tag: 'đang lấy' };
        if (i >= lab7Pos && i < step.idx) return { cls: 'is-vowel' };
        return {};
      }
      return i >= lab7Pos && i < lab7Pos + run.take ? { cls: 'is-vowel' } : {};
    });
    let kqVal = '?';
    if (stepping && step.type === 'take') kqVal = '"' + step.out + '"';
    if (lastStep) kqVal = '"' + run.result + '"';
    $('lab7Vars').innerHTML = labqVarsHtml([
      { type: 'size_t', name: 'pos', value: lab7Pos, cls: 'is-filled' },
      { type: 'size_t', name: 'len', value: lab7Len, cls: 'is-filled' },
      { type: 'string', name: 'kq', value: kqVal, cls: kqVal !== '?' ? 'is-current' : '', tag: kqVal !== '?' ? 'đang cắt' : '' },
    ]);
    $('lab7Code').innerHTML = labqCodeHtml(lab7OpsLines(), stepping ? lab7OpsLineOf(step) : -1);
    if (stepping) {
      $('lab7Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'check') {
        bubble.innerHTML = '<code>s.substr(' + lab7Pos + ', ' + lab7Len + ')</code>: bắt đầu tại hạt <code>' + lab7Pos + '</code>, lấy <b>' + run.take + ' ký tự</b>' + (run.take < lab7Len ? ' (xin ' + lab7Len + ' nhưng chuỗi chỉ còn ' + run.take + ' hạt từ vị trí này nên lấy hết phần còn lại)' : '') + '. Nhớ: tham số thứ hai là <b>độ dài</b>, không phải vị trí kết thúc — nhầm chỗ này là lỗi hay gặp của bài giảng.';
      } else if (step.type === 'take') {
        bubble.innerHTML = 'Lấy hạt <code>s[' + step.idx + '] = \'' + esc(step.c) + '\'</code> nối vào <code>kq</code>: <code>kq = "' + esc(step.out) + '"</code>. Chuỗi gốc <code>s</code> không hề thay đổi — <code>substr</code> tạo chuỗi mới.';
      } else if (step.type === 'done') {
        bubble.innerHTML = 'Cắt xong: <code>kq = "' + esc(run.result) + '"</code>. Với <code>Hello</code> cắt <code>(1, 3)</code> ta được <code>ell</code> như bài giảng. Chuỗi <code>s</code> vẫn nguyên <code>"' + esc(lab7OpS) + '"</code>.';
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> <code>s.substr(' + lab7Pos + ', ' + lab7Len + ') = <b>"' + esc(run.result) + '"</b></code>.'
        : 'Máy đang cắt từng hạt từ vị trí <code>pos</code> sang chuỗi mới <code>kq</code>.';
    } else {
      $('lab7Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: cắt <code>s.substr(' + lab7Pos + ', ' + lab7Len + ')</code> trên <code>"' + esc(lab7OpS) + '"</code>. Theo em, chuỗi con gồm những hạt nào? Bấm <b>Chạy từng bước</b> để cắt từng hạt, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  if (lab7Op === 'erase') {
    const showResult = stepping && (step.type === 'shift' || step.type === 'done');
    $('lab7Beads').innerHTML = showResult
      ? lab7ResultBeadsHtml(run.result, -1, -1)
      : lab7BeadHtml(lab7OpS, (i) => {
        if (!stepping) return {};
        if (i >= lab7Pos && i < lab7Pos + run.del) return { cls: step.type === 'mark' ? 'is-current' : 'is-pending', tag: i === lab7Pos ? 'sắp xóa' : '' };
        if (i >= lab7Pos + run.del) return { cls: 'is-done', tag: i === lab7Pos + run.del ? 'đuôi sẽ dồn trái' : '' };
        return {};
      });
    $('lab7Vars').innerHTML = labqVarsHtml([
      { type: 'size_t', name: 'pos', value: lab7Pos, cls: 'is-filled' },
      { type: 'size_t', name: 'len', value: lab7Len, cls: 'is-filled' },
      { type: 'string', name: 's (sau xóa)', value: showResult ? '"' + run.result + '"' : '?', cls: showResult ? 'is-current' : '', tag: showResult ? 'đã dồn trái' : '' },
    ]);
    $('lab7Code').innerHTML = labqCodeHtml(lab7OpsLines(), stepping ? lab7OpsLineOf(step) : -1);
    if (stepping) {
      $('lab7Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'check') {
        bubble.innerHTML = '<code>s.erase(' + lab7Pos + ', ' + lab7Len + ')</code>: sẽ xóa <b>' + run.del + ' ký tự</b> bắt đầu tại hạt <code>' + lab7Pos + '</code>' + (run.del < lab7Len ? ' (xin xóa ' + lab7Len + ' nhưng chỉ còn ' + run.del + ' hạt từ vị trí này)' : '') + '. Khác <code>substr</code>, <code>erase</code> sửa thẳng chuỗi <code>s</code>.';
      } else if (step.type === 'mark') {
        bubble.innerHTML = 'Đánh dấu đoạn sắp xóa: các hạt từ <code>' + lab7Pos + '</code> tới <code>' + (lab7Pos + run.del - 1) + '</code> (<code>"' + esc(lab7OpS.slice(lab7Pos, lab7Pos + run.del)) + '"</code>). Phần đuôi phía sau chuẩn bị dồn sang trái lấp chỗ trống.';
      } else if (step.type === 'shift') {
        bubble.innerHTML = 'Đoạn bị xóa biến mất, đuôi <code>"' + esc(lab7OpS.slice(lab7Pos + run.del)) + '"</code> dồn sang trái: <code>s</code> thành <code>"' + esc(run.result) + '"</code>, độ dài giảm từ ' + lab7OpS.length + ' xuống ' + run.result.length + '.';
      } else if (step.type === 'done') {
        bubble.innerHTML = 'Xóa xong: <code>s = "' + esc(run.result) + '"</code>. Với <code>Hello</code> xóa <code>(1, 2)</code> ta được <code>Hlo</code> như câu trắc nghiệm của bài.';
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> sau <code>s.erase(' + lab7Pos + ', ' + lab7Len + ')</code>, <code>s = <b>"' + esc(run.result) + '"</b></code>.'
        : 'Máy đang đánh dấu đoạn xóa rồi dồn đuôi sang trái.';
    } else {
      $('lab7Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: <code>s.erase(' + lab7Pos + ', ' + lab7Len + ')</code> trên <code>"' + esc(lab7OpS) + '"</code>. Theo em, chuỗi còn lại trông thế nào? Bấm <b>Chạy từng bước</b> để xem đoạn bị xóa và đuôi dồn trái, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* insert */
  const showResult = stepping && step.type === 'done';
  if (showResult) {
    $('lab7Beads').innerHTML = lab7ResultBeadsHtml(run.result, lab7Pos, lab7Pos + lab7T.length);
  } else if (stepping && step.type === 'gap') {
    let html = '<div class="labt-beads">';
    for (let i = 0; i <= lab7OpS.length; i++) {
      if (i === lab7Pos) html += '<span class="labt-gap">chèn "' + esc(lab7T) + '" vào đây</span>';
      if (i < lab7OpS.length) html += '<span class="labt-bead is-done"><b>' + (lab7OpS[i] === ' ' ? '␣' : esc(lab7OpS[i])) + '</b><small>' + i + '</small></span>';
    }
    $('lab7Beads').innerHTML = html + '</div>';
  } else {
    $('lab7Beads').innerHTML = lab7BeadHtml(lab7OpS, (i) => (stepping && step.type === 'check' && i === lab7Pos ? { cls: 'is-current', tag: 'điểm chèn' } : {}));
  }
  $('lab7Vars').innerHTML = labqVarsHtml([
    { type: 'size_t', name: 'pos', value: lab7Pos, cls: 'is-filled' },
    { type: 'string', name: 't', value: '"' + lab7T + '"', cls: 'is-filled' },
    { type: 'string', name: 's (sau chèn)', value: showResult ? '"' + run.result + '"' : '?', cls: showResult ? 'is-current' : '', tag: showResult ? 'đã chèn' : '' },
  ]);
  $('lab7Code').innerHTML = labqCodeHtml(lab7OpsLines(), stepping ? lab7OpsLineOf(step) : -1);
  if (stepping) {
    $('lab7Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'check') {
      bubble.innerHTML = '<code>s.insert(' + lab7Pos + ', t)</code>: chèn <code>"' + esc(lab7T) + '"</code> vào <b>trước</b> hạt <code>' + lab7Pos + '</code>' + (lab7Pos === lab7OpS.length ? ' — <code>pos == s.size()</code> nên đây là nối vào cuối chuỗi' : '') + '. Các hạt từ vị trí đó trở đi sẽ bị đẩy sang phải.';
    } else if (step.type === 'gap') {
      bubble.innerHTML = 'Mở khoảng trống tại vị trí <code>' + lab7Pos + '</code>: đuôi <code>"' + esc(lab7OpS.slice(lab7Pos)) + '"</code> dồn sang phải nhường chỗ cho <code>"' + esc(lab7T) + '"</code>.';
    } else if (step.type === 'done') {
      bubble.innerHTML = 'Chèn xong: <code>s = "' + esc(run.result) + '"</code> (hạt vừa chèn tô đậm). Với <code>Hello</code> chèn <code>"!"</code> tại vị trí 5 ta được <code>Hello!</code> như bài giảng.';
    }
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> sau <code>s.insert(' + lab7Pos + ', "' + esc(lab7T) + '")</code>, <code>s = <b>"' + esc(run.result) + '"</b></code>.'
      : 'Máy đang mở chỗ trống rồi đặt các hạt của <code>t</code> vào.';
  } else {
    $('lab7Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: <code>s.insert(' + lab7Pos + ', "' + esc(lab7T) + '")</code> trên <code>"' + esc(lab7OpS) + '"</code>. Theo em, chuỗi mới trông thế nào? Bấm <b>Chạy từng bước</b> để xem chỗ trống mở ra, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab7SyncInputs() {
  $('lab7S').value = lab7S;
  $('lab7OpS').value = lab7OpS;
  $('lab7T').value = lab7T;
  $('lab7PosNum').value = lab7Pos;
  $('lab7PosRange').value = Math.min(18, lab7Pos);
  $('lab7LenNum').value = lab7Len;
  $('lab7LenRange').value = Math.min(18, lab7Len);
}
function lab7Changed(sync) {
  if (sync) lab7SyncInputs();
  if (lab7Stepper) lab7Stepper.reset();
  lab7Render();
}
function lab7Destroy() {
  if (lab7Stepper) { lab7Stepper.destroy(); lab7Stepper = null; }
}
function lab7Init() {
  if (!$('lab7Beads')) return;
  lab7Destroy();
  lab7Stepper = makeLabStepper({
    btn: $('lab7Step'), backBtn: $('lab7Back'), resetBtn: $('lab7Reset'), revealBtn: $('lab7Reveal'),
    total: () => lab7Mode === 'beads' ? lab7VowelSteps(lab7S).steps.length : lab7OpSteps(lab7OpS, lab7T, lab7Pos, lab7Len, lab7Op).steps.length,
    onStep: (i) => lab7Render(i),
    onReset: () => lab7Render(),
  });
  document.querySelectorAll('#lab7Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab7Mode = b.dataset.mode; lab7Changed(false); });
  });
  document.querySelectorAll('#lab7OpSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab7Op = b.dataset.op; lab7Changed(false); });
  });
  $('lab7S').addEventListener('input', function () { lab7S = this.value; lab7Changed(false); });
  $('lab7OpS').addEventListener('input', function () { lab7OpS = this.value; lab7Changed(false); });
  $('lab7T').addEventListener('input', function () { lab7T = this.value; lab7Changed(false); });
  bindLabNum($('lab7PosNum'), { min: 0, max: 30, get: () => lab7Pos, set: (v) => { lab7Pos = v; $('lab7PosRange').value = Math.min(18, v); lab7Changed(false); } });
  bindLabNum($('lab7LenNum'), { min: 0, max: 30, get: () => lab7Len, set: (v) => { lab7Len = v; $('lab7LenRange').value = Math.min(18, v); lab7Changed(false); } });
  $('lab7PosRange').addEventListener('input', function () { lab7Pos = parseInt(this.value, 10); $('lab7PosNum').value = lab7Pos; lab7Changed(false); });
  $('lab7LenRange').addEventListener('input', function () { lab7Len = parseInt(this.value, 10); $('lab7LenNum').value = lab7Len; lab7Changed(false); });
  const setBeads = (s) => { lab7S = s; lab7Changed(true); };
  $('lab7PresetSample').addEventListener('click', () => setBeads('Hello World'));
  $('lab7PresetSigma').addEventListener('click', () => setBeads('Sigma'));
  $('lab7PresetDigits').addEventListener('click', () => setBeads('a1b2e3'));
  $('lab7PresetNoVowel').addEventListener('click', () => setBeads('xyz'));
  const setOps = (s, t, op, pos, len) => {
    lab7OpS = s; lab7T = t; lab7Op = op; lab7Pos = pos; lab7Len = len;
    lab7Changed(true);
  };
  $('lab7PresetBanana').addEventListener('click', () => setOps('banana', 'na', 'find', 2, 3));
  $('lab7PresetSub').addEventListener('click', () => setOps('Hello', 'na', 'substr', 1, 3));
  $('lab7PresetErase').addEventListener('click', () => setOps('Hello', 'na', 'erase', 1, 2));
  $('lab7PresetInsert').addEventListener('click', () => setOps('Hello', '!', 'insert', 5, 3));
  $('lab7PresetMiss').addEventListener('click', () => setOps('banana', 'xy', 'find', 2, 3));
  lab7SyncInputs();
  lab7Render();
}

/* ================= Bài 13: độ phức tạp thuật toán ================= */
let lab13Mode = 'count';
let lab13N = 100000;
let lab13SmallN = 5;
let lab13LoopMode = 'nested';
let lab13Stepper = null;

function lab13LabHtml() {
  return `
    <div id="sec-lab13">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa <code>n</code> rồi chạy từng bước để xem mỗi mức độ phức tạp tốn bao nhiêu phép tính và có kịp trong một giây không, hoặc bấm Hiện đáp án để xem bảng kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm độ phức tạp thuật toán">
        <div class="l15-lab-top">
          <div class="l15-badge">13</div>
          <div>
            <h4>Đếm phép tính trước khi viết mã</h4>
            <p>Độ phức tạp đếm số phép tính theo <code>n</code>, viết dạng <code>O(...)</code>, bỏ hằng số và giữ phần tăng nhanh nhất
               (<code>O(2n)</code> chính là <code>O(n)</code>). Máy làm khoảng <code>10^8</code> phép tính đơn giản trong một giây:
               nhân số lần lặp với việc trong mỗi lần lặp rồi so với <code>10^8</code> là biết kịp hay bị TLE.
               <code>O(1)</code> vài phép tính, <code>O(log n)</code> mỗi bước chia đôi, <code>O(n)</code> duyệt một lần,
               <code>O(n log n)</code> sắp xếp, <code>O(n²)</code> hai vòng lặp lồng nhau. Cẩn thận chi phí ẩn:
               gọi <code>sort</code> trong vòng lặp <code>n</code> lần thành <code>O(n² log n)</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab13Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Chế độ:</span>
          <div class="laby-seg" id="lab13Modes" role="group" aria-label="Chọn đếm phép tính hay đối chiếu vòng lặp">
            <button type="button" data-mode="count">Đếm phép tính theo n</button>
            <button type="button" data-mode="loops">Đối chiếu vòng lặp (n nhỏ)</button>
          </div>
        </div>
        <div class="labx-params" id="lab13CountParams">
          <label for="lab13NNum">n =</label>
          <input type="number" id="lab13NNum" value="100000" min="1" max="1000000000" step="1" aria-label="Giá trị n">
          <input type="range" id="lab13NRange" value="5" min="0" max="9" step="1" aria-label="Kéo theo lũy thừa của 10">
          <span class="labx-formula" id="lab13NNote"></span>
        </div>
        <div class="labx-params" id="lab13LoopParams" hidden>
          <label for="lab13SmallNNum">n =</label>
          <input type="number" id="lab13SmallNNum" value="5" min="1" max="12" step="1" aria-label="Giá trị n nhỏ">
          <input type="range" id="lab13SmallNRange" value="5" min="1" max="12" step="1" aria-label="Kéo để đổi n nhỏ">
          <span class="laby-param-label">Đoạn mã:</span>
          <div class="laby-seg" id="lab13LoopSeg" role="group" aria-label="Chọn đoạn mã để đếm phép tính">
            <button type="button" data-loop="single">Một vòng lặp</button>
            <button type="button" data-loop="nested">Vòng lồng nhau</button>
            <button type="button" data-loop="halving">Chia đôi</button>
            <button type="button" data-loop="sort">Sort trong vòng lặp</button>
          </div>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab13ZoneLabel"></div>
          <div id="lab13Chart"></div>
          <div id="lab13Stage"></div>
          <div id="lab13Vars"></div>
          <div id="lab13Code"></div>
          <div class="l15-arr-tools" id="lab13CountTools">
            <button class="l15-tool" id="lab13PresetSample" type="button">↺ Mẫu bài giảng: n = 100000</button>
            <button class="l15-tool" id="lab13Preset32" type="button">Chia đôi: n = 32</button>
            <button class="l15-tool" id="lab13Preset1000" type="button">n = 1000</button>
            <button class="l15-tool" id="lab13PresetBig" type="button">Giới hạn lớn: n = 10^9</button>
          </div>
          <div class="l15-arr-tools" id="lab13LoopTools" hidden>
            <button class="l15-tool" id="lab13PresetLoop5" type="button">↺ n = 5, vòng lồng</button>
            <button class="l15-tool" id="lab13PresetLoopSingle" type="button">n = 8, một vòng lặp</button>
            <button class="l15-tool" id="lab13PresetLoopHalf" type="button">n = 12, chia đôi</button>
            <button class="l15-tool" id="lab13PresetLoopSort" type="button">n = 4, sort trong vòng lặp</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab13Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab13Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab13Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab13Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab13Info"></span>
        </div>
        <div class="labx-result" id="lab13Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở mẫu <code>n = 100000</code>: mức nào còn kịp trong một giây, mức nào TLE? Kéo <code>n</code> lên <code>10^9</code> — vì sao ngay cả một vòng lặp duy nhất cũng không kịp nữa?</li>
          <li>Sang chế độ <b>Đối chiếu vòng lặp</b> với <code>n = 5</code>: vòng lồng đếm được bao nhiêu phép? Nếu <code>n = 100000</code> thì con số đó thành bao nhiêu — vì sao Thầy không chạy thật vòng lồng ở <code>n</code> lớn trong mã mẫu?</li>
          <li>Chọn <b>Sort trong vòng lặp</b>: tổng phép tính bằng mấy lần một lần sort duy nhất? Vì sao độ phức tạp thành <code>O(n² log n)</code> chứ không còn <code>O(n log n)</code>?</li>
        </ol>
      </section>
    </div>`;
}

function lab13FmtOps(text) {
  const neg = text.charAt(0) === '-';
  const digits = neg ? text.slice(1) : text;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg ? '-' : '') + grouped;
}
function lab13FmtSec(sec) {
  if (sec === 0) return '0 giây';
  if (sec < 0.0001) return 'gần như 0 giây';
  if (sec < 1) return '≈ ' + String(Math.round(sec * 10000) / 10000).replace('.', ',') + ' giây';
  if (sec < 10000) return '≈ ' + String(Math.round(sec * 100) / 100).replace('.', ',') + ' giây';
  return '≈ ' + lab13FmtOps(String(Math.round(sec))) + ' giây';
}
function lab13Pow10Text(n) {
  if (n <= 0) return '';
  const k = Math.round(Math.log10(n));
  return Math.pow(10, k) === n ? '10^' + k : '';
}
const LAB13_CLASS_CODE = {
  o1: 'cout << a[0];',
  olog: 'while (n > 1) { n /= 2; cnt++; }',
  on: 'for (i = 1..n) dem++;',
  onlog: 'sort(a, a + n);',
  on2: 'for i, for j: dem++;',
};
const LAB13_CLASS_WHY = {
  o1: 'chỉ vài phép tính cố định, n lớn cỡ nào cũng vậy',
  olog: 'mỗi bước chia đôi n nên số bước chỉ là số lần chia đôi tới 1',
  on: 'một vòng lặp duyệt đúng n lần',
  onlog: 'sắp xếp tốn khoảng n × log n phép tính',
  on2: 'vòng ngoài n lần, mỗi lần vòng trong chạy n lần nên tổng n × n',
};
function lab13ChartSvg(n, revealedUpTo) {
  /* Đồ thị log-log: trục ngang log10(n) 0..9, trục dọc log10(phép tính)
     0..18. Đường ngang ở 10^8 là ngân sách một giây. */
  const W = 640; const H = 340; const L = 54; const R = 16; const T = 16; const B = 40;
  const xOf = (ln) => L + (ln / 9) * (W - L - R);
  const yOf = (lo) => H - B - (Math.max(0, Math.min(18, lo)) / 18) * (H - T - B);
  const samples = [1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000, 1000000000];
  const colors = { o1: '#c18652', olog: '#1a4c59', on: '#ce4f2f', onlog: '#8e1523', on2: '#8e1523' };
  const dashes = { o1: '', olog: '6 4', on: '', onlog: '6 4', on2: '' };
  const widths = { o1: 2.5, olog: 2.5, on: 3, onlog: 2.5, on2: 3.5 };
  let svg = '<svg class="labt-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Đồ thị tăng trưởng số phép tính theo n, thang logarit">';
  for (let g = 0; g <= 18; g += 2) {
    svg += '<line x1="' + L + '" y1="' + yOf(g) + '" x2="' + (W - R) + '" y2="' + yOf(g) + '" class="labt-grid"/>' +
      '<text x="' + (L - 6) + '" y="' + (yOf(g) + 4) + '" class="labt-axis" text-anchor="end">10^' + g + '</text>';
  }
  for (let g = 0; g <= 9; g++) {
    svg += '<text x="' + xOf(g) + '" y="' + (H - B + 18) + '" class="labt-axis" text-anchor="middle">10^' + g + '</text>';
  }
  svg += '<text x="' + ((L + W - R) / 2) + '" y="' + (H - 4) + '" class="labt-axis" text-anchor="middle">n</text>';
  svg += '<line x1="' + L + '" y1="' + yOf(8) + '" x2="' + (W - R) + '" y2="' + yOf(8) + '" class="labt-budget"/>' +
    '<text x="' + (W - R - 4) + '" y="' + (yOf(8) - 6) + '" class="labt-budget-label" text-anchor="end">1 giây ≈ 10^8 phép</text>';
  const keys = ['o1', 'olog', 'on', 'onlog', 'on2'];
  keys.forEach((key, ki) => {
    if (ki > revealedUpTo) return;
    const pts = samples.map((sn) => {
      const c = lab13Ops(sn).classes[ki];
      const opsNum = key === 'on2' ? sn * sn : c.ops;
      const lo = opsNum <= 1 ? 0 : Math.log10(opsNum);
      return xOf(Math.log10(sn)).toFixed(1) + ',' + yOf(lo).toFixed(1);
    }).join(' ');
    svg += '<polyline points="' + pts + '" fill="none" stroke="' + colors[key] + '" stroke-width="' + widths[key] + '"' +
      (dashes[key] ? ' stroke-dasharray="' + dashes[key] + '"' : '') + ' stroke-linejoin="round"/>';
  });
  const ln = Math.log10(Math.max(1, n));
  svg += '<line x1="' + xOf(ln) + '" y1="' + T + '" x2="' + xOf(ln) + '" y2="' + (H - B) + '" class="labt-marker"/>';
  keys.forEach((key, ki) => {
    if (ki > revealedUpTo) return;
    const c = lab13Ops(n).classes[ki];
    const opsNum = key === 'on2' ? n * n : c.ops;
    const lo = opsNum <= 1 ? 0 : Math.log10(opsNum);
    svg += '<circle cx="' + xOf(ln) + '" cy="' + yOf(lo) + '" r="5" fill="' + colors[key] + '" stroke="#ffeed9" stroke-width="1.5"/>';
  });
  svg += '<text x="' + Math.min(W - R - 4, xOf(ln) + 8) + '" y="' + (T + 12) + '" class="labt-marker-label">n = ' + lab13FmtOps(String(n)) + '</text>';
  svg += '</svg>';
  let legend = '<div class="labx-legend">';
  const labels = { o1: 'O(1)', olog: 'O(log n)', on: 'O(n)', onlog: 'O(n log n)', on2: 'O(n²)' };
  keys.forEach((key, ki) => {
    legend += '<span' + (ki > revealedUpTo ? ' class="labt-legend-off"' : '') + '><i class="labx-sw" style="background:' + colors[key] + ';border-color:' + colors[key] + '"></i> ' + labels[key] + '</span>';
  });
  return svg + legend + '</div>';
}
function lab13CountSteps() {
  const steps = [{ type: 'budget' }];
  lab13Ops(lab13N).classes.forEach((c, i) => steps.push({ type: 'class', idx: i, key: c.key }));
  steps.push({ type: 'verdict' });
  return steps;
}
function lab13LoopLines() {
  if (lab13LoopMode === 'single') {
    return [
      'long long dem = 0;',
      'for (int i = 1; i <= n; i++) dem++;',
      'cout << dem;',
    ];
  }
  if (lab13LoopMode === 'nested') {
    return [
      'long long dem = 0;',
      'for (int i = 0; i < n; i++)',
      '    for (int j = 0; j < n; j++) dem++;',
      'cout << dem;',
    ];
  }
  if (lab13LoopMode === 'halving') {
    return [
      'int cnt = 0;',
      'while (n > 1) { n /= 2; cnt++; }',
      'cout << cnt;',
    ];
  }
  return [
    'long long dem = 0;',
    'for (int i = 0; i < n; i++) {',
    '    sort(a, a + n);  // tốn n log n mỗi vòng',
    '    dem += n log n;',
    '}',
    'cout << dem;',
  ];
}
function lab13LoopLineOf(step) {
  if (step.type === 'init') return 0;
  if (step.type === 'done') return lab13LoopLines().length - 1;
  if (lab13LoopMode === 'nested') return 2;
  if (lab13LoopMode === 'sort') return 2;
  return 1;
}
function lab13LoopStageHtml(run, step) {
  const n = lab13SmallN;
  if (lab13LoopMode === 'single') {
    const done = step ? (step.type === 'done' ? n : (step.i || 0)) : 0;
    let html = '<div class="labt-cells">';
    for (let i = 1; i <= n; i++) {
      html += '<span class="labt-cell' + (i <= done ? ' is-done' : '') + (step && step.i === i ? ' is-current' : '') + '">i=' + i + '</span>';
    }
    return html + '</div>';
  }
  if (lab13LoopMode === 'nested') {
    const rowsDone = step ? (step.type === 'done' ? n : (step.type === 'row' ? step.i + 1 : 0)) : 0;
    let html = '<div class="labt-grid" style="--labt-cols:' + n + '">';
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        html += '<span class="labt-gcell' + (i < rowsDone ? ' is-done' : '') + (step && step.type === 'row' && i === step.i ? ' is-current' : '') + '"></span>';
      }
    }
    return html + '</div><p class="labt-note">Mỗi ô là một lần <code>dem++</code> của vòng trong; mỗi hàng là một vòng ngoài.</p>';
  }
  if (lab13LoopMode === 'halving') {
    const seq = run.seq || lab13Halving(n).seq;
    const shown = step ? (step.type === 'done' ? seq.length : (step.type === 'init' ? 1 : step.cnt + 1)) : 1;
    let html = '<div class="labt-cells">';
    for (let k = 0; k < shown; k++) {
      html += '<span class="labt-cell is-done' + (k === shown - 1 && step && step.type !== 'init' ? ' is-current' : '') + '">' + seq[k] + '</span>';
      if (k < shown - 1) html += '<span class="labt-arrow" aria-hidden="true">→</span>';
    }
    if (shown < seq.length) html += '<span class="labt-arrow" aria-hidden="true">→</span><span class="labt-cell">?</span>';
    return html + '</div>';
  }
  /* sort trong vòng lặp */
  const per = run.per;
  const done = step ? (step.type === 'done' ? n : (step.i || 0)) : 0;
  let html = '<div class="labt-cells">';
  for (let i = 1; i <= n; i++) {
    html += '<span class="labt-cell' + (i <= done ? ' is-done' : '') + (step && step.i === i ? ' is-current' : '') + '">sort ' + i + '<small>+' + per + ' phép</small></span>';
  }
  return html + '</div>';
}

function lab13Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab13Modes', 'mode', lab13Mode);
  labzSegSync('lab13LoopSeg', 'loop', lab13LoopMode);
  $('lab13CountParams').hidden = lab13Mode !== 'count';
  $('lab13LoopParams').hidden = lab13Mode !== 'loops';
  $('lab13CountTools').hidden = lab13Mode !== 'count';
  $('lab13LoopTools').hidden = lab13Mode !== 'loops';
  const p10 = lab13Pow10Text(lab13N);
  $('lab13NNote').textContent = 'n = ' + lab13FmtOps(String(lab13N)) + (p10 ? ' (' + p10 + ')' : '') + ' — kéo thanh trượt theo lũy thừa của 10 hoặc gõ số tùy ý';
  const bubble = $('lab13Bubble');
  const result = $('lab13Result');
  if (lab13Mode === 'count') {
    $('lab13ZoneLabel').innerHTML = 'Đồ thị tăng trưởng và bảng đếm phép tính <span class="l15-hint">— thang logarit: mỗi vạch dọc gấp 10 lần vạch dưới; đường đỏ đứt là ngân sách một giây</span>';
    const run = lab13Ops(lab13N);
    const steps = lab13CountSteps();
    const step = stepping ? steps[stepPos] : null;
    let revealed = -1;
    if (stepping) {
      if (step.type === 'class') revealed = step.idx;
      if (step.type === 'verdict') revealed = 4;
    }
    $('lab13Chart').innerHTML = lab13ChartSvg(lab13N, revealed);
    let table = '<div class="labt-tablewrap"><table class="labq-table labt-table"><thead><tr><th>Độ phức tạp</th><th>Đoạn mã</th><th>Số phép tính</th><th>Thời gian ước lượng</th><th>Kịp 1 giây?</th></tr></thead><tbody>';
    run.classes.forEach((c, i) => {
      const shown = i <= revealed;
      const isCur = stepping && step.type === 'class' && step.idx === i;
      table += '<tr class="' + (isCur ? 'is-current' : (shown ? 'is-done' : 'is-pending')) + '">' +
        '<td><b>' + c.label + '</b></td>' +
        '<td>' + esc(LAB13_CLASS_CODE[c.key]) + '</td>' +
        '<td>' + (shown ? lab13FmtOps(c.opsText) : '?') + '</td>' +
        '<td>' + (shown ? lab13FmtSec(c.seconds) : '?') + '</td>' +
        '<td>' + (shown ? (c.fits ? 'Kịp' : 'TLE') : '?') + '</td></tr>';
    });
    $('lab13Stage').innerHTML = table + '</tbody></table></div>';
    $('lab13Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'n', value: lab13FmtOps(String(lab13N)), cls: 'is-filled' },
      { type: 'ngân sách', name: '1 giây', value: '10^8 phép', cls: stepping && step.type === 'budget' ? 'is-current' : 'is-filled' },
    ]);
    $('lab13Code').innerHTML = '';
    if (stepping) {
      $('lab13Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + steps.length;
      if (step.type === 'budget') {
        bubble.innerHTML = 'Ngân sách của chúng ta: máy làm khoảng <code>10^8</code> phép tính đơn giản trong một giây. Cách đoán của bài giảng: <b>đếm số phép tính theo <code>n</code> rồi so với <code>10^8</code></b>. Với <code>n = ' + lab13FmtOps(String(lab13N)) + '</code>, bấm <b>Bước tiếp</b> để Thầy đếm từng mức độ phức tạp.';
      } else if (step.type === 'class') {
        const c = run.classes[step.idx];
        bubble.innerHTML = '<code>' + c.label + '</code> — ' + LAB13_CLASS_WHY[c.key] + '. Với <code>n = ' + lab13FmtOps(String(lab13N)) + '</code>: khoảng <b>' + lab13FmtOps(c.opsText) + ' phép tính</b>, chia cho <code>10^8</code> được <b>' + lab13FmtSec(c.seconds) + '</b> — ' + (c.fits ? '<b>kịp</b> trong một giây.' : '<b>quá một giây, bị TLE</b>.') +
          (c.key === 'olog' ? ' Đếm thật: chia đôi <code>' + lab13FmtOps(String(lab13N)) + '</code> liên tục cần <code>' + run.halv + '</code> lần mới về 1.' : '') +
          (c.key === 'on2' ? ' Đây là con số bài giảng cảnh báo: <code>n = 10^5</code> cho <code>10^10</code> phép tính, khoảng 100 giây.' : '');
      } else if (step.type === 'verdict') {
        const fits = run.classes.filter((c) => c.fits).map((c) => c.label);
        const tle = run.classes.filter((c) => !c.fits).map((c) => c.label);
        bubble.innerHTML = 'Kết luận cho <code>n = ' + lab13FmtOps(String(lab13N)) + '</code>: ' +
          (fits.length ? '<code>' + fits.join(', ') + '</code> chạy kịp' : 'không mức nào kịp') +
          (tle.length ? '; <code>' + tle.join(', ') + '</code> quá chậm (TLE).' : '.') +
          ' Nhớ mẹo của bài: <b>đọc giới hạn đề bài trước rồi mới chọn thuật toán</b> — <code>n</code> tới <code>10^9</code> thì không lặp từ 1 tới <code>n</code> được, <code>n</code> tới <code>10^5</code> thì một vòng lặp là đủ. Và đừng nhầm <code>O(n²)</code> với <code>O(2n)</code>: hằng số bị bỏ nên <code>O(2n)</code> chính là <code>O(n)</code>.';
      }
      const lastStep = stepPos === steps.length - 1;
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> với <code>n = ' + lab13FmtOps(String(lab13N)) + '</code>: ' +
          run.classes.map((c) => c.label + ' ≈ ' + lab13FmtOps(c.opsText) + ' phép (' + lab13FmtSec(c.seconds) + (c.fits ? ', kịp' : ', TLE') + ')').join('; ') + '.'
        : 'Bảng và đồ thị đang hiện dần từng mức. Đường cong nào vượt đường ngân sách <code>10^8</code> tại vạch <code>n</code> hiện tại là mức đó TLE.';
    } else {
      $('lab13Info').textContent = 'Bước 0 / ' + steps.length;
      bubble.innerHTML = 'Nhiệm vụ: với <code>n = ' + lab13FmtOps(String(lab13N)) + '</code>, đếm phép tính cho năm mức <code>O(1)</code>, <code>O(log n)</code>, <code>O(n)</code>, <code>O(n log n)</code>, <code>O(n²)</code> và đoán mức nào kịp trong một giây. Bấm <b>Chạy từng bước</b> để Thầy đếm từng mức, hoặc <b>Hiện đáp án</b> để xem bảng ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }
  /* --- chế độ đối chiếu vòng lặp --- */
  const modeName = { single: 'một vòng lặp', nested: 'hai vòng lặp lồng nhau', halving: 'vòng lặp chia đôi', sort: 'sort trong vòng lặp' }[lab13LoopMode];
  $('lab13ZoneLabel').innerHTML = 'Đếm thật từng phép tính <span class="l15-hint">— đoạn mã ' + modeName + ' với n = ' + lab13SmallN + ' (n nhỏ để đếm thật được)</span>';
  $('lab13Chart').innerHTML = '';
  const run = lab13LoopSteps(lab13SmallN, lab13LoopMode);
  const step = stepping ? run.steps[stepPos] : null;
  $('lab13Stage').innerHTML = lab13LoopStageHtml(run, stepping ? step : null);
  let demVal = '?';
  if (stepping) demVal = step.type === 'init' ? 0 : (step.dem !== undefined ? step.dem : step.cnt);
  $('lab13Vars').innerHTML = labqVarsHtml([
    { type: 'int', name: 'n', value: lab13SmallN, cls: 'is-filled' },
    { type: 'long long', name: lab13LoopMode === 'halving' ? 'cnt' : 'dem', value: demVal, cls: stepping && step.type !== 'init' ? 'is-current' : (demVal !== '?' ? 'is-filled' : ''), tag: stepping && step.type !== 'init' && step.type !== 'done' ? 'đang đếm' : '' },
    { type: 'công thức', name: 'tổng phép', value: stepping && step.type === 'done' ? run.formula : '?', cls: stepping && step.type === 'done' ? 'is-current' : '' },
  ]);
  $('lab13Code').innerHTML = labqCodeHtml(lab13LoopLines(), stepping ? lab13LoopLineOf(step) : -1);
  if (stepping) {
    $('lab13Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'init') {
      bubble.innerHTML = 'Khởi tạo bộ đếm bằng 0. Đoạn mã ' + modeName + ' sắp chạy với <code>n = ' + lab13SmallN + '</code> — Thầy đếm thật từng phép tính, không ước lượng.';
    } else if (step.type === 'iter') {
      bubble.innerHTML = 'Vòng <code>i = ' + step.i + '</code>: <code>dem++</code> thành <b>' + step.dem + '</b>. Một vòng lặp chạy đúng <code>n</code> lần nên tổng phép tính là <code>n</code> — đó là <code>O(n)</code>.';
    } else if (step.type === 'row') {
      bubble.innerHTML = 'Vòng ngoài <code>i = ' + step.i + '</code>: vòng trong chạy hết <code>' + lab13SmallN + '</code> lần, <code>dem</code> tăng thêm ' + lab13SmallN + ' thành <b>' + step.dem + '</b>. Mỗi vòng ngoài đều tốn <code>n</code> phép — nhân lên thành <code>n × n</code>.';
    } else if (step.type === 'halve') {
      bubble.innerHTML = '<code>n = ' + step.before + ' &gt; 1</code> nên <code>n /= 2</code> thành <code>' + step.x + '</code>, <code>cnt</code> thành <b>' + step.cnt + '</b>. Mỗi bước thu nhỏ một nửa nên số bước rất ít — đó là <code>O(log n)</code>, như tìm kiếm nhị phân.';
    } else if (step.type === 'sortIter') {
      bubble.innerHTML = 'Vòng <code>i = ' + step.i + '</code>: gọi <code>sort</code> tốn khoảng <code>n log n = ' + run.per + '</code> phép, <code>dem</code> thành <b>' + step.dem + '</b>. Chi phí ẩn nằm ở đây: sort không miễn phí, mỗi vòng đều phải trả.';
    } else if (step.type === 'done') {
      const big = lab13Ops(100000);
      if (lab13LoopMode === 'single') {
        bubble.innerHTML = 'Đếm xong: <code>dem = ' + run.total + ' = n</code>. Phóng lên <code>n = 100000</code>: <code>10^5</code> phép, khoảng 0,001 giây — chạy kịp như bài giảng. Nhưng <code>n = 10^9</code> thì một vòng lặp cũng mất khoảng 10 giây.';
      } else if (lab13LoopMode === 'nested') {
        bubble.innerHTML = 'Đếm xong: <code>dem = ' + run.total + ' = ' + run.formula + '</code>. Phóng lên <code>n = 100000</code>: <code>10^10</code> phép, khoảng 100 giây — TLE. Vì vậy mã mẫu của bài chỉ chạy thật vòng lồng với <code>n = 1000</code> để đếm, còn <code>n*n</code> ở <code>n</code> lớn chỉ là số ước lượng, không chạy thật.';
      } else if (lab13LoopMode === 'halving') {
        bubble.innerHTML = 'Đếm xong: <code>cnt = ' + run.total + '</code> lần chia đôi để đưa <code>' + lab13SmallN + '</code> về 1. Với <code>n = 32</code> bài giảng đếm được 5 lần (32 → 16 → 8 → 4 → 2 → 1); với <code>n = 10^9</code> cũng chỉ khoảng 29 lần — <code>O(log n)</code> lớn chậm đến kinh ngạc.';
      } else {
        bubble.innerHTML = 'Đếm xong: <code>dem = ' + run.total + ' = ' + run.formula + '</code>. Một lần sort là <code>O(n log n)</code>, nhưng gọi trong vòng lặp <code>n</code> lần thì nhân thêm <code>n</code> thành <code>O(n² log n)</code> — chi phí ẩn kinh điển của bài giảng. Muốn nhanh thì sort một lần ngoài vòng lặp.';
      }
    }
    const lastStep = stepPos === run.steps.length - 1;
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> đoạn mã ' + modeName + ' với <code>n = ' + lab13SmallN + '</code> tốn <b>' + run.total + ' phép tính</b> (' + run.formula + ').'
      : 'Bộ đếm đang tăng dần theo từng vòng. Ô cam đỏ là phần vừa được đếm.';
  } else {
    $('lab13Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: đếm thật số phép tính của đoạn mã ' + modeName + ' với <code>n = ' + lab13SmallN + '</code>. Theo em, bộ đếm dừng ở bao nhiêu? Bấm <b>Chạy từng bước</b> để đếm từng vòng, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab13SyncInputs() {
  $('lab13NNum').value = lab13N;
  $('lab13NRange').value = Math.max(0, Math.min(9, Math.round(Math.log10(Math.max(1, lab13N)))));
  $('lab13SmallNNum').value = lab13SmallN;
  $('lab13SmallNRange').value = lab13SmallN;
}
function lab13Changed(sync) {
  if (sync) lab13SyncInputs();
  if (lab13Stepper) lab13Stepper.reset();
  lab13Render();
}
function lab13Destroy() {
  if (lab13Stepper) { lab13Stepper.destroy(); lab13Stepper = null; }
}
function lab13Init() {
  if (!$('lab13Stage')) return;
  lab13Destroy();
  lab13Stepper = makeLabStepper({
    btn: $('lab13Step'), backBtn: $('lab13Back'), resetBtn: $('lab13Reset'), revealBtn: $('lab13Reveal'),
    total: () => lab13Mode === 'count' ? lab13CountSteps().length : lab13LoopSteps(lab13SmallN, lab13LoopMode).steps.length,
    onStep: (i) => lab13Render(i),
    onReset: () => lab13Render(),
  });
  document.querySelectorAll('#lab13Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab13Mode = b.dataset.mode; lab13Changed(false); });
  });
  document.querySelectorAll('#lab13LoopSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab13LoopMode = b.dataset.loop; lab13Changed(false); });
  });
  bindLabNum($('lab13NNum'), { min: 1, max: 1000000000, get: () => lab13N, set: (v) => { lab13N = v; $('lab13NRange').value = Math.max(0, Math.min(9, Math.round(Math.log10(Math.max(1, v))))); lab13Changed(false); } });
  $('lab13NRange').addEventListener('input', function () { lab13N = Math.pow(10, parseInt(this.value, 10)); $('lab13NNum').value = lab13N; lab13Changed(false); });
  bindLabNum($('lab13SmallNNum'), { min: 1, max: 12, get: () => lab13SmallN, set: (v) => { lab13SmallN = v; $('lab13SmallNRange').value = v; lab13Changed(false); } });
  $('lab13SmallNRange').addEventListener('input', function () { lab13SmallN = parseInt(this.value, 10); $('lab13SmallNNum').value = lab13SmallN; lab13Changed(false); });
  const setN = (n) => { lab13N = n; lab13Changed(true); };
  $('lab13PresetSample').addEventListener('click', () => setN(100000));
  $('lab13Preset32').addEventListener('click', () => setN(32));
  $('lab13Preset1000').addEventListener('click', () => setN(1000));
  $('lab13PresetBig').addEventListener('click', () => setN(1000000000));
  const setLoop = (n, mode) => { lab13SmallN = n; lab13LoopMode = mode; lab13Changed(true); };
  $('lab13PresetLoop5').addEventListener('click', () => setLoop(5, 'nested'));
  $('lab13PresetLoopSingle').addEventListener('click', () => setLoop(8, 'single'));
  $('lab13PresetLoopHalf').addEventListener('click', () => setLoop(12, 'halving'));
  $('lab13PresetLoopSort').addEventListener('click', () => setLoop(4, 'sort'));
  lab13SyncInputs();
  lab13Render();
}

/* Ô mảng số sửa được dùng chung đợt 4 nhóm 2 (theo mẫu lab22): gõ cập
   nhật ngay không mất focus — khi đang gõ (keep) chỉ cập nhật lớp
   trạng thái của các ô, không dựng lại chính ô đang gõ. */
function labvNumCells(container, arr, cfg) {
  if (cfg.keep) {
    container.querySelectorAll('.labx-bcell').forEach((c, i) => {
      c.className = 'labx-bcell' + (cfg.cellCls ? cfg.cellCls(i) : '');
      const tag = c.querySelector('.labx-tag');
      if (tag) tag.textContent = cfg.tagOf ? cfg.tagOf(i) : '';
    });
    return;
  }
  container.innerHTML = '';
  arr.forEach((v, i) => {
    const cell = document.createElement('div');
    cell.className = 'labx-bcell' + (cfg.cellCls ? cfg.cellCls(i) : '');
    cell.innerHTML =
      '<span class="l15-idx">' + cfg.labelOf(i) + '</span>' +
      '<span class="labx-bbox"><input type="number" value="' + v + '" min="' + cfg.min + '" max="' + cfg.max + '" ' +
      (cfg.disabled ? 'disabled ' : '') + 'aria-label="' + cfg.labelOf(i) + '">' +
      '<button type="button" class="l15-xoa" ' + (cfg.disabled ? 'disabled ' : '') +
      'aria-label="Bớt phần tử ' + cfg.labelOf(i) + '" title="Bớt phần tử này">×</button></span>' +
      '<span class="labx-tag">' + (cfg.tagOf ? cfg.tagOf(i) : '') + '</span>';
    const input = cell.querySelector('input');
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!/^-?\d+$/.test(raw)) return; /* rỗng / "-" đang gõ dở: giữ cũ */
      arr[i] = Math.max(cfg.min, Math.min(cfg.max, parseInt(raw, 10)));
      cfg.onInput(i);
    });
    input.addEventListener('change', () => {
      let nv = parseInt(input.value, 10);
      if (isNaN(nv)) nv = arr[i];
      arr[i] = Math.max(cfg.min, Math.min(cfg.max, nv));
      cfg.onChange(i);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    cell.querySelector('.l15-xoa').addEventListener('click', () => {
      if (arr.length > cfg.minLen) { arr.splice(i, 1); cfg.onChange(i); }
    });
    container.appendChild(cell);
  });
}
/* Ô pair sửa được (first là số, second là chữ) cho lab Bài 14. */
function labvPairCells(container, pairs, cfg) {
  if (cfg.keep) {
    container.querySelectorAll('.labv-paircell').forEach((c, i) => {
      c.className = 'labv-paircell' + (cfg.cellCls ? cfg.cellCls(i) : '');
      const tag = c.querySelector('.labx-tag');
      if (tag) tag.textContent = cfg.tagOf ? cfg.tagOf(i) : '';
    });
    return;
  }
  container.innerHTML = '';
  pairs.forEach((p, i) => {
    const cell = document.createElement('div');
    cell.className = 'labv-paircell' + (cfg.cellCls ? cfg.cellCls(i) : '');
    cell.innerHTML =
      '<span class="l15-idx">' + cfg.labelOf(i) + '</span>' +
      '<span class="labv-pairbox">(' +
      '<input type="number" value="' + p.f + '" min="' + cfg.min + '" max="' + cfg.max + '" ' +
      (cfg.disabled ? 'disabled ' : '') + 'aria-label="' + cfg.fLabel + ' của phần tử ' + i + '">' +
      '<span class="labv-comma">,</span>' +
      '<input type="text" value="' + esc(p.s) + '" maxlength="12" ' +
      (cfg.disabled ? 'disabled ' : '') + 'aria-label="' + cfg.sLabel + ' của phần tử ' + i + '">)' +
      '<button type="button" class="l15-xoa" ' + (cfg.disabled ? 'disabled ' : '') +
      'aria-label="Bớt phần tử ' + i + '" title="Bớt phần tử này">×</button></span>' +
      '<span class="labx-tag">' + (cfg.tagOf ? cfg.tagOf(i) : '') + '</span>';
    const fIn = cell.querySelector('input[type="number"]');
    const sIn = cell.querySelector('input[type="text"]');
    fIn.addEventListener('input', () => {
      const raw = fIn.value.trim();
      if (!/^-?\d+$/.test(raw)) return;
      pairs[i].f = Math.max(cfg.min, Math.min(cfg.max, parseInt(raw, 10)));
      cfg.onInput(i);
    });
    fIn.addEventListener('change', () => {
      let nv = parseInt(fIn.value, 10);
      if (isNaN(nv)) nv = pairs[i].f;
      pairs[i].f = Math.max(cfg.min, Math.min(cfg.max, nv));
      cfg.onChange(i);
    });
    sIn.addEventListener('input', () => {
      const v = sIn.value.slice(0, 12);
      if (!v.trim()) return; /* rỗng tạm thời: giữ cũ */
      pairs[i].s = v;
      cfg.onInput(i);
    });
    sIn.addEventListener('change', () => {
      if (!sIn.value.trim()) sIn.value = pairs[i].s;
      cfg.onChange(i);
    });
    [fIn, sIn].forEach((inp) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); }));
    cell.querySelector('.l15-xoa').addEventListener('click', () => {
      if (pairs.length > cfg.minLen) { pairs.splice(i, 1); cfg.onChange(i); }
    });
    container.appendChild(cell);
  });
}

/* ================= Bài 14: STL cơ bản ================= */
let lab14Mode = 'vec';
let lab14VecArr = [3, 1, 2];
let lab14Pops = 1;
let lab14SortArr = [4, 2, 4, 1, 2, 3];
let lab14Cmp = 'asc';
let lab14Pairs = [{ f: 2, s: 'B' }, { f: 1, s: 'C' }, { f: 2, s: 'A' }];
let lab14Students = [{ f: 8, s: 'Bình' }, { f: 9, s: 'An' }, { f: 8, s: 'Anh' }];
let lab14SetArr = [4, 2, 4, 1, 2, 3];
let lab14SetX = 5;
let lab14Multi = false;
let lab14Stepper = null;

function lab14LabHtml() {
  return `
    <div id="sec-lab14">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa dãy rồi chạy từng bước để xem <code>vector</code> thêm/xóa ở cuối, <code>sort</code> xếp theo comparator và <code>set</code> tự sắp xếp khử trùng như thế nào, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm STL cơ bản vector sort set">
        <div class="l15-lab-top">
          <div class="l15-badge">14</div>
          <div>
            <h4>Kho đồ nghề STL: vector, sort và set</h4>
            <p><code>vector</code> là mảng động: <code>push_back</code> thêm vào cuối, <code>pop_back</code> xóa cuối, <code>size()</code> là độ dài, <code>a[i]</code> lấy phần tử thứ i.
               <code>sort(a.begin(), a.end())</code> xếp tăng dần; muốn giảm dần dùng <code>greater&lt;int&gt;()</code>, muốn theo ý mình thì viết comparator — quy tắc vàng: <code>cmp(a, a)</code> phải luôn <code>false</code>.
               <code>set</code> giữ các phần tử phân biệt và luôn có thứ tự (tìm kiếm <code>O(log n)</code>); <code>multiset</code> cho phép trùng lặp. Thầy cho em xem dãy lớn dần kiểu chèn từng phần tử để thấy comparator quyết định vị trí — <code>std::sort</code> bên trong nhanh hơn nhưng kết quả cuối giống hệt.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab14Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Đồ nghề:</span>
          <div class="laby-seg" id="lab14Modes" role="group" aria-label="Chọn vector sort hay set">
            <button type="button" data-mode="vec">vector: push / pop</button>
            <button type="button" data-mode="sort">sort + comparator</button>
            <button type="button" data-mode="set">set / multiset</button>
          </div>
        </div>
        <div class="labx-params" id="lab14VecParams">
          <label for="lab14PopsNum">pop_back</label>
          <input type="number" id="lab14PopsNum" value="1" min="0" max="12" step="1" aria-label="Số lần pop_back">
          <span class="labx-formula">lần sau khi push hết dãy bên dưới</span>
        </div>
        <div class="labx-params" id="lab14SortParams" hidden>
          <span class="laby-param-label">Comparator:</span>
          <div class="laby-seg" id="lab14CmpSeg" role="group" aria-label="Chọn comparator cho sort">
            <button type="button" data-cmp="asc">Tăng dần (mặc định)</button>
            <button type="button" data-cmp="desc">Giảm dần greater</button>
            <button type="button" data-cmp="pair">pair: first rồi second</button>
            <button type="button" data-cmp="student">Học sinh: điểm, tên</button>
            <button type="button" data-cmp="bad">Comparator SAI (a &lt;= b)</button>
          </div>
        </div>
        <div class="labx-params" id="lab14SetParams" hidden>
          <div class="laby-seg" id="lab14SetSeg" role="group" aria-label="Chọn set hay multiset">
            <button type="button" data-multi="set">set (loại trùng)</button>
            <button type="button" data-multi="multi">multiset (giữ trùng)</button>
          </div>
          <label for="lab14SetXNum">x =</label>
          <input type="number" id="lab14SetXNum" value="5" min="-99" max="99" step="1" aria-label="Giá trị x để count và erase">
          <span class="labx-formula">sau khi insert hết dãy: count(x) rồi erase(x)</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab14ArrLabel"></div>
          <div class="l15-arr" id="lab14Arr"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab14Add" type="button">+ Thêm phần tử</button>
            <button class="l15-tool" id="lab14Random" type="button">🎲 Dãy ngẫu nhiên</button>
          </div>
          <div class="l15-arr-label" id="lab14StageLabel"></div>
          <div id="lab14Stage"></div>
          <div id="lab14Vars"></div>
          <div id="lab14Code"></div>
          <div class="l15-arr-tools" id="lab14VecTools">
            <button class="l15-tool" id="lab14PresetVec" type="button">↺ Mẫu bài giảng: push 3, 1, 2 rồi pop</button>
            <button class="l15-tool" id="lab14PresetPopEmpty" type="button">Bẫy: pop quá tay</button>
          </div>
          <div class="l15-arr-tools" id="lab14SortTools" hidden>
            <button class="l15-tool" id="lab14PresetSort" type="button">↺ Mẫu bài giảng: [4, 2, 4, 1, 2, 3]</button>
            <button class="l15-tool" id="lab14PresetPair" type="button">Pair của bài giảng</button>
            <button class="l15-tool" id="lab14PresetStudent" type="button">Học sinh 9-An, 8-Anh, 8-Bình</button>
            <button class="l15-tool" id="lab14PresetBad" type="button">Comparator sai a &lt;= b</button>
          </div>
          <div class="l15-arr-tools" id="lab14SetTools" hidden>
            <button class="l15-tool" id="lab14PresetSet" type="button">↺ Mẫu bài giảng: set từ [4, 2, 4, 1, 2, 3]</button>
            <button class="l15-tool" id="lab14PresetMulti" type="button">Multiset {4, 2, 4, 1, 2}</button>
            <button class="l15-tool" id="lab14PresetCount" type="button">count(3) có mặt</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab14Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab14Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab14Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab14Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab14Info"></span>
        </div>
        <div class="labx-result" id="lab14Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở <b>vector</b>, bấm <b>Bẫy: pop quá tay</b>: <code>pop_back</code> trên vector rỗng thì chuyện gì xảy ra? Trước khi <code>pop_back</code> em nên kiểm tra điều gì?</li>
          <li>Ở <b>sort</b>, chạy mẫu <code>[4, 2, 4, 1, 2, 3]</code> rồi đổi comparator sang <b>Giảm dần</b>: vị trí chèn của phần tử 4 thứ hai thay đổi thế nào? Sang <b>Comparator SAI</b>: vì sao <code>a &lt;= b</code> làm <code>sort</code> cho kết quả lạ hoặc crash?</li>
          <li>Ở <b>set</b>, chạy mẫu bài giảng với <code>x = 5</code> rồi đổi sang <b>multiset</b>: <code>size()</code> và <code>count(x)</code> khác nhau ở đâu? Khi nào phải dùng multiset thay vì set?</li>
        </ol>
      </section>
    </div>`;
}

function lab14VecLines() {
  return [
    'vector<int> a;',
    'a.push_back(x);  // thêm x vào cuối',
    'a.pop_back();    // xóa phần tử cuối',
    "cout << a.size() << ' ' << a[0];",
  ];
}
function lab14SortLines() {
  if (lab14Cmp === 'desc') {
    return [
      'sort(a.begin(), a.end(), greater<int>());  // giảm dần',
      'bool cmp(int a, int b) { return a > b; }  // greater làm việc này',
    ];
  }
  if (lab14Cmp === 'pair') {
    return [
      'vector<pair<int, string>> a;',
      'sort(a.begin(), a.end());',
      '// so first trước; first bằng nhau mới so second',
    ];
  }
  if (lab14Cmp === 'student') {
    return [
      'struct HS { int diem; string ten; };',
      'bool cmp(HS a, HS b) {',
      '    if (a.diem != b.diem) return a.diem > b.diem;  // điểm cao trước',
      '    return a.ten < b.ten;  // điểm bằng: tên đứng trước',
      '}',
      'sort(a.begin(), a.end(), cmp);',
    ];
  }
  if (lab14Cmp === 'bad') {
    return [
      'bool cmp(int a, int b) { return a <= b; }  // SAI',
      '// quy tắc vàng: cmp(a, a) phải luôn trả về false',
    ];
  }
  return [
    'bool cmp(int a, int b) { return a < b; }  // a đứng trước b khi a < b',
    'sort(a.begin(), a.end());  // mặc định chính là cmp này',
  ];
}
function lab14SetLines() {
  return lab14Multi ? [
    'multiset<int> s;',
    's.insert(x);         // tự sắp xếp, trùng được giữ',
    'cout << s.count(x);  // đếm số bản sao của x',
    's.erase(x);          // xóa mọi bản sao của x',
  ] : [
    'set<int> s;',
    's.insert(x);         // tự sắp xếp, trùng bị loại',
    'cout << s.count(x);  // 1 nếu có, 0 nếu không',
    's.erase(x);          // xóa x khỏi set',
  ];
}
function lab14IsPairMode() { return lab14Cmp === 'pair' || lab14Cmp === 'student'; }
function lab14CurPairs() { return lab14Cmp === 'student' ? lab14Students : lab14Pairs; }
function lab14PairText(p) {
  return lab14Cmp === 'student' ? '(' + p.f + ' điểm, ' + p.s + ')' : '(' + p.f + ', ' + p.s + ')';
}
function lab14Run() {
  if (lab14Mode === 'vec') return lab14VecSteps(lab14VecArr, lab14Pops);
  if (lab14Mode === 'set') return lab14SetSteps(lab14SetArr, lab14SetX, lab14Multi);
  if (lab14Cmp === 'bad') return lab14BadCmpSteps(lab14SortArr);
  if (lab14IsPairMode()) return lab14SortStepsPair(lab14CurPairs(), lab14Cmp);
  return lab14SortStepsNum(lab14SortArr, lab14Cmp);
}
function lab14RenderCells(stepPos, keep) {
  /* Ô tham số sửa được cả khi đang chạy: gõ vào là stepper về bước 0
     ngay và focus được giữ nhờ chế độ keep không dựng lại ô đang gõ. */
  const stepping = false;
  const container = $('lab14Arr');
  const onInput = () => { if (lab14Stepper) lab14Stepper.reset(); lab14Render(undefined, { keep: true }); };
  const onChange = () => { if (lab14Stepper) lab14Stepper.reset(); lab14Render(); };
  if (lab14Mode === 'sort' && lab14IsPairMode()) {
    labvPairCells(container, lab14CurPairs(), {
      keep: !!keep, min: 0, max: 99, minLen: 2, disabled: stepping,
      fLabel: lab14Cmp === 'student' ? 'Điểm' : 'first',
      sLabel: lab14Cmp === 'student' ? 'Tên' : 'second',
      labelOf: (i) => 'a[' + i + ']',
      cellCls: () => '', tagOf: () => '',
      onInput, onChange,
    });
    return;
  }
  const arr = lab14Mode === 'vec' ? lab14VecArr : lab14Mode === 'set' ? lab14SetArr : lab14SortArr;
  labvNumCells(container, arr, {
    keep: !!keep, min: -99, max: 99, minLen: 1, disabled: stepping,
    labelOf: (i) => (lab14Mode === 'vec' ? 'push ' + (i + 1) : 'a[' + i + ']'),
    cellCls: () => '', tagOf: () => '',
    onInput, onChange,
  });
}
function lab14VecStageHtml(step, stepping) {
  const state = stepping ? step.arrAfter : [];
  let html = '';
  if (state.length === 0) {
    html = '<div class="labv-chips"><span class="labv-empty">vector rỗng — chưa có phần tử nào</span></div>';
  } else {
    html = '<div class="labt-cells">' + labzRowHtml(state.map((v, i) => ({
      label: 'a[' + i + ']', value: v,
      cls: stepping && step.type === 'push' && i === state.length - 1 ? 'is-current' : 'is-done',
      tag: i === 0 ? 'a[0]' : (i === state.length - 1 ? 'cuối' : ''),
    }))) + '</div>';
  }
  if (stepping && step.type === 'pop') {
    html += '<p class="labt-note">Vừa <code>pop_back</code> xóa phần tử cuối <b>' + step.x + '</b> — các phần tử còn lại không xê dịch.</p>';
  }
  if (stepping && step.type === 'popEmpty') {
    html += '<p class="labt-note"><b>pop_back trên vector rỗng là hành vi không xác định</b> — chương trình có thể crash hoặc cho kết quả lạ. Hãy kiểm tra <code>!a.empty()</code> trước khi pop.</p>';
  }
  return html;
}
function lab14SortStageHtml(run, step, stepping) {
  const pairMode = lab14IsPairMode();
  const fmt = (v) => pairMode ? esc(lab14PairText(v)) : String(v);
  const sorted = stepping ? step.sortedAfter : [];
  const rest = stepping ? step.restAfter : (pairMode ? lab14CurPairs() : lab14SortArr);
  let html = '<div class="l15-arr-label">Phần đã sắp <span class="l15-hint">— luôn đúng thứ tự theo comparator</span></div>';
  if (sorted.length === 0) {
    html += '<div class="labv-chips"><span class="labv-empty">chưa chèn phần tử nào</span></div>';
  } else if (pairMode) {
    html += '<div class="labv-chips">' + sorted.map((v, i) =>
      '<span class="labv-chip' + (stepping && step.type === 'place' && i === step.pos ? ' is-new' : ' is-found') + '">' + fmt(v) + '</span>').join('') + '</div>';
  } else {
    html += '<div class="labt-cells">' + labzRowHtml(sorted.map((v, i) => ({
      label: '[' + i + ']', value: v,
      cls: stepping && step.type === 'place' && i === step.pos ? 'is-current' : 'is-done',
      tag: stepping && step.type === 'place' && i === step.pos ? 'vừa chèn' : '',
    }))) + '</div>';
  }
  html += '<div class="l15-arr-label">Chưa xử lý</div>';
  if (rest.length === 0) {
    html += '<div class="labv-chips"><span class="labv-empty">đã chèn hết</span></div>';
  } else {
    html += '<div class="labv-chips">' + rest.map((v) =>
      '<span class="labv-chip is-pending">' + fmt(v) + '</span>').join('') + '</div>';
  }
  return html;
}
function lab14BadStageHtml(run, step, stepping) {
  const v = run.v;
  const rows = [
    { code: 'a <= b', val: 'true', ok: false, show: stepping },
    { code: 'a < b', val: 'false', ok: true, show: stepping && stepPosOf(step) >= 1 },
    { code: 'a > b', val: 'false', ok: true, show: stepping && stepPosOf(step) >= 1 },
  ];
  function stepPosOf(s) { return s ? run.steps.indexOf(s) : -1; }
  let html = '<div class="labt-tablewrap"><table class="labq-table"><thead><tr><th>Comparator</th><th>cmp(' + v + ', ' + v + ')</th><th>Đúng quy tắc vàng?</th></tr></thead><tbody>';
  rows.forEach((r) => {
    html += '<tr class="' + (!r.show ? 'is-pending' : (r.ok ? 'is-done' : 'is-wrong')) + '">' +
      '<td><code>return ' + esc(r.code) + ';</code></td>' +
      '<td>' + (r.show ? r.val : '?') + '</td>' +
      '<td>' + (r.show ? (r.ok ? 'Đúng — cmp(a, a) = false' : 'SAI — cmp(a, a) = true') : '?') + '</td></tr>';
  });
  return html + '</tbody></table></div>';
}
function lab14SetStageHtml(run, step, stepping) {
  const name = lab14Multi ? 'multiset' : 'set';
  const state = stepping ? step.stateAfter : [];
  let html = '';
  if (state.length === 0) {
    html = '<div class="labv-chips"><span class="labv-empty">' + name + ' rỗng</span></div>';
  } else {
    let newIdx = -1;
    if (stepping && step.type === 'insert' && step.accepted) {
      newIdx = lab14Multi ? state.lastIndexOf(step.v) : state.indexOf(step.v);
    }
    html = '<div class="labv-chips">' + state.map((v, i) => {
      let cls = 'labv-chip';
      if (i === newIdx) cls += ' is-new';
      else if (stepping && step.type === 'count' && v === step.x) cls += ' is-found';
      else cls += ' is-found';
      return '<span class="' + cls + '">' + v + '</span>';
    }).join('') + '</div>';
  }
  if (stepping && step.type === 'insert' && !step.accepted) {
    html += '<div class="labv-chips"><span class="labv-chip is-reject">' + step.v + ' ✕</span></div>' +
      '<p class="labt-note">insert(' + step.v + ') bị <b>loại</b>: set đã có ' + step.v + ' rồi — set chỉ giữ phần tử phân biệt.</p>';
  }
  if (stepping && step.type === 'erase') {
    html += '<p class="labt-note">erase(' + step.x + ') đã xóa ' + step.removed + ' bản sao của ' + step.x + ' khỏi ' + name + '.</p>';
  }
  return html;
}
function lab14CmpExplainNum(step) {
  if (!step.cmps.length) return 'Phần đã sắp đang trống nên <b>' + step.x + '</b> vào vị trí đầu tiên, chưa cần so sánh.';
  const parts = step.cmps.map((c) =>
    'cmp(' + step.x + ', ' + c.y + ') = ' + (c.before ? 'true' : 'false'));
  const last = step.cmps[step.cmps.length - 1];
  let text = 'Chèn <b>' + step.x + '</b>: so từ phải sang trái — ' + parts.join('; ') + '. ';
  text += last.before
    ? 'Mọi phần tử đã so đều phải đứng sau ' + step.x + ' nên ' + step.x + ' vào đầu phần đã sắp (vị trí ' + step.pos + ').'
    : 'cmp(' + step.x + ', ' + last.y + ') = false nghĩa là ' + step.x + ' không đứng trước ' + last.y + ', nên dừng lại và chèn ngay sau ' + last.y + ' (vị trí ' + step.pos + ').';
  return text;
}
function lab14CmpExplainPair(step) {
  const x = step.x;
  const fmt = (p) => esc(lab14PairText(p));
  if (!step.cmps.length) return 'Phần đã sắp đang trống nên <b>' + fmt(x) + '</b> vào vị trí đầu tiên.';
  const why = (y) => {
    if (lab14Cmp === 'student') {
      if (x.f !== y.f) return 'điểm ' + x.f + ' so với ' + y.f + (x.f > y.f ? ' — điểm cao hơn nên đứng trước' : ' — điểm thấp hơn nên đứng sau');
      return 'điểm bằng nhau (' + x.f + ') nên so tên: "' + esc(x.s) + '" so với "' + esc(y.s) + '"';
    }
    if (x.f !== y.f) return 'first ' + x.f + ' so với ' + y.f + (x.f < y.f ? ' — first nhỏ hơn nên đứng trước' : ' — first lớn hơn nên đứng sau');
    return 'first bằng nhau (' + x.f + ') nên so second: "' + esc(x.s) + '" so với "' + esc(y.s) + '"';
  };
  const parts = step.cmps.map((c) => 'so với ' + fmt(c.y) + ': ' + why(c.y) + ' → cmp = ' + (c.before ? 'true' : 'false'));
  return 'Chèn <b>' + fmt(x) + '</b>: ' + parts.join('; ') + '. Vị trí chèn: ' + step.pos + '.';
}
function lab14Render(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab14Modes', 'mode', lab14Mode);
  labzSegSync('lab14CmpSeg', 'cmp', lab14Cmp);
  labzSegSync('lab14SetSeg', 'multi', lab14Multi ? 'multi' : 'set');
  $('lab14VecParams').hidden = lab14Mode !== 'vec';
  $('lab14SortParams').hidden = lab14Mode !== 'sort';
  $('lab14SetParams').hidden = lab14Mode !== 'set';
  $('lab14VecTools').hidden = lab14Mode !== 'vec';
  $('lab14SortTools').hidden = lab14Mode !== 'sort';
  $('lab14SetTools').hidden = lab14Mode !== 'set';
  lab14RenderCells(stepPos, !!(opts && opts.keep));
  const run = lab14Run();
  const step = stepping ? run.steps[stepPos] : null;
  const bubble = $('lab14Bubble');
  const result = $('lab14Result');
  const lastStep = stepping && stepPos === run.steps.length - 1;

  if (lab14Mode === 'vec') {
    $('lab14ArrLabel').innerHTML = 'Dãy sẽ push_back lần lượt <span class="l15-hint">— sửa từng ô, thêm/bớt phần tử tùy ý</span>';
    $('lab14StageLabel').innerHTML = 'vector a hiện tại <span class="l15-hint">— push thêm vào cuối, pop xóa cuối</span>';
    $('lab14Stage').innerHTML = lab14VecStageHtml(step, stepping);
    const state = stepping ? step.arrAfter : [];
    $('lab14Vars').innerHTML = labqVarsHtml([
      { type: 'size_t', name: 'a.size()', value: stepping ? state.length : '?', cls: stepping ? 'is-current' : '', tag: 'độ dài hiện tại' },
      { type: 'int', name: 'a[0]', value: stepping ? (state.length ? state[0] : 'không có (rỗng)') : '?', cls: stepping && state.length ? 'is-filled' : '', tag: 'phần tử đầu tiên' },
      { type: 'int', name: 'a.back()', value: stepping ? (state.length ? state[state.length - 1] : 'không có (rỗng)') : '?', cls: stepping && state.length ? 'is-filled' : '', tag: 'phần tử cuối' },
    ]);
    const lineMap = { init: 0, push: 1, pop: 2, popEmpty: 2, done: 3 };
    $('lab14Code').innerHTML = labqCodeHtml(lab14VecLines(), stepping ? lineMap[step.type] : -1);
    if (stepping) {
      $('lab14Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'init') {
        bubble.innerHTML = 'Khởi tạo <code>vector&lt;int&gt; a;</code> — vector rỗng, <code>a.size() = 0</code>. Bấm <b>Bước tiếp</b> để push_back từng phần tử của dãy [' + lab14VecArr.join(', ') + '].';
      } else if (step.type === 'push') {
        bubble.innerHTML = '<code>a.push_back(' + step.x + ')</code> thêm ' + step.x + ' vào <b>cuối</b> vector. Giờ <code>a = [' + step.arrAfter.join(', ') + ']</code>, <code>size() = ' + step.arrAfter.length + '</code>. push_back không đụng tới các phần tử cũ.';
      } else if (step.type === 'pop') {
        bubble.innerHTML = '<code>a.pop_back()</code> xóa phần tử cuối <b>' + step.x + '</b>. Còn lại <code>a = [' + step.arrAfter.join(', ') + ']</code>, <code>size() = ' + step.arrAfter.length + '</code>. pop_back chỉ xóa cuối — muốn xóa giữa phải dùng erase với iterator.';
      } else if (step.type === 'popEmpty') {
        bubble.innerHTML = '<b>Dừng lại!</b> Vector đã rỗng mà vẫn <code>pop_back()</code> — đây là <b>hành vi không xác định</b>: chương trình có thể crash hoặc chạy tiếp với dữ liệu rác. Luôn kiểm tra <code>if (!a.empty()) a.pop_back();</code> trước khi pop.';
      } else {
        bubble.innerHTML = 'Kết thúc: <code>a = [' + step.arrAfter.join(', ') + ']</code>, <code>a.size() = ' + step.size + '</code>' +
          (step.first !== null ? ', <code>a[0] = ' + step.first + '</code>.' : '. Vector rỗng nên <b>không có a[0]</b> — truy cập a[0] lúc này cũng là hành vi không xác định.') +
          ' Bài giảng chạy tay: push 3, 1, 2 được [3, 1, 2], pop xóa 2 còn [3, 1] với size() = 2 và a[0] = 3.';
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> a = [' + run.final.join(', ') + '], a.size() = <b>' + run.final.length + '</b>' + (run.final.length ? ', a[0] = <b>' + run.final[0] + '</b>.' : ' (rỗng).')
        : 'vector đang thay đổi từng thao tác — ô cam đỏ là phần tử vừa push vào cuối.';
    } else {
      $('lab14Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: bắt đầu từ vector rỗng, <code>push_back</code> lần lượt dãy [' + lab14VecArr.join(', ') + '] rồi <code>pop_back</code> ' + lab14Pops + ' lần. Theo em, cuối cùng <code>size()</code> và <code>a[0]</code> bằng bao nhiêu? Bấm <b>Chạy từng bước</b> để xem từng thao tác, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  if (lab14Mode === 'sort') {
    const pairMode = lab14IsPairMode();
    $('lab14ArrLabel').innerHTML = pairMode
      ? 'Dãy pair chưa sắp <span class="l15-hint">— sửa ' + (lab14Cmp === 'student' ? 'điểm và tên' : 'first và second') + ' từng ô</span>'
      : 'Dãy chưa sắp <span class="l15-hint">— sửa từng ô, thêm/bớt phần tử tùy ý</span>';
    if (lab14Cmp === 'bad') {
      $('lab14StageLabel').innerHTML = 'Kiểm tra quy tắc vàng của comparator <span class="l15-hint">— cmp(a, a) phải luôn false</span>';
      $('lab14Stage').innerHTML = lab14BadStageHtml(run, step, stepping);
      $('lab14Vars').innerHTML = labqVarsHtml([
        { type: 'bool', name: 'cmp(' + run.v + ', ' + run.v + ')', value: stepping ? 'true' : '?', cls: stepping ? 'is-current' : '', tag: 'với a <= b' },
        { type: 'quy tắc', name: 'cmp(a, a)', value: 'false', cls: 'is-filled', tag: 'bắt buộc' },
      ]);
      $('lab14Code').innerHTML = labqCodeHtml(lab14SortLines(), stepping ? (step.type === 'verdict' ? 1 : 0) : -1);
      if (stepping) {
        $('lab14Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
        if (step.type === 'ask') {
          bubble.innerHTML = 'Thử comparator <code>return a &lt;= b;</code> với chính phần tử đầu tiên của dãy: <code>cmp(' + run.v + ', ' + run.v + ')</code> tức <code>' + run.v + ' &lt;= ' + run.v + '</code> trả về <b>true</b>. Comparator đang nói "' + run.v + ' phải đứng trước chính nó" — vô lý!';
        } else if (step.type === 'good') {
          bubble.innerHTML = 'So với comparator đúng: <code>a &lt; b</code> cho <code>cmp(' + run.v + ', ' + run.v + ') = false</code>, <code>a &gt; b</code> cũng <code>false</code> — một phần tử không bao giờ đứng trước chính nó. Đó là quy tắc vàng của bài giảng.';
        } else {
          bubble.innerHTML = 'Kết luận: <b>không chạy sort bằng comparator a &lt;= b</b>. sort tin tưởng comparator tuyệt đối; cmp(a, a) = true phá vỡ tính thứ tự nên kết quả có thể lạ hoặc chương trình crash. Thầy giữ nguyên dãy [' + lab14SortArr.join(', ') + '] và không giả lập kết quả của comparator sai vì nó không xác định. Hãy chọn comparator Tăng dần hoặc Giảm dần để chạy sort thật.';
        }
        result.innerHTML = lastStep
          ? '<b>Kết quả:</b> comparator <code>a &lt;= b</code> sai vì cmp(a, a) = true. Comparator đúng: <code>a &lt; b</code> (tăng dần) hoặc <code>a &gt; b</code> (giảm dần).'
          : 'Bảng đang kiểm tra cmp(a, a) cho từng comparator.';
      } else {
        $('lab14Info').textContent = 'Bước 0 / ' + run.steps.length;
        bubble.innerHTML = 'Nhiệm vụ: kiểm tra comparator <code>return a &lt;= b;</code> có dùng cho sort được không. Theo em, <code>cmp(' + run.v + ', ' + run.v + ')</code> trả về gì và vì sao nó quan trọng? Bấm <b>Chạy từng bước</b> để Thầy kiểm tra quy tắc vàng, hoặc <b>Hiện đáp án</b> để xem ngay.';
        result.innerHTML = LAB_STEP0_RESULT;
      }
      return;
    }
    $('lab14StageLabel').innerHTML = 'sort theo comparator <span class="l15-hint">— chèn từng phần tử vào phần đã sắp để thấy comparator quyết định</span>';
    $('lab14Stage').innerHTML = lab14SortStageHtml(run, step, stepping);
    let cmpSoFar = 0;
    if (stepping) {
      for (let i = 0; i <= stepPos; i++) if (run.steps[i].type === 'place') cmpSoFar += run.steps[i].cmps.length;
    }
    const cmpName = lab14Cmp === 'asc' ? 'a < b' : lab14Cmp === 'desc' ? 'a > b' : lab14Cmp === 'pair' ? 'first, rồi second' : 'điểm cao trước, tên trước';
    $('lab14Vars').innerHTML = labqVarsHtml([
      { type: 'comparator', name: 'cmp', value: cmpName, cls: 'is-filled', tag: 'true = đứng trước' },
      { type: 'int', name: 'so_sanh', value: stepping ? cmpSoFar : '?', cls: stepping ? 'is-current' : '', tag: 'lần gọi cmp tới hiện tại' },
      { type: 'int', name: 'da_sap', value: stepping ? step.sortedAfter.length : '?', cls: stepping ? 'is-filled' : '', tag: 'phần tử đã đúng thứ tự' },
    ]);
    const lines = lab14SortLines();
    $('lab14Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'done' ? lines.length - 1 : 0) : -1);
    if (stepping) {
      $('lab14Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'init') {
        bubble.innerHTML = 'Bắt đầu: phần đã sắp trống, toàn bộ dãy còn ở phía chưa xử lý. Thầy chèn từng phần tử vào phần đã sắp bằng cách hỏi comparator từ phải sang trái — <code>std::sort</code> bên trong dùng thuật toán nhanh hơn nhưng kết quả cuối giống hệt.';
      } else if (step.type === 'place') {
        bubble.innerHTML = pairMode ? lab14CmpExplainPair(step) : lab14CmpExplainNum(step);
      } else {
        const finalText = pairMode ? run.sorted.map((p) => lab14PairText(p)).join(', ') : run.sorted.join(', ');
        bubble.innerHTML = 'Sắp xong: <b>[' + esc(finalText) + ']</b> sau ' + run.totalCmp + ' lần gọi comparator trong cách nhìn chèn này. ' +
          (lab14Cmp === 'pair'
            ? 'Bài giảng chạy tay: (2, B), (1, C), (2, A) thành (1, C), (2, A), (2, B) vì sort mặc định so first trước, first bằng nhau mới so second.'
            : lab14Cmp === 'student'
              ? 'Bài giảng: học sinh 9 điểm tên An đứng trước hai học sinh 8 điểm, và trong hai bạn 8 điểm thì Anh đứng trước Bình vì tên nhỏ hơn.'
              : 'Bài giảng: [4, 2, 4, 1, 2, 3] sau sort tăng dần thành [1, 2, 2, 3, 4, 4] — trùng vẫn được giữ vì vector không loại trùng như set.');
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> dãy đã sắp: <b>[' + esc(pairMode ? run.sorted.map((p) => lab14PairText(p)).join(', ') : run.sorted.join(', ')) + ']</b>.'
        : 'Phần đã sắp lớn dần từng phần tử — ô cam đỏ là phần tử vừa chèn.';
    } else {
      $('lab14Info').textContent = 'Bước 0 / ' + run.steps.length;
      const arrText = pairMode ? lab14CurPairs().map((p) => lab14PairText(p)).join(', ') : lab14SortArr.join(', ');
      bubble.innerHTML = 'Nhiệm vụ: sắp dãy [' + esc(arrText) + '] theo comparator <b>' + cmpName + '</b>. Theo em, phần tử nào đứng đầu sau khi sắp? Bấm <b>Chạy từng bước</b> để xem comparator quyết định từng vị trí, hoặc <b>Hiện đáp án</b> để xem dãy đã sắp ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  /* --- set / multiset --- */
  const name = lab14Multi ? 'multiset' : 'set';
  $('lab14ArrLabel').innerHTML = 'Dãy sẽ insert lần lượt vào ' + name + ' <span class="l15-hint">— sửa từng ô tùy ý</span>';
  $('lab14StageLabel').innerHTML = name + ' s hiện tại <span class="l15-hint">— luôn có thứ tự tăng dần' + (lab14Multi ? ', trùng được giữ' : ', trùng bị loại') + '</span>';
  $('lab14Stage').innerHTML = lab14SetStageHtml(run, step, stepping);
  const state = stepping ? step.stateAfter : [];
  $('lab14Vars').innerHTML = labqVarsHtml([
    { type: 'size_t', name: 's.size()', value: stepping ? state.length : '?', cls: stepping ? 'is-current' : '', tag: 'số phần tử hiện tại' },
    { type: 'size_t', name: 's.count(' + lab14SetX + ')', value: stepping && (step.type === 'count' || step.type === 'erase' || step.type === 'done') ? run.countX : '?', cls: stepping && step.type === 'count' ? 'is-current' : '', tag: lab14Multi ? 'số bản sao' : '1 nếu có, 0 nếu không' },
    { type: 'độ phức tạp', name: 'insert/find', value: 'O(log n)', cls: 'is-filled', tag: 'cây cân bằng' },
  ]);
  const lineMap = { init: 0, insert: 1, count: 2, erase: 3, done: 3 };
  $('lab14Code').innerHTML = labqCodeHtml(lab14SetLines(), stepping ? lineMap[step.type] : -1);
  if (stepping) {
    $('lab14Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'init') {
      bubble.innerHTML = 'Khởi tạo <code>' + name + '&lt;int&gt; s;</code> rỗng. Bấm <b>Bước tiếp</b> để insert lần lượt dãy [' + lab14SetArr.join(', ') + '] — để ý ' + name + ' tự giữ thứ tự tăng dần sau mỗi lần insert.';
    } else if (step.type === 'insert') {
      bubble.innerHTML = step.accepted
        ? '<code>s.insert(' + step.v + ')</code>: ' + step.v + ' vào đúng vị trí để ' + name + ' vẫn tăng dần: <code>{' + step.stateAfter.join(', ') + '}</code>' +
          (lab14Multi && step.countV > 1 ? ' — bản sao thứ ' + step.countV + ' của ' + step.v + ' được giữ lại vì multiset cho phép trùng.' : '.') +
          ' Insert vào ' + name + ' tốn O(log n).'
        : '<code>s.insert(' + step.v + ')</code> bị <b>loại</b>: set đã có ' + step.v + ' rồi. set chỉ giữ phần tử phân biệt nên <code>s</code> vẫn là <code>{' + step.stateAfter.join(', ') + '}</code>. Muốn giữ trùng phải dùng multiset — lỗi hay gặp nhất của bài này.';
    } else if (step.type === 'count') {
      bubble.innerHTML = '<code>s.count(' + step.x + ') = ' + step.countX + '</code>: ' +
        (lab14Multi
          ? (step.countX > 0 ? step.x + ' xuất hiện ' + step.countX + ' lần trong multiset.' : step.x + ' không có trong multiset.')
          : (step.countX === 1 ? step.x + ' có trong set nên count trả về 1.' : step.x + ' không có trong set nên count trả về 0.')) +
        ' count cũng là cách kiểm tra "có trong set không" với O(log n).';
    } else if (step.type === 'erase') {
      bubble.innerHTML = '<code>s.erase(' + step.x + ')</code> xóa ' + step.removed + ' bản sao của ' + step.x + (lab14Multi && step.removed > 1 ? ' — erase theo khóa trong multiset xóa <b>mọi</b> bản sao, muốn xóa một bản phải erase theo iterator.' : '.') +
        ' Còn lại <code>{' + step.stateAfter.join(', ') + '}</code>, size() = ' + step.stateAfter.length + '.';
    } else {
      bubble.innerHTML = 'Kết thúc: sau khi insert hết dãy, ' + name + ' là <code>{' + run.beforeErase.join(', ') + '}</code> (size = ' + run.beforeErase.length + '), count(' + lab14SetX + ') = ' + run.countX + ', erase xong còn <code>{' + run.final.join(', ') + '}</code>. Bài giảng: [4, 2, 4, 1, 2, 3] vào set còn {1, 2, 3, 4} nên số phân biệt là 4.';
    }
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> ' + name + ' sau insert: {' + run.beforeErase.join(', ') + '} (size = ' + run.beforeErase.length + '); count(' + lab14SetX + ') = <b>' + run.countX + '</b>; sau erase: {' + run.final.join(', ') + '}.'
      : name + ' đang nhận từng phần tử — chip cam đỏ là phần tử vừa insert.';
  } else {
    $('lab14Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: insert lần lượt dãy [' + lab14SetArr.join(', ') + '] vào ' + name + ', rồi tính <code>count(' + lab14SetX + ')</code> và <code>erase(' + lab14SetX + ')</code>. Theo em, ' + name + ' cuối cùng chứa gì và size() bằng mấy? Bấm <b>Chạy từng bước</b> để xem từng lần insert, hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab14Changed(sync) {
  if (sync) lab14SyncInputs();
  if (lab14Stepper) lab14Stepper.reset();
  lab14Render();
}
function lab14SyncInputs() {
  $('lab14PopsNum').value = lab14Pops;
  $('lab14SetXNum').value = lab14SetX;
}
function lab14Destroy() {
  if (lab14Stepper) { lab14Stepper.destroy(); lab14Stepper = null; }
}
function lab14Init() {
  if (!$('lab14Stage')) return;
  lab14Destroy();
  lab14Stepper = makeLabStepper({
    btn: $('lab14Step'), backBtn: $('lab14Back'), resetBtn: $('lab14Reset'), revealBtn: $('lab14Reveal'),
    total: () => lab14Run().steps.length,
    onStep: (i) => lab14Render(i),
    onReset: () => lab14Render(),
  });
  document.querySelectorAll('#lab14Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab14Mode = b.dataset.mode; lab14Changed(false); });
  });
  document.querySelectorAll('#lab14CmpSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab14Cmp = b.dataset.cmp; lab14Changed(false); });
  });
  document.querySelectorAll('#lab14SetSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab14Multi = b.dataset.multi === 'multi'; lab14Changed(false); });
  });
  bindLabNum($('lab14PopsNum'), { min: 0, max: 12, get: () => lab14Pops, set: (v) => { lab14Pops = v; lab14Changed(false); } });
  bindLabNum($('lab14SetXNum'), { min: -99, max: 99, get: () => lab14SetX, set: (v) => { lab14SetX = v; lab14Changed(false); } });
  $('lab14Add').addEventListener('click', () => {
    if (lab14Mode === 'sort' && lab14IsPairMode()) {
      const pairs = lab14CurPairs();
      if (pairs.length < 7) pairs.push(lab14Cmp === 'student' ? { f: 7, s: 'Tên' } : { f: 3, s: 'X' });
    } else {
      const arr = lab14Mode === 'vec' ? lab14VecArr : lab14Mode === 'set' ? lab14SetArr : lab14SortArr;
      if (arr.length < 9) arr.push(Math.floor(Math.random() * 19) - 9);
    }
    lab14Changed(false);
  });
  $('lab14Random').addEventListener('click', () => {
    if (lab14Mode === 'sort' && lab14IsPairMode()) {
      const pool = lab14Cmp === 'student' ? ['An', 'Anh', 'Bình', 'Chi', 'Hà', 'Lan'] : ['A', 'B', 'C', 'D', 'E'];
      const pairs = Array.from({ length: 5 }, () => ({ f: Math.floor(Math.random() * 4), s: pool[Math.floor(Math.random() * pool.length)] }));
      if (lab14Cmp === 'student') lab14Students = pairs; else lab14Pairs = pairs;
    } else {
      const arr = Array.from({ length: 6 }, () => Math.floor(Math.random() * 19) - 9);
      if (lab14Mode === 'vec') lab14VecArr = arr;
      else if (lab14Mode === 'set') lab14SetArr = arr;
      else lab14SortArr = arr;
    }
    lab14Changed(false);
  });
  $('lab14PresetVec').addEventListener('click', () => { lab14Mode = 'vec'; lab14VecArr = [3, 1, 2]; lab14Pops = 1; lab14Changed(true); });
  $('lab14PresetPopEmpty').addEventListener('click', () => { lab14Mode = 'vec'; lab14VecArr = [5, 9]; lab14Pops = 4; lab14Changed(true); });
  $('lab14PresetSort').addEventListener('click', () => { lab14Mode = 'sort'; lab14Cmp = 'asc'; lab14SortArr = [4, 2, 4, 1, 2, 3]; lab14Changed(true); });
  $('lab14PresetPair').addEventListener('click', () => { lab14Mode = 'sort'; lab14Cmp = 'pair'; lab14Pairs = [{ f: 2, s: 'B' }, { f: 1, s: 'C' }, { f: 2, s: 'A' }]; lab14Changed(true); });
  $('lab14PresetStudent').addEventListener('click', () => { lab14Mode = 'sort'; lab14Cmp = 'student'; lab14Students = [{ f: 8, s: 'Bình' }, { f: 9, s: 'An' }, { f: 8, s: 'Anh' }]; lab14Changed(true); });
  $('lab14PresetBad').addEventListener('click', () => { lab14Mode = 'sort'; lab14Cmp = 'bad'; lab14SortArr = [2, 1, 3]; lab14Changed(true); });
  $('lab14PresetSet').addEventListener('click', () => { lab14Mode = 'set'; lab14Multi = false; lab14SetArr = [4, 2, 4, 1, 2, 3]; lab14SetX = 5; lab14Changed(true); });
  $('lab14PresetMulti').addEventListener('click', () => { lab14Mode = 'set'; lab14Multi = true; lab14SetArr = [4, 2, 4, 1, 2]; lab14SetX = 4; lab14Changed(true); });
  $('lab14PresetCount').addEventListener('click', () => { lab14Mode = 'set'; lab14Multi = false; lab14SetArr = [4, 2, 4, 1, 2, 3]; lab14SetX = 3; lab14Changed(true); });
  lab14SyncInputs();
  lab14Render();
}

/* ================= Bài 23: xử lý xâu và số lớn ================= */
let lab23Mode = 'mul';
let lab23A = '123456789123456789';
let lab23B = '987654321987654322';
let lab23K = 7;
let lab23Op = 'add';
let lab23D = 9;
let lab23Stepper = null;

function lab23LabHtml() {
  return `
    <div id="sec-lab23">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa hai số lớn rồi chạy từng bước để xem máy nhân từng chữ số từ phải sang trái, so sánh hai số lớn, cộng trừ nối tiếp Bài 12 và xét dấu hiệu chia hết ra sao, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm xử lý xâu và số lớn">
        <div class="l15-lab-top">
          <div class="l15-badge">23</div>
          <div>
            <h4>Số lớn cất bằng xâu, tính tay từ phải sang trái</h4>
            <p><code>long long</code> chứa tối đa 9.223.372.036.854.775.807 (khoảng 19 chữ số) — số từ 20 chữ số trở lên chắc chắn tràn nên phải cất bằng <b>xâu ký tự</b> và tính tay như hồi tiểu học.
               Nhân số lớn với số nhỏ: <code>t = (a[i] - '0') * k + nho</code>, viết <code>t % 10</code>, nhớ <code>t / 10</code>; kết quả xây ngược nên phải <code>reverse</code> ở cuối và đừng quên viết nốt số nhớ còn lại.
               So sánh: dài hơn thì lớn hơn, dài bằng nhau so từng ký tự từ trái. Dấu hiệu chia hết: 3 và 9 xét tổng chữ số; 2, 5, 10 nhìn chữ số cuối; 4 nhìn hai chữ số cuối; 11 xét hiệu tổng chữ số ở vị trí lẻ và chẵn.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab23Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Việc làm:</span>
          <div class="laby-seg" id="lab23Modes" role="group" aria-label="Chọn nhân so sánh cộng trừ hay chia hết">
            <button type="button" data-mode="mul">Nhân số lớn × số nhỏ</button>
            <button type="button" data-mode="cmp">So sánh hai số lớn</button>
            <button type="button" data-mode="addsub">Cộng / trừ (nối Bài 12)</button>
            <button type="button" data-mode="div">Dấu hiệu chia hết</button>
          </div>
        </div>
        <div class="labx-params">
          <label for="lab23AInput">a =</label>
          <input type="text" class="labr-biginput" id="lab23AInput" value="123456789123456789" maxlength="24" inputmode="numeric" aria-label="Số lớn a (chuỗi chữ số)">
          <span id="lab23BWrap">
            <label for="lab23BInput">b =</label>
            <input type="text" class="labr-biginput" id="lab23BInput" value="987654321987654322" maxlength="24" inputmode="numeric" aria-label="Số lớn b (chuỗi chữ số)">
          </span>
          <span id="lab23KWrap">
            <label for="lab23KNum">× k =</label>
            <input type="number" id="lab23KNum" value="7" min="0" max="999" step="1" aria-label="Số nhỏ k">
          </span>
          <span id="lab23OpWrap" hidden>
            <span class="laby-seg" id="lab23OpSeg" role="group" aria-label="Chọn cộng hay trừ">
              <button type="button" data-op="add">a + b</button>
              <button type="button" data-op="sub">a − b</button>
            </span>
          </span>
          <span id="lab23DWrap" hidden>
            <span class="laby-param-label">Chia hết cho:</span>
            <span class="laby-seg" id="lab23DSeg" role="group" aria-label="Chọn số chia">
              <button type="button" data-d="2">2</button>
              <button type="button" data-d="3">3</button>
              <button type="button" data-d="4">4</button>
              <button type="button" data-d="5">5</button>
              <button type="button" data-d="9">9</button>
              <button type="button" data-d="10">10</button>
              <button type="button" data-d="11">11</button>
            </span>
          </span>
          <span class="labx-formula">chỉ chữ số 0-9, tối đa 24 chữ số cho vừa màn hình</span>
        </div>
        <div class="labx-zone">
          <div class="l15-arr-label" id="lab23ZoneLabel"></div>
          <div id="lab23Vars"></div>
          <div id="lab23Stage"></div>
          <div id="lab23Code"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab23PresetMul" type="button">↺ Mẫu bài giảng: 123456789123456789 × 7</button>
            <button class="l15-tool" id="lab23Preset999" type="button">Bẫy nhớ còn lại: 999 × 9</button>
            <button class="l15-tool" id="lab23PresetCmp" type="button">So sánh khác chữ số cuối</button>
            <button class="l15-tool" id="lab23PresetCmpLen" type="button">So sánh độ dài: 1000 và 999</button>
            <button class="l15-tool" id="lab23PresetAdd" type="button">Cộng: 999 + 1</button>
            <button class="l15-tool" id="lab23PresetSub" type="button">Trừ ra âm: 123 − 987</button>
            <button class="l15-tool" id="lab23PresetDiv9" type="button">987654321 chia hết cho 9?</button>
            <button class="l15-tool" id="lab23PresetDiv4" type="button">2468 chia hết cho 4?</button>
            <button class="l15-tool" id="lab23PresetDiv11" type="button">2728 chia hết cho 11?</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab23Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab23Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab23Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab23Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab23Info"></span>
        </div>
        <div class="labx-result" id="lab23Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Chạy <b>999 × 9</b> từng bước: bước cuối cùng khác các bước trước ở chỗ nào? Nếu quên vòng <code>while (nho &gt; 0)</code> và quên <code>reverse</code> thì kết quả sai thành gì?</li>
          <li>Ở <b>So sánh</b>, thử <code>a = 1000, b = 999</code> rồi <code>a = 12345, b = 12354</code>: máy quyết định ở bước độ dài hay phải so từng ký tự? Vì sao không đổi hai số sang <code>long long</code> rồi so cho nhanh?</li>
          <li>Ở <b>Dấu hiệu chia hết</b>, kiểm tra <code>987654321</code> với 9 rồi với 3: tổng chữ số là 45 — vì sao chia hết cho 9 thì chắc chắn chia hết cho 3, nhưng ngược lại chưa chắc?</li>
        </ol>
      </section>
    </div>`;
}

function lab23MulLines() {
  return [
    'string res;',
    'long long nho = 0;',
    "for (int i = (int)a.size() - 1; i >= 0; i--) {",
    "    long long t = (a[i] - '0') * k + nho;",
    "    res.push_back(char('0' + t % 10));",
    '    nho = t / 10;',
    '}',
    "while (nho > 0) { res.push_back(char('0' + nho % 10)); nho /= 10; }",
    'reverse(res.begin(), res.end());',
  ];
}
function lab23CmpLines() {
  return [
    '// bỏ số 0 ở đầu (nếu có) trước khi so sánh',
    'if (a.size() != b.size()) return a.size() > b.size();  // dài hơn thì lớn hơn',
    'for (int i = 0; i < (int)a.size(); i++)',
    '    if (a[i] != b[i]) return a[i] > b[i];  // khác nhau ở đâu, chữ số lớn hơn thắng',
    'return false;  // mọi ký tự bằng nhau: hai số bằng nhau',
  ];
}
function lab23DivLines() {
  if (lab23D === 3 || lab23D === 9) {
    return [
      'int tong = 0;',
      "for (char c : a) tong += c - '0';  // ký tự trừ '0' mới ra số",
      'cout << (tong % ' + lab23D + ' == 0);  // tổng chữ số chia hết cho ' + lab23D,
    ];
  }
  if (lab23D === 11) {
    return [
      'int le = 0, chan = 0;',
      'for (int i = (int)a.size() - 1, vt = 1; i >= 0; i--, vt++)  // đếm từ phải, đơn vị là vị trí 1',
      "    (vt % 2 ? le : chan) += a[i] - '0';",
      'cout << ((le - chan) % 11 == 0);  // hiệu chia hết cho 11',
    ];
  }
  if (lab23D === 4) {
    return [
      'int hai = stoi(a.substr(max(0, (int)a.size() - 2)));  // hai chữ số cuối',
      'cout << (hai % 4 == 0);',
    ];
  }
  if (lab23D === 2) return ["char cuoi = a.back();  // chữ số cuối", "cout << ((cuoi - '0') % 2 == 0);"];
  if (lab23D === 5) return ["char cuoi = a.back();", "cout << (cuoi == '0' || cuoi == '5');"];
  return ["char cuoi = a.back();", "cout << (cuoi == '0');"];
}
function lab23Run() {
  if (lab23Mode === 'mul') return lab23MulSteps(lab23A, lab23K);
  if (lab23Mode === 'cmp') return lab23CmpSteps(lab23A, lab23B);
  if (lab23Mode === 'addsub') return lab23Op === 'add' ? lab23AddSteps(lab23A, lab23B) : lab23SubSteps(lab23A, lab23B);
  return lab23DivSteps(lab23A, lab23D);
}
function lab23DigitsHtml(x, clsOf, labelOf) {
  return '<div class="labv-digits">' + x.split('').map((ch, i) =>
    '<span class="labv-digit' + (clsOf(i) ? ' ' + clsOf(i) : '') + '"><b>' + ch + '</b><small>' + labelOf(i) + '</small></span>').join('') + '</div>';
}
function lab23Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab23Modes', 'mode', lab23Mode);
  labzSegSync('lab23OpSeg', 'op', lab23Op);
  labzSegSync('lab23DSeg', 'd', lab23D);
  $('lab23BWrap').hidden = lab23Mode === 'mul' || lab23Mode === 'div';
  $('lab23KWrap').hidden = lab23Mode !== 'mul';
  $('lab23OpWrap').hidden = lab23Mode !== 'addsub';
  $('lab23DWrap').hidden = lab23Mode !== 'div';
  const run = lab23Run();
  const step = stepping ? run.steps[stepPos] : null;
  const bubble = $('lab23Bubble');
  const result = $('lab23Result');
  const lastStep = stepping && stepPos === run.steps.length - 1;
  const a = lab12Strip(lab23A);
  const b = lab12Strip(lab23B);

  if (lab23Mode === 'mul') {
    $('lab23ZoneLabel').innerHTML = 'Nhân từng chữ số <span class="l15-hint">— đi từ phải sang trái vì số nhớ chỉ chảy sang trái; ký tự chữ số trừ \'0\' mới ra giá trị số</span>';
    const x = run.x;
    if (lab23K === 0) {
      $('lab23Vars').innerHTML = labqVarsHtml([
        { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
        { type: 'long long', name: 'k', value: 0, cls: 'is-filled', tag: 'số nhỏ' },
        { type: 'string', name: 'res', value: stepping ? '"0"' : '?', cls: stepping ? 'is-current' : '', tag: 'kết quả' },
      ]);
      $('lab23Stage').innerHTML = lab23DigitsHtml(x, () => 'is-pending', (i) => 'a[' + i + ']');
      $('lab23Code').innerHTML = labqCodeHtml(lab23MulLines(), -1);
      if (stepping) {
        $('lab23Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
        bubble.innerHTML = 'Nhân với 0: mọi chữ số nhân 0 đều bằng 0 nên hàm trả về <code>"0"</code> ngay, không cần chạy vòng lặp nào. Đặt k khác 0 để xem nhân từng cột.';
        result.innerHTML = '<b>Kết quả:</b> ' + a + ' × 0 = <b>0</b>.';
      } else {
        $('lab23Info').textContent = 'Bước 0 / ' + run.steps.length;
        bubble.innerHTML = 'Nhiệm vụ: nhân số lớn <code>' + a + '</code> với <code>k = 0</code>. Theo em kết quả là bao nhiêu? Bấm <b>Chạy từng bước</b> hoặc <b>Hiện đáp án</b> để xem ngay.';
        result.innerHTML = LAB_STEP0_RESULT;
      }
      return;
    }
    const curI = stepping && step.type === 'col' && !step.extra ? x.length - 1 - step.pos : -1;
    const builtShown = stepping
      ? (step.type === 'reverse' || step.type === 'done' ? run.built : run.built.slice(0, step.pos + 1))
      : '';
    $('lab23Stage').innerHTML =
      '<div class="l15-arr-label">Số lớn a <span class="l15-hint">— ô cam đỏ là chữ số đang nhân</span></div>' +
      lab23DigitsHtml(x, (i) => {
        if (!stepping) return '';
        if (i === curI) return 'is-current';
        if (curI >= 0 && i > curI) return 'is-done';
        if (step.type === 'reverse' || step.type === 'done' || (step.type === 'col' && step.extra)) return 'is-done';
        return 'is-pending';
      }, (i) => 'a[' + i + ']') +
      '<div class="l15-arr-label">res đang xây <span class="l15-hint">— viết từ hàng đơn vị nên đang ngược thứ tự</span></div>' +
      (stepping
        ? '<div class="labv-digits">' + builtShown.split('').map((ch, i) =>
          '<span class="labv-digit' + (i === builtShown.length - 1 && step.type === 'col' ? ' is-current' : ' is-done') + '"><b>' + ch + '</b><small>' + (i === 0 ? 'đơn vị' : '') + '</small></span>').join('') + '</div>' +
          (step.type === 'reverse' || step.type === 'done'
            ? '<p class="labt-note">Sau <code>reverse</code>: <b>' + run.result + '</b> — đúng thứ tự đọc.</p>' : '')
        : '<div class="labv-chips"><span class="labv-empty">res rỗng — chưa viết chữ số nào</span></div>');
    $('lab23Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'i', value: stepping && step.type === 'col' && !step.extra ? curI : (stepping ? 'hết' : '?'), cls: stepping && step.type === 'col' ? 'is-current' : '', tag: 'đi từ phải sang trái' },
      { type: 'long long', name: "t = (a[i]-'0')*k+nho", value: stepping && step.type === 'col' ? step.sum : '?', cls: stepping && step.type === 'col' ? 'is-current' : '', tag: stepping && step.type === 'col' ? 'viết ' + step.digit : '' },
      { type: 'long long', name: 'nho', value: stepping && step.type === 'col' ? step.carryIn + ' → ' + step.carryOut : (stepping ? 0 : '?'), cls: stepping && step.type === 'col' && step.carryOut ? 'is-current' : 'is-filled', tag: 'nhớ sang cột trái' },
      { type: 'string', name: 'res (ngược)', value: stepping ? '"' + builtShown + '"' : '(rỗng)', cls: 'is-filled', tag: 'đảo lại ở cuối' },
    ]);
    const lineMap = { col: 3, reverse: 8, done: 8 };
    $('lab23Code').innerHTML = labqCodeHtml(lab23MulLines(), stepping ? (step.type === 'col' && step.extra ? 7 : lineMap[step.type]) : -1);
    if (stepping) {
      $('lab23Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'col' && !step.extra) {
        bubble.innerHTML = 'Chữ số <code>a[' + curI + '] = \'' + x[curI] + '\'</code> trừ <code>\'0\'</code> được số ' + step.da + '. Tính <code>t = ' + step.da + ' × ' + lab23K + (step.carryIn ? ' + nhớ ' + step.carryIn : '') + ' = ' + step.sum + '</code>: viết <b>' + step.digit + '</b> vào res, nhớ <b>' + step.carryOut + '</b> sang cột trái. Quên bước trừ <code>\'0\'</code> là lỗi hay gặp — ký tự \'7\' không phải số 7.';
      } else if (step.type === 'col' && step.extra) {
        bubble.innerHTML = 'Đã hết chữ số của a mà còn <code>nho = ' + step.carryIn + '</code>: vòng <code>while (nho &gt; 0)</code> viết nốt <b>' + step.digit + '</b>' + (step.carryOut ? ', vẫn còn nhớ ' + step.carryOut + ' viết tiếp.' : '.') + ' Quên bước này thì mất chữ số đầu tiên của kết quả — đúng bẫy của 999 × 9.';
      } else if (step.type === 'reverse') {
        bubble.innerHTML = 'Nhân xong, res đang là <code>"' + run.built + '"</code> — chữ số hàng đơn vị viết trước nên toàn bộ đang ngược. <code>reverse(res.begin(), res.end())</code> đảo lại thành <b>' + run.result + '</b>. Quên đảo ngược là lỗi số một của bài này.';
      } else {
        bubble.innerHTML = 'Kết quả: <code>' + a + ' × ' + lab23K + ' = ' + run.result + '</code>. Kiểm tra nhanh như bài giảng: lấy kết quả chia cho ' + lab23K + ' phải ra đúng số ban đầu. Vì sao tính từ phải sang trái? Vì số nhớ chỉ chảy sang trái, sang hàng lớn hơn.';
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> ' + a + ' × ' + lab23K + ' = <b>' + run.result + '</b>.'
        : 'res đang xây ngược: <code>"' + builtShown + '"</code> — đọc ngược lại là phần đuôi của đáp án.';
    } else {
      $('lab23Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: nhân số lớn <code>' + a + '</code> với số nhỏ <code>k = ' + lab23K + '</code> từng chữ số từ phải sang trái, mang theo số nhớ, viết ngược rồi đảo lại. Bấm <b>Chạy từng bước</b> để nhân từng cột, hoặc <b>Hiện đáp án</b> để xem tích ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  if (lab23Mode === 'cmp') {
    $('lab23ZoneLabel').innerHTML = 'So sánh hai số lớn <span class="l15-hint">— độ dài trước, từng ký tự từ trái sau</span>';
    const x = run.x;
    const y = run.y;
    const charStep = stepping && step.type === 'char' ? step : null;
    const clsOf = (str) => (i) => {
      if (!stepping) return '';
      if (step.type === 'done') {
        if (run.diffAt >= 0 && i === run.diffAt) return run.cmp === 0 ? 'is-match' : 'is-diff';
        if (run.diffAt >= 0 && i < run.diffAt) return 'is-match';
        return 'is-done';
      }
      if (charStep) {
        if (i === charStep.i) return charStep.c === 0 ? 'is-match' : 'is-diff';
        if (i < charStep.i) return 'is-match';
        return 'is-pending';
      }
      return 'is-pending';
    };
    $('lab23Stage').innerHTML =
      '<div class="l15-arr-label">a (sau khi bỏ số 0 ở đầu)</div>' + lab23DigitsHtml(x, clsOf(x), (i) => 'a[' + i + ']') +
      '<div class="l15-arr-label">b (sau khi bỏ số 0 ở đầu)</div>' + lab23DigitsHtml(y, clsOf(y), (i) => 'b[' + i + ']');
    $('lab23Vars').innerHTML = labqVarsHtml([
      { type: 'size_t', name: 'a.size()', value: stepping ? x.length : '?', cls: stepping && step.type === 'len' ? 'is-current' : (stepping ? 'is-filled' : ''), tag: 'số chữ số của a' },
      { type: 'size_t', name: 'b.size()', value: stepping ? y.length : '?', cls: stepping && step.type === 'len' ? 'is-current' : (stepping ? 'is-filled' : ''), tag: 'số chữ số của b' },
      { type: 'int', name: 'i', value: charStep ? charStep.i : (stepping && step.type === 'done' && run.diffAt >= 0 ? run.diffAt : '?'), cls: charStep ? 'is-current' : '', tag: 'vị trí đang so' },
      { type: 'kết luận', name: 'a ? b', value: stepping && step.type === 'done' ? (run.cmp > 0 ? 'a > b' : run.cmp < 0 ? 'a < b' : 'a = b') : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: '' },
    ]);
    const lineMap = { strip: 0, len: 1, char: 3, done: run.cmp === 0 ? 4 : (run.by === 'len' ? 1 : 3) };
    $('lab23Code').innerHTML = labqCodeHtml(lab23CmpLines(), stepping ? lineMap[step.type] : -1);
    const verdictText = run.cmp > 0 ? 'a &gt; b' : run.cmp < 0 ? 'a &lt; b' : 'a = b';
    if (stepping) {
      $('lab23Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'strip') {
        bubble.innerHTML = step.stripped
          ? 'Trước hết bỏ số 0 thừa ở đầu: a thành <code>"' + x + '"</code>, b thành <code>"' + y + '"</code>. Bài giảng giả thiết số không có 0 thừa ở đầu — có thì phải bỏ, không độ dài sẽ nói dối.'
          : 'Hai số đã không có số 0 thừa ở đầu: a = <code>"' + x + '"</code>, b = <code>"' + y + '"</code>. Giờ so độ dài trước.';
      } else if (step.type === 'len') {
        bubble.innerHTML = step.cmp !== 0
          ? 'a có ' + step.lx + ' chữ số, b có ' + step.ly + ' chữ số — <b>dài hơn thì lớn hơn</b>, quyết định ngay tại đây, không cần so từng ký tự. Số có nhiều chữ số hơn luôn lớn hơn vì chữ số đầu tiên của nó ở hàng cao hơn.'
          : 'Hai số dài bằng nhau (' + step.lx + ' chữ số) nên độ dài chưa quyết định được. Phải so từng ký tự từ trái sang phải.';
      } else if (step.type === 'char') {
        bubble.innerHTML = step.c === 0
          ? 'Vị trí ' + step.i + ': <code>a[' + step.i + '] = \'' + step.cx + '\'</code> bằng <code>b[' + step.i + '] = \'' + step.cy + '\'</code> — chưa quyết định, đi tiếp sang phải.'
          : 'Vị trí ' + step.i + ' là chỗ khác nhau đầu tiên: <code>\'' + step.cx + '\' ' + (step.c > 0 ? '&gt;' : '&lt;') + ' \'' + step.cy + '\'</code> nên ' + (step.c > 0 ? 'a lớn hơn b' : 'a nhỏ hơn b') + '. Các ký tự phía sau không còn quan trọng vì hàng này cao hơn mọi hàng sau cộng lại.';
      } else {
        bubble.innerHTML = 'Kết luận: <b>' + verdictText + '</b>' +
          (run.by === 'len' ? ' vì a có ' + x.length + ' chữ số, b có ' + y.length + ' chữ số — dài hơn thì lớn hơn.'
            : run.by === 'char' ? ' vì ở vị trí ' + run.diffAt + ', \'' + x[run.diffAt] + '\' ' + (run.cmp > 0 ? '&gt;' : '&lt;') + ' \'' + y[run.diffAt] + '\'.'
              : ' vì mọi ký tự đều bằng nhau.') +
          ' Cách so này chạy trên xâu nên số dài nghìn chữ số vẫn so được, không cần đổi sang long long (đổi là tràn).';
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> ' + a + ' ' + (run.cmp > 0 ? '&gt;' : run.cmp < 0 ? '&lt;' : '=') + ' ' + b + '.'
        : 'Đang so sánh — ô xanh là phần đã khớp, ô đỏ đô là chỗ khác nhau đầu tiên.';
    } else {
      $('lab23Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: so sánh hai số lớn <code>' + a + '</code> và <code>' + b + '</code> mà không đổi sang số. Theo em số nào lớn hơn, và máy quyết định bằng độ dài hay phải so từng ký tự? Bấm <b>Chạy từng bước</b> để xem, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  if (lab23Mode === 'addsub') {
    const isAdd = lab23Op === 'add';
    $('lab23ZoneLabel').innerHTML = (isAdd ? 'Cộng hai số lớn' : 'Trừ hai số lớn') + ' <span class="l15-hint">— nối tiếp Bài 12: từng cột từ phải sang trái' + (isAdd ? ', nhớ phần chục' : ', so sánh trước rồi mượn khi thiếu') + '</span>';
    if (isAdd) {
      const baseCols = Math.max(a.length, b.length);
      const colSteps = run.steps.filter((s) => s.type === 'col');
      const cols = stepping && stepPos >= baseCols ? colSteps.length : baseCols;
      const curPos = stepping && step.type === 'col' ? step.pos : -1;
      $('lab23Vars').innerHTML = labqVarsHtml([
        { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
        { type: 'string', name: 'b', value: b, cls: 'is-filled', tag: b.length + ' chữ số' },
        { type: 'int', name: 'nho', value: stepping && step.type === 'col' ? step.carryIn + ' → ' + step.carryOut : '0/1', cls: stepping && step.type === 'col' && step.carryOut ? 'is-current' : 'is-filled', tag: 'nhớ sang cột trái' },
        { type: 'string', name: 'res (ngược)', value: stepping ? run.built.slice(0, Math.min(stepPos + 1, colSteps.length)) : '(rỗng)', cls: 'is-filled', tag: 'xây từ phải sang trái' },
      ]);
      $('lab23Stage').innerHTML = lab12ColsHtml({
        cols, stepping: stepping && step.type === 'col', curPos, op: '+',
        carryAt: (p) => (stepping && step.type === 'col' && p <= curPos && p < colSteps.length ? colSteps[p].carryIn : null),
        aAt: (p) => (p < a.length ? a[a.length - 1 - p] : ''),
        bAt: (p) => (p < b.length ? b[b.length - 1 - p] : ''),
        rAt: (p) => (stepping && p <= curPos ? colSteps[p].digit : '?'),
      });
      $('lab23Code').innerHTML = labqCodeHtml(lab12AddLines(), !stepping ? -1 : (step.type === 'done' ? 8 : (step.extra ? 1 : 5)));
      if (stepping) {
        $('lab23Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
        if (step.type === 'col') {
          const colName = step.pos === 0 ? 'hàng đơn vị' : step.pos === 1 ? 'hàng chục' : step.pos === 2 ? 'hàng trăm' : 'cột thứ ' + (step.pos + 1) + ' từ phải';
          bubble.innerHTML = step.extra
            ? 'Hết chữ số ở cả hai số mà còn <code>nho = ' + step.carryIn + '</code>: điều kiện <code>|| nho</code> giữ vòng lặp chạy thêm một vòng, viết <b>' + step.digit + '</b> ở cột mới — quên là sai ngay với 999 + 1.'
            : 'Cộng ' + colName + ': <code>' + step.da + ' + ' + step.db + (step.carryIn ? ' + nhớ ' + step.carryIn : '') + ' = ' + step.sum + '</code>' +
              (step.aDone || step.bDone ? ' (số ngắn hơn hết chữ số nên coi như 0)' : '') +
              ' → viết <b>' + step.digit + '</b>' + (step.carryOut ? ', nhớ 1 sang trái.' : ', không nhớ.');
        } else {
          bubble.innerHTML = 'Đảo ngược chuỗi xây ngược <code>"' + run.built + '"</code> được <b>' + run.result + '</b>. Cộng số lớn chính là cộng tay từng cột — số nhớ chỉ chảy sang trái nên phải đi từ phải sang.';
        }
        result.innerHTML = lastStep
          ? '<b>Kết quả:</b> ' + a + ' + ' + b + ' = <b>' + run.result + '</b>.'
          : 'Chuỗi đang xây ngược: <code>"' + run.built.slice(0, Math.min(stepPos + 1, colSteps.length)) + '"</code>.';
      } else {
        $('lab23Info').textContent = 'Bước 0 / ' + run.steps.length;
        bubble.innerHTML = 'Nhiệm vụ: cộng <code>' + a + ' + ' + b + '</code> từng cột từ phải sang trái như Bài 12. Bấm <b>Chạy từng bước</b> để cộng từng cột, hoặc <b>Hiện đáp án</b> để xem tổng ngay.';
        result.innerHTML = LAB_STEP0_RESULT;
      }
      return;
    }
    /* trừ */
    const colSteps = run.steps.filter((s) => s.type === 'col');
    const isCompare = stepping && step.type === 'compare';
    const curPos = stepping && step.type === 'col' ? step.pos : -1;
    const showBig = stepping && !isCompare;
    const topNum = showBig ? run.big : a;
    const botNum = showBig ? run.small : b;
    $('lab23Vars').innerHTML = labqVarsHtml([
      { type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' },
      { type: 'string', name: 'b', value: b, cls: 'is-filled', tag: b.length + ' chữ số' },
      { type: 'int', name: 'muon', value: stepping && step.type === 'col' ? step.borrowIn + ' → ' + step.borrowOut : '0/1', cls: stepping && step.type === 'col' && step.borrowOut ? 'is-current' : 'is-filled', tag: 'mượn 1 = 10 đơn vị' },
      { type: 'string', name: 'res (ngược)', value: stepping && step.type !== 'compare' ? run.built.slice(0, step.type === 'col' ? step.pos + 1 : colSteps.length) : '(rỗng)', cls: 'is-filled', tag: 'xây từ phải sang trái' },
    ]);
    $('lab23Stage').innerHTML = lab12ColsHtml({
      cols: colSteps.length, stepping: stepping && step.type === 'col', curPos, op: '−',
      resultSign: run.neg && lastStep ? '−' : '',
      carryAt: (p) => (stepping && step.type === 'col' && p <= curPos && p < colSteps.length ? colSteps[p].borrowIn : null),
      aAt: (p) => (p < topNum.length ? topNum[topNum.length - 1 - p] : ''),
      bAt: (p) => (p < botNum.length ? botNum[botNum.length - 1 - p] : ''),
      rAt: (p) => (stepping && showBig && (step.type === 'done' || p <= curPos) ? colSteps[p].digit : '?'),
    });
    $('lab23Code').innerHTML = labqCodeHtml(lab12SubLines(), !stepping ? -1 : (isCompare ? 0 : 4));
    if (stepping) {
      $('lab23Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (isCompare) {
        bubble.innerHTML = '<b>So sánh trước khi trừ</b> (dùng đúng cách ở chế độ So sánh): ' +
          (a.length !== b.length
            ? 'a có ' + a.length + ' chữ số, b có ' + b.length + ' chữ số — dài hơn thì lớn hơn.'
            : 'hai số dài bằng nhau nên so từng ký tự từ trái.') +
          ' Kết luận: ' + (step.cmp === 0 ? '<code>a = b</code>, hiệu bằng 0.' : run.neg
            ? '<code>a &lt; b</code> nên kết quả âm: đổi vai tính <code>' + run.big + ' − ' + run.small + '</code> rồi thêm dấu trừ. Trừ thẳng sẽ mượn mãi không hết.'
            : '<code>a ≥ b</code>, trừ thẳng từng cột được.');
        result.innerHTML = 'Đã so sánh: ' + (step.cmp === 0 ? 'a = b' : run.neg ? 'a &lt; b (kết quả âm)' : 'a ≥ b') + '.';
      } else if (step.type === 'col') {
        const colName = step.pos === 0 ? 'hàng đơn vị' : step.pos === 1 ? 'hàng chục' : step.pos === 2 ? 'hàng trăm' : 'cột thứ ' + (step.pos + 1) + ' từ phải';
        const eff = step.da - step.borrowIn;
        bubble.innerHTML = 'Trừ ' + colName + ': <code>' + step.da + (step.borrowIn ? ' − mượn ' + step.borrowIn : '') + ' − ' + step.db + '</code>' +
          (step.borrowOut
            ? ' không đủ trừ nên <b>mượn 1</b> từ cột trái: <code>(' + eff + ' + 10) − ' + step.db + ' = ' + step.digit + '</code>, ghi mượn 1 cho cột sau.'
            : ' = <b>' + step.digit + '</b>, không phải mượn.') +
          (step.bDone ? ' Số trừ hết chữ số ở cột này nên coi như 0.' : '');
        result.innerHTML = 'Chuỗi đang xây ngược: <code>"' + run.built.slice(0, step.pos + 1) + '"</code>.';
      } else {
        bubble.innerHTML = 'Đảo ngược <code>"' + run.built + '"</code>, bỏ số 0 ở đầu' + (run.neg ? ', thêm dấu trừ vì a &lt; b' : '') + ' được <b>' + run.result + '</b>. Trừ số lớn nối tiếp Bài 12: so sánh trước, trừ số lớn trừ số bé, mượn 1 khi thiếu.';
        result.innerHTML = '<b>Kết quả:</b> ' + a + ' − ' + b + ' = <b>' + run.result + '</b>.';
      }
    } else {
      $('lab23Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: trừ <code>' + a + ' − ' + b + '</code>. Máy phải so sánh hai số trước để biết trừ thẳng hay đổi vai thêm dấu trừ. Bấm <b>Chạy từng bước</b> để xem so sánh và mượn từng cột, hoặc <b>Hiện đáp án</b> để xem hiệu ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  /* --- dấu hiệu chia hết --- */
  const d = lab23D;
  const x = run.x;
  $('lab23ZoneLabel').innerHTML = 'Xét ' + a + ' chia hết cho ' + d + ' <span class="l15-hint">— ' +
    (d === 3 || d === 9 ? 'cộng các chữ số lại mà xét' : d === 4 ? 'chỉ nhìn hai chữ số cuối' : d === 11 ? 'hiệu tổng chữ số vị trí lẻ và chẵn (đếm từ phải)' : 'chỉ nhìn chữ số cuối') + '</span>';
  const clsOf = (i) => {
    if (!stepping) return '';
    if (step.type === 'last') return i === x.length - 1 ? 'is-current' : 'is-done';
    if (step.type === 'last2') return i >= x.length - 2 ? 'is-current' : 'is-done';
    if (step.type === 'sumdigit') return i === step.i ? 'is-current' : (i < step.i ? 'is-done' : 'is-pending');
    if (step.type === 'alt') {
      const posFromRight = x.length - i;
      if (posFromRight === step.pos) return 'is-current';
      if (posFromRight < step.pos) return 'is-done';
      return 'is-pending';
    }
    return run.divisible ? 'is-match' : 'is-done';
  };
  const labelOf = (i) => {
    if (d === 11) return 'vt ' + (x.length - i);
    if (d === 4) return i >= x.length - 2 ? '2 cuối' : '';
    if (d === 2 || d === 5 || d === 10) return i === x.length - 1 ? 'cuối' : '';
    return 'a[' + i + ']';
  };
  $('lab23Stage').innerHTML = lab23DigitsHtml(x, clsOf, labelOf);
  const vars = [{ type: 'string', name: 'a', value: a, cls: 'is-filled', tag: a.length + ' chữ số' }];
  if (d === 3 || d === 9) {
    vars.push({ type: 'int', name: 'tong', value: stepping && step.type === 'sumdigit' ? step.sum : (stepping ? run.detail.sum : '?'), cls: stepping ? 'is-current' : '', tag: 'tổng chữ số' });
    vars.push({ type: 'int', name: 'tong % ' + d, value: stepping && step.type === 'done' ? run.detail.sum % d : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: 'bằng 0 thì chia hết' });
  } else if (d === 11) {
    vars.push({ type: 'int', name: 'le', value: stepping && step.type === 'alt' ? step.le : (stepping ? run.detail.le : '?'), cls: stepping ? 'is-current' : '', tag: 'tổng vị trí lẻ' });
    vars.push({ type: 'int', name: 'chan', value: stepping && step.type === 'alt' ? step.chan : (stepping ? run.detail.chan : '?'), cls: stepping ? 'is-filled' : '', tag: 'tổng vị trí chẵn' });
    vars.push({ type: 'int', name: 'le − chan', value: stepping && step.type === 'alt' ? step.diff : (stepping ? run.detail.diff : '?'), cls: stepping ? 'is-current' : '', tag: 'chia hết 11?' });
  } else if (d === 4) {
    vars.push({ type: 'int', name: 'hai', value: stepping ? run.detail.last2 : '?', cls: stepping ? 'is-current' : '', tag: 'hai chữ số cuối' });
    vars.push({ type: 'int', name: 'hai % 4', value: stepping ? run.detail.last2 % 4 : '?', cls: stepping ? 'is-filled' : '', tag: 'bằng 0 thì chia hết' });
  } else {
    vars.push({ type: 'char', name: 'cuoi', value: stepping ? "'" + x[x.length - 1] + "'" : '?', cls: stepping ? 'is-current' : '', tag: 'chữ số cuối' });
  }
  vars.push({ type: 'kiểm lại', name: 'a % ' + d, value: stepping && step.type === 'done' ? run.rem : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: 'phép chia thật' });
  $('lab23Vars').innerHTML = labqVarsHtml(vars);
  $('lab23Code').innerHTML = labqCodeHtml(lab23DivLines(), stepping ? (step.type === 'done' ? lab23DivLines().length - 1 : (d === 11 ? 2 : 1)) : -1);
  if (stepping) {
    $('lab23Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'last') {
      bubble.innerHTML = 'Chỉ cần nhìn chữ số cuối: <code>' + step.last + '</code>. ' +
        (d === 2 ? 'Số chẵn thì chia hết cho 2: ' + step.last + (step.last % 2 === 0 ? ' là số chẵn.' : ' là số lẻ.')
          : d === 5 ? 'Tận cùng 0 hoặc 5 thì chia hết cho 5: chữ số cuối là ' + step.last + '.'
            : 'Tận cùng 0 thì chia hết cho 10: chữ số cuối là ' + step.last + '.') +
        ' Các chữ số phía trước nhân với 10, 100... đều chia hết cho ' + d + ' nên không ảnh hưởng.';
    } else if (step.type === 'last2') {
      bubble.innerHTML = 'Hai chữ số cuối là <code>' + step.last2 + '</code>: <code>' + step.last2 + ' % 4 = ' + step.rem + '</code> nên số ' + (step.rem === 0 ? '<b>chia hết</b>' : '<b>không chia hết</b>') + ' cho 4. Phần phía trước nhân với 100 — mà 100 chia hết cho 4 — nên chỉ hai chữ số cuối quyết định. Bài giảng: 2468 có hai chữ số cuối 68 = 4 × 17.';
    } else if (step.type === 'sumdigit') {
      bubble.innerHTML = 'Cộng chữ số <code>\'' + x[step.i] + '\'</code> (trừ \'0\' được ' + step.digit + '): tổng đang là <b>' + step.sum + '</b>.' +
        (step.i === x.length - 1 ? ' Đã cộng hết mọi chữ số.' : ' Tiếp tục sang chữ số sau.');
    } else if (step.type === 'alt') {
      bubble.innerHTML = 'Chữ số ở vị trí ' + step.pos + ' từ phải (hàng ' + (step.pos === 1 ? 'đơn vị' : step.pos === 2 ? 'chục' : step.pos === 3 ? 'trăm' : 'thứ ' + step.pos) + ') là <code>' + step.digit + '</code> — vị trí ' + (step.pos % 2 === 1 ? '<b>lẻ</b> nên cộng vào le' : '<b>chẵn</b> nên cộng vào chan') + ': le = ' + step.le + ', chan = ' + step.chan + ', hiệu le − chan = ' + step.diff + '.';
    } else {
      const why = d === 3 || d === 9
        ? 'tổng các chữ số là ' + run.detail.sum + ', ' + run.detail.sum + ' % ' + d + ' = ' + (run.detail.sum % d)
        : d === 11
          ? 'hiệu le − chan = ' + run.detail.le + ' − ' + run.detail.chan + ' = ' + run.detail.diff + ', ' + run.detail.diff + ' % 11 = ' + (((run.detail.diff % 11) + 11) % 11)
          : d === 4
            ? 'hai chữ số cuối ' + run.detail.last2 + ' % 4 = ' + (run.detail.last2 % 4)
            : 'chữ số cuối là ' + run.detail.last;
      bubble.innerHTML = 'Kết luận: ' + a + ' <b>' + (run.divisible ? 'chia hết' : 'không chia hết') + '</b> cho ' + d + ' vì ' + why + '. Kiểm lại bằng phép chia thật từng chữ số: <code>' + a + ' % ' + d + ' = ' + run.rem + '</code> — khớp với dấu hiệu.';
    }
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> ' + a + (run.divisible ? ' chia hết' : ' không chia hết') + ' cho ' + d + ' (dư ' + run.rem + ').'
      : 'Đang xét dấu hiệu — ô cam đỏ là chữ số đang xét.';
  } else {
    $('lab23Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: xét xem <code>' + a + '</code> có chia hết cho ' + d + ' không mà không thực hiện phép chia dài. Theo em, dấu hiệu nào quyết định? Bấm <b>Chạy từng bước</b> để Thầy xét từng chữ số, hoặc <b>Hiện đáp án</b> để xem kết luận ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab23Changed(sync) {
  if (sync) lab23SyncInputs();
  if (lab23Stepper) lab23Stepper.reset();
  lab23Render();
}
function lab23SyncInputs() {
  $('lab23AInput').value = lab23A;
  $('lab23BInput').value = lab23B;
  $('lab23KNum').value = lab23K;
}
function lab23Destroy() {
  if (lab23Stepper) { lab23Stepper.destroy(); lab23Stepper = null; }
}
function lab23Init() {
  if (!$('lab23Stage')) return;
  lab23Destroy();
  lab23Stepper = makeLabStepper({
    btn: $('lab23Step'), backBtn: $('lab23Back'), resetBtn: $('lab23Reset'), revealBtn: $('lab23Reveal'),
    total: () => lab23Run().steps.length,
    onStep: (i) => lab23Render(i),
    onReset: () => lab23Render(),
  });
  document.querySelectorAll('#lab23Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab23Mode = b.dataset.mode; lab23Changed(false); });
  });
  document.querySelectorAll('#lab23OpSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab23Op = b.dataset.op; lab23Changed(false); });
  });
  document.querySelectorAll('#lab23DSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab23D = parseInt(b.dataset.d, 10); lab23Changed(false); });
  });
  const bindBig = (input, get, set) => {
    input.addEventListener('input', () => {
      const v = input.value.replace(/[^0-9]/g, '').slice(0, 24);
      if (v !== input.value) input.value = v;
      if (!v) return; /* rỗng tạm thời: giữ số cũ */
      set(lab12Strip(v));
    });
    input.addEventListener('change', () => { input.value = get(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  };
  bindBig($('lab23AInput'), () => lab23A, (v) => { lab23A = v; lab23Changed(false); });
  bindBig($('lab23BInput'), () => lab23B, (v) => { lab23B = v; lab23Changed(false); });
  bindLabNum($('lab23KNum'), { min: 0, max: 999, get: () => lab23K, set: (v) => { lab23K = v; lab23Changed(false); } });
  const setLab23 = (mode, a, b, extra) => {
    lab23Mode = mode;
    lab23A = a;
    if (b !== undefined) lab23B = b;
    if (extra) Object.assign(extra, {});
    if (extra && extra.k !== undefined) lab23K = extra.k;
    if (extra && extra.op !== undefined) lab23Op = extra.op;
    if (extra && extra.d !== undefined) lab23D = extra.d;
    lab23Changed(true);
  };
  $('lab23PresetMul').addEventListener('click', () => setLab23('mul', '123456789123456789', undefined, { k: 7 }));
  $('lab23Preset999').addEventListener('click', () => setLab23('mul', '999', undefined, { k: 9 }));
  $('lab23PresetCmp').addEventListener('click', () => setLab23('cmp', '987654321987654321', '987654321987654322'));
  $('lab23PresetCmpLen').addEventListener('click', () => setLab23('cmp', '1000', '999'));
  $('lab23PresetAdd').addEventListener('click', () => setLab23('addsub', '999', '1', { op: 'add' }));
  $('lab23PresetSub').addEventListener('click', () => setLab23('addsub', '123', '987', { op: 'sub' }));
  $('lab23PresetDiv9').addEventListener('click', () => setLab23('div', '987654321', undefined, { d: 9 }));
  $('lab23PresetDiv4').addEventListener('click', () => setLab23('div', '2468', undefined, { d: 4 }));
  $('lab23PresetDiv11').addEventListener('click', () => setLab23('div', '2728', undefined, { d: 11 }));
  lab23SyncInputs();
  lab23Render();
}

/* ================= Bài 28: DP nâng cao — Kadane và LCS ================= */
let lab28Mode = 'kadane';
let lab28Arr = [-2, 1, -3, 4, -1, 2, 1, -5, 4];
let lab28S = 'abcde';
let lab28T = 'ace';
let lab28Stepper = null;

function lab28LabHtml() {
  return `
    <div id="sec-lab28">
      <h3>Thử thay đổi tham số</h3>
      <p>Sửa mảng hoặc hai chuỗi rồi chạy từng bước để xem Kadane giữ đoạn tốt nhất kết thúc tại mỗi vị trí và bảng DP của LCS điền từng ô rồi truy vết dãy chung ra sao, hoặc bấm Hiện đáp án để xem kết quả ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm DP nâng cao Kadane và LCS">
        <div class="l15-lab-top">
          <div class="l15-badge">28</div>
          <div>
            <h4>Kadane tìm đoạn lãi nhất, LCS so hai bản nháp</h4>
            <p>Kadane tìm dãy con liên tục có tổng lớn nhất: <code>cur = max(a[i], cur + a[i])</code> — hoặc bắt đầu đoạn mới tại <code>a[i]</code>, hoặc nối tiếp đoạn cũ; <code>best = max(best, cur)</code> giữ kỷ lục.
               Mảng toàn số âm thì đáp án là số âm lớn nhất — khởi tạo <code>best = 0</code> sẽ trả lời sai thành 0.
               LCS là dãy con chung dài nhất của hai chuỗi (không cần liên tục): <code>dp[i][j]</code> là LCS của i ký tự đầu chuỗi s và j ký tự đầu chuỗi t — ký tự giống nhau thì <code>dp[i-1][j-1] + 1</code>, khác nhau lấy <code>max</code> của ô trên và ô trái. Nhớ: bảng dp đánh số từ 1 còn chuỗi C++ từ 0 nên phải dùng <code>s[i-1]</code>, <code>t[j-1]</code>.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab28Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Bài toán:</span>
          <div class="laby-seg" id="lab28Modes" role="group" aria-label="Chọn Kadane hay LCS">
            <button type="button" data-mode="kadane">Kadane: tổng đoạn lớn nhất</button>
            <button type="button" data-mode="lcs">LCS: dãy con chung dài nhất</button>
          </div>
        </div>
        <div class="labx-params" id="lab28LcsParams" hidden>
          <label for="lab28SInput">s =</label>
          <input type="text" class="labt-text labt-text-sm" id="lab28SInput" value="abcde" maxlength="7" aria-label="Chuỗi s">
          <label for="lab28TInput">t =</label>
          <input type="text" class="labt-text labt-text-sm" id="lab28TInput" value="ace" maxlength="7" aria-label="Chuỗi t">
          <span class="labx-formula">chữ cái và chữ số, tối đa 7 ký tự mỗi chuỗi cho vừa bảng</span>
        </div>
        <div class="labx-zone">
          <div id="lab28ArrWrap">
            <div class="l15-arr-label">Mảng a <span class="l15-hint">— sửa từng ô, thêm/bớt phần tử tùy ý</span></div>
            <div class="l15-arr" id="lab28Arr"></div>
            <div class="l15-arr-tools">
              <button class="l15-tool" id="lab28Add" type="button">+ Thêm phần tử</button>
              <button class="l15-tool" id="lab28Random" type="button">🎲 Mảng ngẫu nhiên</button>
            </div>
          </div>
          <div class="l15-arr-label" id="lab28ZoneLabel"></div>
          <div id="lab28Vars"></div>
          <div id="lab28Stage"></div>
          <div id="lab28Code"></div>
          <div class="l15-arr-tools" id="lab28KadaneTools">
            <button class="l15-tool" id="lab28PresetKadane" type="button">↺ Mẫu bài giảng: [-2, 1, -3, 4, -1, 2, 1, -5, 4]</button>
            <button class="l15-tool" id="lab28PresetNeg" type="button">Bẫy toàn âm: [-2, -3, -1]</button>
            <button class="l15-tool" id="lab28PresetPos" type="button">Toàn dương: [1, 2, 3, 4]</button>
            <button class="l15-tool" id="lab28PresetTwo" type="button">Hai đỉnh: [5, -9, 5]</button>
          </div>
          <div class="l15-arr-tools" id="lab28LcsTools" hidden>
            <button class="l15-tool" id="lab28PresetLcs" type="button">↺ Mẫu bài giảng: abcde / ace</button>
            <button class="l15-tool" id="lab28PresetAgg" type="button">Câu trắc nghiệm: AGGTAB / GXTXAYB</button>
            <button class="l15-tool" id="lab28PresetNone" type="button">Không có ký tự chung: abc / def</button>
            <button class="l15-tool" id="lab28PresetRep" type="button">Ký tự lặp: aaaa / aa</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab28Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab28Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab28Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab28Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab28Info"></span>
        </div>
        <div class="labx-result" id="lab28Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>Ở <b>Kadane</b>, chạy mẫu bài giảng: tại <code>i = 3</code> (a[3] = 4) vì sao máy bỏ đoạn cũ bắt đầu đoạn mới? Đoạn tối ưu [4, -1, 2, 1] được chốt ở bước nào?</li>
          <li>Bấm <b>Bẫy toàn âm</b>: đáp án là bao nhiêu và vì sao khởi tạo <code>best = 0</code> lại sai? Sửa một phần tử thành số dương nhỏ — đoạn tối ưu đổi thế nào?</li>
          <li>Ở <b>LCS</b> với <code>abcde / ace</code>: ô <code>dp[3][2]</code> lấy từ ô chéo cộng 1, ô <code>dp[2][2]</code> lấy max trên/trái — vì sao hai ô khác nhau? Truy vết cho ra dãy chung nào, và vì sao dãy con không cần liên tục?</li>
        </ol>
      </section>
    </div>`;
}

function lab28KadaneLines() {
  return [
    'long long cur = a[0], best = a[0];  // không khởi tạo best = 0!',
    'for (int i = 1; i < n; i++) {',
    '    cur = max(a[i], cur + a[i]);  // bắt đầu mới hay nối tiếp',
    '    best = max(best, cur);',
    '}',
  ];
}
function lab28LcsLines() {
  return [
    'vector<vector<int>> dp(n + 1, vector<int>(m + 1, 0));',
    'for (int i = 1; i <= n; i++)',
    '    for (int j = 1; j <= m; j++)',
    '        if (s[i - 1] == t[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;',
    '        else dp[i][j] = max(dp[i - 1][j], dp[i][j - 1]);',
    "cout << dp[n][m] << '\\n';",
  ];
}
function lab28Run() {
  return lab28Mode === 'kadane' ? lab28KadaneSteps(lab28Arr) : lab28LcsSteps(lab28S, lab28T);
}
function lab28RenderCells(stepPos, keep) {
  /* Như lab14: ô mảng sửa được cả khi đang chạy, gõ là về bước 0. */
  labvNumCells($('lab28Arr'), lab28Arr, {
    keep: !!keep, min: -99, max: 99, minLen: 1, disabled: false,
    labelOf: (i) => 'a[' + i + ']',
    cellCls: () => '', tagOf: () => '',
    onInput: () => { if (lab28Stepper) lab28Stepper.reset(); lab28Render(undefined, { keep: true }); },
    onChange: () => { if (lab28Stepper) lab28Stepper.reset(); lab28Render(); },
  });
}
function lab28KadaneStageHtml(run, step, stepping) {
  const a = lab28Arr;
  let html = '<div class="labt-cells">';
  a.forEach((v, i) => {
    let cls = 'labv-kcell';
    let tag = '';
    if (stepping) {
      const inCur = i >= step.curL && i <= step.i;
      const inBest = i >= step.bestL && i <= step.bestR;
      if (step.type === 'done') {
        if (inBest) { cls += ' is-final'; tag = 'đoạn tối ưu'; }
      } else {
        if (inCur) cls += ' is-curseg';
        if (inBest) cls += ' is-bestseg';
        if (i === step.i) { cls += ' is-i'; tag = 'a[i] đang xét'; }
        else if (i === step.curL && step.i > step.curL) tag = 'đầu đoạn cur';
        if (step.bestChanged && inBest && i === step.bestR) tag = 'kỷ lục mới';
      }
    }
    html += '<span class="' + cls + '"><small>a[' + i + ']</small><b>' + v + '</b><span class="labv-ktag">' + tag + '</span></span>';
  });
  html += '</div>';
  html += '<div class="labx-legend">' +
    '<span><i class="labx-sw" style="background:rgba(206,79,47,.25);border-color:#ce4f2f"></i> đoạn cur (kết thúc tại i)</span>' +
    '<span><i class="labx-sw" style="box-shadow:inset 0 0 0 2.5px #1a4c59"></i> đoạn kỷ lục best</span>' +
    '<span><i class="labx-sw labx-sw-p"></i> đoạn tối ưu cuối cùng</span></div>';
  return html;
}
function lab28LcsStageHtml(run, step, stepping, stepPos) {
  const s = lab28S;
  const t = lab28T;
  const n = s.length;
  const m = t.length;
  /* Đếm số ô đã điền tới bước hiện tại và các ô truy vết đã đi qua. */
  let filled = 0;
  const traceCells = [];
  let curTrace = null;
  if (stepping) {
    for (let k = 0; k <= stepPos; k++) {
      const st = run.steps[k];
      if (st.type === 'fill') filled++;
      if (st.type === 'take' || st.type === 'up' || st.type === 'left') {
        traceCells.push([st.i, st.j]);
        curTrace = st;
      }
    }
  }
  const fillOrder = [];
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) fillOrder.push([i, j]);
  const isFilled = (i, j) => {
    if (!stepping) return false;
    if (i === 0 || j === 0) return true; /* bước init đã chạy khi stepping */
    const idx = fillOrder.findIndex((p) => p[0] === i && p[1] === j);
    return idx < filled;
  };
  const inTrace = (i, j) => traceCells.some((p) => p[0] === i && p[1] === j);
  const isTake = (i, j) => run.path.some((p) => p[0] === i && p[1] === j) && inTrace(i, j);
  const takenChars = [];
  if (stepping) {
    for (let k = 0; k <= stepPos; k++) {
      if (run.steps[k].type === 'take') takenChars.push(run.steps[k].ch);
    }
  }
  let html = '<div class="l15-arr-label">Chuỗi s (hàng) và t (cột) <span class="l15-hint">— ô xanh là ký tự đã lấy vào dãy chung khi truy vết</span></div>';
  html += '<div class="labv-digits">' + s.split('').map((ch, i) => {
    const taken = stepping && run.path.some((p) => p[0] === i + 1) && inTrace(i + 1, run.path.find((p) => p[0] === i + 1)[1]);
    const cur = stepping && step && (step.type === 'fill' || step.type === 'take') && step.i === i + 1;
    return '<span class="labv-digit' + (taken ? ' is-take' : cur ? ' is-current' : '') + '"><b>' + esc(ch) + '</b><small>s[' + i + ']</small></span>';
  }).join('') + '</div>';
  html += '<div class="labv-digits">' + t.split('').map((ch, j) => {
    const taken = stepping && run.path.some((p) => p[1] === j + 1) && inTrace(run.path.find((p) => p[1] === j + 1)[0], j + 1);
    const cur = stepping && step && (step.type === 'fill' || step.type === 'take') && step.j === j + 1;
    return '<span class="labv-digit' + (taken ? ' is-take' : cur ? ' is-current' : '') + '"><b>' + esc(ch) + '</b><small>t[' + j + ']</small></span>';
  }).join('') + '</div>';
  html += '<div class="labw-table-wrap"><table class="labw-table"><thead><tr><th>dp</th><th>∅</th>' +
    t.split('').map((ch) => '<th>' + esc(ch) + '</th>').join('') + '</tr></thead><tbody>';
  for (let i = 0; i <= n; i++) {
    html += '<tr><th>' + (i === 0 ? '∅' : esc(s[i - 1])) + '</th>';
    for (let j = 0; j <= m; j++) {
      let cls = '';
      const filledCell = isFilled(i, j);
      if (!filledCell) cls = 'is-pending';
      if (stepping && step && step.type === 'fill') {
        if (i === step.i && j === step.j) cls = 'is-current';
        else if (step.src === 'diag' && i === step.i - 1 && j === step.j - 1) cls = 'is-src';
        else if (step.src !== 'diag' && ((i === step.i - 1 && j === step.j) || (i === step.i && j === step.j - 1))) cls = 'is-src';
      }
      if (inTrace(i, j)) cls = isTake(i, j) ? 'is-trace' : (cls === 'is-current' ? 'is-current' : 'is-src');
      if (curTrace && curTrace.i === i && curTrace.j === j) cls = (cls ? cls + ' ' : '') + 'is-current';
      if (stepping && step && step.type === 'done' && i === n && j === m) cls = 'is-final' + (inTrace(i, j) ? ' is-trace' : '');
      html += '<td class="' + cls + '">' + (filledCell ? run.dp[i][j] : '?') + '</td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  if (stepping && takenChars.length) {
    html += '<p class="labt-note">Truy vết đã lấy (đi ngược nên đang ngược): <b>' + esc(takenChars.join('')) + '</b> → đảo lại: <b>' + esc(takenChars.slice().reverse().join('')) + '</b></p>';
  }
  return html;
}
function lab28Render(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab28Modes', 'mode', lab28Mode);
  $('lab28ArrWrap').hidden = lab28Mode !== 'kadane';
  $('lab28LcsParams').hidden = lab28Mode !== 'lcs';
  $('lab28KadaneTools').hidden = lab28Mode !== 'kadane';
  $('lab28LcsTools').hidden = lab28Mode !== 'lcs';
  if (lab28Mode === 'kadane') lab28RenderCells(stepPos, !!(opts && opts.keep));
  const run = lab28Run();
  const step = stepping ? run.steps[stepPos] : null;
  const bubble = $('lab28Bubble');
  const result = $('lab28Result');
  const lastStep = stepping && stepPos === run.steps.length - 1;

  if (lab28Mode === 'kadane') {
    $('lab28ZoneLabel').innerHTML = 'Kadane chạy trên mảng <span class="l15-hint">— cur là tổng tốt nhất của đoạn kết thúc tại i, best là kỷ lục</span>';
    $('lab28Stage').innerHTML = lab28KadaneStageHtml(run, step, stepping);
    $('lab28Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'i', value: stepping ? step.i : '?', cls: stepping ? 'is-current' : '', tag: 'vị trí đang xét' },
      { type: 'long long', name: 'cur', value: stepping ? step.cur : '?', cls: stepping ? 'is-current' : '', tag: stepping ? 'đoạn [' + step.curL + '..' + step.i + ']' : 'tổng đoạn kết thúc tại i' },
      { type: 'long long', name: 'best', value: stepping ? step.best : '?', cls: stepping && step.bestChanged ? 'is-current' : (stepping ? 'is-filled' : ''), tag: stepping ? 'đoạn [' + step.bestL + '..' + step.bestR + ']' : 'kỷ lục' },
      { type: 'long long', name: 'cur + a[i]', value: stepping && step.type === 'step' ? step.prevCur + ' + ' + lab28Arr[step.i] + ' = ' + step.extend : '?', cls: stepping && step.type === 'step' ? 'is-filled' : '', tag: 'phương án nối tiếp' },
    ]);
    $('lab28Code').innerHTML = labqCodeHtml(lab28KadaneLines(), stepping ? (step.type === 'init' ? 0 : step.type === 'done' ? 4 : (step.bestChanged ? 3 : 2)) : -1);
    const allNeg = lab28Arr.every((v) => v < 0);
    if (stepping) {
      $('lab28Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
      if (step.type === 'init') {
        bubble.innerHTML = 'Khởi tạo tại <code>i = 0</code>: đoạn kết thúc ở a[0] chỉ có thể là [a[0]] nên <code>cur = best = ' + step.cur + '</code>. Chú ý khởi tạo bằng a[0] chứ không phải 0 — mảng toàn âm mà khởi tạo 0 sẽ trả lời sai thành 0.';
      } else if (step.type === 'step') {
        bubble.innerHTML = 'Tại <code>i = ' + step.i + '</code>, a[i] = ' + lab28Arr[step.i] + '. Hai khả năng cho đoạn tốt nhất kết thúc tại đây: bắt đầu mới = <b>' + step.fresh + '</b>, nối tiếp đoạn cũ = <code>' + step.prevCur + ' + ' + lab28Arr[step.i] + ' = ' + step.extend + '</code>. ' +
          (step.chose === 'extend'
            ? 'Nối tiếp thắng (hoặc hòa) nên đoạn cur kéo dài thành [' + step.curL + '..' + step.i + '] với tổng <b>' + step.cur + '</b> — đoạn cũ vẫn còn "lãi" nên giữ lại.'
            : 'Bắt đầu mới thắng nên bỏ đoạn cũ [' + step.prevL + '..' + (step.i - 1) + '] (tổng ' + step.prevCur + ' đã thành gánh nặng), đoạn cur mới là [' + step.i + '..' + step.i + '] với tổng <b>' + step.cur + '</b>.') +
          (step.bestChanged
            ? ' <b>cur vượt kỷ lục!</b> best = ' + step.best + ' tại đoạn [' + step.bestL + '..' + step.bestR + '].'
            : ' Kỷ lục vẫn là best = ' + step.best + ' tại đoạn [' + step.bestL + '..' + step.bestR + '].');
      } else {
        bubble.innerHTML = 'Truy vết đoạn tối ưu: <b>[' + step.seg.join(', ') + ']</b> (chỉ số ' + run.bestL + '..' + run.bestR + ') có tổng <b>' + run.best + '</b> — không đoạn liên tục nào trong mảng vượt được con số này.' +
          (allNeg ? ' Mảng toàn số âm nên đoạn tốt nhất là một phần tử âm lớn nhất — dãy con phải có ít nhất một phần tử, khởi tạo best = 0 sẽ sai thành 0.' : ' Bài giảng chạy tay mảng mẫu cho cur lần lượt -2, 1, -2, 4, 3, 5, 6, 1, 5 và đáp án 6 tại [4, -1, 2, 1].');
      }
      result.innerHTML = lastStep
        ? '<b>Kết quả:</b> tổng đoạn lớn nhất = <b>' + run.best + '</b> tại đoạn [' + step.seg.join(', ') + '] (a[' + run.bestL + '..' + run.bestR + ']).'
        : 'Đang quét — đoạn cam đỏ là cur kết thúc tại i, khung xanh là đoạn kỷ lục best.';
    } else {
      $('lab28Info').textContent = 'Bước 0 / ' + run.steps.length;
      bubble.innerHTML = 'Nhiệm vụ: tìm dãy con liên tục có tổng lớn nhất trong mảng [' + lab28Arr.join(', ') + '] bằng Kadane — như xem sổ lãi lỗ tìm đoạn ngày lãi nhiều nhất. Theo em, đoạn nào thắng và tổng bằng bao nhiêu? Bấm <b>Chạy từng bước</b> để xem cur và best thay đổi từng vị trí, hoặc <b>Hiện đáp án</b> để xem ngay.';
      result.innerHTML = LAB_STEP0_RESULT;
    }
    return;
  }

  /* --- LCS --- */
  $('lab28ZoneLabel').innerHTML = 'Bảng dp của LCS <span class="l15-hint">— hàng là tiền tố của s, cột là tiền tố của t; ô viền đứt là ô nguồn</span>';
  $('lab28Stage').innerHTML = lab28LcsStageHtml(run, step, stepping, stepPos);
  const n = lab28S.length;
  const m = lab28T.length;
  $('lab28Vars').innerHTML = labqVarsHtml([
    { type: 'int', name: 'i', value: stepping && step.i !== undefined ? step.i : '?', cls: stepping && step.type === 'fill' ? 'is-current' : '', tag: 'hàng dp (tiền tố s)' },
    { type: 'int', name: 'j', value: stepping && step.j !== undefined ? step.j : '?', cls: stepping && step.type === 'fill' ? 'is-current' : '', tag: 'cột dp (tiền tố t)' },
    { type: 'char', name: 's[i-1]', value: stepping && step.i >= 1 ? "'" + lab28S[step.i - 1] + "'" : '?', cls: stepping && step.type === 'fill' ? 'is-filled' : '', tag: 'chuỗi đánh số từ 0' },
    { type: 'char', name: 't[j-1]', value: stepping && step.j >= 1 ? "'" + lab28T[step.j - 1] + "'" : '?', cls: stepping && step.type === 'fill' ? 'is-filled' : '', tag: '' },
    { type: 'int', name: 'dp[i][j]', value: stepping && step.type === 'fill' ? step.val : (stepping && step.type === 'done' ? run.dp[n][m] : '?'), cls: stepping && (step.type === 'fill' || step.type === 'done') ? 'is-current' : '', tag: 'LCS của hai tiền tố' },
  ]);
  $('lab28Code').innerHTML = labqCodeHtml(lab28LcsLines(), stepping ? (step.type === 'init' ? 0 : step.type === 'fill' ? (step.eq ? 3 : 4) : step.type === 'done' ? 5 : 4) : -1);
  if (stepping) {
    $('lab28Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + run.steps.length;
    if (step.type === 'init') {
      bubble.innerHTML = 'Khởi tạo: hàng 0 và cột 0 toàn 0 — tiền tố rỗng thì dãy con chung dài 0. Bảng có ' + (n + 1) + ' hàng × ' + (m + 1) + ' cột. Bấm <b>Bước tiếp</b> để điền từng ô: dp[i][j] dùng <code>s[i-1]</code> và <code>t[j-1]</code> vì chuỗi C++ đánh số từ 0 còn bảng dp từ 1.';
    } else if (step.type === 'fill') {
      bubble.innerHTML = step.eq
        ? 'Ô dp[' + step.i + '][' + step.j + ']: <code>s[' + (step.i - 1) + '] = \'' + lab28S[step.i - 1] + '\'</code> bằng <code>t[' + (step.j - 1) + '] = \'' + lab28T[step.j - 1] + '\'</code> — hai ký tự giống nhau cùng vào đáp án: <code>dp[' + (step.i - 1) + '][' + (step.j - 1) + '] + 1 = ' + step.diag + ' + 1 = ' + step.val + '</code> (ô chéo viền đứt).'
        : 'Ô dp[' + step.i + '][' + step.j + ']: <code>\'' + lab28S[step.i - 1] + '\' != \'' + lab28T[step.j - 1] + '\'</code> nên bỏ một ký tự ở một trong hai chuỗi: <code>max(dp[' + (step.i - 1) + '][' + step.j + '], dp[' + step.i + '][' + (step.j - 1) + ']) = max(' + step.up + ', ' + step.left + ') = ' + step.val + '</code>' +
          (step.up === step.left ? ' — hai ô bằng nhau, lấy ô nào cũng được ' + step.val + '; Thầy theo ô trên.' : ' — lấy ô ' + (step.src === 'up' ? 'trên' : 'trái') + ' vì lớn hơn.');
    } else if (step.type === 'take') {
      bubble.innerHTML = 'Truy vết tại dp[' + step.i + '][' + step.j + ']: <code>s[' + (step.i - 1) + '] = t[' + (step.j - 1) + '] = \'' + step.ch + '\'</code> nên ký tự này thuộc dãy chung — lấy <b>\'' + step.ch + '\'</b> rồi đi chéo lên dp[' + (step.i - 1) + '][' + (step.j - 1) + ']. Đi ngược nên các ký tự lấy được đang ngược thứ tự, cuối cùng đảo lại.';
    } else if (step.type === 'up' || step.type === 'left') {
      bubble.innerHTML = 'Truy vết tại dp[' + step.i + '][' + step.j + ']: hai ký tự khác nhau nên đi về phía ô lớn hơn — ' +
        (step.type === 'up' ? 'đi <b>lên</b> dp[' + (step.i - 1) + '][' + step.j + '] (bỏ ký tự \'' + lab28S[step.i - 1] + '\' của s).' : 'đi <b>sang trái</b> dp[' + step.i + '][' + (step.j - 1) + '] (bỏ ký tự \'' + lab28T[step.j - 1] + '\' của t).') +
        ' Giá trị dp giữ nguyên ' + run.dp[step.i][step.j] + ' nên không mất độ dài.';
    } else {
      bubble.innerHTML = 'Điền xong và truy vết xong: <code>dp[' + n + '][' + m + '] = ' + run.dp[n][m] + '</code>, dãy con chung dài nhất là <b>"' + esc(run.lcs) + '"</b>. Dãy con không cần liên tục — các ký tự chỉ cần đúng thứ tự trong cả hai chuỗi, như đoạn giống nhau giữa hai bản nháp.';
    }
    result.innerHTML = lastStep
      ? '<b>Kết quả:</b> LCS của "' + esc(lab28S) + '" và "' + esc(lab28T) + '" dài <b>' + run.dp[n][m] + '</b>: "' + esc(run.lcs) + '".'
      : (step.type === 'take' || step.type === 'up' || step.type === 'left'
        ? 'Đang truy vết từ ô cuối ngược về đầu bảng — ô xanh là ký tự thuộc dãy chung.'
        : 'Bảng đang điền từng ô — ô viền đứt là ô nguồn của ô cam đỏ.');
  } else {
    $('lab28Info').textContent = 'Bước 0 / ' + run.steps.length;
    bubble.innerHTML = 'Nhiệm vụ: tìm dãy con chung dài nhất của <code>s = "' + esc(lab28S) + '"</code> và <code>t = "' + esc(lab28T) + '"</code> bằng bảng dp, rồi truy vết ra dãy chung. Theo em, dãy chung dài nhất là gì? Bấm <b>Chạy từng bước</b> để điền từng ô, hoặc <b>Hiện đáp án</b> để xem bảng và dãy chung ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
  }
}
function lab28Changed(sync) {
  if (sync) lab28SyncInputs();
  if (lab28Stepper) lab28Stepper.reset();
  lab28Render();
}
function lab28SyncInputs() {
  $('lab28SInput').value = lab28S;
  $('lab28TInput').value = lab28T;
}
function lab28Destroy() {
  if (lab28Stepper) { lab28Stepper.destroy(); lab28Stepper = null; }
}
function lab28Init() {
  if (!$('lab28Stage')) return;
  lab28Destroy();
  lab28Stepper = makeLabStepper({
    btn: $('lab28Step'), backBtn: $('lab28Back'), resetBtn: $('lab28Reset'), revealBtn: $('lab28Reveal'),
    total: () => lab28Run().steps.length,
    onStep: (i) => lab28Render(i),
    onReset: () => lab28Render(),
  });
  document.querySelectorAll('#lab28Modes button').forEach((b) => {
    b.addEventListener('click', () => { lab28Mode = b.dataset.mode; lab28Changed(false); });
  });
  const bindStr = (input, get, set) => {
    input.addEventListener('input', () => {
      const v = input.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 7);
      if (v !== input.value) input.value = v;
      if (!v) return; /* rỗng tạm thời: giữ chuỗi cũ */
      set(v);
    });
    input.addEventListener('change', () => { input.value = get(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  };
  bindStr($('lab28SInput'), () => lab28S, (v) => { lab28S = v; lab28Changed(false); });
  bindStr($('lab28TInput'), () => lab28T, (v) => { lab28T = v; lab28Changed(false); });
  $('lab28Add').addEventListener('click', () => {
    if (lab28Arr.length < 10) lab28Arr.push(Math.floor(Math.random() * 19) - 9);
    lab28Changed(false);
  });
  $('lab28Random').addEventListener('click', () => {
    lab28Arr = Array.from({ length: 8 }, () => Math.floor(Math.random() * 19) - 9);
    lab28Changed(false);
  });
  $('lab28PresetKadane').addEventListener('click', () => { lab28Mode = 'kadane'; lab28Arr = [-2, 1, -3, 4, -1, 2, 1, -5, 4]; lab28Changed(true); });
  $('lab28PresetNeg').addEventListener('click', () => { lab28Mode = 'kadane'; lab28Arr = [-2, -3, -1]; lab28Changed(true); });
  $('lab28PresetPos').addEventListener('click', () => { lab28Mode = 'kadane'; lab28Arr = [1, 2, 3, 4]; lab28Changed(true); });
  $('lab28PresetTwo').addEventListener('click', () => { lab28Mode = 'kadane'; lab28Arr = [5, -9, 5]; lab28Changed(true); });
  $('lab28PresetLcs').addEventListener('click', () => { lab28Mode = 'lcs'; lab28S = 'abcde'; lab28T = 'ace'; lab28Changed(true); });
  $('lab28PresetAgg').addEventListener('click', () => { lab28Mode = 'lcs'; lab28S = 'AGGTAB'; lab28T = 'GXTXAYB'; lab28Changed(true); });
  $('lab28PresetNone').addEventListener('click', () => { lab28Mode = 'lcs'; lab28S = 'abc'; lab28T = 'def'; lab28Changed(true); });
  $('lab28PresetRep').addEventListener('click', () => { lab28Mode = 'lcs'; lab28S = 'aaaa'; lab28T = 'aa'; lab28Changed(true); });
  lab28SyncInputs();
  lab28Render();
}

/* ================= Bài 31: tổng hợp và luyện đề ================= */
let lab31Scen = 'gcd';
let lab31Pick = {};
let lab31GcdA = 77;
let lab31GcdB = 20;
let lab31SieveN = 20;
let lab31TrialN = 91;
let lab31PowA = 3;
let lab31PowB = '100';
let lab31PowM = 1000;
let lab31StairsN = 5;
let lab31GridR = 3;
let lab31GridC = 4;
let lab31Weights = [2, 5, 1, 4, 2, 6, 3];
let lab31CompN = 20;
let lab31Stepper = null;

const LAB31_EDGES = [[1, 2], [1, 3], [2, 3], [2, 4], [3, 4], [3, 5], [4, 5]];
const LAB31_SCEN = {
  gcd: {
    title: 'Ước chung lớn nhất',
    problem: 'Cho hai số nguyên dương a và b tới 10^18. Tìm ƯỚC CHUNG LỚN NHẤT của a và b.',
    marked: 'Cho hai số nguyên dương a và b tới 10^18. Tìm <span class="labv-mark">ước chung lớn nhất</span> của a và b.',
    limit: 'Giới hạn: a, b tới 10^18 — liệt kê ước là không thể.',
    sign: 'Từ khóa <b>"ước chung"</b> (cùng họ với chia hết, bội chung) là dấu hiệu kinh điển của <b>Euclid</b>: gcd(a, b) = gcd(b, a % b) cho tới khi số dư bằng 0. Giới hạn 10^18 càng khẳng định: chỉ Euclid mới đủ nhanh, số bước chỉ khoảng log.',
    algo: 'Euclid (gcd lấy dư)',
    options: [
      { label: 'Euclid: gcd(a, b) = gcd(b, a % b)', ok: true, why: 'Đúng: ước chung của a và b cũng là ước của a % b, nên thay cặp số bằng (b, a % b) cho tới khi dư bằng 0.' },
      { label: 'Sàng Eratosthenes', ok: false, why: 'Sàng dùng để liệt kê số nguyên tố, không liên quan tới ước chung của hai số cho sẵn.' },
      { label: 'Thử mọi ước từ 1 tới min(a, b)', ok: false, why: 'min(a, b) tới 10^18 — thử từng ước sẽ chạy không bao giờ xong. Euclid chỉ cần vài chục phép lấy dư.' },
      { label: 'Dijkstra', ok: false, why: 'Dijkstra tìm đường ngắn nhất trên đồ thị có trọng số — đề này không có đồ thị.' },
    ],
    edge: 'Test biên: b = 0 thì gcd(a, 0) = a (vòng lặp không chạy lần nào); a = b thì đáp án là chính a.',
  },
  sieve: {
    title: 'Liệt kê số nguyên tố',
    problem: 'Liệt kê mọi số nguyên tố nhỏ hơn hoặc bằng n, với n tới 10^6.',
    marked: 'Liệt kê <span class="labv-mark">mọi số nguyên tố</span> nhỏ hơn hoặc bằng n, với n tới <span class="labv-mark">10^6</span>.',
    limit: 'Giới hạn: n tới 10^6 và phải liệt kê tất cả.',
    sign: 'Hai dấu hiệu đi cùng nhau: <b>"liệt kê mọi số nguyên tố"</b> và <b>n tới 10^6</b>. Cần mọi số tới 10^6 thì <b>sàng Eratosthenes</b> gạch bội số một lượt là nhanh nhất — kiểm tra từng số một sẽ lặp lại công việc rất nhiều.',
    algo: 'Sàng Eratosthenes',
    options: [
      { label: 'Sàng Eratosthenes tới n', ok: true, why: 'Đúng: gạch bội của từng số nguyên tố p từ p*p — mỗi hợp số bị gạch đúng lúc, tổng công việc khoảng n log log n, dư sức với 10^6.' },
      { label: 'Kiểm tra từng số bằng thử chia tới căn', ok: false, why: 'Đúng về kết quả nhưng chậm hơn nhiều: 10^6 số × khoảng 10^3 phép chia là 10^9 phép — sàng làm một lượt cho tất cả.' },
      { label: 'Euclid', ok: false, why: 'Euclid tìm ước chung của hai số, không liệt kê được nguyên tố.' },
      { label: 'Lũy thừa nhanh', ok: false, why: 'Lũy thừa nhanh tính a^b theo modulo — không liên quan tới nguyên tố.' },
    ],
    edge: 'Test biên: n < 2 thì không có số nguyên tố nào (0 và 1 không phải nguyên tố); n = 2 cho đúng một số là 2.',
  },
  trial: {
    title: 'Một số có phải nguyên tố?',
    problem: 'Cho một số nguyên n tới 10^12. Kiểm tra n có phải số nguyên tố hay không.',
    marked: 'Cho <span class="labv-mark">một số</span> nguyên n tới <span class="labv-mark">10^12</span>. Kiểm tra n có phải số nguyên tố hay không.',
    limit: 'Giới hạn: chỉ một số, nhưng n tới 10^12.',
    sign: 'Dấu hiệu quyết định nằm ở giới hạn: <b>một số duy nhất</b> tới <b>10^12</b>. Sàng tới 10^12 cần bộ nhớ và thời gian không thể chấp nhận — bài giảng cảnh báo đúng lỗi này. Với một số, <b>thử chia tới căn n</b> (10^6 phép chia) là đủ: nếu n = x × y với x ≤ y thì x ≤ căn n.',
    algo: 'Thử chia tới căn n',
    options: [
      { label: 'Thử chia n cho các số tới căn n', ok: true, why: 'Đúng: chỉ cần khoảng 10^6 phép chia cho n = 10^12, và dừng ngay khi tìm thấy ước đầu tiên.' },
      { label: 'Sàng Eratosthenes tới 10^12', ok: false, why: 'Sàng tới 10^12 cần mảng 10^12 phần tử — bộ nhớ và thời gian đều không chịu nổi. Sàng chỉ hợp khi liệt kê tới khoảng 10^6–10^7.' },
      { label: 'Thử chia tới n', ok: false, why: 'Thử chia tới n là 10^12 phép chia — quá chậm. Ước nhỏ hơn trong cặp ước luôn ≤ căn n nên dừng ở căn n là đủ.' },
      { label: 'Tổ hợp C(n, k)', ok: false, why: 'Tổ hợp đếm cách chọn — không kiểm tra được tính nguyên tố.' },
    ],
    edge: 'Test biên: n = 0, 1 không phải nguyên tố; n = 2 là nguyên tố chẵn duy nhất; n là số chính phương như 49 = 7 × 7 — ước căn n phải được xét (d*d <= n).',
  },
  pow: {
    title: 'Lũy thừa lớn theo modulo',
    problem: 'Tính a^b mod m với b tới 10^18.',
    marked: 'Tính a^b <span class="labv-mark">mod m</span> với b tới <span class="labv-mark">10^18</span>.',
    limit: 'Giới hạn: số mũ b tới 10^18.',
    sign: 'Dấu hiệu: <b>lũy thừa</b> với <b>số mũ tới 10^18</b> và yêu cầu <b>modulo</b>. Nhân lặp b lần là không thể; <b>lũy thừa nhanh</b> bình phương liên tiếp chỉ cần khoảng 60 bước nhân (số bit của b), lấy mod sau mỗi bước để số không phình.',
    algo: 'Lũy thừa nhanh (bình phương liên tiếp)',
    options: [
      { label: 'Lũy thừa nhanh O(log b), mod sau mỗi bước', ok: true, why: 'Đúng: bình phương liên tiếp biến b thành khoảng 60 bit; bit 1 thì nhân vào kết quả. Bài giảng: 3^100 mod 1000 = 1.' },
      { label: 'Nhân a với chính nó b lần', ok: false, why: 'b tới 10^18 lần nhân là không thể trong thời gian thi. Đây là lỗi chọn thuật toán không đọc giới hạn.' },
      { label: 'Sàng Eratosthenes', ok: false, why: 'Sàng liệt kê nguyên tố — không tính được lũy thừa.' },
      { label: 'Quy hoạch động theo b', ok: false, why: 'DP theo b cũng cần tới 10^18 trạng thái — vẫn quá nhiều. Lũy thừa nhanh mới giảm được xuống log b.' },
    ],
    edge: 'Test biên: b = 0 cho kết quả 1 % m; m = 1 cho kết quả 0; nhân hai số đã mod m có thể tràn long long khi m lớn — dùng __int128 cho chắc.',
  },
  ways: {
    title: 'Đếm số cách',
    problem: 'Một cầu thang có n bậc. Mỗi bước lên 1 hoặc 2 bậc. Có bao nhiêu cách lên tới bậc n?',
    marked: 'Một cầu thang có n bậc. Mỗi bước lên 1 hoặc 2 bậc. <span class="labv-mark">Có bao nhiêu cách</span> lên tới bậc n?',
    limit: 'Giới hạn: n vừa phải, đáp án có thể rất lớn (dùng long long).',
    sign: 'Từ khóa <b>"bao nhiêu cách"</b> là dấu hiệu của bài <b>đếm</b>: tổ hợp hoặc quy hoạch động đếm. Ở đây bước cuối là 1 bậc (còn n−1 bậc) hoặc 2 bậc (còn n−2 bậc) nên ways[n] = ways[n−1] + ways[n−2] — chính là Fibonacci dịch chỉ số.',
    algo: 'Quy hoạch động đếm (Fibonacci)',
    options: [
      { label: 'DP đếm: ways[n] = ways[n-1] + ways[n-2]', ok: true, why: 'Đúng: chia theo bước cuối cùng — 1 bậc thì còn n−1 bậc, 2 bậc thì còn n−2 bậc; hai trường hợp không trùng nhau nên cộng lại.' },
      { label: 'Euclid', ok: false, why: 'Euclid xử lý chia hết và ước chung — không đếm được số cách.' },
      { label: 'Dijkstra', ok: false, why: 'Dijkstra tìm đường ngắn nhất có trọng số; đề hỏi số lượng cách đi, không hỏi độ dài.' },
      { label: 'Sàng Eratosthenes', ok: false, why: 'Sàng liệt kê nguyên tố — không liên quan tới đếm cách lên cầu thang.' },
    ],
    edge: 'Test biên: n = 0 có đúng 1 cách (đứng yên); n = 1 có 1 cách; n lớn đáp án tăng nhanh — kiểm tra tràn long long.',
  },
  grid: {
    title: 'Đếm đường trên lưới',
    problem: 'Lưới r × c. Robot đi từ góc trên-trái tới góc dưới-phải, mỗi bước chỉ đi phải hoặc xuống. Đếm số đường đi.',
    marked: 'Lưới <span class="labv-mark">r × c</span>. Robot đi từ góc trên-trái tới góc dưới-phải, mỗi bước chỉ đi phải hoặc xuống. <span class="labv-mark">Đếm số đường đi</span>.',
    limit: 'Giới hạn: lưới vừa phải; chỉ hai hướng đi phải và xuống.',
    sign: 'Hai dấu hiệu: <b>lưới</b> và <b>đếm</b>. Lưới thường gợi DP hoặc BFS; ở đây hỏi <i>số đường</i> và chỉ đi phải/xuống nên dùng <b>DP trên lưới</b>: dp[i][j] = dp[i−1][j] + dp[i][j−1]. Nếu đề hỏi đường ngắn nhất không trọng số thì mới nghĩ BFS.',
    algo: 'DP trên lưới',
    options: [
      { label: 'DP trên lưới: dp[i][j] = trên + trái', ok: true, why: 'Đúng: tới ô (i, j) chỉ có thể từ ô trên (đi xuống) hoặc ô trái (đi phải); số đường cộng lại.' },
      { label: 'BFS tìm đường ngắn nhất', ok: false, why: 'BFS tìm độ dài đường ngắn nhất trên lưới không trọng số — đề hỏi đếm số đường, không hỏi độ dài. Mọi đường ở đây đều dài như nhau.' },
      { label: 'Dijkstra', ok: false, why: 'Dijkstra cần trọng số cạnh; lưới này không có trọng số và không hỏi đường ngắn nhất.' },
      { label: 'Euclid', ok: false, why: 'Euclid xử lý ước chung — không đếm đường trên lưới.' },
    ],
    edge: 'Test biên: lưới 1 × 1 có đúng 1 đường (đứng tại đích); hàng đầu và cột đầu chỉ có 1 cách đi dọc biên.',
  },
  dijkstra: {
    title: 'Đường ngắn nhất có trọng số',
    problem: 'Mạng lưới 5 đỉnh, mỗi cạnh có độ dài (trọng số dương). Tìm đường ngắn nhất từ đỉnh 1 tới đỉnh 5.',
    marked: 'Mạng lưới 5 đỉnh, mỗi cạnh có <span class="labv-mark">độ dài (trọng số dương)</span>. Tìm <span class="labv-mark">đường ngắn nhất</span> từ đỉnh 1 tới đỉnh 5.',
    limit: 'Giới hạn: trọng số dương; cần độ dài ngắn nhất và đường đi.',
    sign: 'Dấu hiệu: <b>đường ngắn nhất</b> đi cùng <b>trọng số</b>. BFS chỉ đúng khi mọi cạnh bằng nhau (không trọng số); có trọng số dương thì dùng <b>Dijkstra</b>: luôn chốt đỉnh chưa chốt có dist nhỏ nhất rồi nới lỏng các cạnh kề.',
    algo: 'Dijkstra',
    options: [
      { label: 'Dijkstra: chốt dist nhỏ nhất, nới lỏng cạnh', ok: true, why: 'Đúng: trọng số dương nên đỉnh có dist tạm nhỏ nhất đã là dist cuối cùng — chốt nó rồi cập nhật các đỉnh kề.' },
      { label: 'BFS theo số cạnh', ok: false, why: 'BFS đếm số cạnh, không cộng trọng số: đường ít cạnh hơn có thể dài hơn. BFS chỉ đúng khi mọi cạnh cùng độ dài.' },
      { label: 'DP đếm đường đi', ok: false, why: 'DP đếm số đường — đề hỏi độ dài ngắn nhất, không hỏi số lượng.' },
      { label: 'Sàng Eratosthenes', ok: false, why: 'Sàng liệt kê nguyên tố — không liên quan tới đồ thị.' },
    ],
    edge: 'Test biên: đỉnh đích không tới được thì dist vẫn vô cùng — phải báo không có đường; trọng số âm thì Dijkstra sai, phải dùng thuật toán khác.',
  },
  composite: {
    title: 'Đề ghép nhiều mảnh (bài tổng hợp)',
    problem: 'Nhập n. Đếm số nguyên tố <= n, tính tổng của chúng, rồi tính ƯCLN của n với tổng đó.',
    marked: 'Nhập n. <span class="labv-mark">Đếm số nguyên tố</span> &lt;= n, <span class="labv-mark">tính tổng</span> của chúng, rồi tính <span class="labv-mark">ƯCLN</span> của n với tổng đó.',
    limit: 'Giới hạn: n vừa phải cho sàng; đề dài nhưng tách được thành từng mảnh.',
    sign: 'Đề dài không đáng sợ — tách ra từng mảnh đã học: <b>nguyên tố tới n</b> gợi sàng, <b>tổng</b> là cộng dồn khi duyệt, <b>ƯCLN</b> gợi Euclid. Ba mảnh ghép lại đúng như bài tổng hợp của bài giảng: sàng + cộng dồn + Euclid.',
    algo: 'Sàng + cộng dồn + Euclid',
    options: [
      { label: 'Sàng đếm và cộng, rồi Euclid với n', ok: true, why: 'Đúng: sàng cho danh sách nguyên tố, duyệt cộng dồn được đếm và tổng, cuối cùng gcd(n, tổng) bằng Euclid. n = 20 cho 8 77 1.' },
      { label: 'Chỉ Euclid', ok: false, why: 'Euclid một mình không đếm được số nguyên tố cũng không tính được tổng của chúng.' },
      { label: 'Chỉ sàng', ok: false, why: 'Sàng xong mới được đếm và tổng — còn thiếu mảnh ƯCLN ở cuối đề.' },
      { label: 'Dijkstra', ok: false, why: 'Không có đồ thị hay trọng số nào trong đề này.' },
    ],
    edge: 'Test biên: n = 1 không có nguyên tố nào — đếm 0, tổng 0, gcd(1, 0) = 1 nên in "0 0 1". Quên test biên là lỗi hay gặp nhất.',
  },
};

function lab31LabHtml() {
  return `
    <div id="sec-lab31">
      <h3>Thử thay đổi tham số</h3>
      <p>Chọn một tình huống đề bài, tự chọn thuật toán em nghĩ đúng rồi chạy từng bước để xem Thầy gạch chân dấu hiệu, chốt thuật toán theo giới hạn và chạy bước giải mẫu ngắn, hoặc bấm Hiện đáp án để xem ngay.</p>
      <section class="l15-lab" aria-label="Trải nghiệm nhận dạng dạng bài và luyện đề">
        <div class="l15-lab-top">
          <div class="l15-badge">31</div>
          <div>
            <h4>Nhận dạng dạng bài: đọc dấu hiệu, chọn thuật toán theo giới hạn</h4>
            <p>Quy trình làm bài gồm 5 bước: đọc đề, gạch chân đầu vào, đầu ra và giới hạn; nhận dạng dạng bài; chọn thuật toán theo giới hạn; viết code sạch; test với ví dụ, test biên và test lớn rồi mới nộp.
               Nhận dạng bằng từ khóa: chia hết nghĩ Euclid; nguyên tố nghĩ sàng; lũy thừa lớn nghĩ modulo và lũy thừa nhanh; "bao nhiêu cách" nghĩ tổ hợp và quy hoạch đếm; lưới nghĩ DP hoặc BFS; đường ngắn nhất có trọng số nghĩ Dijkstra.
               Giới hạn quyết định thuật toán: cùng là nguyên tố nhưng liệt kê tới 10^6 thì sàng, còn một số tới 10^12 thì thử chia tới căn.</p>
          </div>
        </div>
        <div class="l15-bubble-row">${labMiniHtml()}
          <div class="l15-bubble" id="lab31Bubble" aria-live="polite"></div>
        </div>
        <div class="labx-params">
          <span class="laby-param-label">Tình huống:</span>
          <div class="laby-seg" id="lab31ScenSeg" role="group" aria-label="Chọn tình huống đề bài">
            <button type="button" data-scen="gcd">ƯCLN</button>
            <button type="button" data-scen="sieve">Liệt kê nguyên tố</button>
            <button type="button" data-scen="trial">Một số nguyên tố?</button>
            <button type="button" data-scen="pow">Lũy thừa mod</button>
            <button type="button" data-scen="ways">Bao nhiêu cách</button>
            <button type="button" data-scen="grid">Lưới đếm đường</button>
            <button type="button" data-scen="dijkstra">Đường ngắn nhất</button>
            <button type="button" data-scen="composite">Đề ghép 3 mảnh</button>
          </div>
        </div>
        <div class="labx-params" id="lab31GcdParams">
          <label for="lab31GcdA">a =</label>
          <input type="number" id="lab31GcdA" value="77" min="0" max="999999999" step="1" aria-label="Số a">
          <label for="lab31GcdB">b =</label>
          <input type="number" id="lab31GcdB" value="20" min="0" max="999999999" step="1" aria-label="Số b">
        </div>
        <div class="labx-params" id="lab31SieveParams" hidden>
          <label for="lab31SieveN">N =</label>
          <input type="number" id="lab31SieveN" value="20" min="2" max="40" step="1" aria-label="Giới hạn sàng N">
          <span class="labx-formula">lab sàng tới N nhỏ để nhìn rõ; đề thật sàng tới 10^6</span>
        </div>
        <div class="labx-params" id="lab31TrialParams" hidden>
          <label for="lab31TrialN">n =</label>
          <input type="number" id="lab31TrialN" value="91" min="0" max="10000" step="1" aria-label="Số n cần kiểm tra">
          <span class="labx-formula">lab dùng n nhỏ để chạy tay; n = 10^12 cũng chỉ khoảng 10^6 phép chia</span>
        </div>
        <div class="labx-params" id="lab31PowParams" hidden>
          <label for="lab31PowA">a =</label>
          <input type="number" id="lab31PowA" value="3" min="0" max="999999999" step="1" aria-label="Cơ số a">
          <label for="lab31PowB">b =</label>
          <input type="text" class="labt-text labt-text-sm" id="lab31PowB" value="100" maxlength="19" inputmode="numeric" aria-label="Số mũ b">
          <label for="lab31PowM">m =</label>
          <input type="number" id="lab31PowM" value="1000" min="1" max="2000000000" step="1" aria-label="Mô đun m">
        </div>
        <div class="labx-params" id="lab31StairsParams" hidden>
          <label for="lab31StairsN">n bậc =</label>
          <input type="number" id="lab31StairsN" value="5" min="0" max="20" step="1" aria-label="Số bậc thang">
        </div>
        <div class="labx-params" id="lab31GridParams" hidden>
          <label for="lab31GridR">r hàng =</label>
          <input type="number" id="lab31GridR" value="3" min="1" max="6" step="1" aria-label="Số hàng lưới">
          <label for="lab31GridC">c cột =</label>
          <input type="number" id="lab31GridC" value="4" min="1" max="6" step="1" aria-label="Số cột lưới">
        </div>
        <div class="labx-params" id="lab31CompParams" hidden>
          <label for="lab31CompN">n =</label>
          <input type="number" id="lab31CompN" value="20" min="1" max="40" step="1" aria-label="Số n của bài tổng hợp">
          <span class="labx-formula">thử n = 1 để xem test biên 0 0 1</span>
        </div>
        <div class="labx-zone">
          <div class="labv-problem" id="lab31Problem"></div>
          <div class="l15-arr-label">Theo em, thuật toán nào đúng? <span class="l15-hint">— chọn một đáp án trước khi chạy từng bước</span></div>
          <div class="labv-choices" id="lab31Choices"></div>
          <div class="l15-arr-label" id="lab31ZoneLabel"></div>
          <div id="lab31Vars"></div>
          <div id="lab31Stage"></div>
          <div id="lab31Code"></div>
          <div class="l15-arr-tools">
            <button class="l15-tool" id="lab31PresetComp" type="button">↺ Bài tổng hợp n = 20 (8 77 1)</button>
            <button class="l15-tool" id="lab31PresetEdge" type="button">Test biên n = 1 (0 0 1)</button>
            <button class="l15-tool" id="lab31PresetPow" type="button">3^100 mod 1000</button>
            <button class="l15-tool" id="lab31PresetTrialPrime" type="button">n = 97 nguyên tố</button>
          </div>
        </div>
        <div class="l15-step-bar">
          <button class="btn primary" id="lab31Step" type="button">▶ Chạy từng bước</button>
          <button class="btn" id="lab31Back" type="button" disabled>← Quay lại</button>
          <button class="btn" id="lab31Reset" type="button" disabled>Làm lại</button>
          <button class="btn" id="lab31Reveal" type="button">Hiện đáp án</button>
          <span class="l15-step-info" id="lab31Info"></span>
        </div>
        <div class="labx-result" id="lab31Result" aria-live="polite"></div>
      </section>
      <section class="l15-challenge">
        <h4>Thử thách nhỏ trước khi sang phần trắc nghiệm và thực hành</h4>
        <ol>
          <li>So hai tình huống nguyên tố: vì sao liệt kê tới 10^6 dùng sàng còn một số tới 10^12 lại thử chia tới căn? Nếu đổi giới hạn thành liệt kê tới 10^12 thì chuyện gì xảy ra?</li>
          <li>Ở <b>Đường ngắn nhất</b>, sửa trọng số cạnh 2–3 thành 10: đường ngắn nhất 1 → 5 đổi thế nào, và vì sao BFS đếm cạnh sẽ trả lời sai?</li>
          <li>Ở <b>Đề ghép 3 mảnh</b>, chạy n = 20 rồi n = 1: ba mảnh sàng, cộng dồn, Euclid xuất hiện ở bước nào? Vì sao test biên n = 1 dễ bị quên nhất?</li>
        </ol>
      </section>
    </div>`;
}

function lab31Trace() {
  switch (lab31Scen) {
    case 'gcd': return lab31GcdSteps(lab31GcdA, lab31GcdB);
    case 'sieve': return lab9SieveSteps(lab31SieveN);
    case 'trial': return lab31TrialSteps(lab31TrialN);
    case 'pow': return lab31PowSteps(lab31PowA, lab31PowB, lab31PowM);
    case 'ways': return lab31StairsSteps(lab31StairsN);
    case 'grid': return lab31GridWaysSteps(lab31GridR, lab31GridC);
    case 'dijkstra': return lab31DijkstraSteps(5, LAB31_EDGES.map((e, i) => [e[0], e[1], lab31Weights[i]]), 1, 5);
    default: return lab31CompositeSteps(lab31CompN);
  }
}
function lab31TraceLen() {
  const run = lab31Trace();
  return lab31Scen === 'sieve' ? run.steps.length + 1 : run.steps.length;
}
function lab31Total() { return 2 + lab31TraceLen() + 1; }
function lab31Lines() {
  switch (lab31Scen) {
    case 'gcd': return [
      'long long gcd_ll(long long a, long long b) {',
      '    while (b != 0) { long long r = a % b; a = b; b = r; }',
      '    return a;',
      '}',
    ];
    case 'sieve': return [
      'vector<bool> isPrime(n + 1, true);',
      'isPrime[0] = isPrime[1] = false;',
      'for (int i = 2; 1LL * i * i <= n; i++)',
      '    if (isPrime[i])',
      '        for (int j = i * i; j <= n; j += i) isPrime[j] = false;',
    ];
    case 'trial': return [
      'bool laNguyenTo(long long n) {',
      '    if (n < 2) return false;',
      '    for (long long d = 2; d * d <= n; d++)',
      '        if (n % d == 0) return false;',
      '    return true;',
      '}',
    ];
    case 'pow': return [
      'long long luy_thua(long long a, long long b, long long mod) {',
      '    long long kq = 1;',
      '    a %= mod;',
      '    while (b > 0) {',
      '        if (b % 2 == 1) kq = kq * a % mod;',
      '        a = a * a % mod;',
      '        b /= 2;',
      '    }',
      '    return kq;',
      '}',
    ];
    case 'ways': return [
      'vector<long long> ways(n + 1);',
      'ways[0] = 1; ways[1] = 1;',
      'for (int i = 2; i <= n; i++)',
      '    ways[i] = ways[i - 1] + ways[i - 2];',
    ];
    case 'grid': return [
      'dp[0][0] = 1;',
      'for (int i = 0; i < r; i++)',
      '    for (int j = 0; j < c; j++)',
      '        dp[i][j] = (i ? dp[i-1][j] : 0) + (j ? dp[i][j-1] : 0);',
    ];
    case 'dijkstra': return [
      '// dist[1] = 0, các đỉnh khác = INF',
      '// lặp: chọn đỉnh u chưa chốt có dist nhỏ nhất',
      '// chốt u; với mỗi cạnh u-v: dist[v] = min(dist[v], dist[u] + w)',
      '// dừng khi đỉnh đích được chốt',
    ];
    default: return [
      '// mảnh 1: sàng Eratosthenes tới n',
      'for (int i = 2; i <= n; i++) if (isPrime[i]) { dem++; tong += i; }  // mảnh 2: cộng dồn',
      "cout << dem << ' ' << tong << ' ' << gcd_ll(n, tong) << '\\n';  // mảnh 3: Euclid",
    ];
  }
}
function lab31SieveStageHtml(N, step, stepping, done) {
  let html = '<div class="labx-sieve">';
  for (let v = 2; v <= N; v++) {
    let cls = 'labx-num';
    if (stepping && step) {
      if (done) {
        cls += step.crossedAfter[v] ? ' is-crossed' : ' is-prime';
      } else {
        if (v === step.p) cls += ' is-p';
        else if (step.newly.includes(v)) cls += ' is-new';
        else if (step.crossedAfter[v]) cls += ' is-crossed';
        else if (step.multiples.includes(v)) cls += ' is-multiple';
      }
    }
    html += '<span class="' + cls + '">' + v + '</span>';
  }
  html += '</div><div class="labx-legend">' +
    '<span><i class="labx-sw labx-sw-p"></i> p đang gạch</span>' +
    '<span><i class="labx-sw labx-sw-new"></i> vừa bị gạch</span>' +
    '<span><i class="labx-sw labx-sw-crossed"></i> đã gạch (hợp số)</span>' +
    '<span><i class="labx-sw labx-sw-prime"></i> nguyên tố còn lại</span></div>';
  return html;
}
function lab31TraceRender(tracePos) {
  /* tracePos = -1: chưa chạy bước giải mẫu nào (bước 0 của lab). */
  const run = lab31Trace();
  const bubble = $('lab31Bubble');
  const result = $('lab31Result');
  const lines = lab31Lines();
  const stepping = tracePos >= 0;
  const scen = LAB31_SCEN[lab31Scen];

  if (lab31Scen === 'gcd') {
    const steps = run.steps;
    const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
    $('lab31ZoneLabel').innerHTML = 'Chạy Euclid <span class="l15-hint">— mỗi bước thay (a, b) bằng (b, a % b)</span>';
    let stage = '<div class="labt-cells">';
    const pairs = [[lab31GcdA, lab31GcdB]];
    steps.forEach((s) => { if (s.type === 'mod') pairs.push([s.b, s.r]); });
    pairs.forEach((p, i) => {
      const shown = stepping && i <= tracePos + 1;
      const isCur = stepping && step && step.type === 'mod' && i === tracePos + 1;
      stage += '<span class="labt-cell' + (isCur ? ' is-current' : shown ? ' is-done' : '') + '">gcd(' + (shown ? p[0] + ', ' + p[1] : '?, ?') + ')</span>';
      if (i < pairs.length - 1) stage += '<span class="labt-arrow" aria-hidden="true">→</span>';
    });
    stage += '</div>';
    $('lab31Stage').innerHTML = stage;
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'a', value: stepping && step.type === 'mod' ? step.a : (stepping ? run.g : lab31GcdA), cls: 'is-filled', tag: '' },
      { type: 'long long', name: 'b', value: stepping && step.type === 'mod' ? step.b : (stepping ? 0 : lab31GcdB), cls: 'is-filled', tag: 'b = 0 thì dừng' },
      { type: 'long long', name: 'r = a % b', value: stepping && step.type === 'mod' ? step.r : '?', cls: stepping && step.type === 'mod' ? 'is-current' : '', tag: 'số dư' },
      { type: 'long long', name: 'gcd', value: stepping && step.type === 'done' ? run.g : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: 'đáp án' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'done' ? 2 : 1) : -1);
    if (stepping) {
      if (step.type === 'mod') {
        bubble.innerHTML = '<code>' + step.a + ' % ' + step.b + ' = ' + step.r + '</code> nên <code>gcd(' + step.a + ', ' + step.b + ') = gcd(' + step.b + ', ' + step.r + ')</code> — ước chung của hai số cũng là ước của số dư, cặp số nhỏ dần rất nhanh.';
        result.innerHTML = 'Đang chạy Euclid — cặp số thu nhỏ dần sau mỗi phép lấy dư.';
      } else {
        bubble.innerHTML = 'Số dư bằng 0 nên dừng: <code>gcd(' + lab31GcdA + ', ' + lab31GcdB + ') = ' + run.g + '</code>. Chỉ ' + steps.filter((s) => s.type === 'mod').length + ' phép lấy dư — với a, b tới 10^18 cũng chỉ vài chục phép.';
        result.innerHTML = '<b>Bước giải mẫu:</b> gcd(' + lab31GcdA + ', ' + lab31GcdB + ') = <b>' + run.g + '</b>.';
      }
    }
    return;
  }

  if (lab31Scen === 'sieve') {
    const steps = run.steps;
    const done = stepping && tracePos >= steps.length;
    const step = stepping && !done ? steps[tracePos] : (done ? steps[steps.length - 1] : null);
    $('lab31ZoneLabel').innerHTML = 'Sàng tới ' + lab31SieveN + ' <span class="l15-hint">— gạch bội của p bắt đầu từ p × p</span>';
    $('lab31Stage').innerHTML = stepping && step
      ? lab31SieveStageHtml(lab31SieveN, step, true, done)
      : lab31SieveStageHtml(lab31SieveN, null, false, false);
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'p', value: stepping && step ? step.p : '?', cls: stepping && !done ? 'is-current' : '', tag: 'nguyên tố đang gạch' },
      { type: 'int', name: 'p * p', value: stepping && step ? step.p * step.p : '?', cls: 'is-filled', tag: 'bắt đầu gạch từ đây' },
      { type: 'int', name: 'đếm nguyên tố', value: done ? run.primes.length : '?', cls: done ? 'is-current' : '', tag: 'số còn lại chưa bị gạch' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (done ? 4 : 4) : -1);
    if (stepping) {
      if (!done) {
        bubble.innerHTML = 'p = ' + step.p + ' chưa bị gạch nên là nguyên tố: gạch các bội từ <code>' + step.p + ' × ' + step.p + ' = ' + (step.p * step.p) + '</code> trở đi (' + step.multiples.join(', ') + ')' +
          (step.newly.length ? ' — vừa gạch thêm ' + step.newly.join(', ') + '.' : ' — các bội này đã bị gạch từ trước.') +
          ' Bội nhỏ hơn p × p đã bị số nguyên tố nhỏ hơn gạch rồi nên không cần xét lại.';
        result.innerHTML = 'Đang sàng — số bị gạch là hợp số, số còn đứng là nguyên tố.';
      } else {
        bubble.innerHTML = 'Sàng xong: các số nguyên tố tới ' + lab31SieveN + ' là <b>' + run.primes.join(', ') + '</b> (' + run.primes.length + ' số). Chỉ cần gạch tới p × p ≤ N vì hợp số nào cũng có ước nguyên tố ≤ căn của nó.';
        result.innerHTML = '<b>Bước giải mẫu:</b> nguyên tố tới ' + lab31SieveN + ': ' + run.primes.join(', ') + ' (' + run.primes.length + ' số).';
      }
    }
    return;
  }

  if (lab31Scen === 'trial') {
    const steps = run.steps;
    const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
    const root = Math.floor(Math.sqrt(lab31TrialN));
    $('lab31ZoneLabel').innerHTML = 'Thử chia tới căn ' + lab31TrialN + ' <span class="l15-hint">— chỉ thử d với d × d &lt;= n, tức d tới ' + root + '</span>';
    let stage = '<div class="labt-cells">';
    for (let d = 2; d <= Math.max(2, root); d++) {
      let cls = 'labt-cell';
      let val = 'd=' + d;
      if (stepping) {
        const tried = steps.find((s) => s.type === 'try' && s.d === d);
        const triedIdx = steps.findIndex((s) => s.type === 'try' && s.d === d);
        if (tried && triedIdx <= tracePos) {
          cls += tried.rem === 0 ? ' is-current' : ' is-done';
          val = d + ': dư ' + tried.rem;
        }
      }
      stage += '<span class="' + cls + '">' + val + '</span>';
    }
    if (lab31TrialN < 4) stage += '<span class="labv-empty">không có d nào với d × d &lt;= ' + lab31TrialN + ' ngoài kiểm tra n &lt; 2</span>';
    stage += '</div>';
    $('lab31Stage').innerHTML = stage;
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'n', value: lab31TrialN, cls: 'is-filled', tag: '' },
      { type: 'long long', name: 'd', value: stepping && step.type === 'try' ? step.d : '?', cls: stepping && step.type === 'try' ? 'is-current' : '', tag: 'ước đang thử' },
      { type: 'long long', name: 'n % d', value: stepping && step.type === 'try' ? step.rem : '?', cls: stepping && step.type === 'try' ? 'is-current' : '', tag: 'bằng 0 là tìm thấy ước' },
      { type: 'bool', name: 'nguyên tố?', value: stepping && step.type === 'done' ? (run.prime ? 'true' : 'false') : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: '' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'done' ? (run.prime ? 4 : 3) : 3) : -1);
    if (stepping) {
      if (step.type === 'try') {
        bubble.innerHTML = step.rem === 0
          ? '<code>' + lab31TrialN + ' % ' + step.d + ' = 0</code> — tìm thấy ước ' + step.d + ' (vì ' + lab31TrialN + ' = ' + step.d + ' × ' + (lab31TrialN / step.d) + ') nên ' + lab31TrialN + ' <b>không phải</b> nguyên tố. Dừng ngay, không thử tiếp.'
          : '<code>' + lab31TrialN + ' % ' + step.d + ' = ' + step.rem + '</code> ≠ 0 nên ' + step.d + ' không phải ước. Thử tiếp d lớn hơn — chỉ cần tới căn n vì ước nhỏ trong cặp ước luôn ≤ căn n.';
        result.innerHTML = 'Đang thử chia — tìm thấy ước là kết luận ngay không nguyên tố.';
      } else {
        bubble.innerHTML = run.prime
          ? 'Thử hết mọi d với d × d ≤ ' + lab31TrialN + ' mà không thấy ước nào: <b>' + lab31TrialN + ' là số nguyên tố</b>. Với n = 10^12 cách này cũng chỉ khoảng 10^6 phép chia — sàng tới 10^12 mới là không thể.'
          : (lab31TrialN < 2
            ? lab31TrialN + ' < 2 nên <b>không phải</b> nguyên tố — kiểm tra n &lt; 2 là test biên đầu tiên.'
            : 'Đã tìm thấy ước ' + run.divisor + ' nên <b>' + lab31TrialN + ' không phải</b> nguyên tố (' + lab31TrialN + ' = ' + run.divisor + ' × ' + (lab31TrialN / run.divisor) + ').');
        result.innerHTML = '<b>Bước giải mẫu:</b> ' + lab31TrialN + (run.prime ? ' là số nguyên tố.' : ' không phải số nguyên tố' + (run.divisor ? ' (ước ' + run.divisor + ').' : '.'));
      }
    }
    return;
  }

  if (lab31Scen === 'pow') {
    const steps = run.steps;
    const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
    const bits = run.bits;
    $('lab31ZoneLabel').innerHTML = 'Bình phương liên tiếp <span class="l15-hint">— xét từng bit của b từ phải sang trái; bit 1 thì nhân vào kết quả</span>';
    let stage = '<div class="labv-bits">';
    for (let idx = 0; idx < bits.length; idx++) {
      const i = bits.length - 1 - idx;
      let cls = 'labv-bit' + (bits[idx] === '1' ? ' is-one' : '');
      if (stepping) {
        if (step.type === 'bit' && step.i === i) cls += ' is-current';
        else if (step.type === 'done' || (step.type === 'bit' && step.i > i)) cls += ' is-done';
        else cls += ' is-pending';
      }
      stage += '<span class="' + cls + '"><b>' + bits[idx] + '</b><small>2^' + i + '</small></span>';
    }
    stage += '</div>';
    $('lab31Stage').innerHTML = stage;
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'long long', name: 'kq (res)', value: stepping && step.type === 'bit' ? step.resAfter : (stepping ? run.result : '?'), cls: stepping ? 'is-current' : '', tag: 'kết quả đang nhân' },
      { type: 'long long', name: 'a (base)', value: stepping && step.type === 'bit' ? step.baseAfter : '?', cls: stepping ? 'is-filled' : '', tag: 'bình phương mỗi bước' },
      { type: 'int', name: 'bit', value: stepping && step.type === 'bit' ? step.bit : '?', cls: stepping && step.type === 'bit' ? 'is-current' : '', tag: 'bit đang xét' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'done' ? 8 : (step.bit === 1 ? 4 : 5)) : -1);
    if (stepping) {
      if (step.type === 'bit') {
        bubble.innerHTML = 'Bit ' + step.i + ' của b = ' + lab31PowB + ' là <b>' + step.bit + '</b> (b = ' + bits + ' hệ nhị phân). ' +
          (step.bit === 1
            ? 'Bit 1 nên nhân vào kết quả: <code>kq = ' + step.resBefore + ' × ' + step.baseBefore + ' % ' + lab31PowM + ' = ' + step.resAfter + '</code>.'
            : 'Bit 0 nên bỏ qua, kq giữ nguyên ' + step.resAfter + '.') +
          ' Rồi bình phương cơ số: <code>a = ' + step.baseBefore + ' × ' + step.baseBefore + ' % ' + lab31PowM + ' = ' + step.baseAfter + '</code> cho bit tiếp theo. Lấy mod sau mỗi phép nhân để số không phình.';
        result.innerHTML = 'Đang nhân theo bit — khoảng ' + bits.length + ' bước cho b = ' + lab31PowB + ', b tới 10^18 cũng chỉ khoảng 60 bước.';
      } else {
        bubble.innerHTML = 'Xét hết bit: <code>' + lab31PowA + '^' + lab31PowB + ' mod ' + lab31PowM + ' = ' + run.result + '</code>. Bài giảng: 3^100 mod 1000 = 1 — lũy thừa nhanh tính trong khoảng 7 bước thay vì 100 lần nhân.';
        result.innerHTML = '<b>Bước giải mẫu:</b> ' + lab31PowA + '^' + lab31PowB + ' mod ' + lab31PowM + ' = <b>' + run.result + '</b>.';
      }
    }
    return;
  }

  if (lab31Scen === 'ways') {
    const steps = run.steps;
    const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
    $('lab31ZoneLabel').innerHTML = 'Điền ways[i] <span class="l15-hint">— ways[i] = ways[i−1] + ways[i−2], bài lớn xây từ bài nhỏ</span>';
    let stage = '<div class="labt-cells">';
    for (let i = 0; i <= lab31StairsN; i++) {
      let cls = 'labt-cell';
      let val = '?';
      if (stepping) {
        const reached = steps.findIndex((s) => s.i === i) <= tracePos;
        if (reached) { val = run.ways[i]; cls += step && step.i === i && step.type !== 'done' ? ' is-current' : ' is-done'; }
      }
      stage += '<span class="' + cls + '"><small>ways[' + i + ']</small>' + val + '</span>';
    }
    stage += '</div>';
    $('lab31Stage').innerHTML = stage;
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'i', value: stepping && step.i !== undefined ? step.i : '?', cls: stepping ? 'is-current' : '', tag: 'bậc đang tính' },
      { type: 'long long', name: 'ways[i]', value: stepping && step.val !== undefined ? step.val : '?', cls: stepping ? 'is-current' : '', tag: 'số cách tới bậc i' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'base' ? 1 : step.type === 'done' ? 3 : 3) : -1);
    if (stepping) {
      if (step.type === 'base') {
        bubble.innerHTML = step.i === 0
          ? 'Trường hợp nền: <code>ways[0] = 1</code> — đang ở chân cầu thang có đúng 1 cách (không bước nào). Nền đúng thì các bậc sau mới đúng.'
          : '<code>ways[1] = 1</code> — lên 1 bậc chỉ có một cách: bước 1 bậc.';
        result.innerHTML = 'Đang đặt nền cho DP đếm.';
      } else if (step.type === 'fill') {
        bubble.innerHTML = 'Tới bậc ' + step.i + ': bước cuối là 1 bậc thì còn ' + (step.i - 1) + ' bậc (' + step.a + ' cách), là 2 bậc thì còn ' + (step.i - 2) + ' bậc (' + step.b + ' cách). Cộng lại: <code>ways[' + step.i + '] = ' + step.a + ' + ' + step.b + ' = ' + step.val + '</code>.';
        result.innerHTML = 'Đang đếm — mỗi ô là tổng hai ô trước, như Fibonacci.';
      } else {
        bubble.innerHTML = 'Có <b>' + run.result + ' cách</b> lên ' + lab31StairsN + ' bậc. ways[n] chính là Fibonacci dịch chỉ số: ways[5] = 8 = f(6). Đệ quy không ghi nhớ sẽ tính lại rất nhiều lần — DP ghi nhớ từng ways[i] nên chỉ O(n).';
        result.innerHTML = '<b>Bước giải mẫu:</b> ways[' + lab31StairsN + '] = <b>' + run.result + '</b> cách.';
      }
    }
    return;
  }

  if (lab31Scen === 'grid') {
    const steps = run.steps;
    const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
    const r = lab31GridR;
    const c = lab31GridC;
    $('lab31ZoneLabel').innerHTML = 'Điền dp trên lưới ' + r + ' × ' + c + ' <span class="l15-hint">— mỗi ô bằng ô trên cộng ô trái</span>';
    let stage = '<div class="labw-table-wrap"><table class="labw-table"><tbody>';
    for (let i = 0; i < r; i++) {
      stage += '<tr>';
      for (let j = 0; j < c; j++) {
        let cls = 'is-pending';
        let val = '?';
        if (stepping) {
          const idx = i * c + j;
          if (idx < tracePos || (step.type === 'fill' && idx <= tracePos)) { cls = ''; val = run.dp[i][j]; }
          if (step.type === 'fill' && step.i === i && step.j === j) cls = 'is-current';
          if (step.type === 'fill' && ((i === step.i - 1 && j === step.j) || (i === step.i && j === step.j - 1))) cls = 'is-src';
          if (step.type === 'done') { cls = (i === r - 1 && j === c - 1) ? 'is-final' : ''; val = run.dp[i][j]; }
        }
        stage += '<td class="' + cls + '">' + val + '</td>';
      }
      stage += '</tr>';
    }
    stage += '</tbody></table></div>';
    $('lab31Stage').innerHTML = stage;
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'i, j', value: stepping && step.type === 'fill' ? step.i + ', ' + step.j : '?', cls: stepping ? 'is-current' : '', tag: 'ô đang điền' },
      { type: 'long long', name: 'dp[i][j]', value: stepping && step.type === 'fill' ? step.val : (stepping ? run.result : '?'), cls: stepping ? 'is-current' : '', tag: 'số đường tới ô này' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? 3 : -1);
    if (stepping) {
      if (step.type === 'fill') {
        bubble.innerHTML = (step.i === 0 && step.j === 0)
          ? 'Ô bắt đầu (0, 0): <code>dp[0][0] = 1</code> — robot đang ở điểm xuất phát có đúng 1 cách (chưa đi bước nào).'
          : 'Ô (' + step.i + ', ' + step.j + '): tới đây chỉ từ ô trên (' + (step.up === null ? 'không có' : step.up + ' đường') + ') hoặc ô trái (' + (step.left === null ? 'không có' : step.left + ' đường') + '): <code>dp[' + step.i + '][' + step.j + '] = ' + (step.up || 0) + ' + ' + (step.left || 0) + ' = ' + step.val + '</code>. Hàng đầu và cột đầu chỉ có 1 cách đi dọc biên.';
        result.innerHTML = 'Đang điền lưới — mỗi ô cộng hai ô nguồn viền đứt.';
      } else {
        bubble.innerHTML = 'Ô đích (' + (r - 1) + ', ' + (c - 1) + ') có <b>' + run.result + ' đường đi</b>. Nếu đề đổi thành tìm đường ngắn nhất trên lưới không trọng số thì dấu hiệu đổi sang BFS — cùng là lưới nhưng câu hỏi khác nhau thì thuật toán khác nhau.';
        result.innerHTML = '<b>Bước giải mẫu:</b> số đường đi trên lưới ' + r + ' × ' + c + ' là <b>' + run.result + '</b>.';
      }
    }
    return;
  }

  if (lab31Scen === 'dijkstra') {
    const steps = run.steps;
    const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
    const distNow = stepping ? (step.type === 'done' ? run.dist : step.dist) : [0, 0, Infinity, Infinity, Infinity, Infinity];
    const settledNow = stepping ? (step.type === 'done' ? [false, true, true, true, true, true] : step.settled) : [false, false, false, false, false, false];
    $('lab31ZoneLabel').innerHTML = 'Dijkstra từ đỉnh 1 tới đỉnh 5 <span class="l15-hint">— sửa trọng số từng cạnh; chốt đỉnh dist nhỏ nhất rồi nới lỏng</span>';
    let stage = '<div class="labv-chips">';
    for (let v = 1; v <= 5; v++) {
      const dv = distNow[v];
      let cls = 'labv-chip';
      if (stepping && step.type === 'settle' && step.u === v) cls += ' is-new';
      else if (settledNow[v]) cls += ' is-settled';
      else if (!stepping || dv === Infinity) cls += ' is-pending';
      stage += '<span class="' + cls + '">đỉnh ' + v + ': ' + (!stepping ? '?' : (dv === Infinity ? '∞' : dv)) + (v === 5 ? ' (đích)' : '') + '</span>';
    }
    stage += '</div><div class="labv-edges">';
    LAB31_EDGES.forEach((e, i) => {
      let cls = 'labv-edge';
      if (stepping && step.type === 'settle') {
        const rel = step.relax.find((x) => (x.u === e[0] && x.v === e[1]) || (x.u === e[1] && x.v === e[0]));
        if (rel) cls += rel.improved ? ' is-improved' : ' is-relax';
        else cls += ' is-dim';
      }
      if (stepping && step.type === 'done' && run.path.length > 1) {
        const onPath = run.path.some((p, pi) => pi + 1 < run.path.length && ((p === e[0] && run.path[pi + 1] === e[1]) || (p === e[1] && run.path[pi + 1] === e[0])));
        if (onPath) cls = 'labv-edge is-path';
      }
      stage += '<span class="' + cls + '">' + e[0] + '–' + e[1] + ': <input type="number" data-edge="' + i + '" value="' + lab31Weights[i] + '" min="1" max="99" step="1" ' + (stepping ? 'disabled ' : '') + 'aria-label="Trọng số cạnh ' + e[0] + ' ' + e[1] + '"></span>';
    });
    stage += '</div>';
    $('lab31Stage').innerHTML = stage;
    $('lab31Stage').querySelectorAll('input[data-edge]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const raw = inp.value.trim();
        if (!/^\d+$/.test(raw)) return;
        const v = parseInt(raw, 10);
        if (v < 1 || v > 99) return;
        lab31Weights[parseInt(inp.dataset.edge, 10)] = v;
        if (lab31Stepper) lab31Stepper.reset();
        lab31Render();
      });
      inp.addEventListener('change', () => {
        let v = parseInt(inp.value, 10);
        if (isNaN(v)) v = lab31Weights[parseInt(inp.dataset.edge, 10)];
        lab31Weights[parseInt(inp.dataset.edge, 10)] = Math.max(1, Math.min(99, v));
        if (lab31Stepper) lab31Stepper.reset();
        lab31Render();
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    });
    $('lab31Vars').innerHTML = labqVarsHtml([
      { type: 'int', name: 'u (vừa chốt)', value: stepping && step.type === 'settle' ? step.u : '?', cls: stepping && step.type === 'settle' ? 'is-current' : '', tag: 'dist nhỏ nhất chưa chốt' },
      { type: 'long long', name: 'dist[5]', value: stepping && step.type === 'done' ? (run.dist[5] === Infinity ? '∞ (không tới được)' : run.dist[5]) : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: 'đường ngắn nhất tới đích' },
      { type: 'đường đi', name: 'path', value: stepping && step.type === 'done' ? (run.path.length ? run.path.join(' → ') : 'không có') : '?', cls: stepping && step.type === 'done' ? 'is-filled' : '', tag: 'truy vết từ đỉnh đích' },
    ]);
    $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'done' ? 3 : step.type === 'init' ? 0 : 2) : -1);
    if (stepping) {
      if (step.type === 'init') {
        bubble.innerHTML = 'Khởi tạo: <code>dist[1] = 0</code>, các đỉnh còn lại dist = ∞ (chưa biết đường). Mỗi vòng chọn đỉnh chưa chốt có dist nhỏ nhất — trọng số dương nên dist đó đã là cuối cùng.';
        result.innerHTML = 'Đang chạy Dijkstra — chip xanh đậm là đỉnh đã chốt.';
      } else if (step.type === 'settle') {
        const relText = step.relax.map((x) =>
          'cạnh ' + x.u + '–' + x.v + ' (w=' + x.w + '): ' + step.du + ' + ' + x.w + ' = ' + x.nd + (x.improved ? ' → dist[' + x.v + '] = ' + x.nd + ' (cập nhật)' : ' → không tốt hơn dist[' + x.v + '] hiện tại')).join('; ');
        bubble.innerHTML = 'Chốt đỉnh <b>' + step.u + '</b> với dist = ' + step.du + ' (nhỏ nhất trong các đỉnh chưa chốt). ' +
          (step.u === 5 ? 'Đỉnh đích đã được chốt — dist[5] là đáp án cuối cùng, dừng tại đây.' : 'Nới lỏng các cạnh kề: ' + relText + '.');
        result.innerHTML = 'Đang chạy Dijkstra — cạnh xanh đậm vừa cập nhật được dist tốt hơn.';
      } else {
        bubble.innerHTML = run.path.length
          ? 'Đường ngắn nhất từ 1 tới 5 dài <b>' + run.dist[5] + '</b>: ' + run.path.join(' → ') + '. BFS đếm cạnh có thể chọn đường ít cạnh hơn nhưng dài hơn — có trọng số thì phải Dijkstra.'
          : 'Đỉnh 5 không tới được từ đỉnh 1 với các cạnh hiện tại — dist[5] vẫn ∞. Phải xử lý trường hợp này thay vì in ra số vô cùng.';
        result.innerHTML = '<b>Bước giải mẫu:</b> dist[5] = <b>' + (run.dist[5] === Infinity ? '∞' : run.dist[5]) + '</b>' + (run.path.length ? ', đường: ' + run.path.join(' → ') + '.' : '.');
      }
    }
    return;
  }

  /* --- composite --- */
  const steps = run.steps;
  const step = stepping ? steps[Math.min(tracePos, steps.length - 1)] : null;
  $('lab31ZoneLabel').innerHTML = 'Ba mảnh ghép lại <span class="l15-hint">— sàng, cộng dồn, rồi Euclid</span>';
  let stage = '';
  if (!stepping || step.type === 'sieve') {
    const sieveStep = stepping && step.type === 'sieve' ? step : null;
    stage = lab31SieveStageHtml(Math.max(2, lab31CompN), sieveStep ? { p: sieveStep.p, multiples: sieveStep.multiples, newly: sieveStep.newly, crossedAfter: sieveStep.crossedAfter } : null, stepping, false);
    if (lab31CompN < 2) stage = '<p class="labt-note">n = ' + lab31CompN + ' &lt; 2: sàng không có số nào để xét — danh sách nguyên tố rỗng.</p>';
  } else {
    stage = '<div class="labv-chips">' + (run.primes.length
      ? run.primes.map((p) => '<span class="labv-chip is-found">' + p + '</span>').join('')
      : '<span class="labv-empty">không có số nguyên tố nào</span>') + '</div>';
    if (step.type === 'gcd' || step.type === 'done') {
      stage += '<div class="labt-cells">';
      const pairs = [[lab31CompN, run.tong]];
      steps.forEach((s) => { if (s.type === 'gcd') pairs.push([s.b, s.r]); });
      pairs.forEach((p, i) => {
        const shown = step.type === 'done' || i <= steps.slice(0, tracePos + 1).filter((s) => s.type === 'gcd').length;
        stage += '<span class="labt-cell' + (shown ? ' is-done' : '') + '">gcd(' + (shown ? p[0] + ', ' + p[1] : '?, ?') + ')</span>';
        if (i < pairs.length - 1) stage += '<span class="labt-arrow" aria-hidden="true">→</span>';
      });
      stage += '</div>';
    }
  }
  $('lab31Stage').innerHTML = stage;
  $('lab31Vars').innerHTML = labqVarsHtml([
    { type: 'long long', name: 'dem', value: stepping && (step.type === 'sum' || step.type === 'gcd' || step.type === 'done') ? run.dem : '?', cls: stepping && step.type === 'sum' ? 'is-current' : '', tag: 'số nguyên tố <= n' },
    { type: 'long long', name: 'tong', value: stepping && (step.type === 'sum' || step.type === 'gcd' || step.type === 'done') ? run.tong : '?', cls: stepping && step.type === 'sum' ? 'is-current' : '', tag: 'tổng các nguyên tố' },
    { type: 'long long', name: 'gcd(n, tong)', value: stepping && step.type === 'done' ? run.g : '?', cls: stepping && step.type === 'done' ? 'is-current' : '', tag: 'mảnh Euclid' },
  ]);
  $('lab31Code').innerHTML = labqCodeHtml(lines, stepping ? (step.type === 'sieve' ? 0 : step.type === 'sum' ? 1 : 2) : -1);
  if (stepping) {
    if (step.type === 'sieve') {
      bubble.innerHTML = 'Mảnh 1 — sàng: p = ' + step.p + ' gạch các bội từ ' + (step.p * step.p) + (step.newly.length ? ', vừa gạch ' + step.newly.join(', ') + '.' : '.') + ' Sàng một lượt cho cả danh sách nguyên tố tới ' + lab31CompN + '.';
      result.innerHTML = 'Đang chạy mảnh sàng của bài tổng hợp.';
    } else if (step.type === 'sum') {
      bubble.innerHTML = 'Mảnh 2 — cộng dồn: nguyên tố tới ' + lab31CompN + ' là [' + run.primes.join(', ') + '], đếm được <b>' + run.dem + '</b> số, tổng = ' + run.primes.join(' + ') + ' = <b>' + run.tong + '</b>.';
      result.innerHTML = 'Đã có dem và tong — còn mảnh Euclid cuối cùng.';
    } else if (step.type === 'gcd') {
      bubble.innerHTML = 'Mảnh 3 — Euclid: <code>' + step.a + ' % ' + step.b + ' = ' + step.r + '</code> nên <code>gcd(' + step.a + ', ' + step.b + ') = gcd(' + step.b + ', ' + step.r + ')</code>.';
      result.innerHTML = 'Đang chạy Euclid trên (n, tong).';
    } else {
      bubble.innerHTML = 'Ghép ba mảnh: in ra <code>' + run.dem + ' ' + run.tong + ' ' + run.g + '</code>. Bài giảng chạy tay n = 20 cho 8 77 1; test biên n = 1 cho 0 0 1 vì gcd(1, 0) = 1.';
      result.innerHTML = '<b>Bước giải mẫu:</b> n = ' + lab31CompN + ' → <b>' + run.dem + ' ' + run.tong + ' ' + run.g + '</b>.';
    }
  }
}
function lab31Render(stepPos) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  labzSegSync('lab31ScenSeg', 'scen', lab31Scen);
  $('lab31GcdParams').hidden = lab31Scen !== 'gcd';
  $('lab31SieveParams').hidden = lab31Scen !== 'sieve';
  $('lab31TrialParams').hidden = lab31Scen !== 'trial';
  $('lab31PowParams').hidden = lab31Scen !== 'pow';
  $('lab31StairsParams').hidden = lab31Scen !== 'ways';
  $('lab31GridParams').hidden = lab31Scen !== 'grid';
  $('lab31CompParams').hidden = lab31Scen !== 'composite';
  const scen = LAB31_SCEN[lab31Scen];
  const bubble = $('lab31Bubble');
  const result = $('lab31Result');
  const total = lab31Total();
  const lastStep = stepping && stepPos === total - 1;
  const revealed = stepping && stepPos >= 1; /* từ bước chốt thuật toán trở đi mới lộ đáp án nhận dạng */
  $('lab31Problem').innerHTML = (stepping ? scen.marked : esc(scen.problem)) +
    '<span class="labv-limit">' + esc(scen.limit) + '</span>';
  const pick = lab31Pick[lab31Scen];
  $('lab31Choices').innerHTML = scen.options.map((o, i) => {
    let cls = 'labv-choice';
    if (revealed && o.ok) cls += ' is-correct';
    else if (revealed && pick === i && !o.ok) cls += ' is-wrongpick';
    else if (pick === i) cls += ' is-picked';
    return '<button type="button" class="' + cls + '" data-choice="' + i + '" aria-pressed="' + (pick === i ? 'true' : 'false') + '">' +
      esc(o.label) + (revealed ? '<small>' + esc(o.why) + '</small>' : '') + '</button>';
  }).join('');
  $('lab31Choices').querySelectorAll('button[data-choice]').forEach((b) => {
    b.addEventListener('click', () => {
      lab31Pick[lab31Scen] = parseInt(b.dataset.choice, 10);
      lab31Render(stepping ? stepPos : undefined);
    });
  });

  if (!stepping) {
    $('lab31Info').textContent = 'Bước 0 / ' + total;
    lab31TraceRender(-1);
    bubble.innerHTML = 'Tình huống: <b>' + scen.title + '</b>. Đọc đề và gạch chân đầu vào, đầu ra, giới hạn. Dấu hiệu nhận dạng nằm ở từ khóa nào, và giới hạn ép chọn thuật toán nào? Hãy bấm chọn một thuật toán ở trên, rồi <b>Chạy từng bước</b> để Thầy gạch chân dấu hiệu và chạy bước giải mẫu — hoặc <b>Hiện đáp án</b> để xem ngay.';
    result.innerHTML = LAB_STEP0_RESULT;
    return;
  }
  $('lab31Info').textContent = 'Bước ' + (stepPos + 1) + ' / ' + total;
  if (stepPos === 0) {
    lab31TraceRender(-1);
    bubble.innerHTML = '<b>Gạch chân dấu hiệu:</b> ' + scen.sign;
    result.innerHTML = 'Đã gạch chân dấu hiệu và giới hạn — bước tiếp theo chốt thuật toán.';
    return;
  }
  if (stepPos === 1) {
    lab31TraceRender(-1);
    const correct = scen.options.findIndex((o) => o.ok);
    let feedback;
    if (pick === undefined) {
      feedback = 'Em chưa chọn đáp án nào — không sao, Thầy chốt luôn: thuật toán đúng là <b>' + scen.algo + '</b>.';
    } else if (pick === correct) {
      feedback = '<b>Em chọn đúng!</b> Thuật toán đúng là <b>' + scen.algo + '</b>.';
    } else {
      feedback = 'Em chọn "' + esc(scen.options[pick].label) + '" — chưa đúng: ' + esc(scen.options[pick].why) + ' Thuật toán đúng là <b>' + scen.algo + '</b>.';
    }
    bubble.innerHTML = feedback + ' ' + esc(scen.options[correct].why) + ' Giờ chạy bước giải mẫu ngắn để thấy thuật toán làm việc thật.';
    result.innerHTML = 'Thuật toán đã chốt: <b>' + scen.algo + '</b>. Các bước tiếp theo chạy giải mẫu.';
    return;
  }
  if (lastStep) {
    lab31TraceRender(lab31TraceLen() - 1);
    const traceResult = result.innerHTML;
    bubble.innerHTML = 'Tổng kết quy trình: đọc đề và gạch chân giới hạn → nhận dạng dấu hiệu → chọn thuật toán theo giới hạn → code sạch → test ví dụ, test biên, test lớn rồi mới nộp. ' + scen.edge + ' Code chạy đúng ví dụ mẫu chưa đủ — lỗi thường ẩn ở test biên và test lớn như tràn số hay quá thời gian.';
    result.innerHTML = traceResult + '<br><b>Thuật toán:</b> tình huống "' + scen.title + '" dùng <b>' + scen.algo + '</b>. ' + scen.edge;
    return;
  }
  lab31TraceRender(stepPos - 2);
}
function lab31Changed(sync) {
  if (sync) lab31SyncInputs();
  if (lab31Stepper) lab31Stepper.reset();
  lab31Render();
}
function lab31SyncInputs() {
  $('lab31GcdA').value = lab31GcdA;
  $('lab31GcdB').value = lab31GcdB;
  $('lab31SieveN').value = lab31SieveN;
  $('lab31TrialN').value = lab31TrialN;
  $('lab31PowA').value = lab31PowA;
  $('lab31PowB').value = lab31PowB;
  $('lab31PowM').value = lab31PowM;
  $('lab31StairsN').value = lab31StairsN;
  $('lab31GridR').value = lab31GridR;
  $('lab31GridC').value = lab31GridC;
  $('lab31CompN').value = lab31CompN;
}
function lab31Destroy() {
  if (lab31Stepper) { lab31Stepper.destroy(); lab31Stepper = null; }
}
function lab31Init() {
  if (!$('lab31Stage')) return;
  lab31Destroy();
  lab31Stepper = makeLabStepper({
    btn: $('lab31Step'), backBtn: $('lab31Back'), resetBtn: $('lab31Reset'), revealBtn: $('lab31Reveal'),
    total: () => lab31Total(),
    onStep: (i) => lab31Render(i),
    onReset: () => lab31Render(),
  });
  document.querySelectorAll('#lab31ScenSeg button').forEach((b) => {
    b.addEventListener('click', () => { lab31Scen = b.dataset.scen; lab31Changed(false); });
  });
  bindLabNum($('lab31GcdA'), { min: 0, max: 999999999, get: () => lab31GcdA, set: (v) => { lab31GcdA = v; lab31Changed(false); } });
  bindLabNum($('lab31GcdB'), { min: 0, max: 999999999, get: () => lab31GcdB, set: (v) => { lab31GcdB = v; lab31Changed(false); } });
  bindLabNum($('lab31SieveN'), { min: 2, max: 40, get: () => lab31SieveN, set: (v) => { lab31SieveN = v; lab31Changed(false); } });
  bindLabNum($('lab31TrialN'), { min: 0, max: 10000, get: () => lab31TrialN, set: (v) => { lab31TrialN = v; lab31Changed(false); } });
  bindLabNum($('lab31PowA'), { min: 0, max: 999999999, get: () => lab31PowA, set: (v) => { lab31PowA = v; lab31Changed(false); } });
  bindLabNum($('lab31PowM'), { min: 1, max: 2000000000, get: () => lab31PowM, set: (v) => { lab31PowM = v; lab31Changed(false); } });
  bindLabNum($('lab31StairsN'), { min: 0, max: 20, get: () => lab31StairsN, set: (v) => { lab31StairsN = v; lab31Changed(false); } });
  bindLabNum($('lab31GridR'), { min: 1, max: 6, get: () => lab31GridR, set: (v) => { lab31GridR = v; lab31Changed(false); } });
  bindLabNum($('lab31GridC'), { min: 1, max: 6, get: () => lab31GridC, set: (v) => { lab31GridC = v; lab31Changed(false); } });
  bindLabNum($('lab31CompN'), { min: 1, max: 40, get: () => lab31CompN, set: (v) => { lab31CompN = v; lab31Changed(false); } });
  const powB = $('lab31PowB');
  powB.addEventListener('input', () => {
    const v = powB.value.replace(/[^0-9]/g, '').slice(0, 19);
    if (v !== powB.value) powB.value = v;
    if (!v) return;
    lab31PowB = v.replace(/^0+(?=\d)/, '');
    lab31Changed(false);
  });
  powB.addEventListener('change', () => { powB.value = lab31PowB; });
  powB.addEventListener('keydown', (e) => { if (e.key === 'Enter') powB.blur(); });
  $('lab31PresetComp').addEventListener('click', () => { lab31Scen = 'composite'; lab31CompN = 20; lab31Changed(true); });
  $('lab31PresetEdge').addEventListener('click', () => { lab31Scen = 'composite'; lab31CompN = 1; lab31Changed(true); });
  $('lab31PresetPow').addEventListener('click', () => { lab31Scen = 'pow'; lab31PowA = 3; lab31PowB = '100'; lab31PowM = 1000; lab31Changed(true); });
  $('lab31PresetTrialPrime').addEventListener('click', () => { lab31Scen = 'trial'; lab31TrialN = 97; lab31Changed(true); });
  lab31SyncInputs();
  lab31Render();
}

/* Bảng lab theo lesson id — điểm gắn duy nhất cho các đợt nhân rộng sau:
   thêm bài mới chỉ cần một dòng { html, init, destroy } ở đây; pill
   "Thử tham số" trỏ tới #sec-lab<id>, lab chèn sau "Chạy tay từng bước",
   init chạy sau nút Copy mã, destroy gọi ở mọi chỗ gỡ thân bài. */
const LESSON_LABS = {
  1: { html: lab1LabHtml, init: lab1Init, destroy: lab1Destroy },
  2: { html: lab2LabHtml, init: lab2Init, destroy: lab2Destroy },
  3: { html: lab3LabHtml, init: lab3Init, destroy: lab3Destroy },
  4: { html: lab4LabHtml, init: lab4Init, destroy: lab4Destroy },
  5: { html: lab5LabHtml, init: lab5Init, destroy: lab5Destroy },
  6: { html: lab6LabHtml, init: lab6Init, destroy: lab6Destroy },
  7: { html: lab7LabHtml, init: lab7Init, destroy: lab7Destroy },
  8: { html: lab8LabHtml, init: lab8Init, destroy: lab8Destroy },
  9: { html: lab9LabHtml, init: lab9Init, destroy: lab9Destroy },
  10: { html: lab10LabHtml, init: lab10Init, destroy: lab10Destroy },
  11: { html: lab11LabHtml, init: lab11Init, destroy: lab11Destroy },
  12: { html: lab12LabHtml, init: lab12Init, destroy: lab12Destroy },
  13: { html: lab13LabHtml, init: lab13Init, destroy: lab13Destroy },
  14: { html: lab14LabHtml, init: lab14Init, destroy: lab14Destroy },
  15: { html: l15LabHtml, init: l15InitLabs, destroy: l15DestroyLabs },
  16: { html: lab16LabHtml, init: lab16Init, destroy: lab16Destroy },
  17: { html: lab17LabHtml, init: lab17Init, destroy: lab17Destroy },
  18: { html: lab18LabHtml, init: lab18Init, destroy: lab18Destroy },
  19: { html: lab19LabHtml, init: lab19Init, destroy: lab19Destroy },
  20: { html: lab20LabHtml, init: lab20Init, destroy: lab20Destroy },
  21: { html: lab21LabHtml, init: lab21Init, destroy: lab21Destroy },
  23: { html: lab23LabHtml, init: lab23Init, destroy: lab23Destroy },
  22: { html: lab22LabHtml, init: lab22Init, destroy: lab22Destroy },
  24: { html: lab24LabHtml, init: lab24Init, destroy: lab24Destroy },
  25: { html: lab25LabHtml, init: lab25Init, destroy: lab25Destroy },
  26: { html: lab26LabHtml, init: lab26Init, destroy: lab26Destroy },
  27: { html: lab27LabHtml, init: lab27Init, destroy: lab27Destroy },
  28: { html: lab28LabHtml, init: lab28Init, destroy: lab28Destroy },
  29: { html: lab29LabHtml, init: lab29Init, destroy: lab29Destroy },
  30: { html: lab30LabHtml, init: lab30Init, destroy: lab30Destroy },
  31: { html: lab31LabHtml, init: lab31Init, destroy: lab31Destroy },
};
function lessonLab(l) { return LESSON_LABS[l.id] || null; }
function destroyLessonLabs() {
  Object.keys(LESSON_LABS).forEach((id) => LESSON_LABS[id].destroy());
}

async function openLesson(id) {
  stopAutoplay();
  if (!isUnlocked(id)) return;
  const lesson = await api('/api/lessons/' + id);
  state.currentLesson = lesson;
  // Lesson already passed: show the full lesson at once, no need to
  // click through Teacher Sinh's narration again. The student can still
  // press "Câu trước" to re-read the narration if they want.
  const done = state.progress[id] && state.progress[id].passed;
  state.narrationIdx = done ? lesson.narration.length - 1 : 0;
  state.quiz = null;
  stageCodeShownLines = 0;
  stopStageCodeTyping();
  destroyLessonLabs();
  renderLesson();
  showView('lesson');
  loadPracticeFor(id);
}

/* --- Sân khấu bài học bền vững ---
   Khung sân khấu (gồm hai thẻ ảnh Thầy Sinh smile/blink chồng khít) chỉ
   dựng một lần cho mỗi bài; chuyển câu giảng (Câu tiếp/Câu trước/Tự chạy)
   chỉ cập nhật lời thoại, cửa sổ mã minh họa, minh họa theo câu và thanh
   tiến trình. Trước đây renderLesson() ghi lại toàn bộ innerHTML mỗi bước
   nên thẻ ảnh Thầy bị tạo lại, trình duyệt giải mã/vẽ lại gây chớp biến
   mất rồi tải lại. Nút ảnh Thầy còn được giữ nguyên khi sang bài khác. */
let lessonStageId = null;
let lessonStageEls = null;
let lessonVisualKey = null;
let lessonIllKey = null;
let lessonBodyShown = false;

function buildLessonStage(l) {
  const box = $('lessonBox');
  const oldStack = box.querySelector('.teacher-stack');
  const n = l.narration;
  const lab = lessonLab(l);
  box.innerHTML = `
    <div class="stage" id="lessonStage" style="background-image: url('${backgroundFor(l)}')">
      <div class="stage-inner">
        <div class="title-banner">
          <h2>Bài ${l.id}. ${esc(l.title)}</h2>
          <p class="stage-sub">Phần ${l.part}<br>${n.length} câu giảng và ${l.quiz.length} câu trắc nghiệm</p>
        </div>
        <div class="stage-mid">
          <div class="visual-card" id="lessonVisualCard"></div>
          <div class="teacher-wrap">
            <div class="teacher-stack">
              <img src="/img/teacher-smile.png" alt="Thầy Sinh" class="teacher-img" decoding="async">
              <img src="/img/teacher-blink.png" alt="" aria-hidden="true" class="teacher-blink-img" decoding="async">
            </div>
          </div>
        </div>
        <div class="dialogue">
          <span class="namebox">Thầy Sinh</span>
          <p class="dialogue-text" id="dialogueText"></p>
          <div class="dialogue-footer">
            <button class="btn" id="narrPrev" hidden>Câu trước</button>
            <button class="btn primary" id="narrNext">Câu tiếp theo</button>
            <button class="btn" id="autoPlayBtn">Tự chạy</button>
            <span class="step-label" id="narrStepLabel"></span>
            <div class="progress"><div class="progress-fill" id="narrProgressFill"></div></div>
          </div>
        </div>
        <div class="pill-row" id="lessonPillRow" hidden>
          <a class="pill" href="#sec-theory">1. Lý thuyết</a>
          ${lab ? `<a class="pill" href="#sec-lab${l.id}">Thử tham số</a>` : ''}
          <a class="pill" href="#sec-code">2. Mã mẫu đầy đủ</a>
          <a class="pill" href="#sec-quiz">3. Trắc nghiệm</a>
          <a class="pill" href="#sec-practice">4. Thực hành</a>
        </div>
      </div>
    </div>
    <div id="lessonBodyBox"></div>`;
  // Giữ nguyên nút ảnh Thầy cũ (đã nạp/giải mã xong) khi sang bài khác.
  if (oldStack) box.querySelector('.teacher-stack').replaceWith(oldStack);
  lessonStageEls = {
    visual: $('lessonVisualCard'),
    dialogueText: $('dialogueText'),
    prev: $('narrPrev'),
    next: $('narrNext'),
    auto: $('autoPlayBtn'),
    step: $('narrStepLabel'),
    progress: $('narrProgressFill'),
    pills: $('lessonPillRow'),
    body: $('lessonBodyBox'),
  };
  // Nạp + giải mã sẵn hai ảnh Thầy để chớp mắt không chờ tải.
  box.querySelectorAll('.teacher-stack img').forEach((img) => {
    if (img.decode) img.decode().catch(() => {});
  });
  lessonStageEls.next.addEventListener('click', () => {
    const cur = state.currentLesson;
    if (!cur) return;
    stopAutoplay(); // manual navigation pauses auto-play
    if (state.narrationIdx < cur.narration.length - 1) {
      state.narrationIdx++;
      renderLesson();
    } else {
      const theory = $('sec-theory');
      if (theory) theory.scrollIntoView({ behavior: REDUCED_MOTION ? 'auto' : 'smooth' });
    }
  });
  lessonStageEls.prev.addEventListener('click', () => {
    stopAutoplay();
    if (state.narrationIdx > 0) state.narrationIdx--;
    renderLesson();
  });
  lessonStageEls.auto.addEventListener('click', () => {
    const cur = state.currentLesson;
    if (!cur) return;
    if (state.autoplayOn) stopAutoplay();
    else if (state.narrationIdx < cur.narration.length - 1) startAutoplay();
  });
  lessonStageId = l.id;
  lessonVisualKey = null;
  lessonIllKey = null;
  lessonBodyShown = false;
}

/* Thẻ visual dùng chung mọi bài, dựng một lần cho mỗi bài: dải minh họa
   động luôn hiện với chiều cao cố định ở mọi câu giảng (câu không khớp
   minh họa riêng thì giữ minh họa gần nhất/minh họa chính kèm chip từ
   khóa câu hiện tại — xem stageIllustrationFor) nằm phía trên cửa sổ mã
   minh họa theo lời giảng. Chuyển câu chỉ cập nhật dải minh họa khi
   minh họa/từ khóa chính đổi — panel mã và ảnh Thầy không bị dựng lại,
   nên Thầy đứng yên, hiệu ứng gõ mã không bị cắt và bố cục không nhảy. */
function updateLessonVisual(l, idx) {
  const card = lessonStageEls.visual;
  if (lessonVisualKey !== 'stage-code') {
    card.innerHTML = `<div class="visual-title">Mã minh họa theo lời giảng</div>
      <div class="stage-ill is-on" id="stageIll" aria-hidden="false">
        <div class="stage-ill-inner" id="stageIllInner">
          <img class="stage-ill-img" id="stageIllImg" alt="" decoding="async">
          <p class="stage-ill-caption" id="stageIllCaption"></p>
        </div>
      </div>
      <pre class="board-code stage-code-window" id="stageTypingCode"></pre>`;
    lessonVisualKey = 'stage-code';
    lessonIllKey = null;
  }
  const match = stageIllustrationFor(l, idx);
  const key = match.ill.src + '|' + match.keyword.toLowerCase();
  if (key === lessonIllKey) return; // minh họa + từ khóa không đổi: không đụng DOM
  lessonIllKey = key;
  const strip = $('stageIll');
  const inner = $('stageIllInner');
  const img = $('stageIllImg');
  if (img.getAttribute('src') !== match.ill.src) img.src = match.ill.src;
  img.alt = 'Minh họa: ' + match.ill.caption;
  $('stageIllCaption').innerHTML = illustrationCaptionHtml(match.ill, match.keyword);
  strip.classList.add('is-on');
  strip.setAttribute('aria-hidden', 'false');
  // Chuyển cảnh mờ dần + trượt nhẹ mỗi lần minh họa/từ khóa đổi
  // (CSS tắt hẳn khi giảm chuyển động).
  inner.classList.remove('stage-ill-swap');
  void inner.offsetWidth;
  inner.classList.add('stage-ill-swap');
}

function renderLessonBody(l) {
  const lab = lessonLab(l);
  const fullCodeLines = l.code ? l.code.replace(/\s+$/, '').split('\n') : [];
  // Điểm gắn lab: mục "Thử thay đổi tham số" của bài (nếu có trong bảng
  // LESSON_LABS) chèn ngay sau "Chạy tay từng bước" trong thẻ #sec-theory,
  // trước thẻ mã đầy đủ; init chạy sau nút Copy mã ở dưới.
  // Dải minh họa chính nằm ở đầu mục lý thuyết, không đổi chữ lý thuyết.
  lessonStageEls.body.innerHTML = `
    <div class="lesson-body">
    <div class="card" id="sec-theory"><h3>1. Lý thuyết</h3>${theoryIllustrationHtml(l)}${renderTheory(l.theory)}
      <h3>Ví dụ</h3><p>${esc(l.example)}</p>
      <h3>Chạy tay từng bước</h3>
      <ol class="trace">${l.handTrace.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      ${lab ? lab.html() : ''}
    </div>
    <div class="card" id="sec-code">
      <div class="code-head"><h3>2. Mã mẫu đầy đủ</h3>
      <button class="btn copy-btn" id="copyCodeBtn">Copy mã</button></div>
      <p class="full-code-note">Toàn bộ ${fullCodeLines.length} dòng mã mẫu của bài — sân khấu phía trên chỉ hiện đoạn minh họa ngắn theo lời giảng.</p>
      <pre class="code-block full-code-block" id="fullCodeBlock"><code>${fullCodeLines.map((line) => `<span class="full-code-line">${line ? highlightCpp(line) : ' '}</span>`).join('')}</code></pre>
      <p><b>Input mẫu:</b></p><pre class="io-block">${esc(l.codeInput)}</pre>
      <p><b>Output:</b></p><pre class="io-block">${esc(l.codeOutput)}</pre>
    </div>
    <div class="card" id="sec-mistakes"><h3>Lỗi hay gặp</h3><ul>${l.mistakes.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
      <h3>Mẹo ghi nhớ</h3><p>${esc(l.tip)}</p></div>
    <div class="card" id="sec-quiz"><div id="quizBox"></div></div>
    <div class="card" id="sec-practice"><div id="practiceBox"><h3>4. Thực hành — Bài ${l.id}</h3><p class="muted">Đang tải bài tập…</p></div></div>
    </div>`;
  const copyBtn = $('copyCodeBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(l.code);
        copyBtn.textContent = '✓ Đã copy!';
      } catch (e) {
        copyBtn.textContent = 'Copy thất bại — bôi đen mã để copy tay';
      }
      setTimeout(() => { copyBtn.textContent = 'Copy mã'; }, 2000);
    });
  }
  if (lab) lab.init();
  renderQuiz();
  // practiceBox only exists from the last narration line onward, so
  // (re)load practice here — openLesson's earlier call found no box.
  loadPracticeFor(l.id);
}

function renderLesson() {
  const l = state.currentLesson;
  if (!l) return;
  const n = l.narration;
  const idx = state.narrationIdx;
  const last = idx >= n.length - 1;
  if (lessonStageId !== l.id || !lessonStageEls) {
    destroyLessonLabs();
    stopStageCodeTyping();
    buildLessonStage(l);
  }
  const els = lessonStageEls;
  updateLessonVisual(l, idx);
  els.dialogueText.textContent = n[idx];
  els.prev.hidden = idx <= 0;
  els.next.textContent = last ? 'Vào lý thuyết' : 'Câu tiếp theo';
  els.auto.textContent = state.autoplayOn ? 'Dừng' : 'Tự chạy';
  els.step.textContent = `Câu ${idx + 1}/${n.length}`;
  els.progress.style.width = Math.round(((idx + 1) / n.length) * 100) + '%';
  els.pills.hidden = !last;
  // Thân bài (lý thuyết/trắc nghiệm/thực hành) chỉ dựng khi tới câu cuối
  // và gỡ khi quay lại câu trước; ở yên câu cuối thì không đụng vào để
  // không mất trạng thái trắc nghiệm, lab và bài thực hành đang làm dở.
  if (last && !lessonBodyShown) {
    lessonBodyShown = true;
    renderLessonBody(l);
  } else if (!last && lessonBodyShown) {
    lessonBodyShown = false;
    destroyLessonLabs();
    els.body.innerHTML = '';
  }
  startLessonBlink();
  // Cửa sổ mã minh họa theo câu giảng cho mọi bài (khung chung).
  renderStageCodeTyping(l, idx, last);
}
$('contactStartBtn').addEventListener('click', () => {
  if (!state.token) showView('auth');
  else showView('course');
});
$('backToCourse').addEventListener('click', () => { stopAutoplay(); showView('course'); });

/* ---------------------------------------------------------------- Quiz */
function renderQuiz() {
  const l = state.currentLesson;
  const box = $('quizBox');
  if (!box) return;
  if (!state.quiz) {
    // Shuffle questions AND options on every attempt (self-study rule).
    const qs = shuffle(l.quiz).map((q) => {
      const order = shuffle(q.options.map((_, i) => i));
      return {
        q: q.q,
        options: order.map((i) => q.options[i]),
        answer: order.indexOf(q.answer),
        explain: q.explain,
      };
    });
    state.quiz = { questions: qs, picked: {}, done: false, score: 0 };
  }
  const quiz = state.quiz;
  const need = Math.ceil((2 / 3) * quiz.questions.length); // pass = 2/3 số câu
  let html = `<h3>3. Trắc nghiệm — cần đạt 2/3 số câu để qua bài</h3>`;
  quiz.questions.forEach((item, qi) => {
    html += `<div class="quiz-q"><p><b>Câu ${qi + 1}.</b> ${esc(item.q).replace(/\n/g, '<br>')}</p>`;
    item.options.forEach((opt, oi) => {
      let cls = 'quiz-opt';
      if (quiz.picked[qi] === oi) cls += ' selected';
      if (quiz.done) {
        if (oi === item.answer) cls += ' correct';
        else if (quiz.picked[qi] === oi) cls += ' wrong';
      }
      html += `<button class="${cls}" data-q="${qi}" data-o="${oi}" ${quiz.done ? 'disabled' : ''}>${esc(opt)}</button>`;
    });
    if (quiz.done) html += `<p class="explain">${quiz.picked[qi] === item.answer ? '<span class="explain-ok">Đúng.</span> ' : '<span class="explain-bad">Chưa đúng.</span> '}${esc(item.explain)}</p>`;
    html += '</div>';
  });
  if (!quiz.done) {
    html += `<button class="btn primary" id="quizSubmit">Nộp bài</button>
      <button class="btn" id="quizRetry">Tráo lại câu hỏi</button>`;
  } else {
    const passed = quiz.score >= need;
    html += `<p><b>Kết quả: ${quiz.score}/${quiz.questions.length}</b> — ${passed ? 'Đạt! Bài tiếp theo đã mở.' : 'Chưa đạt. Hãy ôn lại lý thuyết rồi làm lại (câu hỏi sẽ tráo lại).'}</p>`;
    html += '<button class="btn" id="quizRetry">Làm lại (tráo câu hỏi và đáp án)</button>';
    if (passed && state.currentLesson.id < 31) {
      html += ' <button class="btn primary" id="quizNextLesson">Sang bài tiếp theo</button>';
    }
  }
  box.innerHTML = html;
  box.querySelectorAll('.quiz-opt').forEach((b) => {
    b.addEventListener('click', () => {
      state.quiz.picked[Number(b.dataset.q)] = Number(b.dataset.o);
      renderQuiz();
    });
  });
  const submit = $('quizSubmit');
  if (submit) {
    submit.addEventListener('click', async () => {
      let score = 0;
      quiz.questions.forEach((item, qi) => {
        if (quiz.picked[qi] === item.answer) score++;
      });
      quiz.score = score;
      quiz.done = true;
      const passed = score >= need;
      state.progress[l.id] = {
        quizScore: score, quizTotal: quiz.questions.length,
        passed, doneAt: new Date().toISOString(),
      };
      await saveProgress();
      renderQuiz();
    });
  }
  const retry = $('quizRetry');
  if (retry) retry.addEventListener('click', () => { state.quiz = null; renderQuiz(); });
  const next = $('quizNextLesson');
  if (next) next.addEventListener('click', () => openLesson(state.currentLesson.id + 1));
}

/* ---------------------------------------------------------------- Practice */
function diffBadge(p) {
  const map = { 'de': ['diff-de', 'Dễ'], 'trung-binh': ['diff-tb', 'Trung bình'], 'kho': ['diff-kho', 'Khó'] };
  const m = map[p.difficulty];
  if (!m) return '';
  return ` <span class="badge ${m[0]}">${m[1]}</span>`;
}

async function loadPracticeFor(lessonId) {
  const box = $('practiceBox');
  if (!box) return;
  try {
    const problems = await api('/api/practice?lessonId=' + lessonId);
    problems.forEach((p) => { state.practiceById[p.id] = p; });
    if (!problems.length) {
      box.innerHTML = `<h3>4. Thực hành — Bài ${lessonId}</h3><p class="muted">Chưa có bài tập cho bài này.</p>`;
      return;
    }
    box.innerHTML = `<h3>4. Thực hành — Bài ${lessonId} (${problems.length} bài)</h3>` + problems.map((p) => `
      <div class="card" id="prob-${p.id}">
        <h4>${esc(p.id)} — ${esc(p.title)}${diffBadge(p)}</h4>
        <p>${esc(p.statement)}</p>
        <p><b>Input:</b> ${esc(p.inputFormat)}</p>
        <p><b>Output:</b> ${esc(p.outputFormat)}</p>
        <p><b>Ví dụ input:</b></p><pre class="sample-io">${esc(p.sampleInput)}</pre>
        <p><b>Ví dụ output:</b></p><pre class="sample-io">${esc(p.sampleOutput)}</pre>
        <p class="muted small">Chấm với test mẫu + ${p.hiddenCount} test ẩn, giới hạn 2 giây/test.</p>
        <div class="code-edit-wrap"><pre class="code-highlight" id="hl-${p.id}" aria-hidden="true"></pre><textarea class="code-editor" id="code-${p.id}" spellcheck="false">#include &lt;bits/stdc++.h&gt;
using namespace std;
int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    // Viet code cua ban o day
    return 0;
}</textarea></div>
        <div class="row">
          <button class="btn primary" data-judge="${p.id}">Chấm bài</button>
          <button class="btn" data-run="${p.id}">Chạy thử với input mẫu</button>
          <button class="btn" data-solution="${p.id}">Xem lời giải${isSolved(p.id) ? ' (đã làm đúng)' : ''}</button>
        </div>
        <div id="result-${p.id}"></div>
        <div id="solution-${p.id}"></div>
      </div>`).join('');
    box.querySelectorAll('[data-judge]').forEach((b) => {
      b.addEventListener('click', () => judgeProblem(b.dataset.judge, false));
    });
    box.querySelectorAll('[data-run]').forEach((b) => {
      b.addEventListener('click', () => judgeProblem(b.dataset.run, true));
    });
    box.querySelectorAll('[data-solution]').forEach((b) => {
      b.addEventListener('click', () => showSolution(b.dataset.solution));
    });
    // Syntax-highlighted editor: a highlighted <pre> sits behind the
    // transparent textarea; both share font/padding so they line up.
    box.querySelectorAll('.code-editor').forEach((ta) => {
      const hl = $('hl-' + ta.id.slice(5));
      if (!hl) return;
      const sync = () => {
        hl.innerHTML = highlightCpp(ta.value) + '\n';
        hl.scrollTop = ta.scrollTop;
        hl.scrollLeft = ta.scrollLeft;
      };
      ta.addEventListener('input', sync);
      ta.addEventListener('scroll', sync);
      // Also re-attach after any re-render: guard against double binding.
      if (ta.dataset.keysBound) return;
      ta.dataset.keysBound = '1';
      // Tab inserts 4 spaces instead of moving focus; Enter keeps the
      // indent of the current line (one level deeper after '{', and a
      // closing '}' is placed on its own line at the outer level).
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Tab') {
          ev.preventDefault();
          const s = ta.selectionStart, e = ta.selectionEnd;
          ta.setRangeText('    ', s, e, 'end');
          sync();
          return;
        }
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        const s = ta.selectionStart, e = ta.selectionEnd;
        const before = ta.value.slice(0, s);
        const after = ta.value.slice(e);
        const lineStart = before.lastIndexOf('\n') + 1;
        const line = before.slice(lineStart);
        const base = (line.match(/^[ \t]*/) || [''])[0].replace(/\t/g, '    ');
        const open = line.trimEnd().endsWith('{');
        const indent = base + (open ? '    ' : '');
        if (open) {
          ta.setRangeText('\n' + indent + '\n' + base + '}', s, e, 'end');
          ta.selectionStart = ta.selectionEnd = s + 1 + indent.length;
        } else {
          ta.setRangeText('\n' + indent, s, e, 'end');
        }
        sync();
      });
      sync();
    });
  } catch (e) {
    box.innerHTML = `<h3>4. Thực hành — Bài ${lessonId}</h3><p>Không tải được bài tập: ${esc(e.message)}</p>`;
  }
}

/* Lời giải: chỉ mở sau khi học sinh đã làm đúng hết các test của bài đó
   ít nhất một lần. Máy chủ là nơi quyết định: /api/practice chỉ gửi kèm
   lời giải khi bài đã qua (kèm cờ `solved`), còn chưa qua thì trình duyệt
   phải xin riêng ở /api/practice/:id/solution và máy chủ sẽ từ chối nếu
   chưa qua. Cờ localStorage chỉ để nút hiện "(đã làm đúng)" ngay sau khi
   chấm xong trong cùng trình duyệt, không phải bằng chứng mở lời giải. */
function isSolved(problemId) {
  const prob = state.practiceById[problemId];
  if (prob && prob.solved === true) return true;
  try { return localStorage.getItem('cpp_solved_' + problemId) === '1'; } catch (_) { return false; }
}
function markSolved(problemId) {
  try { localStorage.setItem('cpp_solved_' + problemId, '1'); } catch (_) { /* bo qua */ }
  const prob = state.practiceById[problemId];
  if (prob) prob.solved = true;
  const btn = document.querySelector('[data-solution="' + problemId + '"]');
  if (btn && !btn.textContent.includes('đã làm đúng')) btn.textContent += ' (đã làm đúng)';
}
function renderSolution(prob, solEl, s) {
  const nl = (t) => esc(t || '').replace(/\n/g, '<br>');
  solEl.innerHTML = '<div class="solution-box"><h4>Lời giải — ' + esc(prob.id) + ' ' + esc(prob.title) + '</h4>'
    + '<p><b>Hướng làm:</b></p><p>' + nl(s.approach) + '</p>'
    + '<p><b>Mã C++ mẫu:</b></p><pre class="solution-code">' + highlightCpp(s.code || '') + '</pre>'
    + '<p><b>Độ phức tạp:</b> ' + nl(s.complexity) + '</p>'
    + '<p><b>Lỗi hay gặp:</b></p><p>' + nl(s.pitfalls) + '</p></div>';
}
function solutionLockedHtml(prob) {
  return '<div class="solution-box"><p>Em hãy tự làm bài này đúng hết các test rồi hãy xem lời giải nhé — xem trước sẽ mất hay! Bấm <b>Chấm bài</b> và làm đúng ' + (prob.hiddenCount + 1) + ' test (1 test mẫu + ' + prob.hiddenCount + ' test ẩn) để mở lời giải.</p></div>';
}
async function showSolution(problemId) {
  const solEl = $('solution-' + problemId);
  if (!solEl) return;
  const prob = state.practiceById[problemId];
  if (!prob) {
    solEl.innerHTML = '<div class="solution-box"><p>Chưa có lời giải cho bài này.</p></div>';
    return;
  }
  if (!isSolved(problemId)) {
    solEl.innerHTML = solutionLockedHtml(prob);
    return;
  }
  // Đã qua: lời giải có thể đã kèm trong dữ liệu bài tập, nếu chưa có thì
  // xin riêng từ máy chủ (máy chủ kiểm tra lại trạng thái đã qua).
  if (prob.solution) { renderSolution(prob, solEl, prob.solution); return; }
  solEl.innerHTML = '<div class="solution-box"><p class="muted">Đang tải lời giải…</p></div>';
  try {
    const data = await api('/api/practice/' + encodeURIComponent(problemId) + '/solution');
    if (!data || !data.solution) throw new Error('no solution');
    prob.solution = data.solution;
    renderSolution(prob, solEl, data.solution);
  } catch (e) {
    solEl.innerHTML = solutionLockedHtml(prob);
  }
}

async function judgeProblem(problemId, runOnly) {
  const codeEl = $('code-' + problemId);
  const resEl = $('result-' + problemId);
  if (!codeEl || !resEl) return;
  // Keep the status visible until a result is really shown, and show the
  // result inside its own persistent box so nothing can wipe it silently.
  resEl.innerHTML = '<div class="judge-box"><p class="muted">Đang chấm bằng g++…</p></div>';
  const box = resEl.querySelector('.judge-box');
  const show = (html) => { box.innerHTML = html; };
  let prob = null;
  try {
    const list = await api('/api/practice?lessonId=' + state.currentLesson.id);
    prob = list.find((p) => p.id === problemId) || null;
  } catch (_) { /* khong lay duoc de bai: van cham bang code hien co */ }
  try {
    const body = { problemId, code: codeEl.value };
    if (runOnly && prob) body.stdin = prob.sampleInput;
    const data = await api('/api/judge', { method: 'POST', body: JSON.stringify(body) });
    if (data.compileError) {
      show('<h4>Compile Error — mã chưa biên dịch được</h4>'
        + '<p><b>Vì sao:</b> g++ báo lỗi khi biên dịch mã của em. Thường là thiếu dấu <code>;</code>, sai tên biến/hàm, thiếu <code>#include</code>, hoặc sai dấu ngoặc.</p>'
        + '<pre>' + esc(data.compileError) + '</pre>'
        + '<p class="muted">Em sửa theo dòng lỗi g++ báo (tên file solution.cpp, số dòng) rồi bấm Chấm bài lại nhé.</p>');
      return;
    }
    if (!data || !Array.isArray(data.results)) {
      show('<h4>Chấm bài thất bại</h4><p>Máy chủ trả về kết quả không đúng định dạng, em bấm Chấm bài lại giúp Thầy. Nếu vẫn vậy, em báo lại cho Thầy nhé.</p>');
      return;
    }
    const total = data.total !== undefined ? data.total : data.results.length;
    const accepted = data.accepted !== undefined ? data.accepted : data.results.filter((r) => r.verdict === 'Accepted').length;
    if (!runOnly && accepted === total) markSolved(problemId);
    let html = '';
    if (!runOnly) {
      html += accepted === total
        ? '<h4>Đúng hết ' + accepted + '/' + total + ' test — giỏi lắm!</h4><p>Bài này em đã làm đúng. Sang bài tiếp theo nhé!</p>'
        : '<h4>Kết quả: ' + accepted + '/' + total + ' test Accepted</h4><p>Chưa đúng hết — xem từng test bên dưới để biết mình sai ở đâu nhé.</p>';
    } else {
      html += '<h4>Kết quả chạy thử</h4>';
    }
    for (const r of data.results) {
      const v = r.verdict || '';
      let why = '';
      if (v === 'Accepted') why = 'Đúng rồi — output khớp với đáp án.';
      else if (v === 'Wrong Answer') why = 'Sai rồi — chương trình chạy xong nhưng in ra khác đáp án. Em kiểm tra lại công thức, thứ tự in, và xem có in thừa/thiếu khoảng trắng hay xuống dòng không.';
      else if (v === 'Time Limit Exceeded') why = 'Quá chậm — chương trình chạy quá 2 giây, có thể do vòng lặp vô hạn hoặc thuật toán quá chậm với dữ liệu lớn. Em kiểm tra điều kiện dừng của vòng lặp và độ phức tạp nhé.';
      else if (v === 'Runtime Error') why = 'Lỗi khi chạy — chương trình bị dừng giữa chừng, thường do chia cho 0, truy cập ngoài mảng, hoặc tràn bộ nhớ. Em kiểm tra lại chỉ số mảng và phép chia nhé.';
      else if (v === 'Ran') why = 'Chương trình đã chạy xong với input mẫu.';
      html += '<div class="test-result ' + (v === 'Accepted' || v === 'Ran' ? 'test-ok' : 'test-bad') + '"><b>' + esc(r.test) + ':</b> <span class="verdict ' + v.replace(/ /g, '') + '">' + esc(v) + '</span><br>' + why;
      if (r.expected !== undefined) html += '<br>Đáp án đúng:<pre>' + esc(r.expected) + '</pre>';
      html += 'Output của em:<pre>' + esc(r.output || '(trống)') + '</pre></div>';
    }
    show(html);
  } catch (e) {
    show('<h4>Chấm bài thất bại</h4><p>' + esc(e.message || 'Không rõ nguyên nhân') + '</p><p>Em kiểm tra lại mạng rồi bấm Chấm bài lại nhé. Nếu vẫn vậy, em báo lại cho Thầy.</p>');
  }
}

/* ---------------------------------------------------------------- Teacher */
$('bulkSharedCheck').addEventListener('change', () => {
  $('bulkSharedWrap').hidden = !$('bulkSharedCheck').checked;
});
/* Show/hide password toggles */
document.querySelectorAll('.pw-toggle').forEach((b) => b.addEventListener('click', () => {
  const inp = document.getElementById(b.dataset.target);
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  b.textContent = show ? '🙈' : '👁';
  b.setAttribute('aria-label', show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
}));
$('bulkCreateBtn').addEventListener('click', async () => {
  const names = $('bulkNames').value;
  const sharedPassword = $('bulkSharedCheck').checked ? $('bulkSharedPass').value : undefined;
  $('bulkResult').innerHTML = '<p class="muted">Đang tạo tài khoản…</p>';
  try {
    const data = await api('/api/auth/bulk', { method: 'POST', body: JSON.stringify({ names, sharedPassword }) });
    state.bulkAccounts = data.accounts;
    $('bulkDownloadBtn').disabled = false;
    $('bulkResult').innerHTML = `<p>✅ Đã tạo <b>${data.count}</b> tài khoản${sharedPassword ? ' — tất cả dùng chung mật khẩu <b>' + esc(sharedPassword) + '</b>' : ''}. Mật khẩu chỉ hiện một lần — hãy tải file CSV ngay.</p>` +
      '<pre>' + esc(data.accounts.map((a) => `${a.displayName} — ${a.username} / ${a.password}`).join('\n')) + '</pre>';
  } catch (e) {
    $('bulkResult').innerHTML = '<p>Thất bại: ' + esc(e.message) + '</p>';
  }
});
$('bulkDownloadBtn').addEventListener('click', () => {
  const rows = [['Ho ten', 'Ten dang nhap', 'Mat khau']].concat(
    state.bulkAccounts.map((a) => [a.displayName, a.username, a.password]));
  const csv = rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'tai-khoan-hoc-sinh.csv';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('singleCreateBtn').addEventListener('click', async () => {
  const username = $('singleUser').value.trim();
  const password = $('singlePass').value;
  const displayName = $('singleName').value.trim();
  try {
    await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, displayName, role: 'student' }),
    });
    $('singleResult').textContent = '✅ Đã tạo tài khoản ' + username;
  } catch (e) {
    $('singleResult').textContent = 'Thất bại: ' + e.message;
  }
});

/* ---- Change my own password ---- */
$('changePassBtn').addEventListener('click', async () => {
  const currentPassword = $('myCurrentPass').value;
  const newPassword = $('myNewPass').value;
  const msg = $('changePassMsg');
  if (newPassword !== $('myNewPass2').value) { msg.textContent = '❌ Mật khẩu mới nhập lại chưa khớp.'; return; }
  try {
    await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
    msg.textContent = '✅ Đã đổi mật khẩu. Lần đăng nhập sau dùng mật khẩu mới.';
    $('myCurrentPass').value = ''; $('myNewPass').value = ''; $('myNewPass2').value = '';
  } catch (e) { msg.textContent = 'Thất bại: ' + e.message; }
});

/* ---- Student list + reset password (teacher only) ---- */
let studentCache = [];
async function loadStudents() {
  const box = $('studentList');
  try {
    const data = await api('/api/auth/students');
    studentCache = data.students || [];
    renderStudents();
  } catch (e) { box.innerHTML = '<p>Thất bại: ' + esc(e.message) + '</p>'; }
}
function renderStudents() {
  const q = ($('studentSearch').value || '').toLowerCase();
  const list = studentCache.filter((s) => !q || s.username.toLowerCase().includes(q) || (s.displayName || '').toLowerCase().includes(q));
  $('studentList').innerHTML = list.length === 0 ? '<p class="muted">Chưa có học sinh nào.</p>' :
    list.map((s) => `<div class="lesson-row"><div class="lesson-title">${esc(s.displayName)} <span class="muted small">(${esc(s.username)})</span></div>
      <button class="btn" data-reset="${esc(s.username)}">Đặt lại mật khẩu</button>
      <span class="small" id="reset-${esc(s.username)}"></span></div>`).join('');
  $('studentList').querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
    const username = b.dataset.reset;
    const out = $('reset-' + username);
    if (!confirm('Đặt lại mật khẩu cho ' + username + ' thành mật khẩu ngẫu nhiên mới?')) return;
    try {
      const data = await api('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ username }) });
      out.innerHTML = ' ✅ Mật khẩu mới: <b>' + esc(data.password) + '</b> (chỉ hiện một lần)';
    } catch (e) { out.textContent = ' Thất bại: ' + e.message; }
  }));
}
$('refreshStudentsBtn').addEventListener('click', loadStudents);
$('studentSearch').addEventListener('input', renderStudents);
document.querySelector('[data-view="teacher"]').addEventListener('click', loadStudents);

/* ---- Teacher: student learning progress ---- */
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleDateString('vi-VN') + ' ' + d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}
async function loadTeacherProgress() {
  const box = $('progressList');
  box.innerHTML = '<p class="muted">Đang tải…</p>';
  try {
    if (!state.lessons.length) await loadLessons();
    const data = await api('/api/teacher/progress');
    const students = data.students || [];
    if (!students.length) { box.innerHTML = '<p class="muted">Chưa có học sinh nào.</p>'; return; }
    const total = data.totalLessons || 31;
    box.innerHTML = students.map((s, i) => {
      const pct = Math.round((s.passed / total) * 100);
      const chips = state.lessons.map((l) => {
        const p = s.lessons[String(l.id)] || s.lessons[l.id];
        const mark = p && p.passed ? '✅' : (p ? '📝' : '⬜');
        const score = p && typeof p.quizScore === 'number' ? ` ${p.quizScore}/${p.quizTotal}` : '';
        return `<span title="Bài ${l.id}. ${esc(l.title)}${score}">${mark} ${l.id}${score}</span>`;
      }).join(' ');
      return `<div class="card" style="margin:10px 0">
        <div class="row" style="justify-content:space-between;align-items:center">
          <b style="cursor:pointer" data-progress-toggle="${i}">${esc(s.displayName)} <span class="muted small">(${esc(s.username)})</span></b>
          <span class="small">Qua <b>${s.passed}/${total}</b> bài · Trắc nghiệm TB <b>${s.quizAvg === null ? '—' : s.quizAvg + '%'}</b> · Thực hành <b>${s.practiceSolved}/${data.totalPractice}</b> bài (${s.practiceAttempts} lượt chấm)</span>
        </div>
        <div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>
        <p class="small muted">Học gần nhất: ${fmtDate(s.lastAt)}</p>
        <div class="small" id="progress-detail-${i}" hidden>${chips}</div>
      </div>`;
    }).join('');
    box.querySelectorAll('[data-progress-toggle]').forEach((el) => el.addEventListener('click', () => {
      const d = $('progress-detail-' + el.dataset.progressToggle);
      if (d) d.hidden = !d.hidden;
    }));
  } catch (e) { box.innerHTML = '<p>Thất bại: ' + esc(e.message) + '</p>'; }
}
$('refreshProgressBtn').addEventListener('click', loadTeacherProgress);
document.querySelector('[data-view="teacher"]').addEventListener('click', loadTeacherProgress);

/* ---- Teacher: data backups (list / back up now / restore) ---- */
const BACKUP_REASON_LABELS = {
  manual: 'Sao lưu thủ công',
  'auto-startup': 'Tự động hằng ngày',
  'auto-periodic': 'Tự động hằng ngày',
  'pre-restore': 'Tự sao lưu trước khi khôi phục',
};
let backupCache = [];
async function loadBackups() {
  const box = $('backupList');
  box.innerHTML = '<p class="muted">Đang tải…</p>';
  try {
    const data = await api('/api/teacher/backups');
    backupCache = data.backups || [];
    $('backupNowBtn').disabled = !data.canBackup;
    if (!data.canBackup && data.canBackupReason) {
      $('backupMsg').innerHTML = '<p class="muted">⚠️ ' + esc(data.canBackupReason) + '</p>';
    }
    if (!backupCache.length) {
      box.innerHTML = '<p class="muted">Chưa có bản sao lưu nào. Bấm “Sao lưu ngay” để tạo bản đầu tiên.</p>';
      return;
    }
    box.innerHTML = backupCache.map((b, i) => `
      <div class="backup-row">
        <div class="backup-info">
          <b>${esc(fmtDate(b.createdAt))}</b>
          <span class="badge">${esc(BACKUP_REASON_LABELS[b.reason] || b.reason)}</span>
          <div class="small muted">${b.userCount} tài khoản (${b.studentCount} học sinh) · ${b.quizRecords} bản ghi trắc nghiệm · ${b.practiceRecords} bản ghi thực hành</div>
        </div>
        <button class="btn" data-restore-backup="${i}">Khôi phục</button>
      </div>`).join('');
    box.querySelectorAll('[data-restore-backup]').forEach((btn) => btn.addEventListener('click', () => {
      restoreBackupUI(backupCache[Number(btn.dataset.restoreBackup)]);
    }));
  } catch (e) { box.innerHTML = '<p>Thất bại: ' + esc(e.message) + '</p>'; }
}
$('backupNowBtn').addEventListener('click', async () => {
  const btn = $('backupNowBtn');
  btn.disabled = true;
  $('backupMsg').innerHTML = '<p class="muted">Đang sao lưu…</p>';
  try {
    const data = await api('/api/teacher/backups', { method: 'POST', body: JSON.stringify({}) });
    $('backupMsg').innerHTML = '<p>✅ Đã sao lưu lúc <b>' + esc(fmtDate(data.backup.createdAt)) + '</b> — '
      + data.backup.userCount + ' tài khoản (' + data.backup.studentCount + ' học sinh), '
      + data.backup.quizRecords + ' bản ghi trắc nghiệm, ' + data.backup.practiceRecords + ' bản ghi thực hành.</p>';
    await loadBackups();
  } catch (e) {
    $('backupMsg').innerHTML = '<p>❌ Sao lưu thất bại: ' + esc(e.message) + '</p>';
  } finally { btn.disabled = false; }
});
async function restoreBackupUI(b) {
  if (!b) return;
  // Two-step confirmation: step 1 explains exactly what will happen,
  // step 2 is the final go-ahead. Both must be accepted.
  const step1 = confirm(
    'Khôi phục bản sao lưu lúc ' + fmtDate(b.createdAt) + '?\n\n'
    + 'Bản này có: ' + b.userCount + ' tài khoản (' + b.studentCount + ' học sinh), '
    + b.quizRecords + ' bản ghi trắc nghiệm, ' + b.practiceRecords + ' bản ghi thực hành.\n\n'
    + '⚠️ Tài khoản và tiến độ HIỆN TẠI sẽ bị thay thế bằng dữ liệu trong bản sao lưu này.\n'
    + 'Trước khi khôi phục, dữ liệu hiện tại sẽ được tự sao lưu lại thành một bản mới.');
  if (!step1) return;
  const step2 = confirm('Thầy chắc chắn muốn khôi phục bản sao lưu lúc ' + fmtDate(b.createdAt) + ' không?\n\nHọc sinh tạo sau thời điểm sao lưu sẽ không còn trong danh sách (nhưng vẫn còn trong bản tự sao lưu trước khi khôi phục).');
  if (!step2) return;
  $('backupMsg').innerHTML = '<p class="muted">Đang khôi phục…</p>';
  try {
    const data = await api('/api/teacher/backups/' + encodeURIComponent(b.id) + '/restore', { method: 'POST', body: JSON.stringify({}) });
    let msg = '<p>✅ Đã khôi phục bản sao lưu lúc <b>' + esc(fmtDate(data.restored.createdAt)) + '</b>: '
      + data.current.userCount + ' tài khoản (' + data.current.studentCount + ' học sinh), '
      + data.current.quizRecords + ' bản ghi trắc nghiệm, ' + data.current.practiceRecords + ' bản ghi thực hành.</p>';
    if (data.preBackup) {
      msg += '<p class="small">Dữ liệu trước khi khôi phục đã được sao lưu lúc ' + esc(fmtDate(data.preBackup.createdAt)) + ' — Thầy khôi phục lại bản đó nếu muốn quay về.</p>';
    }
    if (data.preBackupWarning) msg += '<p class="small">⚠️ ' + esc(data.preBackupWarning) + '</p>';
    $('backupMsg').innerHTML = msg;
    if (!data.sessionKept) {
      // The teacher account in the restored backup differs, so this
      // login no longer exists: clear it and ask to log in again.
      state.token = state.username = state.role = state.displayName = null;
      localStorage.removeItem('cpp_token');
      localStorage.removeItem('cpp_username');
      localStorage.removeItem('cpp_role');
      localStorage.removeItem('cpp_display');
      refreshAuthUI();
      $('backupMsg').innerHTML += '<p>Phiên đăng nhập hiện tại không còn trong dữ liệu đã khôi phục — Thầy đăng nhập lại bằng tài khoản giáo viên trong bản sao lưu nhé.</p>';
      showView('auth');
      return;
    }
    await loadBackups();
    loadStudents();
    loadTeacherProgress();
    loadProgress().catch(() => {});
  } catch (e) {
    $('backupMsg').innerHTML = '<p>❌ Khôi phục thất bại: ' + esc(e.message) + '</p>';
  }
}
$('refreshBackupsBtn').addEventListener('click', loadBackups);
document.querySelector('[data-view="teacher"]').addEventListener('click', loadBackups);

/* ---------------------------------------------------------------- Init */
(function init() {
  refreshAuthUI();
  $('homeStats').innerHTML = `
    <div class="stat"><b>31</b> bài học</div>
    <div class="stat"><b>5</b> phần</div>
    <div class="stat"><b>155</b> bài thực hành</div>
    <div class="stat"><b>2/3</b> số câu để qua bài</div>`;
  if (state.token) {
    loadProgress().then(loadLessons).catch(() => {});
  }
})();
