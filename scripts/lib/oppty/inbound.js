'use strict';
/* 客户找过来 · 未立项商机识别
 *
 * 数据源：钉群 AI 机会（data/ops.js）、钉钉当日会话任务、微信 @我 / 近期 @我、AI 听记（data/minutes.json）。
 * 口径：
 *   - 只看客户侧找过来的信号；内部群、内部同事发言不计。
 *   - 信号按客户合并，保留最强一条；同一客户只出一条商机。
 *   - 客户名下有任意 PPL（含上量/收入确认）即视为已立项，不再生成待办；否则 covered=false。
 *   - 页面展示未立项与已立项两类；待办只收未立项。
 * 隐私：只落摘要/证据截断（≤160 字），不落消息原文、转写全文。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = 1;
const DAY = 86400000;
/* 45 天：覆盖上一个月度跟进的尾巴（30 天会在跨月时漏掉刚过线的客户来信） */
const WINDOW_DAYS = 45;
const MIN_SCORE = 4;
const MAX_ITEMS = 20;
const MAX_RELATED = 3;
const SUFFIX_RE = /网络技术有限公司|股份有限公司|集团有限公司|有限责任公司|有限公司/g;
const INTERNAL_RE = /(^|[\s·|【\[(（])(内部|内测)|【内】|阿里云|通义|alibaba|阿里-|蚂蚁|达摩院/i;
const INTERNAL_SENDER_RE = /阿里云|通义|alibaba|蚂蚁|达摩院/i;
const NOISE_RE = /报错|故障|限流|登录|账号|权限|工单|发票|退款|没找到|不生效|很慢|很卡|帮忙看下|帮忙确认|帮忙处理|有结果了么|还没好/i;
const ASK_RE = /能否|是否可以|可以吗|麻烦|请帮|是否|什么时候|有没有|有货|参与|安排|确认下/;
const QUESTION_RE = /[?？]|么$|吗$/;

const SOURCE_T = { group: '群聊', wechat: '微信', minutes: '听记' };
const INTENT_RULES = [
  { id: 'quote', t: '商务采购', re: /报价|折扣|招标|投标|采购|入围|合同|预算/i, w: 4 },
  { id: 'expand', t: '扩容续费', re: /扩容|续费|上量|增购|升配|加量|扩规模|并发|tpm|qpm|配额|算力/i, w: 4 },
  { id: 'poc', t: 'POC 验证', re: /poc|试点|试用|压测|演示|demo|验证|测试/i, w: 3 },
  { id: 'build', t: '方案接入', re: /方案|架构|选型|接入|对接|迁移|替换|部署/i, w: 3 },
  { id: 'engage', t: '商机参与', re: /参与|入围|选型/i, w: 3 },
  { id: 'demand', t: '明确需求', re: /需求|要做|想做|计划|立项|排期|评估|培训|支持|合作/i, w: 3 }
];
const STAGE_RANK = {
  '潜在商机': 1, '商机确认': 2, '技术方案': 3, '商务谈判': 4, '商务方案': 5, '合同签署': 6,
  '项目赢单': 7, '履约完成': 8, '收入确认': 9, '开始上量': 10, '资源上量': 11
};

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function compact(s) { return String(s == null ? '' : s).replace(SUFFIX_RE, '').replace(/\s+/g, '').trim(); }
function hashId(s) { return crypto.createHash('sha1').update(String(s || '')).digest('hex').slice(0, 12); }
function msOf(v) {
  if (typeof v === 'number' && isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(String(v == null ? '' : v).replace(' ', 'T'));
  return isFinite(t) ? t : 0;
}
function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]{1,40}>/g, ' ')
    .replace(/^[A-Za-z0-9_@.-]+:\s*/, '')
    .replace(/@[^\s，,。.：:；;）)]+/g, ' ')
    .replace(/\[[^\]]{1,6}\]/g, ' ')
    .replace(/[*`#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/* 听记摘要开头是「主题/时间/参与人」元信息与封面图，取正文首段当需求描述 */
function summaryNeed(s) {
  const lines = String(s || '').split(/\r?\n/)
    .map(function (l) { return cleanText(l); })
    .filter(Boolean)
    .filter(function (l) { return !/^(主题|时间|参与人|时长|地点|会议主题)\s*[:：]/.test(l); })
    .filter(function (l) { return !/^图片$/.test(l); });
  return lines.join(' ');
}

function isInternal(text) { return INTERNAL_RE.test(String(text || '')); }
function isInternalSender(name) { return INTERNAL_SENDER_RE.test(String(name || '')); }
function intentsOf(text) {
  const t = String(text || '');
  return INTENT_RULES.filter(function (r) { return r.re.test(t); });
}
function scoreText(text) {
  const t = String(text || '');
  const intents = intentsOf(t);
  let score = intents.reduce(function (a, r) { return a + r.w; }, 0);
  if (ASK_RE.test(t)) score += 1;
  if (QUESTION_RE.test(t)) score += 1;
  if (NOISE_RE.test(t)) score -= 4;
  const primary = intents[0] || null;
  return {
    score: score,
    intent: primary ? primary.id : '',
    intentT: primary ? primary.t : '待确认'
  };
}
function confidenceOf(score, source) {
  if (source === 'group') return score >= 5 ? 'high' : 'mid';
  return score >= 6 ? 'high' : 'mid';
}

/* ---------------- 客户对齐 ---------------- */
function customerName(source, profiles) {
  const s = String(source || '').trim();
  if (!s) return '';
  const p = profiles || {};
  if (p[s]) return s;
  const c = compact(s);
  const hit = Object.keys(p).find(function (k) { return compact(k) === c; });
  return hit || c || s;
}
function pplIndex(rows, profiles) {
  const byEcid = {};
  const list = (rows || []).map(function (r) {
    const names = [compact(r.poolName), compact(r.customerName)].filter(Boolean);
    const item = { row: r, names: names, ecid: String(r.ecid || ''), cid: r.cid != null ? String(r.cid) : '' };
    if (item.ecid) byEcid[item.ecid] = item;
    return item;
  });
  return { list: list, byEcid: byEcid, profiles: profiles || {} };
}
function nameHits(a, b) {
  const x = compact(a), y = compact(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 2 && y.length >= 2 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0);
}
function pplFor(name, idx) {
  const key = customerName(name, idx.profiles);
  const prof = idx.profiles[key] || {};
  let hits = idx.list;
  if (prof.ecid) {
    const byEcid = hits.filter(function (x) { return x.ecid && x.ecid === String(prof.ecid); });
    if (byEcid.length) hits = byEcid;
    else hits = hits.filter(function (x) { return x.names.some(function (n) { return nameHits(n, name); }); });
  } else {
    hits = hits.filter(function (x) { return x.names.some(function (n) { return nameHits(n, name); }); });
  }
  if (!hits.length) return { covered: false, count: 0, projectName: '', stage: '' };
  const best = hits.slice().sort(function (a, b) {
    return (STAGE_RANK[b.row.projectStageNameCn] || 0) - (STAGE_RANK[a.row.projectStageNameCn] || 0);
  })[0];
  return {
    covered: true,
    count: hits.length,
    projectName: String(best.row.projectName || ''),
    stage: String(best.row.projectStageNameCn || '')
  };
}

/* ---------------- 各源 → 统一信号 ---------------- */
function groupSignals(opsDoc, dingtalkDoc, now, profiles) {
  const out = [];
  const convByName = {};
  (((dingtalkDoc || {}).groups) || []).concat(((dingtalkDoc || {}).conversations) || []).forEach(function (g) {
    if (g && g.name && g.id) convByName[g.name] = g.id;
  });
  ((opsDoc || {}).opportunities || []).forEach(function (o) {
    if (!o || !o.customer) return;
    const text = [o.title, o.need, o.evidence, o.action].filter(Boolean).join(' ');
    const sc = scoreText(text);
    const group = (o.groups || [])[0] || {};
    const at = msOf(o.evidenceAt || o.lastAt || group.at);
    if (at && now - at > WINDOW_DAYS * DAY) return;
    const customer = customerName(o.customer, profiles);
    const groupName = String(group.name || '');
    const convId = convByName[groupName] || '';
    out.push({
      source: 'group',
      id: 'io:g:' + (o.id || hashId(customer + '|' + (o.title || ''))),
      customer: customer,
      title: clip(o.title || o.need || '客户需求', 80),
      need: clip(o.need || o.evidence || '', 160),
      evidence: clip(o.evidence || '', 160),
      evidenceSender: String(o.evidenceSender || ''),
      action: clip(o.action || '确认客户诉求并判断是否需建 PPL', 120),
      intent: sc.intent || 'demand',
      intentT: sc.intentT === '待确认' ? '明确需求' : sc.intentT,
      score: Math.max(sc.score, 6),
      confidence: o.confidence === 'high' ? 'high' : (o.confidence === 'mid' ? 'mid' : 'mid'),
      at: at || now,
      groupName: groupName,
      channel: 'dingtalk',
      convId: convId,
      link: convId ? 'dingtalk.html?conv=' + encodeURIComponent(convId) + '#today' : 'dingtalk.html'
    });
  });
  return out;
}
function dingtalkTodaySignals(todayDoc, now, profiles) {
  const out = [];
  ((todayDoc || {}).conversations || []).forEach(function (c) {
    const key = (c.custKeys || [])[0] || '';
    if (!key) return;
    (c.tasks || []).forEach(function (t) {
      const text = cleanText([t.aiTitle, t.title, t.summary].filter(Boolean).join(' '));
      const sc = scoreText(text);
      if (sc.score < MIN_SCORE) return;
      const at = msOf(t.atMs || t.at) || now;
      if (now - at > WINDOW_DAYS * DAY) return;
      const customer = customerName(key, profiles);
      out.push({
        source: 'group',
        id: 'io:d:' + hashId((c.id || '') + '|' + (t.id || text)),
        customer: customer,
        title: clip(t.aiTitle || t.title || text, 80),
        need: clip(text, 160),
        evidence: clip(text, 160),
        evidenceSender: '',
        action: clip(t.dueHint ? '按 ' + t.dueHint + ' 前跟进' : '确认客户诉求并判断是否需建 PPL', 120),
        intent: sc.intent || 'demand',
        intentT: sc.intentT,
        score: sc.score + (t.atMe ? 1 : 0),
        confidence: confidenceOf(sc.score, 'group'),
        at: at,
        groupName: String(c.name || ''),
        channel: 'dingtalk',
        convId: String(c.id || ''),
        link: c.id ? 'dingtalk.html?conv=' + encodeURIComponent(c.id) + '#today' : 'dingtalk.html'
      });
    });
  });
  return out;
}
function wechatSignals(wechatDoc, now, profiles) {
  const out = [];
  const seen = {};
  const w = wechatDoc || {};
  function push(o) {
    if (!o || !o.customer) return;
    if (isInternal(o.groupName) || isInternalSender(o.sender)) return;
    const text = cleanText(o.text);
    if (!text) return;
    const sc = scoreText(text);
    if (sc.score < MIN_SCORE) return;
    const at = msOf(o.at) || now;
    if (now - at > WINDOW_DAYS * DAY) return;
    const customer = customerName(o.customer, profiles);
    const id = 'io:w:' + hashId((o.convId || '') + '|' + text);
    if (seen[id]) return;
    seen[id] = 1;
    out.push({
      source: 'wechat',
      id: id,
      customer: customer,
      title: clip(text, 80),
      need: clip(text, 160),
      evidence: clip(text, 160),
      evidenceSender: String(o.sender || ''),
      action: '确认客户诉求并判断是否需建 PPL',
      intent: sc.intent || 'demand',
      intentT: sc.intentT,
      score: sc.score,
      confidence: confidenceOf(sc.score, 'wechat'),
      at: at,
      groupName: String(o.groupName || ''),
      channel: 'wechat',
      convId: String(o.convId || ''),
      link: o.convId ? 'wechat.html?conv=' + encodeURIComponent(o.convId) + '#ledger' : 'wechat.html'
    });
  }
  (w.todos || []).forEach(function (t) {
    push({
      customer: (t.custKeys || [])[0] || '',
      groupName: t.groupName || '',
      text: t.text || '',
      sender: t.fromName || t.from || '',
      at: t.at,
      convId: t.groupId || ''
    });
  });
  (w.groups || []).forEach(function (g) {
    if (!(g.custKeys || [])[0]) return;
    (g.recentAtMe || []).forEach(function (m) {
      push({
        customer: g.custKeys[0],
        groupName: g.name || '',
        text: m.text || '',
        sender: m.name || m.from || '',
        at: m.t,
        convId: g.id || ''
      });
    });
  });
  return out;
}
function knownCustomerNames(inputs) {
  const set = {};
  const add = function (s) {
    const c = compact(s);
    if (c && c.length >= 2 && !isInternal(c)) set[c] = 1;
  };
  Object.keys(inputs.profiles || {}).forEach(add);
  (inputs.pplRows || []).forEach(function (r) { add(r.poolName); add(r.customerName); });
  ((inputs.ops || {}).groups || []).forEach(function (g) { add(g.cust); });
  ((inputs.wechat || {}).groups || []).forEach(function (g) { (g.custKeys || []).forEach(add); });
  return Object.keys(set).sort(function (a, b) { return b.length - a.length; });
}
function matchKnown(text, names) {
  const t = String(text || '');
  for (let i = 0; i < names.length; i++) if (t.indexOf(names[i]) >= 0) return names[i];
  return '';
}
function minutesSignals(minutesDoc, now, profiles, known) {
  const out = [];
  const doc = minutesDoc || {};
  if (doc.status === 'unconfigured') return out;
  (doc.items || []).forEach(function (m) {
    if (!m) return;
    const hay = [m.title, m.participants, m.customer, m.summary].filter(Boolean).join(' ');
    let hit = m.customer || matchKnown(hay, known);
    if (!hit && m.customerKey) hit = m.customerKey;
    if (!hit) return;
    const todoText = (m.todos || []).map(function (t) { return t.text || t.title || ''; }).join(' ');
    const text = cleanText([m.title, m.summary, todoText].filter(Boolean).join(' '));
    const sc = scoreText(text);
    if (sc.score < MIN_SCORE) return;
    const at = msOf(m.startMs || m.startTime) || now;
    if (now - at > WINDOW_DAYS * DAY) return;
    const customer = customerName(hit, profiles);
    const action = (m.todos || [])[0];
    out.push({
      source: 'minutes',
      id: 'io:m:' + (m.id || hashId(customer + '|' + (m.title || ''))),
      customer: customer,
      title: clip(m.title || '听记中的客户需求', 80),
      need: clip(summaryNeed(m.summary) || cleanText(todoText) || '', 160),
      evidence: clip(summaryNeed(m.summary) || cleanText(todoText) || '', 160),
      evidenceSender: '',
      action: clip(action ? (action.text || action.title || '') : '确认会议行动项并判断是否需建 PPL', 120),
      intent: sc.intent || 'demand',
      intentT: sc.intentT,
      score: sc.score,
      confidence: confidenceOf(sc.score, 'minutes'),
      at: at,
      groupName: '',
      channel: 'minutes',
      convId: String(m.id || ''),
      link: ''
    });
  });
  return out;
}

/* ---------------- 合并 / 立项判定 ---------------- */
function dedupe(signals) {
  const seen = {};
  return signals.filter(function (s) {
    const k = s.id || hashId(s.source + '|' + s.customer + '|' + s.title);
    if (seen[k]) return false;
    seen[k] = 1;
    return true;
  });
}
function mergeByCustomer(signals) {
  const by = {};
  signals.forEach(function (s) {
    const key = compact(s.customer);
    if (!key) return;
    const cur = by[key];
    if (!cur) { by[key] = Object.assign({}, s, { related: [], signalCount: 1 }); return; }
    cur.signalCount += 1;
    const better = (s.score - cur.score) > 1 || (s.score >= cur.score && s.at > cur.at);
    if (better) {
      const rel = cur.related.concat([{ source: cur.source, title: cur.title, at: cur.at }]);
      by[key] = Object.assign({}, s, { related: rel.slice(-MAX_RELATED), signalCount: cur.signalCount });
    } else if (cur.related.length < MAX_RELATED) {
      cur.related.push({ source: s.source, title: s.title, at: s.at });
    }
  });
  return Object.keys(by).map(function (k) { return by[k]; });
}
function compose(input) {
  const now = Number(input.now) || Date.now();
  const profiles = input.profiles || {};
  const pplIdx = pplIndex(input.pplRows || [], profiles);
  const raw = []
    .concat(groupSignals(input.ops, input.dingtalk, now, profiles))
    .concat(dingtalkTodaySignals(input.today, now, profiles))
    .concat(wechatSignals(input.wechat, now, profiles))
    .concat(minutesSignals(input.minutes, now, profiles, knownCustomerNames({
      profiles: profiles, pplRows: input.pplRows, ops: input.ops, wechat: input.wechat
    })));
  const merged = mergeByCustomer(dedupe(raw));
  const items = merged.map(function (s) {
    const ppl = pplFor(s.customer, pplIdx);
    return Object.assign({}, s, { ppl: ppl });
  }).sort(function (a, b) {
    if (a.ppl.covered !== b.ppl.covered) return a.ppl.covered ? 1 : -1;
    return b.at - a.at;
  }).slice(0, MAX_ITEMS);
  const bySource = { group: 0, wechat: 0, minutes: 0 };
  raw.forEach(function (s) {
    bySource[s.source] = (bySource[s.source] || 0) + 1;
  });
  const uncovered = items.filter(function (x) { return !x.ppl.covered; }).length;
  const minutesStatus = (input.minutes && input.minutes.status) || 'unconfigured';
  return {
    version: VERSION,
    updatedAt: new Date(now).toISOString(),
    generatedBy: 'scripts/lib/oppty/inbound · 群聊/微信/听记信号（仅摘要，不落原文）',
    window: { days: WINDOW_DAYS, from: new Date(now - WINDOW_DAYS * DAY).toISOString(), to: new Date(now).toISOString() },
    status: input.ops || input.wechat ? 'ok' : 'degraded',
    sources: {
      group: { t: SOURCE_T.group, count: bySource.group },
      wechat: { t: SOURCE_T.wechat, count: bySource.wechat },
      minutes: { t: SOURCE_T.minutes, count: bySource.minutes, status: minutesStatus, note: (input.minutes && input.minutes.note) || '' }
    },
    stats: {
      signals: raw.length,
      customers: items.length,
      uncovered: uncovered,
      covered: items.length - uncovered,
      bySource: bySource
    },
    items: items
  };
}

/* ---------------- 快照读取 / 写入 ---------------- */
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
/* 快照写法不统一：refresh 写 'window.X = '，wxkey 写 'window.X='，还带行尾注释。
 * 从等号后第一个 { 起做括号配对截取，避免被字符串里的 。；/ 注释干扰。 */
function readJsWindow(fp, name) {
  try {
    const t = fs.readFileSync(fp, 'utf8');
    const i = t.indexOf('window.' + name);
    if (i < 0) return null;
    const start = t.indexOf('{', t.indexOf('=', i));
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let j = start; j < t.length; j++) {
      const ch = t[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) return JSON.parse(t.slice(start, j + 1));
    }
    return null;
  } catch (e) { return null; }
}
function detect(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const data = path.join(root, 'data');
  const ops = readJsWindow(path.join(data, 'ops.js'), '__OPS__');
  const wechat = readJsWindow(path.join(data, 'wechat.js'), '__SA_WECHAT__');
  const dingtalk = readJsWindow(path.join(data, 'dingtalk.js'), '__DINGTALK__');
  const ppl = readJsWindow(path.join(data, 'ppl.js'), '__PPL__') || { rows: [] };
  const profiles = readJsWindow(path.join(data, 'cust_profiles.js'), '__CUST_PROFILES__') || {};
  const today = readJson(path.join(data, 'dingtalk-today.json'));
  const minutes = readJson(path.join(data, 'minutes.json'));
  return compose({
    now: o.now,
    ops: ops, wechat: wechat, dingtalk: dingtalk, pplRows: ppl.rows || [],
    profiles: profiles, today: today, minutes: minutes
  });
}
function atomicWrite(fp, text) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, fp);
}
function write(root, doc) {
  const data = path.join(root || path.join(__dirname, '..', '..', '..'), 'data');
  atomicWrite(path.join(data, 'oppty.json'), JSON.stringify(doc, null, 2));
  atomicWrite(path.join(data, 'oppty.js'),
    '// Open Workbench · 客户找过来商机信号（npm run refresh 生成；仅摘要，不落原文）\nwindow.__OPPTY__ = ' + JSON.stringify(doc) + ';\n');
  return doc;
}

module.exports = {
  VERSION, WINDOW_DAYS, MIN_SCORE, SOURCE_T,
  compact, cleanText, scoreText, intentsOf, customerName, pplFor,
  compose, detect, write, atomicWrite
};
