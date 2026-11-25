#!/usr/bin/env node
/**
 * crs_jobs — CRS 报备宿主任务队列 CLI（给 Qoder 宿主 / 人手动排查用）
 *
 * 队列文件：OW_HOME/crs-jobs.json（0600，仓库外），由 scripts/lib/crs/store.js 维护。
 * 写 CRS 只发生在宿主任务里（用 crs_demand_mcp）；本 CLI 只读写本地队列，
 * 命令文本本身不含任何 CRS 写工具名。
 *
 * 用法：
 *   node tools/crs_jobs.js list [--status queued|claimed|submitted|failed|cancelled] [--json]
 *   node tools/crs_jobs.js drafts [--json]
 *   node tools/crs_jobs.js show <id> [--json]
 *   node tools/crs_jobs.js claim [--limit N] [--by host]      输出 JSON（宿主消费）
 *   node tools/crs_jobs.js result <id> --file <json> [--by host]
 *   node tools/crs_jobs.js fail <id> --message "原因"
 *   node tools/crs_jobs.js requeue <id> [--by host]
 *   node tools/crs_jobs.js cancel <id> [--by host]           仅排队中可取消
 *   node tools/crs_jobs.js scan [--max N] [--json]           只建草稿，绝不自动入队
 *
 * 退出码：0 成功；1 失败（code 见 stdout 的 JSON）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const store = require(path.join(ROOT, 'scripts/lib/crs/store.js'));
const crs = require(path.join(ROOT, 'scripts/lib/crs/index.js'));
const F = require(path.join(ROOT, 'assets/models/crs-file-model.js'));
const config = require(path.join(ROOT, 'scripts/lib/config.js'));

const BOOL = { json: 1 };
const VAL = { status: 1, limit: 1, by: 1, file: 1, message: 1, max: 1 };

function parse(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.slice(0, 2) !== '--') { out._.push(a); continue; }
    const eq = a.indexOf('=');
    const k = (eq > 0 ? a.slice(2, eq) : a.slice(2));
    if (BOOL[k]) { out[k] = true; continue; }
    if (VAL[k]) {
      out[k] = eq > 0 ? a.slice(eq + 1) : argv[++i];
      continue;
    }
    out[k] = true;
  }
  return out;
}

function die(res, code) {
  const payload = res && typeof res === 'object' ? res : { ok: false, note: String(res || '失败') };
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  process.exit(code == null ? 1 : code);
}
function say(s) { process.stdout.write(String(s) + '\n'); }
function pad(s, n) { s = String(s == null ? '' : s); return s.length >= n ? s : s + ' '.repeat(n - s.length); }

function line(j) {
  const f = j.form || {};
  return pad(j.status.toUpperCase(), 10) + pad(j.id, 16)
    + pad(f.customerName || f.customerKey || '—', 26)
    + pad(f.model || '—', 24)
    + pad(F.quotaText(f), 26)
    + String(j.updatedAt || j.at || '').replace('T', ' ').slice(0, 16);
}

function table(rows, head) {
  say(pad(head[0], 10) + pad(head[1], 16) + pad(head[2], 26) + pad(head[3], 24) + pad(head[4], 26) + head[5]);
  rows.forEach(r => say(line(r)));
  if (!rows.length) say('（空）');
}

function readJsonArg(p) {
  const fp = path.resolve(String(p || ''));
  const st = fs.statSync(fp);
  if (!st.isFile()) throw new Error('不是文件：' + fp);
  if (st.size > 64 * 1024) throw new Error('回写文件超过 64KB，只接受结构化结果 JSON');
  const text = fs.readFileSync(fp, 'utf8');
  const doc = JSON.parse(text);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('回写文件应为 JSON 对象');
  return doc;
}

function help() {
  say('crs_jobs — CRS 报备宿主任务队列 CLI');
  say('  node tools/crs_jobs.js list [--status S] [--json]');
  say('  node tools/crs_jobs.js drafts [--json]');
  say('  node tools/crs_jobs.js show <id> [--json]');
  say('  node tools/crs_jobs.js claim [--limit N] [--by host]');
  say('  node tools/crs_jobs.js result <id> --file <json> [--by host]');
  say('  node tools/crs_jobs.js fail <id> --message "原因"');
  say('  node tools/crs_jobs.js requeue <id> [--by host]');
  say('  node tools/crs_jobs.js cancel <id> [--by host]');
  say('  node tools/crs_jobs.js scan [--max N] [--json]');
  say('队列：' + store.file(config.paths().home));
}

function main() {
  const a = parse(process.argv.slice(2));
  const cmd = a._[0] || 'help';

  if (cmd === 'help' || a.help) { help(); return; }

  if (cmd === 'list') {
    const v = store.view();
    let rows = v.jobs;
    if (a.status) rows = rows.filter(j => j.status === a.status);
    if (a.json) { say(JSON.stringify({ ok: true, stats: v.stats, jobs: rows }, null, 2)); return; }
    table(rows, ['状态', '任务', '客户', '模型', '额度', '更新时间']);
    const s = v.stats || {};
    say('');
    say('草稿 ' + (s.drafts || 0) + ' · 排队 ' + (s.queued || 0) + ' · 执行中 ' + (s.claimed || 0)
      + ' · 已提交 ' + (s.submitted || 0) + ' · 失败 ' + (s.failed || 0) + ' · 取消 ' + (s.cancelled || 0));
    return;
  }

  if (cmd === 'drafts') {
    const v = store.view();
    if (a.json) { say(JSON.stringify({ ok: true, drafts: v.drafts }, null, 2)); return; }
    v.drafts.forEach(function (d) {
      say(pad(d.id, 16) + pad(d.form.customerName || '—', 24) + pad(d.form.model || '—', 22)
        + pad(F.quotaText(d.form), 24)
        + (d.missing && d.missing.length ? '缺：' + d.missing.join('、') : '可入队'));
    });
    if (!v.drafts.length) say('（无草稿）');
    return;
  }

  if (cmd === 'show') {
    const id = a._[1];
    if (!id) die({ ok: false, note: '用法：show <id>' });
    const g = store.getDraft(id);
    if (g.ok) { say(JSON.stringify(g, null, 2)); return; }
    const v = store.view();
    const j = v.jobs.filter(x => x.id === id)[0];
    if (!j) die(g);
    say(JSON.stringify({ ok: true, job: j }, null, 2));
    return;
  }

  if (cmd === 'claim') {
    const r = store.claim({ limit: Number(a.limit) || 1, by: a.by || 'host' });
    if (!r.ok) die(r);
    say(JSON.stringify(r, null, 2));
    return;
  }

  if (cmd === 'result') {
    const id = a._[1];
    if (!id) die({ ok: false, note: '用法：result <id> --file <json>' });
    if (!a.file) die({ ok: false, note: '缺少 --file <json>' });
    let payload;
    try { payload = readJsonArg(a.file); } catch (e) { die({ ok: false, note: String((e && e.message) || e) }); }
    const r = store.writeResult(id, payload, { by: a.by || 'host' });
    if (!r.ok) die(r);
    say(JSON.stringify({ ok: true, replay: !!r.replay, job: r.job, draft: r.draft || null }, null, 2));
    return;
  }

  if (cmd === 'fail') {
    const id = a._[1];
    if (!id) die({ ok: false, note: '用法：fail <id> --message "原因"' });
    const r = store.failJob(id, a.message || '执行失败', { by: a.by || 'host' });
    if (!r.ok) die(r);
    say(JSON.stringify({ ok: true, job: r.job }, null, 2));
    return;
  }

  if (cmd === 'requeue') {
    const id = a._[1];
    if (!id) die({ ok: false, note: '用法：requeue <id>' });
    const r = store.requeueJob(id, { by: a.by || 'host' });
    if (!r.ok) die(r);
    say(JSON.stringify({ ok: true, job: r.job, draft: r.draft || null }, null, 2));
    return;
  }

  if (cmd === 'cancel') {
    const id = a._[1];
    if (!id) die({ ok: false, note: '用法：cancel <id>' });
    const r = store.cancelJob(id, { by: a.by || 'manual', note: a.message || '' });
    if (!r.ok) die(r);
    say(JSON.stringify({ ok: true, job: r.job }, null, 2));
    return;
  }

  if (cmd === 'scan') {
    const r = crs.scan(ROOT, { maxDrafts: a.max });
    if (!r.ok) die(r);
    if (a.json) { say(JSON.stringify(r, null, 2)); return; }
    say('新增草稿 ' + r.created.length + ' 条（缺口 ' + r.gaps + '；跳过：无模型 ' + r.skipped.no_model
      + ' / 重复 ' + r.skipped.duplicate + ' / 无客户 ' + r.skipped.no_customer + '）');
    r.created.forEach(function (c) {
      say('  ' + pad(c.id, 16) + c.summary + (c.warnings && c.warnings.length ? '（' + c.warnings.join('；') + '）' : ''));
    });
    say('定时扫描只建草稿；入队与提交必须人工确认。');
    return;
  }

  die({ ok: false, note: '未知命令：' + cmd + '（node tools/crs_jobs.js help）' });
}

try { main(); } catch (e) {
  die({ ok: false, note: String((e && e.message) || e) });
}
