'use strict';
/* 日志审计：脱敏、级别/归因规则、文本与动作解析、上下文诊断、快照物化与常驻监控 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const logaudit = require(path.join(ROOT, 'scripts', 'lib', 'logaudit'));

const NOW = Date.parse('2026-10-21T12:00:00Z');
const H = 3600 * 1000;
const at = msAgo => new Date(NOW - msAgo).toISOString();

/* 临时工作区：home = <base>/.open-workbench（日志/pid），root = <base>（data/ 快照与 caps） */
function tmpWorkspace(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'logaudit-test-'));
  const home = path.join(base, '.open-workbench');
  fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(base, 'data'), { recursive: true });
  const prevHome = process.env.OW_HOME;
  const prevOff = process.env.OW_LOGAUDIT;
  process.env.OW_HOME = home;
  delete process.env.OW_LOGAUDIT;
  t.after(() => {
    if (prevHome == null) delete process.env.OW_HOME; else process.env.OW_HOME = prevHome;
    if (prevOff == null) delete process.env.OW_LOGAUDIT; else process.env.OW_LOGAUDIT = prevOff;
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, home, root: base };
}

function write(fp, text) { fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, text); }

/* ---------------- 脱敏 ---------------- */
test('redact：Cookie / Authorization / Bearer / 密钥 / 查询参数 / 长 token 一律脱敏', () => {
  const out = logaudit.redact([
    '请求失败 cookie: SESSION=abcdef123456',
    'Authorization: Bearer abcdefghijklmnop',
    'access token=owk_ABCDEF123456',
    'ak LTAIabc1234567',
    'https://host/x?access_token=deadbeef&x=1',
    'secret: "hunter2"',
    'ffeeddccbbaa99887766554433221100ffeeddcc',
    'A'.repeat(70)
  ].join('\n'));
  assert.doesNotMatch(out, /abcdef123456/);
  assert.doesNotMatch(out, /abcdefghijklmnop/);
  assert.doesNotMatch(out, /owk_ABCDEF123456/);
  assert.doesNotMatch(out, /LTAIabc1234567/);
  assert.doesNotMatch(out, /deadbeef/);
  assert.doesNotMatch(out, /hunter2/);
  assert.doesNotMatch(out, /ffeeddccbbaa99887766554433221100ffeeddcc/);
  assert.doesNotMatch(out, /A{70}/);
  assert.match(out, /已脱敏/);
  assert.match(out, /access_token=\*\*\*/);
});

/* ---------------- 级别与归因 ---------------- */
test('levelOf：failed=0 不是异常，真失败/4xx/△ 各自归级', () => {
  assert.equal(logaudit.stripZeroCounts('worker done failed=0 n=0').trim(), 'worker done');
  assert.doesNotMatch(logaudit.stripZeroCounts('worker done failed=0 n=0'), /failed=0|n=0/);
  assert.equal(logaudit.levelOf('triage done failed=0 scanned=12'), 'info');
  assert.equal(logaudit.levelOf('triage done failed=3'), 'error');
  assert.equal(logaudit.levelOf('GET /api/x 404'), 'warn');
  assert.equal(logaudit.levelOf('△ 网络降级，稍后重试'), 'warn');
  assert.equal(logaudit.levelOf('✗ 子进程失败'), 'error');
  assert.equal(logaudit.levelOf('(node:1) ExperimentalWarning: SQLite is an experimental feature'), 'info');
});

test('classify：常见异常落到确定性类别', () => {
  assert.equal(logaudit.classify('刷新失败: Unexpected token < in JSON'), 'parse');
  assert.equal(logaudit.classify('request failed status=401'), 'auth');
  assert.equal(logaudit.classify('connect ECONNREFUSED 127.0.0.1:9000'), 'network');
  assert.equal(logaudit.classify('TicketUnavailable'), 'ticket');
  assert.equal(logaudit.classify('数据组 crs 9 个模型 3.2 天未更新'), 'stale');
  assert.equal(logaudit.classify('自动更新已全局熔断'), 'circuit');
  assert.equal(logaudit.classify('EADDRINUSE 8765'), 'port');
  assert.equal(logaudit.classify('stream error: model 调用超时'), 'model');
  assert.equal(logaudit.classify('刷新 crs 失败'), 'refresh');
  assert.equal(logaudit.classify('probe 未知错误'), 'other');
});

test('signature：时间戳/数字/计数归一，同一事故可聚合', () => {
  const a = logaudit.signature('[2026-10-21T10:00:00Z] 刷新 maas 失败 n=3 pid=123');
  const b = logaudit.signature('[2026-10-21T11:30:00Z] 刷新 maas 失败 n=9 pid=456');
  assert.equal(a, b);
  assert.match(a, /<ts>/);
  assert.doesNotMatch(a, /\d{2,}/);
});

/* ---------------- 文本日志 ---------------- */
test('parseText：堆栈挂到上一条异常、噪声过滤、重启横幅单列、Cookie 行脱敏', () => {
  const text = [
    '[2026-10-21T10:00:00Z] 刷新 maas 失败: Unexpected token < in JSON',
    '    at parseBody (/srv/app/server.js:10:3)',
    '[2026-10-21T10:01:00Z] 轮询完成 failed=0 scanned=12',
    '[2026-10-21T10:02:00Z] (node:123) ExperimentalWarning: SQLite is an experimental feature',
    '[2026-10-21T10:03:00Z] 请求失败 status=401 cookie: SESSION=abcdef',
    '[2026-10-21T10:03:30Z] ── Open Workbench · 本地触发桥 ──────────────────────',
    '✗ 子进程失败',
    '启动说明：百炼决策未就绪'
  ].join('\n');
  const r = logaudit.parseText(text, 'bridge', NOW);
  assert.equal(r.parsed, 8);
  assert.equal(r.noise, 1);
  assert.equal(r.restarts.length, 1);
  assert.equal(r.events.length, 4);

  const err = r.events[0];
  assert.equal(err.level, 'error');
  assert.equal(err.cat, 'parse');
  assert.ok(err.evidence.some(x => x.includes('at parseBody')), '堆栈应进入证据');

  assert.equal(r.events[1].level, 'info', 'failed=0 保持信息级');

  const auth = r.events[2];
  assert.equal(auth.cat, 'auth');
  assert.equal(auth.text, '[已脱敏：含 Cookie 的行]');

  const fetchEv = r.events[3];
  assert.equal(fetchEv.cat, 'fetch');
  assert.equal(fetchEv.approx, true, '无时间戳行应按时间锚点标注近似');
  assert.equal(fetchEv.ms, Date.parse('2026-10-21T10:03:30Z'));

  assert.equal(r.restarts[0].ms, Date.parse('2026-10-21T10:03:30Z'));
  assert.equal(r.restarts[0].approx, false, '带时间戳的重启横幅应精确归时');
});

/* ---------------- 动作审计 JSONL ---------------- */
test('parseJsonl：动作失败带证据，未归类失败落到 action，成功记信息级', () => {
  const text = [
    'not json',
    JSON.stringify({ at: '2026-10-21T10:10:00Z', tag: 'refresh', ok: false, code: 500, ms: 1200, note: '刷新 maas 失败', tail: 'Error: boom\n    at x' }),
    JSON.stringify({ at: '2026-10-21T10:11:00Z', tag: 'sync', ok: true, code: 0, ms: 300 }),
    JSON.stringify({ at: '2026-10-21T10:12:00Z', tag: 'probe', ok: false, code: 1, ms: 20, note: '未知错误', tail: 'boom' })
  ].join('\n');
  const r = logaudit.parseJsonl(text, 'actions');
  assert.equal(r.parsed, 3);
  assert.equal(r.events.length, 3);

  assert.equal(r.events[0].level, 'error');
  assert.equal(r.events[0].cat, 'refresh');
  assert.ok(r.events[0].evidence.some(x => x.includes('Error: boom')));

  assert.equal(r.events[1].level, 'info');
  assert.equal(r.events[1].cat, null);

  assert.equal(r.events[2].level, 'error');
  assert.equal(r.events[2].cat, 'action', '无法归类的动作失败应有 action 兜底');
});

/* ---------------- 整卷视图 ---------------- */
test('view：合成日志 + 运行上下文 → 汇总、归因、日志源、趋势、脱敏', t => {
  const w = tmpWorkspace(t);

  write(path.join(w.home, 'logs', 'bridge.log'), [
    `[${at(2 * H)}] 刷新 maas 失败: Unexpected token < in JSON`,
    '    at parseBody (/srv/app/server.js:10:3)',
    `[${at(2 * H - 60000)}] 轮询完成 failed=0 scanned=12`,
    `[${at(2 * H - 120000)}] 请求失败 status=401 cookie: SESSION=abcdef`,
    `[${at(2 * H - 180000)}] 刷新 crs 失败: ECONNREFUSED 127.0.0.1:9000`,
    '── Open Workbench · 本地触发桥 ──────────────────────',
    `[${at(60 * 60000)}] 桥已启动 worker=1`,
    '── Open Workbench · 本地触发桥 ──────────────────────',
    `[${at(45 * 60000)}] 桥已启动 worker=1`,
    '── Open Workbench · 本地触发桥 ──────────────────────',
    `[${at(25 * 60000)}] 桥已启动 worker=1`,
    '── Open Workbench · 本地触发桥 ──────────────────────',
    `[${at(10 * 60000)}] 桥已启动 worker=1`
  ].join('\n'));

  write(path.join(w.home, 'logs', 'actions.jsonl'), [
    JSON.stringify({ at: at(50 * 60000), tag: 'refresh', ok: false, code: 500, ms: 1200, note: '刷新 maas 失败', tail: 'Error: boom' }),
    JSON.stringify({ at: at(48 * 60000), tag: 'probe', ok: false, code: 1, ms: 20, note: '未知错误', tail: 'boom' })
  ].join('\n'));

  write(path.join(w.root, 'data', '_caps.js'), 'window.__SA_CAPS__ = ' + JSON.stringify({
    lastRun: {
      maas: { state: 'error', at: at(30 * 60000), note: '刷新失败: token=SUPERSECRET123456' },
      crs: { state: 'degraded', at: at(40 * 60000), note: '9 个模型 3.2 天未更新' },
      cust: { state: 'ok', at: at(5 * 60000), note: 'ok' }
    }
  }) + ';\n');

  write(path.join(w.root, 'data', '.stale-circuit.json'), JSON.stringify({
    halted: true, globalFails: 5, day: { count: 12 }, updatedAt: at(10 * 60000),
    groups: {
      maas: { fails: 3, until: new Date(NOW + H).toISOString() },
      crs: { fails: 1, until: new Date(NOW - H).toISOString() }
    }
  }));

  write(path.join(w.root, 'data', '.refresh.lock'), JSON.stringify({
    pid: process.pid, startedAt: at(3 * H)
  }));
  write(path.join(w.home, 'bridge.pid'), JSON.stringify({
    pid: process.pid, port: 8765, startedAt: at(5 * H)
  }));

  const v = logaudit.view({
    home: w.home, root: w.root, now: NOW, hours: 24,
    bridge: { pid: process.pid, port: 8765, startedAt: at(5 * H), version: 'test' }
  });

  assert.equal(v.ok, true);
  assert.equal(v.summary.level, 'error');
  assert.equal(v.summary.sources, 3);
  assert.equal(v.summary.sourcesPresent, 2);
  assert.equal(v.summary.errorEvents, 5);
  assert.equal(v.summary.restarts, 4);
  assert.equal(v.trend.length, 24);
  assert.equal(v.trend.reduce((n, b) => n + b.error, 0), 5, '趋势误差计数应与事件一致');

  const byId = new Map(v.anomalies.map(a => [a.id, a]));
  for (const id of ['ctx:caps:maas', 'ctx:caps:crs', 'ctx:stale-halted', 'ctx:stale-groups', 'ctx:lock-stuck', 'ctx:restart-storm']) {
    assert.ok(byId.has(id), '缺少上下文异常 ' + id);
  }
  assert.equal(byId.get('ctx:caps:maas').sev, 'error');
  assert.equal(byId.get('ctx:caps:crs').sev, 'warn');
  assert.equal(byId.get('ctx:caps:crs').cat, 'stale');
  assert.equal(byId.get('ctx:restart-storm').sev, 'warn');
  assert.equal(byId.get('ctx:stale-halted').cat, 'circuit');

  const logCats = v.anomalies.filter(a => a.kind === 'log').map(a => a.cat);
  for (const cat of ['parse', 'auth', 'refresh', 'action']) {
    assert.ok(logCats.includes(cat), '缺少日志归因 ' + cat);
  }

  /* 全卷不得出现原始凭据与未脱敏 Cookie */
  const dump = JSON.stringify(v);
  assert.doesNotMatch(dump, /SUPERSECRET123456/);
  assert.doesNotMatch(dump, /SESSION=abcdef/);

  const bridge = v.sources.find(s => s.id === 'bridge');
  assert.equal(bridge.exists, true);
  assert.equal(bridge.level, 'error');
  assert.ok(bridge.events >= 8);
  assert.equal(bridge.path, '~/.open-workbench/logs/bridge.log');
  assert.equal(v.sources.find(s => s.id === 'bridge-err').level, 'missing');
  assert.equal(v.sources.find(s => s.id === 'actions').level, 'error');

  assert.equal(v.context.bridge.pid, process.pid);
  assert.equal(v.context.pidFile.consistent, true);
  assert.equal(v.context.restarts.lastHour, 4);
  assert.equal(v.context.stale.halted, true);
  assert.equal(v.context.stale.groups.filter(g => g.active).length, 1);
  assert.equal(v.context.lock.present, true);
  assert.ok(v.context.lock.ageSec >= 2 * 3600);
  assert.equal(v.context.lastRun[0].group, 'maas', '数据组状态按严重度排序');
  assert.equal(v.context.lastRun[0].level, 'error');
  assert.equal(v.context.lastRun[1].group, 'crs');
  assert.equal(v.context.lastRun[1].level, 'warn');
});

test('view：PID 文件与当前桥不一致时给出多实例告警', t => {
  const w = tmpWorkspace(t);
  write(path.join(w.home, 'bridge.pid'), JSON.stringify({ pid: process.pid, port: 8765 }));
  const v = logaudit.view({
    home: w.home, root: w.root, now: NOW, hours: 24,
    bridge: { pid: process.pid + 1, port: 8766 }
  });
  const hit = v.anomalies.find(a => a.id === 'ctx:pid-mismatch');
  assert.ok(hit);
  assert.equal(hit.sev, 'warn');
  assert.equal(v.context.pidFile.consistent, false);
});

/* ---------------- 动作审计写入 ---------------- */
test('appendAction：目录 0700 / 文件 0600，note 与 tail 脱敏，成功不写 tail', t => {
  const w = tmpWorkspace(t);
  logaudit.appendAction(w.home, { tag: 'refresh', ok: true, code: 0, ms: 12, note: 'done' });
  logaudit.appendAction(w.home, {
    tag: 'refresh', ok: false, code: 500, ms: 99,
    note: 'Bearer abcdefghijklmnop', tail: 'Cookie: SESSION=abc12345\nboom'
  });
  const fp = path.join(w.home, 'logs', 'actions.jsonl');
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
  const rows = fs.readFileSync(fp, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ok, true);
  assert.equal(rows[0].tail, undefined);
  assert.equal(rows[1].ok, false);
  assert.doesNotMatch(rows[1].note, /abcdefghijklmnop/);
  assert.match(rows[1].note, /\*\*\*/);
  assert.ok(rows[1].tail);
  assert.doesNotMatch(rows[1].tail, /abc12345/);
  assert.equal(rows[1].pid, process.pid);
});

/* ---------------- 快照与监控 ---------------- */
test('materialize：0600 快照，前缀与 JSON 可回读', t => {
  const w = tmpWorkspace(t);
  const doc = { ok: true, generatedAt: at(0), summary: { level: 'ok' }, anomalies: [], events: [], trend: [], sources: [], context: {} };
  const fp = logaudit.materialize(w.root, doc);
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
  const src = fs.readFileSync(fp, 'utf8');
  assert.match(src, /^\/\/ Open Workbench · 日志审计快照/);
  const m = src.match(/window\.__SA_LOGAUDIT__=([\s\S]+);\n$/);
  assert.ok(m);
  assert.deepEqual(JSON.parse(m[1]), doc);
});

test('createMonitor：OW_LOGAUDIT=off 禁用；启用时立即物化并带监控状态', t => {
  const w = tmpWorkspace(t);
  process.env.OW_LOGAUDIT = 'off';
  const off = logaudit.createMonitor({ root: w.root, home: w.home });
  assert.equal(off.runOnce(), null);
  assert.equal(off.start(), false);
  assert.equal(off.state().lastError, 'disabled');

  delete process.env.OW_LOGAUDIT;
  const mon = logaudit.createMonitor({ root: w.root, home: w.home, intervalMs: 60000, bridge: { pid: process.pid, port: 8765 } });
  assert.equal(mon.start(), true);
  mon.stop();
  const st = mon.state();
  assert.ok(st.lastRunAt);
  assert.equal(st.lastError, null);
  assert.ok(st.lastView && st.lastView.ok);
  assert.equal(st.lastView.context.monitor.enabled, true);
  const fp = path.join(w.root, 'data', 'logaudit.js');
  assert.ok(fs.existsSync(fp));
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
});

/* ---------------- 页面接线 ---------------- */
test('日志审计页已接入导航、快照与桥接口', () => {
  const core = fs.readFileSync(path.join(ROOT, 'assets', 'components', 'core.js'), 'utf8');
  assert.match(core, /id: 'logs', file: 'logs\.html', t: '日志审计'/);
  const page = fs.readFileSync(path.join(ROOT, 'pages', 'logs.html'), 'utf8');
  assert.match(page, /data-page="logs"/);
  assert.match(page, /data\/logaudit\.js/);
  assert.match(page, /assets\/pages\/logs\.js/);
  const bridge = fs.readFileSync(path.join(ROOT, 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /\/logs\/audit/);
});
