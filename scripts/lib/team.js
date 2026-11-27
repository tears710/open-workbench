'use strict';
/* 团队空间 v1（只读）：账号 + 会话 + 按文件 ACL。
 *
 * 配置文件（0600，默认不放仓库）：
 *   { "schema": 1,
 *     "users": [{ "name": "alice", "role": "admin", "salt": "<hex>", "hash": "<hex>" }],
 *     "acl":   [{ "path": "pages/cases.html", "roles": ["admin"] },
 *               { "path": "data/", "roles": ["admin", "editor"] }] }
 *
 * 只做认证与授权，不做上传/协作编辑；口令用 scrypt 加盐存储，服务端只保存会话于内存。
 * ACL 未命中即允许所有已登录用户；命中后角色不在列表即 403；目录规则以 / 结尾、最长前缀优先。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA = 1;
const COOKIE = 'ow_team';
const TTL_MS = 12 * 60 * 60 * 1000;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 256;
const MAX_LOGIN_BODY = 4096;
const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ROLE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const HEX_RE = /^[0-9a-f]{32,128}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function htmlEscape(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function hashPassword(password, passwordTooShortOk) {
  const pw = String(password == null ? '' : password);
  if (!passwordTooShortOk && (pw.length < MIN_PASSWORD || pw.length > MAX_PASSWORD)) {
    throw new Error('口令长度需 ' + MIN_PASSWORD + '–' + MAX_PASSWORD + ' 位');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, SCRYPT.keylen, SCRYPT).toString('hex');
  return { salt, hash };
}

const DUMMY = hashPassword('open-workbench-dummy-password', true);

function verifyPassword(password, user) {
  const salt = user && HEX_RE.test(String(user.salt || '')) ? String(user.salt) : DUMMY.salt;
  const expected = user && HEX_RE.test(String(user.hash || '')) ? String(user.hash) : DUMMY.hash;
  let got;
  try { got = crypto.scryptSync(String(password == null ? '' : password), salt, SCRYPT.keylen, SCRYPT).toString('hex'); }
  catch (e) { return false; }
  const a = Buffer.from(got, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && !!(user && user.hash) && crypto.timingSafeEqual(a, b);
}

function badPath(p) {
  const raw = String(p == null ? '' : p);
  if (!raw || raw.length > 200 || raw.indexOf('\0') >= 0) return true;
  if (raw[0] === '/' || raw.indexOf('\\') >= 0) return true;
  const s = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (!s) return true;
  return s.split('/').some(seg => !seg || seg === '.' || seg === '..' || seg[0] === '.');
}

function validateConfig(data) {
  const errs = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['users.json 必须是对象'];
  if (data.schema !== SCHEMA) errs.push('schema 必须为 ' + SCHEMA);
  const users = Array.isArray(data.users) ? data.users : [];
  if (data.users != null && !Array.isArray(data.users)) errs.push('users 必须是数组');
  if (users.length > 200) errs.push('用户不超过 200 个');
  const names = new Set();
  for (const u of users) {
    if (!u || !NAME_RE.test(String(u.name || ''))) { errs.push('用户名需 1–32 位字母数字/下划线/连字符'); continue; }
    const key = u.name.toLowerCase();
    if (names.has(key)) errs.push('用户名重复：' + u.name);
    names.add(key);
    if (!ROLE_RE.test(String(u.role || ''))) errs.push('用户 ' + u.name + ' 的角色非法');
    if (!HEX_RE.test(String(u.salt || '')) || !HEX_RE.test(String(u.hash || ''))) errs.push('用户 ' + u.name + ' 的 salt/hash 非法');
  }
  const acl = Array.isArray(data.acl) ? data.acl : [];
  if (data.acl != null && !Array.isArray(data.acl)) errs.push('acl 必须是数组');
  if (acl.length > 500) errs.push('ACL 规则不超过 500 条');
  for (const r of acl) {
    if (!r || badPath(r.path)) { errs.push('ACL 路径非法：' + (r && r.path)); continue; }
    const roles = Array.isArray(r.roles) ? r.roles : [];
    if (!roles.length || roles.some(x => !ROLE_RE.test(String(x)))) errs.push('ACL ' + r.path + ' 的角色列表非法');
  }
  return errs;
}

function loadConfig(file) {
  let data;
  try { data = JSON.parse(require('fs').readFileSync(file, 'utf8')); }
  catch (e) { throw new Error('users.json 不可读：' + file); }
  const errs = validateConfig(data);
  if (errs.length) throw new Error(errs.join('；'));
  return { schema: SCHEMA, users: data.users || [], acl: data.acl || [] };
}

/* 返回命中规则所需角色；未命中返回 null。 */
function matchAcl(rel, acl) {
  let best = null;
  for (const r of acl || []) {
    const p = String(r.path || '');
    const hit = p.endsWith('/') ? rel === p.slice(0, -1) || rel.startsWith(p) : rel === p;
    if (!hit) continue;
    if (!best || p.length > String(best.path).length) best = r;
  }
  return best;
}

function allowed(role, rel, acl) {
  const hit = matchAcl(rel, acl);
  return !hit || (hit.roles || []).indexOf(role) >= 0;
}

function loginPage(message) {
  const note = message ? '<p role="alert">' + htmlEscape(message) + '</p>' : '';
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Open Workbench · 团队空间</title></head><body>'
    + '<h1>团队空间（只读）</h1>' + note
    + '<form method="post" action="/__login">'
    + '<label>用户名 <input name="name" autocomplete="username" required></label>'
    + '<label>口令 <input type="password" name="password" autocomplete="current-password" required></label>'
    + '<button type="submit">登录</button></form>'
    + '<p>口令由管理员线下发放；本服务仅监听 127.0.0.1。</p>'
    + '</body></html>';
}

function newSession() {
  return crypto.randomBytes(32).toString('hex');
}

function readConfigFile(file) {
  if (!fs.existsSync(file)) return { schema: SCHEMA, users: [], acl: [] };
  return loadConfig(file);
}

function writeConfig(file, data) {
  const errs = validateConfig(data);
  if (errs.length) throw new Error(errs.join('；'));
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ schema: SCHEMA, users: data.users, acl: data.acl }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (e) { /* Windows 无此语义 */ }
}

/* CLI：新增或重置口令（不打印哈希；由调用方从管道读口令）。 */
function upsertUser(file, opt) {
  const o = opt || {};
  if (!NAME_RE.test(String(o.name || ''))) throw new Error('用户名需 1–32 位字母数字/下划线/连字符');
  if (!ROLE_RE.test(String(o.role || ''))) throw new Error('角色需小写字母开头、1–32 位');
  const data = readConfigFile(file);
  const entry = Object.assign({ name: String(o.name), role: String(o.role) }, hashPassword(String(o.password || '')));
  const at = data.users.findIndex(u => String(u.name).toLowerCase() === entry.name.toLowerCase());
  const created = at < 0;
  if (created) data.users.push(entry);
  else data.users[at] = entry;
  writeConfig(file, data);
  return { name: entry.name, role: entry.role, created: created, users: data.users.length };
}

/* CLI：新增 / 更新 / 删除一条 ACL 规则（path 含尾部 / 表示目录前缀）。 */
function setAcl(file, opt) {
  const o = opt || {};
  if (badPath(o.path)) throw new Error('ACL 路径需为包内相对路径（不可 ../、不可隐藏段，目录以 / 结尾）');
  const data = readConfigFile(file);
  const at = data.acl.findIndex(r => String(r.path) === String(o.path));
  let action;
  if (o.remove) {
    if (at >= 0) data.acl.splice(at, 1);
    action = at >= 0 ? 'removed' : 'missing';
  } else {
    const roles = Array.isArray(o.roles) ? o.roles : String(o.roles || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!roles.length || roles.some(r => !ROLE_RE.test(r))) throw new Error('--roles 需逗号分隔的合法角色');
    if (at >= 0) data.acl[at] = { path: String(o.path), roles: roles };
    else data.acl.push({ path: String(o.path), roles: roles });
    action = at >= 0 ? 'updated' : 'created';
  }
  writeConfig(file, data);
  return { path: String(o.path), action: action, rules: data.acl.length };
}

module.exports = {
  SCHEMA, COOKIE, TTL_MS, MIN_PASSWORD, MAX_PASSWORD, MAX_LOGIN_BODY,
  hashPassword, verifyPassword, validateConfig, loadConfig, matchAcl, allowed, loginPage, newSession, htmlEscape,
  readConfigFile, writeConfig, upsertUser, setAcl
};
