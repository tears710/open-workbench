'use strict';
/*
 * Open Workbench · 分身群事件接线（T1，桥内 im-event → twin ingest）
 *
 * 订阅进程内 bus 的 im-event（只带 {at,file} 元数据）→ 读 data/dingtalk-events/ 落盘事件
 * （HOST_ONLY、0600，由 live 链路写入，本模块不复制正文到任何新快照/日志/账本）→
 * 按 active 绑定的 convId + 触发条件（沿用 policy.triggered，现状「@本人」）过滤 →
 * 映射 msg → 调 twin 桥单例的 ingest（getDefault，与 HTTP 面同一实例，草稿页面可见）。
 *
 * 开关：默认关闭（T1 未做真实 QCA 联调）；config twinFeed.mode:'auto'|'on' 启用，
 * OW_TWIN_FEED=off 硬关停（优先于 config）。每条判定记统一账本（只记元数据：
 * 状态/原因码 + bindingId + msgId 哈希；convId 只以哈希出现，正文永不进账本与日志）。
 *
 * 降级：单事件失败（读盘/解析/ingest 异常）只记账本 unavailable 行，绝不抛进 bus，
 * 不影响桥其他能力；去重双挡——进程内 seen(msgId) 挡事件重放，ingest 的 qa.msgId 持久挡轮。
 * 不托管子进程、无轮询：事件驱动，bus 不来就零开销。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const policy = require('../twin/policy');

const DEF = Object.freeze({ mode: 'off' });
/* 与 tools/fetch/dingtalk_realtime_todo.js 同一事件词汇（dws event +listen-im 落盘形状） */
const GROUP_TYPES = new Set(['user_im_message_receive_group_all', 'user_im_message_receive_at']);
const AT_TYPE = 'user_im_message_receive_at';
const SEEN_LIMIT = 1000;

function sha(s, n) { return crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n || 16); }

/* 事件正文只取稳定字段（content.text / content.content / content.plainText / 裸字符串），
 * 与 channel/dingtalk.parseCallback 同口径剥掉行首 @提及；结果只放内存 msg.text。 */
function textOf(content) {
  let t = '';
  if (typeof content === 'string') t = content;
  else if (content && typeof content === 'object') {
    for (const k of ['text', 'content', 'plainText']) {
      if (typeof content[k] === 'string') { t = content[k]; break; }
    }
  }
  return t.replace(/^\s*@\S+\s*/, '').trim();
}

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const bus = o.bus && typeof o.bus.subscribe === 'function' ? o.bus : null;
  const ledger = o.ledger || null;
  const log = typeof o.log === 'function' ? o.log : null;
  const nowFn = o.now || (() => Date.now());
  /* twin 实例入口：默认懒取桥单例（与 twin.handle 同一实例）；测试可注入 fake */
  const twinFn = typeof o.twin === 'function' ? o.twin : (() => require('../twin').getDefault({ root: root }));

  const conf = () => Object.assign({}, DEF, cfg().twinFeed || {});
  let unsub = null;
  let stopping = false;
  const seen = new Set();
  const stats = { events: 0, drafts: 0, skipped: 0, duplicates: 0, errors: 0, lastAt: null, lastState: null };

  function enabled() {
    if (String(process.env.OW_TWIN_FEED || '').toLowerCase() === 'off') return false;
    const m = conf().mode;
    return m === 'auto' || m === 'on';
  }
  function ledAppend(rec) {
    if (!ledger || !ledger.enabled()) return;
    try { ledger.append(rec); } catch { /* 账本失败不打断业务（ledger 自身也静默） */ }
  }
  function rememberSeen(msgId) {
    seen.add(msgId);
    if (seen.size > SEEN_LIMIT) {
      const first = seen.values().next();
      if (!first.done) seen.delete(first.value);
    }
  }

  /* 处理单个事件文件；返回判定结论（元数据）。任何失败都收敛成结论，不向外抛。
   * 注意：内部命名 processFile，避免遮蔽全局 process（enabled() 要读 process.env）。 */
  async function processFile(file) {
    const fp = String(file || '');
    const base = path.basename(fp).replace(/\.json$/, '');
    const lid = 'twinfeed-' + base;
    const fail = (reason, decision) => {
      stats.errors += 1;
      stats.lastAt = new Date(nowFn()).toISOString();
      stats.lastState = reason;
      ledAppend({ id: lid, source: 'twinfeed', trigger: 'im-event', gate: { pass: false, reason: reason, level: 'rule' }, decision: decision || 'unavailable' });
      return { ok: false, state: 'skipped', reason: reason };
    };
    if (!enabled()) return { ok: true, state: 'skipped', reason: 'disabled' };
    let raw;
    try { raw = fs.readFileSync(fp, 'utf8'); } catch { return fail('read_failed'); }
    let ev;
    try { ev = JSON.parse(raw); } catch { return fail('parse_failed'); }
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return fail('parse_failed');

    const skip = (reason, extra) => {
      stats.skipped += 1;
      stats.lastAt = new Date(nowFn()).toISOString();
      stats.lastState = reason;
      ledAppend(Object.assign({
        id: lid, source: 'twinfeed', trigger: 'im-event',
        gate: { pass: false, reason: reason, level: 'rule' }, decision: 'ignore'
      }, extra || {}));
      return { ok: true, state: 'skipped', reason: reason };
    };

    if (!GROUP_TYPES.has(String(ev.type || ''))) return skip('not_group_message');
    const convId = String(ev.conversation_id || '');
    const msgId = String(ev.message_id || '');
    if (!convId || !msgId) return skip('bad_event');
    if (seen.has(msgId)) {
      stats.duplicates += 1;
      return skip('duplicate', { id: 'twinfeed-dup-' + sha(msgId), correlation: sha(msgId) });
    }
    rememberSeen(msgId);

    let inst;
    try { inst = twinFn(); } catch { return fail('twin_unavailable'); }
    const b = inst && inst.store ? inst.store.getBindingByConv(convId) : null;
    /* convId 不入账本：未绑定群只留哈希供对账 */
    if (!b) return skip('no_binding', { thread: 'conv:' + sha(convId, 12), correlation: sha(msgId) });
    if (b.status !== 'active') return skip('binding_inactive', { thread: b.id, correlation: sha(msgId) });

    const msg = {
      msgId: msgId, convId: convId,
      convName: String(ev.conversation_title || ev.conversation_name || b.convName || ''),
      sender: String(ev.sender || ''),
      text: textOf(ev.content),
      atMe: String(ev.type) === AT_TYPE,
      atMs: Number(ev.event_time || ev.create_time || ev.timestamp) || nowFn()
    };
    if (!policy.triggered(b, msg)) return skip('not_triggered', { thread: b.id, trigger: b.trigger, correlation: sha(msgId) });

    let r;
    try { r = await inst.ingest({ root: root, actor: '' }, { msg: msg, binding: b }); }
    catch (e) {
      /* 异常文本可能带上游正文，只记 code/name，绝不记 message */
      if (log) log('twinfeed ingest error ' + String((e && e.code) || (e && e.name) || 'error'));
      return fail('ingest_error');
    }
    const state = String((r && r.state) || 'unknown');
    const reason = String((r && r.reason) || (r && r.code) || state);
    stats.lastAt = new Date(nowFn()).toISOString();
    stats.lastState = state;
    if (state === 'draft') stats.drafts += 1;
    else if (r && r.ok) stats.skipped += 1;
    else stats.errors += 1;
    if (r && r.duplicate) stats.duplicates += 1;
    ledAppend({
      id: lid, source: 'twinfeed', thread: b.id, trigger: b.trigger,
      gate: { pass: !!(r && r.ok), reason: reason, level: 'rule' },
      decision: state === 'draft' ? 'accept' : (r && r.ok ? 'ignore' : 'unavailable'),
      correlation: String((r && r.qaId) || sha(msgId)),
      ref: { state: state, reason: reason, duplicate: !!(r && r.duplicate) }
    });
    return { ok: !!(r && r.ok), state: state, reason: reason, qaId: (r && r.qaId) || null, duplicate: !!(r && r.duplicate) };
  }

  function onBus(e) {
    try {
      if (!e || e.type !== 'im-event') return;
      if (!enabled()) return;
      const file = e.data && e.data.file;
      if (!file) return;
      stats.events += 1;
      Promise.resolve(processFile(file)).catch(err => {
        stats.errors += 1;
        if (log) log('twinfeed error ' + String((err && err.code) || (err && err.name) || 'error'));
      });
    } catch { /* 永不抛进 bus：单源失败不影响 SSE 扇出与其他订阅者 */ }
  }

  function start() {
    if (stopping || unsub) return false;
    if (!enabled() || !bus) return false;
    unsub = bus.subscribe(onBus);
    return true;
  }
  function stop() {
    stopping = true;
    if (unsub) { try { unsub(); } catch { /* 已退订 */ } unsub = null; }
  }
  function state() {
    return {
      enabled: enabled(), running: !!unsub, mode: conf().mode,
      events: stats.events, drafts: stats.drafts, skipped: stats.skipped,
      duplicates: stats.duplicates, errors: stats.errors,
      lastAt: stats.lastAt, lastState: stats.lastState
    };
  }

  return { start, stop, state, enabled, process: processFile };
}

module.exports = { create, DEF, textOf };