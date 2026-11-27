'use strict';
/* Open Workbench · 本体构建 · wxdump 产物适配器（微信源）
 *
 * 读 config ontology.wechatDir 指向的 wxdump 产物目录（解密管线在外部工程，本仓只消费产物）：
 *   graph_data.json（主）：{nodes:[], links|edges:[]} —— 宽容解析：节点 id 取 id|wxid|key，
 *     名称取 name|label|title，类别取 category|type|labels[0]（含「群」→ group、含「机构/公司」→ org，其余 person）
 *   export/联系人.csv · export/群清单.csv（兜底）：graph 缺失时建最小 person/group 集合
 * 不识别版本的 graph（无 nodes 数组）返回 {unsupported:true}，由上层按预检口径呈现。
 */
const fs = require('fs');
const path = require('path');

/* 引号安全 CSV 解析（标准库手写，支持 "" 转义与逗号/换行字段） */
function parseCsv(text) {
  const rows = [];
  let cur = [''], inQ = false, ri = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { cur[ri] += '"'; i++; } else inQ = false; }
      else cur[ri] += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { cur.push(''); ri++; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      rows.push(cur); cur = ['']; ri = 0;
    } else cur[ri] += ch;
  }
  if (cur.length > 1 || cur[0] !== '') rows.push(cur);
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}
function csvObjects(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => String(h).trim());
  return rows.slice(1).map(r => { const o = {}; head.forEach((h, i) => { o[h] = r[i] != null ? r[i] : ''; }); return o; });
}

function catOf(n) {
  const c = String(n.category || n.type || (Array.isArray(n.labels) ? n.labels[0] : '') || '');
  if (/群|group|room/i.test(c)) return 'group';
  if (/机构|公司|org|company/i.test(c)) return 'org';
  if (/项目|project/i.test(c)) return 'project';
  return 'person';
}

function loadGraph(dir) {
  const fp = path.join(dir, 'graph_data.json');
  if (!fs.existsSync(fp)) return null;
  let j;
  try { j = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return { unsupported: true, note: 'graph_data.json 非法 JSON' }; }
  if (!Array.isArray(j.nodes)) return { unsupported: true, note: 'graph_data.json 无 nodes 数组（格式版本不支持）' };
  const persons = [], groups = [], orgs = [], activeIn = [], belongsTo = [];
  const idOf = n => String(n.id || n.wxid || n.key || '');
  const nameOf = n => String(n.name || n.label || n.title || '');
  const byId = {};
  for (const n of j.nodes) {
    const id = idOf(n);
    if (!id) continue;
    const cat = catOf(n);
    byId[id] = cat;
    if (cat === 'group') {
      groups.push({
        id: 'group:wx:' + id, platform: 'wechat', name: nameOf(n) || id,
        memberCount: Number(n.memberCount || n.members) || 0,
        msgCount7: Number(n.msg7 || n.msgCount7 || (n.metrics && (n.metrics.msg7 || n.metrics.d7)) || 0),
        lastMsgAt: n.lastMsgAt || (n.metrics && n.metrics.lastAt) || '',
        awaiting: Number(n.atMe || n.awaiting || (n.metrics && n.metrics.atMe) || 0),
        custKeys: Array.isArray(n.custKeys) ? n.custKeys.map(String) : [],
        custStatus: n.customerStatus === 'confirmed' ? 'confirmed' : '',
        tags: Array.isArray(n.tags) ? n.tags : []
      });
    } else if (cat === 'org') orgs.push(id);
    else {
      persons.push({
        id: 'person:wx:' + id, platform: 'wechat', role: 'contact',
        name: nameOf(n) || id, nick: String(n.nick || ''),
        org: String(n.org || n.company || ''),
        tags: Array.isArray(n.tags) ? n.tags.map(String) : []
      });
    }
  }
  for (const e of (j.links || j.edges || [])) {
    const a = String(e.source || e.s || ''), b = String(e.target || e.t || '');
    if (!a || !b) continue;
    const t = String(e.type || e.k || '');
    const pa = byId[a], pb = byId[b];
    if ((t === '' || /member|active|活跃/i.test(t)) && pa === 'person' && pb === 'group')
      activeIn.push({ person: 'person:wx:' + a, group: 'group:wx:' + b, basis: 'inferred', source: 'wechat', msgCount7: Number(e.msgCount7 || e.weight) || 0 });
    else if (/org|belong|机构|归属/i.test(t) && pa === 'person')
      belongsTo.push({ person: 'person:wx:' + a, org: nameOf((j.nodes || []).find(n => idOf(n) === b)) || b, basis: 'inferred', source: 'wechat' });
  }
  return { persons, groups, orgs, activeIn, belongsTo, version: j.version || j.v || '' };
}

/* 兜底：无 graph 时用导出 CSV 建最小集合（群清单 / 联系人） */
function loadCsvFallback(dir) {
  const out = { persons: [], groups: [], fallback: true };
  const gCsv = path.join(dir, 'export', '群清单.csv');
  const cCsv = path.join(dir, 'export', '联系人.csv');
  if (fs.existsSync(gCsv)) {
    for (const r of csvObjects(fs.readFileSync(gCsv, 'utf8'))) {
      const name = r['群名'] || r['名称'] || r['name'] || '';
      if (!name) continue;
      out.groups.push({ id: 'group:wx:csv:' + name, platform: 'wechat', name, memberCount: Number(r['人数'] || r['memberCount']) || 0, msgCount7: 0, lastMsgAt: '', awaiting: 0, tags: [] });
    }
  }
  if (fs.existsSync(cCsv)) {
    for (const r of csvObjects(fs.readFileSync(cCsv, 'utf8'))) {
      const name = r['备注'] || r['昵称'] || r['name'] || '';
      const wxid = r['wxid'] || r['微信号'] || name;
      if (!name && !wxid) continue;
      out.persons.push({ id: 'person:wx:' + wxid, platform: 'wechat', role: 'contact', name: name || wxid, nick: '', org: '', tags: [] });
    }
  }
  return out;
}

function load(dir) {
  const g = loadGraph(dir);
  if (g) return g;
  const fb = loadCsvFallback(dir);
  if (fb.persons.length || fb.groups.length) return fb;
  return { unsupported: true, note: '产物目录无 graph_data.json 且 export/ 无 CSV 兜底' };
}

/* data/wechat.js（分钟级 live 快照）按 chatroom id 并入 wx pack：
 * custKeys 人工/自动绑定入本体（图谱群→客户边），@我待回与窗口消息量做权重；
 * scopes（客户触发构建范围，tools/wechat_groups.json）把圈选的群/私聊落 confirmed，
 * 私聊合成 single 会话对象（群形态复用既有成员/待回/绑定链接，不新增对象类型）；
 * 快照缺失时保持适配器原值。 */
function normWindow(v) {
  const n = Number(v);
  return n === 7 || n === 0 ? n : 30;
}
/* data/wechat.js 的时间戳是秒；graph 侧是 ISO 串——统一成 ISO 供页面展示 */
function isoAt(v) {
  const x = Number(v);
  return v && isFinite(x) && x > 1e9 ? new Date(x * 1000).toISOString() : String(v || '');
}
function winMsg(metrics, days) {
  const m = metrics || {};
  if (days === 7) return Number(m.d7) || 0;
  if (days === 30) return Number(m.d30) || 0;
  return Number(m.dWin != null ? m.dWin : m.all) || 0;
}
function latestWindow(map, raw, custKey, days, at) {
  const k = String(raw || '');
  if (!k) return;
  const e = map[k] || (map[k] = { custKeys: [], days: days, at: at });
  if (e.custKeys.indexOf(custKey) < 0) e.custKeys.push(custKey);
  if (String(at || '') >= String(e.at || '')) { e.at = at || ''; e.days = days; }
}
/* 客户触发构建：圈选的会话并入 wx pack（group 与 single 同一形态，single 打标） */
function applyScopes(wxPack, wxSnap, scopes) {
  const selGroups = {}, selSingles = {};
  Object.keys(scopes || {}).forEach(custKey => {
    const s = scopes[custKey] || {};
    const days = normWindow(s.windowDays);
    const at = s.at || '';
    (Array.isArray(s.groups) ? s.groups : []).forEach(id => latestWindow(selGroups, id, custKey, days, at));
    (Array.isArray(s.singles) ? s.singles : []).forEach(id => latestWindow(selSingles, id, custKey, days, at));
  });
  if (!Object.keys(selGroups).length && !Object.keys(selSingles).length) return wxPack;

  wxPack.groups = wxPack.groups || [];
  wxPack.persons = wxPack.persons || [];
  wxPack.activeIn = wxPack.activeIn || [];
  const byId = {};
  wxPack.groups.forEach(g => { if (g && g.id) byId[g.id] = g; });
  const liveById = {}, snapGroupById = {}, snapSingleById = {};
  ((wxSnap && wxSnap.groups) || []).forEach(g => { if (g && g.id) { liveById[String(g.id)] = g; snapGroupById[String(g.id)] = g; } });
  ((wxSnap && wxSnap.singles) || []).forEach(s => { if (s && s.id) snapSingleById[String(s.id)] = s; });

  /* 圈选群：快照里有但 graph 缺的群补进 pack（不因源产物稀疏丢圈选） */
  Object.keys(selGroups).forEach(raw => {
    const id = 'group:wx:' + raw;
    if (byId[id]) return;
    const live = liveById[raw] || snapGroupById[raw] || {};
    const g = {
      id: id, platform: 'wechat', name: live.name || raw,
      memberCount: Number(live.memberCount) || 0,
      msgCount7: Number(live.msg && live.msg.d7) || 0,
      lastMsgAt: isoAt(live.lastMsgAt), awaiting: 0, tags: []
    };
    wxPack.groups.push(g); byId[id] = g;
  });
  Object.keys(selGroups).forEach(raw => {
    const g = byId['group:wx:' + raw], sel = selGroups[raw];
    g.custKeys = Array.from(new Set((g.custKeys || []).concat(sel.custKeys)));
    g.custStatus = 'confirmed';
    g.scopeWindow = sel.days;
    const live = liveById[raw];
    g.msgWin = winMsg(live && live.msg, sel.days);
  });

  /* 圈选私聊：合成 single 会话（group 形态）+ 对端人 + 活跃边，身份按 wxid 立户 */
  Object.keys(selSingles).forEach(raw => {
    const sel = selSingles[raw];
    const snap = snapSingleById[raw];
    if (!snap && wxSnap) return; /* 快照已刷新且会话不在：不凭旧范围伪造 */
    const s = snap || { id: raw, name: raw, msg: {}, lastMsgAt: '', unreplied: false };
    const id = 'group:wx:' + raw;
    let g = byId[id];
    if (!g) {
      g = { id: id, platform: 'wechat', name: s.name || raw, memberCount: 2, tags: [] };
      wxPack.groups.push(g); byId[id] = g;
    }
    g.single = true;
    g.name = s.name || g.name || raw;
    g.memberCount = 2;
    g.msgCount7 = Number(s.msg && s.msg.d7) || 0;
    g.msgAll = Number(s.msg && s.msg.all) || 0;
    g.msgD30 = Number(s.msg && s.msg.d30) || 0;
    g.mineAll = Number(g.mineAll) || 0;
    g.lastMsgAt = s.lastMsgAt ? isoAt(s.lastMsgAt) : '';
    g.awaiting = s.unreplied ? 1 : 0;
    g.custKeys = Array.from(new Set((g.custKeys || []).concat(sel.custKeys)));
    g.custStatus = 'confirmed';
    g.scopeWindow = sel.days;
    g.msgWin = winMsg(s.msg, sel.days);
    const pid = 'person:wx:' + raw;
    if (!wxPack.persons.some(p => p && p.id === pid))
      wxPack.persons.push({ id: pid, platform: 'wechat', role: 'contact', name: s.name || raw, nick: '', org: '', tags: [] });
    if (!wxPack.activeIn.some(a => a && a.person === pid && a.group === id))
      wxPack.activeIn.push({ person: pid, group: id, basis: 'fact', source: 'wechat', msgCount7: g.msgCount7 });
    if (!wxPack.belongsTo) wxPack.belongsTo = [];
  });
  return wxPack;
}

function mergeLive(wxPack, wxSnap, scopes) {
  if (!wxPack || !Array.isArray(wxPack.groups)) return wxPack;
  if (wxSnap && Array.isArray(wxSnap.groups)) {
    const liveById = {};
    wxSnap.groups.forEach(g => { if (g && g.id) liveById[String(g.id)] = g; });
    wxPack.groups.forEach(g => {
      const live = liveById[String(g.id || '').replace(/^group:wx:/, '')];
      if (!live) return;
      if (Array.isArray(live.custKeys)) g.custKeys = live.custKeys.slice();
      g.custStatus = live.customerStatus || g.custStatus || '';
      const at = live.atMe || {};
      g.awaiting = at.unreplied ? (Number(at.all) || 0) : 0;
      g.msgAll = Number(live.msg && live.msg.all) || 0;
      g.msgD30 = Number(live.msg && live.msg.d30) || 0;
      g.mineAll = Number(live.mine && live.mine.all) || 0;
    });
  }
  return applyScopes(wxPack, wxSnap, scopes);
}

module.exports = { load, mergeLive, applyScopes, parseCsv };
