/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 本地账号系统（auth.js）
 * ============================================================
 * 定位：纯前端、零后端、可离线。密码用 WebCrypto PBKDF2-SHA256 加盐散列后存
 *      localStorage，明文/散列都不出本机。
 *
 * 为什么不是"随便存个名字"：NPC 的记忆、三维关系值、成绩都必须**归属到账号**，
 * 否则"记忆式互动"无从谈起（换个人玩，她不该记得你上次怎么失手的）。
 *
 * 注意：这是单机账号，不是服务端账号——清浏览器数据即丢失，也不能跨设备。
 *      需要跨设备时把 storage() 换成云端 KV 即可（接口保持一致）。
 */

const KEY_USERS = 'bn_users_v1';
const KEY_SESSION = 'bn_session_v1';
const PBKDF2_ITER = 120000;

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (e) {
    return fallback;
  }
}
function writeJSON(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (e) { return false; }
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomSalt() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return toHex(b);
}

/** PBKDF2-SHA256 派生 32 字节密钥 */
async function derive(password, saltHex) {
  const enc = new TextEncoder();
  const salt = new Uint8Array(saltHex.match(/.{1,2}/g).map((h) => parseInt(h, 16)));
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' },
    baseKey,
    256
  );
  return toHex(bits);
}

function users() { return readJSON(KEY_USERS, {}); }

export function listUsers() {
  return Object.keys(users()).sort();
}

/** 注册：用户名 3~16 字符（中文/字母/数字/下划线），密码≥6 位 */
export async function register(username, password) {
  const name = String(username || '').trim();
  if (!/^[\w\u4e00-\u9fa5]{3,16}$/.test(name)) return { ok: false, error: '用户名需 3~16 位字母/数字/下划线/中文' };
  if (String(password || '').length < 6) return { ok: false, error: '密码至少 6 位' };
  const db = users();
  if (db[name]) return { ok: false, error: '该用户名已存在' };
  const salt = randomSalt();
  const hash = await derive(password, salt);
  // ns = 存档命名空间。固定在创建时生成，之后改用户名也不丢记忆（游客转正靠它）。
  db[name] = { salt, hash, iter: PBKDF2_ITER, created: Date.now(), guest: false, ns: name };
  if (!writeJSON(KEY_USERS, db)) return { ok: false, error: '浏览器存储不可用（隐私模式？）' };
  writeJSON(KEY_SESSION, { name, at: Date.now() });
  return { ok: true, name };
}

export async function login(username, password) {
  const name = String(username || '').trim();
  const db = users();
  const rec = db[name];
  if (!rec) return { ok: false, error: '用户不存在' };
  const hash = await derive(password, rec.salt);
  if (hash !== rec.hash) return { ok: false, error: '密码不正确' };
  writeJSON(KEY_SESSION, { name, at: Date.now() });
  return { ok: true, name };
}

export function logout() {
  localStorage.removeItem(KEY_SESSION);
}

export function currentUser() {
  const s = readJSON(KEY_SESSION, null);
  if (!s || !s.name) return null;
  return users()[s.name] ? s.name : null;   // 用户被删则视为登出
}

export function isGuest() {
  const s = readJSON(KEY_SESSION, null);
  if (!s || !s.name) return false;
  if (s.guest) return true;
  const rec = users()[s.name];
  return !!(rec && rec.guest);
}

/**
 * 游客账号自动分配（本轮需求）：
 * 首次打开直接给玩家一个「游客_XXXX」真实账号——随机生成、自动登录、
 * 记忆与成绩**正常存档**（之前"游客不存档"会让 NPC 失忆，与记忆式互动冲突）。
 * 想转正时用 upgradeGuest() 改名改密码，存档 ns 不变，她的记忆带得走。
 */
export async function ensureGuestAccount() {
  const cur = currentUser();
  if (cur) return { ok: true, name: cur, guest: isGuest(), reused: true };
  const db = users();
  let name = '';
  do {
    const n = new Uint16Array(1);
    crypto.getRandomValues(n);
    name = '游客_' + (1000 + (n[0] % 9000));
  } while (db[name]);
  const salt = randomSalt();
  const randBytes = new Uint8Array(12);
  crypto.getRandomValues(randBytes);
  const randPass = toHex(randBytes);
  const hash = await derive(randPass, salt);
  db[name] = { salt, hash, iter: PBKDF2_ITER, created: Date.now(), guest: true, ns: name };
  if (!writeJSON(KEY_USERS, db)) return { ok: false, error: '浏览器存储不可用' };
  writeJSON(KEY_SESSION, { name, at: Date.now(), guest: true });
  return { ok: true, name, guest: true, reused: false };
}

/** 游客转正：改用户名+密码，ns 不变（记忆/成绩原样保留） */
export async function upgradeGuest(newName, newPass) {
  const cur = currentUser();
  if (!cur) return { ok: false, error: '当前没有登录账号' };
  if (!isGuest()) return { ok: false, error: '当前账号不是游客，无需转正' };
  const name = String(newName || '').trim();
  if (!/^[\w\u4e00-\u9fa5]{3,16}$/.test(name)) return { ok: false, error: '用户名需 3~16 位字母/数字/下划线/中文' };
  if (String(newPass || '').length < 6) return { ok: false, error: '密码至少 6 位' };
  const db = users();
  if (db[name]) return { ok: false, error: '该用户名已存在' };
  const rec = db[cur];
  const salt = randomSalt();
  const hash = await derive(newPass, salt);
  db[name] = { salt, hash, iter: PBKDF2_ITER, created: rec.created, guest: false, ns: rec.ns || cur };
  delete db[cur];
  if (!writeJSON(KEY_USERS, db)) return { ok: false, error: '浏览器存储不可用' };
  writeJSON(KEY_SESSION, { name, at: Date.now() });
  return { ok: true, name };
}

/** 兼容旧入口：游客进入 = 自动分配游客账号 */
export function enterGuest() {
  return ensureGuestAccount();
}

/**
 * 当前账号的命名空间存储。所有 NPC 记忆 / 成绩 / 设置都经由它读写，
 * 保证"换账号 = 换一个人的记忆"。
 * ns 取自账号创建时的 rec.ns：游客转正改名后 ns 不变，记忆无缝继承。
 */
export function storage() {
  const name = currentUser();
  const rec = name ? users()[name] : null;
  const nsName = (rec && rec.ns) || name || 'anon';
  const ns = 'bn_u_' + nsName + '_';
  const readonly = !name;   // 只有完全没登录（理论上 boot 后不会发生）才不写盘
  return {
    ns,
    get(key, fallback = null) {
      if (readonly) return fallback;
      return readJSON(ns + key, fallback);
    },
    set(key, value) {
      if (readonly) return false;
      return writeJSON(ns + key, value);
    },
    del(key) {
      if (readonly) return;
      localStorage.removeItem(ns + key);
    },
  };
}

/** 清空当前账号的全部数据（NPC 记忆一起清） */
export function wipeCurrentUserData() {
  const name = currentUser();
  if (!name) return false;
  const rec = users()[name];
  const ns = 'bn_u_' + ((rec && rec.ns) || name) + '_';
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(ns)) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
  return true;
}
