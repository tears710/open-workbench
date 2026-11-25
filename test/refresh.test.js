'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const refreshPath = path.join(root, 'scripts', 'refresh.js');
const refreshSource = fs.readFileSync(refreshPath, 'utf8');
/* 子进程 PATH 由 scripts/lib/config.js 统一拼装（refresh / bridge 共用） */
const configSource = fs.readFileSync(path.join(root, 'scripts', 'lib', 'config.js'), 'utf8');
const pageSource = fs.readFileSync(path.join(root, 'assets', 'pages', 'dingtalk.js'), 'utf8');
const pageHtml = fs.readFileSync(path.join(root, 'pages', 'dingtalk.html'), 'utf8');
const watchExample = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'dingtalk_watch.json.example'), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function loadRefreshSubject() {
  assert.match(refreshSource, /if \(require\.main === module\)/);
  return require(refreshPath);
}

test('package test script runs every test file', () => {
  /* 目录形式由 Node 自己展开，Windows cmd/PowerShell 下不依赖 shell glob */
  assert.equal(packageJson.scripts.test, 'node --test test/');
});

test('M7: runGroup 兜底单组运行器异常，不短路 Promise.all 并行批', () => {
  assert.match(refreshSource, /try \{ await RUNNERS\[g\]\(local\); \}\n\s*catch \(e\) \{ local\.push\(\{ name: capLabel\(g\), status: 'error'/,
    'runGroup 必须捕获运行器异常转为本组 error 结果，否则一组抛错整批 reject、剩余组跳过');
});

test('refresh import is guarded and exposes only pure dingtalk result and notify diff helpers', () => {
  const subject = loadRefreshSubject();

  assert.deepEqual(Object.keys(subject).sort(), ['custDiffNotify', 'custUsageNotify', 'dingtalkResultStatus', 'leadsDiffNotify', 'parseDingtalkStat', 'summaryCompletionLine']);
});

test('leadsDiffNotify only reports ids missing from the previous snapshot baseline', () => {
  const { leadsDiffNotify } = loadRefreshSubject();

  assert.deepEqual(leadsDiffNotify([], [{ id: 'a', name: '甲' }]), [], '空基线（首跑）不把存量当新增');
  assert.deepEqual(leadsDiffNotify(undefined, [{ id: 'a' }]), []);
  const items = leadsDiffNotify(
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'b' }, { id: 'c', name: '丙', bucket: 'open', relState: '可以关联', summary: '一句话' }]
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'lead-c');
  assert.equal(items[0].kind, 'lead');
  assert.match(items[0].title, /新线索：丙/);
  assert.equal(items[0].link, 'leads.html');
  assert.ok(items[0].summary.includes('可以关联'), '通知带上可动性档位');
  assert.ok(items[0].summary.includes('一句话'));
});

test('custDiffNotify reports layer changes only when both old and new labels exist', () => {
  const { custDiffNotify } = loadRefreshSubject();
  const mk = layerLabel => ({ value: { layerLabel } });

  const items = custDiffNotify({ 甲: mk('SKA'), 乙: mk('KA'), 丙: { value: {} } }, { 甲: mk('TKA'), 乙: mk('KA'), 丙: mk('KA') });
  assert.equal(items.length, 1, '乙未变、丙为首评（null→值）均不通知');
  assert.match(items[0].id, /^cust-[a-z0-9]+-[a-z0-9]+$/, 'id 白名单 ASCII：中文键走稳定哈希');
  assert.match(items[0].title, /甲 → TKA/);
  assert.deepEqual(custDiffNotify({}, { 甲: mk('TKA') }), [], '无旧画像不通知');
});

test('custUsageNotify：逐户周环比下降一条，id 含数据日幂等，摘要带两期值与绝对增减', () => {
  const { custUsageNotify } = loadRefreshSubject();
  const data = {
    dataDate: '20261114', wowBaseDate: '20261107', wowDays: 7,
    rows: [
      { cid: 'a', name: '甲', ecs_vcpu: 80, oss_tb: 10, db_cpu: 0, ack_cpu: 0, eci_cpu: 0, net_cu: 100,
        wow: { ecs: { p: -0.2, d: -20 }, oss: { p: 0, d: 0 } }, wowAlert: ['ecs'] },
      { cid: 'b', name: '乙', ecs_vcpu: 3000, oss_tb: 5, db_cpu: 0, ack_cpu: 100, eci_cpu: 0, net_cu: 0,
        wow: { cloud: { p: -0.1, d: -10 } }, wowAlert: ['cloud'] },
      { cid: 'c', name: '丙', ecs_vcpu: 10, oss_tb: 0, db_cpu: 0, ack_cpu: 0, eci_cpu: 0, net_cu: 0,
        wow: { ecs: { p: 0.02, d: 1 } }, wowAlert: [] }
    ]
  };
  const items = custUsageNotify(data);
  assert.equal(items.length, 2, '只报达到提醒阈值且有 wowAlert 的客户');
  assert.equal(items[0].id, 'custusage-20261114-a', '按最大降幅排序');
  assert.equal(items[0].kind, 'cust');
  assert.equal(items[0].link, 'lifecycle.html#grow:resledger', '站内深链落到资源台账');
  assert.match(items[0].title, /甲/);
  assert.match(items[0].summary, /ECS 100→80 核（-20.0%）/);
  assert.match(items[0].summary, /2026-11-07/);
  assert.match(items[1].summary, /云原生 110→100 核（-10.0%）/);
  assert.deepEqual(custUsageNotify({ dataDate: '20261114', rows: data.rows }), [], '无对比日不提醒');
  assert.deepEqual(custUsageNotify(null), []);
});

test('dingtalk child result rejects missing invalid false error and unknown statuses', () => {
  const { dingtalkResultStatus, parseDingtalkStat } = loadRefreshSubject();

  assert.equal(dingtalkResultStatus({ status: 'degraded', ok: true }), 'degraded');
  assert.equal(dingtalkResultStatus({ status: 'ok', degraded: false, ok: true }), 'ok');
  assert.equal(dingtalkResultStatus({ status: 'ok' }), 'error');
  assert.equal(dingtalkResultStatus({ ok: false, status: 'ok' }), 'error');
  assert.equal(dingtalkResultStatus({ status: 'error' }), 'error');
  assert.equal(dingtalkResultStatus({ status: 'mystery', ok: true }), 'error');
  assert.equal(dingtalkResultStatus(null), 'error');
  assert.deepEqual(parseDingtalkStat('not json\n'), { ok: false, code: 'invalid_json' });
  assert.deepEqual(parseDingtalkStat(''), { ok: false, code: 'missing_json' });
  assert.match(refreshSource, /status:\s*dingtalkResultStatus\(stat\)/);
});

test('summary completion line distinguishes errors degraded data and full success', () => {
  const { summaryCompletionLine } = loadRefreshSubject();

  assert.match(summaryCompletionLine(1, 0), /1 个源失败/);
  assert.match(summaryCompletionLine(0, 2), /2 个源降级/);
  assert.doesNotMatch(summaryCompletionLine(0, 2), /全部源刷新完成/);
  assert.equal(summaryCompletionLine(0, 0), '  全部源刷新完成。');
});

test('refresh PATH includes supported local dws wrapper directories', () => {
  assert.match(refreshSource, /config\.childPath\(\)/);
  assert.match(configSource, /\.qoder['"],\s*['"]bin/);
  assert.match(configSource, /\.qoderwork['"],\s*['"]bin/);
  assert.match(configSource, /\.local['"],\s*['"]bin/);
});

test('dingtalk page removes stale limits and renders escaped degraded source names', () => {
  assert.doesNotMatch(pageSource, /dws-core/);
  assert.doesNotMatch(pageSource, /v1\.0\.23\.1/);
  assert.doesNotMatch(pageSource, /20\s*页\s*[×x]\s*50/);
  assert.match(pageSource, /d\.status\s*===\s*['"]degraded['"]/);
  assert.match(pageSource, /sourceFailures/);
  assert.match(pageSource, /failureNames\.map\(esc\)/);
  assert.match(pageSource, /数据降级/);
});

test('dingtalk page exposes the customer-group ledger DOM contract and data fields', () => {
  assert.match(pageHtml, /客户群台账/);
  assert.doesNotMatch(pageHtml, /dt-group-filter/);
  assert.match(pageHtml, /id="dt-group-q"/);
  assert.match(pageHtml, /id="dt-group-seg"/);
  assert.match(pageHtml, /id="dt-group-days"/);
  assert.match(pageHtml, /id="dt-group-role"/);
  assert.match(pageHtml, /id="dt-tag-filter"/);
  assert.match(pageHtml, /id="dt-group-body"/);
  for (const field of ['d.groups', 'active90', 'createdKnown', 'groupLedgerStatus', 'groupCatalogComplete']) assert.match(pageSource, new RegExp(field.replace('.', '\\.')));
  assert.match(pageSource, /customerStatus === 'matched' && group\.active90 === true/);
  assert.match(pageSource, /群目录完整/);
  assert.match(pageSource, /部分字段未知/);
  assert.match(pageSource, /当前返回可能不完整，不能作完整否定/);
  assert.match(pageSource, /未知/);
  assert.match(pageSource, /S\.openCust/);
});

test('dingtalk page exposes focused campaign group ledgers', () => {
  assert.match(pageHtml, /data-tab="campaign"/);
  assert.match(pageHtml, /重点关注战役群台账/);
  assert.match(pageHtml, /id="dt-campaign-body"/);
  assert.match(pageHtml, /id="dt-campaign-activity"/);
  assert.match(pageHtml, /id="dt-campaign-kind"/);
  assert.match(pageHtml, /id="dt-campaign-role"/);
  assert.match(pageHtml, /id="dt-campaign-q"/);
  assert.match(pageHtml, /dingtalk-group-details\.js/);
  assert.match(pageSource, /千问办公/);
  assert.match(pageSource, /AutoWonder/);
  assert.match(pageSource, /function renderCampaignLedger/);
  assert.match(pageSource, /campaignsOf\(/);
});

test('dingtalk page drops active-top and todos tabs and renders off-catalog ledger groups', () => {
  assert.doesNotMatch(pageHtml, /活跃群 TOP/);
  assert.doesNotMatch(pageHtml, /data-tab="active"/);
  assert.doesNotMatch(pageHtml, /data-tab="todos"/);
  assert.doesNotMatch(pageHtml, /id="dtActive"/);
  assert.doesNotMatch(pageHtml, /id="dtTodos"/);
  assert.doesNotMatch(pageSource, /function renderActive/);
  assert.doesNotMatch(pageSource, /function renderTodos/);
  assert.match(pageSource, /ledgerSource === 'conv'/);
  assert.match(pageSource, /目录外/);
  assert.match(pageSource, /dt-group-seg/);
  assert.match(pageSource, /dt-group-days/);
  assert.match(pageSource, /dt-group-role/);
  assert.match(pageSource, /renderMatrix/);
});

test('dingtalk scan copy names all authoritative and short-window sources without calling legacy union complete', () => {
  assert.match(pageSource, /group list-all/);
  assert.match(pageSource, /窗口内消息时间推导/);
  assert.match(pageSource, /按真实 CID 关联/);
  assert.match(pageSource, /短窗口/);
  assert.doesNotMatch(pageSource, /三通道并集而非全量会话目录/);
  assert.match(refreshSource, /totalGroups/);
  assert.match(refreshSource, /customerMatchedGroups/);
  assert.match(refreshSource, /pendingCustomerGroups/);
  assert.match(refreshSource, /activeGroups90/);
  assert.match(refreshSource, /knownCreatedGroups/);
  assert.match(refreshSource, /部分数据|旧快照/);
  assert.doesNotMatch(refreshSource, /个源降级（沿用旧数据）/);
});

test('dingtalk example config includes bounded group ledger settings', () => {
  assert.equal(watchExample.groupActivityDays, 30);
  assert.equal(watchExample.maxMessagePages, 40);
  assert.equal(watchExample.maxMentionPages, 4);
  assert.equal(watchExample.maxGroupInfoLookups, undefined);
  assert.equal(watchExample.groupInfoConcurrency, undefined);
  assert.match(refreshSource, /runNode\('fetch_dingtalk\.js',\s*tmo\('dingtalk',\s*15\s*\*\s*60\s*\*\s*1000\)\)/);
});

test('refresh evaluates caps up front and skips child processes for unconfigured groups', () => {
  assert.match(refreshSource, /RUN\.caps = caps\.evaluate\(/);
  assert.match(refreshSource, /const cs = groupCapState\(g\);/);
  assert.match(refreshSource, /if \(cs !== 'ok' && g !== 'data'\)/);
  assert.match(refreshSource, /能力未配置，对应页面隐藏/);
  assert.match(refreshSource, /已在系统设置关闭（features），对应页面隐藏/);
});

test('refresh reuses snapshots by _fetchedAt and writes lastRun back into _caps.js', () => {
  assert.match(refreshSource, /function snapHasData\(file\)[\s\S]{0,200}_fetchedAt/);
  assert.match(refreshSource, /capsdoc\.materialize\(RUN\.caps, caps\.pagesVisible\(RUN\.caps\), \{ lastRun: /);
  assert.match(refreshSource, /results\.some\(r => r\.status === 'error'\)\) process\.exitCode = 1;/);
  assert.match(refreshSource, /--lenient/);
});

test('worstOf aggregates group state with disabled and unconfigured floors', () => {
  assert.match(refreshSource, /function worstOf\(items\)[\s\S]{0,400}return ss\[0\] \|\| 'error';/);
  assert.match(refreshSource, /ss\.every\(s => s === 'disabled'\)/);
  assert.match(refreshSource, /ss\.every\(s => s === 'disabled' \|\| s === 'unconfigured'\)/);
});

test('refresh lock, native node binary, large maxBuffer and ENOENT hint (T3.5/T3.7)', () => {
  assert.match(refreshSource, /const atomicWrite = util\.atomicWrite;/);
  assert.match(refreshSource, /util\.acquireLock\(lockFp\)/);
  assert.match(refreshSource, /util\.releaseLock\(lockFp\)/);
  assert.match(refreshSource, /已有刷新在运行（pid /);
  assert.match(refreshSource, /execFile\(process\.execPath, \[path\.join\(ROOT, 'tools', sub, script\)\]\.concat\(args \|\| \[\]\)/);
  assert.match(refreshSource, /maxBuffer: 24 \* 1024 \* 1024/);
  assert.match(refreshSource, /未找到 ' \+ bin \+ '，请运行 npm run doctor 检查可执行文件配置/);
  assert.match(refreshSource, /main\(\)\.catch/);
});
