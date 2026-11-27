'use strict';
/*
 * Open Workbench · 数据过期监督器（桥内常驻）——「用户不需要感知快照」的执行端
 *
 * 每 intervalMs 巡检一轮：按 datasource-model.js 的 FRESH_TTL 判各刷新组是否过期，
 * 挑出最该补的**一组**交给 runner 执行（桥侧注入 actRefresh，经 BUSY 互斥 + refresh.js 自己的
 * .refresh.lock，因此与手动刷新、定时刷新共用同一把锁，不会并发打架）。
 *
 * 与 taskai.js / today.js 同款骨架：BUSY 让路、单飞、失败指数退避、env + config 双开关。
 *
 * 成本护栏（对齐「刷新风暴」教训：一次抖动引发连环重刷，比数据陈旧更伤）：
 *   · 每轮最多补 1 组，两次补刷之间至少隔 minGapMs
 *   · 每组每小时 ≤ maxPerGroupPerHour，全局每日 ≤ maxAutoPerDay
 *   · 过期判定带回差 ttl*hysteresisFactor，避免在阈值上来回抖
 *   · 同组连败 failStreakCircuit 次 → 熔断该组（circuitStepsMs 逐级拉长，封顶 circuitMaxMs）
 *   · 全局累计失败 globalFailHalt 次 → 整体停自动刷新，state().halted 让健康页报红；haltCooldownMs 后自动解除
 *   · 探针组（TTL 表 probe:true）例外：失败＝观测到断网 / 超时，不熔断、不计全局、不占每日额度，
 *     上一轮失败即视为待补（不看产物 mtime——失败轮也会写产物），按 probeRetryMaxMs 封顶的短退避重试，
 *     否则网络恢复后负责发现「已恢复」的探测本身被封住，健康页会停在红色数小时
 *   · cap 非 ok 的组直接跳过（能力都没配好，发了也是失败）
 *   · 只在 activeFrom–activeTo 时段内跑（默认 8–22 点），夜里不空转也不吵网络
 *
 * 状态持久化在 data/.stale-circuit.json：熔断与每日额度跨桥重启保留，否则一重启就重置预算。
 * 开关：OW_STALE=off 或 config.stale.mode='off'；单组 config.refresh.groups[g]=false 即不自动。
 *
 * 统一账本（P0）：注入 ledger 后记三类行——pick 决策（选了哪组/为什么不动）、熔断与停摆
 * 状态迁移、每次自动补刷结果（只记组名与状态，无任何正文）。
 */
const fs = require('fs');
const path = require('path');
/* TTL 单一口径在 assets/models/datasource-model.js —— 与前端 core.js 的 S.fresh 文案层共用同一张表。
 * 这里起个短别名，保持下方调用点可读。 */
const M = require('../../../assets/models/datasource-model');
const FRESH = {
  ids: M.freshIds, entryOf: M.freshEntry, stateOf: M.freshState, atMs: M.freshAtMs,
  noteOf: M.freshNote, COST_ORDER: M.FRESH_COST_ORDER
};

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 300000,          /* 巡检周期 5min：判过期是纯本地读文件，便宜 */
  startDelayMs: 180000,        /* 桥首启时 evhost / todayScan / wxSync 等 worker 会一起起来抢 dws，
                                * 此时 refresh.js 内部的能力探测容易误判 unconfigured 而整组空跑，
                                * 因此多等一会儿再开始巡检 */
  minGapMs: 120000,            /* 两次自动补刷的最小间隔 */
  maxPerGroupPerHour: 2,
  maxAutoPerDay: 40,
  hysteresisFactor: 0.2,
  failStreakCircuit: 3,
  circuitStepsMs: [1800000, 7200000, 21600000],   /* 30min → 2h → 6h */
  circuitMaxMs: 86400000,                          /* 封顶 24h */
  globalFailHalt: 10,
  haltCooldownMs: 21600000,    /* 停摆 6h 后自动解除，否则只能手改状态文件 */
  probeRetryMaxMs: 900000,     /* 探针组失败重试退避封顶 15min */
  probeMaxPerHour: 4,
  activeFrom: 8,               /* 本地时；含 */
  activeTo: 22,                /* 本地时；不含 */
  timeoutMs: 900000
});

/* 组 → 主产物文件。lastRun 是权威时间戳（refresh.js 自己写的），mtime 只作兜底：
 * 万一某轮 refresh 写了产物但 caps 回写失败，取较新者不会误判成过期。 */
const GROUP_FILE = {
  data: 'data/data.js', cust: 'data/cust_profiles.js', custfiles: 'data/cust_files.js',
  leads: 'data/leads.js', relations: 'data/relations.js', ppl: 'data/ppl.js', okr: 'data/okr.js',
  presales: 'data/presales.js', ops: 'data/ops.js', dingtalk: 'data/dingtalk.js',
  wechat: 'data/wechat.js', worklog: 'data/worklog.js', cases: 'data/cases.js',
  campaign: 'data/campaign.js', aitable: 'data/aitable_daily.js', crs: 'data/crs_reports.js',
  ontology: 'data/ontology.js'
};

function circuitFile(root) { return path.join(root, 'data', '.stale-circuit.json'); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function atomicWrite(fp, obj) {
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = fp + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
  } catch (e) { /* 状态文件写不进去不该掀翻巡检：内存计数仍然生效 */ }
}
/* data/_caps.js 形如 window.__SA_CAPS__={...}; 取首个 { 到末个 } */
function readCaps(root) {
  const fp = path.join(root, 'data', '_caps.js');
  let s = null;
  try { s = fs.readFileSync(fp, 'utf8'); } catch (e) { return null; }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}
function mtimeMs(root, rel) {
  if (!rel) return null;
  try { return fs.statSync(path.join(root, rel)).mtimeMs; } catch (e) { return null; }
}
function dayKey(d) { const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
function hourKey(d) { return dayKey(d) + 'T' + String(d.getHours()).padStart(2, '0'); }

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const bus = o.bus || null;
  const ledger = o.ledger || null;
  /* runner({group}) → {ok, note}；不给就用空实现（便于只测判定逻辑） */
  const runner = typeof o.runner === 'function' ? o.runner : (async () => ({ ok: false, note: '未注入 runner' }));

  const conf = () => Object.assign({}, DEF, cfg().stale || {});
  let timer = null, running = false, stopping = false;
  let runs = 0, refreshed = 0, skippedBusy = 0, skippedOverlap = 0, skippedQuiet = 0, skippedGap = 0;
  let last = { status: 'not_started', at: null, group: null, okAt: null, error: null, ms: null };
  let nextAt = null;
  /* 内存态：lastAutoAt 控组间隔；持久态（熔断 / 每日额度）在 circuitFile */
  const mem = { lastAutoAt: 0, lastGroup: null };

  function enabled() {
    if (String(process.env.OW_STALE || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  function ledAppend(rec) {
    if (!ledger || !ledger.enabled()) return;
    ledger.append(rec);
  }
  function loadState() {
    const s = readJson(circuitFile(root));
    return s && typeof s === 'object' ? s : { version: 1, halted: false, globalFails: 0, day: null, groups: {} };
  }
  function saveState(s) { s.version = 1; s.updatedAt = new Date(nowFn()).toISOString(); atomicWrite(circuitFile(root), s); }
  function groupState(s, g) {
    if (!s.groups || typeof s.groups !== 'object') s.groups = {};
    if (!s.groups[g] || typeof s.groups[g] !== 'object') s.groups[g] = { fails: 0, until: null, hourKey: null, hourCount: 0 };
    return s.groups[g];
  }

  function inActiveWindow(now) {
    const c = conf(), d = new Date(now);
    const from = Math.min(Math.max(Number(c.activeFrom), 0), 23);
    const to = Math.min(Math.max(Number(c.activeTo), 1), 24);
    const h = d.getHours() + d.getMinutes() / 60;
    return from <= to ? (h >= from && h < to) : (h >= from || h < to);   /* 支持跨午夜 */
  }

  /* 逐组体检：ageMs 为 null = 从没成功过。
   * 只认 ok / degraded 的 lastRun 时间戳——unconfigured / disabled / error 意味着这一轮
   * 根本没取到数据（refresh.js 会在能力探测失败时整组跳过却照样写 at），采信它等于把
   * 「刷了个空」当成「数据已新」，页面就此永远停在旧数据上。这类组退回看产物 mtime。 */
  const FRESH_STATES = ['ok', 'degraded'];
  function assess(now) {
    const caps = readCaps(root) || {};
    const lastRun = caps.lastRun || {}, capState = caps.caps || {};
    return FRESH.ids().map(function (g) {
      const e = FRESH.entryOf(g);
      const lr = lastRun[g] || {};
      const lrAt = FRESH_STATES.indexOf(lr.state) >= 0 ? (FRESH.atMs(lr.at) || 0) : 0;
      const at = Math.max(lrAt, mtimeMs(root, GROUP_FILE[g]) || 0) || null;
      const ageMs = at == null ? null : Math.max(0, now - at);
      return {
        group: g, label: e.label, ttlMs: e.ttlMs, cost: e.cost, cap: e.cap, auto: e.auto, probe: !!e.probe,
        at: at, ageMs: ageMs, lastRunState: lr.state || 'missing',
        state: FRESH.stateOf(g, ageMs),
        capOk: (capState[e.cap] || {}).state === 'ok',
        /* 过期倍率：>1 即过期。从没成功过的组按 hardMs/ttlMs 记（「一份数据都没有」最多也就
         * 等同于 hard 级），不给 Infinity —— 否则一个永远刷不出来的组会一直插队，饿死真正过期的组 */
        overdue: ageMs == null ? e.hardMs / e.ttlMs : ageMs / e.ttlMs
      };
    });
  }

  /* 跑完回读：这一轮到底有没有真把数据写出来。refresh.js 退出码为 0 但组内状态是
   * unconfigured / error 时，actRefresh 仍报 ok —— 光看 runner 返回值会把空刷当成功。 */
  function postCheck(group, startedAt) {
    const lr = ((readCaps(root) || {}).lastRun || {})[group] || {};
    const at = FRESH.atMs(lr.at);
    const wrote = FRESH_STATES.indexOf(lr.state) >= 0 && at != null && at >= startedAt - 60000;
    return {
      wrote: wrote,
      state: lr.state || 'missing',
      note: String(lr.note || '').slice(0, 200)
    };
  }

  /* 选一组。返回 null 表示这轮不该动（附 reason 供 state() 展示） */
  function pick(now) {
    const c = conf(), st = loadState();
    if (st.halted) {
      const since = Number(st.haltedAt) || FRESH.atMs(st.updatedAt) || 0;
      if (now - since < c.haltCooldownMs) return { group: null, reason: 'halted' };
      st.halted = false; st.globalFails = 0; delete st.haltedAt;
      saveState(st);
    }
    const d = new Date(now), dk = dayKey(d), hk = hourKey(d);
    const budgetHit = !!(st.day && st.day.key === dk && Number(st.day.count) >= c.maxAutoPerDay);
    const groupsFlag = ((cfg().refresh || {}).groups) || {};
    const rows = assess(now).filter(function (r) {
      if (!r.auto) return false;                                   /* 表里明确不自动的组 */
      if (groupsFlag[r.group] === false) return false;              /* 用户在数据源页关了这组 */
      if (!r.capOk) return false;                                   /* 能力未就绪 */
      if (budgetHit && !r.probe) return false;                      /* 每日额度只约束非探针组 */
      const gs = (st.groups || {})[r.group];
      if (!r.probe && gs && gs.until && FRESH.atMs(gs.until) > now) return false; /* 熔断中 */
      if (gs && gs.retryAt && gs.retryAt > now) return false;         /* 退避中 */
      const hourCap = r.probe ? c.probeMaxPerHour : c.maxPerGroupPerHour;
      if (gs && gs.hourKey === hk && Number(gs.hourCount) >= hourCap) return false;
      /* 探针上一轮失败：不等 TTL，退避一过就复检（失败轮也写了产物，mtime 不可信） */
      if (r.probe && r.lastRunState !== 'missing' && FRESH_STATES.indexOf(r.lastRunState) < 0) return true;
      /* 过期判定带回差：age 要超过 ttl*(1+factor) 才算数，抑制阈值抖动 */
      const trigger = r.ttlMs * (1 + Number(c.hysteresisFactor));
      if (r.ageMs != null && r.ageMs < trigger) return false;
      return true;
    });
    if (!rows.length) return { group: null, reason: budgetHit ? 'daily-budget' : 'none-due' };
    /* 排序：过期倍率高者优先 → 同倍率先补便宜的 → 再按组名字典序（保证跨运行确定性） */
    rows.sort(function (a, b) {
      if (b.overdue !== a.overdue) return b.overdue - a.overdue;
      const c = (FRESH.COST_ORDER[a.cost] || 0) - (FRESH.COST_ORDER[b.cost] || 0);
      return c !== 0 ? c : String(a.group).localeCompare(String(b.group));
    });
    const g = rows[0].group;
    if (now - mem.lastAutoAt < c.minGapMs) return { group: null, reason: 'min-gap', due: g };
    return { group: g, due: g };
  }

  function schedule(delayMs) {
    if (stopping) return;
    if (timer) clearTimeoutFn(timer);
    const after = Math.max(1000, Number(delayMs) || 0);
    nextAt = nowFn() + after;
    timer = setTimeoutFn(tick, after);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf(), now = nowFn();
    if (running) { skippedOverlap += 1; schedule(c.intervalMs); return; }
    if (busyFn()) { skippedBusy += 1; schedule(c.intervalMs); return; }
    if (!inActiveWindow(now)) { skippedQuiet += 1; schedule(c.intervalMs); return; }

    const chosen = pick(now);
    ledAppend({
      id: 'stale-pick-' + now, source: 'stale', trigger: 'pick',
      gate: { pass: !!chosen.group, reason: chosen.group ? 'due' : 'skipped:' + String(chosen.reason || 'none'), level: 'rule' },
      decision: chosen.group ? 'accept' : 'ignore',
      ref: { group: chosen.group || null, due: chosen.due || null }
    });
    if (!chosen.group) {
      last = Object.assign({}, last, { status: 'idle', at: new Date(now).toISOString(), reason: chosen.reason, due: chosen.due || null });
      schedule(c.intervalMs);
      return;
    }

    running = true; runs += 1;
    const g = chosen.group, startedAt = nowFn();
    const probe = !!(FRESH.entryOf(g) || {}).probe;
    const st = loadState(), gs = groupState(st, g);
    try {
      const r = await runner({ group: g, timeoutMs: c.timeoutMs });
      const ranOk = !!(r && r.ok);
      /* 真成功 = runner 报 ok 且回读确认这一轮确实写出了数据 */
      const pc = ranOk ? postCheck(g, startedAt) : { wrote: false, state: 'runner-failed', note: String((r && r.note) || '刷新失败') };
      const ok = pc.wrote;
      const ms = nowFn() - startedAt;
      mem.lastAutoAt = nowFn(); mem.lastGroup = g;
      /* 计数与熔断：成功清连败；失败按阶梯拉长该组的冷却 */
      const dk = dayKey(new Date(startedAt)), hk = hourKey(new Date(startedAt));
      if (!probe) st.day = (st.day && st.day.key === dk) ? { key: dk, count: Number(st.day.count) + 1 } : { key: dk, count: 1 };
      /* 先比再写：跨小时必须归零，否则限额会永久卡在上一小时的计数上 */
      gs.hourCount = (gs.hourKey === hk ? Number(gs.hourCount || 0) : 0) + 1;
      gs.hourKey = hk;
      if (ok) {
        refreshed += 1; gs.fails = 0; gs.until = null; gs.retryAt = startedAt + c.minGapMs;
        st.globalFails = 0;
      } else if (probe) {
        gs.fails = Number(gs.fails || 0) + 1;
        gs.until = null;
        gs.retryAt = startedAt + Math.min(c.minGapMs * Math.pow(2, Math.min(gs.fails, 6)), c.probeRetryMaxMs);
      } else {
        gs.fails = Number(gs.fails || 0) + 1;
        st.globalFails = Number(st.globalFails || 0) + 1;
        if (gs.fails >= c.failStreakCircuit) {
          const steps = c.circuitStepsMs, i = gs.fails - c.failStreakCircuit;
          /* 阶梯走完后继续按末级翻倍，直到 circuitMaxMs 封顶（否则冷却会永远停在末级） */
          const step = i < steps.length
            ? steps[i]
            : steps[steps.length - 1] * Math.pow(2, i - steps.length + 1);
          gs.until = new Date(startedAt + Math.min(step, c.circuitMaxMs)).toISOString();
          ledAppend({
            id: 'stale-circuit-' + g + '-' + startedAt, source: 'stale.circuit', trigger: 'circuit-change',
            gate: { pass: false, reason: 'circuit-open', level: 'rule' }, decision: 'ignore',
            ref: { group: g, fails: gs.fails, until: gs.until }
          });
        }
        gs.retryAt = startedAt + Math.min(c.minGapMs * Math.pow(2, Math.min(gs.fails, 6)), c.circuitMaxMs);
        if (st.globalFails >= c.globalFailHalt && !st.halted) {
          st.halted = true; st.haltedAt = startedAt;
          ledAppend({
            id: 'stale-halt-' + startedAt, source: 'stale.circuit', trigger: 'circuit-change',
            gate: { pass: false, reason: 'halt', level: 'rule' }, decision: 'ignore',
            ref: { globalFails: st.globalFails }
          });
        }
      }
      saveState(st);
      last = {
        status: ok ? 'ok' : 'error', at: new Date(startedAt).toISOString(), group: g,
        okAt: ok ? new Date(startedAt).toISOString() : last.okAt,
        /* 空刷（跑了但没落数据）要写清是哪一种，否则排查时分不出是命令失败还是能力没就绪 */
        error: ok ? null : (ranOk
          ? '刷新未落数据（组状态 ' + pc.state + '）' + (pc.note ? '：' + pc.note : '')
          : String(pc.note || '刷新失败').slice(0, 200)),
        ms: ms, wrote: ok, groupState: pc.state
      };
      ledAppend({
        id: 'stale-refresh-' + startedAt, source: 'stale.refresh', trigger: 'auto-refresh',
        gate: { pass: ok, reason: pc.state, level: 'rule' },
        decision: ok ? 'accept' : 'ignore',
        ref: { group: g, probe: probe }
      });
      if (bus && typeof bus.emit === 'function') bus.emit('stale-refresh', { group: g, status: ok ? 'ok' : 'error', auto: true });
    } catch (e) {
      gs.fails = Number(gs.fails || 0) + 1;
      gs.retryAt = startedAt + c.minGapMs;
      if (!probe) {
        st.globalFails = Number(st.globalFails || 0) + 1;
        if (st.globalFails >= c.globalFailHalt && !st.halted) {
          st.halted = true; st.haltedAt = startedAt;
          ledAppend({
            id: 'stale-halt-' + startedAt, source: 'stale.circuit', trigger: 'circuit-change',
            gate: { pass: false, reason: 'halt', level: 'rule' }, decision: 'ignore',
            ref: { globalFails: st.globalFails }
          });
        }
      }
      saveState(st);
      last = { status: 'error', at: new Date(startedAt).toISOString(), group: g, error: String((e && e.message) || e).slice(0, 200), ms: nowFn() - startedAt };
    } finally {
      running = false;
    }
    if (stopping) return;
    schedule(c.intervalMs);
  }

  function start() {
    if (stopping || timer || running) return false;
    if (!enabled()) return false;
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() { stopping = true; if (timer) { clearTimeoutFn(timer); timer = null; } nextAt = null; }
  /* 手动触发一轮（健康页「立即检查」/ 单测用）；不绕过 BUSY 与额度护栏 */
  function runNow() { if (running || !enabled()) return Promise.resolve(null); return Promise.resolve(tick()); }
  /* 只读体检：给 /freshness 与健康页展示，不触发任何刷新 */
  function report() {
    const now = nowFn(), st = loadState(), c = conf();
    const rows = assess(now).map(function (r) {
      const gs = (st.groups || {})[r.group] || {};
      return {
        group: r.group, label: r.label, at: r.at, ageMs: r.ageMs, state: r.state,
        ttlMs: r.ttlMs, note: FRESH.noteOf(r.group), auto: r.auto && ((cfg().refresh || {}).groups || {})[r.group] !== false,
        capOk: r.capOk, cost: r.cost, fails: Number(gs.fails || 0), lastRunState: r.lastRunState,
        circuitUntil: gs.until && FRESH.atMs(gs.until) > now ? gs.until : null,
        nextEligibleAt: gs.retryAt && gs.retryAt > now ? gs.retryAt : null
      };
    });
    return {
      enabled: enabled(), halted: !!st.halted, globalFails: Number(st.globalFails || 0),
      activeWindow: c.activeFrom + '-' + c.activeTo, inWindow: inActiveWindow(now),
      dayCount: (st.day && st.day.key === dayKey(new Date(now))) ? Number(st.day.count) : 0,
      maxAutoPerDay: c.maxAutoPerDay, intervalMs: c.intervalMs,
      dueCount: rows.filter(function (r) { return r.auto && r.state !== 'ok'; }).length,
      groups: rows
    };
  }
  function state() {
    const c = conf(), st = loadState();
    return {
      enabled: enabled(), running: running, cadenceMs: c.intervalMs, runs: runs, refreshed: refreshed,
      skippedBusy: skippedBusy, skippedOverlap: skippedOverlap, skippedQuiet: skippedQuiet, skippedGap: skippedGap,
      nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      lastStatus: last.status, lastGroup: last.group || null, lastError: last.error || null,
      lastRunAt: last.at || null, lastOkAt: last.okAt || null, lastMs: last.ms || null,
      halted: !!st.halted, globalFails: Number(st.globalFails || 0),
      dayCount: (st.day && st.day.key === dayKey(new Date(nowFn()))) ? Number(st.day.count) : 0
    };
  }

  return { start, stop, state, enabled, runNow, tick, assess, pick, postCheck, report, DEF };
}

module.exports = { create, DEF, GROUP_FILE, circuitFile, FRESH_STATES: ['ok', 'degraded'] };
