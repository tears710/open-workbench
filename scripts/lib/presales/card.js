'use strict';
/*
 * 方案工坊 · 需求卡
 *
 * 输入只有听记快照里的「摘要 + 待办」（tools/fetch/minutes_fetch.js 已明确不取转写原文）。
 * 模型只在本机跑（ai.askJson localOnly），输出经白名单归一后才能进入人工确认环节。
 * 需求卡默认不含个人姓名：已知参会人/发起人统一替换为角色，客户与业务信息保留。
 */
const crypto = require('crypto');

const PRIORITY = { high: '高', medium: '中', low: '低' };
const PRIORITY_ALIAS = {
  high: 'high', h: 'high', '高': 'high', '紧急': 'high',
  medium: 'medium', m: 'medium', '中': 'medium', '一般': 'medium',
  low: 'low', l: 'low', '低': 'low'
};

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function oneLine(s, n) { return clip(s, n).replace(/\s+/g, ' '); }
function arr(v) { return Array.isArray(v) ? v : []; }
function strs(v, n, max) {
  return arr(v).map(x => oneLine(x, n)).filter(Boolean).slice(0, max || 12);
}
function hash(text) { return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 12); }

/* 已知姓名一律换成角色，避免把参会人带进派发正文 */
function maskNames(text, names) {
  let s = String(text == null ? '' : text);
  (names || []).forEach(name => {
    const n = String(name || '').trim();
    if (n.length >= 2) s = s.split(n).join('某同事');
  });
  return s;
}
function namesOf(minute) {
  return Array.from(new Set([minute && minute.creator].concat(arr(minute && minute.participants)).filter(Boolean)));
}

function summaryOf(minute) { return String((minute && minute.summary) || ''); }

/* 摘要里夹带的元信息（议题数 / 时长 / 时间戳）不进入需求卡 */
function cleanSummary(minute) {
  return maskNames(summaryOf(minute), namesOf(minute))
    .split('\n')
    .map(l => l.replace(/^\s*🕒.*$/g, '').replace(/^\s*\*\*议题数\*\*.*$/g, '').replace(/^\s*\*\*听记时长\*\*.*$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sentenceList(text, max) {
  const raw = String(text || '').replace(/[#>*`|]/g, ' ').replace(/\s+/g, ' ');
  return raw.split(/(?<=[。！？；!?;])/).map(s => s.trim()).filter(s => s.length >= 6).slice(0, max || 10);
}

/* 无模型时的确定性兜底：从摘要标题、列表与待办里抽出可编辑的初稿 */
function fallbackCard(minute) {
  const m = minute || {};
  const summary = cleanSummary(m);
  const lines = summary.split('\n').map(l => l.trim()).filter(Boolean);
  const bullets = lines
    .filter(l => /^(\d+[.)]|[-*+]|>)\s+/.test(l))
    .map(l => l.replace(/^(\d+[.)]|[-*+]|>)\s+/, '').replace(/\*\*/g, '').trim())
    .filter(l => l.length >= 8);
  const reqs = bullets.slice(0, 8).map((need, i) => ({
    need: oneLine(need, 160),
    priority: i < 2 ? 'high' : 'medium',
    evidence: '摘要摘录'
  }));
  const pains = sentenceList(summary, 20)
    .filter(s => /(不足|缺失|风险|成本|困难|问题|挑战|不支持|无法|停维护|周期长|不稳定)/.test(s))
    .slice(0, 5);
  const goals = sentenceList(summary, 12)
    .filter(s => /(目标|需要|希望|要求|确认|验收|支持)/.test(s))
    .slice(0, 4);
  const directionLine = lines.find(l => !/^#/.test(l) && !/^(\d+[.)]|[-*+])/.test(l) && l.length >= 12) || m.title || '';
  return sanitizeCard({
    customer: '',
    industry: '',
    background: oneLine(lines.filter(l => !/^#/.test(l)).slice(0, 3).join(' '), 600),
    goals: goals.length ? goals : [oneLine(m.title || '客户会议需求澄清', 80)],
    painPoints: pains,
    requirements: reqs,
    currentState: [],
    proposal: { direction: oneLine(directionLine.replace(/^#+\s*/, ''), 120), modules: [], differentiators: [] },
    stakeholders: [],
    risks: pains.slice(0, 3),
    openQuestions: [],
    nextActions: arr(m.todos).map(t => ({ text: oneLine(maskNames(t && t.text, namesOf(m)), 160), ownerRole: '' })).filter(t => t.text).slice(0, 8)
  }, m, { fallback: true });
}

/* 模型提示词：结构固定、证据可回溯、不写个人姓名、不编造数字 */
function buildPrompt(minute) {
  const summary = cleanSummary(minute).slice(0, 6000);
  const todos = arr(minute && minute.todos).map(t => '- ' + oneLine(maskNames(t && t.text, namesOf(minute)), 160)).filter(x => x !== '- ').join('\n');
  return [
    '你是阿里云售前解决方案架构师。请把一场客户会议的 AI 听记摘要，整理成可交付给方案小队的需求卡。',
    '',
    '硬性要求：',
    '1. 只依据给出的摘要与待办，不编造客户、金额、时间、产品规格；信息不足就留空或写“待确认”。',
    '2. 不写任何个人姓名（包括发言人、参会人）；需要指代时用“客户业务负责人”“技术负责人”“我方售前”等角色。',
    '3. 需求必须是客户侧的业务/技术诉求，不要把我方动作写成客户需求。',
    '4. evidence 只放摘要中的短句摘录或“推断”，不得写外部知识。',
    '5. 最多 8 条需求、6 条目标、6 条痛点；每条不超过 80 个汉字，宁可少而准。',
    '',
    '只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。结构如下：',
    '{"customer":"客户名或空","industry":"行业或空","background":"会议背景，2-3 句",',
    '"goals":["业务目标"],"painPoints":["现状痛点"],',
    '"requirements":[{"need":"需求","priority":"high|medium|low","evidence":"摘要摘录/推断"}],',
    '"currentState":["现状事实"],',
    '"proposal":{"direction":"建议方案方向，一句话","modules":[{"name":"能力模块","role":"解决什么"}],"differentiators":["为什么适合该客户"]},',
    '"stakeholders":[{"role":"角色","concern":"关注点"}],"risks":["风险"],"openQuestions":["待确认问题"],',
    '"nextActions":[{"text":"下一步动作","ownerRole":"客户/售前/产品/交付"}]}',
    '',
    '会议标题：' + oneLine(minute && minute.title, 120),
    '会议时间：' + String((minute && minute.startTime) || '').slice(0, 19).replace('T', ' '),
    '',
    'AI 摘要：',
    summary || '（无摘要）',
    '',
    '听记待办：',
    todos || '（无）'
  ].join('\n');
}

function priorities(v) { return PRIORITY_ALIAS[String(v || '').trim().toLowerCase()] || 'medium'; }

/* 白名单归一：所有字段截断、数组限长，来源字段一律以服务端快照为准 */
function sanitizeCard(input, minute, opts) {
  const x = input && typeof input === 'object' ? input : {};
  const o = opts || {};
  const m = minute || {};
  const proposal = x.proposal && typeof x.proposal === 'object' ? x.proposal : {};
  const rawReqs = arr(x.requirements).slice(0, 10).map(r => {
    if (typeof r === 'string') return { need: oneLine(r, 160), priority: 'medium', evidence: '' };
    return {
      need: oneLine(r && r.need, 160),
      priority: priorities(r && r.priority),
      evidence: oneLine(r && r.evidence, 120)
    };
  }).filter(r => r.need);
  const card = {
    customer: oneLine(x.customer, 60),
    /* 行业为空时显式标注待确认：表单里空着容易被当成漏项，也不写臆测值 */
    industry: oneLine(x.industry, 40) || '待确认',
    background: clip(x.background, 600),
    goals: strs(x.goals, 100, 6),
    painPoints: strs(x.painPoints, 120, 6),
    requirements: rawReqs,
    currentState: strs(x.currentState, 120, 8),
    proposal: {
      direction: oneLine(proposal.direction, 160),
      modules: arr(proposal.modules).slice(0, 8).map(v => ({
        name: oneLine(v && v.name, 40),
        role: oneLine(v && v.role, 100)
      })).filter(v => v.name),
      differentiators: strs(proposal.differentiators, 120, 6)
    },
    stakeholders: arr(x.stakeholders).slice(0, 8).map(v => ({
      role: oneLine(v && v.role, 40),
      concern: oneLine(v && v.concern, 100)
    })).filter(v => v.role),
    risks: strs(x.risks, 120, 6),
    openQuestions: strs(x.openQuestions, 120, 8),
    nextActions: arr(x.nextActions).slice(0, 8).map(v => ({
      text: oneLine(v && v.text, 160),
      ownerRole: oneLine(v && v.ownerRole, 30)
    })).filter(v => v.text),
    source: {
      minuteId: String(m.id || '').slice(0, 80),
      minuteTitle: oneLine(m.title, 120),
      meetingAt: String(m.startTime || '').slice(0, 40),
      url: /^https:\/\//.test(String(m.url || '')) ? String(m.url).slice(0, 512) : '',
      summaryHash: hash(summaryOf(m)),
      summaryChars: summaryOf(m).length
    },
    meta: {
      generatedAt: new Date().toISOString(),
      engine: oneLine(o.engine, 40),
      model: oneLine(o.model, 60),
      fallback: o.fallback === true
    }
  };
  if (!card.requirements.length && card.goals.length) {
    card.requirements = card.goals.slice(0, 4).map((g, i) => ({ need: g, priority: i ? 'medium' : 'high', evidence: '目标推导' }));
  }
  return card;
}

function isUsable(card) {
  return !!(card && (card.requirements.length || card.goals.length || card.background));
}

function buildIssueTitle(card) {
  const subject = oneLine(card && card.customer, 30) || '待确认客户';
  const need = oneLine(card && (card.goals[0] || (card.requirements[0] && card.requirements[0].need) || ''), 44);
  return clip('[售前方案] ' + subject + (need ? ' · ' + need : ''), 90);
}

function bullet(list, format) {
  const rows = arr(list).map(format).filter(Boolean);
  return rows.length ? rows.map(x => '- ' + x).join('\n') : '- 待确认';
}

/* 派发到 Multica 的正文：只有人工确认后的需求卡，不含摘要原文与参会人 */
function renderIssueDescription(card, extra) {
  const c = card || {};
  const e = extra || {};
  const src = c.source || {};
  const reqRows = arr(c.requirements).map((r, i) => {
    const p = PRIORITY[r.priority] || '中';
    return (i + 1) + '. [' + p + '] ' + r.need + (r.evidence ? '（依据：' + r.evidence + '）' : '');
  });
  const modRows = arr(c.proposal && c.proposal.modules).map(m => m.name + (m.role ? '：' + m.role : ''));
  const lines = [
    '## 需求卡（本人已确认）',
    '',
    '- 客户：' + (c.customer || '待确认'),
    '- 行业：' + (c.industry || '待确认'),
    '- 会议：' + (src.minuteTitle || '—') + (src.meetingAt ? '（' + String(src.meetingAt).slice(0, 16).replace('T', ' ') + '）' : ''),
    '- 来源：钉钉 AI 听记' + (src.url ? '（内部链接，仅供本人回溯）' : ''),
    '',
    '## 背景',
    '',
    c.background || '待补充。',
    '',
    '## 业务目标',
    '',
    bullet(c.goals, g => g),
    '',
    '## 现状与痛点',
    '',
    bullet(c.painPoints, p => p),
    '',
    '## 需求清单',
    '',
    reqRows.length ? reqRows.join('\n') : '- 待确认',
    '',
    '## 建议方案方向',
    '',
    (c.proposal && c.proposal.direction) || '待方案小队补充。',
    '',
    '能力模块：',
    '',
    bullet(modRows, m => m),
    '',
    '适配理由：',
    '',
    bullet(c.proposal && c.proposal.differentiators, d => d),
    '',
    '## 关键角色与关注点',
    '',
    bullet(c.stakeholders, s => s.role + '：' + (s.concern || '待确认')),
    '',
    '## 风险与待确认',
    '',
    bullet(arr(c.risks).map(r => '风险：' + r).concat(arr(c.openQuestions).map(q => '待确认：' + q)), x => x),
    '',
    '## 下一步',
    '',
    bullet(c.nextActions, n => n.text + (n.ownerRole ? '（' + n.ownerRole + '）' : '')),
    '',
    '---',
    '',
    '## 交给方案小队',
    '',
    '请按小队门禁产出对客方案：先给页清单与结论句，再构建 Deck，配图后验收。',
    '要求：结论先行、不写内部背景与个人姓名、不编造数字；缺口标「待补」。',
    e.note ? '\n' + e.note : ''
  ];
  return lines.join('\n');
}

module.exports = {
  PRIORITY, clip, oneLine, hash, maskNames, cleanSummary, fallbackCard, buildPrompt,
  sanitizeCard, isUsable, buildIssueTitle, renderIssueDescription
};
