// Khóa học C++ cùng Thầy Sinh — Node.js + Express server.
// - Serves public/ (single-page app, no build step).
// - JSON APIs for lessons / practice / auth / progress / judging.
// - Server-side JSON store (data/users.json, data/store.json) is the primary
//   store; Firebase (client-side) is only a best-effort mirror.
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
let store = loadJson(STORE_FILE, { progress: {} });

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

// Seed one teacher account on first run if no users exist. The password is
// generated randomly and printed to the console ONCE (first start only).
// It is never hardcoded in the repo.
if (users.users.length === 0) {
  // Fixed password via SEED_TEACHER_PASSWORD env var keeps the teacher
  // login stable across redeploys (Render free has no persistent disk, so
  // a random seed would change on every deploy). Without it, fall back
  // to a random password printed once, as before.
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
}

// Session tokens persisted to disk so a redeploy/restart does not log
// everyone out (previously in-memory only, so every Render deploy made
// the current login token invalid and APIs returned "unauthorized").
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const sessions = new Map(Object.entries(loadJson(SESSIONS_FILE, {})));
function saveSessions() { saveJson(SESSIONS_FILE, Object.fromEntries(sessions)); }
function issueToken(username) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, username);
  saveSessions();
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

// ------------------------------------------------------------------ app
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(ROOT, 'public')));

// ------------------------------------------------------------------ APIs
app.get('/api/health', (req, res) => res.json({ ok: true, lessons: lessons.length }));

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

app.get('/api/practice', requireAuth, (req, res) => {
  const lessonId = Number(req.query.lessonId);
  const list = Number.isFinite(lessonId)
    ? practice.filter((p) => p.lessonId === lessonId)
    : practice;
  // Never send hidden-test expected outputs to the client.
  res.json(list.map((p) => ({
    id: p.id, lessonId: p.lessonId, title: p.title,
    statement: p.statement, inputFormat: p.inputFormat,
    outputFormat: p.outputFormat, sampleInput: p.sampleInput,
    sampleOutput: p.sampleOutput,
    hiddenCount: p.hiddenTests.length,
  })));
});

// Register: creates the FIRST teacher account when no users exist yet.
// Afterwards, only a logged-in teacher can create accounts (via this
// endpoint or /api/auth/bulk).
app.post('/api/auth/register', (req, res) => {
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
  saveJson(USERS_FILE, users);
  res.json({ ok: true, username, role: newRole });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = username && findUser(username);
  if (!user) return res.status(401).json({ error: 'wrong username or password' });
  const hash = hashPassword(String(password || ''), user.salt);
  if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'))) {
    return res.status(401).json({ error: 'wrong username or password' });
  }
  const token = issueToken(user.username);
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

app.post('/api/auth/change-password', requireAuth, (req, res) => {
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
  saveJson(USERS_FILE, users);
  res.json({ ok: true });
});

// Teacher: list students (no password data) + reset a student's password.
app.get('/api/auth/students', requireAuth, requireTeacher, (req, res) => {
  res.json({ ok: true, students: users.users.filter((u) => u.role === 'student').map((u) => ({ username: u.username, displayName: u.displayName, createdAt: u.createdAt })) });
});

app.post('/api/auth/reset-password', requireAuth, requireTeacher, (req, res) => {
  const { username, newPassword } = req.body || {};
  const target = username && findUser(username);
  if (!target) return res.status(404).json({ error: 'student not found' });
  if (target.role !== 'student') return res.status(403).json({ error: 'only student passwords can be reset here' });
  const password = newPassword && String(newPassword).length >= 6 ? String(newPassword) : randomPassword(8);
  const salt = crypto.randomBytes(16).toString('hex');
  target.salt = salt;
  target.hash = hashPassword(password, salt);
  saveJson(USERS_FILE, users);
  res.json({ ok: true, username: target.username, displayName: target.displayName, password });
});

app.post('/api/auth/bulk', requireAuth, requireTeacher, (req, res) => {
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
  saveJson(USERS_FILE, users);
  res.json({ ok: true, count: created.length, accounts: created });
});

// Progress: per-user, stored server-side in data/store.json.
app.get('/api/progress', requireAuth, (req, res) => {
  res.json({ progress: store.progress[req.user.username] || {} });
});
app.post('/api/progress', requireAuth, (req, res) => {
  const incoming = (req.body && req.body.progress) || {};
  if (typeof incoming !== 'object' || Array.isArray(incoming)) {
    return res.status(400).json({ error: 'progress object required' });
  }
  const current = store.progress[req.user.username] || {};
  store.progress[req.user.username] = { ...current, ...incoming };
  saveJson(STORE_FILE, store);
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
    for (const t of tests) {
      // 2s limit per test, enforced by runWithTimeout.
      const run = await runWithTimeout(exe, t.input, 2000);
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

app.listen(PORT, () => {
  console.log(`Khoa hoc C++ cung Thay Sinh running at http://localhost:${PORT}`);
  console.log(`Lessons: ${lessons.length}, practice problems: ${practice.length}`);
});
