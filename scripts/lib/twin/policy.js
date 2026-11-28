'use strict';
/*
 * Open Workbench · 数字分身策略与硬规则（纯函数，无 I/O）
 *
 * 对应 docs/business/twin-management-requirements.md §9 硬规则：
 *   H1 客户群默认草稿放行；P0 未开自动回复白名单 —— 绑定模式只允许 draft
 *   H2 L3 私有数据不进客户群；内部群需 owner 显式开启
 *   H5 报价 / 承诺 / POC / 合同问题不直接回答 —— 命中即拦截转人工
 *   H6 工具只允许只读白名单，写工具一律不进入工具集
 *   H11 挂载不得超出能力声明；范围只能收窄
 *   H12 客户群禁止物化 L2/L3
 * 另含能力声明 / 行为口径 / 运行配置的表单校验与版本号推导。
 */

const GRADES = ['L1', 'L2', 'L3'];
const KINDS = ['fact', 'kb', 'case', 'group', 'persona', 'tool'];
const MOUNT_MODES = ['materialize', 'live'];
const MODES = ['draft'];                 /* P0：自动回复白名单未开 */
const TRIGGERS = ['at', 'keyword', 'all'];
const ROLES = ['presales', 'delivery', 'product', 'success'];
const NODES = ['local', 'macmini', 'ecs'];
const PROHIBITED_KEYS = ['quote', 'commit', 'poc'];

/* 只读低风险工具白名单（服务 → 工具）；写工具与经营/报价类工具永不入库 */
const TOOL_WHITELIST = Object.freeze({
  'kb.search': '知识库检索（只读）',
  'case.search': '案例检索（只读）',
  'fact.customer': '客户事实卡（只读）',
  'ontology.read': '本体只读查询'
});

const CTRL = /[\0\r\n\t<>]/;

/* 口径红线：报价 / 承诺 / POC / 合同。宁可多拦，不放过。 */
const INTERCEPTS = [
  { tag: 'quote', re: /报价|价格|单价|总价|总报价|多少钱|费用|收费|计费|付费|折扣|优惠|打折|预算|成本价|成本|降价|最低价|折扣价/i, note: '命中报价/成本类问题' },
  { tag: 'commit', re: /承诺|保证|包过|一定能|确保|保底|赔付|服务等级|SLA|交付时间|上线时间|工期|验收时间|响应时间/i, note: '命中承诺/交付类问题' },
  { tag: 'poc', re: /POC|PoC|概念验证|试点|试用环境|测试环境|免费试用/i, note: '命中 POC/试点类问题' },
  { tag: 'commit', re: /合同|签约|签单|盖章|协议|付款|回款|招投标|投标/i, note: '命中合同/商务类问题' }
];

function txt(v, max) { return typeof v === 'string' ? v.trim().slice(0, max || 2000) : ''; }
function str(v, max) { return typeof v === 'string' && v.length <= (max || 200) && !CTRL.test(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function checkIntercept(text) {
  const s = String(text || '');
  const tags = [];
  let note = '';
  for (const r of INTERCEPTS) {
    if (r.re.test(s)) { if (tags.indexOf(r.tag) < 0) tags.push(r.tag); if (!note) note = r.note; }
  }
  return { hit: tags.length > 0, tags: tags, note: note };
}

/* H4：群内必须明示 AI 身份。缺标记就补一句，不覆盖正文。 */
function ensureDisclosure(text) {
  const s = String(text || '').trim();
  if (!s) return s;
  if (/AI\s*助手|人工智能助手|数字分身|智能助手|AI\s*生成|机器人/i.test(s)) return s;
  return s + '\n\n（本消息由 AI 助手生成，重要信息请与真人确认）';
}

function versionParts(v) {
  const m = /^v?(\d{1,3})\.(\d{1,3})$/.exec(String(v || ''));
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}
function nextVersion(current, bump) {
  const p = versionParts(current);
  if (!p) return 'v1.0';
  if (bump === 'major') return 'v' + (p.major + 1) + '.0';
  if (bump === 'minor') return 'v' + p.major + '.' + (p.minor + 1);
  return 'v' + p.major + '.' + (p.minor + 1);
}

function validateCapability(cap) {
  const errors = [];
  const c = cap && typeof cap === 'object' ? cap : {};
  if (GRADES.indexOf(c.gradeCap) < 0) errors.push({ code: 'grade_cap_invalid', note: '分级上限必须是 L1/L2/L3' });
  const items = arr(c.items);
  if (!items.length) errors.push({ code: 'items_empty', note: '至少声明一项可挂载目录' });
  if (items.length > 200) errors.push({ code: 'items_too_many', note: '可挂载目录最多 200 项' });
  const seen = new Set();
  const clean = [];
  items.forEach((it, i) => {
    const one = { errors: [] };
    if (!isObj(it)) { errors.push({ code: 'item_invalid', note: '第 ' + (i + 1) + ' 项不是对象', index: i }); return; }
    const kind = txt(it.kind, 20), ref = txt(it.ref, 300);
    if (KINDS.indexOf(kind) < 0) one.errors.push('kind 非受控枚举');
    if (!ref || !str(ref, 300)) one.errors.push('ref 缺失或含控制字符');
    if (GRADES.indexOf(it.sensitivity) < 0) one.errors.push('sensitivity 非 L1/L2/L3');
    else if (GRADES.indexOf(it.sensitivity) > GRADES.indexOf(c.gradeCap)) one.errors.push('敏感级超过能力上限 ' + c.gradeCap);
    if (kind === 'tool' && !TOOL_WHITELIST[ref]) one.errors.push('工具不在只读白名单');
    const scope = isObj(it.scope) ? it.scope : {};
    for (const k of Object.keys(scope)) {
      if (!Array.isArray(scope[k])) one.errors.push('scope.' + k + ' 必须是数组');
      else if (scope[k].some(v => !str(v, 300))) one.errors.push('scope.' + k + ' 含非法值');
    }
    const key = kind + '|' + ref + '|' + JSON.stringify(scope);
    if (seen.has(key)) one.errors.push('重复的目录项');
    seen.add(key);
    if (one.errors.length) errors.push({ code: 'item_invalid', note: '第 ' + (i + 1) + ' 项：' + one.errors.join('；'), index: i });
    else clean.push({ kind: kind, ref: ref, name: txt(it.name, 120), scope: scope, sensitivity: it.sensitivity, refreshable: it.refreshable !== false, charCount: Number(it.charCount) || 0 });
  });
  return { ok: errors.length === 0, errors: errors, gradeCap: c.gradeCap, items: clean, allowL3: c.allowL3 === true };
}

function validateBehavior(b) {
  const errors = [];
  const v = isObj(b) ? b : {};
  if (v.tone != null && !str(v.tone, 60)) errors.push('语气描述非法');
  if (v.language != null && ['zh', 'en'].indexOf(v.language) < 0) errors.push('语言仅支持 zh/en');
  const maxChars = v.maxChars == null ? 600 : Number(v.maxChars);
  if (!(maxChars >= 50 && maxChars <= 1200)) errors.push('回答长度需在 50–1200 字');
  if (v.citeRequired !== true) errors.push('必须开启引用要求');
  const prohibited = arr(v.prohibited).map(x => txt(x, 20));
  for (const k of PROHIBITED_KEYS) {
    if (prohibited.indexOf(k) < 0) errors.push('禁止事项必须包含 ' + k);
  }
  if (!txt(v.escalation, 200)) errors.push('升级规则必填');
  return { ok: errors.length === 0, errors: errors };
}

function validateRuntime(r) {
  const errors = [];
  const v = isObj(r) ? r : {};
  if (!str(v.model, 80) || !String(v.model || '').trim()) errors.push('模型必填');
  const turns = Number(v.maxTurns == null ? 6 : v.maxTurns);
  if (!(turns >= 1 && turns <= 20)) errors.push('最大轮次需在 1–20');
  const timeout = Number(v.timeoutMs == null ? 20000 : v.timeoutMs);
  if (!(timeout >= 1000 && timeout <= 120000)) errors.push('超时需在 1s–120s');
  const conc = Number(v.concurrency == null ? 1 : v.concurrency);
  if (!(conc >= 1 && conc <= 10)) errors.push('并发需在 1–10');
  const cap = Number(v.dailyTokenCap);
  if (!(cap > 0)) errors.push('成本上限（dailyTokenCap）必填');
  if (v.node != null && NODES.indexOf(v.node) < 0) errors.push('常驻节点非法');
  return { ok: errors.length === 0, errors: errors };
}

function scopeWithin(declared, selected) {
  const d = isObj(declared) ? declared : {};
  const s = isObj(selected) ? selected : {};
  const bad = [];
  for (const k of Object.keys(s)) {
    const dv = arr(d[k]);
    for (const v of arr(s[k])) {
      if (dv.indexOf(v) < 0) bad.push(k + ':' + v);
    }
  }
  return { ok: bad.length === 0, bad: bad };
}

/* selection: [{itemId, mountMode, scope, effectiveTo}] */
function validateSelection(d) {
  const o = d || {};
  const cap = o.capability;
  const groupType = o.groupType === 'customer' ? 'customer' : 'internal';
  const errors = [];
  const items = [];
  if (!cap || !arr(cap.items).length) return { ok: false, errors: [{ code: 'capability_missing', note: '缺少能力声明' }], items: [] };
  const map = new Map(cap.items.map(it => [it.id, it]));
  const seen = new Set();
  for (const raw of arr(o.selection)) {
    if (!isObj(raw)) { errors.push({ code: 'selection_invalid', note: '挂载项不是对象' }); continue; }
    const item = map.get(String(raw.itemId || ''));
    if (!item) { errors.push({ code: 'not_declared', note: '挂载项不在能力声明内：' + String(raw.itemId || '').slice(0, 40) }); continue; }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const mode = MOUNT_MODES.indexOf(raw.mountMode) >= 0 ? raw.mountMode : 'live';
    if (GRADES.indexOf(item.sensitivity) < 0) { errors.push({ code: 'sensitivity_invalid', note: '挂载项分级非法' }); continue; }
    if (groupType === 'customer' && item.sensitivity === 'L3') {
      errors.push({ code: 'l3_in_customer_group', note: 'L3 个人私有数据不得进入客户群：' + item.ref });
      continue;
    }
    if (groupType === 'customer' && mode === 'materialize' && item.sensitivity !== 'L1') {
      errors.push({ code: 'materialize_not_allowed', note: '客户群禁止物化挂载 L2/L3：' + item.ref });
      continue;
    }
    if (groupType === 'internal' && item.sensitivity === 'L3' && !cap.allowL3) {
      errors.push({ code: 'l3_requires_owner', note: 'L3 目录需分身 owner 显式开启后才能挂载：' + item.ref });
      continue;
    }
    const sc = scopeWithin(item.scope, raw.scope);
    if (!sc.ok) { errors.push({ code: 'scope_out_of_bounds', note: '挂载范围超出能力声明：' + sc.bad.join(', ').slice(0, 120) }); continue; }
    items.push({
      itemId: item.id, mountMode: mode, scope: isObj(raw.scope) ? raw.scope : {},
      effectiveFrom: Number(raw.effectiveFrom) || 0, effectiveTo: Number(raw.effectiveTo) || 0,
      item: item
    });
  }
  return { ok: errors.length === 0, errors: errors, items: items, groupType: groupType };
}

function validateBinding(d) {
  const o = d || {};
  const errors = [];
  if (!str(o.convId, 120) || !String(o.convId || '').trim()) errors.push('群会话 ID 必填');
  if (o.groupType !== 'internal') errors.push('P0 仅支持内部群入驻（客户群需合规评估）');
  if (MODES.indexOf(o.mode) < 0) errors.push('P0 授权模式仅支持草稿放行（draft）');
  if (TRIGGERS.indexOf(o.trigger) < 0) errors.push('触发方式非法');
  if (o.trigger === 'keyword' && !arr(o.keywords).length) errors.push('关键词触发需配置关键词');
  const rl = Number(o.rateLimit == null ? 6 : o.rateLimit);
  if (!(rl >= 1 && rl <= 60)) errors.push('速率限制需在 1–60 次/分钟');
  const mc = Number(o.maxReplyChars == null ? 600 : o.maxReplyChars);
  if (!(mc >= 50 && mc <= 1200)) errors.push('最大回复长度需在 50–1200 字');
  if (o.quietHours != null && o.quietHours !== '' && !quietWindow(o.quietHours)) errors.push('静默时段格式应为 HH:MM-HH:MM');
  return { ok: errors.length === 0, errors: errors };
}

function quietWindow(spec) {
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(String(spec || ''));
  if (!m) return null;
  const a = Number(m[1]) * 60 + Number(m[2]), b = Number(m[3]) * 60 + Number(m[4]);
  if (a > 1439 || b > 1439) return null;
  return { start: a, end: b };
}
function inQuietHours(spec, date) {
  const w = quietWindow(spec);
  if (!w) return false;
  const d = date || new Date();
  const cur = d.getHours() * 60 + d.getMinutes();
  return w.start <= w.end ? (cur >= w.start && cur < w.end) : (cur >= w.start || cur < w.end);
}

/* 触发判定：默认「仅 @」 */
function triggered(binding, msg) {
  if (!binding) return false;
  const m = msg || {};
  if (binding.trigger === 'at') return m.atMe === true;
  if (binding.trigger === 'keyword') {
    const s = String(m.text || '');
    return arr(binding.keywords).some(k => k && s.indexOf(k) >= 0);
  }
  return binding.trigger === 'all';
}

function canView(actor, twin) {
  if (!twin) return false;
  if (!actor) return true; /* 本机桥回环请求按设备 owner 处理（见 access 说明） */
  if (!twin.ownerUid) return true;
  return actor === twin.ownerUid || actor === twin.oncallUid;
}
function canManage(actor, twin) {
  if (!twin) return false;
  if (!actor || !twin.ownerUid) return true;
  return actor === twin.ownerUid;
}

/* 回答可用性：必须带引用、不超长、非空；口径命中直接不可用 */
function answerUsable(text, citations, maxChars) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, code: 'empty_answer' };
  if (s.length > Math.max(50, Number(maxChars) || 600)) return { ok: false, code: 'too_long' };
  if (!arr(citations).length) return { ok: false, code: 'no_citation' };
  const hit = checkIntercept(s);
  if (hit.hit) return { ok: false, code: 'policy_intercept', tags: hit.tags };
  return { ok: true, text: ensureDisclosure(s) };
}

module.exports = {
  GRADES, KINDS, MOUNT_MODES, MODES, TRIGGERS, ROLES, NODES, PROHIBITED_KEYS, TOOL_WHITELIST,
  checkIntercept, ensureDisclosure, versionParts, nextVersion,
  validateCapability, validateBehavior, validateRuntime, validateSelection, validateBinding,
  scopeWithin, quietWindow, inQuietHours, triggered, canView, canManage, answerUsable
};
