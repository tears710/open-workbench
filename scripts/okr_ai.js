#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · OKR AI 辅助建议（一次性 CLI，产出 data/okr_suggest.js）
 *
 * 输入：data/okr.json（CRD 快照）＋ 可选 data/okr_edits.json（未同步本地编辑）
 * 处理：O/KR 清单 + 述职证据判定 → AI（scripts/lib/ai.js：QoderCLI 优先、免 Key；
 *       无 QoderCLI 时退 DashScope，Key 取 OW_LLM_API_KEY / credctl llm-api-key）
 * 输出：data/okr_suggest.js（window.__OKR_SUGGEST__）+ data/okr_suggest.json
 *
 * 契约：AI 只产建议、绝不改任何数据——页面上逐条「采纳」进本地编辑层，
 * 经 npm run okr-sync 人工确认后才回写 CRD；本脚本不进 refresh 自动编排
 * （花外部 LLM 调用必须显式触发）。建议引用的 id/field 全部白名单校验，
 * 非法项直接丢弃，防止模型编造目标。
 * 用法：npm run okr-ai [-- --focus "侧重：目标值校准"]
 */
const fs = require('fs');
const path = require('path');
const ai = require(path.join(__dirname, 'lib', 'ai.js'));
const prompts = require(path.join(__dirname, 'lib', 'prompts.js'));
const persona = require(path.join(__dirname, 'lib', 'persona.js'));
const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function atomicWrite(fp, content) {
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function trunc(v, n) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* 快照值（叠加未同步编辑层的 overlay，与页面展示口径一致） */
function effVal(okr, edits, oId, krId, field) {
  const ed = (edits && edits.edits || []).find(x =>
    x.oId === oId && (x.krId || null) === (krId || null) && x.field === field);
  if (ed) return ed.to;
  const o = (okr.objectives || []).find(x => x.id === oId);
  if (!o) return '';
  if (!krId) return field === 'title' ? o.title : field === 'desc' ? o.desc : field === 'weight' ? o.weight : '';
  const k = (o.keyResults || []).find(x => x.id === krId);
  if (!k) return '';
  if (field === 'title') return k.title;
  if (field === 'weight') return k.weight;
  if (field === 'targetValue') return (k.indicator || {}).targetValue;
  if (field === 'unit') return (k.indicator || {}).unit;
  return '';
}

/* O/KR 清单（LLM 输入）＋ id 白名单索引 */
function buildManifest(okr, edits) {
  const evBy = {};
  ((okr.mount || {}).evidence || []).forEach(e => {
    if (!e.o) return;
    (evBy[e.o] = evBy[e.o] || []).push(e);
  });
  const lines = ['O/KR 清单（id 为系统标识，建议必须原样引用）：'];
  const index = {};  // id → {target, oId, krId, oIdx, krIdx}
  (okr.objectives || []).forEach(function (o, i) {
    const oIdx = o.idx || 'O' + (i + 1);
    const evs = evBy[oIdx] || [];
    const verdicts = {};
    evs.forEach(e => { verdicts[e.verdict] = (verdicts[e.verdict] || 0) + 1; });
    const vTxt = Object.entries(verdicts).map(kv => kv[0] + '×' + kv[1]).join('、');
    const gaps = evs.filter(e => e.gap).map(e => trunc(e.gap, 40));
    lines.push('O ' + oIdx + ' id=' + o.id + ' 类型=' + (o.typeLabel || o.typeName || '') +
      ' 权重=' + (o.weight != null ? o.weight : '—') +
      ' 标题=' + trunc(effVal(okr, edits, o.id, null, 'title') || '(未填写)', 60) +
      ' 描述=' + trunc(effVal(okr, edits, o.id, null, 'desc') || '(无)', 80) +
      (vTxt ? ' 述职判定：' + vTxt : '') +
      (gaps.length ? ' 口径缺口：' + gaps.slice(0, 2).join('；') : ''));
    index[o.id] = { target: 'o', oId: o.id, krId: null, oIdx, krIdx: null, fields: ['title', 'desc', 'weight'] };
    (o.keyResults || []).forEach(function (k, j) {
      const krIdx = k.idx || 'KR' + (j + 1);
      const ind = k.indicator || {};
      const kev = evs.filter(e => e.kr === krIdx);
      const kv = kev.map(e => e.verdict).filter(Boolean);
      const num = ind.targetValue != null && ind.targetValue !== '' ? String(ind.targetValue) + (ind.unit || '') : '无数值指标(完成度口径)';
      lines.push('  KR ' + krIdx + ' id=' + k.id + ' ' + (k.typeLabel || '') +
        ' 权重=' + (k.weight != null ? k.weight : '—') +
        ' 标题=' + trunc(effVal(okr, edits, o.id, k.id, 'title') || '(未填写)', 70) +
        ' 数值目标=' + trunc(effVal(okr, edits, o.id, k.id, 'targetValue') + (ind.unit ? ' ' + effVal(okr, edits, o.id, k.id, 'unit') : '') || num, 30) +
        (kv.length ? ' 述职判定：' + kv.join('、') : '') +
        (kev.filter(e => e.gap).length ? ' 有口径缺口' : ''));
      index[k.id] = { target: 'kr', oId: o.id, krId: k.id, oIdx, krIdx, fields: ['title', 'weight', 'targetValue', 'unit'] };
    });
  });
  return { lines: lines.join('\n'), index };
}

/* LLM 输出白名单校验：id 必须在清单、field 必须对 target 合法，否则丢弃 */
function validate(raw, index, okr, edits) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach(function (s) {
    if (!s || typeof s !== 'object') return;
    const meta = index[s.id];
    const field = String(s.field || '');
    const suggested = String(s.suggested == null ? '' : s.suggested).trim();
    if (!meta || !suggested || meta.fields.indexOf(field) < 0) return;
    if ((field === 'weight' || field === 'targetValue') && !/^-?\d+(\.\d+)?$/.test(suggested)) return;
    out.push({
      target: meta.target, oId: meta.oId, krId: meta.krId, oIdx: meta.oIdx, krIdx: meta.krIdx,
      field, current: String(effVal(okr, edits, meta.oId, meta.krId, field)),
      suggested, reason: trunc(s.reason || '', 120)
    });
  });
  /* 与现值相同的建议无意义，剔除；最多 12 条 */
  return out.filter(s => String(s.current) !== String(s.suggested)).slice(0, 12);
}

function writeSuggest(data) {
  data.generatedAt = data.generatedAt || nowStamp();
  atomicWrite(path.join(DATA, 'okr_suggest.js'),
    '// Open Workbench · OKR AI 辅助建议（npm run okr-ai 生成；仅建议不改数据，无凭据）\n' +
    'window.__OKR_SUGGEST__ = ' + JSON.stringify(data) + ';\n');
  atomicWrite(path.join(DATA, 'okr_suggest.json'), JSON.stringify(data, null, 2));
}

(async function main() {
  const okr = readJson(path.join(DATA, 'okr.json'));
  if (!okr || !Array.isArray(okr.objectives)) {
    writeSuggest({ status: 'error', note: 'data/okr.json 不存在或无 objectives；先 npm run refresh -- --only okr', suggestions: [] });
    console.error('✗ data/okr.json 不可用：先 npm run refresh -- --only okr');
    process.exit(1);
  }
  const edits = readJson(path.join(DATA, 'okr_edits.json'));
  const eng = ai.engines();

  if (!eng.any) {
    writeSuggest({ status: 'unconfigured', model: '', baseSnapshotAt: okr._fetchedAt || okr.generatedAt || '',
      note: '未找到 AI 通道：需要 QoderCLI（bins.qodercli，随 Qoder 安装）或配置 OW_LLM_API_KEY / credctl llm-api-key', suggestions: [] });
    process.stdout.write(JSON.stringify({ status: 'unconfigured', count: 0 }) + '\n');
    console.error('△ 未配置 AI 通道：安装 QoderCLI，或设置 OW_LLM_API_KEY / credctl 存 llm-api-key 后重跑。');
    return;
  }

  const mf = buildManifest(okr, edits);
  const focus = process.argv.indexOf('--focus') >= 0 ? String(process.argv[process.argv.indexOf('--focus') + 1] || '').slice(0, 120) : '';
  const prompt = prompts.get('okr.coach').render({ focusLine: focus ? '本次侧重：' + focus + '。' : '' }, mf.lines);
  const pctx = persona.contextSync('OKR 目标与关键结果教练 ' + focus, {});

  try {
    const r = await ai.askJson(prompt, { temperature: 0.2, timeoutMs: 180000, context: pctx });
    if (!r.ok) throw new Error(r.note);
    const suggestions = validate(r.data && r.data.suggestions, mf.index, okr, edits);

    writeSuggest({
      status: suggestions.length ? 'ok' : 'degraded', model: r.model || eng.model,
      baseSnapshotAt: okr._fetchedAt || okr.generatedAt || '',
      note: suggestions.length ? '' : '模型未给出可通过校验的建议（引用的 id/field 不合法或与现值相同）',
      suggestions
    });
    process.stdout.write(JSON.stringify({ status: 'ok', model: r.model, engine: r.engine, count: suggestions.length }) + '\n');
    console.log('✓ data/okr_suggest.js · ' + suggestions.length + ' 条建议（' + r.model + '）。刷新 okr.html 查看。');
  } catch (e) {
    writeSuggest({ status: 'error', model: eng.qodercli ? 'QoderCLI' : eng.model, baseSnapshotAt: okr._fetchedAt || okr.generatedAt || '',
      note: 'AI 调用失败：' + String(e.message || e).split('\n')[0], suggestions: [] });
    process.stdout.write(JSON.stringify({ status: 'error', count: 0 }) + '\n');
    console.error('✗ AI 调用失败：' + String(e.message || e).split('\n')[0]);
    process.exit(1);
  }
})();
