// Khóa học C++ cùng Thầy Sinh — Node.js + Express server.
// - Serves public/ (single-page app, no build step).
// - JSON APIs for lessons / practice / auth / progress / judging.
// - Accounts/progress/sessions live in Firestore (server/state document)
//   so they survive redeploys; data/*.json files are a local cache only.
//   Anti-overwrite guard: Firestore is never written before this process
//   has read the remote state successfully (see initPersistence).
// - Automatic backups: accounts + quiz/practice progress (never sessions
//   or reset tokens) are copied daily into server/state/backups/<id>
//   documents, keeping the 14 most recent (see the backup section).
// - Judging compiles with g++ via argument arrays only (no shell, no string
//   interpolation of user code), 2s timeout per test enforced by a Node
//   timer + SIGKILL (spawn with explicit stdin pipe), temp dir under /tmp
//   removed after each run.
'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const RESET_TOKENS_FILE = path.join(DATA_DIR, 'reset-tokens.json');
// Email khôi phục mật khẩu cho tài khoản quản trị (giáo viên). Đổi bằng
// biến môi trường ADMIN_RECOVERY_EMAIL nếu cần. Máy chủ không có dịch vụ
// gửi mail (không SMTP, không Gmail API), nên email này được dùng làm
// địa chỉ nhận yêu cầu khôi phục qua mailto + hiển thị trên trang đăng
// nhập; liên kết đặt lại một lần được hiện trên màn hình và ghi vào log
// của máy chủ (xem POST /api/auth/forgot-password).
const ADMIN_RECOVERY_EMAIL = process.env.ADMIN_RECOVERY_EMAIL || 'lopttgdtxtn@gmail.com';

const lessons = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'lessons.json'), 'utf8'));
const practice = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'practice.json'), 'utf8'));

// ------------------------------------------------------------------ store
function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}
function saveJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

let users = loadJson(USERS_FILE, { users: [] });
let store = loadJson(STORE_FILE, { progress: {}, practice: {} });
if (!store.practice) store.practice = {};
// One-time password-reset tokens: { sha256(token): { username, expiresAt } }.
// Persisted in Firestore state + local cache like users/sessions, so a
// reset link survives a server restart/redeploy within its 30-min life.
let resetTokens = loadJson(RESET_TOKENS_FILE, {});
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

// ------------------------------------------------------------------ auth
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function makeUser(username, password, role, displayName) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    username,
    role,
    displayName: displayName || username,
    salt,
    hash: hashPassword(password, salt),
    createdAt: new Date().toISOString(),
  };
}
function findUser(username) {
  return users.users.find((u) => u.username === username);
}
function randomPassword(len = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  const buf = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
  return out;
}

// ------------------------------------------------------------------
// Firestore persistence (PRIMARY store for users / progress / sessions)
//
// Render free has no persistent disk: every redeploy starts from a fresh
// container, so data/users.json, data/store.json and data/sessions.json
// written at runtime are lost and every account + password is wiped.
// Firestore (project khoa-hoc-cpp-thay-sinh, Spark free) survives
// redeploys. Local JSON files remain as a cache/fallback only.
//
// Auth: no service-account key exists and none is needed. The server
// signs in to Firebase Auth (Email/Password provider, already enabled)
// as a deterministic service identity with the public web apiKey that is
// already in public/app.js. The password is derived from that apiKey, so
// it is reproducible on every fresh container. (The Firestore rules
// currently let ANY authenticated user read/write all documents, so this
// service password is not a security boundary — see the note in README
// about tightening the rules to this service identity.)
// ------------------------------------------------------------------
const FIREBASE_PROJECT_ID = 'khoa-hoc-cpp-thay-sinh';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBHg6XQ2XPv9D-HeWp9NMfe-3IInOG8CgM';
const FB_SERVICE_EMAIL = 'server@khoa-hoc-cpp-thay-sinh.firebaseapp.com';
const FB_DOCS_ROOT = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
// OFFLINE SAFETY SWITCHES (incident 2026-12-12: a verification copy once
// connected to the real Firestore and changed the teacher password).
//  - FIRESTORE_MOCK_FILE=<path>: every Firestore read/write goes to that
//    local JSON file instead; the real Firebase is never contacted
//    (fbFetchJson refuses to run). For offline verification only.
//  - FIREBASE_DISABLED=1: no Firestore at all — degraded safe mode,
//    local cache only, no seeding, no backups.
// Neither variable is set in production (Render), so live behaviour is
// unchanged. /api/health reports firestoreMode so a test copy can prove
// which mode it is in before any write happens.
const FIRESTORE_MOCK_FILE = process.env.FIRESTORE_MOCK_FILE || '';
const FIREBASE_DISABLED = process.env.FIREBASE_DISABLED === '1' || !!FIRESTORE_MOCK_FILE;
const FIRESTORE_MODE = FIRESTORE_MOCK_FILE ? 'mock' : (FIREBASE_DISABLED ? 'disabled' : 'real');
function fbServicePassword() {
  return 'srv-' + crypto.createHash('sha256')
    .update('khoa-hoc-cpp-thay-sinh-server:' + FIREBASE_API_KEY)
    .digest('hex').slice(0, 32);
}
let fbIdToken = null;
let fbIdTokenExp = 0;
let fbRefreshToken = null;
let fbReady = false;
// ANTI-OVERWRITE GUARD (incident 2026-12-12): true only after this process
// has successfully READ the Firestore state document, or confirmed via a
// 404 that the document truly does not exist yet (genuine first run).
// Until then fbSaveState() must never write to Firestore: after a redeploy
// the local cache is empty, so writing it would erase every account,
// progress record and session stored remotely. A failed read at startup
// therefore means degraded safe mode (local cache only), never seeding.
let fbStateLoaded = false;
let fbSaveSkippedWarned = false;
let fbAuthFailedAt = 0; // backoff: after a failed sign-in, wait 60s before retrying (avoids TOO_MANY_ATTEMPTS_TRY_LATER)

async function fbFetchJson(url, opts) {
  // Hard guarantee for offline copies: in mock/disabled mode no request
  // to Google/Firebase is ever made, whatever the caller intended.
  if (FIREBASE_DISABLED) throw new Error('firebase disabled in this process (FIRESTORE_MODE=' + FIRESTORE_MODE + ')');
  const r = await fetch(url, opts);
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { /* leave null */ }
  if (!r.ok) {
    const msg = (data && data.error && data.error.message) || ('HTTP ' + r.status);
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  return data;
}

// ------------------------------------------------------------------
// Document helpers over the Firestore REST API, with a local-file mock
// behind the same interface. Paths are relative to the documents root,
// e.g. 'server/state' or 'server/state/backups/<id>'. The mock stores
// { docs: { <relativePath>: { fields: {...} } } } in FIRESTORE_MOCK_FILE
// so offline verification exercises the exact same code paths (load,
// save, backup, list, prune, restore) without touching real data.
function mockLoadDocs() {
  const data = loadJson(FIRESTORE_MOCK_FILE, { docs: {} });
  if (!data.docs || typeof data.docs !== 'object') data.docs = {};
  return data;
}
function mockSaveDocs(data) { saveJson(FIRESTORE_MOCK_FILE, data); }

async function fbGetDoc(relPath) {
  if (FIRESTORE_MOCK_FILE) {
    const doc = mockLoadDocs().docs[relPath];
    return doc ? { name: `${FB_DOCS_ROOT}/${relPath}`, fields: doc.fields || {} } : null;
  }
  const token = await fbGetIdToken();
  return fbFetchJson(`https://firestore.googleapis.com/v1/${FB_DOCS_ROOT}/${relPath}`, {
    headers: { Authorization: 'Bearer ' + token },
  }).catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });
}
async function fbPatchDoc(relPath, fields, maskFieldPaths) {
  if (FIRESTORE_MOCK_FILE) {
    const data = mockLoadDocs();
    const existing = data.docs[relPath] || { fields: {} };
    for (const k of maskFieldPaths) {
      if (fields[k] !== undefined) existing.fields[k] = fields[k];
    }
    data.docs[relPath] = existing;
    mockSaveDocs(data);
    return;
  }
  const token = await fbGetIdToken();
  const mask = maskFieldPaths.map((f) => 'updateMask.fieldPaths=' + encodeURIComponent(f)).join('&');
  await fbFetchJson(`https://firestore.googleapis.com/v1/${FB_DOCS_ROOT}/${relPath}?${mask}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
}
async function fbDeleteDoc(relPath) {
  if (FIRESTORE_MOCK_FILE) {
    const data = mockLoadDocs();
    delete data.docs[relPath];
    mockSaveDocs(data);
    return;
  }
  const token = await fbGetIdToken();
  await fbFetchJson(`https://firestore.googleapis.com/v1/${FB_DOCS_ROOT}/${relPath}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer ' + token },
  }).catch((e) => { if (e.status !== 404) throw e; });
}
// List the direct child documents of a collection, e.g.
// 'server/state/backups'. Returns [] when the collection does not exist.
async function fbListDocs(relCollection) {
  if (FIRESTORE_MOCK_FILE) {
    const prefix = relCollection + '/';
    return Object.entries(mockLoadDocs().docs)
      .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(([p, doc]) => ({ name: `${FB_DOCS_ROOT}/${p}`, fields: doc.fields || {} }));
  }
  const token = await fbGetIdToken();
  const out = [];
  let pageToken = '';
  do {
    const url = `https://firestore.googleapis.com/v1/${FB_DOCS_ROOT}/${relCollection}?pageSize=100`
      + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    const data = await fbFetchJson(url, { headers: { Authorization: 'Bearer ' + token } })
      .catch((e) => { if (e.status === 404) return {}; throw e; });
    for (const doc of data.documents || []) out.push(doc);
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

// Sign the service identity in (creating it on first use) and keep a
// fresh ID token. Returns the ID token or throws.
async function fbGetIdToken() {
  if (FIRESTORE_MOCK_FILE) return 'mock-token';
  if (FIREBASE_DISABLED) throw new Error('firebase disabled in this process');
  if (fbIdToken && Date.now() < fbIdTokenExp - 60000) return fbIdToken;
  if (Date.now() - fbAuthFailedAt < 60000) throw new Error('firebase auth backoff');
  const key = FIREBASE_API_KEY;
  const password = fbServicePassword();
  const signIn = () => fbFetchJson(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: FB_SERVICE_EMAIL, password, returnSecureToken: true }),
  });
  if (fbRefreshToken) {
    try {
      const d = await fbFetchJson(`https://securetoken.googleapis.com/v1/token?key=${key}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: fbRefreshToken }),
      });
      fbIdToken = d.id_token;
      fbRefreshToken = d.refresh_token;
      fbIdTokenExp = Date.now() + Number(d.expires_in || 3600) * 1000;
      return fbIdToken;
    } catch (_) { fbRefreshToken = null; /* fall through to password sign-in */ }
  }
  let data;
  try {
    data = await signIn();
  } catch (e) {
    // signInWithPassword returns INVALID_LOGIN_CREDENTIALS both for a
    // wrong password and for a not-yet-created user, so on any failure
    // try creating the service identity first (EMAIL_EXISTS is fine —
    // it just means the identity already exists), then sign in again.
    try {
      await fbFetchJson(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${key}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: FB_SERVICE_EMAIL, password, returnSecureToken: true }),
      });
    } catch (e2) {
      if (!String(e2.message || '').includes('EMAIL_EXISTS')) { fbAuthFailedAt = Date.now(); throw e2; }
    }
    try {
      data = await signIn();
    } catch (e3) {
      fbAuthFailedAt = Date.now();
      throw e3;
    }
  }
  fbIdToken = data.idToken;
  fbRefreshToken = data.refreshToken;
  fbIdTokenExp = Date.now() + Number(data.expiresIn || 3600) * 1000;
  return fbIdToken;
}

function fbStateFields() {
  return {
    usersJson: { stringValue: JSON.stringify(users) },
    progressJson: { stringValue: JSON.stringify(store) },
    sessionsJson: { stringValue: JSON.stringify(Object.fromEntries(sessions)) },
    resetTokensJson: { stringValue: JSON.stringify(resetTokens) },
  };
}
function fbParseState(doc) {
  const f = (doc && doc.fields) || {};
  const out = {};
  for (const k of ['usersJson', 'progressJson', 'sessionsJson', 'resetTokensJson']) {
    if (f[k] && typeof f[k].stringValue === 'string') {
      try { out[k] = JSON.parse(f[k].stringValue); } catch (_) { /* ignore corrupt field */ }
    }
  }
  return out;
}

// Read the persisted state from Firestore. Returns parsed fields or null
// when the document does not exist yet. Throws on auth/network errors.
async function fbLoadState() {
  const doc = await fbGetDoc('server/state'); // null only on a genuine 404
  return doc ? fbParseState(doc) : null;
}

// Write the whole state to Firestore, serialised so concurrent saves do
// not clobber each other. Callers keep the local cache, which is always
// written first. ANTI-OVERWRITE GUARD: if this process has not yet read
// the remote state successfully (or confirmed it does not exist), the
// in-memory state may be an empty post-redeploy cache — writing it would
// erase the real accounts/progress/sessions in Firestore, so the write
// is skipped entirely and only the local cache is kept.
let fbWriteQueue = Promise.resolve();
function fbSaveState() {
  if (!fbStateLoaded) {
    if (!fbSaveSkippedWarned) {
      fbSaveSkippedWarned = true;
      console.warn('WARNING: Firestore write skipped — remote state has not been read successfully in this process (degraded safe mode, local cache only). Refusing to overwrite remote accounts/progress with possibly-empty local state.');
    }
    return Promise.resolve();
  }
  fbWriteQueue = fbWriteQueue.then(async () => {
    await fbPatchDoc('server/state', fbStateFields(),
      ['usersJson', 'progressJson', 'sessionsJson', 'resetTokensJson']);
    fbReady = true;
  }).catch((e) => {
    fbReady = false;
    console.warn('Firestore save failed (local cache kept, will retry on next save):', String(e.message || e).slice(0, 200));
  });
  return fbWriteQueue;
}

// Save helpers: local JSON cache first (never lose data if Firestore is
// down), then Firestore. Awaited by the API handlers.
async function saveUsers() { saveJson(USERS_FILE, users); await fbSaveState(); }
async function saveStore() { saveJson(STORE_FILE, store); await fbSaveState(); }
async function saveSessions() { saveJson(SESSIONS_FILE, Object.fromEntries(sessions)); await fbSaveState(); }
async function saveResetTokens() { saveJson(RESET_TOKENS_FILE, resetTokens); await fbSaveState(); }

// Seed one teacher account on first run if no users exist anywhere.
// The password is generated randomly and printed to the console ONCE
// (first start only), unless SEED_TEACHER_PASSWORD is set. It is never
// hardcoded in the repo.
function seedTeacherIfNeeded() {
  if (users.users.length > 0) return null;
  const seedPassword = process.env.SEED_TEACHER_PASSWORD && process.env.SEED_TEACHER_PASSWORD.length >= 6
    ? process.env.SEED_TEACHER_PASSWORD
    : randomPassword(12);
  users.users.push(makeUser('thaysinh', seedPassword, 'teacher', 'Thầy Sinh'));
  saveJson(USERS_FILE, users);
  console.log('==============================================================');
  console.log('Seed teacher account created (first run only):');
  console.log('  username: thaysinh');
  console.log('  password: ' + seedPassword);
  console.log('Log in with this account, then change the password / create');
  console.log('student accounts from the Teacher panel. This password is');
  console.log('NOT stored in plain text anywhere in the repo.');
  console.log('==============================================================');
  return seedPassword;
}

// Startup sync with Firestore. Three cases, kept strictly apart after
// the 2026-12-12 incident (a failed read was mistaken for a first run,
// a fresh teacher account was seeded, and the empty state overwrote
// Firestore, locking the real teacher out):
//  (a) Read succeeds and the document exists -> remote state wins
//      (survives redeploys); local cache refreshed; writes allowed.
//  (b) Read succeeds and the document truly does not exist (404) ->
//      genuine first run: upload local data if any, otherwise seed the
//      teacher account; only now are Firestore writes allowed.
//  (c) Read fails (network/auth) even after retries -> degraded safe
//      mode: NO seeding, NO Firestore writes for the whole process
//      (fbSaveState guard), local cache only, loud warning. The remote
//      data stays untouched until a restart reads it successfully.
function sleepMs(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function initPersistence() {
  if (FIRESTORE_MODE === 'disabled') {
    // Explicit offline mode: never contact Firebase, never seed, never
    // write. fbStateLoaded stays false, so backups are refused too.
    fbReady = false;
    console.warn('==============================================================');
    console.warn('FIREBASE DISABLED (FIREBASE_DISABLED=1): local cache only,');
    console.warn('no seeding, no Firestore reads/writes, no backups.');
    console.warn('==============================================================');
    return;
  }
  if (FIRESTORE_MODE === 'mock') {
    console.warn('==============================================================');
    console.warn('MOCK Firestore: all reads/writes go to local file');
    console.warn('  ' + FIRESTORE_MOCK_FILE);
    console.warn('Real Firebase is DISABLED in this process (no network calls).');
    console.warn('==============================================================');
  }
  // Retry the startup read a few times so a brief network hiccup right
  // after a redeploy does not drop every session into degraded mode.
  const attempts = Math.max(1, Number(process.env.FB_LOAD_ATTEMPTS) || 4);
  const baseDelay = Math.max(0, Number(process.env.FB_LOAD_RETRY_DELAY_MS) || 1000);
  let remote = null;
  let loadOk = false;
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      remote = await fbLoadState(); // null only on a genuine 404
      loadOk = true;
      break;
    } catch (e) {
      lastErr = e;
      if (attempt < attempts) {
        console.warn(`Firestore read at startup failed (attempt ${attempt}/${attempts}): ${String(e.message || e).slice(0, 200)} — retrying...`);
        await sleepMs(baseDelay * attempt);
      }
    }
  }

  if (!loadOk) {
    // Case (c): never seed, never overwrite. Local cache only.
    fbReady = false;
    console.warn('==============================================================');
    console.warn('WARNING: could not read Firestore state at startup after ' + attempts + ' attempt(s): ' + String((lastErr && lastErr.message) || lastErr).slice(0, 200));
    console.warn('DEGRADED SAFE MODE: using local cache only (' + users.users.length + ' users).');
    console.warn('No teacher account will be seeded and NO state will be written');
    console.warn('to Firestore by this process, so remote accounts/progress/');
    console.warn('sessions cannot be overwritten. Restart once Firestore is');
    console.warn('reachable to return to normal mode.');
    console.warn('==============================================================');
    return;
  }

  if (remote) {
    // Case (a): document exists. If its accounts field is missing or
    // corrupt, treat it like a failed read — seeding or saving here
    // could erase whatever else the document still holds.
    if (!remote.usersJson || !Array.isArray(remote.usersJson.users)) {
      fbReady = false;
      console.warn('==============================================================');
      console.warn('WARNING: Firestore state document exists but usersJson is missing/corrupt.');
      console.warn('DEGRADED SAFE MODE: no seeding, no Firestore writes, local cache only.');
      console.warn('Inspect the server/state document in Firestore before restarting.');
      console.warn('==============================================================');
      return;
    }
    fbStateLoaded = true;
    fbReady = true;
    users = remote.usersJson;
    if (remote.progressJson && typeof remote.progressJson.progress === 'object') {
      store = remote.progressJson;
      // Old Firestore state predates the practice field; ensure it exists
      // or judging crashes with "Cannot read properties of undefined".
      if (!store.progress) store.progress = {};
      if (!store.practice) store.practice = {};
    }
    if (remote.sessionsJson && typeof remote.sessionsJson === 'object') {
      sessions.clear();
      for (const [k, v] of Object.entries(remote.sessionsJson)) sessions.set(k, v);
    }
    if (remote.resetTokensJson && typeof remote.resetTokensJson === 'object') resetTokens = remote.resetTokensJson;
    saveJson(USERS_FILE, users);
    saveJson(STORE_FILE, store);
    saveJson(SESSIONS_FILE, Object.fromEntries(sessions));
    saveJson(RESET_TOKENS_FILE, resetTokens);
    console.log('Loaded accounts/progress from Firestore (' + users.users.length + ' users).');
    if (users.users.length === 0) {
      console.warn('WARNING: Firestore state loaded but contains 0 users; not seeding over an existing document. Use registration to create the first teacher account.');
    }
    return;
  }

  // Case (b): genuine first run — the document does not exist yet.
  fbStateLoaded = true;
  fbReady = true;
  if (users.users.length > 0 || Object.keys(store.progress || {}).length > 0) {
    console.log('Firestore state document does not exist yet; uploading local accounts/progress for the first time.');
    await fbSaveState();
  } else {
    const seeded = seedTeacherIfNeeded();
    if (seeded) await fbSaveState();
  }
}

// Session tokens persisted to Firestore (and local cache) so a redeploy /
// restart does not log everyone out.
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const sessions = new Map(Object.entries(loadJson(SESSIONS_FILE, {})));
async function issueToken(username) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, username);
  await saveSessions();
  return token;
}
function authUser(req) {
  const h = req.headers.authorization || '';
  const m = h.match(/^Bearer\s+(.+)$/);
  if (!m) return null;
  const username = sessions.get(m[1]);
  if (!username) return null;
  return findUser(username) || null;
}
function requireAuth(req, res, next) {
  const user = authUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.user = user;
  next();
}
function requireTeacher(req, res, next) {
  if (req.user.role !== 'teacher') {
    return res.status(403).json({ error: 'teacher only' });
  }
  next();
}

// ------------------------------------------------------------------
// Automatic backups of accounts + progress (added 2026-12-12 after the
// incident that lost 7 student accounts).
//
// Storage: one Firestore document per backup at
//   server/state/backups/<id>
// i.e. a subcollection of the existing server/state document, so the
// current rules (service identity may read/write /server/**) already
// cover it and no rules change is needed. One document per backup (not
// 14 backups inside one document) keeps each document far below the
// Firestore 1 MiB per-document limit, lets pruning delete single
// documents, and makes restore a single-document read. A backup holds
// usersJson + progressJson (quiz + practice) + metaJson counts +
// createdAt + reason. Sessions and reset tokens are deliberately NOT
// backed up: restoring must not resurrect old logins or reset links.
//
// Safety rules (never overwrite a good backup with an empty state):
//  - A backup is created only when this process has read Firestore
//    successfully (fbStateLoaded, the anti-overwrite guard) AND the
//    state is not abnormally empty: at least one account AND at least
//    one teacher account. Degraded/empty states create nothing.
//  - Automatic: once after startup (when the newest backup is older
//    than 24h or none exists) and then an hourly check while running
//    (same 24h rule). On Render's free tier the process sleeps when
//    idle, so the hourly check only runs while the server is awake;
//    the startup check covers the wake-up case.
//  - Keep the 14 newest backups; older ones are deleted after each
//    new backup. During a restore the backup being restored from is
//    protected from pruning, so the count can briefly be 15 until the
//    next backup prunes back to 14.
//  - Restore first backs up the current state (reason 'pre-restore')
//    when it is eligible; if the current state is not eligible (e.g.
//    empty) the restore still proceeds but the response says clearly
//    that no pre-restore backup was made. Restore is refused outright
//    in degraded mode (!fbStateLoaded), because the restored state
//    could not be persisted to Firestore consistently.
// Env overrides exist ONLY for offline tests; production defaults are
// 24h / hourly check / keep 14.
const BACKUP_KEEP = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
const BACKUP_INTERVAL_MS = Math.max(0, Number(process.env.BACKUP_INTERVAL_MS) || 24 * 60 * 60 * 1000);
const BACKUP_CHECK_MS = Math.max(1000, Number(process.env.BACKUP_CHECK_MS) || 60 * 60 * 1000);
const BACKUP_MAX_BYTES = 950 * 1024; // stay safely under Firestore's 1 MiB document limit
const BACKUP_COLLECTION = 'server/state/backups';

function stateCounts(u, s) {
  const list = (u && u.users) || [];
  const progress = (s && s.progress) || {};
  const practiceRecs = (s && s.practice) || {};
  const countRecords = (obj) => Object.values(obj)
    .reduce((n, perUser) => n + (perUser && typeof perUser === 'object' ? Object.keys(perUser).length : 0), 0);
  return {
    userCount: list.length,
    studentCount: list.filter((x) => x.role === 'student').length,
    teacherCount: list.filter((x) => x.role === 'teacher').length,
    quizRecords: countRecords(progress),
    practiceRecords: countRecords(practiceRecs),
  };
}

// Why a backup may not be taken right now, or null when it may.
function backupBlockReason() {
  if (!fbStateLoaded) {
    return 'Máy chủ chưa đọc được dữ liệu đã lưu trong lần chạy này nên tạm dừng sao lưu để tránh ghi đè bản tốt. Hãy khởi động lại máy chủ rồi thử lại.';
  }
  if (!users.users.length) {
    return 'Hiện không có tài khoản nào nên không sao lưu, để tránh ghi đè các bản sao lưu tốt bằng dữ liệu trống.';
  }
  if (!users.users.some((u) => u.role === 'teacher')) {
    return 'Hiện không có tài khoản giáo viên nào nên không sao lưu, để tránh ghi đè các bản sao lưu tốt bằng dữ liệu bất thường.';
  }
  return null;
}

function backupMetaFromDoc(doc) {
  const f = (doc && doc.fields) || {};
  const str = (k) => (f[k] && typeof f[k].stringValue === 'string' ? f[k].stringValue : '');
  let meta = {};
  try { meta = JSON.parse(str('metaJson') || '{}'); } catch (_) { meta = {}; }
  const id = String((doc && doc.name) || '').split('/').pop();
  return {
    id,
    createdAt: str('createdAt') || meta.createdAt || null,
    reason: str('reason') || meta.reason || 'manual',
    userCount: meta.userCount || 0,
    studentCount: meta.studentCount || 0,
    teacherCount: meta.teacherCount || 0,
    quizRecords: meta.quizRecords || 0,
    practiceRecords: meta.practiceRecords || 0,
  };
}

async function listBackups() {
  const docs = await fbListDocs(BACKUP_COLLECTION);
  return docs.map(backupMetaFromDoc)
    .filter((b) => b.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function pruneBackups(protectId) {
  const all = await listBackups();
  const excess = all.slice(BACKUP_KEEP).filter((b) => b.id !== protectId);
  for (const b of excess) {
    try { await fbDeleteDoc(`${BACKUP_COLLECTION}/${b.id}`); }
    catch (e) { console.warn('Backup prune failed for ' + b.id + ':', String(e.message || e).slice(0, 200)); }
  }
  return excess.length;
}

// Create one backup of the current in-memory state. Throws an Error
// with .status/.message (Vietnamese, shown to the teacher) when blocked.
async function createBackup(reason, protectId) {
  const blocked = backupBlockReason();
  if (blocked) {
    const err = new Error(blocked);
    err.status = 409;
    throw err;
  }
  const createdAt = new Date().toISOString();
  const id = createdAt.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
  const counts = stateCounts(users, store);
  const fields = {
    createdAt: { stringValue: createdAt },
    reason: { stringValue: reason },
    usersJson: { stringValue: JSON.stringify(users) },
    progressJson: { stringValue: JSON.stringify(store) },
    metaJson: { stringValue: JSON.stringify({ version: 1, createdAt, reason, ...counts }) },
  };
  const size = Buffer.byteLength(JSON.stringify(fields), 'utf8');
  if (size > BACKUP_MAX_BYTES) {
    const err = new Error('Dữ liệu hiện quá lớn để sao lưu thành một bản (' + Math.round(size / 1024) + ' KB, giới hạn an toàn ' + Math.round(BACKUP_MAX_BYTES / 1024) + ' KB). Chưa tạo bản sao lưu nào.');
    err.status = 413;
    throw err;
  }
  await fbPatchDoc(`${BACKUP_COLLECTION}/${id}`, fields,
    ['createdAt', 'reason', 'usersJson', 'progressJson', 'metaJson']);
  console.log(`Backup created (${reason}): ${id} — ${counts.userCount} accounts (${counts.studentCount} students), ${counts.quizRecords} quiz records, ${counts.practiceRecords} practice records.`);
  await pruneBackups(protectId);
  return { id, createdAt, reason, ...counts };
}

// Serialise backup/restore so an automatic backup can never interleave
// with a restore halfway through swapping the in-memory state.
let backupOpQueue = Promise.resolve();
function withBackupLock(fn) {
  const run = backupOpQueue.then(fn, fn);
  backupOpQueue = run.catch(() => {});
  return run;
}

// Automatic backup: only when the newest backup is older than the
// interval (24h in production) or none exists. Never throws.
async function maybeAutoBackup(trigger) {
  try {
    const blocked = backupBlockReason();
    if (blocked) {
      if (trigger === 'startup') console.warn('Automatic backup skipped at startup: ' + blocked);
      return null;
    }
    const existing = await listBackups();
    const newest = existing[0];
    const newestAt = newest && newest.createdAt ? Date.parse(newest.createdAt) : NaN;
    if (Number.isFinite(newestAt) && Date.now() - newestAt < BACKUP_INTERVAL_MS) return null;
    return await withBackupLock(() => createBackup(trigger === 'startup' ? 'auto-startup' : 'auto-periodic'));
  } catch (e) {
    console.warn('Automatic backup failed (will retry on next check):', String(e.message || e).slice(0, 200));
    return null;
  }
}

// Restore one backup. The current state is backed up first when
// eligible. Sessions of accounts that still exist after the restore
// are kept (so the teacher normally stays logged in); sessions of
// vanished accounts and all reset tokens are dropped. Nothing about
// sessions/reset tokens comes from the backup itself.
async function restoreBackup(id, currentToken) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(id)) {
    const err = new Error('Bản sao lưu không hợp lệ.');
    err.status = 400;
    throw err;
  }
  if (!fbStateLoaded) {
    const err = new Error('Máy chủ chưa đọc được dữ liệu đã lưu trong lần chạy này nên chưa thể khôi phục an toàn. Hãy khởi động lại máy chủ rồi thử lại.');
    err.status = 409;
    throw err;
  }
  const doc = await fbGetDoc(`${BACKUP_COLLECTION}/${id}`);
  if (!doc) {
    const err = new Error('Không tìm thấy bản sao lưu này (có thể đã bị xóa do chỉ giữ ' + BACKUP_KEEP + ' bản gần nhất).');
    err.status = 404;
    throw err;
  }
  const f = doc.fields || {};
  let restoredUsers = null;
  let restoredStore = null;
  try { restoredUsers = JSON.parse(f.usersJson.stringValue); } catch (_) { /* handled below */ }
  try { restoredStore = JSON.parse(f.progressJson.stringValue); } catch (_) { /* handled below */ }
  if (!restoredUsers || !Array.isArray(restoredUsers.users) || restoredUsers.users.length === 0
      || !restoredUsers.users.some((u) => u.role === 'teacher')) {
    const err = new Error('Bản sao lưu này bị hỏng hoặc không có tài khoản giáo viên nên không khôi phục. Dữ liệu hiện tại không thay đổi.');
    err.status = 422;
    throw err;
  }
  if (!restoredStore || typeof restoredStore !== 'object') restoredStore = { progress: {}, practice: {} };
  if (!restoredStore.progress || typeof restoredStore.progress !== 'object') restoredStore.progress = {};
  if (!restoredStore.practice || typeof restoredStore.practice !== 'object') restoredStore.practice = {};

  // Safety net first: back up the state we are about to replace.
  let preBackup = null;
  let preBackupWarning = null;
  if (!backupBlockReason()) {
    preBackup = await createBackup('pre-restore', id);
  } else {
    preBackupWarning = 'Dữ liệu hiện tại không đủ điều kiện sao lưu (' + backupBlockReason() + ') nên không có bản sao lưu trước khi khôi phục.';
    console.warn('Restore without pre-restore backup: ' + preBackupWarning);
  }

  users = restoredUsers;
  store = restoredStore;
  const validUsernames = new Set(users.users.map((u) => u.username));
  for (const [token, username] of [...sessions.entries()]) {
    if (!validUsernames.has(username)) sessions.delete(token);
  }
  resetTokens = {};
  saveJson(USERS_FILE, users);
  saveJson(STORE_FILE, store);
  saveJson(SESSIONS_FILE, Object.fromEntries(sessions));
  saveJson(RESET_TOKENS_FILE, resetTokens);
  await fbSaveState();
  await pruneBackups(id);
  const meta = backupMetaFromDoc(doc);
  console.log(`Backup restored: ${id} (${meta.userCount} accounts). Pre-restore backup: ${preBackup ? preBackup.id : 'none'}.`);
  return {
    restored: meta,
    preBackup,
    preBackupWarning,
    sessionKept: !!(currentToken && sessions.has(currentToken)),
    current: stateCounts(users, store),
  };
}

// ------------------------------------------------------------------ app
const app = express();
// Behind Render/Cloudflare the socket itself is plain http, so without this
// req.protocol stays "http" and the password-reset link is built as
// http://.../#reset=<token>. Clicking it from the https page triggers a full
// navigation plus a 301 to https, and the #reset= fragment is lost on the
// way, so the reset form never appears. Trusting one proxy hop makes
// req.protocol honour X-Forwarded-Proto (https on live).
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(ROOT, 'public')));

// ------------------------------------------------------------------ APIs
// firestore is true only for the real, connected Firestore; mock and
// disabled copies report firestore:false plus firestoreMode, so an
// offline verification copy can prove it is not touching real data.
app.get('/api/health', (req, res) => res.json({
  ok: true,
  lessons: lessons.length,
  firestore: fbReady && FIRESTORE_MODE === 'real',
  firestoreMode: FIRESTORE_MODE,
  stateLoaded: fbStateLoaded,
}));

app.get('/api/lessons', requireAuth, (req, res) => {
  res.json(lessons.map((l) => ({
    id: l.id, part: l.part, title: l.title,
    narrationCount: l.narration.length, quizCount: l.quiz.length,
  })));
});

app.get('/api/lessons/:id', requireAuth, (req, res) => {
  const lesson = lessons.find((l) => l.id === Number(req.params.id));
  if (!lesson) return res.status(404).json({ error: 'lesson not found' });
  res.json(lesson);
});

// A student has really solved a problem only when the SERVER recorded a
// full pass (all tests Accepted) for that account. The client-side
// localStorage flag is only a convenience for the same browser; it is never
// trusted here. Teachers may always see solutions (they teach with them).
// `solved` is stored on the record so a later "Chạy thử" custom run (which
// has no scored tests) can never clear it; the best/total comparison is a
// fallback for records written before that flag existed.
function practiceSolvedFor(user, problem) {
  if (!user || !problem) return false;
  if (user.role === 'teacher') return true;
  const rec = (store.practice || {})[user.username] && store.practice[user.username][problem.id];
  if (!rec) return false;
  if (rec.solved === true) return true;
  const totalTests = 1 + (problem.hiddenTests || []).length;
  if (typeof rec.best === 'number' && rec.best >= totalTests) return true;
  return typeof rec.total === 'number' && rec.total > 0 && rec.best >= rec.total;
}

app.get('/api/practice', requireAuth, (req, res) => {
  const lessonId = Number(req.query.lessonId);
  const list = Number.isFinite(lessonId)
    ? practice.filter((p) => p.lessonId === lessonId)
    : practice;
  // Never send hidden-test expected outputs to the client, and never send
  // a solution to a student who has not solved that problem yet — the
  // solution must not travel in the /api/practice response at all, or any
  // student opening DevTools can read it before doing the exercise.
  res.json(list.map((p) => {
    const solved = practiceSolvedFor(req.user, p);
    const out = {
      id: p.id, lessonId: p.lessonId, title: p.title,
      statement: p.statement, inputFormat: p.inputFormat,
      outputFormat: p.outputFormat, sampleInput: p.sampleInput,
      sampleOutput: p.sampleOutput, difficulty: p.difficulty,
      hiddenCount: p.hiddenTests.length, solved,
    };
    if (solved) out.solution = p.solution;
    return out;
  }));
});

// Fetch one solution, only after the server recorded a full pass (or for a
// teacher). The client asks here when the list response carried no solution.
app.get('/api/practice/:id/solution', requireAuth, (req, res) => {
  const problem = practice.find((p) => p.id === req.params.id);
  if (!problem) return res.status(404).json({ error: 'problem not found' });
  if (!practiceSolvedFor(req.user, problem)) {
    return res.status(403).json({ error: 'Chưa làm đúng hết các test của bài này nên chưa xem được lời giải' });
  }
  res.json({ id: problem.id, solution: problem.solution });
});

// Register: creates the FIRST teacher account when no users exist yet.
// Afterwards, only a logged-in teacher can create accounts (via this
// endpoint or /api/auth/bulk).
app.post('/api/auth/register', async (req, res) => {
  const { username, password, displayName, role } = req.body || {};
  if (!username || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'username and password (min 6 chars) required' });
  }
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'username must be 3-32 chars: letters, digits, . _ -' });
  }
  if (findUser(username)) return res.status(409).json({ error: 'username already exists' });
  if (users.users.length > 0) {
    const me = authUser(req);
    if (!me || me.role !== 'teacher') {
      return res.status(403).json({ error: 'registration is closed; ask a teacher to create your account' });
    }
  }
  const newRole = users.users.length === 0 ? 'teacher' : (role === 'teacher' ? 'teacher' : 'student');
  users.users.push(makeUser(username, password, newRole, displayName));
  await saveUsers();
  res.json({ ok: true, username, role: newRole });
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const user = username && findUser(username);
  if (!user) return res.status(401).json({ error: 'wrong username or password' });
  const hash = hashPassword(String(password || ''), user.salt);
  if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'))) {
    return res.status(401).json({ error: 'wrong username or password' });
  }
  const token = await issueToken(user.username);
  res.json({ ok: true, token, username: user.username, role: user.role, displayName: user.displayName });
});

// Bulk account creation (teacher only): paste one name per line, get back
// username + generated password for each student. Passwords are returned
// ONCE here (for the CSV download) and stored only as hashes.
function slugifyName(name) {
  const noAccent = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  const parts = noAccent.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'hs';
  const last = parts[parts.length - 1];
  const initials = parts.slice(0, -1).map((p) => p[0]).join('');
  return last + initials;
}

app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'new password must be at least 6 characters' });
  }
  const hash = hashPassword(String(currentPassword || ''), req.user.salt);
  if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(req.user.hash, 'hex'))) {
    return res.status(401).json({ error: 'current password is wrong' });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  req.user.salt = salt;
  req.user.hash = hashPassword(String(newPassword), salt);
  await saveUsers();
  res.json({ ok: true });
});

// ------------------------------------------------------------------
// Password recovery (teacher/admin first, works for students too).
//
// There is NO email-sending service on this server (no SMTP, no Gmail
// API, no paid service), so the server cannot email a reset link itself.
// Instead:
//  - POST /api/auth/forgot-password creates a one-time token (30 min,
//    single use, stored only as a SHA-256 hash), prints the reset link
//    to the server console (Render deploy logs — the admin can read it
//    there) and returns the link to the requester, who sees it on
//    screen. The login page also offers a mailto: link that opens the
//    requester's own mail client with the reset link pre-filled, addressed
//    to the recovery email ADMIN_RECOVERY_EMAIL, so the admin can send
//    the link to themselves and open it from their inbox.
//  - The recovery email is shown on the login page as the contact for
//    password recovery.
// Limitation, stated plainly: because the link is shown on screen, anyone
// who knows a username could generate a reset link for it. The token is
// single-use, expires in 30 minutes, is rate-limited (5/hour/username),
// and using it invalidates all existing sessions for that account. The
// admin should treat the reset link like a password and use it promptly.
// ------------------------------------------------------------------
app.get('/api/auth/recovery-email', (req, res) => {
  res.json({ ok: true, email: ADMIN_RECOVERY_EMAIL });
});

const forgotAttempts = new Map(); // username -> [timestamps]
function forgotRateLimited(username) {
  const now = Date.now();
  const list = (forgotAttempts.get(username) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 5) return true;
  list.push(now);
  forgotAttempts.set(username, list);
  return false;
}

app.post('/api/auth/forgot-password', async (req, res) => {
  const { username } = req.body || {};
  if (!username || typeof username !== 'string') {
    return res.status(400).json({ error: 'username required' });
  }
  if (forgotRateLimited(username)) {
    return res.status(429).json({ error: 'too many reset requests, try again later' });
  }
  const user = findUser(username);
  // Generic reply when the account does not exist, so usernames are not
  // enumerated — but a real account gets a usable reset link (see note
  // above: the server has no way to email it).
  if (!user) return res.json({ ok: true, message: 'If the account exists, a reset link has been created. Check the server log or the recovery email.' });
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  resetTokens[tokenHash] = { username: user.username, expiresAt: Date.now() + RESET_TOKEN_TTL_MS };
  await saveResetTokens();
  const base = req.protocol + '://' + req.get('host');
  const resetUrl = base + '/#reset=' + token;
  console.log('==============================================================');
  console.log('Password reset requested for: ' + user.username + ' (' + user.role + ')');
  console.log('Reset link (valid 30 minutes, single use): ' + resetUrl);
  console.log('Recovery email: ' + ADMIN_RECOVERY_EMAIL);
  console.log('==============================================================');
  res.json({ ok: true, resetUrl, expiresInMinutes: 30, recoveryEmail: ADMIN_RECOVERY_EMAIL });
});

app.post('/api/auth/reset-password-with-token', async (req, res) => {
  const { token, newPassword } = req.body || {};
  if (!token || typeof token !== 'string') {
    return res.status(400).json({ error: 'reset token required' });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'new password must be at least 6 characters' });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const rec = resetTokens[tokenHash];
  if (!rec) return res.status(400).json({ error: 'invalid or already used reset link' });
  // Single use: consume the token whatever the outcome below.
  delete resetTokens[tokenHash];
  await saveResetTokens();
  if (Date.now() > rec.expiresAt) {
    return res.status(400).json({ error: 'reset link has expired (30 minutes), request a new one' });
  }
  const user = findUser(rec.username);
  if (!user) return res.status(400).json({ error: 'account no longer exists' });
  const salt = crypto.randomBytes(16).toString('hex');
  user.salt = salt;
  user.hash = hashPassword(String(newPassword), salt);
  await saveUsers();
  // Invalidate all existing sessions for this account.
  for (const [t, u] of [...sessions.entries()]) if (u === user.username) sessions.delete(t);
  await saveSessions();
  res.json({ ok: true, username: user.username });
});

// Teacher: list students (no password data) + reset a student's password.
app.get('/api/auth/students', requireAuth, requireTeacher, (req, res) => {
  res.json({ ok: true, students: users.users.filter((u) => u.role === 'student').map((u) => ({ username: u.username, displayName: u.displayName, createdAt: u.createdAt })) });
});

app.post('/api/auth/reset-password', requireAuth, requireTeacher, async (req, res) => {
  const { username, newPassword } = req.body || {};
  const target = username && findUser(username);
  if (!target) return res.status(404).json({ error: 'student not found' });
  if (target.role !== 'student') return res.status(403).json({ error: 'only student passwords can be reset here' });
  const password = newPassword && String(newPassword).length >= 6 ? String(newPassword) : randomPassword(8);
  const salt = crypto.randomBytes(16).toString('hex');
  target.salt = salt;
  target.hash = hashPassword(password, salt);
  await saveUsers();
  res.json({ ok: true, username: target.username, displayName: target.displayName, password });
});

app.post('/api/auth/bulk', requireAuth, requireTeacher, async (req, res) => {
  const { names, sharedPassword } = req.body || {};
  if (!names || typeof names !== 'string') {
    return res.status(400).json({ error: 'names (one per line) required' });
  }
  if (sharedPassword !== undefined && sharedPassword !== null && String(sharedPassword).length < 6) {
    return res.status(400).json({ error: 'shared password must be at least 6 characters' });
  }
  const lines = names.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 200);
  if (lines.length === 0) return res.status(400).json({ error: 'no names given' });
  const created = [];
  for (const name of lines) {
    let base = slugifyName(name);
    let username = base;
    let n = 2;
    while (findUser(username)) username = base + n++;
    const password = sharedPassword ? String(sharedPassword) : randomPassword(8);
    users.users.push(makeUser(username, password, 'student', name));
    created.push({ displayName: name, username, password });
  }
  await saveUsers();
  res.json({ ok: true, count: created.length, accounts: created });
});

// Progress: per-user, stored server-side in data/store.json.
// Teacher: learning progress of every student (quiz + practice).
app.get('/api/teacher/progress', requireAuth, requireTeacher, (req, res) => {
  const totalLessons = lessons.length;
  const totalPractice = practice.length;
  const students = users.users.filter((u) => u.role === 'student').map((u) => {
    const p = store.progress[u.username] || {};
    const passedIds = Object.keys(p).filter((id) => p[id] && p[id].passed);
    const quizDone = Object.values(p).filter((x) => x && typeof x.quizScore === 'number');
    const quizAvg = quizDone.length ? Math.round(quizDone.reduce((s, x) => s + x.quizScore / (x.quizTotal || 1), 0) / quizDone.length * 100) : null;
    const pr = (store.practice || {})[u.username] || {};
    const practiceSolved = Object.values(pr).filter((x) => x.total > 0 && x.best >= x.total).length;
    const practiceAttempts = Object.values(pr).reduce((s, x) => s + (x.attempts || 0), 0);
    const lastTimes = [
      ...Object.values(p).map((x) => x.doneAt).filter(Boolean),
      ...Object.values(pr).map((x) => x.lastAt).filter(Boolean),
    ].sort();
    return {
      username: u.username, displayName: u.displayName, createdAt: u.createdAt,
      passed: passedIds.length, totalLessons, quizAvg, practiceSolved, totalPractice,
      practiceAttempts, lastAt: lastTimes[lastTimes.length - 1] || null,
      lessons: p,
    };
  });
  res.json({ ok: true, totalLessons, totalPractice, students });
});

// Teacher-only backup management. Guests get 401 and students 403,
// exactly like every other teacher API in this server.
app.get('/api/teacher/backups', requireAuth, requireTeacher, async (req, res) => {
  try {
    if (FIRESTORE_MODE === 'disabled') {
      return res.json({
        ok: true, backups: [], keep: BACKUP_KEEP,
        current: stateCounts(users, store),
        canBackup: false, canBackupReason: backupBlockReason(),
      });
    }
    const backups = await listBackups();
    const blocked = backupBlockReason();
    res.json({
      ok: true,
      backups,
      keep: BACKUP_KEEP,
      current: stateCounts(users, store),
      canBackup: !blocked,
      canBackupReason: blocked,
    });
  } catch (e) {
    res.status(500).json({ error: 'Không đọc được danh sách sao lưu: ' + String(e.message || e).slice(0, 200) });
  }
});

app.post('/api/teacher/backups', requireAuth, requireTeacher, async (req, res) => {
  try {
    const backup = await withBackupLock(() => createBackup('manual'));
    res.json({ ok: true, backup });
  } catch (e) {
    res.status(e.status || 500).json({ error: String(e.message || e).slice(0, 500) });
  }
});

app.post('/api/teacher/backups/:id/restore', requireAuth, requireTeacher, async (req, res) => {
  const m = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/);
  try {
    const result = await withBackupLock(() => restoreBackup(req.params.id, m && m[1]));
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(e.status || 500).json({ error: String(e.message || e).slice(0, 500) });
  }
});

app.get('/api/progress', requireAuth, (req, res) => {
  res.json({ progress: store.progress[req.user.username] || {} });
});
app.post('/api/progress', requireAuth, async (req, res) => {
  const incoming = (req.body && req.body.progress) || {};
  if (typeof incoming !== 'object' || Array.isArray(incoming)) {
    return res.status(400).json({ error: 'progress object required' });
  }
  const current = store.progress[req.user.username] || {};
  store.progress[req.user.username] = { ...current, ...incoming };
  await saveStore();
  res.json({ ok: true, progress: store.progress[req.user.username] });
});

// ------------------------------------------------------------------ judge
function execFileAsync(file, args, opts) {
  return new Promise((resolve) => {
    execFile(file, args, opts, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

// Run a compiled binary with stdin, enforcing a 2s limit.
// Uses spawn with an explicit stdin pipe: execFile's `input` option does
// not reliably deliver stdin on this Node build (verified 2026-12-08:
// direct run worked, execFile input did not), so stdin is written via
// child.stdin.end(). No shell is involved at any point.
function runWithTimeout(exe, input, ms = 2000) {
  return new Promise((resolve) => {
    const child = spawn(exe, [], { timeout: ms, killSignal: 'SIGKILL' });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, ms);
    child.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.length > 1024 * 1024) child.kill('SIGKILL');
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ timedOut, code: null, stdout, stderr, error: err });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ timedOut, code, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input == null ? '' : String(input));
  });
}

app.post('/api/judge', requireAuth, async (req, res) => {
  const { problemId, code, stdin } = req.body || {};
  if (!problemId || typeof code !== 'string' || code.length === 0) {
    return res.status(400).json({ error: 'problemId and code required' });
  }
  if (code.length > 100000) return res.status(400).json({ error: 'code too long (max 100 KB)' });
  const problem = practice.find((p) => p.id === problemId);
  if (!problem) return res.status(404).json({ error: 'problem not found' });

  // Custom single-run mode (Run button with own input): no verdicts.
  const tests = stdin !== undefined
    ? [{ name: 'custom', input: String(stdin), expected: null }]
    : [
        { name: 'sample', input: problem.sampleInput, expected: problem.sampleOutput },
        ...problem.hiddenTests.map((t, i) => ({ name: 'hidden ' + (i + 1), input: t.input, expected: t.expected })),
      ];

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cpp-judge-'));
  try {
    const src = path.join(dir, 'solution.cpp');
    const exe = path.join(dir, 'solution');
    await fs.promises.writeFile(src, code, 'utf8');
    // Compile by argument array — user code is never interpolated into a shell string.
    const compiled = await execFileAsync('g++', ['-O2', '-std=c++17', src, '-o', exe], { timeout: 10000, maxBuffer: 1024 * 1024 });
    if (compiled.error) {
      return res.json({ ok: true, compileError: compiled.stderr.slice(0, 3000), results: [] });
    }
    const results = [];
    // Run tests in parallel: each test is a separate process, so the
    // total wait is the slowest test, not the sum of all tests.
    const runs = await Promise.all(tests.map((t) => runWithTimeout(exe, t.input, 2000)));
    for (let i = 0; i < tests.length; i++) {
      const t = tests[i];
      const run = runs[i];
      // 2s limit per test, enforced by runWithTimeout.
      let verdict;
      let got = (run.stdout || '').trim();
      if (run.timedOut) verdict = 'Time Limit Exceeded';
      else if (run.error || (run.code !== 0 && run.code !== null)) verdict = 'Runtime Error';
      else if (t.expected === null) verdict = 'Ran';
      else verdict = got === String(t.expected).trim() ? 'Accepted' : 'Wrong Answer';
      const entry = { test: t.name, verdict, output: got.slice(0, 2000) };
      if (t.expected !== null) entry.expected = String(t.expected).trim().slice(0, 2000);
      results.push(entry);
    }
    const scored = results.filter((r) => r.verdict !== 'Ran');
    const accepted = scored.filter((r) => r.verdict === 'Accepted').length;
    // Record the attempt so the teacher can see practice progress — but
    // only for a real judged run. A "Chạy thử" custom run has no scored
    // tests (total 0) and must not overwrite the stored best/total, or a
    // student who already solved the problem would lose the solved state.
    if (scored.length > 0) {
      if (!store.practice) store.practice = {};
      const up = store.practice[req.user.username] || (store.practice[req.user.username] = {});
      const prev = up[problemId] || { attempts: 0, best: 0, total: scored.length };
      up[problemId] = {
        attempts: prev.attempts + 1, best: Math.max(prev.best, accepted),
        total: scored.length, lastAccepted: accepted, lastAt: new Date().toISOString(),
        solved: prev.solved === true || accepted === scored.length,
      };
      await saveStore();
    }
    res.json({ ok: true, compileError: null, results, accepted, total: scored.length });
  } catch (err) {
    res.status(500).json({ error: 'judge error: ' + String(err.message || err).slice(0, 500) });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

// SPA fallback: unknown GET routes serve index.html (API 404s stay JSON).
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not found' });
  next();
});
app.get('*', (req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

initPersistence().catch((e) => {
  // Never seed here: a failed init must not create accounts or overwrite
  // Firestore (see the anti-overwrite guard in initPersistence).
  fbReady = false;
  console.warn('Persistence init failed (degraded safe mode, local files only, no seeding):', String(e.message || e).slice(0, 200));
}).finally(() => {
  app.listen(PORT, () => {
    console.log(`Khoa hoc C++ cung Thay Sinh running at http://localhost:${PORT}`);
    console.log(`Lessons: ${lessons.length}, practice problems: ${practice.length}`);
    console.log(`Firestore persistence: ${FIRESTORE_MODE === 'real' ? (fbReady ? 'connected' : 'OFFLINE - local files only') : FIRESTORE_MODE.toUpperCase() + ' - real Firebase not contacted'}`);
    // Automatic daily backup: check once now (covers wake-from-sleep on
    // Render free, where the process restarts), then hourly while awake.
    // maybeAutoBackup itself enforces fbStateLoaded + non-empty state +
    // the 24h rule, so degraded/empty states never create a backup.
    maybeAutoBackup('startup');
    const backupTimer = setInterval(() => { maybeAutoBackup('periodic'); }, BACKUP_CHECK_MS);
    if (backupTimer.unref) backupTimer.unref();
  });
});
