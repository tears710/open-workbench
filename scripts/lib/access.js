'use strict';
/*
 * Open Workbench · 远端访问控制（serve.js 专用）
 *
 * 设备是长期身份，会话是短期凭证：
 *   - ow_access_dev  设备 Cookie（随机令牌，服务端只存 sha256）；同一浏览器跨重启保持设备身份
 *   - ow_access_sess 会话 Cookie（仅内存，12h）；每个请求校验设备、IP 与过期时间
 *   - devices[].trustedUntil 到期前，可用设备 Cookie 免密换会话；注销/kick 即撤销
 *
 * 本机回环首次登录自动获得写权限；远端设备默认只读，写权限只能由已有写权限的设备或 CLI 授予。
 * 文件 ~/.open-workbench/access.json（0600）只存令牌摘要与设备元数据，不存会话明文。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SESSION_COOKIE = 'ow_access_sess';
const DEVICE_COOKIE = 'ow_access_dev';
const LOGIN_NONCE_COOKIE = 'ow_login_nonce';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DEFAULT_SESSION_HOURS = 12;
const DEFAULT_TRUST_DAYS = 30;
const MAX_TRUST_DAYS = 365;
const SAVE_DELAY_MS = 30000;

function nowIso(ms) { return new Date(ms == null ? Date.now() : ms).toISOString(); }
function randomToken(bytes) { return crypto.randomBytes(bytes || 32).toString('hex'); }
function sha256Text(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function hashPass(pass, salt) {
  return crypto.scryptSync(String(pass), String(salt), 32).toString('hex');
}
function passwordOk(pass, salt, passHash) {
  if (!salt || !passHash) return false;
  const got = Buffer.from(hashPass(pass, salt), 'hex');
  const want = Buffer.from(String(passHash), 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function passwordProblem(pass) {
  const s = String(pass || '');
  if (s.length < 10) return '口令至少 10 位';
  if (s.length > 256) return '口令过长';
  if (/[\0\r\n]/.test(s)) return '口令不能包含控制字符';
  return '';
}
function hexEqual(a, b) {
  const aa = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return aa.length === bb.length && aa.length > 0 && crypto.timingSafeEqual(aa, bb);
}
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(function (kv) {
    const i = kv.indexOf('=');
    if (i < 0) return;
    const k = kv.slice(0, i).trim();
    const v = kv.slice(i + 1).trim();
    if (k) out[k] = v;
  });
  return out;
}
function serializeCookie(name, value, opts) {
  const o = opts || {};
  const parts = [name + '=' + String(value), 'Path=' + (o.path || '/'), 'HttpOnly', 'SameSite=' + (o.sameSite || 'Lax')];
  if (o.maxAge != null) parts.push('Max-Age=' + Math.max(0, Math.floor(o.maxAge)));
  if (o.expires) parts.push('Expires=' + new Date(o.expires).toUTCString());
  return parts.join('; ');
}
function clearCookie(name) { return serializeCookie(name, '', { maxAge: 0 }); }
function normIp(ip) { return String(ip || '').replace(/^::ffff:/i, ''); }
function isLoopback(ip) {
  const s = normIp(ip);
  return s === '::1' || s === 'localhost' || /^127\./.test(s);
}
function deviceLabel(ua) {
  const s = String(ua || '');
  if (!s) return '未知设备';
  if (/^curl\//i.test(s) || /^wget\//i.test(s)) return '命令行客户端';
  let browser = '浏览器';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Safari\//i.test(s)) browser = 'Safari';
  let osName = '';
  if (/iPhone/i.test(s)) osName = 'iPhone';
  else if (/iPad/i.test(s)) osName = 'iPad';
  else if (/Android/i.test(s)) osName = 'Android';
  else if (/Macintosh|Mac OS X/i.test(s)) osName = 'macOS';
  else if (/Windows/i.test(s)) osName = 'Windows';
  else if (/Linux/i.test(s)) osName = 'Linux';
  return browser + (osName ? ' · ' + osName : '');
}
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function atomicJson(fp, obj) {
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, fp);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 忽略 */ }
}
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\0\r\n]/g, ' ').trim().slice(0, max);
}
function validDate(v) {
  if (!v) return '';
  const n = Date.parse(v);
  return Number.isFinite(n) ? new Date(n).toISOString() : '';
}
function normalizeDevice(id, raw) {
  if (!/^d_[0-9a-f]{8}$/.test(id) || !raw || !/^[0-9a-f]{64}$/.test(String(raw.tokenHash || ''))) return null;
  return {
    id: id,
    tokenHash: String(raw.tokenHash),
    name: cleanText(raw.name, 64) || '设备',
    createdAt: validDate(raw.createdAt) || nowIso(),
    lastSeenAt: validDate(raw.lastSeenAt) || '',
    lastIp: cleanText(raw.lastIp, 64),
    lastUserAgent: cleanText(raw.lastUserAgent, 320),
    trustedUntil: validDate(raw.trustedUntil),
    write: raw.write === true
  };
}

function createStore(opts) {
  const o = opts || {};
  const fp = o.fp;
  if (!fp) throw new Error('access store 缺少文件路径');
  const sessionTtlMs = Math.max(60 * 1000, Number(o.sessionTtlMs) || DEFAULT_SESSION_HOURS * 3600 * 1000);
  const trustDaysDefault = Math.min(MAX_TRUST_DAYS, Math.max(1, Number(o.trustDays) || DEFAULT_TRUST_DAYS));
  const nowMs = o.now || Date.now;
  const sessions = new Map();
  let dirty = false;
  let timer = null;
  let state = load();

  function load() {
    const raw = readJson(fp);
    const devices = {};
    if (raw && raw.version === 1 && raw.devices && typeof raw.devices === 'object') {
      Object.keys(raw.devices).forEach(function (id) {
        const d = normalizeDevice(id, raw.devices[id]);
        if (d) devices[id] = d;
      });
    }
    return { version: 1, devices: devices };
  }
  function save() {
    if (timer) { clearTimeout(timer); timer = null; }
    dirty = false;
    atomicJson(fp, state);
  }
  function scheduleSave() {
    dirty = true;
    if (timer) return;
    timer = setTimeout(function () { timer = null; if (dirty) save(); }, SAVE_DELAY_MS);
    if (timer.unref) timer.unref();
  }
  function prune() {
    const t = nowMs();
    for (const [k, s] of sessions) if (s.expiresAt <= t) sessions.delete(k);
  }
  function activeSessions(id) {
    let n = 0;
    const t = nowMs();
    for (const s of sessions.values()) if (s.deviceId === id && s.expiresAt > t) n++;
    return n;
  }
  function isTrusted(d) { return !!(d && d.trustedUntil && Date.parse(d.trustedUntil) > nowMs()); }
  function view(d, currentSession) {
    return {
      id: d.id,
      name: d.name,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      lastIp: d.lastIp,
      userAgent: d.lastUserAgent,
      trusted: isTrusted(d),
      trustedUntil: d.trustedUntil || '',
      write: !!d.write,
      active: activeSessions(d.id),
      current: !!(currentSession && currentSession.deviceId === d.id)
    };
  }
  function findByToken(token) {
    if (!token) return null;
    const h = sha256Text(token);
    for (const d of Object.values(state.devices)) if (hexEqual(d.tokenHash, h)) return d;
    return null;
  }
  function newId() {
    for (let i = 0; i < 20; i++) {
      const id = 'd_' + crypto.randomBytes(4).toString('hex');
      if (!state.devices[id]) return id;
    }
    throw new Error('无法生成设备 ID');
  }
  function touch(d, ip, ua) {
    d.lastSeenAt = nowIso(nowMs());
    d.lastIp = cleanText(ip, 64);
    const label = cleanText(ua, 320);
    if (label) d.lastUserAgent = label;
    scheduleSave();
  }
  function createSession(d, ip, ua) {
    const token = randomToken(32);
    sessions.set(token, {
      deviceId: d.id,
      createdAt: nowIso(nowMs()),
      lastSeenAt: nowIso(nowMs()),
      expiresAt: nowMs() + sessionTtlMs,
      ip: normIp(ip),
      ua: cleanText(ua, 320)
    });
    return token;
  }
  function createDevice(ip, ua) {
    const token = randomToken(32);
    const d = {
      id: newId(),
      tokenHash: sha256Text(token),
      name: deviceLabel(ua),
      createdAt: nowIso(nowMs()),
      lastSeenAt: nowIso(nowMs()),
      lastIp: cleanText(ip, 64),
      lastUserAgent: cleanText(ua, 320),
      trustedUntil: '',
      write: isLoopback(ip)
    };
    state.devices[d.id] = d;
    return { device: d, token: token };
  }
  function login(input) {
    const x = input || {};
    const ip = normIp(x.ip);
    const ua = cleanText(x.userAgent, 320);
    let device = findByToken(x.deviceToken);
    let deviceToken = '';
    if (!device) {
      const made = createDevice(ip, ua);
      device = made.device;
      deviceToken = made.token;
    }
    touch(device, ip, ua);
    if (x.trust) {
      const days = Math.min(MAX_TRUST_DAYS, Math.max(1, Number(x.trustDays) || trustDaysDefault));
      device.trustedUntil = nowIso(nowMs() + days * 24 * 3600 * 1000);
    }
    const sessionToken = createSession(device, ip, ua);
    save();
    return {
      ok: true,
      device: view(device, sessions.get(sessionToken)),
      deviceToken: deviceToken,
      sessionToken: sessionToken,
      sessionTtlMs: sessionTtlMs
    };
  }
  function authenticate(req, ip, ua) {
    prune();
    const cookies = parseCookies(req && req.headers && req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (token) {
      const s = sessions.get(token);
      if (s) {
        const d = state.devices[s.deviceId];
        if (!d || s.expiresAt <= nowMs() || s.ip !== normIp(ip)) sessions.delete(token);
        else {
          s.lastSeenAt = nowIso(nowMs());
          touch(d, ip, ua);
          return { ok: true, device: d, deviceView: view(d, s), sessionToken: token, issuedSession: '' };
        }
      }
    }
    const d = findByToken(cookies[DEVICE_COOKIE]);
    if (d && isTrusted(d)) {
      const sessionToken = createSession(d, ip, ua);
      touch(d, ip, ua);
      scheduleSave();
      return {
        ok: true, device: d, deviceView: view(d, sessions.get(sessionToken)),
        sessionToken: sessionToken, issuedSession: sessionToken
      };
    }
    return { ok: false, device: null, deviceView: null, sessionToken: '', issuedSession: '' };
  }
  function logout(sessionToken, deviceId) {
    if (sessionToken) sessions.delete(sessionToken);
    if (deviceId) {
      for (const [k, s] of sessions) if (s.deviceId === deviceId) sessions.delete(k);
      const d = state.devices[deviceId];
      if (d) d.trustedUntil = '';
    }
    save();
  }
  function kick(id) {
    if (!state.devices[id]) return false;
    for (const [k, s] of sessions) if (s.deviceId === id) sessions.delete(k);
    state.devices[id].trustedUntil = '';
    save();
    return true;
  }
  function setWrite(id, write) {
    const d = state.devices[id];
    if (!d) return false;
    d.write = !!write;
    save();
    return true;
  }
  function setTrust(id, trust, days) {
    const d = state.devices[id];
    if (!d) return false;
    const n = Math.min(MAX_TRUST_DAYS, Math.max(1, Number(days) || trustDaysDefault));
    d.trustedUntil = trust ? nowIso(nowMs() + n * 24 * 3600 * 1000) : '';
    save();
    return true;
  }
  function rename(id, name) {
    const d = state.devices[id];
    const n = cleanText(name, 64);
    if (!d || !n) return false;
    d.name = n;
    save();
    return true;
  }
  function revokeOthers(exceptSessionToken) {
    for (const [k, s] of sessions) if (k !== exceptSessionToken) sessions.delete(k);
    for (const d of Object.values(state.devices)) d.trustedUntil = '';
    save();
  }
  function list() {
    prune();
    return Object.values(state.devices)
      .sort(function (a, b) { return Date.parse(b.lastSeenAt || b.createdAt) - Date.parse(a.lastSeenAt || a.createdAt); })
      .map(function (d) { return view(d, null); });
  }
  function current(sessionToken) {
    const s = sessions.get(sessionToken);
    const d = s && state.devices[s.deviceId];
    return d ? view(d, s) : null;
  }
  function get(id) { return state.devices[id] || null; }
  function flush() { if (dirty || !fs.existsSync(fp)) save(); }

  return {
    fp: fp,
    login: login,
    authenticate: authenticate,
    logout: logout,
    kick: kick,
    setWrite: setWrite,
    setTrust: setTrust,
    rename: rename,
    revokeOthers: revokeOthers,
    list: list,
    current: current,
    get: get,
    flush: flush,
    sessionTtlMs: sessionTtlMs,
    trustDays: trustDaysDefault
  };
}

function syncStatus(home) {
  const base = path.join(home, 'sync');
  const cfg = readJson(path.join(home, 'sync.json'));
  if (!cfg || (cfg.role !== 'macbook' && cfg.role !== 'macmini')) return { configured: false };
  const peerRole = cfg.role === 'macbook' ? 'macmini' : 'macbook';
  const state = readJson(path.join(base, 'state.json')) || {};
  const ownMan = readJson(path.join(base, cfg.role + '.json'));
  const peerMan = readJson(path.join(base, peerRole + '.json'));
  function manifest(m) {
    return m && typeof m === 'object' ? {
      files: Array.isArray(m.files) ? m.files.length : 0,
      digest: String(m.digest || '').replace(/^sha256:/, '').slice(0, 16),
      at: validDate(m.at)
    } : null;
  }
  const pushed = state.pushed && state.pushed[cfg.role];
  const applied = state.applied && state.applied[peerRole];
  return {
    configured: true,
    role: cfg.role,
    peerRole: peerRole,
    channel: cfg.channel || 'auto',
    peerHost: cfg.peer && cfg.peer.host ? cleanText(cfg.peer.host, 120) : '',
    own: manifest(ownMan),
    peer: manifest(peerMan),
    pushed: pushed ? {
      at: validDate(pushed.at), via: cleanText(pushed.via, 16), digest: String(pushed.digest || '').replace(/^sha256:/, '').slice(0, 16)
    } : null,
    applied: applied ? {
      at: validDate(applied.at), pulledAt: validDate(applied.pulledAt),
      via: cleanText(applied.via, 16), digest: String(applied.digest || '').replace(/^sha256:/, '').slice(0, 16)
    } : null
  };
}

module.exports = {
  SESSION_COOKIE, DEVICE_COOKIE, LOGIN_NONCE_COOKIE, SAFE_METHODS,
  DEFAULT_SESSION_HOURS, DEFAULT_TRUST_DAYS, MAX_TRUST_DAYS,
  hashPass, passwordOk, passwordProblem, randomToken, parseCookies, serializeCookie, clearCookie,
  normIp, isLoopback, deviceLabel, createStore, syncStatus
};
