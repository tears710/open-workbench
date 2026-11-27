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
 * 快照缺失时保持适配器原值。 */
function mergeLive(wxPack, wxSnap) {
  if (!wxPack || !Array.isArray(wxPack.groups)) return wxPack;
  if (!wxSnap || !Array.isArray(wxSnap.groups)) return wxPack;
  const liveById = {};
  wxSnap.groups.forEach(g => { if (g && g.id) liveById[String(g.id)] = g; });
  wxPack.groups.forEach(g => {
    const live = liveById[String(g.id || '').replace(/^group:wx:/, '')];
    if (!live) return;
    g.custKeys = Array.isArray(live.custKeys) ? live.custKeys : [];
    g.custStatus = live.customerStatus || '';
    const at = live.atMe || {};
    g.awaiting = at.unreplied ? (Number(at.all) || 0) : 0;
    g.msgAll = Number(live.msg && live.msg.all) || 0;
    g.msgD30 = Number(live.msg && live.msg.d30) || 0;
    g.mineAll = Number(live.mine && live.mine.all) || 0;
  });
  return wxPack;
}

module.exports = { load, mergeLive, parseCsv };
