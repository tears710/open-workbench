'use strict';
/* 数据过期监督器（scripts/lib/live/stale.js）：判定、额度、熔断、退避、BUSY 让路 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stale = require('../../scripts/lib/live/stale');
const M = require('../../assets/models/datasource-model');
/* TTL 口径随 datasource-model 走（与前端 core.js 共用同一张表） */
const FRESH = {
  ids: M.freshIds, entryOf: M.freshEntry, stateOf: M.freshState, atMs: M.freshAtMs,
  ttlOf: M.freshTtl, human: M.freshHuman, ago: M.freshAgo, rel: M.freshRel, noteOf: M.freshNote
};

const HOUR = 3600000, MIN = 60000;
/* 固定「现在」：2026-10-18 10:00 本地（落在默认 8-22 活动窗内） */
const NOW = new Date(2026, 9, 18, 10, 0, 0).getTime();
const stamp = ms => new Date(ms).toISOString();

function mkRoot(o) {
  const opt = o || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-stale-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const caps = {};
  for (const g of FRESH.ids()) caps[FRESH.entryOf(g).cap] = { state: (opt.capBad || []).indexOf(g) >= 0 ? 'error' : 'ok' };
  const lastRun = {};
  /* fill：给未显式列出的组一个统一年龄（默认 1 秒前＝新鲜），避免「从没刷过」的组干扰选取断言。
   * 需要考察 null 年龄行为的用例显式传 fill: null */
  const fillAge = opt.fill === undefined ? 1000 : opt.fill;
  for (const g of FRESH.ids()) {
    const age = Object.prototype.hasOwnProperty.call(opt.ages || {}, g) ? opt.ages[g] : fillAge;
    if (age != null) lastRun[g] = { state: 'ok', at: stamp(NOW - age) };
  }
  fs.writeFileSync(path.join(root, 'data', '_caps.js'),
    'window.__SA_CAPS__=' + JSON.stringify({ generatedAt: stamp(NOW), caps, lastRun }) + ';\n');
  for (const rel of opt.files || []) {
    const fp = path.join(root, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, '// x\n');
    if (opt.fileAges && opt.fileAges[rel]) {
      const t = (NOW - opt.fileAges[rel]) / 1000;
      fs.utimesSync(fp, t, t);
    }
  }
  return root;
}
/* 模拟 refresh.js 收尾：把该组 lastRun 写成指定状态与时间（监督器 postCheck 靠它判断是否真落了数据） */
function writeLastRun(root, group, state, atMs) {
  const fp = path.join(root, 'data', '_caps.js');
  const s = fs.readFileSync(fp, 'utf8');
  const j = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  j.lastRun = j.lastRun || {};
  j.lastRun[group] = { state: state, at: stamp(atMs), note: '测试写入' };
  fs.writeFileSync(fp, 'window.__SA_CAPS__=' + JSON.stringify(j) + ';\n');
}
function mk(o) {
  const opt = o || {};
  const calls = [];
  const timers = [];
  const nowFn = typeof opt.now === 'function' ? opt.now : () => (opt.now == null ? NOW : opt.now);
  const s = stale.create({
    root: opt.root,
    cfg: () => Object.assign({ stale: opt.stale || {} }, opt.cfg || {}),
    busyFn: () => opt.busy || null,
    bus: opt.bus || null,
    now: nowFn,
    setTimeoutFn: (fn, ms) => { timers.push(ms); return { unref() { } }; },
    clearTimeoutFn: () => { },
    /* 默认 runner 模拟一次真实成功刷新：既返回 ok，也把 lastRun 写成 ok。
     * opt.postState 可改成 unconfigured / error 来模拟「命令成功但整组空跑」；
     * opt.postAge 让写入的时间戳仍然陈旧，模拟「刷了但上游数据没变新」，用于测限额 */
    runner: opt.runner || (async a => {
      calls.push(a.group);
      if (opt.runnerResult !== undefined) return opt.runnerResult;
      writeLastRun(opt.root, a.group, opt.postState || 'ok',
        opt.postAge == null ? nowFn() : nowFn() - opt.postAge);
      return { ok: true };
    })
  });
  return { s, calls, timers };
}
const cleanup = root => fs.rmSync(root, { recursive: true, force: true });
/* 推进数小时的用例里其他组（尤其探针组 data）会陆续过期抢先：只留 leads，单独考察非探针组的额度 / 熔断 */
const ONLY_LEADS = { refresh: { groups: Object.fromEntries(FRESH.ids().filter(g => g !== 'leads').map(g => [g, false])) } };

/* TTL 表是前后端共用的单一口径，写错一个 cap 键就会让监督器永远跳过那一组，所以逐项锁死 */
test('TTL 表：覆盖全部刷新组、cap 键真实存在、三档阈值单调', () => {
  const config = require('../../scripts/lib/config');
  const G = config.GROUPS;
  assert.deepEqual(FRESH.ids().filter(g => G.indexOf(g) < 0), [], '不应有 refresh 组之外的条目');
  assert.deepEqual(G.filter(g => !FRESH.entryOf(g)), [], '每个刷新组都必须有 TTL 声明');
  const capIds = M.caps.map(c => c.id);
  const badCap = FRESH.ids().filter(g => capIds.indexOf(FRESH.entryOf(g).cap) < 0);
  assert.deepEqual(badCap, [], 'cap 键必须能在 datasource-model caps 里找到');
  for (const g of FRESH.ids()) {
    const e = FRESH.entryOf(g);
    assert.ok(e.ttlMs < e.warnMs && e.warnMs < e.hardMs, g + ' 需满足 ttl < warn < hard');
    assert.ok(['low', 'mid', 'high'].indexOf(e.cost) >= 0, g + ' cost 非法');
    assert.ok(typeof e.label === 'string' && e.label.length > 0, g + ' 缺 label');
    assert.ok(typeof e.note === 'string' && e.note.length > 0, g + ' 缺 note');
    assert.ok(!/快照|npm run refresh/.test(e.note), g + ' 的 note 不应暴露「快照 / npm run refresh」给用户');
  }
});

test('TTL 表标签与 FRESH_GROUPS 一致，避免同一数据源两套叫法', () => {
  const diff = M.freshGroups()
    .filter(x => FRESH.entryOf(x.g) && FRESH.entryOf(x.g).label !== x.t)
    .map(x => x.g + ': FRESH_GROUPS=' + x.t + ' TTL=' + FRESH.entryOf(x.g).label);
  assert.deepEqual(diff, []);
});

test('时间戳归一：ISO 带时区、nowStamp、秒/毫秒 epoch 都能解析', () => {
  assert.equal(FRESH.atMs('2026-10-15T14:01:48+0800'), FRESH.atMs('2026-10-15 14:01:48'));
  assert.equal(FRESH.atMs(1792287332), 1792287332000, '秒级 epoch 应放大到毫秒');
  assert.equal(FRESH.atMs(1792287332129), 1792287332129, '毫秒级 epoch 原样返回');
  assert.equal(FRESH.atMs(null), null);
  assert.equal(FRESH.atMs('不是时间'), null);
  /* rel 收时间点、ago 收时长，两者不能混用（混用会被秒/毫秒启发式放大 1000 倍） */
  assert.equal(FRESH.ago(2 * HOUR), '2 小时前');
  assert.equal(FRESH.rel(Date.now() - 2 * HOUR), '2 小时前');
  assert.equal(FRESH.human(3 * HOUR), '3 小时');
});

test('assess：lastRun 与产物 mtime 取较新者，缺失记 null', () => {
  const root = mkRoot({ fill: null, ages: { data: 5 * HOUR }, files: ['data/data.js'], fileAges: { 'data/data.js': 10 * MIN } });
  try {
    const { s } = mk({ root });
    const rows = s.assess(NOW);
    const data = rows.find(r => r.group === 'data');
    /* lastRun 说 5 小时前，但文件 10 分钟前刚写过 → 采信文件 */
    assert.ok(data.ageMs <= 11 * MIN, 'ageMs 应取较新的 mtime，实得 ' + data.ageMs);
    assert.equal(data.state, 'ok');
    const none = rows.find(r => r.group === 'ontology');
    assert.equal(none.at, null);
    assert.equal(none.state, 'hard');
  } finally { cleanup(root); }
});

test('从没成功过的组按 hard/ttl 记有限优先级，不插队饿死真正过期的组', () => {
  /* data 已 24 小时没刷（ttl 30min → 48 倍过期）；dingtalk 从没刷过（null）。
   * 若 null 记 Infinity，dingtalk 会一直压过 data；正确行为是 data 先补。 */
  const root = mkRoot({ fill: null, ages: { data: 24 * HOUR } });
  try {
    const { s } = mk({ root });
    const rows = s.assess(NOW);
    const dingtalk = rows.find(r => r.group === 'dingtalk');
    const e = FRESH.entryOf('dingtalk');
    assert.equal(dingtalk.overdue, e.hardMs / e.ttlMs, 'null 年龄应按 hard/ttl 记');
    assert.ok(Number.isFinite(dingtalk.overdue), '优先级必须是有限值');
    assert.equal(s.pick(NOW).group, 'data');
  } finally { cleanup(root); }
});

test('pick：挑过期倍率最高的一组，不自动的组不入选', () => {
  /* wechat 过期 100 天但 auto:false；data 过期 1 天且 auto:true → 应选 data */
  const root = mkRoot({ ages: { wechat: 100 * 24 * HOUR, data: 24 * HOUR } });  try {
    const { s } = mk({ root });
    assert.equal(s.pick(NOW).group, 'data');
  } finally { cleanup(root); }
});

test('pick：能力未就绪 / 用户关掉该组 → 跳过', () => {
  const root = mkRoot({ ages: { data: 24 * HOUR, leads: 24 * HOUR }, capBad: ['data'] });
  try {
    const { s } = mk({ root, cfg: { refresh: { groups: { leads: false } } } });
    const r = s.pick(NOW);
    assert.equal(r.group, null);
    assert.equal(r.reason, 'none-due');
  } finally { cleanup(root); }
});

test('pick：过期判定带回差，刚过 TTL 不触发', () => {
  const ttl = FRESH.ttlOf('data');            /* 30min */
  const root = mkRoot({ ages: { data: Math.round(ttl * 1.05) } });
  try {
    const { s } = mk({ root });
    assert.equal(s.pick(NOW).group, null, 'ttl*1.05 应落在回差内不触发');
  } finally { cleanup(root); }
  const root2 = mkRoot({ ages: { data: Math.round(ttl * 1.5) } });
  try {
    const { s } = mk({ root: root2 });
    assert.equal(s.pick(NOW).group, 'data', 'ttl*1.5 超过回差应触发');
  } finally { cleanup(root2); }
});

test('tick：成功补刷后 minGapMs 内不再挑同一轮', async () => {
  const root = mkRoot({ ages: { data: 24 * HOUR, leads: 24 * HOUR } });
  try {
    const { s, calls } = mk({ root, stale: { minGapMs: 120000 } });
    await s.tick();
    assert.deepEqual(calls, ['data']);
    assert.equal(s.state().refreshed, 1);
    assert.equal(s.state().lastStatus, 'ok');
    /* 紧接着一轮：仍在 minGap 内 → 不动 */
    await s.tick();
    assert.deepEqual(calls, ['data'], 'minGap 内不应再次补刷');
    const r = s.report();
    assert.equal(r.dayCount, 0, '探针组不占每日额度');
  } finally { cleanup(root); }
});

test('tick：BUSY 期间让路，不调 runner', async () => {
  const root = mkRoot({ ages: { data: 24 * HOUR } });
  try {
    const { s, calls } = mk({ root, busy: 'refresh:okr' });
    await s.tick();
    assert.deepEqual(calls, []);
    assert.equal(s.state().skippedBusy, 1);
  } finally { cleanup(root); }
});

test('tick：活动窗外不跑', async () => {
  const root = mkRoot({ ages: { data: 24 * HOUR } });
  const night = new Date(2026, 9, 18, 3, 0, 0).getTime();
  try {
    const { s, calls } = mk({ root, now: night });
    await s.tick();
    assert.deepEqual(calls, []);
    assert.equal(s.state().skippedQuiet, 1);
  } finally { cleanup(root); }
});

test('同组连败 3 次熔断，冷却逐级拉长；全局连败 10 次整体停摆', async () => {
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    let now = NOW;
    const { s, calls } = mk({ cfg: ONLY_LEADS,
      root,
      now: () => now,
      runnerResult: { ok: false, note: '模拟失败' },
      stale: { minGapMs: 1000, failStreakCircuit: 3, globalFailHalt: 10, maxPerGroupPerHour: 20 }
    });
    /* 连败 3 次。每次只推 1 分钟：够越过退避（minGap*2^n＝秒级），但仍在 30min 熔断窗内 */
    for (let i = 0; i < 3; i++) { await s.tick(); now += MIN; }
    assert.equal(calls.length, 3);
    const st = JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8'));
    assert.equal(st.groups.leads.fails, 3);
    assert.ok(st.groups.leads.until, '应写入熔断截止');
    /* 熔断窗内不再挑中 */
    await s.tick();
    assert.equal(calls.length, 3, '熔断期内不应再刷');
    assert.equal(s.state().halted, false);
    assert.equal(s.state().globalFails, 3);
    /* 越过 30min 熔断窗后允许重试，再败则冷却升到 2h（阶梯第二级） */
    now += 31 * MIN;
    await s.tick();
    assert.equal(calls.length, 4, '熔断窗过后应重试');
    const st2 = JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8'));
    assert.equal(st2.groups.leads.fails, 4);
    const until = FRESH.atMs(st2.groups.leads.until);
    const gapMin = Math.round((until - (now)) / MIN);
    assert.ok(gapMin >= 110 && gapMin <= 125, '第二级冷却应约 2 小时，实得 ' + gapMin + ' 分钟');
    /* 再连败 6 次累计到 globalFailHalt=10 → 整体停摆（停摆 6h 后自动解除，所以到阈值即断言） */
    for (let i = 0; i < 6; i++) { now += 25 * HOUR; await s.tick(); }
    assert.equal(s.state().halted, true, '全局连败达阈值应整体停摆');
    assert.equal(s.pick(now).reason, 'halted');
  } finally { cleanup(root); }
});

test('熔断冷却阶梯走完后继续翻倍至 24h 封顶', async () => {
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    let now = NOW;
    const { s } = mk({ cfg: ONLY_LEADS,
      root, now: () => now, runnerResult: { ok: false },
      stale: { minGapMs: 1000, failStreakCircuit: 1, globalFailHalt: 999 }
    });
    const gaps = [];
    for (let i = 0; i < 7; i++) {
      await s.tick();
      const st = JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8'));
      gaps.push(Math.round((FRESH.atMs(st.groups.leads.until) - now) / HOUR * 10) / 10);
      now += 25 * HOUR;                       /* 每次都越过熔断窗，逼出下一级 */
    }
    /* 30min→2h→6h→12h→24h→24h→24h */
    assert.deepEqual(gaps, [0.5, 2, 6, 12, 24, 24, 24]);
  } finally { cleanup(root); }
});

test('每组每小时限额生效，跨小时归零后恢复', async () => {
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    let now = NOW;
    const { s, calls } = mk({ cfg: ONLY_LEADS,
      root, now: () => now, postAge: 24 * HOUR,
      stale: { minGapMs: 1000, maxPerGroupPerHour: 2 }
    });
    await s.tick(); now += 5000;
    await s.tick(); now += 5000;
    assert.equal(calls.length, 2);
    await s.tick();
    assert.equal(calls.length, 2, '同一小时内超出限额不应再刷');
    /* 推到下一个整点小时：限额应归零（回归此前 hourKey 先写后比导致永不重置的 bug） */
    now = new Date(2026, 9, 18, 11, 0, 0).getTime();
    await s.tick();
    assert.equal(calls.length, 3, '跨小时应恢复额度');
  } finally { cleanup(root); }
});

test('每日额度用尽后停止自动补刷', async () => {
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    let now = NOW;
    const { s, calls } = mk({ cfg: ONLY_LEADS, root, now: () => now, postAge: 24 * HOUR, stale: { minGapMs: 1000, maxAutoPerDay: 2 } });
    await s.tick(); now += 2 * HOUR;
    await s.tick(); now += 2 * HOUR;
    assert.equal(calls.length, 2);
    await s.tick();
    assert.equal(calls.length, 2, '超出每日额度不应再刷');
    assert.equal(s.pick(now).reason, 'daily-budget');
  } finally { cleanup(root); }
});

test('熔断与每日额度跨实例保留（状态落盘）', async () => {
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    let now = NOW;
    const a = mk({ cfg: ONLY_LEADS, root, now: () => now, postAge: 24 * HOUR, stale: { minGapMs: 1000, maxAutoPerDay: 1 } });
    await a.s.tick();
    assert.equal(a.calls.length, 1);
    /* 换一个新实例（模拟桥重启），额度不该被重置 */
    now += 2 * HOUR;
    const b = mk({ cfg: ONLY_LEADS, root, now: () => now, postAge: 24 * HOUR, stale: { minGapMs: 1000, maxAutoPerDay: 1 } });
    await b.s.tick();
    assert.deepEqual(b.calls, [], '重启后应继承每日额度');
  } finally { cleanup(root); }
});

test('OW_STALE=off 与 config.stale.mode=off 都能关停', async () => {
  const root = mkRoot({ ages: { data: 24 * HOUR } });
  const prev = process.env.OW_STALE;
  try {
    process.env.OW_STALE = 'off';
    const { s } = mk({ root });
    assert.equal(s.enabled(), false);
    assert.equal(s.start(), false);
    delete process.env.OW_STALE;
    assert.equal(s.enabled(), true);
    const off = mk({ root, stale: { mode: 'off' } });
    assert.equal(off.s.enabled(), false);
  } finally {
    if (prev === undefined) delete process.env.OW_STALE; else process.env.OW_STALE = prev;
    cleanup(root);
  }
});

test('成功后经 bus 只推元数据（不带任何正文/输出内容）', async () => {
  const root = mkRoot({ ages: { data: 24 * HOUR } });
  const events = [];
  try {
    const { s } = mk({ root, bus: { emit: (n, p) => events.push([n, p]) } });
    await s.tick();
    assert.equal(events.length, 1);
    assert.equal(events[0][0], 'stale-refresh');
    assert.deepEqual(Object.keys(events[0][1]).sort(), ['auto', 'group', 'status']);
    assert.deepEqual(events[0][1], { group: 'data', status: 'ok', auto: true });
  } finally { cleanup(root); }
});

test('空刷（命令 ok 但组状态 unconfigured）记为失败，不推进新鲜度', async () => {
  /* 真实事故形态：refresh.js 内部能力探测未就绪 → 整组跳过 → 退出码仍为 0，
   * lastRun.at 却前进了。若采信它，页面会永远停在旧数据上且不再重试。 */
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    let now = NOW;
    const { s, calls } = mk({ root, now: () => now, postState: 'unconfigured', stale: { minGapMs: 1000, maxPerGroupPerHour: 20 } });
    await s.tick();
    assert.equal(calls.length, 1);
    const st = s.state();
    assert.equal(st.lastStatus, 'error', '空刷必须记为失败');
    assert.equal(st.refreshed, 0);
    assert.match(st.lastError, /未落数据/);
    assert.match(st.lastError, /unconfigured/);
    /* 关键：unconfigured 的 lastRun 时间戳不被采信 ⇒ 仍判为「一份数据都没有」，不会伪装成新鲜 */
    const row = s.assess(now).find(r => r.group === 'leads');
    assert.equal(row.lastRunState, 'unconfigured');
    assert.equal(row.ageMs, null, '空刷不应产生可信时间戳');
    assert.equal(row.state, 'hard');
    /* 连败应累计并触发熔断 */
    now += MIN; await s.tick();
    now += MIN; await s.tick();
    assert.equal(calls.length, 3, '退避窗过后应继续重试');
    const cj = JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8'));
    assert.equal(cj.groups.leads.fails, 3, '空刷应累计失败次数');
    assert.ok(cj.groups.leads.until, '连败达阈值应熔断');
  } finally { cleanup(root); }
});

test('degraded 算真落了数据（部分成功不应被当成失败反复重刷）', async () => {
  const root = mkRoot({ ages: { dingtalk: 24 * HOUR } });
  try {
    const { s, calls } = mk({ root, postState: 'degraded', stale: { minGapMs: 1000 } });
    await s.tick();
    assert.deepEqual(calls, ['dingtalk']);
    assert.equal(s.state().lastStatus, 'ok');
    assert.equal(s.state().refreshed, 1);
  } finally { cleanup(root); }
});

test('探针组（data）连败不熔断、不计全局、不占每日额度，短退避后即复检', async () => {
  /* 真实事故形态：断网期间 gen_sysstatus 连续超时 → data 组被熔断 30min→2h→6h，
   * 网络恢复后健康页仍停在红色；失败轮照样写了 data.js，按 mtime 还会被判成新鲜而不重试 */
  assert.equal(FRESH.entryOf('data').probe, true);
  const root = mkRoot({ ages: { data: 24 * HOUR }, files: ['data/data.js'] });
  try {
    writeLastRun(root, 'data', 'error', NOW - MIN);
    let now = NOW;
    const { s, calls } = mk({
      root, now: () => now, postState: 'error',
      stale: { minGapMs: 60000, maxAutoPerDay: 1, globalFailHalt: 2 }
    });
    for (let i = 0; i < 4; i++) { await s.tick(); now += 16 * MIN; }
    assert.equal(calls.length, 4, '每次退避过后都应复检，不受熔断与每日额度约束');
    const st = JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8'));
    assert.equal(st.groups.data.fails, 4);
    assert.equal(st.groups.data.until, null, '探针组不应写熔断截止');
    assert.equal(st.globalFails || 0, 0, '探针失败不计入全局连败');
    assert.equal(st.halted, false);
    assert.ok(st.groups.data.retryAt - (now - 16 * MIN) <= 15 * MIN, '退避应封顶 15 分钟');
    /* 恢复：下一轮成功即清连败 */
    const ok = mk({ root, now: () => now, stale: { minGapMs: 60000 } });
    await ok.s.tick();
    assert.deepEqual(ok.calls, ['data']);
    assert.equal(ok.s.state().lastStatus, 'ok');
    assert.equal(JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8')).groups.data.fails, 0);
  } finally { cleanup(root); }
});

test('探针组遗留的熔断截止不再阻塞复检（升级前落盘的状态）', () => {
  const root = mkRoot({ ages: { data: 24 * HOUR } });
  try {
    fs.writeFileSync(stale.circuitFile(root), JSON.stringify({
      version: 1, halted: false, globalFails: 3,
      groups: { data: { fails: 3, until: stamp(NOW + 30 * MIN), retryAt: NOW - 1 } }
    }));
    const { s } = mk({ root });
    assert.equal(s.pick(NOW).group, 'data');
  } finally { cleanup(root); }
});

test('整体停摆 haltCooldownMs 后自动解除（旧状态无 haltedAt 时按 updatedAt 计）', () => {
  const root = mkRoot({ ages: { leads: 24 * HOUR } });
  try {
    fs.writeFileSync(stale.circuitFile(root), JSON.stringify({
      version: 1, halted: true, globalFails: 10, updatedAt: stamp(NOW - HOUR), groups: {}
    }));
    const { s } = mk({ root, now: NOW });
    assert.equal(s.pick(NOW).reason, 'halted', '冷却期内仍停摆');
    assert.ok(s.pick(NOW + 6 * HOUR).group, '冷却期满应自动恢复');
    const st = JSON.parse(fs.readFileSync(stale.circuitFile(root), 'utf8'));
    assert.equal(st.halted, false);
    assert.equal(st.globalFails, 0);
  } finally { cleanup(root); }
});

test('report：只读，不落任何文件', () => {  const root = mkRoot({ ages: { data: 24 * HOUR } });
  try {
    const { s } = mk({ root });
    const before = fs.readdirSync(path.join(root, 'data')).sort().join(',');
    const r = s.report();
    assert.equal(fs.readdirSync(path.join(root, 'data')).sort().join(','), before);
    assert.ok(Array.isArray(r.groups) && r.groups.length === FRESH.ids().length);
    assert.ok(r.groups.every(g => typeof g.label === 'string' && g.label.length > 0));
  } finally { cleanup(root); }
});
