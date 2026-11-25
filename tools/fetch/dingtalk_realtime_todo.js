#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULTS = Object.freeze({
  eventsDir: path.join(ROOT, 'data', 'dingtalk-events'),
  dingtalkFile: path.join(ROOT, 'data', 'dingtalk.json'),
  outputDir: path.join(ROOT, 'data'),
  stateFile: path.join(ROOT, 'data', 'dingtalk-realtime.state.json')
});
const GROUP_EVENT_TYPES = new Set([
  'user_im_message_receive_group_all',
  'user_im_message_receive_at'
]);
const AT_EVENT_TYPE = 'user_im_message_receive_at';
const STATE_LIMIT = 5000;
const CANDIDATE_LIMIT = 500;
const LEDGER_LIMIT = 1000;
const SUMMARY_LIMIT = 500;
const VERSION = 1;

const STRONG_REQUEST_WORDS = [
  '请跟进', '请确认', '需要你', '麻烦', '帮忙', '能否', '可否', '请', '需要'
];
const ACTION_WORDS = [
  '跟进', '确认', '提供', '评估', '处理', '回复', '排期', '推动', '验证', '发送', '同步'
];
const RISK_WORDS = [
  '故障', '异常', '投诉', '阻塞', '延期', '不可用', '报错', 'SLA', '宕机', '风险'
];
const OPPORTUNITY_WORDS = [
  'POC', '扩容', '预算', '采购', '招标', '立项', '报价', '上线', '合作', '需求'
];
/* 模型资源需求词（MaaS 报备触发信号）：只收额度 / 限流 / 通路类硬信号。
 * 「扩容 / 上量 / 需求」这类通用商机词不收——它们已在 OPPORTUNITY_WORDS，
 * 混进来会把普通机会误判成报备需求，页面缺口清单就失真了。 */
const MODEL_DEMAND_WORDS = [
  '限流', '提额', '提升额度', '配额', '额度', '报备', 'rpm', 'tpm', 'ptu',
  '并发', '排队', '调用量', 'tokens', '开通模型', '模型权限', '白名单'
];
/* 百炼在售模型族（点名模型即带出报备对象）；显式族前缀 + \b 边界，避免误吃普通英文词 */
const MODEL_NAME_RE = /\b(?:qwen[\w.-]*|glm-[\d.]+|deepseek[\w.-]*|wan\d[\w.-]*|kimi[\w.-]*|fun-[\w-]+|text-embedding-v\d[\w.-]*|paraformer[\w.-]*|qvq-?[\w.-]*)/gi;
const MODEL_LIMIT = 5;
const NEGATED_ACTION_CLAUSE_RE = /(?:请\s*(?:不要|勿)|不要|不需要|无需|不用(?:再)?|不必(?:再)?|暂不|先不用)\s*(?:再\s*)?(?:跟进|回复|处理|同步|确认|发送|提供|评估|排期|推动|验证)/i;
const COMPLETED_CLAUSE_RE = /(?:已经|已)(?:处理完毕|解决|恢复|关闭|完成|处理)(?:完毕)?/i;
const SENSITIVE_KEY_RE = /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|session[-_]?token|token|secret|app[-_]?secret|client[-_]?secret|private[-_]?key|credential(?:s)?|password|passwd|cookie|set[-_]?cookie|authorization|api[-_]?key|x[-_]?api[-_]?key|apikey|stdout|stderr)$/i;
const SENSITIVE_INLINE_RE = /["']?\b(?:access[-_]?token|refresh[-_]?token|id[-_]?token|session[-_]?token|token|secret|app[-_]?secret|client[-_]?secret|private[-_]?key|credential(?:s)?|password|passwd|cookie|set[-_]?cookie|authorization|api[-_]?key|x[-_]?api[-_]?key|apikey|stdout|stderr)\b["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]*)/gi;
const AUTH_HEADER_RE = /\b(?:proxy[-_ ]?)?authorization\s*[:=][^\r\n]*/gi;
const COOKIE_HEADER_RE = /\b(?:set[-_ ]?cookie|cookie)\s*[:=][^\r\n]*/gi;
const PEM_BLOCK_RE = /-----BEGIN [^-\r\n]+-----[\s\S]*?-----END [^-\r\n]+-----/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

function nowIso(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value == null ? new Date() : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

function cleanScalar(value, limit = SUMMARY_LIMIT) {
  return String(value == null ? '' : value)
    .replace(PEM_BLOCK_RE, '[已脱敏]')
    .replace(AUTH_HEADER_RE, '[已脱敏]')
    .replace(COOKIE_HEADER_RE, '[已脱敏]')
    .replace(BEARER_RE, '[已脱敏]')
    .replace(SENSITIVE_INLINE_RE, '[已脱敏]')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function collectContent(value, output, depth = 0) {
  if (depth > 4 || value == null) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length > 1) {
      try {
        collectContent(JSON.parse(trimmed), output, depth + 1);
        return;
      } catch {
        // Ordinary text that merely starts like JSON is handled as a scalar.
      }
    }
    output.push(value);
    return;
  }
  if (typeof value === 'number') {
    output.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    value.slice(0, 20).forEach(item => collectContent(item, output, depth + 1));
    return;
  }
  if (typeof value !== 'object') return;

  const preferred = ['text', 'content', 'plainText', 'title', 'msgContent'];
  const preferredEntries = preferred.filter(key => Object.hasOwn(value, key) && !SENSITIVE_KEY_RE.test(key));
  if (preferredEntries.length) {
    preferredEntries.forEach(key => collectContent(value[key], output, depth + 1));
  }
}

function contentSummary(value) {
  const parts = [];
  collectContent(value, parts);
  return cleanScalar(parts.join(' '), SUMMARY_LIMIT);
}

function normalizeTime(value) {
  if (value == null || value === '') return '';
  let date;
  if (typeof value === 'number' || /^\d{10,13}$/.test(String(value))) {
    let numeric = Number(value);
    if (numeric < 1e12) numeric *= 1000;
    date = new Date(numeric);
  } else {
    date = new Date(String(value));
  }
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, reason: 'event_not_object' };
  }
  const type = cleanScalar(raw.type, 100);
  const conversationId = cleanScalar(raw.conversation_id, 300);
  const messageId = cleanScalar(raw.message_id, 300);
  const summary = contentSummary(raw.content);
  const sourceAt = normalizeTime(raw.event_time || raw.create_time || raw.timestamp);
  const eventId = cleanScalar(raw.event_id, 300);

  if (!GROUP_EVENT_TYPES.has(type)) return { valid: false, reason: 'unsupported_event_type' };
  if (!conversationId) return { valid: false, reason: 'missing_conversation_id' };
  if (!messageId) return { valid: false, reason: 'missing_message_id' };
  if (!summary) return { valid: false, reason: 'missing_content' };
  if (!sourceAt) return { valid: false, reason: 'missing_event_time' };

  return {
    valid: true,
    type,
    eventId,
    messageId,
    conversationId,
    sender: cleanScalar(raw.sender, 200),
    senderOpenDingTalkId: cleanScalar(raw.sender_open_dingtalk_id, 300),
    contentSummary: summary,
    sourceAt,
    atMe: type === AT_EVENT_TYPE,
    dedupeKey: messageId ? `message:${messageId}` : `event:${eventId}`
  };
}

function findMatchedWords(text, words) {
  const lower = text.toLocaleLowerCase('zh-CN');
  return words.filter(word => lower.includes(word.toLocaleLowerCase('zh-CN')));
}

function intentText(text) {
  return String(text || '')
    .split(/[，,。；;！？!?\r\n]+/)
    .map(clause => clause.trim())
    .filter(clause => clause
      && !COMPLETED_CLAUSE_RE.test(clause)
      && !NEGATED_ACTION_CLAUSE_RE.test(clause))
    .join(' ');
}

function extractDueHint(text) {
  const patterns = [
    /(?:今天|今日|明天|明日|后天)(?:上午|中午|下午|晚上|晚间|下班前|\d{1,2}(?::\d{2})?点?(?:前|之前)?)?/,
    /(?:本周|这周|下周|下星期|本星期|星期|周)[一二三四五六日天](?:上午|中午|下午|晚上|下班前|\d{1,2}(?::\d{2})?点?(?:前|之前)?)?/,
    /\d{1,2}月\d{1,2}日?(?:上午|中午|下午|晚上|\d{1,2}(?::\d{2})?点?)?(?:前|之前|截止)?/,
    /\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:前|之前|截止)?/,
    /(?:月底|月末|本月底|本月末|季度末|年底|年末|下班前|尽快|本周内|下周内|\d{1,2}点(?:前|之前)?)/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return cleanScalar(match[0], 80);
  }
  return '';
}

/* 点名模型抽取：去重、去尾部标点、封顶 MODEL_LIMIT 个（报备口径「一单一模型」，页面按模型名对齐报备单） */
function extractModels(text) {
  const re = new RegExp(MODEL_NAME_RE.source, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const v = cleanScalar(m[0].replace(/[.,;:、。]+$/, ''), 64);
    if (v.length >= 4 && !out.some(x => x.toLowerCase() === v.toLowerCase())) out.push(v);
    if (out.length >= MODEL_LIMIT) break;
  }
  return out;
}

function uniqueSorted(values) {
  return [...new Set((values || []).filter(Boolean))].sort((left, right) => String(left).localeCompare(String(right), 'zh-CN'));
}

function mergeEvidence(...items) {
  return items.reduce((merged, item) => ({
    atMe: merged.atMe || !!(item && item.atMe),
    requestMatches: uniqueSorted([...merged.requestMatches, ...((item && item.requestMatches) || [])]),
    actionMatches: uniqueSorted([...merged.actionMatches, ...((item && item.actionMatches) || [])]),
    dueHints: uniqueSorted([...merged.dueHints, ...((item && item.dueHints) || [])]),
    riskMatches: uniqueSorted([...merged.riskMatches, ...((item && item.riskMatches) || [])]),
    opportunityMatches: uniqueSorted([...merged.opportunityMatches, ...((item && item.opportunityMatches) || [])]),
    maasMatches: uniqueSorted([...merged.maasMatches, ...((item && item.maasMatches) || [])]),
    models: uniqueSorted([...merged.models, ...((item && item.models) || [])]).slice(0, MODEL_LIMIT)
  }), {
    atMe: false,
    requestMatches: [],
    actionMatches: [],
    dueHints: [],
    riskMatches: [],
    opportunityMatches: [],
    maasMatches: [],
    models: []
  });
}

function analysisFromEvidence(input) {
  const evidence = mergeEvidence(input);
  const reasons = [];
  let score = 0;
  if (evidence.atMe) {
    score += 3;
    reasons.push('@我 +3');
  }
  if (evidence.requestMatches.length) {
    score += 2;
    reasons.push(`强请求词（${evidence.requestMatches.join('、')}） +2`);
  }
  if (evidence.actionMatches.length) {
    score += 1;
    reasons.push(`行动词（${evidence.actionMatches.join('、')}） +1`);
  }
  if (evidence.dueHints.length) {
    score += 1;
    reasons.push(`截止时间（${evidence.dueHints.join('、')}） +1`);
  }
  if (evidence.riskMatches.length) {
    score += 2;
    reasons.push(`风险词（${evidence.riskMatches.join('、')}） +2`);
  }
  if (evidence.opportunityMatches.length) {
    score += 2;
    reasons.push(`机会词（${evidence.opportunityMatches.join('、')}） +2`);
  }
  if (evidence.maasMatches.length) {
    score += 2;
    reasons.push(`模型资源词（${evidence.maasMatches.join('、')}） +2`);
  }
  if (evidence.models.length) {
    score += 1;
    reasons.push(`点名模型（${evidence.models.join('、')}） +1`);
  }

  let category = 'request';
  if (evidence.riskMatches.length) category = 'risk';
  else if (evidence.maasMatches.length) category = 'maas';
  else if (evidence.opportunityMatches.length) category = 'opportunity';
  else if (evidence.atMe && !evidence.requestMatches.length && !evidence.actionMatches.length) category = 'mention';

  return {
    score,
    category,
    priority: score >= 6 ? 'high' : score >= 4 ? 'medium' : score >= 3 ? 'low' : null,
    reasons,
    dueHint: evidence.dueHints.join('、'),
    atMe: evidence.atMe,
    /* 模型资源需求自带处置动作（去报备），即使没点名 @我 / 没带请求词也要进候选 */
    eligible: score >= 3 && (evidence.atMe || evidence.requestMatches.length > 0
      || evidence.actionMatches.length > 0 || evidence.maasMatches.length > 0),
    evidence
  };
}

function scoreEvent(normalized) {
  if (!normalized || normalized.valid === false) return analysisFromEvidence({});
  const text = intentText(normalized.contentSummary || '');
  const dueHint = extractDueHint(text);
  return analysisFromEvidence({
    atMe: !!normalized.atMe,
    requestMatches: findMatchedWords(text, STRONG_REQUEST_WORDS),
    actionMatches: findMatchedWords(text, ACTION_WORDS),
    dueHints: dueHint ? [dueHint] : [],
    riskMatches: findMatchedWords(text, RISK_WORDS),
    opportunityMatches: findMatchedWords(text, OPPORTUNITY_WORDS),
    maasMatches: findMatchedWords(text, MODEL_DEMAND_WORDS),
    models: extractModels(text)
  });
}

function buildCustomerWhitelist(dingtalk) {
  const whitelist = new Map();
  const groups = dingtalk && Array.isArray(dingtalk.groups) ? dingtalk.groups : [];
  for (const group of groups) {
    const conversationId = cleanScalar(group && group.id, 300);
    const customerKeys = Array.isArray(group && group.custKeys)
      ? group.custKeys.map(key => cleanScalar(key, 120)).filter(Boolean)
      : [];
    if (!conversationId || group.customerStatus !== 'matched' || !customerKeys.length) continue;
    whitelist.set(conversationId, {
      conversationId,
      groupName: cleanScalar(group.name, 300) || '未命名客户群',
      customerKeys
    });
  }
  return whitelist;
}

function candidateId(dedupeKey) {
  return `dt-${crypto.createHash('sha256').update(dedupeKey).digest('hex').slice(0, 20)}`;
}

/* 新候选 → 消息中心 outbox（tools/notifier.json rules.dingtalkTodo 门控；失败静默，不影响待办主流程）。
 * 只挑本次处理前不存在的新候选 id；同批封顶 5 条防首跑/风暴刷屏。 */
function notifyNewCandidates(outputDir, snapshot, previousPublic, processedAt, enqueueFn) {
  try {
    const notify = require('../../scripts/lib/notify');
    const root = path.resolve(outputDir, '..');
    const cfg = notify.loadConfig(root) || {};
    const prev = new Set(previousPublic.map(candidate => candidate && candidate.id).filter(Boolean));
    const fresh = (snapshot && Array.isArray(snapshot.candidates) ? snapshot.candidates : [])
      .filter(candidate => candidate && candidate.id && !prev.has(candidate.id) && notify.candidateNotifyOk(cfg, candidate));
    let n = 0;
    for (const candidate of fresh.slice(0, 5)) {
      const r = (enqueueFn || notify.enqueueCandidate)(root, candidate, processedAt);
      if (r && r.ok) n += 1;
    }
    return n;
  } catch {
    return 0;
  }
}

function candidateTitle(customer, summary) {
  return cleanScalar(`[${customer}] ${summary}`, 80);
}

function makeCandidate(normalized, analysis, group, existing) {
  const customerKeys = group.customerKeys.slice();
  const customer = customerKeys[0];
  const generated = {
    id: candidateId(normalized.dedupeKey),
    dedupeKey: normalized.dedupeKey,
    messageId: normalized.messageId,
    eventId: normalized.eventId,
    eventIds: uniqueSorted(analysis.eventIds || [normalized.eventId]),
    eventTypes: uniqueSorted(analysis.eventTypes || [normalized.type]),
    conversationId: normalized.conversationId,
    groupName: group.groupName,
    customerKeys,
    customer,
    title: candidateTitle(customer, normalized.contentSummary),
    category: analysis.category,
    priority: analysis.priority,
    score: analysis.score,
    reasons: analysis.reasons.slice(),
    evidence: analysis.evidence,
    sender: normalized.sender,
    senderOpenDingTalkId: normalized.senderOpenDingTalkId,
    contentSummary: normalized.contentSummary,
    dueHint: analysis.dueHint,
    models: (analysis.evidence && analysis.evidence.models || []).slice(),
    sourceAt: normalized.sourceAt,
    atMe: analysis.atMe,
    eligible: analysis.eligible,
    status: existing && existing.status ? existing.status : 'candidate',
    createdAt: existing && existing.createdAt ? existing.createdAt : normalized.sourceAt
  };
  return existing ? { ...existing, ...generated } : generated;
}

function mergeCandidate(existing, normalized, analysis, group) {
  if (!existing) {
    return makeCandidate(normalized, {
      ...analysis,
      eventIds: [normalized.eventId],
      eventTypes: [normalized.type]
    }, group, null);
  }

  const existingEvidence = existing.evidence || scoreEvent({
    contentSummary: existing.contentSummary,
    atMe: existing.atMe
  }).evidence;
  const combinedAnalysis = analysisFromEvidence(mergeEvidence(existingEvidence, analysis.evidence));
  combinedAnalysis.eventIds = uniqueSorted([...(existing.eventIds || [existing.eventId]), normalized.eventId]);
  combinedAnalysis.eventTypes = uniqueSorted([...(existing.eventTypes || []), normalized.type]);
  const existingKey = `${existing.sourceAt || ''}\u0000${existing.contentSummary || ''}`;
  const incomingKey = `${normalized.sourceAt || ''}\u0000${normalized.contentSummary || ''}`;
  const selectedNormalized = incomingKey > existingKey ? normalized : existing;
  return makeCandidate(selectedNormalized, combinedAnalysis, group, existing);
}

function capCandidates(candidates) {
  return candidates
    .slice()
    .sort((left, right) => Date.parse(right.sourceAt || 0) - Date.parse(left.sourceAt || 0))
    .slice(0, CANDIDATE_LIMIT);
}

function capStateList(values, limit = STATE_LIMIT) {
  return Array.isArray(values) ? values.slice(-limit) : [];
}

function appendRecent(values, value) {
  const result = Array.isArray(values) ? values.slice() : [];
  const index = result.indexOf(value);
  if (index >= 0) result.splice(index, 1);
  result.push(value);
  return capStateList(result);
}

function defaultCounters(input) {
  return {
    ignored: Number(input && input.ignored) || 0,
    duplicates: Number(input && input.duplicates) || 0,
    errors: Number(input && input.errors) || 0
  };
}

function processEventBatch({ events, whitelist, existingCandidates = [], pendingEvents = [], dedupeKeys = [], counters = {} }) {
  const candidateMap = new Map(existingCandidates.map(candidate => [candidate.dedupeKey, { ...candidate }]));
  const pendingMap = new Map(pendingEvents.map(candidate => [candidate.dedupeKey, { ...candidate }]));
  const dedupeSet = new Set([
    ...dedupeKeys,
    ...existingCandidates.map(candidate => candidate.dedupeKey).filter(Boolean),
    ...pendingEvents.map(candidate => candidate.dedupeKey).filter(Boolean)
  ]);
  let recentDedupeKeys = dedupeKeys.slice();
  const nextCounters = defaultCounters(counters);
  let lastEventAt = '';

  for (const raw of events) {
    const normalized = normalizeEvent(raw);
    if (!normalized.valid) {
      nextCounters.ignored += 1;
      continue;
    }
    const group = whitelist.get(normalized.conversationId);
    if (!group) {
      nextCounters.ignored += 1;
      continue;
    }
    if (!lastEventAt || Date.parse(normalized.sourceAt) > Date.parse(lastEventAt)) {
      lastEventAt = normalized.sourceAt;
    }

    const duplicate = dedupeSet.has(normalized.dedupeKey);
    if (duplicate) nextCounters.duplicates += 1;
    else dedupeSet.add(normalized.dedupeKey);
    recentDedupeKeys = appendRecent(recentDedupeKeys, normalized.dedupeKey);

    const analysis = scoreEvent(normalized);
    const existing = candidateMap.get(normalized.dedupeKey) || pendingMap.get(normalized.dedupeKey);
    const merged = mergeCandidate(existing, normalized, analysis, group);
    if (merged && merged.eligible) {
      candidateMap.set(normalized.dedupeKey, merged);
      pendingMap.delete(normalized.dedupeKey);
    } else if (merged) {
      pendingMap.set(normalized.dedupeKey, merged);
    }
  }

  return {
    candidates: capCandidates([...candidateMap.values()]),
    pendingEvents: capStateList([...pendingMap.values()]),
    dedupeKeys: capStateList(recentDedupeKeys),
    counters: nextCounters,
    lastEventAt
  };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function readDingtalkSnapshot(file) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (cause) {
    const error = new Error('dingtalk_snapshot_unavailable');
    error.code = 'dingtalk_snapshot_unavailable';
    error.cause = cause;
    throw error;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.groups) || value.groups.length === 0) {
    const error = new Error('dingtalk_snapshot_unavailable');
    error.code = 'dingtalk_snapshot_unavailable';
    throw error;
  }
  return value;
}

function initialState(eventsDir) {
  return {
    version: VERSION,
    updatedAt: null,
    processedFiles: [],
    dedupeKeys: [],
    privateCandidates: [],
    pendingEvents: [],
    counters: defaultCounters(),
    listenerStatus: 'not_started',
    lastEventAt: null,
    lastProcessedAt: null,
    eventsDir: path.resolve(eventsDir),
    matchedCustomerGroups: 0,
    ledger: []
  };
}

function normalizeState(state, eventsDir) {
  const base = initialState(eventsDir);
  if (!state || typeof state !== 'object' || Array.isArray(state)) return base;
  return {
    ...base,
    ...state,
    version: VERSION,
    processedFiles: capStateList(state.processedFiles),
    dedupeKeys: capStateList(state.dedupeKeys),
    privateCandidates: capCandidates(Array.isArray(state.privateCandidates) ? state.privateCandidates : []),
    pendingEvents: capStateList(state.pendingEvents),
    counters: defaultCounters(state.counters),
    listenerStatus: ['listening', 'windowed', 'stopped', 'not_started'].includes(state.listenerStatus)
      ? state.listenerStatus
      : 'not_started',
    eventsDir: path.resolve(eventsDir),
    ledger: Array.isArray(state.ledger) ? state.ledger.slice(-LEDGER_LIMIT) : []
  };
}

function addLedger(state, entry) {
  state.ledger = [...state.ledger, entry].slice(-LEDGER_LIMIT);
}

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(temp, text, { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function snapshotStats(candidates, counters) {
  return {
    candidates: candidates.length,
    high: candidates.filter(candidate => candidate.priority === 'high').length,
    medium: candidates.filter(candidate => candidate.priority === 'medium').length,
    low: candidates.filter(candidate => candidate.priority === 'low').length,
    ignored: counters.ignored,
    duplicates: counters.duplicates,
    errors: counters.errors
  };
}

function publicCandidate(candidate) {
  const allowed = [
    'id', 'groupName', 'customerKeys', 'customer', 'title', 'category', 'priority', 'score',
    'reasons', 'sender', 'contentSummary', 'dueHint', 'models', 'sourceAt', 'atMe', 'status', 'createdAt', 'userNote'
  ];
  return Object.fromEntries(allowed
    .filter(key => Object.hasOwn(candidate || {}, key))
    .map(key => [key, candidate[key]]));
}

function buildSnapshot({ candidates, state, updatedAt }) {
  const capped = capCandidates(candidates).map(publicCandidate);
  return {
    version: VERSION,
    updatedAt,
    listener: {
      status: state.listenerStatus,
      lastEventAt: state.lastEventAt,
      lastProcessedAt: state.lastProcessedAt,
      matchedCustomerGroups: state.matchedCustomerGroups
    },
    stats: snapshotStats(capped, state.counters),
    candidates: capped
  };
}

function writeSnapshot(outputDir, snapshot) {
  const jsonPath = path.join(outputDir, 'dingtalk-todos.json');
  const jsPath = path.join(outputDir, 'dingtalk-todos.js');
  atomicWrite(jsonPath, `${JSON.stringify(snapshot, null, 2)}\n`);
  atomicWrite(jsPath, `window.__DINGTALK_TODOS__ = ${JSON.stringify(snapshot, null, 2)};\n`);
  return { jsonPath, jsPath };
}

function listEventFiles(eventsDir) {
  if (!fs.existsSync(eventsDir)) return [];
  return fs.readdirSync(eventsDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right, 'en'));
}

/* processed/ 归档保留策略（T2.3）：按 mtime 删超过 retentionDays 天的，再按数量删到 maxArchived 以内。
 * 只动 processed/（已消费副本）；eventsDir 收件箱是输入队列，不在这里删。 */
function pruneArchivedEvents(eventsDir, options = {}) {
  const archiveDir = path.join(eventsDir, 'processed');
  const retentionDays = Math.max(1, Number(options.retentionDays) || 7);
  const maxArchived = Math.max(1, Number(options.maxArchived) || 500);
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  let names = [];
  try { names = fs.readdirSync(archiveDir).filter(name => !name.startsWith('.')); } catch (error) {
    return { deleted: 0, remaining: 0, archived: 0 };
  }
  const entries = [];
  for (const name of names) {
    const full = path.join(archiveDir, name);
    try {
      const stats = fs.statSync(full);
      if (stats.isFile()) entries.push({ full, mtimeMs: stats.mtimeMs });
    } catch (error) { /* 并发清理容忍，下一轮再见 */ }
  }
  entries.sort((left, right) => right.mtimeMs - left.mtimeMs);
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  const doomed = entries.filter((entry, index) => entry.mtimeMs < cutoffMs || index >= maxArchived);
  let deleted = 0;
  for (const entry of doomed) {
    try { fs.unlinkSync(entry.full); deleted += 1; } catch (error) { /* 单个失败不影响其余 */ }
  }
  return { deleted, remaining: entries.length - deleted, archived: entries.length };
}

function archiveEventFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  let target = destination;
  if (fs.existsSync(target)) {
    const extension = path.extname(destination);
    const stem = path.basename(destination, extension);
    target = path.join(path.dirname(destination), `${stem}-${process.pid}-${crypto.randomBytes(6).toString('hex')}${extension}`);
  }
  fs.renameSync(source, target);
  return target;
}

function rollbackArchivedEvent(archived, source) {
  if (fs.existsSync(source)) throw new Error(`rollback_source_exists:${source}`);
  fs.renameSync(archived, source);
}

function captureFiles(files) {
  return files.map(file => ({
    file,
    existed: fs.existsSync(file),
    content: fs.existsSync(file) ? fs.readFileSync(file) : null
  }));
}

function restoreFiles(backups) {
  for (const backup of backups) {
    if (backup.existed) atomicWrite(backup.file, backup.content);
    else if (fs.existsSync(backup.file)) fs.unlinkSync(backup.file);
  }
}

function transactionError(code, message, cause, fatal = false) {
  const error = new Error(message, { cause });
  error.code = code;
  if (fatal) error.fatal = true;
  return error;
}

function parseEventFile(file) {
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (!raw) throw new Error('empty_event_file');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (jsonError) {
    const lines = raw.split(/\r?\n/).filter(Boolean);
    if (lines.length <= 1) throw jsonError;
    return lines.map(line => JSON.parse(line));
  }
}

function pidExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !!(error && error.code === 'EPERM');
  }
}

function acquireConsumerLock(lockPrefix, options = {}) {
  const timestamp = nowIso(options.now);
  const timestampMs = Date.parse(timestamp);
  const staleMs = Math.max(0, Number(options.lockStaleMs) || 10 * 60 * 1000);
  const token = crypto.randomBytes(12).toString('hex');
  const ownLock = `${lockPrefix}.${process.pid}-${token}`;
  const lockDir = path.dirname(lockPrefix);
  const lockBase = path.basename(lockPrefix);
  fs.mkdirSync(lockDir, { recursive: true });

  const removeOwn = () => {
    if (fs.existsSync(ownLock)) fs.unlinkSync(ownLock);
  };
  const descriptor = fs.openSync(ownLock, 'wx', 0o600);
  let metadataWriteError = null;
  try {
    fs.writeFileSync(descriptor, `${JSON.stringify({ pid: process.pid, timestamp, token })}\n`);
  } catch (error) {
    metadataWriteError = error;
  }
  try {
    fs.closeSync(descriptor);
  } catch (error) {
    if (!metadataWriteError) metadataWriteError = error;
  }
  if (metadataWriteError) {
    removeOwn();
    throw metadataWriteError;
  }

  const staleDeadLock = (metadata, candidate, stats) => {
    let pid = Number(metadata && metadata.pid);
    let lockTime = Date.parse(metadata && metadata.timestamp);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(lockTime)) {
      const name = path.basename(candidate);
      const uniqueSuffix = name.startsWith(`${lockBase}.`) ? name.slice(lockBase.length + 1) : '';
      const pidMatch = uniqueSuffix.match(/^(\d+)(?:-|$)/);
      pid = pidMatch ? Number(pidMatch[1]) : NaN;
      lockTime = stats && Number(stats.mtimeMs);
    }
    const oldEnough = Number.isFinite(lockTime) && Number.isFinite(timestampMs) && timestampMs - lockTime > staleMs;
    return Number.isInteger(pid) && pid > 0 && !pidExists(pid) && oldEnough;
  };

  try {
    const lockNames = fs.readdirSync(lockDir)
      .filter(name => name === lockBase || name.startsWith(`${lockBase}.`));
    for (const name of lockNames) {
      const candidate = path.join(lockDir, name);
      if (candidate === ownLock) continue;
      const originalContent = fs.readFileSync(candidate);
      const originalStats = fs.statSync(candidate);
      const metadata = readJson(candidate, null);
      if (!staleDeadLock(metadata, candidate, originalStats)) continue;

      const quarantine = `${lockPrefix}.stale-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
      try {
        fs.renameSync(candidate, quarantine);
      } catch (error) {
        if (error && error.code === 'ENOENT') continue;
        throw error;
      }
      const movedContent = fs.readFileSync(quarantine);
      const movedStats = fs.statSync(quarantine);
      const moved = readJson(quarantine, null);
      const sameLock = movedContent.equals(originalContent)
        && movedStats.size === originalStats.size
        && movedStats.mtimeMs === originalStats.mtimeMs;
      if (sameLock && staleDeadLock(moved, candidate, movedStats)) fs.unlinkSync(quarantine);
    }

    const blocked = fs.readdirSync(lockDir)
      .filter(name => name === lockBase || name.startsWith(`${lockBase}.`))
      .some(name => path.join(lockDir, name) !== ownLock);
    if (blocked) {
      removeOwn();
      const locked = new Error('consumer_locked');
      locked.code = 'consumer_locked';
      throw locked;
    }
  } catch (error) {
    removeOwn();
    throw error;
  }

  return removeOwn;
}

function processOnceUnlocked(options = {}) {
  const eventsDir = path.resolve(options.eventsDir || DEFAULTS.eventsDir);
  const dingtalkFile = path.resolve(options.dingtalkFile || DEFAULTS.dingtalkFile);
  const outputDir = path.resolve(options.outputDir || DEFAULTS.outputDir);
  const stateFile = path.resolve(options.stateFile || DEFAULTS.stateFile);
  const maxEvents = options.maxEvents == null ? Infinity : Math.max(0, Number(options.maxEvents) || 0);
  const stateLimit = options.stateLimit == null ? STATE_LIMIT : Math.max(1, Number(options.stateLimit) || STATE_LIMIT);
  const archiveFile = typeof options.archiveFile === 'function' ? options.archiveFile : archiveEventFile;
  const rollbackArchiveFile = typeof options.rollbackArchiveFile === 'function'
    ? options.rollbackArchiveFile
    : rollbackArchivedEvent;
  const buildSnapshotFn = typeof options.buildSnapshotFn === 'function' ? options.buildSnapshotFn : buildSnapshot;
  const captureFilesFn = typeof options.captureFilesFn === 'function' ? options.captureFilesFn : captureFiles;
  const writeSnapshotFn = typeof options.writeSnapshotFn === 'function' ? options.writeSnapshotFn : writeSnapshot;
  const writeStateFn = typeof options.writeStateFn === 'function'
    ? options.writeStateFn
    : (file, state) => atomicWrite(file, `${JSON.stringify(state, null, 2)}\n`);
  const processedAt = nowIso(options.now);

  fs.mkdirSync(eventsDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });

  const dingtalk = readDingtalkSnapshot(dingtalkFile);
  const whitelist = buildCustomerWhitelist(dingtalk);
  const rawState = readJson(stateFile, null);
  const state = normalizeState(rawState, eventsDir);
  if (['listening', 'windowed', 'stopped', 'not_started'].includes(options.listenerStatus)) {
    state.listenerStatus = options.listenerStatus;
  }
  state.matchedCustomerGroups = whitelist.size;
  const existingSnapshot = readJson(path.join(outputDir, 'dingtalk-todos.json'), { candidates: [] });
  const publicCandidates = Array.isArray(existingSnapshot.candidates) ? existingSnapshot.candidates : [];
  let candidates = rawState && Array.isArray(rawState.privateCandidates)
    ? state.privateCandidates
    : publicCandidates;
  const publicById = new Map(publicCandidates.filter(candidate => candidate && candidate.id).map(candidate => [candidate.id, candidate]));
  candidates = candidates.map(candidate => {
    const publicVersion = publicById.get(candidate.id);
    if (!publicVersion) return candidate;
    return {
      ...candidate,
      ...(publicVersion.status ? { status: publicVersion.status } : {}),
      ...(Object.hasOwn(publicVersion, 'userNote') ? { userNote: publicVersion.userNote } : {})
    };
  });
  let pendingEvents = state.pendingEvents;
  let processedCount = 0;
  const archivedEvents = [];
  const files = listEventFiles(eventsDir);

  const recordFileError = (file, kind) => {
    const alreadyRecorded = state.ledger.some(entry => entry.file === file && entry.kind === kind);
    if (!alreadyRecorded) {
      state.counters.errors += 1;
      addLedger(state, { file, kind, at: processedAt });
    }
  };

  const commitFiles = [
    path.join(outputDir, 'dingtalk-todos.json'),
    path.join(outputDir, 'dingtalk-todos.js'),
    stateFile
  ];
  let backups;
  try {
    backups = captureFilesFn(commitFiles);

    for (const file of files) {
      if (processedCount >= maxEvents) break;
      const fullPath = path.join(eventsDir, file);
      let events;
      try {
        events = parseEventFile(fullPath);
      } catch {
        recordFileError(file, 'read_error');
        continue;
      }

      const result = processEventBatch({
        events,
        whitelist,
        existingCandidates: candidates,
        pendingEvents,
        dedupeKeys: state.dedupeKeys,
        counters: state.counters
      });
      try {
        const archiveDestination = path.join(eventsDir, 'processed', file);
        const archivedPath = archiveFile(fullPath, archiveDestination) || archiveDestination;
        archivedEvents.push({ source: fullPath, archived: archivedPath });
      } catch {
        recordFileError(file, 'archive_error');
        continue;
      }

      candidates = result.candidates;
      pendingEvents = result.pendingEvents;
      state.pendingEvents = pendingEvents;
      state.dedupeKeys = result.dedupeKeys;
      state.counters = result.counters;
      if (result.lastEventAt && (!state.lastEventAt || Date.parse(result.lastEventAt) > Date.parse(state.lastEventAt))) {
        state.lastEventAt = result.lastEventAt;
      }
      state.processedFiles = appendRecent(state.processedFiles, file);
      processedCount += 1;
    }

    state.lastProcessedAt = processedAt;
    state.updatedAt = processedAt;
    state.eventsDir = eventsDir;
    state.processedFiles = capStateList(state.processedFiles, stateLimit);
    state.dedupeKeys = capStateList(state.dedupeKeys);
    state.pendingEvents = capStateList(pendingEvents);
    state.privateCandidates = capCandidates(candidates);
    const snapshot = buildSnapshotFn({ candidates: state.privateCandidates, state, updatedAt: processedAt });
    writeSnapshotFn(outputDir, snapshot);
    writeStateFn(stateFile, state);
    const notified = options.notify === false
      ? 0
      : (typeof options.notifyFn === 'function'
        ? options.notifyFn(outputDir, snapshot, publicCandidates, processedAt)
        : notifyNewCandidates(outputDir, snapshot, publicCandidates, processedAt));
    return { snapshot, state, processedFiles: processedCount, notified };
  } catch (transactionFailure) {
    const rollbackErrors = [];
    if (backups) {
      try {
        restoreFiles(backups);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    for (const archivedEvent of archivedEvents.slice().reverse()) {
      try {
        rollbackArchiveFile(archivedEvent.archived, archivedEvent.source);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length) {
      const details = rollbackErrors.map(error => cleanScalar(error && error.message, 300) || 'rollback_error').join('; ');
      throw transactionError(
        'fatal_transaction_rollback_failed',
        `fatal_transaction_rollback_failed: ${details}`,
        transactionFailure,
        true
      );
    }
    throw transactionError(
      'transaction_commit_failed',
      `transaction_commit_failed: ${cleanScalar(transactionFailure && transactionFailure.message, 300) || 'transaction_error'}`,
      transactionFailure
    );
  }
}

function processOnce(options = {}) {
  const stateFile = path.resolve(options.stateFile || DEFAULTS.stateFile);
  const release = acquireConsumerLock(`${stateFile}.lock`, options);
  try {
    return processOnceUnlocked(options);
  } finally {
    release();
  }
}

function statusSummary(options = {}) {
  const eventsDir = path.resolve(options.eventsDir || DEFAULTS.eventsDir);
  const outputDir = path.resolve(options.outputDir || DEFAULTS.outputDir);
  const stateFile = path.resolve(options.stateFile || DEFAULTS.stateFile);
  const state = normalizeState(readJson(stateFile, null), eventsDir);
  const snapshot = readJson(path.join(outputDir, 'dingtalk-todos.json'), null);
  const stats = snapshot && snapshot.stats ? snapshot.stats : snapshotStats([], state.counters);
  return {
    ok: true,
    listenerStatus: state.listenerStatus,
    lastEventAt: state.lastEventAt,
    lastProcessedAt: state.lastProcessedAt,
    eventsDir: state.eventsDir,
    matchedCustomerGroups: state.matchedCustomerGroups,
    processedFiles: state.processedFiles.length,
    dedupeKeys: state.dedupeKeys.length,
    stats
  };
}

function updateListenerStatusUnlocked(options, listenerStatus) {
  const eventsDir = path.resolve(options.eventsDir || DEFAULTS.eventsDir);
  const outputDir = path.resolve(options.outputDir || DEFAULTS.outputDir);
  const stateFile = path.resolve(options.stateFile || DEFAULTS.stateFile);
  const updatedAt = nowIso(options.now);
  const rawState = readJson(stateFile, null);
  const state = normalizeState(rawState, eventsDir);
  state.listenerStatus = listenerStatus;
  state.updatedAt = updatedAt;

  const existing = readJson(path.join(outputDir, 'dingtalk-todos.json'), { candidates: [] });
  const candidates = rawState && Array.isArray(rawState.privateCandidates)
    ? state.privateCandidates
    : (Array.isArray(existing.candidates) ? existing.candidates : []);
  state.privateCandidates = capCandidates(candidates);
  atomicWrite(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  const snapshot = buildSnapshot({
    candidates: state.privateCandidates,
    state,
    updatedAt
  });
  writeSnapshot(outputDir, snapshot);
  return { state, snapshot };
}

function updateListenerStatus(options, listenerStatus) {
  const stateFile = path.resolve(options.stateFile || DEFAULTS.stateFile);
  const release = acquireConsumerLock(`${stateFile}.lock`, options);
  try {
    return updateListenerStatusUnlocked(options, listenerStatus);
  } finally {
    release();
  }
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === '--events-dir' && next) options.eventsDir = next;
    else if (arg === '--dingtalk-file' && next) options.dingtalkFile = next;
    else if (arg === '--output-dir' && next) options.outputDir = next;
    else if (arg === '--state-file' && next) options.stateFile = next;
    else if (arg === '--max-events' && next) options.maxEvents = Number(next);
    else if (arg === '--debounce-ms' && next) options.debounceMs = Number(next);
    else if (arg === '--listener-status' && next) options.listenerStatus = next;
    else if (arg === '--retention-days' && next) options.retentionDays = Number(next);
    else if (arg === '--max-archived' && next) options.maxArchived = Number(next);
    else if (arg === '--help' || arg === '-h') options.help = true;
    if (arg.startsWith('--') && next && !next.startsWith('--')) index += 1;
  }
  return options;
}

function watch(options = {}) {
  const eventsDir = path.resolve(options.eventsDir || DEFAULTS.eventsDir);
  const stateFile = path.resolve(options.stateFile || DEFAULTS.stateFile);
  const debounceMs = Math.max(50, Number(options.debounceMs) || 250);
  const scanIntervalMs = Math.max(100, Number(options.scanIntervalMs) || 5000);
  const fsWatch = typeof options.fsWatch === 'function' ? options.fsWatch : fs.watch;
  const processOnceFn = typeof options.processOnceFn === 'function' ? options.processOnceFn : processOnceUnlocked;
  const updateListenerStatusFn = typeof options.updateListenerStatusFn === 'function'
    ? options.updateListenerStatusFn
    : updateListenerStatusUnlocked;
  const setTimeoutFn = typeof options.setTimeoutFn === 'function' ? options.setTimeoutFn : setTimeout;
  const clearTimeoutFn = typeof options.clearTimeoutFn === 'function' ? options.clearTimeoutFn : clearTimeout;
  const setIntervalFn = typeof options.setIntervalFn === 'function' ? options.setIntervalFn : setInterval;
  const clearIntervalFn = typeof options.clearIntervalFn === 'function' ? options.clearIntervalFn : clearInterval;
  const signalProcess = options.signalProcess || process;
  const statusWriter = typeof options.statusWriter === 'function'
    ? options.statusWriter
    : text => process.stdout.write(text);
  const onProcessError = typeof options.onProcessError === 'function'
    ? options.onProcessError
    : error => process.stderr.write(`${JSON.stringify({ ok: false, error: cleanScalar(error && error.message, 300) || 'watch_process_error' })}\n`);
  const onFatal = typeof options.onFatal === 'function'
    ? options.onFatal
    : () => { process.exitCode = 1; };

  fs.mkdirSync(eventsDir, { recursive: true });
  const releaseConsumerLock = acquireConsumerLock(`${stateFile}.lock`, options);
  let lockHeld = true;
  const releaseLock = () => {
    if (!lockHeld) return;
    lockHeld = false;
    releaseConsumerLock();
  };
  let timer = null;
  let interval = null;
  let pruneInterval = null;
  let shuttingDown = false;
  let ready = false; /* 成功进入 listening 后 stop() 总是落 stopped；未就绪时仅在无旧 state 的情况下落 stopped */
  let watcher;
  let lastProcessError = null;

  const consume = () => {
    timer = null;
    if (shuttingDown) return false;
    lastProcessError = null;
    try {
      processOnceFn(options);
      return true;
    } catch (error) {
      lastProcessError = error;
      if (error && (error.fatal === true || error.code === 'fatal_transaction_rollback_failed')) {
        stop('fatal_transaction_rollback_failed', error);
        onFatal(error);
        return false;
      }
      onProcessError(error);
      return false;
    }
  };
  const schedule = () => {
    if (shuttingDown) return;
    if (timer) clearTimeoutFn(timer);
    timer = setTimeoutFn(consume, debounceMs);
  };
  const signalHandlers = {};
  const stop = (signal, error) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (error) onProcessError(error);
    if (timer) clearTimeoutFn(timer);
    if (interval) clearIntervalFn(interval);
    if (pruneInterval) clearIntervalFn(pruneInterval);
    try {
      if (watcher && typeof watcher.close === 'function') watcher.close();
    } catch (closeError) {
      onProcessError(closeError);
    }
    let result;
    try {
      if (ready || !readJson(stateFile, null)) result = updateListenerStatusFn(options, 'stopped');
      /* 启动失败且已有上次运行的 state：保留旧 state 与快照，不落 stopped */
    } catch (statusError) {
      onProcessError(statusError);
    } finally {
      releaseLock();
    }
    for (const [name, handler] of Object.entries(signalHandlers)) {
      if (typeof signalProcess.removeListener === 'function') signalProcess.removeListener(name, handler);
    }
    if (result) {
      statusWriter(`${JSON.stringify({ ok: true, signal, ...statusSummary(options), stats: result.snapshot.stats })}\n`);
    }
  };

  try {
    watcher = fsWatch(eventsDir, schedule);
    if (watcher && typeof watcher.on === 'function') {
      watcher.on('error', error => {
        stop('watcher_error', error);
        onFatal(error);
      });
    }
  } catch (error) {
    stop('watch_start_error');
    throw error;
  }

  const initialSucceeded = consume();
  if (!initialSucceeded) {
    const initialError = lastProcessError || new Error('initial_process_error');
    stop('initial_process_error');
    throw initialError;
  }
  /* 归档保留策略（T2.3）：启动清一次，之后每 10 分钟清一次；失败不阻塞消费 */
  const pruneNow = () => {
    try {
      const result = pruneArchivedEvents(eventsDir, options);
      if (result.deleted > 0) statusWriter(`${JSON.stringify({ ok: true, pruned: result.deleted, remaining: result.remaining })}\n`);
    } catch (error) {
      onProcessError(error);
    }
  };
  pruneNow();
  try {
    updateListenerStatusFn(options, 'listening');
    ready = true;
  } catch (error) {
    stop('listener_status_error');
    throw error;
  }
  if (shuttingDown) return watcher;
  interval = setIntervalFn(consume, scanIntervalMs);
  pruneInterval = setIntervalFn(pruneNow, 10 * 60 * 1000);

  signalHandlers.SIGTERM = () => stop('SIGTERM');
  signalHandlers.SIGINT = () => stop('SIGINT');
  signalProcess.once('SIGTERM', signalHandlers.SIGTERM);
  signalProcess.once('SIGINT', signalHandlers.SIGINT);
  return watcher;
}

function printHelp() {
  process.stdout.write([
    'Usage: node tools/fetch/dingtalk_realtime_todo.js <process|watch|status> [options]',
    '',
    'Options:',
    '  --events-dir <dir>       Event inbox directory',
    '  --dingtalk-file <file>   DingTalk group snapshot',
    '  --output-dir <dir>       Candidate snapshot directory',
    '  --state-file <file>      Consumer state file',
    '  --max-events <count>     Maximum new event files per process run',
    '  --debounce-ms <ms>       Watch debounce interval',
    '  --listener-status <name> Optional process status: windowed',
    '  --retention-days <days>  Archive retention (processed/), default 7',
    '  --max-archived <count>   Maximum archived event files, default 500',
    ''
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  const options = parseArgs(argv.slice(1));
  if (options.help || !command) {
    printHelp();
    return;
  }
  if (command === 'process') {
    const result = processOnce(options);
    let pruned = null;
    try { pruned = pruneArchivedEvents(path.resolve(options.eventsDir || DEFAULTS.eventsDir), options); } catch (error) { pruned = null; }
    process.stdout.write(`${JSON.stringify({ ok: true, processedFiles: result.processedFiles, ...(pruned ? { pruned: pruned.deleted, archivedRemaining: pruned.remaining } : {}), ...statusSummary(options) })}\n`);
    return;
  }
  if (command === 'status') {
    process.stdout.write(`${JSON.stringify(statusSummary(options))}\n`);
    return;
  }
  if (command === 'watch') {
    watch(options);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: cleanScalar(error && error.message, 300) || 'unknown_error' })}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  ACTION_WORDS,
  AT_EVENT_TYPE,
  CANDIDATE_LIMIT,
  DEFAULTS,
  GROUP_EVENT_TYPES,
  MODEL_DEMAND_WORDS,
  MODEL_LIMIT,
  MODEL_NAME_RE,
  OPPORTUNITY_WORDS,
  RISK_WORDS,
  STATE_LIMIT,
  STRONG_REQUEST_WORDS,
  atomicWrite,
  buildCustomerWhitelist,
  buildSnapshot,
  capCandidates,
  capStateList,
  cleanScalar,
  contentSummary,
  extractDueHint,
  extractModels,
  main,
  normalizeEvent,
  parseArgs,
  pruneArchivedEvents,
  processEventBatch,
  processOnce,
  scoreEvent,
  statusSummary,
  updateListenerStatus,
  watch,
  writeSnapshot
};
