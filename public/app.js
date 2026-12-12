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
function tokensOf(text) {
  return normText(text).split(/[^a-z0-9]+/).filter(Boolean);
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
// (diacritic-preserving) text instead.
function hasWord(text, words) {
  const toks = tokensOf(text);
  const set = new Set(toks);
  return words.some((w) => {
    if (w === 'mang') return /(^|[^a-zà-ỹđ])mảng([^a-zà-ỹđ]|$)/i.test(String(text || ''));
    const parts = w.split(' ');
    if (parts.length === 1) return set.has(parts[0]);
    for (let i = 0; i + parts.length <= toks.length; i++) {
      if (parts.every((p, j) => toks[i + j] === p)) return true;
    }
    return false;
  });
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
function illustrationFor(text) {
  return ILLUSTRATIONS.find((it) => hasWord(text, it.words)) || null;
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

/* ---------------------------------------------------------------- Bài 15 tương tác
   Mẫu tương tác Long đã duyệt (artifact mau-bai-15-map-va-pair-tuong-tac)
   gắn vào Bài 15 Map và Pair: Thầy Sinh chớp mắt thật (hai ảnh smile/blink
   chồng sẵn, bật/tắt opacity), mã mẫu tự gõ từng dòng theo câu giảng, và
   mục "Thử thay đổi tham số" trong lý thuyết (đếm tần suất bằng map; đếm
   cặp tổng K, tra map trước khi chèn). Chỉ Bài 15; các bài khác giữ nguyên.
   Trắc nghiệm 12 câu và 5 bài thực hành của Bài 15 không đổi. */
const L15_REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* --- Chớp mắt Thầy Sinh trong trang bài học (mọi bài) ---
   Nhịp 2,8–4,2 giây/lần, nhắm 150–220ms, ~18% chớp đôi. Chỉ đổi class
   trên body, CSS bật opacity ảnh nhắm mắt (sân khấu + bong bóng mini).
   Giảm chuyển động hoặc rời trang bài học thì không chớp. */
let l15BlinkTimers = [];
let l15BlinkRunning = false;
function l15BlinkLater(fn, ms) { l15BlinkTimers.push(setTimeout(fn, ms)); }
function stopLessonBlink() {
  l15BlinkTimers.forEach(clearTimeout);
  l15BlinkTimers = [];
  l15BlinkRunning = false;
  document.body.classList.remove('l15-eyes-closed');
}
function startLessonBlink() {
  if (L15_REDUCED || l15BlinkRunning) return;
  l15BlinkRunning = true;
  const blinkOnce = (done) => {
    const img = document.querySelector('.teacher-blink-img');
    const view = $('view-lesson');
    if (img && img.naturalWidth > 0 && view && !view.hidden && !document.hidden) {
      document.body.classList.add('l15-eyes-closed');
    }
    l15BlinkLater(() => {
      document.body.classList.remove('l15-eyes-closed');
      if (done) done();
    }, 150 + Math.random() * 70);
  };
  const schedule = () => {
    if (!l15BlinkRunning) return;
    l15BlinkLater(() => {
      blinkOnce(() => {
        if (!l15BlinkRunning) return;
        if (Math.random() < 0.18) l15BlinkLater(() => blinkOnce(schedule), 170);
        else schedule();
      });
    }, 2800 + Math.random() * 1400);
  };
  schedule();
}

/* --- Panel mã trên sân khấu: cửa sổ minh họa theo lời giảng (khung dùng chung) ---
   Nguyên tắc cho Bài 15 và các bài nhân rộng sau: sân khấu chỉ hiện đoạn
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
function stageCodeLineHtml(lines, i, fresh) {
  return '<span class="stage-code-line ' + (fresh ? 'is-fresh' : 'is-context') + '">' +
    (lines[i] ? highlightCpp(lines[i]) : ' ') + '</span>';
}
function stageCodeWindowHtml(lines, start, upto, freshStart) {
  let html = '';
  if (start > 0) {
    html += '<span class="stage-code-line stage-code-ellipsis" aria-label="Phần mã phía trước đã thu gọn">… (mã đầy đủ ở mục 2)</span>';
  }
  for (let i = start; i < upto; i++) html += stageCodeLineHtml(lines, i, i >= freshStart);
  return html;
}
function renderStageCodeTyping(lesson, idx, last, opts) {
  const pre = $('stageTypingCode');
  if (!pre) return;
  const lines = lesson.code.replace(/\s+$/, '').split('\n');
  const total = lines.length;
  const target = stageCodeTarget(lesson, idx); // câu cuối: target = total, cửa sổ là đoạn cuối
  const prevTarget = idx > 0 ? stageCodeTarget(lesson, idx - 1) : 0;
  // Dòng mới của câu này; câu không thêm dòng thì dòng mới nhất vẫn sáng.
  const freshStart = Math.max(0, Math.min(prevTarget, target - 1));
  stopStageCodeTyping();
  // Chọn cửa sổ tối đa 9 dòng mã kết thúc ở dòng hiện tại. Dòng dài xuống
  // dòng mềm trên màn hẹp chiếm hơn một hàng nhìn thấy, nên đo DOM thật và
  // bớt dần dòng ngữ cảnh ở đầu cửa sổ cho tới khi vừa chiều cao cố định
  // của panel — không bao giờ tràn hay xuất hiện thanh cuộn.
  let start = Math.max(0, target - STAGE_CODE_WINDOW_LINES);
  const renderInstant = (upto) => {
    pre.innerHTML = stageCodeWindowHtml(lines, start, upto === undefined ? target : upto, freshStart);
  };
  renderInstant();
  while (start < target - 1 && pre.scrollHeight > pre.clientHeight) {
    start++;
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
  const typingFrom = Math.max(start, freshStart);
  const shouldType = !(opts && opts.instant) && !L15_REDUCED && !last &&
    typingFrom < target && stageCodeShownLines < target;
  if (!shouldType) {
    // Câu cuối, bài đã qua mở lại, quay lại câu trước, giảm chuyển động
    // hoặc đổi bề ngang màn hình: hiện ngay cửa sổ của câu hiện tại.
    renderInstant();
    stageCodeShownLines = target;
    return;
  }
  // Ngữ cảnh hiện ngay, chỉ dòng mới của câu này được gõ từng ký tự.
  renderInstant(typingFrom);
  let line = typingFrom;
  let ch = 0;
  let base = pre.innerHTML;
  let pending = 0;
  for (let i = typingFrom; i < target; i++) pending += lines[i].length + 1;
  // Gõ xong phần mã mới trong khoảng 1,3 giây kể cả khi bấm câu nhanh.
  const step = Math.max(1, Math.ceil(pending / 140));
  stageCodeTypeTimer = setInterval(() => {
    let budget = step;
    while (budget > 0 && line < target) {
      const text = lines[line];
      const take = Math.min(budget, text.length - ch);
      ch += take;
      budget -= take;
      if (ch >= text.length) {
        base += stageCodeLineHtml(lines, line, true);
        line++;
        ch = 0;
        stageCodeShownLines = line;
        budget -= 1;
      }
    }
    if (line >= target) {
      stopStageCodeTyping();
      renderInstant();
      stageCodeShownLines = target;
      return;
    }
    pre.innerHTML = base + '<span class="stage-code-line is-fresh">' +
      esc(lines[line].slice(0, ch)) + '<span class="stage-code-cursor"></span></span>';
  }, 9);
}
/* Đổi bề ngang màn hình (xoay máy, thu cửa sổ): tính lại cửa sổ cho vừa
   panel cố định, hiện ngay không gõ lại. */
let stageCodeLastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === stageCodeLastWidth) return;
  stageCodeLastWidth = window.innerWidth;
  const l = state.currentLesson;
  if (l && l.id === 15 && $('stageTypingCode')) {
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
      <p>Đổi số tùy ý — bảng map và kết quả cập nhật ngay, hoặc chạy từng bước để xem thuật toán nghĩ gì.</p>

      <section class="l15-lab" aria-label="Trải nghiệm đếm tần suất bằng map">
        <div class="l15-lab-top">
          <div class="l15-badge">A</div>
          <div>
            <h4>Đếm tần suất bằng map</h4>
            <p>Chỉ một dòng <code>dem[x]++</code> cho mỗi phần tử: khóa là giá trị, giá trị đi kèm là số lần xuất hiện.
               Sửa bất kỳ ô nào trong dãy, bảng map bên dưới đổi theo lập tức.</p>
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
              <span class="l15-step-info" id="l15InfoA"></span>
            </div>
            <p class="l15-sub" id="l15NoteA">Khi chưa chạy bước, bảng map hiển thị kết quả cuối cùng của dãy hiện tại.</p>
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
  }
  function setAuto(on) {
    auto = on;
    if (timer) { clearInterval(timer); timer = null; }
    if (on) {
      timer = setInterval(() => {
        if (pos >= cfg.total() - 1) { setAuto(false); refresh(); return; }
        advance();
      }, L15_REDUCED ? 1600 : 1400);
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
  return {
    reset: () => { setAuto(false); pos = -1; refresh(); },
    destroy: () => { if (timer) { clearInterval(timer); timer = null; } auto = false; },
  };
}

function l15RenderA(stepPos, opts) {
  const stepping = stepPos !== undefined && stepPos >= 0;
  const upto = stepping ? stepPos + 1 : l15ArrA.length;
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
      ' (mới đếm ' + upto + ' phần tử đầu). Sửa dãy sẽ quay về kết quả cuối cùng.';
  } else {
    const entries = l15SortedEntries(m);
    const top = entries.slice().sort((a, b) => b[1] - a[1])[0];
    bubble.innerHTML = 'Dãy hiện tại có <b>' + l15ArrA.length + ' phần tử</b>, <b>' + entries.length +
      ' giá trị khác nhau</b>. Giá trị <b>' + top[0] + '</b> xuất hiện nhiều nhất: <b>' + top[1] +
      ' lần</b>. Em thử sửa một ô xem bảng map đổi thế nào, hoặc bấm <b>Chạy từng bước</b> để xem Thầy đếm chậm lại.';
    $('l15InfoA').textContent = '';
    $('l15NoteA').textContent = 'Khi chưa chạy bước, bảng map hiển thị kết quả cuối cùng của dãy hiện tại.';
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
  $('l15PreviewB').innerHTML = 'Đáp án của dãy và K hiện tại là <b>' + total + ' cặp</b> — ' +
    'chạy từng bước bên dưới để xem thuật toán tìm ra chúng như thế nào.';
  const capEl = $('l15CapSo');
  capEl.textContent = stepping ? st.cap : 0;
  if (stepping && st.last.found > 0 && !L15_REDUCED) {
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
    bubble.innerHTML = 'Với <b>K = ' + l15K + '</b>, dãy hiện tại có <b>' + total + ' cặp</b> thỏa mãn. ' +
      'Em kéo thanh trượt đổi K hoặc sửa dãy số, đáp án đổi theo ngay. Bấm <b>Chạy từng bước</b> để xem ' +
      'vì sao Thầy luôn <b>tra map trước, chèn sau</b>.';
    $('l15InfoB').textContent = '';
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
    btn: $('l15StepA'), autoBtn: $('l15AutoA'), stopBtn: $('l15StopA'),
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
    btn: $('l15StepB'), autoBtn: $('l15AutoB'), stopBtn: $('l15StopB'),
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
  l15DestroyLabs();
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
let lessonBodyShown = false;

function buildLessonStage(l) {
  const box = $('lessonBox');
  const oldStack = box.querySelector('.teacher-stack');
  const n = l.narration;
  const is15 = l.id === 15;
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
          ${is15 ? '<a class="pill" href="#sec-lab15">Thử tham số</a>' : ''}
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
      if (theory) theory.scrollIntoView({ behavior: L15_REDUCED ? 'auto' : 'smooth' });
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
  lessonBodyShown = false;
}

function updateLessonVisual(l, idx) {
  const card = lessonStageEls.visual;
  if (l.id === 15) {
    if (lessonVisualKey !== 'l15-code') {
      card.innerHTML = `<div class="visual-title">Mã minh họa theo lời giảng</div>
       <pre class="board-code stage-code-window" id="stageTypingCode"></pre>`;
      lessonVisualKey = 'l15-code';
    }
    return;
  }
  const ill = illustrationFor(l.narration[idx]);
  const key = ill ? 'ill:' + ill.src : 'board-code';
  if (key === lessonVisualKey) return; // minh họa không đổi thì không đụng DOM
  lessonVisualKey = key;
  card.innerHTML = ill
    ? `<div class="visual-title">Minh họa lời Thầy</div>
       <img class="visual-illustration" src="${ill.src}" alt="Minh họa: ${esc(ill.caption)}" decoding="async">
       <p class="visual-caption">${esc(ill.caption)}</p>`
    : `<div class="visual-title">Mã mẫu trên bảng</div>
       <pre class="board-code">${highlightCpp(l.code ? l.code.split('\n').slice(0, 6).join('\n') : '')}</pre>`;
}

function renderLessonBody(l) {
  const is15 = l.id === 15;
  const fullCodeLines = l.code ? l.code.replace(/\s+$/, '').split('\n') : [];
  lessonStageEls.body.innerHTML = `
    <div class="lesson-body">
    <div class="card" id="sec-theory"><h3>1. Lý thuyết</h3>${renderTheory(l.theory)}
      <h3>Ví dụ</h3><p>${esc(l.example)}</p>
      <h3>Chạy tay từng bước</h3>
      <ol class="trace">${l.handTrace.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      ${is15 ? l15LabHtml() : ''}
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
  if (is15) l15InitLabs();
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
    l15DestroyLabs();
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
    l15DestroyLabs();
    els.body.innerHTML = '';
  }
  startLessonBlink();
  if (l.id === 15) renderStageCodeTyping(l, idx, last);
  else stopStageCodeTyping();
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
