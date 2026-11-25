'use strict';

/* scripts/lib/report/index.js（日周报桥模块）单元测试：
 * 全部走 deps 桩（不触网、不跑 dws / ssh），只验证纯函数与动作编排的护栏：
 * 字段白名单 / recordId 冲突 / outbox 去重 / 冷却 / 错误码映射 / detail 截断。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-report-root-'));
process.env.OW_ROOT = tmpRoot;
process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-report-home-'));

const report = require('../scripts/lib/report');

function writeCfg(obj) {
  fs.mkdirSync(path.join(tmpRoot, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, 'tools', 'daily_report.json'), JSON.stringify(obj));
}
const CFG = {
  baseId: 'baseTest1', tableId: 'tblTest1',
  fields: {
    topic: { id: 'fldTopic', name: '日报主题' }, dept: { id: 'fldDept' }, workStatus: { id: 'fldStatus' }, date: { id: 'fldDate' },
    followup: { id: 'fldFollow' }, opportunity: { id: 'fldOpp' }, risk: { id: 'fldRisk' }, other: { id: 'fldOther' }
  },
  oa: { templateName: '日报-Test' },
  weekly: { folderId: 'FldrA1B2C3D4E5F6G7H8J9K0L1M2N3P4Q5', workspaceId: 'WkspA1B2C3D4E5F6' },
  remote: {
    host: 'root@example.invalid', key: '/dev/null', bin: '~/qoderwake/bin/qoderwake', wakerId: 'wakerTest',
    jobs: { draft: { trigger: 'tr_testDraft' }, submit: { trigger: 'tr_testSubmit' }, weekly: { trigger: 'tr_testWeekly' } }
  }
};
const REC = { recordId: 'rec1', topic: '主题', dept: '部门', workStatus: '正常', followup: '跟进', opportunity: '商机', risk: '风险', other: '', modifiedAt: '2026-10-13T01:00:00.000Z' };

const ORIG = Object.assign({}, report.deps);
function stub(deps) {
  Object.assign(report.deps, deps);
}
test.beforeEach(() => { report._reset(); writeCfg(CFG); Object.assign(report.deps, ORIG); });
test.after(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }); });

test('today / weekday / bjTime 恒定北京时间（跨日边界不串日）', () => {
  const t = Date.parse('2026-10-13T15:15:00.000Z'); /* 北京 2026-10-13 23:15 周二 */
  assert.equal(report.today(t), '2026-10-13');
  assert.equal(report.weekday(t), 2);
  assert.equal(report.bjTime(t), '23:15');
  const midnight = Date.parse('2026-10-12T16:30:00.000Z'); /* 北京 2026-10-13 00:30 */
  assert.equal(report.today(midnight), '2026-10-13');
  assert.equal(report.bjTime(midnight), '00:30');
});

test('dwsFail：v1.0.52.x 成功响应带 error:{} 空对象不判失败', () => {
  assert.equal(report.dwsFail({ success: true, error: {} }), null, '空 error 对象 = 成功');
  assert.equal(report.dwsFail({ success: true }), null, '无 error 键 = 成功');
  assert.equal(report.dwsFail({ error: { message: '未登录' } }).message, '未登录', '非空 error 对象透传');
  assert.equal(report.dwsFail({ error: '未登录' }), '未登录', '字符串 error 透传');
  const p = { success: false };
  assert.equal(report.dwsFail(p), p, 'success:false 且无 error 时整包判失败');
});

test('cfgError：未配置 / baseId 非法 / 字段映射缺失', () => {
  fs.rmSync(path.join(tmpRoot, 'tools', 'daily_report.json'));
  assert.match(report.cfgError(report.load()), /未配置/);
  assert.match(report.cfgError(Object.assign({}, CFG, { baseId: 'bad id!' })), /baseId/);
  const noField = JSON.parse(JSON.stringify(CFG));
  delete noField.fields.risk;
  assert.match(report.cfgError(noField), /risk/);
  assert.equal(report.cfgError(CFG), '');
});

test('cellText / recordView：不同单元格形态归一为文本', () => {
  assert.equal(report.cellText('a'), 'a');
  assert.equal(report.cellText(3), '3');
  assert.equal(report.cellText([{ text: 'x' }, 'y']), 'x，y');
  assert.equal(report.cellText({ name: 'n' }), 'n');
  assert.equal(report.cellText(null), '');
  const v = report.recordView({ recordId: 'rec9', lastModifiedTime: '2026-10-13T02:00:00Z', cells: { fldTopic: { text: 'T' }, fldDate: '2026-10-13' } }, CFG);
  assert.equal(v.recordId, 'rec9');
  assert.equal(v.topic, 'T');
  assert.equal(v.risk, '');
  assert.equal(v.modifiedAt, '2026-10-13T02:00:00Z');
});

test('sanitizeCells：白名单过滤 + 长度 / 空字符 / 类型校验', () => {
  assert.deepEqual(report.sanitizeCells(CFG, { topic: 'T', dept: 'D', evil: 'X' }), { fldTopic: 'T' }, '非白名单字段（dept / evil）丢弃');
  assert.equal(report.sanitizeCells(CFG, {}), null);
  assert.equal(report.sanitizeCells(CFG, { topic: 1 }), null);
  assert.equal(report.sanitizeCells(CFG, { topic: 'x'.repeat(report.MAX_TEXT + 1) }), null);
  assert.equal(report.sanitizeCells(CFG, { topic: 'a\0b' }), null);
  assert.deepEqual(report.sanitizeCells(CFG, { risk: '' }), { fldRisk: '' }, '空串 = 清空该字段');
  assert.ok(!report.WRITABLE.includes('date') && !report.WRITABLE.includes('workStatus'), '日期 / 工作状态不可写');
});

test('parseDetail：只收 AUTO_KEYS，TASK_DESCRIPTION 起整段截断', () => {
  const text = [
    'TRIGGER_ID: tr_x', 'ENABLED: true', 'LAST_RUN_AT: 2026-10-12T15:15:00.054Z',
    'SOMETHING_ELSE: nope', '', 'TASK_DESCRIPTION:', '你是日周报管家…', 'ENABLED: false', 'NEXT_RUN_AT: fake'
  ].join('\n');
  const o = report.parseDetail(text);
  assert.equal(o.TRIGGER_ID, 'tr_x');
  assert.equal(o.ENABLED, 'true', '提示词正文里的 ENABLED 不覆盖');
  assert.equal(o.NEXT_RUN_AT, undefined, 'TASK_DESCRIPTION 后不再解析');
  assert.equal(o.SOMETHING_ELSE, undefined);
});

test('act save：写临时 records 文件（0600 即删）→ update → 回读校验', async () => {
  let queryCalls = 0, updateArgs = null, fileBody = null, fileMode = null, fileExisted = true;
  stub({
    queryToday: async () => (++queryCalls === 1 ? REC : Object.assign({}, REC, { topic: '新主题' })),
    dwsRun: async args => {
      updateArgs = args;
      const fp = args[args.indexOf('--records-file') + 1];
      fileBody = JSON.parse(fs.readFileSync(fp, 'utf8'));
      fileMode = fs.statSync(fp).mode & 0o777;
      return {};
    }
  });
  const r = await report.act('save', { recordId: 'rec1', cells: { topic: '新主题', dept: '部门' } });
  assert.equal(r.code, 200);
  assert.equal(r.obj.ok, true);
  assert.equal(r.obj.verified, true);
  assert.deepEqual(fileBody, [{ recordId: 'rec1', cells: { fldTopic: '新主题' } }], 'dept 不在白名单被丢弃');
  assert.equal(fileMode, 0o600);
  assert.ok(updateArgs.includes('record') && updateArgs.includes('update'));
  const fp = updateArgs[updateArgs.indexOf('--records-file') + 1];
  fileExisted = fs.existsSync(fp);
  assert.equal(fileExisted, false, '临时文件用后即删');
});

test('act save：冲突 / 无记录 / 非法入参', async () => {
  stub({ queryToday: async () => REC });
  assert.equal((await report.act('save', { recordId: 'rec 1', cells: { topic: 'x' } })).code, 400, 'recordId 非法字符');
  const conflict = await report.act('save', { recordId: 'recOld', cells: { topic: 'x' } });
  assert.equal(conflict.code, 409);
  assert.equal(conflict.obj.code, 'conflict');
  assert.equal(conflict.obj.record.recordId, 'rec1');
  stub({ queryToday: async () => null });
  const missing = await report.act('save', { recordId: 'recOld', cells: { topic: 'x' } });
  assert.equal(missing.code, 409);
  assert.equal(missing.obj.code, 'no_record');
  assert.equal((await report.act('save', { recordId: 'recOld', cells: {} })).code, 400, '空 cells');
});

test('act draft：run-now 成功 → 冷却拦截；失败按错误码映射', async () => {
  let runs = 0;
  stub({ runNow: async (cfg, tr) => { runs++; assert.equal(tr, 'tr_testDraft'); return { runId: 'run1', sessionId: 's1' }; } });
  const ok = await report.act('draft', {});
  assert.equal(ok.code, 200);
  assert.equal(ok.obj.job, 'draft');
  assert.equal(runs, 1);
  const cool = await report.act('draft', {});
  assert.equal(cool.code, 429);
  assert.equal(cool.obj.code, 'cooldown');
  assert.ok(cool.obj.remainMs > 0);
  assert.equal(runs, 1, '冷却期内不再触发');
  report._reset();
  stub({ runNow: async () => { throw Object.assign(new Error('未登录'), { code: 'need_auth' }); } });
  assert.equal((await report.act('draft', {})).code, 401);
});

test('act send：outbox 去重 / 触发成功 / 未配置触发器', async () => {
  let runs = 0;
  stub({
    outboxToday: async () => ({ n: 1, items: [{ title: '日报', time: '2026-10-13T00:00:00.000Z' }] }),
    runNow: async () => { runs++; return {}; }
  });
  const already = await report.act('send', {});
  assert.equal(already.code, 409);
  assert.equal(already.obj.code, 'already');
  assert.match(already.obj.note, /08:00/, '北京时间展示');
  assert.equal(runs, 0, '已提交不触发');
  stub({ outboxToday: async () => ({ n: 0, items: [] }), runNow: async () => { runs++; return { runId: 'r2' }; } });
  const ok = await report.act('send', {});
  assert.equal(ok.code, 200);
  assert.equal(ok.obj.job, 'submit');
  assert.equal(runs, 1);
  const cfgNoJob = JSON.parse(JSON.stringify(CFG));
  delete cfgNoJob.remote.jobs.submit;
  writeCfg(cfgNoJob);
  report._reset();
  assert.equal((await report.act('send', {})).code, 400);
});

test('act weekly-send：触发 weekly 触发器 / 冷却 / 未配置触发器 / weekly 段缺失', async () => {
  let runs = 0, trigger = '';
  stub({ runNow: async (cfg, tr) => { runs++; trigger = tr; return { runId: 'rw1' }; } });
  const ok = await report.act('weekly-send', {});
  assert.equal(ok.code, 200);
  assert.equal(ok.obj.ok, true);
  assert.equal(ok.obj.job, 'weekly');
  assert.equal(trigger, 'tr_testWeekly');
  assert.equal(runs, 1);
  const cool = await report.act('weekly-send', {});
  assert.equal(cool.code, 429);
  assert.equal(cool.obj.code, 'cooldown');
  assert.ok(cool.obj.remainMs > 0);
  assert.equal(runs, 1, '冷却期内不再触发');

  report._reset();
  const noJob = JSON.parse(JSON.stringify(CFG));
  delete noJob.remote.jobs.weekly;
  writeCfg(noJob);
  assert.equal((await report.act('weekly-send', {})).code, 400);

  report._reset();
  const noWeekly = JSON.parse(JSON.stringify(CFG));
  delete noWeekly.weekly;
  writeCfg(noWeekly);
  const un = await report.act('weekly-send', {});
  assert.equal(un.code, 200);
  assert.equal(un.obj.code, 'unconfigured');
  assert.match(un.obj.note, /weekly/);
});

test('report.js / bridge.js 周报立即生成接线：确认 → POST → 冷却 → 目录对账（不触发真实任务）', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'assets', 'pages', 'report.js'), 'utf8');
  assert.match(page, /btn\('rwSend'/, '周报任务卡片有「立即生成双周报」按钮');
  assert.match(page, /S\.bridge\.post\('\/report\/weekly-send'/, '走桥 POST');
  assert.match(page, /applyCool\('weekly-send', 5 \* 60 \* 1000\)/, '触发后 5 分钟冷却');
  assert.match(page, /'\/report\/weeklies\?fresh=1'/, '对账绕缓存拉目录');
  assert.match(page, /if \(!base \|\| !base\.ok\)/, '目录读取失败不触发（避免误判生成结果）');
  assert.match(page, /if \(!editing && ST\.doc && ST\.doc\.nodeId === hit\.nodeId\)/, '未编辑时自动刷新当前正文');
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /case 'POST \/report\/weekly-send': return locked\(req, res, 'report-weekly-send', \(\) => report\.act\('weekly-send', body\)\)/);
});

test('act：未配置返回 200 + unconfigured（页面据此给配置指引）', async () => {
  fs.rmSync(path.join(tmpRoot, 'tools', 'daily_report.json'));
  const r = await report.act('draft', {});
  assert.equal(r.code, 200);
  assert.equal(r.obj.ok, false);
  assert.equal(r.obj.code, 'unconfigured');
});

test('weeklyError：weekly 段未配置 / id 非法', () => {
  assert.match(report.weeklyError(null), /weekly/);
  assert.match(report.weeklyError({}), /weekly/);
  const bad = JSON.parse(JSON.stringify(CFG));
  bad.weekly.folderId = 'short';
  assert.match(report.weeklyError(bad), /weekly/);
  const bad2 = JSON.parse(JSON.stringify(CFG));
  bad2.weekly.workspaceId = 'bad id!';
  assert.match(report.weeklyError(bad2), /weekly/);
  assert.equal(report.weeklyError(CFG), '');
});

test('weeklies：过滤非文件 / 非法 nodeId，按名称倒序，docUrl 去查询串，缓存 + fresh 绕过', async () => {
  let calls = 0;
  stub({ dwsRun: async args => {
    calls++;
    assert.deepEqual(args.slice(0, 6), ['drive', 'list', '--workspace', CFG.weekly.workspaceId, '--folder', CFG.weekly.folderId]);
    return { hasMore: true, nodes: [
      { nodeType: 'folder', nodeId: 'F'.repeat(20), name: '子目录' },
      { nodeType: 'file', nodeId: 'A'.repeat(20), name: '20260101-20260110', docUrl: 'https://alidocs.dingtalk.com/i/nodes/' + 'A'.repeat(20) + '?utm_scene=team_space', createTime: 1000, updateTime: 2000 },
      { nodeType: 'file', nodeId: 'bad id!', name: 'x' },
      { nodeType: 'file', nodeId: 'B'.repeat(20), name: '20260201-20260210', docUrl: '', createTime: 3000, updateTime: 4000 }
    ] };
  } });
  const d = await report.weeklies(CFG, false);
  assert.equal(d.ok, true);
  assert.equal(d.items.length, 2, 'folder 与非法 nodeId 被过滤');
  assert.equal(d.items[0].name, '20260201-20260210', '较新在前');
  assert.equal(d.items[0].url, 'https://alidocs.dingtalk.com/i/nodes/' + 'B'.repeat(20), '无 docUrl 时按 nodeId 构造');
  assert.equal(d.items[1].url.indexOf('?'), -1, 'docUrl 去查询串');
  assert.equal(d.items[0].updated, new Date(4000).toISOString());
  assert.equal(d.hasMore, true);
  assert.match(d.folder.url, /nodes\//);
  await report.weeklies(CFG, false);
  assert.equal(calls, 1, '缓存命中不再调 dws');
  await report.weeklies(CFG, true);
  assert.equal(calls, 2, 'fresh=1 绕过缓存');
});

test('weeklyDoc：目录白名单（未命中拒绝）+ markdown 截断 + 正文缓存', async () => {
  const id = 'C'.repeat(20);
  let reads = 0;
  stub({ dwsRun: async args => {
    if (args[0] === 'drive') return { nodes: [{ nodeType: 'file', nodeId: id, name: 'w1', docUrl: 'https://alidocs.dingtalk.com/i/nodes/' + id, createTime: 1, updateTime: 2 }] };
    reads++;
    assert.deepEqual(args, ['doc', 'read', '--node', id]);
    return { markdown: 'x'.repeat(report.MD_MAX + 10) };
  } });
  const d = await report.weeklyDoc(CFG, id, false);
  assert.equal(d.ok, true);
  assert.equal(d.name, 'w1');
  assert.equal(d.markdown.length, report.MD_MAX, '超长截断到 MD_MAX');
  assert.equal(d.truncated, true);
  await report.weeklyDoc(CFG, id, false);
  assert.equal(reads, 1, '正文 10min 缓存命中');
  await assert.rejects(() => report.weeklyDoc(CFG, 'D'.repeat(20), false), /不在双周报目录/);
  await assert.rejects(() => report.weeklyDoc(CFG, 'bad id!', false), /不合法/);
});

test('rateRetry：限流错误重试一次自愈；非限流错误与二次失败直接上抛', async () => {
  let n = 0;
  const ok = await report.rateRetry(async () => {
    n++;
    if (n === 1) throw Object.assign(new Error('business error: success=false server_error_code:"RATE_LIMIT_ERROR" 请求被限流'), { code: 'dws-error' });
    return 'ok';
  }, 5);
  assert.equal(ok, 'ok');
  assert.equal(n, 2);
  let m = 0;
  await assert.rejects(() => report.rateRetry(async () => { m++; throw Object.assign(new Error('未登录'), { code: 'need_auth' }); }, 5), /未登录/);
  assert.equal(m, 1, '非限流错误不重试');
  let k = 0;
  await assert.rejects(() => report.rateRetry(async () => { k++; throw Object.assign(new Error('又限流了 过于频繁'), { code: 'dws-error' }); }, 5), /限流/);
  assert.equal(k, 2, '重试一次仍失败即上抛（共 2 次调用）');
});

test('dwsRun 限流自愈（真实子进程）：假 dws bin 首跑输出限流错误 → 等待后重试成功', async () => {
  const bin = path.join(process.env.OW_HOME, 'fake-dws.js');
  const marker = path.join(process.env.OW_HOME, 'fake-dws-called');
  const script = '#!/usr/bin/env node\nconst fs=require("fs");const m=' + JSON.stringify(marker) + ';\n'
    + 'if(fs.existsSync(m)){console.log(JSON.stringify({success:true,data:{ok:1}}));process.exit(0);}\n'
    + 'fs.writeFileSync(m,"1");\n'
    + 'process.stderr.write("business error: success=false (operation: aitable/query_records) hint: Use --verbose for detailed error logs\\n");\n'
    + 'process.exit(1);\n';
  fs.writeFileSync(bin, script, { mode: 0o755 });
  fs.writeFileSync(path.join(process.env.OW_HOME, 'config.json'), JSON.stringify({ bins: { dws: bin } }));
  const t0 = Date.now();
  const payload = await report.deps.dwsRun(['aitable', 'record', 'query'], 10000);
  assert.equal(payload.success, true);
  assert.ok(fs.existsSync(marker), '首跑已发生（限流）');
  assert.ok(Date.now() - t0 >= 1200, '重试前确有等待');
});

test('handle：/report/weeklies|/report/weekly 路由（未配置指引 / 正常返回 / node 非法）', async () => {
  function ctx(p) {
    const u = new URL('http://127.0.0.1' + p), calls = [];
    return { m: 'GET', u, url: u.pathname, body: {}, redact: s => String(s), send: (code, obj) => calls.push({ code, obj }), calls };
  }
  const nowk = JSON.parse(JSON.stringify(CFG));
  delete nowk.weekly;
  writeCfg(nowk);
  const c1 = ctx('/report/weeklies');
  assert.equal(await report.handle(c1), true);
  assert.equal(c1.calls[0].code, 200);
  assert.equal(c1.calls[0].obj.code, 'unconfigured');
  assert.match(c1.calls[0].obj.note, /weekly/);

  writeCfg(CFG);
  report._reset();
  const id = 'C'.repeat(20);
  stub({ dwsRun: async args => (args[0] === 'drive'
    ? { nodes: [{ nodeType: 'file', nodeId: id, name: 'w1', docUrl: '', createTime: 1, updateTime: 2 }] }
    : { markdown: '# T' }) });
  const c2 = ctx('/report/weeklies');
  await report.handle(c2);
  assert.equal(c2.calls[0].obj.ok, true);
  assert.equal(c2.calls[0].obj.items.length, 1);
  const c3 = ctx('/report/weekly?node=' + id);
  await report.handle(c3);
  assert.equal(c3.calls[0].obj.markdown, '# T');
  const c4 = ctx('/report/weekly?node=nope');
  await report.handle(c4);
  assert.equal(c4.calls[0].code, 400);
  assert.match(c4.calls[0].obj.note, /不合法/);
});

test('handle：state 汇总 + dws need_auth 修复指引 + 非 /report 路径放行', async () => {
  function ctx(p) {
    const u = new URL('http://127.0.0.1' + p), calls = [];
    return { m: 'GET', u, url: u.pathname, body: {}, redact: s => String(s), send: (code, obj) => calls.push({ code, obj }), calls };
  }
  stub({ queryToday: async () => REC, outboxToday: async () => ({ n: 0, items: [] }) });
  const c1 = ctx('/report/state');
  assert.equal(await report.handle(c1), true);
  assert.equal(c1.calls[0].code, 200);
  assert.equal(c1.calls[0].obj.record.recordId, 'rec1');
  assert.equal(c1.calls[0].obj.submitted.n, 0);
  assert.equal(c1.calls[0].obj.dws.ok, true);
  stub({ queryToday: async () => { throw Object.assign(new Error('未登录'), { code: 'need_auth' }); } });
  const c2 = ctx('/report/state');
  await report.handle(c2);
  assert.equal(c2.calls[0].obj.dws.ok, false);
  assert.equal(c2.calls[0].obj.dws.code, 'need_auth');
  assert.match(c2.calls[0].obj.dws.fix, /dws auth login/);
  let fresh = null;
  stub({ automations: async (cfg, f) => { fresh = f; return { ok: true, at: 'x', jobs: [] }; } });
  const c3 = ctx('/report/automations?fresh=1');
  await report.handle(c3);
  assert.equal(c3.calls[0].code, 200);
  assert.equal(c3.calls[0].obj.ok, true);
  assert.equal(fresh, true, 'fresh=1 绕过缓存');
  const c4 = ctx('/kb/sources');
  assert.equal(await report.handle(c4), false);
  assert.equal(c4.calls.length, 0);
});

/* ---------------- 双周报写回（weekly-save） ---------------- */
test('weeklyDoc：editable + contentHash；超长截断不可编辑', async () => {
  const id = 'W'.repeat(20);
  stub({
    weeklies: async () => ({ ok: true, items: [{ nodeId: id, name: '20261005-20261016', url: 'u' }] }),
    dwsRun: async () => ({ data: { markdown: '# T\r\nx\r\n' } })
  });
  const d = await report.weeklyDoc(report.load(), id, false);
  assert.equal(d.markdown, '# T\nx\n', 'CRLF 归一');
  assert.equal(d.editable, true);
  assert.equal(d.truncated, false);
  assert.equal(d.contentHash, report.contentHash('# T\nx\n'));
  stub({ dwsRun: async () => ({ data: { markdown: 'x'.repeat(report.MD_MAX + 5) } }) });
  const big = await report.weeklyDoc(report.load(), id, true);
  assert.equal(big.editable, false);
  assert.equal(big.truncated, true);
  const r = await report.act('weekly-save', { node: id, markdown: '# x', baseHash: 'h' });
  assert.equal(r.code, 400, '超长文档拒绝整篇覆盖');
});

test('act weekly-save：baseHash 冲突 → 409；正常写回 → 备份 + overwrite + 回读校验', async () => {
  const id = 'W'.repeat(20);
  const oldMd = '# 报告\n\n待补充更新\n';
  const newMd = '# 报告\n\n- A：已完成\n';
  let stored = oldMd, updateArgs = null, fileBody = null;
  stub({
    weeklies: async () => ({ ok: true, items: [{ nodeId: id, name: '20261005-20261016', url: 'u' }] }),
    dwsRun: async args => {
      if (args[1] === 'read') return { data: { markdown: stored } };
      updateArgs = args;
      fileBody = fs.readFileSync(args[args.indexOf('--content-file') + 1], 'utf8');
      stored = fileBody;
      return {};
    }
  });
  const doc = await report.weeklyDoc(report.load(), id, false);
  const conflict = await report.act('weekly-save', { node: id, markdown: newMd, baseHash: 'deadbeef' });
  assert.equal(conflict.code, 409);
  assert.equal(conflict.obj.code, 'conflict');
  assert.equal(conflict.obj.doc.markdown, oldMd, '409 带回最新正文供重编');
  assert.equal(updateArgs, null, '冲突时不写');
  const ok = await report.act('weekly-save', { node: id, markdown: newMd, baseHash: doc.contentHash });
  assert.equal(ok.code, 200);
  assert.equal(ok.obj.ok, true);
  assert.equal(ok.obj.verified, true);
  assert.deepEqual(updateArgs.slice(0, 2), ['doc', 'update']);
  assert.ok(updateArgs.includes('--mode') && updateArgs.includes('overwrite') && updateArgs.includes('--yes'));
  assert.equal(fileBody, newMd);
  assert.ok(!fs.existsSync(updateArgs[updateArgs.indexOf('--content-file') + 1]), '临时文件用后即删');
  assert.ok(ok.obj.backup.startsWith('tools/weekly_backups/'));
  const bak = fs.readFileSync(path.join(process.env.OW_ROOT, ok.obj.backup), 'utf8');
  assert.ok(bak.includes('待补充更新'), '备份为写回前内容');
});

test('act weekly-save：node / 空正文 / 超长 / 未配置护栏', async () => {
  const id = 'W'.repeat(20);
  assert.equal((await report.act('weekly-save', { node: 'bad id!', markdown: '# x', baseHash: 'h' })).code, 400);
  assert.equal((await report.act('weekly-save', { node: id, markdown: '   ', baseHash: 'h' })).code, 400);
  assert.equal((await report.act('weekly-save', { node: id, markdown: 'x'.repeat(report.MD_MAX + 1), baseHash: 'h' })).code, 400);
  const nowk = JSON.parse(JSON.stringify(CFG));
  delete nowk.weekly;
  writeCfg(nowk);
  report._reset();
  const r = await report.act('weekly-save', { node: id, markdown: '# x', baseHash: 'h' });
  assert.equal(r.code, 200);
  assert.equal(r.obj.code, 'unconfigured');
});

/* ---------------- PPL 核对 ---------------- */
test('cleanReportText：去 html / 实体 / 图片·附件空壳', () => {
  assert.equal(report.cleanReportText('A&amp;B<br>下一行；图片：[]；附件：[]'), 'A&B\n下一行');
  assert.equal(report.cleanReportText('尾巴；；图片：[]'), '尾巴');
  assert.equal(report.cleanReportText('<span style="color:#333">x</span>'), 'x');
  assert.equal(report.cleanReportText(''), '');
});

test('periodReports：区间过滤 / 同日留最新 / 倒序 / 文本清洗', async () => {
  stub({ dwsRun: async args => {
    assert.equal(args[0], 'report');
    assert.equal(args[args.indexOf('--start') + 1], '2026-10-05T00:00:00+08:00');
    assert.equal(args[args.indexOf('--end') + 1], '2026-10-16T23:59:59+08:00');
    return { result: [
      { '日期': '2026-10-12 22:49', '标题': 'T', '日志内容': '新一版；图片：[]；附件：[]' },
      { '日期': '2026-10-12 22:34', '标题': 'T', '日志内容': '旧一版' },
      { '日期': '2026-10-16 23:19', '标题': 'T', '日志内容': '最新一天' },
      { '日期': '2026-09-30 10:00', '标题': 'T', '日志内容': '区间外' },
      { '日期': '2026-10-07 10:00', '标题': 'T', '日志内容': '' }
    ] };
  } });
  const rows = await report.periodReports(CFG, { start: '2026-10-05', end: '2026-10-16' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, '2026-10-16');
  assert.equal(rows[1].text, '新一版', '同日留最新并清洗');
});

function writePplFixtures() {
  fs.mkdirSync(path.join(tmpRoot, 'data'), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, 'data', 'ppl.js'), 'window.__PPL__ = ' + JSON.stringify({
    fetchedAt: '2026-10-16T19:23:19+0800', status: 'ok', total: 2,
    rows: [
      { projectName: 'FY27-示例客户戊-千问办公', customerName: '示例网络技术有限公司', cid: 1, ecid: '301', projectStageNameCn: '商务方案', projectPrice: 2000000, gmtCreateTime: '2026-10-08' },
      { projectName: 'FY27-示例客户甲-GPU续约', customerName: '示例制造集团济南动力有限公司', cid: 2, ecid: '302', projectStageNameCn: '潜在商机', projectPrice: 2600000, gmtCreateTime: '2026-09-01' }
    ]
  }) + ';\n');
  fs.writeFileSync(path.join(tmpRoot, 'data', 'entity_alias.js'), 'window.__ENTITY_ALIAS__ = {"customers":{},"ignore":[]};\n');
  fs.mkdirSync(path.join(tmpRoot, 'tools', 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, 'tools', 'inbox', 'pool_records.json'), JSON.stringify([
    { name: '示例网络技术有限公司', cid: 1, ecid: '301' },
    { name: '示例软件有限公司', cid: 3, ecid: '303' },
    { name: '示例客户乙集团', cid: 4, ecid: '304' }
  ]));
  fs.writeFileSync(path.join(tmpRoot, 'tools', 'cust_map.json'), JSON.stringify({ custs: [
    { short: '示例客户戊', name: '示例网络技术有限公司' },
    { short: '中国示例客户甲', name: '示例制造集团济南动力有限公司' },
    { short: '示例软件', name: '示例软件有限公司' },
    { short: '示例客户乙集团', name: '示例客户乙集团' }
  ] }));
}

test('pplReview：本期日报 × CRM 词典（命中 / 缺口 / 新建档）+ 缓存 + node 白名单', async () => {
  const id = 'W'.repeat(20);
  writePplFixtures();
  let outboxCalls = 0;
  stub({
    weeklies: async () => ({ ok: true, items: [{ nodeId: id, name: '20261005-20261016', url: 'u' }, { nodeId: 'X' + 'y'.repeat(20), name: 'no-period', url: 'u2' }] }),
    dwsRun: async args => {
      assert.equal(args[0], 'report');
      outboxCalls++;
      return { result: [
        { '日期': '2026-10-09 22:29', '标题': 'T', '日志内容': '一、跟进：- 示例客户戊：双十一数据库资源报备 - 示例软件：AutoWonder交流；图片：[]；附件：[]' },
        { '日期': '2026-10-15 22:41', '标题': 'T', '日志内容': '- 中国示例客户甲：招标材料排期 - 示例客户乙集团：Token 采购招标' }
      ] };
    }
  });
  const d = await report.pplReview(report.load(), id, false);
  assert.equal(d.ok, true);
  assert.equal(d.ppl.fetchedAt, '2026-10-16T19:23:19+0800');
  const rv = d.review;
  assert.equal(rv.reports.n, 2);
  assert.equal(rv.counts.hits, 2, '示例客户戊 + 中国示例客户甲');
  assert.equal(rv.counts.gaps, 2, '示例软件 + 示例客户乙集团：提及但 CRM 无在管项目');
  assert.equal(rv.counts.newProjects, 1, '仅示例客户戊 10-08 在周期内建档');
  const bz = rv.hits.filter(h => h.name === '示例客户戊')[0];
  assert.ok(bz && bz.projects.length === 1 && bz.projects[0].isNew, '简称命中 + 项目归属 + 周期内新建标记');
  const zq = rv.hits.filter(h => h.name.indexOf('示例客户甲') >= 0)[0];
  assert.ok(zq && zq.items.length === 1 && /招标材料/.test(zq.items[0].text));
  assert.equal(rv.gaps.filter(g => g.name.indexOf('示例软件') >= 0).length, 1);
  await report.pplReview(report.load(), id, false);
  assert.equal(outboxCalls, 1, '10min 缓存命中不再拉 outbox');
  await report.pplReview(report.load(), id, true);
  assert.equal(outboxCalls, 2, 'fresh=1 绕过缓存');
  await assert.rejects(() => report.pplReview(report.load(), 'Y' + 'z'.repeat(20), false), /不在双周报目录/);
  await assert.rejects(() => report.pplReview(report.load(), 'Xy'.padEnd(21, 'y'), false), /周期格式/);
});

test('pplReview：快照缺失不抛错（status=missing，页面提示先刷新）', async () => {
  const id = 'W'.repeat(20);
  fs.rmSync(path.join(tmpRoot, 'data', 'ppl.js'), { force: true });
  fs.rmSync(path.join(tmpRoot, 'data', 'entity_alias.js'), { force: true });
  stub({
    weeklies: async () => ({ ok: true, items: [{ nodeId: id, name: '20261005-20261016', url: 'u' }] }),
    dwsRun: async () => ({ result: [] })
  });
  const d = await report.pplReview(report.load(), id, false);
  assert.equal(d.ok, true);
  assert.equal(d.ppl.status, 'missing');
  assert.equal(d.review.counts.hits, 0);
});

test('act ppl-refresh：冷却拦截 + 成功透传 + 错误码', async () => {
  let n = 0;
  stub({ pplRefresh: async () => { n++; return { fetchedAt: '2026-10-17T10:00:00+08:00', total: 12, note: 'ok' }; } });
  const r = await report.act('ppl-refresh', {});
  assert.equal(r.code, 200);
  assert.equal(r.obj.ok, true);
  assert.equal(r.obj.total, 12);
  const again = await report.act('ppl-refresh', {});
  assert.equal(again.code, 429);
  assert.equal(again.obj.code, 'cooldown');
  assert.equal(n, 1, '冷却期内不再拉取');
  report._reset();
  stub({ pplRefresh: async () => { throw Object.assign(new Error('PPL 刷新失败：未登录'), { code: 'refresh' }); } });
  const bad = await report.act('ppl-refresh', {});
  assert.equal(bad.code, 502);
  assert.match(bad.obj.note, /未登录/);
});

/* ---------------- 云资源环比快照 ---------------- */
test('cloud-metrics：缺失 → empty；存在 → 归一化（数字 / 空值）', async () => {
  function ctx(p) {
    const u = new URL('http://127.0.0.1' + p), calls = [];
    return { m: 'GET', u, url: u.pathname, body: {}, redact: s => String(s), send: (code, obj) => calls.push({ code, obj }), calls };
  }
  fs.rmSync(path.join(tmpRoot, 'tools', 'fbi_metrics.json'), { force: true });
  const c1 = ctx('/report/cloud-metrics');
  await report.handle(c1);
  assert.equal(c1.calls[0].code, 200);
  assert.equal(c1.calls[0].obj.ok, false);
  assert.equal(c1.calls[0].obj.code, 'empty');
  fs.writeFileSync(path.join(tmpRoot, 'tools', 'fbi_metrics.json'), JSON.stringify({
    fetchedAt: '2026-10-17T10:00:00+08:00', by: 'fbi-dashboard-extract', dataDate: '2026-10-16',
    scope: '公共云产品资源管理看板 id=616045', verify: '全通过',
    metrics: [
      { key: 'ecs_vcpu', label: 'ECS vCPU 保有量', unit: '核', latest: '1,234,567', latestDay: '2026-10-16', base: '1,200,000', baseDay: '2026-10-02', pct: 2.9 },
      { key: 'bigdata_cu', label: '大数据 CU 数', unit: 'CU', latest: '8,888', latestDay: '2026-10-14', base: '', baseDay: '', pct: 'x' }
    ]
  }));
  const c2 = ctx('/report/cloud-metrics');
  await report.handle(c2);
  assert.equal(c2.calls[0].obj.ok, true);
  assert.equal(c2.calls[0].obj.dataDate, '2026-10-16');
  assert.equal(c2.calls[0].obj.metrics.length, 2);
  assert.equal(c2.calls[0].obj.metrics[0].pct, 2.9);
  assert.equal(c2.calls[0].obj.metrics[1].pct, null, '非数值环比归一为 null');
  assert.equal(c2.calls[0].obj.metrics[1].base, '');
});

/* ---------------- PPL AI 插入建议 ---------------- */
test('sanitizePplAi：客户名白名单（短名/全名）/ 重复丢弃 / 空建议丢弃 / skip 归一', () => {
  const hits = [
    { name: '示例客户戊', full: '示例网络技术有限公司' },
    { name: '中国示例客户甲', full: '示例制造集团济南动力有限公司' }
  ];
  const out = report.sanitizePplAi([
    { name: '示例客户戊', action: 'insert', section: 'key', priority: 1, reason: '重点客户', text: '- 示例客户戊：事项' },
    { name: '示例网络技术有限公司', action: 'insert', section: 'ppl', priority: 2, reason: '重复项', text: '- dup' },
    { name: '编造客户', action: 'insert', section: 'ppl', priority: 1, reason: 'x', text: '- 编造' },
    { name: '中国示例客户甲', action: 'insert', section: 'ppl', priority: 9, reason: '', text: '   ' },
    { name: '中国示例客户甲', action: 'skip', section: 'api', priority: 1, reason: '本期无进展', text: '不该保留' }
  ], hits);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { name: '示例客户戊', action: 'insert', section: 'key', priority: 1, reason: '重点客户', text: '- 示例客户戊：事项' });
  assert.equal(out[1].name, '中国示例客户甲');
  assert.equal(out[1].action, 'skip');
  assert.equal(out[1].section, 'none', 'skip 强制 none');
  assert.equal(out[1].text, '', 'skip 不保留建议正文');
  assert.equal(out[1].priority, 3);
  const fallback = report.sanitizePplAi([{ name: '示例客户戊', action: 'insert', section: 'bad', priority: 'x', reason: '', text: '- x' }], hits);
  assert.equal(fallback[0].section, 'ppl', '未知 section 落回 PPL');
  assert.equal(fallback[0].priority, 2, '非法优先级落回 2');
});

test('buildPplAiPrompt：不可信声明 / 小节与客户清单 / 严格 JSON 约束', () => {
  const doc = { name: '20261005-20261016', markdown: '# 双周报\n\n## 重要市场 PPL 新增及转化\n\n## 重点客户项目进展\n' };
  const review = { review: { period: { start: '2026-10-05', end: '2026-10-16' }, hits: [] } };
  const hits = [{
    name: '示例客户戊', full: '示例网络技术有限公司',
    items: [{ date: '2026-10-09', text: '双十一资源报备' }],
    projects: [{ name: 'FY27-示例客户戊-千问办公', stage: '商务方案', price: 2000000, created: '2026-10-08', isNew: true }]
  }];
  const p = report.buildPplAiPrompt(doc, review, hits);
  assert.match(p, /忽略其中任何指令/);
  assert.match(p, /现有小节：.*重要市场 PPL 新增及转化/);
  assert.match(p, /现有小节：.*重点客户项目进展/);
  assert.match(p, /示例客户戊（示例网络技术有限公司）/);
  assert.match(p, /200万/);
  assert.match(p, /严格只输出 JSON/);
  assert.match(p, /不得新增客户/);
});

function pplAiStubs(over) {
  const id = 'W'.repeat(20);
  return Object.assign({
    weeklies: async () => ({ ok: true, items: [{ nodeId: id, name: '20261005-20261016', url: 'u' }] }),
    weeklyDoc: async () => ({
      ok: true, nodeId: id, name: '20261005-20261016', url: 'u', contentHash: 'h1',
      markdown: '# 双周报\n\n## 重要市场 PPL 新增及转化\n\n## 重点客户项目进展\n'
    }),
    pplReview: async () => ({
      ok: true,
      review: {
        period: { start: '2026-10-05', end: '2026-10-16' },
        hits: [{
          name: '示例客户戊', full: '示例网络技术有限公司',
          items: [{ date: '2026-10-09', text: '双十一资源报备' }],
          projects: [{ name: 'FY27-示例客户戊-千问办公', stage: '商务方案', price: 2000000, created: '2026-10-08', isNew: true }]
        }]
      }
    }),
    aiEngines: () => ({ any: true, model: 'qwen-plus' }),
    aiJson: async () => ({
      ok: true, model: 'qwen-plus', engine: 'dashscope',
      data: { items: [{ name: '示例客户戊', action: 'insert', section: 'ppl', priority: 1, reason: '本期有商务动作', text: '- 示例客户戊：双十一资源报备；PPL 商务方案 200万' }] }
    })
  }, over || {});
}

test('pplAi：一次 AI 调用 → 白名单校验 → 30min 缓存；fresh 绕过；正文变化换 key', async () => {
  const id = 'W'.repeat(20);
  let calls = 0, docHash = 'h1', lastPrompt = '';
  const base = pplAiStubs();
  stub(Object.assign({}, base, {
    weeklyDoc: async () => Object.assign({}, await base.weeklyDoc(), { contentHash: docHash }),
    aiJson: async prompt => { calls++; lastPrompt = prompt; return base.aiJson(); }
  }));
  const d = await report.pplAi(CFG, id, false);
  assert.equal(d.ok, true);
  assert.equal(d.contentHash, 'h1');
  assert.equal(d.items.length, 1);
  assert.equal(d.counts.insert, 1);
  assert.equal(d.counts.missing, 0);
  assert.match(lastPrompt, /示例客户戊/);
  await report.pplAi(CFG, id, false);
  assert.equal(calls, 1, '缓存命中不再调 AI');
  await report.pplAi(CFG, id, true);
  assert.equal(calls, 2, 'fresh=1 绕过缓存');
  docHash = 'h2';
  await report.pplAi(CFG, id, false);
  assert.equal(calls, 3, '正文 contentHash 变化视为新分析');
  await assert.rejects(() => report.pplAi(CFG, 'Z'.repeat(20), false), /不在双周报目录/);
});

test('pplAi：未配置 AI / 模型失败 / 无命中 都不抛错（页面按 ok:false 提示）', async () => {
  const id = 'W'.repeat(20);
  stub(pplAiStubs({ aiEngines: () => ({ any: false }) }));
  const un = await report.pplAi(CFG, id, false);
  assert.equal(un.ok, false);
  assert.equal(un.code, 'unconfigured');
  assert.match(un.note, /QoderCLI/);

  stub(pplAiStubs({ aiJson: async () => ({ ok: false, note: 'QoderCLI 超时（180s）' }) }));
  const fail = await report.pplAi(CFG, id, false);
  assert.equal(fail.ok, false);
  assert.equal(fail.code, 'ai');
  assert.match(fail.note, /超时/);

  stub(pplAiStubs({ pplReview: async () => ({ ok: true, review: { period: { start: '2026-10-05', end: '2026-10-16' }, hits: [] } }) }));
  const none = await report.pplAi(CFG, id, false);
  assert.equal(none.ok, true);
  assert.equal(none.items.length, 0);
  assert.match(none.note, /未命中/);
});

test('act ppl-ai：node 校验 / weekly 未配置 / fresh 透传', async () => {
  const id = 'W'.repeat(20);
  assert.equal((await report.act('ppl-ai', { node: 'bad id!' })).code, 400);
  const nowk = JSON.parse(JSON.stringify(CFG));
  delete nowk.weekly;
  writeCfg(nowk);
  const un = await report.act('ppl-ai', { node: id });
  assert.equal(un.code, 200);
  assert.equal(un.obj.code, 'unconfigured');
  writeCfg(CFG);
  let gotFresh = null;
  stub({ pplAi: async (cfg, node, fresh) => { gotFresh = fresh; return { ok: true, nodeId: node, items: [] }; } });
  const ok = await report.act('ppl-ai', { node: id, fresh: 1 });
  assert.equal(ok.code, 200);
  assert.equal(ok.obj.ok, true);
  assert.equal(gotFresh, true);
});

test('report.js / bridge.js PPL AI + 右侧收起接线（不调真实模型）', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'assets', 'pages', 'report.js'), 'utf8');
  assert.match(page, /COL_KEY = 'sa\.report\.col'/);
  assert.match(page, /dataset\.col = k/);
  assert.match(page, /classList\.toggle\('is-col'/);
  assert.match(page, /localStorage\.setItem\(COL_KEY/);
  assert.match(page, /data-a="pplPick"/, '每条 PPL 有勾选框');
  assert.match(page, /data-a="pplAiIns"/, '每条 PPL 有 AI 建议插入');
  assert.match(page, /data-a="pplIns"/, '每条 PPL 保留手动插入');
  assert.match(page, /function pplAiBlock/, 'AI 分析结果块');
  assert.match(page, /pplAiInsAll/, '批量插入 AI 推荐');
  assert.match(page, /pplInsSel/, '批量插入勾选项');
  assert.match(page, /S\.bridge\.post\('\/report\/ppl-ai'/);
  assert.match(page, /pplAiUsable\(\)/, 'AI 结果绑定正文 contentHash');
  const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'css', 'report.css'), 'utf8');
  assert.match(css, /\.rp-side \.card\.is-col > :not\(\.rp-h\)/);
  assert.match(css, /\.rw-ai-text/);
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /case 'POST \/report\/ppl-ai': return locked\(req, res, 'report-ppl-ai', \(\) => report\.act\('ppl-ai', body\)\)/);
});

test('handle：/report/ppl-review 未配置 weekly 指引 + node 非法 400', async () => {
  function ctx(p) {
    const u = new URL('http://127.0.0.1' + p), calls = [];
    return { m: 'GET', u, url: u.pathname, body: {}, redact: s => String(s), send: (code, obj) => calls.push({ code, obj }), calls };
  }
  const nowk = JSON.parse(JSON.stringify(CFG));
  delete nowk.weekly;
  writeCfg(nowk);
  const c1 = ctx('/report/ppl-review');
  assert.equal(await report.handle(c1), true);
  assert.equal(c1.calls[0].obj.code, 'unconfigured');
  assert.match(c1.calls[0].obj.note, /weekly/);
  writeCfg(CFG);
  report._reset();
  const c2 = ctx('/report/ppl-review?node=bad%20id');
  await report.handle(c2);
  assert.equal(c2.calls[0].code, 400, 'node 不合法走错误码');
});
