'use strict';
/*
 * 方案工坊 · 需求架构图（Archify）
 *
 * 需求卡 → 架构候选 JSON → `archify finalize architecture` → 沙箱 HTML。
 * 结构固定为「客户场景 → 编排 → 核心能力 → 数据/集成/安全 → 云底座 → 交付」，
 * 卡片内容只替换标签与说明，避免模型自由布局导致产物不可读或校验失败。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const config = require('../config');
const store = require('./store');
const cardMod = require('./card');

function arCfg() {
  const c = config.load();
  return (c.presales && c.presales.archify) || {};
}
function binPath() {
  const c = arCfg();
  const raw = c.bin || path.join(os.homedir(), '.qoder', 'skills', 'archify', 'bin', 'archify.mjs');
  return config.expand(raw);
}
function ready() {
  const p = binPath();
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}
function one(s, n) { return cardMod.oneLine(s, n); }

function buildCandidate(card, opts) {
  const c = card || {};
  const o = opts || {};
  const goals = c.goals || [];
  const reqs = c.requirements || [];
  const modules = (c.proposal && c.proposal.modules) || [];
  const title = one((o.title || '') || ((c.customer ? c.customer + ' · ' : '') + '售前需求架构'), 60);
  const subtitle = one((c.proposal && c.proposal.direction) || (goals[0] || '从会议需求到可交付方案的能力结构'), 90);
  /* 标签宽约 170px：中文上限 12 字，超出由 one() 截断，避免 archify 的 label-overflow 校验 */
  const scenarioLabel = one(goals[0] || '业务场景', 12) || '业务场景';
  const coreLabel = one((c.proposal && c.proposal.direction) || '方案核心能力', 12) || '方案核心能力';
  const knowledgeLabel = one((reqs[0] && reqs[0].need) || '知识与数据', 12) || '知识与数据';
  const integrationLabel = one((reqs[1] && reqs[1].need) || '系统集成', 12) || '系统集成';
  const deliveryLabel = one(goals[1] || '交付与验收', 12) || '交付与验收';

  /* 两行 × 五列：上排主链，下排全部分支与上排同列对齐，连线只走垂直通道，
   * 不制造横向走廊，避免 archify 的 ambiguous-corridor 校验失败。 */
  const W = 170, H = 76;
  const cols = [40, 280, 520, 760, 1000];
  const components = [
    { id: 'users', type: 'external', label: '客户业务团队', sublabel: c.industry ? one(c.industry, 20) : '业务与技术人员', pos: [cols[0], 100], size: [W, H] },
    { id: 'scenario', type: 'frontend', label: scenarioLabel, sublabel: '业务场景', pos: [cols[1], 100], size: [W, H] },
    { id: 'agent', type: 'backend', label: '智能体编排', sublabel: '任务分解 · 工具调用', pos: [cols[2], 100], size: [W, H] },
    { id: 'core', type: 'backend', label: coreLabel, sublabel: '方案核心能力', pos: [cols[3], 100], size: [W, H] },
    { id: 'cloud', type: 'cloud', label: '云资源底座', sublabel: '计算 · 存储 · 网络', pos: [cols[4], 100], size: [W, H] },
    { id: 'integration', type: 'messagebus', label: integrationLabel, sublabel: '接口 / 数据同步', pos: [cols[1], 340], size: [W, H] },
    { id: 'knowledge', type: 'database', label: knowledgeLabel, sublabel: '客户资料 · 知识库', pos: [cols[2], 340], size: [W, H] },
    { id: 'delivery', type: 'backend', label: deliveryLabel, sublabel: '验证标准 · 上线路径', pos: [cols[3], 340], size: [W, H] },
    { id: 'security', type: 'security', label: '身份与权限', sublabel: '访问控制 · 审计', pos: [cols[4], 340], size: [W, H] }
  ];
  const connections = [
    { id: 'users-scenario', from: 'users', to: 'scenario', label: '提出需求', variant: 'emphasis' },
    { id: 'scenario-agent', from: 'scenario', to: 'agent', label: '场景输入' },
    { id: 'agent-core', from: 'agent', to: 'core', label: '编排能力' },
    { id: 'core-cloud', from: 'core', to: 'cloud', label: '部署运行' },
    { id: 'scenario-integration', from: 'scenario', to: 'integration', label: '对接系统', fromSide: 'bottom', toSide: 'top' },
    { id: 'agent-knowledge', from: 'agent', to: 'knowledge', label: '调用知识', fromSide: 'bottom', toSide: 'top' },
    { id: 'core-delivery', from: 'core', to: 'delivery', label: '交付路径', fromSide: 'bottom', toSide: 'top' },
    { id: 'cloud-security', from: 'cloud', to: 'security', label: '鉴权审计', fromSide: 'bottom', toSide: 'top' }
  ];
  const reqItems = reqs.slice(0, 4).map(r => '[' + (cardMod.PRIORITY[r.priority] || '中') + '] ' + one(r.need, 42));
  const moduleItems = modules.slice(0, 4).map(m => one(m.name + (m.role ? '：' + m.role : ''), 54));
  const openItems = (c.risks || []).slice(0, 2).map(x => '风险：' + one(x, 42))
    .concat((c.openQuestions || []).slice(0, 2).map(x => '待确认：' + one(x, 42)));
  return {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: {
      title: title,
      subtitle: subtitle,
      output: 'architecture.html',
      quality_profile: 'showcase',
      viewBox: [1210, 700],
      legend: { mode: 'auto' }
    },
    components: components,
    boundaries: [
      { kind: 'region', label: '本次方案范围', wraps: ['scenario', 'agent', 'core', 'cloud', 'delivery', 'knowledge', 'integration', 'security'] }
    ],
    connections: connections,
    cards: [
      { dot: 'cyan', title: '需求优先级', items: reqItems.length ? reqItems : ['待需求卡确认'] },
      { dot: 'emerald', title: '方案要点', items: moduleItems.length ? moduleItems : [one((c.proposal && c.proposal.direction) || '待方案小队补充', 54)] },
      { dot: 'rose', title: '风险与待确认', items: openItems.length ? openItems : ['暂无'] }
    ]
  };
}

/* 演示脱敏：页面把 [真名, 别名] 传进来，生成前替换，产物里不落真名（沙箱 iframe 改不到） */
function maskCandidate(node, pairs) {
  if (typeof node === 'string') {
    let s = node;
    for (let i = 0; i < pairs.length; i++) s = s.split(pairs[i][0]).join(pairs[i][1]);
    return s;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = maskCandidate(node[i], pairs);
    return node;
  }
  if (node && typeof node === 'object') {
    Object.keys(node).forEach(function (k) { node[k] = maskCandidate(node[k], pairs); });
  }
  return node;
}
function maskPairs(raw) {
  return (Array.isArray(raw) ? raw : []).map(function (p) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const real = String(p[0] || '').slice(0, 80);
    const alias = String(p[1] || '').slice(0, 80);
    return real && alias && real !== alias ? [real, alias] : null;
  }).filter(Boolean).slice(0, 40).sort(function (a, b) { return b[0].length - a[0].length; });
}

/* archify 失败时把校验诊断提炼成人话，避免整段 JSON 进运行事件 */
function failNote(out, errText, err) {
  try {
    const j = JSON.parse(out);
    const msgs = (j.diagnostics || []).filter(d => d.severity === 'error').map(d => d.message).slice(0, 3);
    if (msgs.length) return (j.failedStage ? j.failedStage + '：' : '') + msgs.join(' | ').slice(0, 400);
  } catch (e) { /* 非 JSON 输出 */ }
  return (errText || out || err.message || 'archify 执行失败').split('\n').filter(Boolean).slice(-4).join(' | ').slice(0, 400);
}

/* 重新生成会撞上上一轮的 browser-check 证据（archify 拒绝覆盖非本轮产生的同名证据），
 * 清掉本目录内自己产出的证据文件再接续生成。 */
const EVIDENCE_FILE = /^architecture\.(browser-check|finalize|finalize-summary|delivery)\.json$/;
function cleanEvidence(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return; }
  names.forEach(function (n) {
    if (!EVIDENCE_FILE.test(n)) return;
    try { fs.unlinkSync(path.join(dir, n)); } catch (e) { /* 已被移走 */ }
  });
}

function render(card, runId, opts) {
  const o = opts || {};
  const dir = store.ensureArtifactDir(runId);
  cleanEvidence(dir);
  const candidate = maskCandidate(buildCandidate(card, o), maskPairs(o.mask));
  const candidatePath = path.join(dir, 'candidate.json');
  const outPath = path.join(dir, 'architecture.html');
  config.secureWrite(candidatePath, JSON.stringify(candidate, null, 2));
  if (!ready()) {
    return Promise.resolve({ ok: false, code: 'no_archify', note: '未找到 Archify CLI：' + binPath(), candidatePath: candidatePath });
  }
  const args = [binPath(), 'finalize', 'architecture', candidatePath, outPath, '--quality', 'showcase', '--json'];
  const timeoutMs = Number(arCfg().timeoutMs) || 180000;
  return new Promise(resolve => {
    execFile(process.execPath, args, {
      cwd: dir,
      env: config.childEnv(),
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024
    }, (err, stdout, stderr) => {
      const out = String(stdout || '').trim();
      const errText = String(stderr || '').trim();
      if (err) {
        return resolve({
          ok: false, code: err.killed ? 'timeout' : 'archify_failed',
          note: failNote(out, errText, err),
          candidatePath: candidatePath
        });
      }
      let st = null;
      try { st = fs.statSync(outPath); } catch (e) { /* 未产物 */ }
      if (!st || !st.isFile() || !st.size) {
        return resolve({ ok: false, code: 'no_output', note: 'archify 未产出 HTML：' + out.slice(0, 300), candidatePath: candidatePath });
      }
      resolve({
        ok: true,
        file: path.basename(outPath),
        size: st.size,
        candidatePath: candidatePath,
        note: out.split('\n').filter(Boolean).slice(-1)[0].slice(0, 300)
      });
    });
  });
}

module.exports = { binPath, ready, buildCandidate, render };
