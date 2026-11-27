'use strict';
/* Open Workbench · 微信客户触发构建范围（scopes）
 *
 * 与人工群绑定共用 tools/wechat_groups.json（个人配置，0600，不入仓库）：
 *   { bindings: { "<roomId>": { custKeys: [], note: "" } },
 *     scopes:   { "<custKey>": { groups: ["<roomId>"], singles: ["<wxid>"], windowDays: 30, at, addedBindings: [] } } }
 * scope 是 L2 构建输入（与 bindings 同级）：本体构建时并入微信源——群/私聊落 custKeys=confirmed，
 * 私聊合成 single 会话对象入图；正文不落仓库，只留会话范围与窗口口径。
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join('tools', 'wechat_groups.json');
const WINDOWS = [7, 30, 0]; /* 0 = 整个解密快照窗口 */

function normalizeDoc(j) {
  const out = { bindings: {}, scopes: {} };
  if (j && typeof j === 'object') {
    if (j.bindings && typeof j.bindings === 'object') out.bindings = j.bindings;
    if (j.scopes && typeof j.scopes === 'object') out.scopes = j.scopes;
  }
  return out;
}
function read(root) {
  try { return normalizeDoc(JSON.parse(fs.readFileSync(path.join(root, FILE), 'utf8'))); }
  catch (e) { return normalizeDoc(null); }
}
function write(root, doc) {
  const fp = path.join(root, FILE);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp-' + process.pid + '-' + Date.now().toString(16);
  fs.writeFileSync(tmp, JSON.stringify(normalizeDoc(doc), null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, fp);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 忽略 */ }
}
function scopesOf(root) { return read(root).scopes; }
function windowOf(v) {
  const n = Number(v);
  return WINDOWS.indexOf(n) >= 0 ? n : 30;
}
/* 原始 id 形态（scope 落盘与桥入参共用；更严的「必须在快照内」由桥校验） */
const ROOM_ID = /^[A-Za-z0-9_.-]{1,64}@(chatroom|im\.chatroom)$/;
const WX_ID = /^[A-Za-z0-9_.@-]{1,64}$/;
function isRoomId(id) { return ROOM_ID.test(String(id || '')); }
function isWxId(id) { const s = String(id || ''); return !ROOM_ID.test(s) && WX_ID.test(s); }

/* 只读摘要（GET /wechat 下发页面，用于回显已构建范围） */
function summary(scopes) {
  const out = {};
  Object.keys(scopes || {}).forEach(k => {
    const s = scopes[k] || {};
    out[k] = {
      groups: Array.isArray(s.groups) ? s.groups.slice(0, 200) : [],
      singles: Array.isArray(s.singles) ? s.singles.slice(0, 200) : [],
      windowDays: windowOf(s.windowDays),
      at: s.at || ''
    };
  });
  return out;
}

module.exports = { FILE, WINDOWS, read, write, scopesOf, summary, windowOf, isRoomId, isWxId, normalizeDoc };
