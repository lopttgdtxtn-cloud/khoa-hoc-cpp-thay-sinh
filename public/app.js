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
/* LAB-PURE-END */

/* Bong bóng Thầy Sinh mini dùng chung (cùng class với lab Bài 15 để
   chớp mắt theo body.lesson-eyes-closed). */
function labMiniHtml() {
  return `<div class="l15-mini" aria-hidden="true">
      <img src="/img/teacher-smile.png" alt="">
      <img class="l15-blink" src="/img/teacher-blink.png" alt="">
    </div>`;
}

/* Bộ chạy từng bước dùng chung cho lab mới: Chạy từng bước / Bước tiếp /
   Quay lại / Làm lại. pos = -1 là trạng thái xem trước kết quả cuối. */
function makeLabStepper(cfg) {
  let pos = -1;
  function refresh() {
    const total = cfg.total();
    cfg.btn.textContent = pos < 0 ? '▶ Chạy từng bước'
      : (pos >= total - 1 ? '↺ Chạy lại từ đầu' : 'Bước tiếp →');
    cfg.backBtn.disabled = pos < 0;
    cfg.resetBtn.disabled = pos < 0;
  }
  cfg.btn.addEventListener('click', () => {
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
  refresh();
  return {
    reset: () => { pos = -1; refresh(); },
    destroy: () => { pos = -1; },
    pos: () => pos,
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
      <p>Đổi N tùy ý — lưới số và danh sách nguyên tố cập nhật ngay, hoặc chạy từng bước để xem sàng gạch bội số như thế nào.</p>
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
    } else {
      cls += primeSet.has(v) ? ' is-prime' : ' is-crossed';
    }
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
    bubble.innerHTML = 'Với <b>N = ' + lab9N + '</b> có <b>' + run.primes.length + ' số nguyên tố</b>: ' +
      run.primes.join(', ') + '. Em kéo thanh trượt hoặc sửa N xem lưới đổi thế nào, hoặc bấm ' +
      '<b>Chạy từng bước</b> để xem Thầy gạch bội số của từng <code>p</code>.';
    $('lab9Info').textContent = '';
    result.innerHTML = '<b>Kết quả:</b> các số nguyên tố tới ' + lab9N + ' là <b>' + run.primes.join(', ') +
      '</b> — đếm được <b>' + run.primes.length + ' số nguyên tố</b>.';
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
    btn: $('lab9Step'), backBtn: $('lab9Back'), resetBtn: $('lab9Reset'),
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
      <p>Sửa mảng và giá trị x — kết luận cập nhật ngay, hoặc chạy từng bước để xem khoảng <code>[l, r]</code> thu hẹp dần như thế nào.</p>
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
  const foundShown = stepping
    ? (step.cmp === 0 ? step.mid : -1)
    : (sorted ? run.found : -1);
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
  bounds.innerHTML =
    '<span class="labx-bound"><code>lower_bound(x)</code> = <b>' + run.lower + '</b>' +
    (run.lower < lab17Arr.length ? ' (a[' + run.lower + '] = ' + lab17Arr[run.lower] + ', phần tử đầu tiên ≥ x)' : ' (= n, mọi phần tử đều &lt; x)') + '</span>' +
    '<span class="labx-bound"><code>upper_bound(x)</code> = <b>' + run.upper + '</b>' +
    (run.upper < lab17Arr.length ? ' (a[' + run.upper + '] = ' + lab17Arr[run.upper] + ', phần tử đầu tiên &gt; x)' : ' (= n, không có phần tử &gt; x)') + '</span>' +
    '<span class="labx-bound">x xuất hiện <b>' + count + ' lần</b> (= upper − lower)</span>';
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
    bubble.innerHTML = (run.found >= 0
      ? 'Tìm <b>x = ' + lab17X + '</b> trong mảng ' + lab17Arr.length + ' phần tử: thấy tại <b>a[' + run.found + ']</b> ' +
        'sau <b>' + run.steps.length + ' lần</b> so sánh ở giữa. '
      : 'Tìm <b>x = ' + lab17X + '</b>: <b>không có</b> trong mảng, thuật toán kết luận sau <b>' +
        run.steps.length + ' lần</b> so sánh. ') +
      'Em sửa mảng, đổi x, hoặc bấm <b>Chạy từng bước</b> để xem khoảng <code>[l, r]</code> thu hẹp.';
    $('lab17Info').textContent = '';
    result.innerHTML = conclusion;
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
    btn: $('lab17Step'), backBtn: $('lab17Back'), resetBtn: $('lab17Reset'),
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
      <p>Đổi a, b, m tùy ý — kết quả cập nhật ngay, hoặc chạy từng bước theo từng bit của b để xem <code>res</code> và <code>base</code> biến đổi.</p>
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
    $('lab11Res').textContent = run.result;
    $('lab11Base').textContent = ((lab11A % lab11M) + lab11M) % lab11M;
    $('lab11ResSub').textContent = 'Kết quả cuối cùng (chạy từng bước để xem res gom dần).';
    $('lab11BaseSub').textContent = 'base ban đầu = a % m = ' + (((lab11A % lab11M) + lab11M) % lab11M) + '.';
    bubble.innerHTML = '<code>' + lab11A + '<sup>' + lab11B + '</sup> mod ' + lab11M + ' = ' + run.result + '</code> ' +
      'sau <b>' + run.steps.length + ' bước</b> (bằng số bit của b = ' + lab11B + ', dạng nhị phân <code>' + run.bits + '</code>) ' +
      'thay vì nhân lặp ' + lab11B + ' lần. Em đổi a, b, m hoặc bấm <b>Chạy từng bước</b> để xem từng bit.';
    $('lab11Info').textContent = '';
    result.innerHTML = '<b>Kết quả:</b> ' + lab11A + '<sup>' + lab11B + '</sup> mod ' + lab11M + ' = <b>' + run.result + '</b>. ' + lab11CheckText(run);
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
    btn: $('lab11Step'), backBtn: $('lab11Back'), resetBtn: $('lab11Reset'),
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
      <p>Sửa mảng và đổi tiêu chí <code>cmp</code> — thứ tự đích cập nhật ngay, hoặc chạy từng bước để xem
         hai phần tử kề nhau được so sánh và đổi chỗ theo comparator như thế nào.</p>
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
    bubble.innerHTML = 'Mảng [' + lab22Arr.join(', ') + '] xếp <b>' + modeLabel + '</b> sẽ thành <b>[' +
      run.sorted.join(', ') + ']</b>. Em sửa từng ô, đổi tiêu chí <code>cmp</code>, hoặc bấm ' +
      '<b>Chạy từng bước</b> để xem từng cặp kề nhau được hỏi <code>cmp</code> thế nào.';
    $('lab22Info').textContent = '';
    result.innerHTML = finalText;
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
    btn: $('lab22Step'), backBtn: $('lab22Back'), resetBtn: $('lab22Reset'),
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
      <p>Bấm ô để đổi đất/nước, đổi điểm bắt đầu, chọn BFS loang hay DFS — kết quả cập nhật ngay,
         hoặc chạy từng bước để xem hàng đợi/ngăn xếp biến đổi thế nào.</p>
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
  const distShown = stepping ? step.dist : run.dist;
  const processedSet = new Set((stepping ? step.processed : run.order).map((p) => p[0] + ',' + p[1]));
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
      : 'Đã thăm <b>' + step.processed.length + ' / ' + run.visited + ' ô</b> của đảo, còn <b>' +
        step.frontier.length + ' ô</b> đang chờ trong ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + '.';
  } else {
    bubble.innerHTML = (isBfs ? '<b>BFS</b>' : '<b>DFS</b>') + ' từ <code>' + lab27CellName(lab27Start) +
      '</code> thăm được <b>' + run.visited + ' ô</b>, ' + distWord + ' xa nhất <b>' + run.maxDist +
      '</b>; cả lưới có <b>' + islands.count + ' đảo</b>. Em bấm ô đổi đất/nước, đổi điểm bắt đầu, ' +
      'hoặc bấm <b>Chạy từng bước</b> để xem ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + ' chạy.';
    $('lab27Info').textContent = '';
    result.innerHTML = finalText;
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
    btn: $('lab27Step'), backBtn: $('lab27Back'), resetBtn: $('lab27Reset'),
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
      <p>Bấm hai đỉnh để thêm/bớt cạnh, đổi đỉnh bắt đầu, chọn BFS hay DFS — thứ tự thăm và số thành phần
         liên thông cập nhật ngay, hoặc chạy từng bước để xem hàng đợi/ngăn xếp.</p>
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
  const compShown = stepping ? step.compOf : run.compOf;
  const orderShown = stepping ? step.order : run.order;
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
    bubble.innerHTML = (isBfs ? '<b>BFS</b>' : '<b>DFS</b>') + ' từ đỉnh <code>' + lab29Start +
      '</code> thăm theo thứ tự <b>' + run.order.join(' → ') + '</b>, đồ thị có <b>' + run.compCount +
      ' thành phần liên thông</b>. Em bấm hai đỉnh để sửa cạnh, đổi đỉnh bắt đầu, hoặc bấm ' +
      '<b>Chạy từng bước</b> để xem ' + (isBfs ? 'hàng đợi' : 'ngăn xếp') + ' chạy.';
    $('lab29Info').textContent = '';
    result.innerHTML = finalText;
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
    btn: $('lab29Step'), backBtn: $('lab29Back'), resetBtn: $('lab29Reset'),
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
      <p>Sửa mảng, đoạn <code>[l, r]</code> và số cộng <code>v</code> — bảng cộng dồn và đáp án cập nhật ngay,
         hoặc chạy từng bước để xem <code>pref</code> dựng từng ô và mảng hiệu khôi phục từng vị trí.</p>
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
    const shown = stepping ? step.prefShown.length - 1 : n;
    const cells = [];
    for (let i = 0; i <= n; i++) {
      let cls = '';
      let tag = '';
      if (i > shown) cls = 'is-pending';
      else if (stepping && step.type === 'build' && i === step.i) { cls = 'is-current'; tag = 'vừa dựng'; }
      else if (stepping && step.type === 'query' && (i === lab16R || i === lab16L - 1)) {
        cls = 'is-done'; tag = i === lab16R ? 'pref[r]' : 'pref[l−1]';
      } else if (!stepping && (i === lab16R || i === lab16L - 1)) {
        cls = 'is-done'; tag = i === lab16R ? 'pref[r]' : 'pref[l−1]';
      }
      cells.push({ label: 'pref[' + i + ']', value: i > shown ? '?' : run.pref[i], cls, tag });
    }
    $('lab16Row2').innerHTML = labzRowHtml(cells);
  } else {
    const diffShown = stepping ? step.diffShown : run.diff;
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
    const recShown = stepping ? step.restoredShown : run.restored;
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
    $('lab16Info').textContent = '';
    if (!isDiff) {
      bubble.innerHTML = 'Bảng cộng dồn <code>pref = [' + run.pref.join(', ') + ']</code>. Tổng đoạn <code>[' + lab16L + ', ' + lab16R +
        '] = pref[' + lab16R + '] − pref[' + (lab16L - 1) + '] = ' + run.segSum + '</code> — một phép trừ <code>O(1)</code>. ' +
        'Em sửa mảng, đổi <code>l, r</code>, hoặc bấm <b>Chạy từng bước</b> để xem <code>pref</code> dựng từng ô.';
      result.innerHTML = '<b>Đáp án:</b> tổng đoạn [' + lab16L + ', ' + lab16R + '] = <b>' + run.segSum + '</b> (kiểm lại: ' + segText + ' = ' + run.segSum + ').';
    } else {
      bubble.innerHTML = 'Cộng <code>' + lab16V + '</code> vào đoạn <code>[' + lab16L + ', ' + lab16R + ']</code> chỉ cần hai dấu ghi: ' +
        '<code>diff[' + lab16L + '] += ' + lab16V + '</code> và <code>diff[' + (lab16R + 1) + '] −= ' + lab16V +
        '</code>, cộng dồn <code>diff</code> rồi cộng vào <code>a</code> được mảng mới. Bấm <b>Chạy từng bước</b> để xem từng vị trí khôi phục.';
      result.innerHTML = '<b>Mảng mới:</b> [' + run.restored.join(', ') + '] (mảng cũ [' + lab16Arr.join(', ') + ']).';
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
    btn: $('lab16Step'), backBtn: $('lab16Back'), resetBtn: $('lab16Reset'),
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
      <p>Sửa mảng và <code>K</code> (đếm cặp) hoặc <code>S</code> (cửa sổ) — đáp án cập nhật ngay,
         hoặc chạy từng bước để xem hai con trỏ <code>l, r</code> trượt một chiều như thế nào.</p>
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
        const best = stepping ? step.best : run.best;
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
      bubble.innerHTML = 'Mảng đã sắp xếp, đếm cặp tổng <code>K = ' + lab18K + '</code> được <b>' + run.total + ' cặp</b> sau <b>' +
        run.steps.length + ' bước</b> hai con trỏ (thay vì hai vòng lặp lồng nhau). Em sửa mảng, đổi <code>K</code>, hoặc bấm <b>Chạy từng bước</b>.';
      $('lab18Info').textContent = '';
      result.innerHTML = finalText;
      chips.innerHTML = '<span class="labz-chips-label">Các cặp:</span>' + pairChips(run.pairs);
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
      bubble.innerHTML = 'Cửa sổ trượt tìm đoạn dài nhất có tổng không quá <code>S = ' + lab18S + '</code>: ' + bestText +
        '. Cả <code>l</code> và <code>r</code> chỉ đi một chiều nên tổng số bước là <code>O(n)</code>. Bấm <b>Chạy từng bước</b> để xem mở phải thu trái.';
      $('lab18Info').textContent = '';
      result.innerHTML = finalText;
      chips.innerHTML = '<span class="labz-chips-label">Đáp án tốt nhất:</span><span class="laby-chip">dài ' + run.best.len + '</span>';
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
    btn: $('lab18Step'), backBtn: $('lab18Back'), resetBtn: $('lab18Reset'),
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
      <p>Sửa mệnh giá, số tiền cần đổi hoặc danh sách việc — lựa chọn tham lam cập nhật ngay,
         hoặc chạy từng bước để nghe Thầy giải thích vì sao chọn như vậy ở mỗi bước.</p>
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
  if (step) {
    for (const s of run.steps) {
      decided.set(s.job.idx, s.take ? 'chosen' : 'skipped');
      if (s === step) break;
    }
  } else {
    for (const s of run.steps) decided.set(s.job.idx, s.take ? 'chosen' : 'skipped');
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
    const takenShown = stepping ? step.taken : run.taken;
    $('lab19Taken').innerHTML = '<span class="labz-chips-label">Đã lấy:</span>' +
      (takenShown.length
        ? takenShown.map((d) => '<span class="laby-chip">' + d + '</span>').join('')
        : '<span class="laby-chips-empty">(chưa lấy tờ nào)</span>') +
      '<span class="labz-chips-label">Còn lại:</span><span class="laby-chip">' +
      (stepping ? step.remAfter : run.rem) + '</span>';
    const greedyText = run.ok
      ? 'tham lam dùng <b>' + run.count + ' tờ</b> (' + run.taken.join(' + ') + ' = ' + lab19Amount + ')'
      : 'tham lam <b>không đổi hết được</b> (còn dư ' + run.rem + ' mà không tờ nào vừa)';
    const optText = opt.count === null
      ? 'không cách nào đổi đúng ' + lab19Amount + ' bằng các mệnh giá này'
      : 'tối ưu là <b>' + opt.count + ' tờ</b> (' + opt.coins.join(' + ') + ')';
    const greedyWrong = (run.ok && opt.count !== null && run.count > opt.count) || (!run.ok && opt.count !== null);
    compare.innerHTML =
      '<span class="labx-bound">Tham lam: <b>' + (run.ok ? run.count + ' tờ' : 'không đổi hết') + '</b></span>' +
      '<span class="labx-bound">Tối ưu (đối chiếu bằng quy hoạch động): <b>' + (opt.count === null ? 'không đổi được' : opt.count + ' tờ') + '</b></span>' +
      '<span class="labx-bound">' + (greedyWrong
        ? '<b>Tham lam SAI ở ca này</b> — chọn tốt nhất trước mắt làm hỏng đáp án tối ưu!'
        : (opt.count === null ? 'Cả hai đều không đổi được.' : 'Ca này tham lam khớp tối ưu — nhưng khớp một ca chưa phải chứng minh.')) + '</span>';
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
      bubble.innerHTML = 'Đổi <b>' + lab19Amount + '</b> bằng mệnh giá [' + run.denoms.join(', ') + ']: ' + greedyText +
        '; ' + optText + '.' +
        (greedyWrong ? ' <b>Tham lam sai ở ca này!</b> Đừng áp dụng tham lam theo cảm giác — hãy thử tìm phản ví dụ nhỏ như thế này trước khi tin.' : '') +
        ' Em sửa mệnh giá, số tiền, hoặc bấm <b>Chạy từng bước</b>.';
      $('lab19Info').textContent = '';
      result.innerHTML = '<b>Kết quả:</b> ' + greedyText + '; ' + optText + '.';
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
    compare.innerHTML =
      '<span class="labx-bound">Tham lam kết thúc sớm nhất: <b>' + run.count + ' việc</b></span>' +
      '<span class="labx-bound">Thứ tự xét (theo giờ kết thúc): <b>' +
      run.order.map((j) => lab19JobName(j.idx) + '(' + j.start + '–' + j.end + ')').join(' → ') + '</b></span>' +
      '<span class="labx-bound">Với xếp lịch, tham lam này <b>cho tối ưu</b> (đã chứng minh được).</span>';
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
      bubble.innerHTML = 'Sắp xếp theo <b>giờ kết thúc tăng dần</b> (không phải giờ bắt đầu!) rồi chọn việc nào bắt đầu sau khi việc trước kết thúc: ' +
        'chọn được <b>' + run.count + ' việc</b> (' + chosenNames + '), và đó là tối đa. Em sửa giờ các việc hoặc bấm <b>Chạy từng bước</b>.';
      $('lab19Info').textContent = '';
      result.innerHTML = '<b>Kết quả:</b> chọn được tối đa <b>' + run.count + ' việc</b>: ' + chosenNames + '.';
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
    btn: $('lab19Step'), backBtn: $('lab19Back'), resetBtn: $('lab19Reset'),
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
      <p>Đổi <code>n</code> — số hoán vị và cây thử-quay lui cập nhật ngay, hoặc chạy từng bước để xem
         <b>thử → đệ quy → hoàn tác</b> diễn ra thế nào ở từng nhánh.</p>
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
  $('lab20Formula').textContent = 'số hoán vị = ' + lab20N + '! = ' + run.fact + ' — độ phức tạp O(n!)';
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
  const resultKeys = new Set((stepping ? step.results : run.results).map((r) => r.join('-')));
  const currentKey = pathShown.join('-');
  $('lab20Tree').innerHTML = lab20TreeNodes(lab20N).map((node) => {
    const key = node.join('-');
    let cls = 'labz-tnode';
    let state = '';
    if (!stepping) {
      if (node.length === lab20N) { cls += ' is-result'; state = 'hoán vị'; }
    } else if (key === currentKey && step.type !== 'back') {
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
  }).join('');
  const resultsShown = stepping ? step.results : run.results;
  $('lab20Results').innerHTML = '<span class="labz-chips-label">Hoán vị đã sinh (' + resultsShown.length + ' / ' + run.fact + '):</span>' +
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
    bubble.innerHTML = 'Quay lui liệt kê <b>' + run.fact + ' hoán vị</b> của <code>1..' + lab20N + '</code> (' + lab20N + '! = ' + run.fact +
      ') trong <b>' + run.steps.length + ' bước</b> thử/sinh/hoàn tác. Vì tại mỗi vị trí nó thử mọi số chưa dùng và hoàn tác sạch sẽ nên liệt kê đủ mà không sót. ' +
      'Em đổi <code>n</code> hoặc bấm <b>Chạy từng bước</b> để đi theo từng nhánh của cây.';
    $('lab20Info').textContent = '';
    result.innerHTML = '<b>Kết quả:</b> ' + run.fact + ' hoán vị của 1..' + lab20N + ': ' +
      run.results.map((r) => '[' + r.join(', ') + ']').join(' ') + '.';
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
    btn: $('lab20Step'), backBtn: $('lab20Back'), resetBtn: $('lab20Reset'),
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
      <p>Sửa trọng lượng, giá trị từng món và sức chứa <code>W</code> — bảng <code>dp</code> và đáp án cập nhật ngay,
         hoặc chạy từng bước để xem từng ô so hai lựa chọn <b>lấy / không lấy</b> rồi truy vết món đã chọn.</p>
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
  const chosenShown = !stepping ? run.chosen
    : (inTrace ? step.chosenSoFar : []);
  lab24RenderItems(run, chosenShown, !!(opts && opts.keepItems));

  const traceSet = new Set((!stepping ? run.traceCells
    : (inTrace ? step.traceShown : [])).map((c) => c[0] + ',' + c[1]));
  let html = '<table class="labw-table" aria-label="Bảng dp knapsack"><thead><tr><th>dp[i][w]</th>';
  for (let cap = 0; cap <= lab24W; cap++) html += '<th>w=' + cap + '</th>';
  html += '</tr></thead><tbody>';
  for (let i = 0; i <= n; i++) {
    html += '<tr><th>' + (i === 0 ? '0 món' : 'Món ' + i + ' (' + lab24Items[i - 1][0] + ',' + lab24Items[i - 1][1] + ')') + '</th>';
    for (let cap = 0; cap <= lab24W; cap++) {
      const shown = !stepping || i === 0 ||
        (1 + (i - 1) * (lab24W + 1) + cap) <= stepPos;
      let cls = '';
      if (!shown) cls = 'is-pending';
      else if (stepping && step.type === 'cell' && step.i === i && step.cap === cap) cls = 'is-current';
      else if (stepping && step.type === 'cell' && i === step.i - 1 &&
        (cap === step.cap || (step.take !== null && cap === step.cap - step.wi))) cls = 'is-src';
      else if (stepping && step.type === 'trace' && i === step.i && cap === step.capBefore) cls = 'is-current';
      else if (traceSet.has(i + ',' + cap)) cls = 'is-trace';
      if (!stepping && i === n && cap === lab24W) cls += ' is-final';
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
    $('lab24Info').textContent = '';
    bubble.innerHTML = 'Với <code>W = ' + lab24W + '</code>, giá trị lớn nhất là <code>dp[' + n + '][' + lab24W + '] = ' + run.best +
      '</code>: ' + chosenText + ' (tổng nặng ' + run.totalW + '). Đường xanh đậm là truy vết từ ô cuối ngược lên. ' +
      'Em sửa món, đổi <code>W</code>, hoặc bấm <b>Chạy từng bước</b> để xem từng ô chọn lấy hay không lấy.';
    result.innerHTML = finalText;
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
    btn: $('lab24Step'), backBtn: $('lab24Back'), resetBtn: $('lab24Reset'),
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
      <p>Sửa từng ô của mảng — độ dài dãy con tăng dài nhất (LIS) cập nhật ngay, hoặc chạy từng bước theo
         cách <code>dp[i]</code> <code>O(n²)</code> hay cách nhanh mảng <code>d</code> + <code>lower_bound</code> <code>O(n log n)</code> của bài giảng.</p>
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
      else if ((!stepping || lastStep) && run.seqIdx.indexOf(i) !== -1) { cls = 'labw-cell-chosen'; tag = 'trong LIS'; }
      return { label: 'a[' + i + ']', aria: 'Phần tử a[' + i + ']', cls, tag };
    },
    onChange: (keep) => { if (lab25Stepper) lab25Stepper.reset(); lab25Render(undefined, { keepArr: keep }); },
    onRemove: (i) => { if (lab25Arr.length > 2) { lab25Arr.splice(i, 1); lab25Changed(); } },
  });

  if (!isD) {
    const shown = stepping ? step.i : n - 1;
    $('lab25Row2').innerHTML = labzRowHtml(lab25Arr.map((v, i) => ({
      label: 'dp[' + i + ']',
      value: i <= shown ? run.dp[i] : '?',
      cls: i > shown ? 'is-pending'
        : (stepping && i === step.i ? 'is-current'
          : ((!stepping || lastStep) && run.seqIdx.indexOf(i) !== -1 ? 'is-done' : '')),
      tag: stepping && i === step.i ? 'vừa tính' : '',
    })));
  } else {
    const dShown = stepping ? step.dAfter : run.dFinal;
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
    $('lab25Info').textContent = '';
    bubble.innerHTML = 'Dãy [' + lab25Arr.join(', ') + '] có LIS dài <b>' + run.length + '</b>, ví dụ [' + run.seq.join(', ') + '] (tô xanh đậm). ' +
      (isD
        ? 'Mảng <code>d</code> cuối cùng là [' + run.dFinal.join(', ') + ']: độ dài đúng, nhưng đừng vội coi <code>d</code> là dãy con thật. '
        : 'Bảng <code>dp = [' + run.dp.join(', ') + ']</code>, đáp án là giá trị lớn nhất trong bảng. ') +
      'Em sửa mảng, đổi cách tính, hoặc bấm <b>Chạy từng bước</b>.';
    result.innerHTML = finalText;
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
    btn: $('lab25Step'), backBtn: $('lab25Back'), resetBtn: $('lab25Reset'),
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
      <p>Đổi kích thước lưới, bấm vào ô để đặt/gỡ chướng ngại — số đường cập nhật ngay, hoặc chạy từng bước
         để xem bảng điền theo hàng và truy vết một đường đi từ đích ngược về điểm bắt đầu.</p>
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
  const pathSet = new Set((!stepping ? run.path
    : (inTrace ? step.pathShown : [])).map((p) => p[0] + ',' + p[1]));

  const grid = $('lab26Grid');
  grid.style.setProperty('--laby-cols', C);
  grid.innerHTML = '';
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      const blocked = lab26Blocked[i][j];
      const shown = !stepping || (i * C + j) <= stepPos || inTrace;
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
        (blocked ? ' đang bị chặn, bấm để gỡ' : ', dp = ' + run.dp[i][j] + ', bấm để đặt chướng ngại'));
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
    $('lab26Info').textContent = '';
    bubble.innerHTML = run.total > 0
      ? 'Lưới ' + R + '×' + C + ' này có <b>' + run.total + ' đường</b> từ (0,0) tới (' + (R - 1) + ',' + (C - 1) +
        '); một đường tô xanh đậm là ' + pathText + '. Em bấm ô để đặt/gỡ chướng ngại, đổi kích thước, hoặc bấm <b>Chạy từng bước</b>.'
      : 'Lưới ' + R + '×' + C + ' này có <b>0 đường</b>: chướng ngại chắn hết lối đi. Em gỡ bớt một ô tường hoặc bấm <b>Chạy từng bước</b> để xem số 0 lan ra sao.';
    result.innerHTML = finalText;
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
    btn: $('lab26Step'), backBtn: $('lab26Back'), resetBtn: $('lab26Reset'),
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
      <p>Bấm hai đỉnh để thêm/bớt cạnh, sửa trọng số ngay trong danh sách cạnh, chọn đỉnh nguồn và đỉnh đích —
         khoảng cách cập nhật ngay, hoặc chạy từng bước để xem hàng đợi ưu tiên lấy đỉnh, chốt đỉnh và nới lỏng từng cạnh.</p>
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
  const distShown = run.negative ? null : (stepping ? step.dist : run.dist);
  const settledShown = stepping ? step.settled : (run.negative ? [] : run.settledOrder);
  const path = run.negative ? [] : lab30Path(run.prev, run.dist, lab30Source, lab30Target);
  const pathEdges = new Set();
  for (let k = 1; k < path.length; k++) {
    pathEdges.add(Math.min(path[k - 1], path[k]) + '-' + Math.max(path[k - 1], path[k]));
  }
  const showPath = !stepping || stepPos === run.steps.length - 1;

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
    $('lab30Info').textContent = '';
    bubble.innerHTML = 'Từ nguồn <code>' + lab30Source + '</code>, khoảng cách ngắn nhất là <code>dist = [' + distText + ']</code>' +
      (path.length ? '; đường tới đích ' + lab30Target + ' là <b>' + path.join(' → ') + '</b> dài ' + run.dist[lab30Target] + ' (tô xanh đậm)' : '; đích ' + lab30Target + ' không tới được') +
      '. Thứ tự chốt đỉnh: ' + run.settledOrder.join(' → ') + '. Em sửa cạnh/trọng số, đổi nguồn/đích, hoặc bấm <b>Chạy từng bước</b> để xem hàng đợi ưu tiên.';
    result.innerHTML = finalText;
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
    btn: $('lab30Step'), backBtn: $('lab30Back'), resetBtn: $('lab30Reset'),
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

/* Bảng lab theo lesson id — điểm gắn duy nhất cho các đợt nhân rộng sau:
   thêm bài mới chỉ cần một dòng { html, init, destroy } ở đây; pill
   "Thử tham số" trỏ tới #sec-lab<id>, lab chèn sau "Chạy tay từng bước",
   init chạy sau nút Copy mã, destroy gọi ở mọi chỗ gỡ thân bài. */
const LESSON_LABS = {
  9: { html: lab9LabHtml, init: lab9Init, destroy: lab9Destroy },
  11: { html: lab11LabHtml, init: lab11Init, destroy: lab11Destroy },
  15: { html: l15LabHtml, init: l15InitLabs, destroy: l15DestroyLabs },
  16: { html: lab16LabHtml, init: lab16Init, destroy: lab16Destroy },
  17: { html: lab17LabHtml, init: lab17Init, destroy: lab17Destroy },
  18: { html: lab18LabHtml, init: lab18Init, destroy: lab18Destroy },
  19: { html: lab19LabHtml, init: lab19Init, destroy: lab19Destroy },
  20: { html: lab20LabHtml, init: lab20Init, destroy: lab20Destroy },
  22: { html: lab22LabHtml, init: lab22Init, destroy: lab22Destroy },
  24: { html: lab24LabHtml, init: lab24Init, destroy: lab24Destroy },
  25: { html: lab25LabHtml, init: lab25Init, destroy: lab25Destroy },
  26: { html: lab26LabHtml, init: lab26Init, destroy: lab26Destroy },
  27: { html: lab27LabHtml, init: lab27Init, destroy: lab27Destroy },
  29: { html: lab29LabHtml, init: lab29Init, destroy: lab29Destroy },
  30: { html: lab30LabHtml, init: lab30Init, destroy: lab30Destroy },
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
