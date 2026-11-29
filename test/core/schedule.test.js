'use strict';
/* 定时任务汇总（数据源页「定时任务」tab）：
 * ① config sanitize 对节奏键（stale / wechatLive / dingtalkTaskAi / dingtalkDttask / replyAi 根与 triage）
 *    的白名单、区间钳制与非法拒绝；
 * ② 桥 GET /schedule 汇总视图（监督器 + 7 个可编辑 poller + 只读行）与 PUT /config 保存后
 *    /schedule 回读一致、config.json 落盘一致（spawn 真实 bridge.js 子进程，OW_HOME/OW_ROOT 临时隔离）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const config = require('../../scripts/lib/config');

/* ---------------- ① sanitize：节奏键 ---------------- */

test('defaults 含四段节奏键且与 worker DEF 同值', () => {
  const d = config.defaults();
  assert.deepEqual(d.wechatLive, { mode: 'auto', intervalMs: 20000 });
  assert.deepEqual(d.dingtalkTaskAi, { mode: 'auto', intervalMs: 300000 });
  assert.deepEqual(d.dingtalkDttask, { mode: 'auto', intervalMs: 600000 });
  assert.equal(d.stale.mode, 'auto');
  assert.equal(d.stale.intervalMs, 300000);
  assert.equal(d.stale.activeFrom, 8);
  assert.equal(d.stale.activeTo, 22);
  assert.equal(d.stale.maxAutoPerDay, 40);
  assert.equal(d.stale.maxPerGroupPerHour, 2);
  assert.equal(d.stale.minGapMs, 120000);
});

test('sanitize 节奏键：区间钳制 + 未知键丢弃', () => {
  const out = config.sanitize({
    wechatLive: { mode: 'off', intervalMs: 1 },
    dingtalkTaskAi: { mode: 'auto', intervalMs: 99999999, extra: 'x' },
    dingtalkDttask: { intervalMs: '900000' },
    stale: {
      mode: 'auto', intervalMs: 99999999, activeFrom: 30, activeTo: 99,
      maxAutoPerDay: 999, maxPerGroupPerHour: 99, minGapMs: 1, hack: 1
    },
    replyAi: { mode: 'off', intervalMs: 10, triage: { mode: 'on', intervalMs: 30 }, bogus: 1 }
  });
  assert.deepEqual(out.wechatLive, { mode: 'off', intervalMs: 10000 });
  assert.deepEqual(out.dingtalkTaskAi, { mode: 'auto', intervalMs: 3600000 });
  assert.deepEqual(out.dingtalkDttask, { intervalMs: 900000 });
  assert.deepEqual(out.stale, {
    mode: 'auto', intervalMs: 3600000, activeFrom: 23, activeTo: 24,
    maxAutoPerDay: 200, maxPerGroupPerHour: 10, minGapMs: 30000
  });
  assert.deepEqual(out.replyAi, { mode: 'off', intervalMs: 15000, triage: { mode: 'on', intervalMs: 60000 } });
});

test('sanitize 节奏键：非法 mode / 非对象段拒绝，空 patch 不产生键', () => {
  const out = config.sanitize({ stale: { mode: 'nuke' }, wechatLive: 'nope', replyAi: { triage: { mode: 'evil' } } });
  assert.equal(out.stale, undefined);
  assert.equal(out.wechatLive, undefined);
  assert.equal(out.replyAi, undefined);
  assert.deepEqual(config.sanitize({}), {});
});

test('save 节奏键 merge 保留既有其他键', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sched-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  try {
    config.save({ features: { okr: 'on' } });
    config.save({ stale: { intervalMs: 600000 }, wechatLive: { mode: 'off' } });
    /* config.json 只存提交的覆盖键：mode 未提交不落盘，但 load() 会回填默认值 */
    const cur = JSON.parse(fs.readFileSync(config.paths().config, 'utf8'));
    assert.equal(cur.features.okr, 'on', '先前的键必须保留');
    assert.equal(cur.stale.intervalMs, 600000);
    assert.equal(cur.stale.mode, undefined, '未提交的键不落盘');
    assert.equal(cur.wechatLive.mode, 'off');
    assert.equal(config.load().stale.mode, 'auto', 'load() 对未提交键回填默认');
  } finally {
    if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
  }
});

/* ---------------- ② 桥 /schedule 冒烟 ---------------- */

const PORT = 19910 + Math.floor(Math.random() * 500);
const BASE = 'http://127.0.0.1:' + PORT;
let home, sroot, child;

function req(method, p, body) {
  return fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Open-Workbench': '1' },
    body: body ? JSON.stringify(body) : undefined
  }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sch-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sch-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off', OW_STALE: 'off' }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未启动');
});
test.after(() => { try { child && child.kill('SIGTERM'); } catch (e) { /* 已退出 */ } });

test('GET /freshness：装配统一账本与准入闸门统计（P0）', async () => {
  const r = await req('GET', '/freshness');
  assert.equal(r.status, 200);
  assert.ok(r.json.ledger && typeof r.json.ledger === 'object', '/freshness 必须带 ledger 统计');
  assert.equal(r.json.ledger.enabled, true);
  assert.ok('lines' in r.json.ledger && 'lastAt' in r.json.ledger, '账本统计含行数与最近写入');
  assert.ok(r.json.admit && typeof r.json.admit === 'object', '/freshness 必须带 admit 状态');
  assert.equal(r.json.admit.enabled, true);
});

test('GET /schedule：监督器 + 9 个可编辑 poller + 只读行 + env 强制关停位', async () => {
  const r = await req('GET', '/schedule');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(Array.isArray(r.json.supervisor.rows), '监督器逐组报告行必须给到（离线兜底靠它）');
  assert.equal(r.json.supervisor.envOff, true, '本测试 env OW_STALE=off，必须如实回显');
  const ids = (r.json.pollers || []).map(p => p.id);
  assert.deepEqual(ids, ['stale', 'dingtalkToday', 'wechat', 'dingtalkTaskAi', 'dingtalkDttask', 'reply', 'triage', 'crs', 'jobs']);
  for (const p of r.json.pollers) {
    assert.equal(p.editable, true);
    assert.ok(p.conf && 'mode' in p.conf, '每个 poller 必须带当前 conf');
    assert.ok(p.state && 'enabled' in p.state && 'runs' in p.state, '每个 poller 必须带 state');
    assert.ok(p.env, '必须标 env kill switch 名');
  }
  assert.ok((r.json.readonly || []).length >= 3, '事件驱动 / wlive / logaudit 至少三行只读');
  assert.ok(r.json.groupAuto && typeof r.json.groupAuto === 'object');
});

test('PUT /config 改节奏键：/schedule 回读一致且 config.json 落盘一致', async () => {
  const put = await req('PUT', '/config', {
    stale: { intervalMs: 600000, maxAutoPerDay: 80 },
    wechatLive: { mode: 'off' },
    replyAi: { triage: { intervalMs: 1200000 } },
    dingtalkToday: { intervalMs: 120000 }
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.ok, true);

  const sch = await req('GET', '/schedule');
  assert.equal(sch.json.supervisor.conf.intervalMs, 600000);
  assert.equal(sch.json.supervisor.conf.maxAutoPerDay, 80);
  const byId = {};
  for (const p of sch.json.pollers) byId[p.id] = p;
  assert.equal(byId.wechat.conf.mode, 'off');
  assert.equal(byId.dingtalkToday.conf.intervalMs, 120000);
  assert.equal(byId.triage.conf.intervalMs, 1200000, 'replyAi.triage 挂在 triage 行回读');

  /* 桥子进程的 OW_HOME 是临时目录：测试进程直接按路径读，避免读到真实用户配置 */
  const cur = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(cur.stale.intervalMs, 600000);
  assert.equal(cur.wechatLive.mode, 'off');
  assert.equal(cur.replyAi.triage.intervalMs, 1200000);
  assert.equal(cur.dingtalkToday.intervalMs, 120000);
  assert.equal(cur.dingtalkToday.mode, undefined, '未提交的 mode 不落盘');
});

test('PUT /config 非法节奏被 sanitize 拒收（不落盘不 500）', async () => {
  const put = await req('PUT', '/config', { stale: { mode: 'nuke', intervalMs: 5 }, wechatLive: 'nope' });
  assert.equal(put.status, 200);
  const cur = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.notEqual(cur.stale.mode, 'nuke');
  assert.notEqual(cur.stale.intervalMs, 5, '非法值整段不落盘');
});
