// ArtimoBoard API v2.4 · sestaveno 21. 12. 2026 12:44 · created by Martin Hejhal
// Cloudflare Worker + D1 (binding DB). Proměnné: ALLOWED_ORIGIN (text), SETUP_KEY (secret), ALAN_TOKEN (secret).
// Tabulky se založí samy při prvním požadavku.

const VERSION = '2.4';
const COLS = ['tasks', 'courses', 'lessons', 'events', 'notes', 'equipment', 'inventories', 'settings'];
const PBKDF2_ITER = 10000; // kvůli limitu procesoru na bezplatném tarifu; počet se ukládá u hesla
const SESSION_DAYS = 90;
const MAX_OPS = 200;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TASK_STATUS = ['new', 'wip', 'wait', 'done', 'cancelled'];
const JOB_ROLES = ['vedeni', 'manazer', 'trener', 'jine'];
// rozpis kurzů a akcí (od 1.3): mění se jen uložením z režimu úprav (/api/plan/save), s kontrolou souběhu a záznamem změn
const PLAN_COLS = { kurzy: ['courses', 'lessons'], akce: ['events'] };
const PLAN_ALL = ['courses', 'lessons', 'events'];
const PLAN_MAX_OPS = 1500, LOCK_MS = 20 * 60 * 1000;
// přístup (od 1.6): admin = vše vč. administrace (uživatelé, Alan, import); spravce = vše kromě administrace;
// member = přidává a upravuje úkoly a poznámky, maže jen úkoly přidělené výhradně jemu a vlastní poznámky, nemění kurzy a akce;
// guest = jen čte
const ACCESS = ['admin', 'spravce', 'member', 'guest'];
const isMgr = me => me.access === 'admin' || me.access === 'spravce';
const canPlan = me => isMgr(me);

// Alan: co smí (vše ostatní = 403)
const ALAN_SMI = new Set(['GET staff', 'GET tasks', 'GET events', 'POST tasks', 'PATCH tasks/:id', 'GET config', 'POST config/current']);
const DNY = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const ALAN_POLE = ['title', 'notes', 'owner_id', 'due_at', 'priority', 'status', 'project', 'event_id'];
const ALAN_STAV = ['open', 'done', 'cancelled'];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS staff (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL, email TEXT,
    role TEXT NOT NULL DEFAULT 'manazer', access TEXT NOT NULL DEFAULT 'member', color TEXT NOT NULL DEFAULT '#C0C4E8',
    telegram_id INTEGER UNIQUE, active INTEGER NOT NULL DEFAULT 1, pw TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS staff_upd ON staff(updated_at)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (col, id))`,
  `CREATE INDEX IF NOT EXISTS docs_upd ON docs(updated_at)`,
  `CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, col TEXT, doc_id TEXT,
    op TEXT, user_id TEXT, via TEXT, info TEXT)`,
  `CREATE INDEX IF NOT EXISTS audit_doc ON audit(col, doc_id)`,
  `CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS login_fail (username TEXT PRIMARY KEY, n INTEGER NOT NULL, first_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS docs_col_upd ON docs(col, updated_at)`,
  `CREATE INDEX IF NOT EXISTS docs_lesson_date ON docs(json_extract(data, '$.date')) WHERE col = 'lessons'`,
  `CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, user_id TEXT,
    lines TEXT NOT NULL, before TEXT, keys TEXT, undone_by INTEGER)`,
  `CREATE INDEX IF NOT EXISTS changes_kind ON changes(kind, seq)`,
  `CREATE TABLE IF NOT EXISTS push_subs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
    prefs TEXT, ua TEXT, created_at INTEGER NOT NULL, last_ok INTEGER, fails INTEGER DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS push_user ON push_subs(user_id)`,
  `CREATE TABLE IF NOT EXISTS sess_info (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, ua TEXT, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS user_prefs (user_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)`
];
let schemaReady = false;

export default {
  async fetch(req, env, ctx) {
    const c = cors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });
    try {
      return await route(req, env, ctx, c);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message, detail: e.detail }, e.status, c);
      console.error(e);
      return json({ error: 'server', message: String((e && e.message) || e) }, 500, c);
    }
  },
  // 2.0: noční záloha databáze do R2 (Cron Trigger)
  async scheduled(ev, env, ctx) { ctx.waitUntil(nightly(env).catch(e => kvSet(env, 'backup_err', { at: Date.now(), msg: String((e && e.message) || e) }))); }
};

class HttpError extends Error {
  constructor(status, code, message, detail) { super(message || code); this.status = status; this.code = code; this.detail = detail; }
}
const fail = (s, code, msg, detail) => { throw new HttpError(s, code, msg, detail); };

function cors(req, env) {
  const origin = req.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  const h = { 'Vary': 'Origin' };
  if (origin && allowed.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    h['Access-Control-Allow-Methods'] = 'GET, POST, PATCH, PUT, DELETE, OPTIONS';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}
function json(o, status, headers) {
  return new Response(typeof o === 'string' ? o : JSON.stringify(o), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, headers || {}) });
}
async function body(req) {
  const t = await req.text();
  if (t.length > 2000000) fail(413, 'too_large', 'Požadavek je příliš velký');
  try { return t ? JSON.parse(t) : {}; } catch (e) { fail(400, 'bad_json', 'Neplatný JSON'); }
}

async function ensureSchema(env) {
  if (schemaReady) return;
  if (!env.DB) fail(500, 'no_db', 'Worker nemá propojenou databázi (binding DB)');
  await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
  schemaReady = true;
}

/* ---------------- směrování ---------------- */
async function route(req, env, ctx, c) {
  const url = new URL(req.url), p = url.pathname.replace(/\/+$/, '') || '/', m = req.method;
  if (p === '/' || p === '/api') return json({ app: 'Artimo Board API', version: VERSION }, 200, c);
  await ensureSchema(env);
  if (p.startsWith('/api/alan')) return alan(req, env, ctx, url);
  const x = await ext(req, env, c, p, m, url); if (x) return x;

  if (p === '/api/status' && m === 'GET') {
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM staff').first();
    return json({ version: VERSION, setup: r.n === 0, alanConfigured: !!env.ALAN_TOKEN, files: !!env.FILES, backups: !!env.FILES, push: !!env.VAPID_JWK }, 200, c);
  }
  if (p === '/api/setup' && m === 'POST') return setup(req, env, c);
  if (p === '/api/login' && m === 'POST') return login(req, env, c);

  const me = await session(req, env);
  if (p === '/api/logout' && m === 'POST') {
    await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(me._th), env.DB.prepare('DELETE FROM sess_info WHERE token_hash = ?').bind(me._th)]);
    return json({ ok: true }, 200, c);
  }
  if (p === '/api/me' && m === 'GET') return json({ user: pub(me) }, 200, c);
  if (p === '/api/me/password' && m === 'POST') {
    // od 2.3: heslo mění jen administrátor
    if (me.access !== 'admin') fail(403, 'forbidden', 'Heslo mění jen administrátor');
    const b = await body(req);
    if (!(await checkPw(b.old || '', me.pw))) fail(400, 'wrong_password', 'Současné heslo není správně');
    validPw(b.new);
    await env.DB.prepare('UPDATE staff SET pw = ?, updated_at = ? WHERE id = ?').bind(await hashPw(b.new), Date.now(), me.id).run();
    await killSessions(env, me.id, me._th);
    return json({ ok: true }, 200, c);
  }
  if (p === '/api/me/prefs' && m === 'GET') return json(await prefsGet(env, me.id), 200, c);
  if (p === '/api/me/prefs' && m === 'PUT') return json(await prefsPut(env, me.id, (await body(req)).prefs), 200, c);
  if (p === '/api/admin/people' && m === 'GET') { adminOnly(me); return json(await people(env, me), 200, c); }
  if (p === '/api/admin/people/logout' && m === 'POST') {
    adminOnly(me);
    const b = await body(req), uid = String(b.user || ''), sid = String(b.sid || '');
    if (!uid) fail(400, 'bad_user', 'Chybí uživatel');
    if (b.all) await killSessions(env, uid, '');
    else { if (!/^[0-9a-f]{16}$/.test(sid)) fail(400, 'bad_sid', 'Neplatné zařízení'); await killSessions(env, uid, null, sid); }
    await audit(env, [{ col: 'staff', id: uid, op: 'logout', user: me.id, via: 'board', info: b.all ? 'všechna zařízení' : 'jedno zařízení' }]);
    return json({ ok: true }, 200, c);
  }
  if (p === '/api/sync' && m === 'GET') return sync(env, url, c, me);
  if (p === '/api/write' && m === 'POST') return write(req, env, me, c, ctx);
  if (p === '/api/plan/save' && m === 'POST') return planSave(req, env, me, c);
  if (p === '/api/plan/lock' && m === 'POST') return planLock(req, env, me, c);
  if (p === '/api/plan/history' && m === 'GET') return planHistory(env, url, c);
  if (p === '/api/plan/undo' && m === 'POST') return planUndo(req, env, me, c);
  if (p === '/api/audit' && m === 'GET') {
    const col = url.searchParams.get('col'), id = url.searchParams.get('id');
    const r = await env.DB.prepare('SELECT at, op, user_id, via, info FROM audit WHERE col = ? AND doc_id = ? ORDER BY seq DESC LIMIT 50').bind(col, id).all();
    return json({ items: r.results }, 200, c);
  }
  if (p === '/api/staff' && m === 'POST') return staffCreate(req, env, me, c);
  if (p === '/api/admin/alan' && m === 'GET') {
    adminOnly(me);
    return json({ desired: await kvGet(env, 'alan_desired'), current: await kvGet(env, 'alan_current'), lastSeen: Number((await kvGet(env, 'alan_last_seen', true)) || 0) || null }, 200, c);
  }
  if (p === '/api/admin/alan' && m === 'POST') {
    adminOnly(me);
    const b = await body(req);
    const d = { version: Date.now(), at: Date.now(), by: me.id, byName: me.name, settings: alanSettings(b.settings || {}), master: alanMaster(b.master) };
    await kvSet(env, 'alan_desired', d);
    await audit(env, [{ col: 'alan', id: 'config', op: 'update', user: me.id, via: 'board', info: Object.keys(d.settings).join(',') + (d.master != null ? ',pokyny' : '') }]);
    return json({ desired: d }, 200, c);
  }
  const sm = /^\/api\/staff\/([A-Za-z0-9_-]+)$/.exec(p);
  if (sm && m === 'PATCH') return staffUpdate(req, env, me, sm[1], c);
  fail(404, 'not_found', 'Neznámá adresa');
}

/* ---------------- hesla a relace ---------------- */
const enc = new TextEncoder();
const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
const unhex = s => new Uint8Array(s.match(/../g).map(x => parseInt(x, 16)));
async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function pbkdf2(pw, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
async function hashPw(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return 'pbkdf2$' + PBKDF2_ITER + '$' + hex(salt) + '$' + (await pbkdf2(pw, salt, PBKDF2_ITER));
}
async function checkPw(pw, stored) {
  const p = String(stored || '').split('$');
  if (p.length !== 4) return false;
  return safeEq(await pbkdf2(pw, unhex(p[2]), +p[1]), p[3]);
}
function safeEq(a, b) {
  a = String(a); b = String(b);
  let r = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return r === 0;
}
const DUMMY_PW = 'pbkdf2$' + PBKDF2_ITER + '$00000000000000000000000000000000$' + '0'.repeat(64);
function validPw(pw) { if (typeof pw !== 'string' || pw.length < 6) fail(400, 'weak_password', 'Heslo musí mít alespoň 6 znaků'); }
function validUsername(u) {
  u = String(u || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,32}$/.test(u)) fail(400, 'bad_username', 'Přihlašovací jméno: 2–32 znaků, malá písmena bez diakritiky, číslice, . _ -');
  return u;
}
function newId() { return hex(crypto.getRandomValues(new Uint8Array(8))); }
async function newSession(env, userId, req) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32))), now = Date.now(), th = await sha256(token);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(th, userId, now, now + SESSION_DAYS * 86400000),
    env.DB.prepare('INSERT OR REPLACE INTO sess_info (token_hash, user_id, ua, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').bind(th, userId, uaOf(req), now, now)]);
  return token;
}
const uaOf = req => req ? String(req.headers.get('User-Agent') || '').slice(0, 300) : '';
// od 2.3: ukončení přihlášení – s nimi i upozornění na těch zařízeních (sid = začátek token_hash)
async function killSessions(env, uid, keepTh, onlySid) {
  if (onlySid) {
    const like = onlySid + '%';
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash LIKE ?').bind(uid, like),
      env.DB.prepare('DELETE FROM sess_info WHERE user_id = ? AND token_hash LIKE ?').bind(uid, like),
      env.DB.prepare("DELETE FROM push_subs WHERE user_id = ? AND json_extract(prefs, '$.sid') = ?").bind(uid, onlySid)]);
    return;
  }
  const keep = keepTh || '', ks = keep.slice(0, 16);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(uid, keep),
    env.DB.prepare('DELETE FROM sess_info WHERE user_id = ? AND token_hash <> ?').bind(uid, keep),
    env.DB.prepare("DELETE FROM push_subs WHERE user_id = ? AND IFNULL(json_extract(prefs, '$.sid'), '') <> ?").bind(uid, ks)]);
}
async function session(req, env) {
  const a = req.headers.get('Authorization') || '';
  const t = a.startsWith('Bearer ') ? a.slice(7).trim() : '';
  if (!t) fail(401, 'unauthorized', 'Přihlaste se');
  const th = await sha256(t), now = Date.now();
  const u = await env.DB.prepare('SELECT s.expires_at, s.created_at AS _sc, si.last_seen AS _ls, st.* FROM sessions s JOIN staff st ON st.id = s.user_id LEFT JOIN sess_info si ON si.token_hash = s.token_hash WHERE s.token_hash = ?').bind(th).first();
  if (!u || u.expires_at < now || !u.active) fail(401, 'unauthorized', 'Přihlášení vypršelo, přihlaste se znovu');
  // od 2.3: poslední aktivita zařízení (nejvýš jednou za 5 minut)
  if (!u._ls || now - u._ls > 300000)
    await env.DB.prepare("INSERT INTO sess_info (token_hash, user_id, ua, created_at, last_seen) VALUES (?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET last_seen = excluded.last_seen, ua = CASE WHEN excluded.ua <> '' THEN excluded.ua ELSE sess_info.ua END")
      .bind(th, u.id, uaOf(req), u._sc || now, now).run();
  if (u.expires_at - now < (SESSION_DAYS - 30) * 86400000)
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(now + SESSION_DAYS * 86400000, th).run();
  u._th = th;
  return u;
}
function pub(s) {
  return { id: s.id, username: s.username, name: s.name, role: s.role, access: s.access, color: s.color, telegram_id: s.telegram_id, active: !!s.active, updated_at: s.updated_at };
}

async function setup(req, env, c) {
  const b = await body(req);
  if (!env.SETUP_KEY) fail(500, 'no_setup_key', 'Ve Workeru chybí SETUP_KEY');
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM staff').first();
  if (n.n > 0) fail(409, 'already_setup', 'Board už má uživatele');
  if (!safeEq(b.key || '', env.SETUP_KEY)) fail(403, 'bad_setup_key', 'Instalační klíč (SETUP_KEY) nesouhlasí');
  const username = validUsername(b.username); validPw(b.password);
  const name = String(b.name || '').trim(); if (!name) fail(400, 'no_name', 'Chybí jméno');
  const id = newId(), now = Date.now();
  await env.DB.prepare('INSERT INTO staff (id, username, name, role, access, color, active, pw, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
    .bind(id, username, name, 'vedeni', 'admin', '#F5D3A8', await hashPw(b.password), now, now).run();
  await audit(env, [{ col: 'staff', id, op: 'create', user: id, via: 'board', info: 'první správce' }]);
  const u = await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(id).first();
  return json({ token: await newSession(env, id, req), user: pub(u) }, 200, c);
}
async function login(req, env, c) {
  const b = await body(req), now = Date.now();
  const username = String(b.username || '').trim().toLowerCase();
  const f = await env.DB.prepare('SELECT n, first_at FROM login_fail WHERE username = ?').bind(username).first();
  if (f && f.n >= 10 && now - f.first_at < 15 * 60000) fail(429, 'too_many', 'Příliš mnoho pokusů, zkuste to za 15 minut');
  const u = await env.DB.prepare('SELECT * FROM staff WHERE username = ?').bind(username).first();
  // od 2.4: i neexistující účet projde výpočtem hesla – podle doby odpovědi nejde zjistit, která jména existují
  const okPw = await checkPw(String(b.password || ''), u ? u.pw : DUMMY_PW);
  if (!u || !u.active || !okPw) {
    if (!f || now - f.first_at >= 15 * 60000) await env.DB.prepare('INSERT OR REPLACE INTO login_fail (username, n, first_at) VALUES (?, 1, ?)').bind(username, now).run();
    else await env.DB.prepare('UPDATE login_fail SET n = n + 1 WHERE username = ?').bind(username).run();
    fail(401, 'bad_login', 'Špatné jméno nebo heslo');
  }
  if (f) await env.DB.prepare('DELETE FROM login_fail WHERE username = ?').bind(username).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  return json({ token: await newSession(env, u.id, req), user: pub(u) }, 200, c);
}

/* ---------------- uživatelé ---------------- */
function adminOnly(me) { if (me.access !== 'admin') fail(403, 'forbidden', 'Jen pro administrátora'); }
function telegramId(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(String(v).trim());
  if (!Number.isInteger(n) || n <= 0) fail(400, 'bad_telegram', 'Telegram ID musí být kladné celé číslo');
  return n;
}
function color(v) { return /^#[0-9A-Fa-f]{6}$/.test(v || '') ? v : '#C0C4E8'; }
async function staffCreate(req, env, me, c) {
  adminOnly(me);
  const b = await body(req), username = validUsername(b.username); validPw(b.password);
  const name = String(b.name || '').trim(); if (!name) fail(400, 'no_name', 'Chybí jméno');
  const id = newId(), now = Date.now();
  try {
    await env.DB.prepare('INSERT INTO staff (id, username, name, role, access, color, telegram_id, active, pw, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
      .bind(id, username, name, JOB_ROLES.includes(b.role) ? b.role : 'manazer', ACCESS.includes(b.access) ? b.access : 'member', color(b.color), telegramId(b.telegram_id), await hashPw(b.password), now, now).run();
  } catch (e) {
    if (/UNIQUE/.test(String(e.message))) fail(409, 'exists', /telegram/.test(String(e.message)) ? 'Toto Telegram ID už má jiný uživatel' : 'Toto přihlašovací jméno už existuje');
    throw e;
  }
  await audit(env, [{ col: 'staff', id, op: 'create', user: me.id, via: 'board', info: username }]);
  return json({ user: pub(await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(id).first()) }, 200, c);
}
async function staffUpdate(req, env, me, id, c) {
  adminOnly(me);
  const b = await body(req), u = await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(id).first();
  if (!u) fail(404, 'not_found', 'Uživatel neexistuje');
  const f = {};
  if ('name' in b) { f.name = String(b.name || '').trim(); if (!f.name) fail(400, 'no_name', 'Chybí jméno'); }
  if ('role' in b) f.role = JOB_ROLES.includes(b.role) ? b.role : 'jine';
  if ('access' in b) f.access = ACCESS.includes(b.access) ? b.access : 'member';
  if ('color' in b) f.color = color(b.color);
  if ('telegram_id' in b) f.telegram_id = telegramId(b.telegram_id);
  if ('active' in b) f.active = b.active ? 1 : 0;
  if ('password' in b && b.password) { validPw(b.password); f.pw = await hashPw(b.password); }
  if (id === me.id && ((f.access && f.access !== 'admin') || f.active === 0)) fail(400, 'self', 'Sami sobě administrátora ani přístup odebrat nemůžete');
  const keys = Object.keys(f); if (!keys.length) return json({ user: pub(u) }, 200, c);
  f.updated_at = Date.now();
  try {
    await env.DB.prepare('UPDATE staff SET ' + Object.keys(f).map(k => k + ' = ?').join(', ') + ' WHERE id = ?').bind(...Object.values(f), id).run();
  } catch (e) {
    if (/UNIQUE/.test(String(e.message))) fail(409, 'exists', 'Toto Telegram ID už má jiný uživatel');
    throw e;
  }
  if (f.active === 0 || f.pw) await killSessions(env, id, id === me.id ? me._th : '');
  await audit(env, [{ col: 'staff', id, op: 'update', user: me.id, via: 'board', info: keys.map(k => k === 'pw' ? 'heslo' : k).join(',') }]);
  return json({ user: pub(await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(id).first()) }, 200, c);
}

/* ---------------- data Boardu ---------------- */
// zamčená poznámka: vidí ji jen autor a správce
function hiddenNote(r, me) {
  if (r.col !== 'notes' || me.access === 'admin' || r.data.indexOf('"locked":true') < 0) return false;
  try { const d = JSON.parse(r.data); return !!d.locked && d.createdBy !== me.id; } catch (e) { return false; }
}
async function sync(env, url, c, me) {
  const now = Date.now(), since = Number(url.searchParams.get('since') || 0), full = !since;
  const after = full ? 0 : since - 5000;
  const docs = full
    ? await env.DB.prepare('SELECT col, id, data, updated_at, deleted FROM docs WHERE deleted = 0').all()
    : await env.DB.prepare('SELECT col, id, data, updated_at, deleted FROM docs WHERE updated_at > ?').bind(after).all();
  const staff = await env.DB.prepare('SELECT * FROM staff WHERE updated_at > ?').bind(after).all();
  const alanSeen = await env.DB.prepare("SELECT v FROM kv WHERE k = 'alan_last_seen'").first();
  // data se vkládají jako uložený JSON bez parsování (šetří čas procesoru)
  // cizí zamčené poznámky: při plném stažení vynechat, při změně poslat jako smazané (zmizí z mezipaměti)
  const parts = docs.results.filter(r => !(full && hiddenNote(r, me))).map(r => hiddenNote(r, me) ? '{"col":"notes","id":' + JSON.stringify(r.id) + ',"u":' + r.updated_at + ',"d":1,"data":{}}' : '{"col":' + JSON.stringify(r.col) + ',"id":' + JSON.stringify(r.id) + ',"u":' + r.updated_at + ',"d":' + r.deleted + ',"data":' + r.data + '}');
  const pr = await env.DB.prepare('SELECT data, updated_at FROM user_prefs WHERE user_id = ?').bind(me.id).first();
  const out = '{"now":' + now + ',"full":' + full + ',"docs":[' + parts.join(',') + '],"staff":' + JSON.stringify(staff.results.map(pub)) +
    ',"prefs":' + (pr ? '{"u":' + pr.updated_at + ',"data":' + pr.data + '}' : 'null') +
    ',"alan":' + JSON.stringify({ lastSeen: alanSeen ? Number(alanSeen.v) : null }) + '}';
  return json(out, 200, c);
}

function checkDoc(col, d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) fail(400, 'bad_data', 'Neplatná data záznamu');
  if (col === 'tasks') {
    if ('priority' in d && ![0, 1, 2, 3].includes(d.priority)) fail(400, 'bad_priority', 'Priorita musí být 0–3');
    if ('status' in d && !TASK_STATUS.includes(d.status)) fail(400, 'bad_status', 'Neznámý stav úkolu');
  }
  if (col === 'equipment') {
    if ('name' in d && (typeof d.name !== 'string' || !d.name.trim() || d.name.length > 200)) fail(400, 'bad_name', 'Věc musí mít název (nejvýš 200 znaků)');
    if ('qty' in d && !(Number.isInteger(d.qty) && d.qty >= 0 && d.qty <= 100000)) fail(400, 'bad_qty', 'Počet kusů musí být celé číslo 0–100000');
    if ('loans' in d && !(Array.isArray(d.loans) && d.loans.length <= 100)) fail(400, 'bad_loans', 'Neplatná historie půjčování');
    if ('locs' in d && d.locs !== null && !(Array.isArray(d.locs) && d.locs.length <= 50 && d.locs.every(s => s && typeof s.l === 'string' && Number.isInteger(s.n) && s.n >= 0))) fail(400, 'bad_locs', 'Neplatné rozdělení do lokací');
  }
  if (col === 'inventories' && 'rows' in d && !(Array.isArray(d.rows) && d.rows.length <= 5000)) fail(400, 'bad_rows', 'Neplatný záznam inventarizace');
}
async function loadDocs(env, keys) {
  if (!keys.length) return {};
  const r = await env.DB.prepare("SELECT col, id, data, updated_at, deleted FROM docs WHERE (col || '/' || id) IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)).all();
  const m = {}; r.results.forEach(x => { m[x.col + '/' + x.id] = x; }); return m;
}
async function saveDocs(env, rows) {
  if (!rows.length) return;
  await saveStmt(env, rows).run();
}
// příkaz pro zápis dokumentů (pro atomické dávky DB.batch)
function saveStmt(env, rows) {
  return env.DB.prepare(`INSERT INTO docs (col, id, data, updated_at, deleted)
    SELECT json_extract(value, '$.col'), json_extract(value, '$.id'), json_extract(value, '$.data'), json_extract(value, '$.u'), json_extract(value, '$.d')
    FROM json_each(?) WHERE true
    ON CONFLICT (col, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, deleted = excluded.deleted`)
    .bind(JSON.stringify(rows.map(r => ({ col: r.col, id: r.id, data: r.data, u: r.u, d: r.d }))));
}
async function audit(env, items) {
  if (!items.length) return;
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO audit (at, col, doc_id, op, user_id, via, info)
    SELECT json_extract(value, '$.at'), json_extract(value, '$.col'), json_extract(value, '$.id'), json_extract(value, '$.op'),
      json_extract(value, '$.user'), json_extract(value, '$.via'), json_extract(value, '$.info') FROM json_each(?)`)
    .bind(JSON.stringify(items.map(i => Object.assign({ at: now }, i)))).run();
}

// provede změny nad načtenými dokumenty (společné pro /api/write a /api/plan/save)
function applyOps(ops, cur, me, now) {
  const changed = {}, log = [], skipped = [];
  ops.forEach(o => {
    const k = o.col + '/' + o.id, ex = changed[k] || cur[k];
    const exData = ex && !ex.d && !ex.deleted ? (typeof ex.data === 'string' ? JSON.parse(ex.data) : ex.data) : null;
    let d;
    if (o.col === 'notes' && exData && exData.locked && exData.createdBy !== me.id && me.access !== 'admin') fail(403, 'locked', 'Zamčenou poznámku může měnit jen autor');
    if (o.col === 'notes' && exData && o.op !== 'del' && o.data && ('locked' in o.data) && !!o.data.locked !== !!exData.locked && exData.createdBy !== me.id) fail(403, 'locked', 'Zamknout nebo odemknout může jen autor poznámky');
    if (o.op === 'del') {
      if (!exData) return;
      if (me.access === 'member') {
        if (o.col === 'tasks') { const a = exData.assignees || []; if (!(a.length === 1 && a[0] === me.id)) fail(403, 'no_delete', 'Smazat můžete jen úkol přidělený výhradně vám'); }
        else if (o.col === 'notes') { if (exData.createdBy !== me.id) fail(403, 'no_delete', 'Smazat můžete jen vlastní poznámku'); }
        else fail(403, 'no_delete', 'Na smazání nemáte oprávnění');
      }
      changed[k] = { col: o.col, id: o.id, data: {}, u: now, d: 1 };
      log.push({ col: o.col, id: o.id, op: 'delete', user: me.id, via: 'board', info: o.col === 'tasks' ? exData.title : o.col === 'equipment' ? exData.name : null });
      return;
    }
    if (o.op === 'patch') {
      if (!exData && o.col !== 'settings') { skipped.push(o.id); return; }
      d = Object.assign({}, exData || {}, o.data);
      log.push({ col: o.col, id: o.id, op: 'update', user: me.id, via: 'board', info: Object.keys(o.data).filter(x => !/^updated/.test(x)).join(',') });
    } else {
      d = Object.assign({}, o.data);
      if (exData) { d.createdAt = exData.createdAt; d.createdBy = exData.createdBy; if (exData.createdVia) d.createdVia = exData.createdVia; if (exData.source) d.source = exData.source; }
      log.push({ col: o.col, id: o.id, op: exData ? 'replace' : 'create', user: me.id, via: 'board', info: o.col === 'tasks' ? d.title : o.col === 'equipment' ? d.name : null });
    }
    delete d.id;
    if (!exData) { d.createdAt = d.createdAt || now; d.createdBy = o.col === 'notes' ? me.id : (d.createdBy || me.id); }
    d.updatedAt = now; d.updatedBy = me.id; d.updatedVia = 'board';
    changed[k] = { col: o.col, id: o.id, data: d, u: now, d: 0 };
  });
  return { changed, log, skipped };
}
function checkOp(o, me) {
  if (!['put', 'patch', 'del'].includes(o.op)) fail(400, 'bad_op', 'Neznámá operace');
  if (!ID_RE.test(o.id || '')) fail(400, 'bad_id', 'Neplatné ID');
  if (o.col === 'settings' && o.id !== 'main') fail(400, 'bad_id', 'Nastavení má jen záznam main');
  if (o.col === 'settings' && !isMgr(me)) fail(403, 'forbidden', 'Nastavení může měnit jen správce');
  if (me.access === 'guest') fail(403, 'read_only', 'Návštěvník může Board jen prohlížet');
  if (o.op !== 'del') { checkDoc(o.col, o.data); if (JSON.stringify(o.data).length > 200000) fail(413, 'too_large', 'Záznam je příliš velký'); }
}
function rowsOf(changed) {
  return Object.keys(changed).map(k => { const r = changed[k]; return { col: r.col, id: r.id, data: JSON.stringify(r.data), u: r.u, d: r.d }; });
}

async function write(req, env, me, c, ctx) {
  const b = await body(req), ops = b.ops;
  if (!Array.isArray(ops) || !ops.length) fail(400, 'no_ops', 'Chybí změny');
  if (ops.length > MAX_OPS) fail(400, 'too_many_ops', 'Najednou nejvýš ' + MAX_OPS + ' změn');
  ops.forEach(o => {
    if (!COLS.includes(o.col)) fail(403, 'forbidden_col', 'Do ' + o.col + ' zapisovat nelze');
    if ((o.col === 'equipment' || o.col === 'inventories') && !isMgr(me)) fail(403, 'forbidden', 'Vybavení a inventarizaci může měnit jen správce');
    // kurzy, lekce a akce běžným zápisem jen import správce; jinak přes režim úprav rozpisu
    if (PLAN_ALL.includes(o.col) && !(o.imp && me.access === 'admin')) fail(403, 'plan_locked', 'Kurzy a akce se mění jen v Kalendáři v režimu úprav (aktualizujte Board)');
    checkOp(o, me);
  });
  const cur = await loadDocs(env, Array.from(new Set(ops.map(o => o.col + '/' + o.id))));
  const now = Date.now(), r = applyOps(ops, cur, me, now);
  const rows = rowsOf(r.changed);
  await saveDocs(env, rows);
  await audit(env, r.log.filter(l => l.col !== 'lessons' || l.op === 'delete' || ops.length < 5));
  // 2.2: notifikace – nový alert pro někoho, nově přidělený úkol (ne sobě)
  if (env.VAPID_JWK && ctx) { try { const ev = pushEvents(rows, cur, me); if (ev.length) ctx.waitUntil(pushSend(env, ev).catch(e => console.error('push', e))); } catch (e) { console.error('push', e); } }
  return json({ now, skipped: r.skipped, docs: rows.map(r => ({ col: r.col, id: r.id, u: r.u, d: r.d, data: JSON.parse(r.data) })) }, 200, c);
}

/* ---------------- rozpis kurzů a akcí ---------------- */
function curU(row) {
  if (!row || row.deleted) return 0;
  try { const d = JSON.parse(row.data); return d.updatedAt != null ? d.updatedAt : row.updated_at; } catch (e) { return row.updated_at; }
}
async function lockOf(env, kind) {
  const l = await kvGet(env, 'plan_lock_' + kind);
  return l && Date.now() - l.at < LOCK_MS ? l : null;
}
async function planLock(req, env, me, c) {
  if (!canPlan(me)) fail(403, 'forbidden', 'Kurzy a akce může upravovat jen správce');
  const b = await body(req), kind = b.kind;
  if (!PLAN_COLS[kind]) fail(400, 'bad_kind', 'Neznámý rozpis');
  const l = await lockOf(env, kind), mine = l && l.user === me.id;
  if (b.action === 'release') {
    if (mine) await env.DB.prepare('DELETE FROM kv WHERE k = ?').bind('plan_lock_' + kind).run();
    return json({ ok: true }, 200, c);
  }
  if (l && !mine && b.action !== 'force') fail(423, 'locked_by', l.name + ' teď upravuje tento rozpis', { name: l.name, at: l.at });
  await kvSet(env, 'plan_lock_' + kind, { user: me.id, name: me.name, at: Date.now() });
  return json({ ok: true }, 200, c);
}
async function planSave(req, env, me, c) {
  if (!canPlan(me)) fail(403, 'forbidden', 'Kurzy a akce může upravovat jen správce');
  const b = await body(req), kind = b.kind, ops = b.ops, base = b.base || {};
  if (!PLAN_COLS[kind]) fail(400, 'bad_kind', 'Neznámý rozpis');
  if (!Array.isArray(ops) || !ops.length) fail(400, 'no_ops', 'Chybí změny');
  if (ops.length > PLAN_MAX_OPS) fail(400, 'too_many_ops', 'Najednou nejvýš ' + PLAN_MAX_OPS + ' změn');
  const keys = Array.from(new Set(ops.map(o => o.col + '/' + o.id)));
  if (keys.length !== ops.length) fail(400, 'dup_ops', 'Každý záznam smí být v uložení jen jednou');
  ops.forEach(o => {
    if (!PLAN_COLS[kind].includes(o.col)) fail(400, 'bad_col', 'Tento rozpis nemění ' + o.col);
    if (o.op === 'patch') fail(400, 'bad_op', 'Rozpis ukládá celé záznamy');
    checkOp(o, me);
  });
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 600).map(x => String(x).slice(0, 300));
  if (!lines.length) fail(400, 'no_lines', 'Chybí popis změn');
  const cur = await loadDocs(env, keys);
  // souběh: každý měněný záznam musí být ve stavu, ze kterého úpravy vycházely
  const clash = keys.filter(k => Number(base[k] || 0) !== Number(curU(cur[k]) || 0));
  if (clash.length) {
    const who = new Set();
    clash.forEach(k => { try { const d = JSON.parse(cur[k].data); if (d.updatedBy) who.add(d.updatedBy); } catch (e) { } });
    const names = [];
    for (const id of who) { const s = await env.DB.prepare('SELECT name FROM staff WHERE id = ?').bind(id).first(); if (s) names.push(s.name); }
    fail(409, 'conflict', 'Rozpis mezitím změnil' + (names.length ? 'a ' + names.join(', ') : ' někdo jiný') + '. Nic se nepřepsalo.', { count: clash.length, names });
  }
  const now = Date.now(), r = applyOps(ops, cur, me, now);
  const rows = rowsOf(r.changed);
  let before = JSON.stringify(keys.map(k => { const x = cur[k]; return { k, data: x && !x.deleted ? x.data : null }; }).map(x => ({ k: x.k, data: x.data ? JSON.parse(x.data) : null })));
  if (before.length > 1500000) before = null;
  // dokumenty i záznam do historie v jedné transakci: buď obojí, nebo nic
  const res = await env.DB.batch([saveStmt(env, rows), env.DB.prepare('INSERT INTO changes (at, kind, user_id, lines, before, keys) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(now, kind, me.id, JSON.stringify(lines), before, JSON.stringify(keys))]);
  const ch = res[1];
  await audit(env, [{ col: 'plan', id: kind, op: 'save', user: me.id, via: 'board', info: ops.length + ' záznamů, změna #' + (ch.meta && ch.meta.last_row_id) }]);
  const l = await lockOf(env, kind);
  if (l && l.user === me.id) await env.DB.prepare('DELETE FROM kv WHERE k = ?').bind('plan_lock_' + kind).run();
  return json({ now, seq: ch.meta && ch.meta.last_row_id, docs: rows.map(r => ({ col: r.col, id: r.id, u: r.u, d: r.d, data: JSON.parse(r.data) })) }, 200, c);
}
async function planHistory(env, url, c) {
  const kind = url.searchParams.get('kind') || '';
  const q = kind ? env.DB.prepare('SELECT seq, at, kind, user_id, lines, undone_by, before IS NOT NULL AS can FROM changes WHERE kind = ? ORDER BY seq DESC LIMIT 150').bind(kind)
    : env.DB.prepare('SELECT seq, at, kind, user_id, lines, undone_by, before IS NOT NULL AS can FROM changes ORDER BY seq DESC LIMIT 150');
  const r = await q.all();
  return json({ items: r.results.map(x => ({ seq: x.seq, at: x.at, kind: x.kind, by: x.user_id, lines: JSON.parse(x.lines), undoneBy: x.undone_by, canUndo: !!x.can && !x.undone_by })) }, 200, c);
}
// vrácení uložené změny (jen správce): jen když záznamy od té doby nikdo nezměnil
async function planUndo(req, env, me, c) {
  if (!isMgr(me)) fail(403, 'forbidden', 'Vrátit změnu může jen správce');
  const b = await body(req);
  const ch = await env.DB.prepare('SELECT * FROM changes WHERE seq = ?').bind(Number(b.seq) || 0).first();
  if (!ch) fail(404, 'not_found', 'Změna neexistuje');
  if (ch.undone_by) fail(400, 'undone', 'Tato změna už byla vrácena');
  if (!ch.before) fail(400, 'no_before', 'U této změny se původní stav neuložil');
  const before = JSON.parse(ch.before), keys = before.map(x => x.k);
  const cur = await loadDocs(env, keys);
  const clash = keys.filter(k => { const x = cur[k]; return !x || x.updated_at !== ch.at; });
  if (clash.length) fail(409, 'conflict', 'Část záznamů se od té doby znovu změnila (' + clash.length + '). Vrácení by je přepsalo, proto se neprovedlo.', { count: clash.length });
  const now = Date.now();
  const rows = before.map(x => {
    const [col, id] = x.k.split('/');
    if (!x.data) return { col, id, data: '{}', u: now, d: 1 };
    const d = Object.assign({}, x.data, { updatedAt: now, updatedBy: me.id, updatedVia: 'board' });
    return { col, id, data: JSON.stringify(d), u: now, d: 0 };
  });
  let when; try { when = new Date(ch.at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { when = new Date(ch.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; }
  const lines = ['Vrácena změna #' + ch.seq + ' (uložená ' + when + ')'].concat(JSON.parse(ch.lines).map(l => '↩ ' + l)).slice(0, 600);
  const res = await env.DB.batch([saveStmt(env, rows),
    env.DB.prepare('INSERT INTO changes (at, kind, user_id, lines, before, keys) VALUES (?, ?, ?, ?, NULL, ?)').bind(now, ch.kind, me.id, JSON.stringify(lines), JSON.stringify(keys)),
    env.DB.prepare('UPDATE changes SET undone_by = (SELECT MAX(seq) FROM changes) WHERE seq = ?').bind(ch.seq)]);
  await audit(env, [{ col: 'plan', id: ch.kind, op: 'undo', user: me.id, via: 'board', info: 'změna #' + ch.seq }]);
  return json({ now, docs: rows.map(r => ({ col: r.col, id: r.id, u: r.u, d: r.d, data: JSON.parse(r.data) })) }, 200, c);
}

/* ---------------- nastavení Alana (jen správce; Alan si ho stahuje) ---------------- */
async function kvGet(env, k, raw) {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first();
  if (!r) return null;
  if (raw) return r.v;
  try { return JSON.parse(r.v); } catch (e) { return null; }
}
async function kvSet(env, k, v) {
  await env.DB.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind(k, JSON.stringify(v)).run();
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
function alanSettings(s) {
  const o = {};
  const bad = (m) => fail(400, 'bad_setting', m);
  if ('morning_briefing' in s) { if (s.morning_briefing && !HHMM.test(s.morning_briefing)) bad('Ranní přehled: čas HH:MM nebo prázdné'); o.morning_briefing = s.morning_briefing || ''; }
  if ('weekly_summary' in s) {
    const w = String(s.weekly_summary || '').trim().toUpperCase();
    if (w && !(w.split(' ').length === 2 && DNY.includes(w.split(' ')[0]) && HHMM.test(w.split(' ')[1]))) bad('Týdenní přehled: den a čas, např. MON 07:05');
    o.weekly_summary = w;
  }
  if ('quiet_hours' in s) {
    const q = s.quiet_hours || [];
    if (q.length && !(q.length === 2 && HHMM.test(q[0]) && HHMM.test(q[1]))) bad('Klidové hodiny: dva časy HH:MM');
    o.quiet_hours = q.length ? [q[0], q[1]] : [];
  }
  if ('escalation_minutes' in s) {
    const e = s.escalation_minutes;
    if (!Array.isArray(e) || !e.length || e.length > 8 || e.some((x, i) => !Number.isInteger(x) || x < 0 || x > 20160 || (i && x <= e[i - 1]))) bad('Urgence: vzestupná řada minut (0–20160), nejvýš 8 kroků');
    o.escalation_minutes = e;
  }
  if ('escalate_to_admins_from_level' in s) {
    const v = s.escalate_to_admins_from_level;
    if (!Number.isInteger(v) || v < 0 || v > 99) bad('Úroveň pro správce: celé číslo 0–99');
    o.escalate_to_admins_from_level = v;
  }
  if ('pre_due_minutes' in s) {
    const v = s.pre_due_minutes;
    if (!Number.isInteger(v) || v < 0 || v > 1440) bad('Upozornění před termínem: 0–1440 minut');
    o.pre_due_minutes = v;
  }
  if ('task_default_time' in s) { if (!HHMM.test(s.task_default_time || '')) bad('Výchozí čas úkolů: HH:MM'); o.task_default_time = s.task_default_time; }
  return o;
}
function alanMaster(t) {
  if (t === undefined || t === null) return null;
  if (typeof t !== 'string' || t.length > 30000) fail(400, 'bad_master', 'Pokyny: text do 30 000 znaků');
  return t;
}

/* ---------------- čas: Board ukládá datum a čas v Praze, Alan dostává UTC ---------------- */
const TZF = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Prague', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function tzOffsetMin(ms) {
  const p = {}; TZF.formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000) / 60000;
}
function pragueToUtc(date, time) {
  const [y, mo, d] = String(date).split('-').map(Number), [hh, mm] = String(time || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, hh, mm);
  let off = tzOffsetMin(guess - 3600000), t = guess - off * 60000;
  const off2 = tzOffsetMin(t); if (off2 !== off) t = guess - off2 * 60000;
  return new Date(t).toISOString().replace('.000Z', 'Z');
}
function utcToPrague(iso) {
  const ms = Date.parse(iso); if (isNaN(ms)) return null;
  const d = new Date(ms + tzOffsetMin(ms) * 60000).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 16) };
}
const isoMs = ms => (ms ? new Date(ms).toISOString().replace('.000Z', 'Z') : null);
const NO_TIME = '23:59'; // úkol bez času = konec dne

/* ---------------- Alan ---------------- */
function alanTask(id, t, deleted, u) {
  if (deleted) return { id, deleted: true, updated_at: isoMs(u) };
  return {
    id, title: t.title || '', notes: t.desc || '', owner_id: (t.assignees || [])[0] || null, assignees: t.assignees || [],
    due_at: t.due ? pragueToUtc(t.due, t.dueTime || NO_TIME) : null, due_has_time: !!(t.due && t.dueTime),
    priority: t.priority || 2, status: t.status === 'done' ? 'done' : t.status === 'cancelled' ? 'cancelled' : 'open', board_status: t.status === 'wait' ? 'new' : (t.status || 'new'),
    done_at: isoMs(t.doneAt), project: t.project || '', topic: t.topic || '', event_id: t.eventId || null, source: t.source || 'board',
    created_by: t.createdBy || null, created_at: isoMs(t.createdAt), updated_at: isoMs(u), updated_by: t.updatedBy || null,
    updated_via: t.updatedVia || 'board', deleted: false,
    // od 1.7 (Board 3.2): odložení a čekání zrušeny; podúkoly jen pro čtení
    repeat: t.repeat || '', subtasks: (t.subtasks || []).map(x => ({ text: x.t || '', done: !!x.d }))
  };
}
// opakovaný úkol: další termín (d1 den, w1 týden, w2 dva týdny, m1 měsíc, y1 rok)
function nextDue(due, r) {
  const d = new Date((due || new Date().toISOString().slice(0, 10)) + 'T12:00:00Z');
  if (r === 'd1') d.setUTCDate(d.getUTCDate() + 1);
  else if (r === 'w1') d.setUTCDate(d.getUTCDate() + 7);
  else if (r === 'w2') d.setUTCDate(d.getUTCDate() + 14);
  else if (r === 'm1' || r === 'y1') { const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + (r === 'm1' ? 1 : 12)); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(day, last)); }
  else return '';
  return d.toISOString().slice(0, 10);
}
async function alan(req, env, ctx, url) {
  const a = req.headers.get('Authorization') || '';
  const tok = a.startsWith('Bearer ') ? a.slice(7).trim() : '';
  if (!env.ALAN_TOKEN || !tok || !safeEq(tok, env.ALAN_TOKEN)) return json({ error: 'unauthorized', message: 'Neplatný token' }, 401);
  const parts = url.pathname.replace(/\/+$/, '').split('/'); // ['', 'api', 'alan', zdroj, id]
  const zdroj = parts[3] || '', id = parts[4];
  const klic = req.method + ' ' + zdroj + (id ? (zdroj === 'config' ? '/' + id : '/:id') : '');
  if (!ALAN_SMI.has(klic) || parts.length > 5) return json({ error: 'forbidden', message: 'zakázáno' }, 403);
  const now = Date.now();
  const seen = env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('alan_last_seen', ?)").bind(String(now)).run();
  if (ctx && ctx.waitUntil) ctx.waitUntil(seen); else await seen;

  if (klic === 'GET config') {
    const d = await kvGet(env, 'alan_desired');
    return json({ now: isoMs(now), version: d ? d.version : null, desired: d });
  }
  if (klic === 'POST config/current') {
    const cb = await body(req);
    if (!cb || typeof cb !== 'object') return json({ error: 'bad_data', message: 'neplatná data' }, 400);
    let snap;
    try { snap = { at: now, applied_version: cb.applied_version || null, settings: alanSettings(cb.settings || {}), master: alanMaster(cb.master), error: cb.error ? String(cb.error).slice(0, 500) : null }; }
    catch (e) { if (e instanceof HttpError) return json({ error: e.code, message: e.message }, 400); throw e; }
    await kvSet(env, 'alan_current', snap);
    return json({ ok: true });
  }
  let b = null, acting = null;
  if (req.method !== 'GET') {
    b = await body(req);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: 'bad_data', message: 'neplatná data' }, 400);
    if (Object.keys(b).some(k => !ALAN_POLE.includes(k))) return json({ error: 'bad_field', message: 'nepovolené pole' }, 400);
    if (b.status !== undefined && !ALAN_STAV.includes(b.status)) return json({ error: 'bad_status', message: 'špatný stav' }, 400);
    if (b.priority !== undefined && ![1, 2, 3].includes(b.priority)) return json({ error: 'bad_priority', message: 'priorita 1–3' }, 400);
    if (b.title !== undefined && (typeof b.title !== 'string' || !b.title.trim())) return json({ error: 'bad_title', message: 'prázdný název' }, 400);
    const au = req.headers.get('X-Acting-User');
    if (!au) return json({ error: 'no_actor', message: 'chybí autor změny' }, 400);
    acting = await env.DB.prepare('SELECT id, name, active, access FROM staff WHERE id = ?').bind(au).first();
    if (!acting || !acting.active) return json({ error: 'bad_actor', message: 'autor změny neexistuje nebo nemá přístup' }, 403);
    if (acting.access === 'guest') return json({ error: 'read_only', message: 'návštěvník může Board jen prohlížet' }, 403);
    if (b.owner_id) {
      const o = await env.DB.prepare('SELECT active FROM staff WHERE id = ?').bind(b.owner_id).first();
      if (!o || !o.active) return json({ error: 'bad_owner', message: 'vlastník neexistuje' }, 400);
    }
    if (b.event_id) {
      const ok = b.event_id.startsWith('lesson-')
        ? await env.DB.prepare("SELECT 1 AS x FROM docs WHERE col = 'lessons' AND id = ? AND deleted = 0").bind(b.event_id.slice(7)).first()
        : await env.DB.prepare("SELECT 1 AS x FROM docs WHERE col = 'events' AND id = ? AND deleted = 0").bind(b.event_id).first();
      if (!ok) return json({ error: 'bad_event', message: 'akce neexistuje' }, 400);
    }
    if (b.due_at !== undefined && b.due_at !== null && !utcToPrague(b.due_at)) return json({ error: 'bad_due', message: 'due_at musí být ISO 8601' }, 400);
  }

  if (klic === 'GET staff') {
    const r = await env.DB.prepare('SELECT id, name, role, telegram_id, active, updated_at FROM staff ORDER BY name').all();
    return json({ now: isoMs(now), staff: r.results.map(s => ({ id: s.id, name: s.name, role: s.role, telegram_id: s.telegram_id, active: !!s.active, updated_at: isoMs(s.updated_at) })) });
  }
  if (klic === 'GET tasks') {
    const sp = url.searchParams.get('since');
    const since = sp ? (/^\d+$/.test(sp) ? Number(sp) : Date.parse(sp)) : 0;
    if (isNaN(since)) return json({ error: 'bad_since', message: 'since musí být čas ISO 8601' }, 400);
    const r = since
      ? await env.DB.prepare("SELECT id, data, updated_at, deleted FROM docs INDEXED BY docs_col_upd WHERE col = 'tasks' AND updated_at > ? ORDER BY updated_at").bind(since).all()
      : await env.DB.prepare("SELECT id, data, updated_at, deleted FROM docs WHERE col = 'tasks' AND deleted = 0 ORDER BY updated_at").all();
    return json({ now: isoMs(now), tasks: r.results.map(x => alanTask(x.id, JSON.parse(x.data), x.deleted, x.updated_at)) });
  }
  if (klic === 'GET events') {
    const from = url.searchParams.get('from') || new Date(now).toISOString().slice(0, 10);
    const to = url.searchParams.get('to') || new Date(now + 30 * 86400000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return json({ error: 'bad_range', message: 'from a to ve tvaru RRRR-MM-DD' }, 400);
    const ev = await env.DB.prepare("SELECT id, data, updated_at FROM docs WHERE col = 'events' AND deleted = 0 AND json_extract(data, '$.from') <= ? AND COALESCE(json_extract(data, '$.to'), json_extract(data, '$.from')) >= ?").bind(to, from).all();
    const ls = await env.DB.prepare("SELECT id, data, updated_at FROM docs WHERE col = 'lessons' AND deleted = 0 AND json_extract(data, '$.date') BETWEEN ? AND ?").bind(from, to).all();
    const cs = await env.DB.prepare("SELECT id, data FROM docs WHERE col = 'courses' AND deleted = 0").all();
    const courses = {}; cs.results.forEach(x => { courses[x.id] = JSON.parse(x.data); });
    const out = [];
    ev.results.forEach(x => {
      const e = JSON.parse(x.data), to2 = e.to || e.from;
      out.push({ id: x.id, title: e.title || '', kind: e.kind || 'termin', starts_at: pragueToUtc(e.from, e.start || '00:00'),
        ends_at: e.end ? pragueToUtc(e.end < (e.start || '') && to2 === e.from ? addDay(to2) : to2, e.end) : (e.start ? null : pragueToUtc(to2, '23:59')),
        all_day: !e.start, place: e.place || '', note: e.note || '', cancelled: !!e.cancelled, updated_at: isoMs(x.updated_at) });
    });
    ls.results.forEach(x => {
      const l = JSON.parse(x.data), c = courses[l.courseId];
      if (!c || c.archived) return;
      out.push({ id: 'lesson-' + x.id, title: c.name || 'Lekce', kind: 'trenink', starts_at: pragueToUtc(l.date, l.start), ends_at: l.end ? pragueToUtc(l.date, l.end) : null,
        all_day: false, place: l.place || '', note: l.note || '', cancelled: l.status === 'cancelled', updated_at: isoMs(x.updated_at) });
    });
    out.sort((p, q) => (p.starts_at < q.starts_at ? -1 : p.starts_at > q.starts_at ? 1 : 0));
    return json({ now: isoMs(now), from, to, events: out });
  }
  if (klic === 'POST tasks') {
    const key = req.headers.get('Idempotency-Key');
    const tid = key && ID_RE.test(key) ? key : newId();
    const ex = await env.DB.prepare("SELECT data, updated_at, deleted FROM docs WHERE col = 'tasks' AND id = ?").bind(tid).first();
    if (ex) return json({ duplicate: true, task: alanTask(tid, JSON.parse(ex.data), ex.deleted, ex.updated_at) }, 200);
    if (!b.title) return json({ error: 'bad_title', message: 'chybí název' }, 400);
    const due = b.due_at ? utcToPrague(b.due_at) : null;
    const st = b.status === 'done' ? 'done' : b.status === 'cancelled' ? 'cancelled' : 'new';
    const t = {
      title: b.title.trim(), desc: b.notes || '', topic: '', tags: [], assignees: b.owner_id ? [b.owner_id] : [], priority: b.priority || 2,
      due: due ? due.date : '', dueTime: due && due.time !== NO_TIME ? due.time : '', status: st, doneAt: st === 'done' ? now : null,
      project: b.project || '', eventId: b.event_id || '', checklist: [], comments: [], source: 'alan',
      createdAt: now, createdBy: acting.id, createdVia: 'alan', updatedAt: now, updatedBy: acting.id, updatedVia: 'alan'
    };
    await saveDocs(env, [{ col: 'tasks', id: tid, data: JSON.stringify(t), u: now, d: 0 }]);
    await audit(env, [{ col: 'tasks', id: tid, op: 'create', user: acting.id, via: 'alan', info: t.title }]);
    return json({ duplicate: false, task: alanTask(tid, t, 0, now) }, 201);
  }
  if (klic === 'PATCH tasks/:id') {
    const ex = await env.DB.prepare("SELECT data, updated_at, deleted FROM docs WHERE col = 'tasks' AND id = ?").bind(id).first();
    if (!ex || ex.deleted) return json({ error: 'not_found', message: 'úkol neexistuje' }, 404);
    const t = JSON.parse(ex.data);
    // konflikt: změna v Alanovi je starší než poslední změna v Boardu (při shodě vyhrává Board)
    const ca = req.headers.get('X-Changed-At');
    if (ca) {
      const cms = Date.parse(ca);
      if (isNaN(cms)) return json({ error: 'bad_changed_at', message: 'X-Changed-At musí být ISO 8601' }, 400);
      if (ex.updated_at >= cms) {
        await audit(env, [{ col: 'tasks', id, op: 'conflict', user: acting.id, via: 'alan', info: 'vyhrál Board: ' + Object.keys(b).join(',') }]);
        return json({ error: 'conflict', message: 'úkol byl v Boardu změněn později', task: alanTask(id, t, 0, ex.updated_at) }, 409);
      }
    }
    const closed = t.status === 'done' || t.status === 'cancelled';
    if (b.status === 'open' && closed && req.headers.get('X-Reopen') !== '1')
      return json({ error: 'reopen_blocked', message: 'uzavřený úkol lze znovu otevřít jen výslovně (X-Reopen: 1)', task: alanTask(id, t, 0, ex.updated_at) }, 409);
    if ('title' in b) t.title = b.title.trim();
    if ('notes' in b) t.desc = String(b.notes || '');
    if ('owner_id' in b) t.assignees = b.owner_id ? [b.owner_id].concat((t.assignees || []).filter(x => x !== b.owner_id)) : [];
    if ('due_at' in b) { const d = b.due_at ? utcToPrague(b.due_at) : null; t.due = d ? d.date : ''; t.dueTime = d && d.time !== NO_TIME ? d.time : ''; }
    if ('priority' in b) t.priority = b.priority;
    if ('project' in b) t.project = String(b.project || '');
    if ('event_id' in b) t.eventId = b.event_id || '';
    if ('status' in b) {
      if (b.status === 'done' && t.status !== 'done') {
        t.status = 'done'; t.doneAt = now;
        // dokončení opakovaného úkolu přes Alana: další výskyt založí server (stejně jako Board)
        if (t.repeat) {
          let due = nextDue(t.due, t.repeat); const today = new Date(now + 3600000).toISOString().slice(0, 10);
          while (due && due < today) due = nextDue(due, t.repeat);
          const nid = 'rep_' + now.toString(36) + Math.random().toString(36).slice(2, 7);
          const n = { title: t.title, desc: t.desc || '', topic: t.topic || '', assignees: (t.assignees || []).slice(), priority: t.priority || 2, due, dueTime: t.dueTime || '', status: 'new', repeat: t.repeat, eventId: t.eventId || '', noteId: t.noteId || '', createdAt: now, createdBy: acting.id, createdVia: 'alan', updatedAt: now, updatedBy: acting.id, updatedVia: 'alan' };
          t.repeat = '';
          await saveDocs(env, [{ col: 'tasks', id: nid, data: JSON.stringify(n), u: now, d: 0 }]);
        }
      }
      else if (b.status === 'cancelled') { t.status = 'cancelled'; t.doneAt = null; }
      else if (b.status === 'open' && closed) { t.status = 'new'; t.doneAt = null; }
    }
    t.updatedAt = now; t.updatedBy = acting.id; t.updatedVia = 'alan';
    await saveDocs(env, [{ col: 'tasks', id, data: JSON.stringify(t), u: now, d: 0 }]);
    await audit(env, [{ col: 'tasks', id, op: 'update', user: acting.id, via: 'alan', info: Object.keys(b).join(',') }]);
    return json({ task: alanTask(id, t, 0, now) });
  }
  return json({ error: 'forbidden', message: 'zakázáno' }, 403);
}
function addDay(d) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); }

/* ---------------- 1.8: přílohy úkolů (R2) a RSS „Nejvíc hoří“ ---------------- */
const FILE_MAX = 25 * 1024 * 1024, RSS_N = 5, FID = /^[A-Za-z0-9_-]{1,64}$/;
async function ext(req, env, c, p, m, url) {
  if (p.startsWith('/rss/') && m === 'GET') return rssFeed(env, p.slice(5).replace(/\.xml$/, ''));
  if (p === '/api/backups' || p.startsWith('/api/backups/')) return backups(req, env, c, p, m);
  if (p.startsWith('/api/push/')) return push(req, env, c, p, m);
  if (p !== '/api/rss' && !p.startsWith('/api/files/')) return null;
  const me = await session(req, env);
  if (p === '/api/rss') {
    if (!isMgr(me)) fail(403, 'forbidden', 'Jen pro správce');
    let t = await kvGet(env, 'rss_token');
    if (m === 'POST') {
      const b = await body(req);
      if (!t || b.renew) { t = hex(crypto.getRandomValues(new Uint8Array(16))); await kvSet(env, 'rss_token', t); }
      if (/^https:\/\/[^\s"<>]{4,200}$/.test(b.board || '')) await kvSet(env, 'rss_board', b.board);
    }
    return json({ token: t || null }, 200, c);
  }
  if (!env.FILES) fail(503, 'no_storage', 'Úložiště souborů není zapnuté');
  const [tid, fid] = p.slice(11).split('/');
  if (!FID.test(tid || '') || (fid !== undefined && !FID.test(fid))) fail(404, 'not_found', 'Nenalezeno');
  const row = await env.DB.prepare("SELECT data FROM docs WHERE col = 'tasks' AND id = ? AND deleted = 0").bind(tid).first();
  if (!row && !(m === 'DELETE' && !fid)) fail(404, 'not_found', 'Úkol neexistuje');
  const key = 't/' + tid + '/' + fid;
  if (m === 'GET' && fid) {
    const o = await env.FILES.get(key);
    if (!o) fail(404, 'not_found', 'Soubor nenalezen');
    const h = new Headers(c); o.writeHttpMetadata(h);
    h.set('Cache-Control', 'private, max-age=3600'); h.set('Access-Control-Expose-Headers', 'Content-Type, Content-Disposition');
    // od 2.4: příloha se nikdy nespustí jako stránka nebo skript (nahrát může kdokoli z týmu cokoli)
    h.set('X-Content-Type-Options', 'nosniff'); h.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'");
    return new Response(o.body, { headers: h });
  }
  if (me.access === 'guest') fail(403, 'read_only', 'Návštěvník může Board jen prohlížet');
  if (m === 'PUT' && fid) {
    const len = Number(req.headers.get('Content-Length') || 0);
    if (!len || len > FILE_MAX) fail(413, 'too_big', 'Soubor může mít nejvýš 25 MB');
    const name = String(url.searchParams.get('name') || 'soubor').replace(/[\r\n"\\]/g, '').slice(0, 200);
    await env.FILES.put(key, req.body, { httpMetadata: { contentType: req.headers.get('Content-Type') || 'application/octet-stream', contentDisposition: "inline; filename*=UTF-8''" + encodeURIComponent(name) }, customMetadata: { by: me.id } });
    return json({ ok: true, size: len }, 200, c);
  }
  if (m === 'DELETE' && fid) {
    if (me.access === 'member') { const o = await env.FILES.head(key); if (o && o.customMetadata && o.customMetadata.by !== me.id) fail(403, 'no_delete', 'Smazat můžete jen vlastní přílohu'); }
    await env.FILES.delete(key);
    return json({ ok: true }, 200, c);
  }
  if (m === 'DELETE' && !fid) {
    if (me.access === 'member' && row) { const a = JSON.parse(row.data).assignees || []; if (!(a.length === 1 && a[0] === me.id)) fail(403, 'no_delete', 'Smazat můžete jen úkol přidělený výhradně vám'); }
    const l = await env.FILES.list({ prefix: 't/' + tid + '/' });
    if (l.objects.length) await env.FILES.delete(l.objects.map(o => o.key));
    return json({ ok: true, n: l.objects.length }, 200, c);
  }
  fail(405, 'method', 'Nepodporovaná metoda');
}
// skóre „hoří“: termín (po termínu nejvíc) + priorita; bez termínu podle stáří úkolu
function heat(t, today, now) {
  const pr = t.priority === 0 ? 0 : [0, 1, 2, 3][t.priority] || 2;
  let u;
  if (t.due) {
    const d = Math.round((Date.parse(today) - Date.parse(t.due)) / 864e5);
    u = d > 0 ? 60 + Math.min(d, 30) * 2 : d === 0 ? 50 : d === -1 ? 40 : d >= -3 ? 30 : d >= -7 ? 20 : d >= -14 ? 10 : 3;
  } else u = Math.min(20, Math.floor((now - (t.createdAt || now)) / 6048e5) * 2);
  return u + pr * 15;
}
const xe = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// od 2.2: kanál jde přizpůsobit v Nastavení Boardu (settings.rss) – stejná pravidla jako náhled v klientu
const RSS_DEF = { n: 5, who: '', hz: 0, noDue: true, noPrio: true, kinds: true, tag: true, f: { prio: true, due: true, who: true, topic: true, subs: true, desc: false, alert: false }, title: '' };
function rssCfg(st) {
  const c = JSON.parse(JSON.stringify(RSS_DEF)), x = (st && st.rss) || {};
  Object.keys(x).forEach(k => { if (k === 'f') Object.keys(x.f || {}).forEach(j => { c.f[j] = !!x.f[j]; }); else c[k] = x[k]; });
  c.n = [3, 5, 10, 15, 20].includes(+c.n) ? +c.n : 5; c.hz = [0, 3, 7, 14].includes(+c.hz) ? +c.hz : 0;
  return c;
}
async function rssFeed(env, tok) {
  const t = await kvGet(env, 'rss_token');
  if (!t || !safeEq(tok, t)) return new Response('Not found', { status: 404 });
  const board = (await kvGet(env, 'rss_board')) || 'https://hejhaledu.github.io/artimo-board/';
  const now = Date.now(), today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(now));
  const st = await env.DB.prepare("SELECT data FROM docs WHERE col = 'settings' AND id = 'main' AND deleted = 0").first();
  let sd = {}; try { sd = st ? JSON.parse(st.data) : {}; } catch (e) { }
  const c = rssCfg(sd), N = c.n;
  const names = {};
  (await env.DB.prepare('SELECT id, name FROM staff').all()).results.forEach(s => { names[s.id] = s.name; });
  const dd0 = due => Math.round((Date.parse(due) - Date.parse(today)) / 864e5);
  const pick = d => {
    if (d.status === 'done' || d.status === 'cancelled') return false;
    if (c.who && !(d.assignees || []).includes(c.who)) return false;
    if (!c.noDue && !d.due) return false;
    if (!c.noPrio && !d.priority && !(d.ext || d.idea)) return false;
    if (!c.kinds && (d.ext || d.idea)) return false;
    if (c.hz && (!d.due || dd0(d.due) > c.hz)) return false;
    return true;
  };
  const all = (await env.DB.prepare("SELECT id, data, updated_at FROM docs WHERE col = 'tasks' AND deleted = 0").all()).results
    .map(r => ({ id: r.id, u: r.updated_at, d: JSON.parse(r.data) })).filter(x => pick(x.d));
  all.forEach(x => { x.s = heat(x.d, today, now); });
  all.sort((a, b) => b.s - a.s || String(a.d.due || '9').localeCompare(String(b.d.due || '9')) || (a.d.createdAt || 0) - (b.d.createdAt || 0));
  const late = all.filter(x => x.d.due && x.d.due < today).length;
  const fd = s => { const [y, mo, d] = s.split('-'); return +d + '. ' + +mo + '. ' + y; };
  const items = all.slice(0, N).map(x => {
    const d = x.d, dd = d.due ? -dd0(d.due) : null;
    const tag = !c.tag || dd == null ? '' : dd > 0 ? '+' + dd + ' d · ' : dd === 0 ? 'Dnes · ' : dd === -1 ? 'Zítra · ' : '';
    const sub = d.subtasks || [], al = d.alerts || [];
    const desc = [c.f.prio ? 'Priorita: ' + (!d.priority ? 'bez' : ['', 'nízká', 'střední', 'vysoká'][d.priority] || 'střední') : '', d.ext ? 'Vnější' : '', d.idea ? 'Myšlenka' : '',
      c.f.due ? (d.due ? 'Termín: ' + fd(d.due) + (d.dueTime ? ' ' + d.dueTime : '') + (dd > 0 ? ' (' + dd + ' ' + (dd === 1 ? 'den' : dd < 5 ? 'dny' : 'dní') + ' po termínu)' : '') : 'Bez termínu') : '',
      c.f.who ? 'Kdo: ' + ((d.assignees || []).map(a => names[a] || '?').join(', ') || 'nepřiděleno') : '',
      c.f.topic && d.topic ? 'Téma: ' + d.topic : '', c.f.subs && sub.length ? 'Podúkoly: ' + sub.filter(s => s.d).length + '/' + sub.length : '',
      c.f.alert && al.length ? 'Alert: ' + al.map(a => (names[a.by] || '?') + ' → ' + (names[a.to] || '?')).join(', ') : '',
      c.f.desc && d.desc ? String(d.desc).replace(/\s+/g, ' ').slice(0, 300) : ''].filter(Boolean).join(' · ');
    return '<item><title>' + xe(tag + d.title) + '</title><link>' + xe(board + '#ukol=' + x.id) + '</link><guid isPermaLink="false">artimo-board-' + xe(x.id) + '</guid><pubDate>' + new Date(x.u).toUTCString() + '</pubDate><description>' + xe(desc) + '</description></item>';
  });
  const title = String(c.title || '').trim().slice(0, 80) || 'Artimo Board – nejvíc hoří';
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>' + xe(title) + '</title><link>' + xe(board) + '</link>' +
    '<description>' + xe('Top ' + N + ' úkolů ' + (c.who ? (names[c.who] || '?') : 'týmu') + ' podle termínu a priority · vybraných ' + all.length + ', po termínu ' + late) + '</description><language>cs</language><ttl>30</ttl><lastBuildDate>' + new Date(now).toUTCString() + '</lastBuildDate>' + items.join('') + '</channel></rss>';
  return new Response(xml, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
}

/* ---------------- 2.0: noční záloha databáze do R2 ---------------- */
const BK_KEEP = 7, BK_RE = /^\d{4}-\d{2}-\d{2}$/;
// záloha ve stejném formátu jako „Stáhnout zálohu“ v Boardu (jde obnovit přes Import z JSON);
// data se skládají z uloženého JSON bez parsování (limit procesoru)
async function nightly(env) {
  if (!env.FILES || !env.DB) return null;
  await ensureSchema(env);
  const now = Date.now(), day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(now));
  const docs = (await env.DB.prepare('SELECT col, id, data FROM docs WHERE deleted = 0 ORDER BY col, id').all()).results;
  const staff = (await env.DB.prepare('SELECT * FROM staff').all()).results.map(pub);
  const by = {}, cnt = {};
  COLS.forEach(k => { by[k] = []; cnt[k] = 0; });
  let settings = '{}';
  docs.forEach(r => {
    if (r.col === 'settings') { if (r.id === 'main') settings = r.data; return; }
    if (!by[r.col]) return;
    const d = String(r.data);
    by[r.col].push('{"id":' + JSON.stringify(r.id) + (d.length > 2 ? ',' + d.slice(1) : '}'));
    cnt[r.col]++;
  });
  const iso = new Date(now).toISOString();
  let out = '{"app":"ArtimoBoard","schema":"artimo-board","version":"server ' + VERSION + '","verze":"server ' + VERSION + '","exportedAt":"' + iso + '","vytvoreno":"' + iso + '","exportedBy":"Noční záloha serveru","settings":' + settings + ',"members":' + JSON.stringify(staff);
  COLS.forEach(k => { if (k !== 'settings') out += ',"' + k + '":[' + by[k].join(',') + ']'; });
  out += '}';
  const key = 'backup/' + day + '.json';
  await env.FILES.put(key, out, { httpMetadata: { contentType: 'application/json; charset=utf-8' }, customMetadata: { counts: JSON.stringify(cnt) } });
  const l = await env.FILES.list({ prefix: 'backup/' });
  const old = l.objects.map(o => o.key).filter(k => BK_RE.test(k.slice(7, -5))).sort().slice(0, -BK_KEEP);
  if (old.length) await env.FILES.delete(old);
  const info = { at: now, day, size: out.length, counts: cnt };
  try { info.cleanup = await maintenance(env, now); } catch (e) { info.cleanupErr = String((e && e.message) || e); }
  await kvSet(env, 'backup_last', info);
  return info;
}
// od 2.4: noční úklid – prošlá přihlášení (dřív se mazala jen při přihlášení někoho jiného), záznamy zařízení bez přihlášení,
// staré neúspěšné pokusy o přihlášení a upozornění, která opakovaně selhávají
async function maintenance(env, now) {
  const r = await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM sess_info WHERE token_hash NOT IN (SELECT token_hash FROM sessions)'),
    env.DB.prepare('DELETE FROM login_fail WHERE first_at < ?').bind(now - 86400000),
    env.DB.prepare('DELETE FROM push_subs WHERE fails >= 20')]);
  return { sessions: r[0].meta.changes, devices: r[1].meta.changes, loginFail: r[2].meta.changes, push: r[3].meta.changes };
}
async function backups(req, env, c, p, m) {
  const me = await session(req, env);
  if (me.access !== 'admin') fail(403, 'forbidden', 'Zálohy na serveru jsou jen pro administrátora');
  if (!env.FILES) fail(503, 'no_storage', 'Úložiště R2 není zapnuté');
  if (p === '/api/backups' && m === 'GET') {
    const l = await env.FILES.list({ prefix: 'backup/', include: ['customMetadata'] });
    const items = l.objects.filter(o => BK_RE.test(o.key.slice(7, -5))).map(o => {
      let counts = null; try { counts = JSON.parse((o.customMetadata || {}).counts || 'null'); } catch (e) { }
      return { day: o.key.slice(7, -5), size: o.size, at: o.uploaded ? new Date(o.uploaded).getTime() : null, counts };
    }).sort((a, b) => b.day.localeCompare(a.day));
    return json({ items, last: await kvGet(env, 'backup_last'), err: await kvGet(env, 'backup_err'), keep: BK_KEEP }, 200, c);
  }
  if (p === '/api/backups' && m === 'POST') return json({ ok: true, info: await nightly(env) }, 200, c);
  const day = p.slice(13);
  if (m === 'GET' && BK_RE.test(day)) {
    const o = await env.FILES.get('backup/' + day + '.json');
    if (!o) fail(404, 'not_found', 'Záloha nenalezena');
    const h = new Headers(c);
    h.set('Content-Type', 'application/json; charset=utf-8'); h.set('Content-Disposition', 'attachment; filename="artimo-board_server_' + day + '.json"'); h.set('Cache-Control', 'no-store');
    return new Response(o.body, { headers: h });
  }
  fail(404, 'not_found', 'Nenalezeno');
}

/* ---------------- 2.3: osobní nastavení (synchronizované) a správa lidí ---------------- */
const SCHEMES = ['blue', 'black', 'green', 'purple', 'beige'];
const HM = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v || '');
function cleanPrefs(x, old) {
  const o = Object.assign({}, old || {});
  x = x && typeof x === 'object' ? x : {};
  if ('qa' in x) { if (!Array.isArray(x.qa) || x.qa.length > 5 || !x.qa.every(q => typeof q === 'string' && /^[a-z0-9_-]{1,24}$/.test(q))) fail(400, 'bad_qa', 'Neplatné rychlé akce'); o.qa = x.qa; }
  if ('scheme' in x) { if (!SCHEMES.includes(x.scheme)) fail(400, 'bad_scheme', 'Neznámé barevné schéma'); o.scheme = x.scheme; }
  if ('look' in x) { if (!['dark', 'light', 'auto'].includes(x.look)) fail(400, 'bad_look', 'Neznámý vzhled'); o.look = x.look; }
  if ('push' in x) { const q = x.push || {}; o.push = { alert: q.alert !== false, assign: q.assign !== false }; }
  if ('quiet' in x) { const q = x.quiet || {}; if (!HM(q.from) || !HM(q.to)) fail(400, 'bad_quiet', 'Neplatný noční klid'); o.quiet = { on: !!q.on, from: q.from, to: q.to }; }
  return o;
}
async function prefsGet(env, uid) {
  const r = await env.DB.prepare('SELECT data, updated_at FROM user_prefs WHERE user_id = ?').bind(uid).first();
  return { prefs: r ? JSON.parse(r.data) : {}, u: r ? r.updated_at : 0 };
}
async function prefsPut(env, uid, x) {
  const cur = await prefsGet(env, uid), o = cleanPrefs(x, cur.prefs), now = Math.max(Date.now(), cur.u + 1), txt = JSON.stringify(o);
  if (txt.length > 4000) fail(400, 'too_big', 'Osobní nastavení je příliš velké');
  await env.DB.prepare('INSERT INTO user_prefs (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').bind(uid, txt, now).run();
  return { prefs: o, u: now };
}
async function people(env, me) {
  const now = Date.now();
  const [st, ss, ps, pr, au, la] = await env.DB.batch([
    env.DB.prepare('SELECT id FROM staff'),
    env.DB.prepare('SELECT s.token_hash, s.user_id, s.created_at, s.expires_at, si.ua, si.last_seen FROM sessions s LEFT JOIN sess_info si ON si.token_hash = s.token_hash WHERE s.expires_at > ?').bind(now),
    env.DB.prepare('SELECT user_id, ua, prefs, created_at, last_ok, fails FROM push_subs'),
    env.DB.prepare('SELECT user_id, data, updated_at FROM user_prefs'),
    env.DB.prepare('SELECT user_id, COUNT(*) AS n FROM audit WHERE at > ? GROUP BY user_id').bind(now - 7 * 864e5),
    env.DB.prepare('SELECT user_id, MAX(at) AS last FROM audit GROUP BY user_id')]);
  const out = {};
  st.results.forEach(r => { out[r.id] = { sessions: [], push: [], prefs: {}, changes7: 0, lastChange: null, lastSeen: null }; });
  la.results.forEach(r => { if (out[r.user_id]) out[r.user_id].lastChange = r.last; });
  ps.results.forEach(r => {
    const o = out[r.user_id]; if (!o) return;
    let p = {}; try { p = JSON.parse(r.prefs || '{}'); } catch (e) { }
    o.push.push({ sid: p.sid || '', ua: r.ua || '', created_at: r.created_at, last_ok: r.last_ok, fails: r.fails || 0 });
  });
  ss.results.forEach(r => {
    const o = out[r.user_id]; if (!o) return;
    const sid = r.token_hash.slice(0, 16);
    o.sessions.push({ sid, ua: r.ua || '', created_at: r.created_at, last_seen: r.last_seen || null, current: r.token_hash === me._th, push: o.push.some(x => x.sid === sid) });
    if (r.last_seen && (!o.lastSeen || r.last_seen > o.lastSeen)) o.lastSeen = r.last_seen;
  });
  pr.results.forEach(r => { if (out[r.user_id]) try { out[r.user_id].prefs = JSON.parse(r.data); } catch (e) { } });
  au.results.forEach(r => { if (out[r.user_id]) out[r.user_id].changes7 = r.n; });
  Object.values(out).forEach(o => o.sessions.sort((a, b) => (b.last_seen || b.created_at) - (a.last_seen || a.created_at)));
  return { now, people: out };
}
function inQuiet(q, now) {
  if (!q || !q.on || !HM(q.from) || !HM(q.to) || q.from === q.to) return false;
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(now));
  return q.from < q.to ? (t >= q.from && t < q.to) : (t >= q.from || t < q.to);
}

/* ---------------- 2.2: notifikace (Web Push, VAPID + aes128gcm) ---------------- */
const PUSH_SUB = 'https://hejhaledu.github.io/artimo-board/';
const b64u = buf => { let s = '', a = new Uint8Array(buf); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const ub64 = str => { str = String(str).replace(/-/g, '+').replace(/_/g, '/'); while (str.length % 4) str += '='; const b = atob(str), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
const cat = (...parts) => { const n = parts.reduce((s, p) => s + p.length, 0), o = new Uint8Array(n); let i = 0; parts.forEach(p => { o.set(p, i); i += p.length; }); return o; };
const TE = new TextEncoder();
let vapid = null;
async function vapidKeys(env) {
  if (vapid) return vapid;
  const jwk = JSON.parse(env.VAPID_JWK);
  const priv = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  vapid = { priv, pub: b64u(cat(new Uint8Array([4]), ub64(jwk.x), ub64(jwk.y))) };
  return vapid;
}
async function vapidAuth(env, endpoint) {
  const k = await vapidKeys(env), aud = new URL(endpoint).origin;
  const h = b64u(TE.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), pl = b64u(TE.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: PUSH_SUB })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.priv, TE.encode(h + '.' + pl));
  return 'vapid t=' + h + '.' + pl + '.' + b64u(sig) + ', k=' + k.pub;
}
async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8));
}
// RFC 8291: obsah zašifrovaný pro konkrétní zařízení
async function pushEncrypt(sub, text) {
  const ua = ub64(sub.p256dh), auth = ub64(sub.auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(TE.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, TE.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, TE.encode('Content-Encoding: nonce\0'), 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, cat(TE.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([65]), asPub, ct);
}
async function pushOne(env, sub, msg) {
  const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: await vapidAuth(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' }, body: await pushEncrypt(sub, JSON.stringify(msg)) });
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE id = ?').bind(sub.id).run();
  else if (r.ok) await env.DB.prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?').bind(Date.now(), sub.id).run();
  else await env.DB.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').bind(sub.id).run();
  return r.status;
}
function pushEvents(rows, cur, me) {
  const ev = [];
  rows.filter(r => r.col === 'tasks').forEach(r => {
    let a = {}, b = {};
    try { a = JSON.parse(r.data); } catch (e) { return; }
    const old = cur[r.col + '/' + r.id];
    try { if (old && !old.deleted) b = JSON.parse(old.data); } catch (e) { }
    if (r.d || a.status === 'done' || a.status === 'cancelled') return;
    const had = new Set((b.alerts || []).map(x => x.id));
    (a.alerts || []).forEach(x => { if (!had.has(x.id) && x.to && x.to !== me.id) ev.push({ to: x.to, kind: 'alert', title: '🔔 Alert od ' + me.name, body: a.title + (x.msg ? ' – „' + x.msg + '“' : ''), url: '#ukol=' + r.id, tag: 'alert-' + r.id }); });
    const was = new Set(b.assignees || []);
    (a.assignees || []).forEach(u => { if (!was.has(u) && u !== me.id) ev.push({ to: u, kind: 'assign', title: 'Nový úkol pro tebe', body: a.title + ' · od ' + me.name + (a.due ? ' · termín ' + a.due.split('-').reverse().map(Number).slice(0, 2).join('. ') + '.' : ''), url: '#ukol=' + r.id, tag: 'task-' + r.id }); });
  });
  return ev.slice(0, 50);
}
async function pushSend(env, ev) {
  await ensureSchema(env);
  const users = Array.from(new Set(ev.map(e => e.to)));
  const qm = users.map(() => '?').join(',');
  const subs = (await env.DB.prepare('SELECT * FROM push_subs WHERE user_id IN (' + qm + ')').bind(...users).all()).results;
  const up = {}; (await env.DB.prepare('SELECT user_id, data FROM user_prefs WHERE user_id IN (' + qm + ')').bind(...users).all()).results.forEach(r => { try { up[r.user_id] = JSON.parse(r.data); } catch (x) { } });
  const now = Date.now(), jobs = [];
  ev.forEach(e => subs.filter(s => s.user_id === e.to).forEach(s => {
    let pr = {}; try { pr = JSON.parse(s.prefs || '{}'); } catch (x) { }
    const u = up[e.to] || {};
    // od 2.3: druhy upozornění a noční klid jsou v osobním nastavení (platí pro všechna zařízení)
    if ((u.push ? u.push[e.kind] : pr[e.kind]) === false) return;
    if (inQuiet(u.quiet, now)) return;
    jobs.push(pushOne(env, s, { title: e.title, body: e.body, url: e.url, tag: e.tag }).catch(() => 0));
  }));
  return Promise.all(jobs);
}
async function push(req, env, c, p, m) {
  const me = await session(req, env);
  if (!env.VAPID_JWK) fail(503, 'no_push', 'Notifikace nejsou na serveru zapnuté');
  if (p === '/api/push/key' && m === 'GET') return json({ key: (await vapidKeys(env)).pub }, 200, c);
  if (p === '/api/push/sub' && m === 'POST') {
    const b = await body(req), sb = b.sub || {}, k = sb.keys || {};
    if (!/^https:\/\/[^\s]{10,800}$/.test(sb.endpoint || '') || !/^[A-Za-z0-9_-]{60,120}$/.test(k.p256dh || '') || !/^[A-Za-z0-9_-]{16,40}$/.test(k.auth || '')) fail(400, 'bad_sub', 'Neplatné přihlášení k notifikacím');
    const id = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', TE.encode(sb.endpoint)))).slice(0, 32);
    const prefs = JSON.stringify({ alert: !b.prefs || b.prefs.alert !== false, assign: !b.prefs || b.prefs.assign !== false, sid: me._th.slice(0, 16) });
    await env.DB.prepare('INSERT INTO push_subs (id, user_id, endpoint, p256dh, auth, prefs, ua, created_at, fails) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, prefs = excluded.prefs, ua = excluded.ua, fails = 0')
      .bind(id, me.id, sb.endpoint, k.p256dh, k.auth, prefs, String(req.headers.get('User-Agent') || '').slice(0, 200), Date.now()).run();
    return json({ ok: true, id }, 200, c);
  }
  if (p === '/api/push/unsub' && m === 'POST') {
    const b = await body(req);
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').bind(String(b.endpoint || ''), me.id).run();
    return json({ ok: true }, 200, c);
  }
  if (p === '/api/push/test' && m === 'POST') {
    const subs = (await env.DB.prepare('SELECT * FROM push_subs WHERE user_id = ?').bind(me.id).all()).results;
    const st = await Promise.all(subs.map(s => pushOne(env, s, { title: 'Artimo Board', body: 'Zkušební upozornění – notifikace na tomto zařízení fungují.', url: '#prehled', tag: 'test' }).catch(e => String(e.message || e))));
    return json({ sent: subs.length, status: st }, 200, c);
  }
  fail(404, 'not_found', 'Nenalezeno');
}
