'use strict';
/*
 * Open Workbench · 待回复「判定层」——百炼决策模型（decision-model-preview）经百炼 CLI（bl）调用
 *
 * 2026-10-21 用户拍板的两条变更（覆盖 2026-10-18 的「正文永不出机」红线）：
 *   1. 自动回复的判定层（是否需回复 / 寒暄 / 问句 / 紧急度）从「本机正则 + 生成模型顺带判定」
 *      切换为百炼结构化决策模型（choice/noul/score，一次前向出概率与置信度，不生成文本）；
 *   2. 判定层允许出机：只发对方最后一条消息（截断 maxMsgChars）+ 会话元数据，经 stdin→TLS 到百炼。
 *      仍然不落盘、不进日志；本文件写的只有判定结论与概率。建议正文生成（suggest.js）不动 ——
 *      那条通道仍是本机 QoderCLI + localOnly 硬失败。
 *
 * 通道：bailian-cli（npm i -g bailian-cli，命令 bl；由 bins.bl 解析）+ API Key + 业务空间。
 *   请求 JSON {state, questions} 走 `--request-file -`（stdin），不进 argv —— 正文对 ps 不可见；
 *   key 三个来源：env / credctl 'llm-api-key'（经子进程 env 注入）或 bl 自有登录态（bl auth login，
 *   工作台只判存在、由 bl 子进程自取明文）——都不进 argv、不落盘、不进日志（engine() 只回布尔）。
 *
 * 失败即旁路：引擎缺失 / 超时 / 响应异常只回错误码，调用方保留规则层兜底，不挡候选聚合。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const ai = require('../ai');
const config = require('../config');
const replyIndex = require('./index');

const MODEL = 'decision-model-preview';
const DEF = Object.freeze({
  mode: 'auto',              /* auto = bl + key + workspace 齐备即启用；on / off 强制 */
  workspaceId: '',           /* 百炼业务空间 ID（端点按空间隔离，key 与空间必须配套） */
  model: MODEL,
  region: 'cn-beijing',
  timeoutMs: 20000,
  maxMsgChars: 400,
  /* worker 批跑护栏：每轮最多几条、并发几条、失败后多久内不再重试 */
  maxPerTick: 6,
  concurrency: 2,
  retryMs: 600000,
  /* 概率阈值：noul 只有 P(yes)，没有 confidence 字段，用阈值表达「足够确信」 */
  needReplyNo: 0.2,          /* P(需回复) ≤ 0.2 → 判无需跟进 */
  courtesyYes: 0.75,         /* P(纯寒暄) ≥ 0.75 → 判寒暄 */
  greetNeedMax: 0.5,         /* 寒暄判定同时要求 P(需回复) ≤ 0.5，防「谢谢，另外窗口改周五行吗」被误杀 */
  questionYes: 0.6,          /* P(在提问/求助) ≥ 0.6 → 按既有人工口径提升 urgent */
  /* 拖久了沉底（2026-10-19 口径）：决策出的 low/mid 在超龄后记为 overdue，不抢前排 */
  overdueSingleDays: 5,
  overdueGroupDays: 2
});

/* 四个判定并行一次前向（≤16 问）。instructions 里的「不算」把用户拍过的口径写死。 */
const QUESTIONS = Object.freeze({
  needReply: {
    type: 'noul',
    instructions: '结合最后一条消息与等待时长：对方现在是否在等我给出有实质内容的回复（答复问题、确认事项、提供材料或推进下一步）？纯寒暄、客套、致谢、知悉确认都不算需要回复。'
  },
  courtesy: {
    type: 'noul',
    instructions: '对方最后一条是否只是寒暄、客套、致谢或知悉确认（如「好的」「收到」「谢谢」「辛苦了」），没有任何需要跟进的具体事件？'
  },
  hasQuestion: {
    type: 'noul',
    instructions: '对方是否在向我提问、求助、催办，或要求我确认/提供信息？'
  },
  urgency: {
    type: 'score',
    instructions: '这条对话现在有多紧急？结合对方身份、等待时长与内容判断：客户在等答复的偏急，同事闲聊、已拖延的可稍后。',
    criteria: ['可以稍后处理', '正常待回复', '较急，对方在等', '紧急，客户被阻塞或明显不满']
  }
});
const URGENCY_LEVELS = ['low', 'mid', 'high', 'urgent'];

function cfgOf(over) { return Object.assign({}, DEF, over || {}); }

/* ---------------- 引擎可用性（只回布尔，绝不回 key） ---------------- */
/* key 链与 ai.js 的 DashScope 兜底同源：OW_LLM_API_KEY > DASHSCOPE_API_KEY > credctl 'llm-api-key'；
 * 之外还认 bl 自有登录态（bl auth login 写 ~/.bailian/config.json）——这条链上工作台只判存在、
 * 绝不读值，key 明文由 bl 子进程自取，工作台全程不碰。 */
function keyOf(o) {
  if (o && o.key != null) return String(o.key);
  try { return ai.dashscopeKey({}) || ''; } catch (e) { return ''; }
}
function blAuthStored() {
  const fp = process.env.BAILIAN_CONFIG_FILE || path.join(os.homedir(), '.bailian', 'config.json');
  let doc;
  try { doc = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return false; }
  const has = v => typeof v === 'string' && !!v.trim();
  if (has(doc.api_key)) return true;
  const ps = doc.profiles;
  if (ps && typeof ps === 'object' && !Array.isArray(ps)) {
    for (const k of Object.keys(ps)) if (ps[k] && has(ps[k].api_key)) return true;
  }
  return false;
}
function engine(opts) {
  const o = opts || {};
  let cfgFull = {};
  try { cfgFull = config.load(); } catch (e) { /* 配置不可读按缺省 */ }
  /* 未显式传 cfg 时按已保存的配置判定就绪度，避免裸调 engine() 永远显示「未配置空间」 */
  const cfg = cfgOf(o.cfg || (cfgFull.replyAi && cfgFull.replyAi.decision));
  const want = (cfgFull.bins && cfgFull.bins.bl) || 'bl';
  let bin = { exists: false, resolved: '' };
  try { bin = config.resolveBin(want); } catch (e) { /* 保持缺失 */ }
  const hasKey = !!keyOf(o) || blAuthStored();
  const ws = String(cfg.workspaceId || '').trim();
  const notes = [];
  if (!bin.exists) notes.push('未安装百炼 CLI（npm i -g bailian-cli）');
  if (!hasKey) notes.push('未配置百炼 API Key（bl auth login / credctl llm-api-key / DASHSCOPE_API_KEY）');
  if (!ws) notes.push('未配置百炼业务空间 ID');
  return {
    ready: !!bin.exists && hasKey && !!ws,
    bl: bin.exists ? bin.resolved : '',
    key: hasKey, workspaceId: ws, model: cfg.model || MODEL,
    note: notes.join('；')
  };
}
function enabled(cfg, eng) {
  if (String(process.env.OW_REPLY_DECIDE || '').toLowerCase() === 'off') return false;
  const c = cfgOf(cfg);
  if (c.mode === 'off') return false;
  if (c.mode === 'on') return true;
  return !!(eng && eng.ready);
}

/* ---------------- 出机素材（只此一处组装；不落盘） ---------------- */
function clipText(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
/* 对方最后一条：微信来自 collect 现取的 _last（内存，不落盘）；
 * 钉钉只读当日快照的脱敏摘要（快照无正文字段；dws 现取仍绝不进 60s 轮询） */
function lastTextOf(root, item, o) {
  const max = o.maxMsgChars || DEF.maxMsgChars;
  if (item.channel === 'wechat') {
    const l = item._last;
    return l && l.ok && l.text ? clipText(l.text, max) : '';
  }
  const doc = o.dtDoc !== undefined ? o.dtDoc : readJson(path.join(root, 'data', 'dingtalk-today.json'));
  const conv = ((doc || {}).conversations || []).filter(function (c) {
    return c && String(c.id || '') === String(item.convId);
  })[0];
  return conv && conv.summary ? clipText(conv.summary, max) : '';
}
function buildState(root, item, opts) {
  const o = opts || {};
  const max = o.maxMsgChars || DEF.maxMsgChars;
  const st = {
    channel: item.channel === 'wechat' ? '微信' : '钉钉',
    conversation: String(item.convName || '').slice(0, 60),
    type: item.single ? '单聊' : '群聊',
    atMe: !!item.atMe,
    waitedDays: item.ageDays == null ? null : Math.round(item.ageDays * 10) / 10,
    lastFrom: String(item.fromName || '').slice(0, 30),
    note: String(item.reason || '').slice(0, 80)
  };
  const last = lastTextOf(root, item, { maxMsgChars: max, dtDoc: o.dtDoc });
  if (last) st.lastMessage = last;
  return st;
}

/* ---------------- 子进程：stdin 传请求，env 传 key ---------------- */
function spawnBl(bin, args, payload, opts) {
  const o = opts || {};
  return new Promise(function (resolve) {
    const t0 = Date.now();
    const env = config.childEnv();
    /* 链上有 key 才注入 env；没有就留给 bl 自有登录态（bl auth login），空串会盖掉它的凭据 */
    if (o.key) env.DASHSCOPE_API_KEY = String(o.key);   /* 唯一去处；不进 argv、不回传、不记日志 */
    const child = execFile(bin, args, {
      timeout: o.timeoutMs || DEF.timeoutMs, cwd: os.tmpdir(), env: env, maxBuffer: 4 * 1024 * 1024
    }, function (err, stdout, stderr) {
      const ms = Date.now() - t0;
      const data = ai.parseJsonText(stdout);
      /* bl 的错误信封是多行 pretty JSON 落在 stderr，取整段解析；裸取末行只会拿到 '}' */
      const rawErr = String(stderr || (err && err.message) || '').trim();
      const errDoc = ai.parseJsonText(rawErr);
      if (err && err.killed) return resolve({ ok: false, code: 'timeout', note: '决策模型超时（' + Math.round((o.timeoutMs || DEF.timeoutMs) / 1000) + 's）', ms: ms });
      if (data && data.answers) return resolve({ ok: true, data: data, ms: ms });
      const apiMsg = (data && (data.error && (data.error.message || data.error.code) || data.message || data.code))
        || (errDoc && errDoc.error && (errDoc.error.message || errDoc.error.api_code)) || '';
      const note = String(apiMsg || rawErr.split('\n').filter(Boolean).pop() || 'bl 未返回结构化判定').slice(0, 200);
      const code = /401|403|Workspace endpoint access denied|not activated|Invalid\s*API[- ]?key|Unauthorized|Forbidden/i.test(note)
        ? 'auth' : (err && err.code === 'ENOENT' ? 'no_engine' : 'bl_error');
      resolve({ ok: false, code: code, note: note, ms: ms });
    });
    /* bl 若不读 stdin 会 EPIPE，属正常路径 */
    child.stdin.on('error', function () { /* 忽略 */ });
    try { child.stdin.end(JSON.stringify(payload)); } catch (e) { /* 子进程已退出 */ }
  });
}

/* ---------------- 响应整形 ---------------- */
function pct(v) { const n = Number(v); return isFinite(n) ? Math.min(1, Math.max(0, n)) : null; }
function noulOf(a) { return a && typeof a === 'object' ? pct(a.noul) : null; }
function scoreOf(a, cfg) {
  if (!a || typeof a !== 'object') return null;
  const raw = Number(a.score);
  if (!isFinite(raw)) return null;
  const idx = Math.min(URGENCY_LEVELS.length - 1, Math.max(0, Math.round(raw)));
  return { score: Math.round(raw * 100) / 100, level: URGENCY_LEVELS[idx], confidence: pct(a.confidence) };
}

/* 判定 → 候选字段。纯函数，worker 与单测共用。
 * 决策不可用/无有效答案时返回 null，调用方保留规则层结论（不回归）。 */
function apply(item, d, over) {
  if (!d || !d.ok) return null;
  const c = cfgOf(over);
  const need = d.needReply, cour = d.courtesy, q = d.hasQuestion;
  const noNeed = need != null && need <= c.needReplyNo;
  const greet = cour != null && cour >= c.courtesyYes && (need == null || need <= c.greetNeedMax)
    && (q == null || q < c.questionYes);
  const noFollow = !!(noNeed || greet);
  let follow;
  if (q != null) follow = q >= c.questionYes ? 'yes' : (noFollow ? 'no' : null);
  else follow = noFollow ? 'no' : null;
  if (follow == null) follow = item.follow || null;

  let urgency;
  if (noFollow) urgency = 'low';
  else if (q != null && q >= c.questionYes) urgency = 'urgent';   /* 用户拍板：客户问句没人回 = 紧急 */
  else urgency = (d.urgency && d.urgency.level) || item.urgency || 'low';
  /* 拖久了沉底（2026-10-19）：决策出的 low/mid 超龄即 overdue，不再抢前排 */
  if (!noFollow && (urgency === 'low' || urgency === 'mid') && item.ageDays != null
    && item.ageDays >= (item.single ? c.overdueSingleDays : c.overdueGroupDays)) urgency = 'overdue';
  /* 钉钉 @我 是快照里唯一的硬信号（决策侧只有摘要，可能看不到正文）：保底 high，不沉底 */
  if (!noFollow && item.channel === 'dingtalk' && item.atMe
    && (replyIndex.URGENCY_RANK[urgency] == null || replyIndex.URGENCY_RANK[urgency] > replyIndex.URGENCY_RANK.high)) urgency = 'high';

  return { follow: follow, urgency: urgency, noFollow: noFollow };
}

/* ---------------- 主流程 ---------------- */
async function decideOne(root, item, opts) {
  const o = opts || {};
  const cfg = cfgOf(o.cfg);
  const eng = o.engine || engine(o);
  if (!eng.ready) return { ok: false, code: 'no_engine', note: eng.note || '决策引擎未就绪' };
  if (!item || !item.convId) return { ok: false, code: 'bad_item', note: '候选缺少会话标识' };
  const args = ['decision', '--request-file', '-', '--workspace-id', eng.workspaceId,
    '--region', cfg.region, '--model', cfg.model, '--output', 'json',
    '--timeout', String(Math.ceil(cfg.timeoutMs / 1000))];
  /* bl 配置里的出厂 base_url（dashscope.aliyuncs.com）会压过按空间拼的 SystemOne 端点（HTTP 404），显式覆盖 */
  if (o.baseUrl) args.push('--base-url', String(o.baseUrl));
  else if (!process.env.DASHSCOPE_BASE_URL) args.push('--base-url',
    'https://' + eng.workspaceId + '.' + cfg.region + '.maas.aliyuncs.com');
  const payload = {
    state: buildState(root, item, { maxMsgChars: cfg.maxMsgChars, dtDoc: o.dtDoc }),
    questions: QUESTIONS
  };
  const run = typeof o.run === 'function' ? o.run : spawnBl;
  const r = await run(eng.bl, args, payload, { timeoutMs: cfg.timeoutMs, key: keyOf(o) });
  if (!r || !r.ok) {
    return { ok: false, code: (r && r.code) || 'bl_error', note: (r && r.note) || '决策调用失败', ms: (r && r.ms) || 0 };
  }
  const ans = (r.data && r.data.answers) || {};
  const needReply = noulOf(ans.needReply);
  const courtesy = noulOf(ans.courtesy);
  const hasQuestion = noulOf(ans.hasQuestion);
  if (needReply == null && courtesy == null && hasQuestion == null) {
    return { ok: false, code: 'bad_response', note: '决策模型未返回可用判定', ms: r.ms || 0 };
  }
  return {
    ok: true,
    needReply: needReply, courtesy: courtesy, hasQuestion: hasQuestion,
    urgency: scoreOf(ans.urgency, cfg),
    model: (r.data && r.data.model) || cfg.model,
    requestId: (r.data && r.data.request_id) || '',
    usage: (r.data && r.data.usage) || null,
    ms: r.ms || 0
  };
}

module.exports = {
  decideOne, engine, enabled, apply, buildState, lastTextOf, keyOf, scoreOf, noulOf, spawnBl,
  blAuthStored,
  DEF, MODEL, QUESTIONS, URGENCY_LEVELS
};
