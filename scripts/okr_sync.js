#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · OKR 编辑同步 CRD（人工确认流）
 *
 * data/okr_edits.json（okr.html「导出待同步」产物）
 *   → tools/sync/okr_write.py dry-run：逐项过目（含 CRD 当前值 / 冲突检测）
 *   → 人工确认：冲突项（CRD 已被他人修改）单独逐项确认
 *   → okr_write.py --confirm 真正回写（PUT objective/user/update）
 *   → 重拉 OKR 快照（npm run refresh -- --only okr），页面刷新后编辑层
 *     会检测「已同步」并提示清除。
 *
 * 红线：对外部系统的写必须逐项人工确认后才落笔；本脚本不自动跳过任何一步。
 * 用法：npm run okr-sync [-- --edits data/okr_edits.json]
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFile } = require('child_process');
const config = require('./lib/config');
const profile = require('./lib/profile');

const ROOT = path.join(__dirname, '..');
/* 与 refresh 同口径：按工作台当前登录用户注入 Cookie 来源（active.json），
 * 否则终端直跑会落回本机 Chrome Default 身份，把编辑写进错误账号的 CRD */
const CHILD_ENV = config.childEnv(profile.userEnv());
const PY_BIN = config.expand(config.load().bins.python3) || 'python3';

const FIELD_LABEL = { title: '标题', desc: '描述', weight: '权重', targetValue: '目标值', unit: '单位' };
const STATE_LABEL = {
  pending: '待同步', written: '已写入', already: 'CRD 已是该值',
  conflict: '冲突·默认跳过', 'kr-missing': 'KR 已不在 CRD', failed: '失败'
};

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function runPy(args, timeoutMs) {
  return new Promise(resolve => {
    execFile(PY_BIN, [path.join(ROOT, 'tools', 'sync', 'okr_write.py')].concat(args),
      { timeout: timeoutMs || 240000, cwd: ROOT, env: CHILD_ENV, maxBuffer: 24 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({
        ok: !err, out: String(stdout || ''), err: String(stderr || ''),
        note: String((err && err.message) || '').split('\n')[0]
      }));
  });
}
function runRefreshOkr() {
  return new Promise(resolve => {
    const c = execFile(process.execPath, [path.join(ROOT, 'scripts', 'refresh.js'), '--only', 'okr'],
      { cwd: ROOT, env: CHILD_ENV, timeout: 300000 }, () => resolve());
    c.stdout.pipe(process.stdout);
    c.stderr.pipe(process.stderr);
  });
}
function lastJson(out) {
  try { return JSON.parse(String(out).trim().split('\n').filter(Boolean).pop()); } catch (e) { return null; }
}
function itemKey(r) { return r.oId + '|' + (r.krId || '') + '|' + r.field; }
function trunc(v, n) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function ask(rl, q) {
  return new Promise(res => rl.question(q, a => res(String(a || '').trim().toLowerCase())));
}

(async function main() {
  const i = process.argv.indexOf('--edits');
  const editsFile = i >= 0 ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'data', 'okr_edits.json');
  console.log('── OKR 编辑同步 CRD ──────────────────────────────');
  console.log('待同步文件：' + path.relative(process.cwd(), editsFile));

  /* ① dry-run：只 find + 差异，不落笔 */
  const dry = await runPy(['--edits', editsFile]);
  const j = lastJson(dry.out);
  if (!j) {
    console.error('✗ 写通道无结果输出' + (dry.err ? '：' + dry.err.trim().split('\n').pop() : dry.note ? '：' + dry.note : ''));
    process.exit(1);
  }
  if (!j.results || !j.results.length) {
    console.log(j.note || '没有待同步的编辑。先在 okr.html 开启编辑模式并「导出待同步」。');
    return;
  }

  /* ② 逐项过目（含 CRD 当前值） */
  console.log('');
  console.log('  #   目标        字段        页面原值 → 新值' + ' '.repeat(18) + 'CRD 当前 / 状态');
  console.log('  ' + '─'.repeat(96));
  j.results.forEach((r, n) => {
    const tgt = r.kind === 'o' ? (r.oId || '').slice(-4) + '（O）' : (r.oId || '').slice(-4) + '·' + (r.krId || '').slice(-4) + '（KR）';
    const line = `  ${String(n + 1).padStart(2)}  ${tgt.padEnd(16)}${(FIELD_LABEL[r.field] || r.field).padEnd(10)}` +
      `${trunc(r.from, 26).padEnd(28)}→ ${trunc(r.to, 26)}`;
    const tail = r.state === 'conflict' ? `当前「${trunc(r.crd, 18)}」≠ 原值 ⚠` :
      r.state === 'already' ? '一致，无需写' : r.state === 'kr-missing' ? r.note : r.state === 'failed' ? '✗ ' + trunc(r.note, 30) : `当前「${trunc(r.crd, 18)}」`;
    console.log(line + '\n      ↳ ' + tail);
  });
  console.log('');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  /* ③ 冲突项逐项确认（外部写红线：CRD 已被他人改过的值须单独点头） */
  const conflicts = j.results.filter(r => r.state === 'conflict');
  const accepted = new Set();
  for (const c of conflicts) {
    console.log(`⚠ 冲突：${(c.oId || '').slice(-4)}${c.krId ? '·' + c.krId.slice(-4) : ''} ${FIELD_LABEL[c.field]}` +
      ` — CRD 当前「${trunc(c.crd, 30)}」，导出原值「${trunc(c.from, 26)}」→ 新值「${trunc(c.to, 26)}」`);
    const a = await ask(rl, '    仍以新值覆盖 CRD？(y/N) ');
    if (a === 'y' || a === 'yes') accepted.add(itemKey(c));
  }

  /* ④ 主确认 */
  const plan = j.results.filter(r => r.state === 'pending')
    .concat(conflicts.filter(c => accepted.has(itemKey(c))));
  if (!plan.length) {
    console.log('没有需要写入的项（全部一致 / 冲突被拒 / 无法定位）。未写任何数据。');
    rl.close();
    return;
  }
  console.log('');
  console.log(`  将写入 CRD（PUT /api/v3/objective/user/update）：${plan.length} 项`);
  const go = await ask(rl, '  确认写入？(y/N) ');
  if (go !== 'y' && go !== 'yes') {
    console.log('已取消，未写任何数据。');
    rl.close();
    return;
  }

  /* ⑤ 真正回写：临时文件只含已确认项；覆盖冲突需 --accept-conflicts */
  const tmp = path.join(ROOT, 'data', 'okr_edits.confirm.json');
  fs.writeFileSync(tmp, JSON.stringify({
    exportedAt: nowStamp(), baseSnapshotAt: j.baseSnapshotAt || '',
    edits: plan.map(r => ({ kind: r.kind, oId: r.oId, krId: r.krId, field: r.field, from: r.from, to: r.to }))
  }, null, 2), 'utf8');
  const args = ['--edits', tmp, '--confirm'];
  if (conflicts.some(c => accepted.has(itemKey(c)))) args.push('--accept-conflicts');

  const run = await runPy(args);
  const rj = lastJson(run.out);
  const written = rj ? (rj.results || []).filter(r => r.state === 'written') : [];
  const failed = rj ? (rj.results || []).filter(r => r.state === 'failed') : [];
  console.log('');
  if (!rj) {
    console.error('✗ 写通道异常' + (run.err ? '：' + run.err.trim().split('\n').pop() : run.note ? '：' + run.note : ''));
    console.error('  保留确认文件以便重试：' + tmp);
    rl.close();
    process.exit(1);
  }
  written.forEach(r => console.log(`  ✓ ${STATE_LABEL[r.state]}  ${r.kind === 'o' ? (r.oId || '').slice(-4) + '（O）' : (r.oId || '').slice(-4) + '·' + (r.krId || '').slice(-4)}  ${FIELD_LABEL[r.field]}：${trunc(r.from, 18)} → ${trunc(r.to, 24)}`));
  if (failed.length) {
    failed.forEach(r => console.log(`  ✗ 失败  ${r.kind === 'o' ? (r.oId || '').slice(-4) + '（O）' : (r.oId || '').slice(-4) + '·' + (r.krId || '').slice(-4)}  ${FIELD_LABEL[r.field]}：${trunc(r.note, 60)}`));
    console.error('  保留确认文件以便重试：' + tmp);
  } else {
    try { fs.unlinkSync(tmp); } catch (e) { /* 忽略 */ }
  }

  /* ⑥ 重拉快照（页面据此把编辑层标记为已同步） */
  if (written.length) {
    console.log('');
    const rf = await ask(rl, '立即重拉 OKR 快照（npm run refresh -- --only okr）？(Y/n) ');
    if (rf !== 'n' && rf !== 'no') await runRefreshOkr();
    console.log('');
    console.log('完成。回到浏览器刷新 okr.html：同步过的编辑会标记「已同步」，可一键清除编辑层。');
  }
  rl.close();
  if (failed.length) process.exit(1);
})().catch(function (e) { console.error(e.stack || e); process.exit(1); });
