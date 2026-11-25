'use strict';
/*
 * Open Workbench · 统一 Trigger 账本（append-only JSONL）
 *
 * 借鉴 Super-agent「可审计工作对象」：把散落各模块的触发/判定结论收敛成
 * data/ledger/YYYY-MM-DD.jsonl（本机时区日切，0600 文件 / 0700 目录）。
 * 与 logs/actions.jsonl 的边界：actions 记「命令成没成」（logaudit），
 * 账本记「为什么做/不做这个决定」——永不记消息正文与子进程输出，整行过 redact。
 *
 * 行结构：{ v:1, id, at, source, thread, trigger, gate:{pass,reason,level}, decision?, ref?, correlation? }
 *   id 必须 /^[\w.:-]{1,120}$/ 且进程内幂等（同 id 二次 append 跳过）；ref 为已序列化
 *   字符串（≤512 字符，超长截断，截断后可能非合法 JSON，只供人读与计数，不做解析依赖）。
 *
 * 写失败一律 try/catch 静默（{ok:false} 返回，绝不打断业务——与 logaudit.appendAction 同口径）。
 * 开关：OW_LEDGER=off 或 config.ledger.mode:'off'。data/ledger/ 在 snapshot_sync HOST_ONLY，永不同步。
 */
const fs = require('fs');
const path = require('path');

const DEF = Object.freeze({ mode: 'auto', maxDayBytes: 8 * 1024 * 1024 });
const ID_RE = /^[\w.:-]{1,120}$/;
const DECISIONS = ['accept', 'ignore', 'unavailable', 'would_act'];
const LEVELS = ['rule', 'model'];

function dayKey(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\0/g, '').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const nowFn = o.now || (() => Date.now());
  let redactFn = typeof o.redactFn === 'function' ? o.redactFn : null;
  const redact = s => {
    if (!redactFn) {
      try { redactFn = require('./logaudit').redact; } catch (e) { redactFn = x => String(x); }
    }
    return redactFn(s);
  };

  const dir = path.join(root, 'data', 'ledger');
  const seen = new Set();
  const bySource = new Map();
  let cur = null;         /* {day, seq, fp, bytes, lines} */
  let lastAt = null;
  let skipped = 0;

  function enabled() {
    if (String(process.env.OW_LEDGER || '').toLowerCase() === 'off') return false;
    return String((cfg().ledger || {}).mode || DEF.mode) !== 'off';
  }

  function conf() { return Object.assign({}, DEF, cfg().ledger || {}); }

  function openFor(day) {
    if (cur && cur.day === day) return cur;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch (e) { /* 已存在时保留原权限 */ }
    let seq = 0;
    let fp = path.join(dir, day + '.jsonl');
    while (fs.existsSync(fp)) {
      seq += 1;
      fp = path.join(dir, day + '.' + seq + '.jsonl');
    }
    let bytes = 0, lines = 0;
    try { bytes = fs.statSync(fp).size; } catch (e) { /* 新文件 */ }
    cur = { day: day, seq: seq, fp: fp, bytes: bytes, lines: lines };
    return cur;
  }

  function append(rec) {
    if (!enabled()) return { ok: false, code: 'disabled', note: '账本未启用' };
    const r = rec && typeof rec === 'object' ? rec : {};
    const id = clip(r.id, 120);
    if (!ID_RE.test(id)) return { ok: false, code: 'bad_id', note: 'id 非法：' + id.slice(0, 40) };
    if (seen.has(id)) { skipped += 1; return { ok: false, code: 'duplicate', note: '重复行已跳过' }; }
    const at = r.at || new Date(nowFn()).toISOString();
    const source = clip(r.source, 40) || 'unknown';
    const gate = {
      pass: !!r.gate.pass,
      reason: clip(r.gate.reason, 160) || (r.gate.pass ? 'ok' : 'blocked'),
      level: LEVELS.indexOf(r.gate.level) >= 0 ? r.gate.level : 'rule'
    };
    const line = {
      v: 1, id: id, at: at, source: source,
      thread: clip(r.thread, 60) || undefined,
      trigger: clip(r.trigger, 40) || undefined,
      gate: gate,
      decision: DECISIONS.indexOf(r.decision) >= 0 ? r.decision : undefined,
      ref: r.ref != null ? clip(String(typeof r.ref === 'string' ? r.ref : JSON.stringify(r.ref)), 512) : undefined,
      correlation: clip(r.correlation, 60) || undefined
    };
    Object.keys(line).forEach(k => { if (line[k] === undefined) delete line[k]; });
    const text = redact(JSON.stringify(line)) + '\n';
    try {
      const day = dayKey(nowFn());
      const c = openFor(day);
      if (c.bytes + Buffer.byteLength(text) > Math.max(1024, Number(conf().maxDayBytes) || DEF.maxDayBytes)) {
        cur = null;
        const c2 = openFor(day);
        fs.appendFileSync(c2.fp, text, { mode: 0o600 });
        try { fs.chmodSync(c2.fp, 0o600); } catch (e) { /* 保留原权限 */ }
        c2.bytes += Buffer.byteLength(text);
        c2.lines += 1;
      } else {
        fs.appendFileSync(c.fp, text, { mode: 0o600 });
        try { fs.chmodSync(c.fp, 0o600); } catch (e) { /* 保留原权限 */ }
        c.bytes += Buffer.byteLength(text);
        c.lines += 1;
      }
      seen.add(id);
      lastAt = at;
      bySource.set(source, (bySource.get(source) || 0) + 1);
      return { ok: true, id: id };
    } catch (e) {
      return { ok: false, code: 'write_error', note: String(e && e.message || e).slice(0, 120) };
    }
  }

  function dayFiles(sinceMs, untilMs) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    const re = /^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;
    return names.map(n => {
      const m = re.exec(n);
      if (!m) return null;
      const t = Date.parse(m[1] + 'T00:00:00');
      if (!isFinite(t)) return null;
      if (sinceMs != null && t + 86400000 <= sinceMs) return null;
      if (untilMs != null && t > untilMs) return null;
      return { fp: path.join(dir, n), day: m[1], seq: Number(m[2] || 0), t: t };
    }).filter(Boolean).sort((a, b) => (b.t - a.t) || (b.seq - a.seq));
  }

  function query(q) {
    const o = q || {};
    const limit = Math.min(1000, Math.max(1, Number(o.limit) || 200));
    let since = o.since != null ? Date.parse(String(o.since)) : null;
    let until = o.until != null ? Date.parse(String(o.until)) : null;
    if (o.since != null && !isFinite(since)) since = null;
    if (o.until != null && !isFinite(until)) until = null;
    const out = [];
    for (const f of dayFiles(since, until)) {
      let txt = '';
      try { txt = fs.readFileSync(f.fp, 'utf8'); } catch (e) { continue; }
      const lines = txt.split('\n');
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const s = lines[i].trim();
        if (!s) continue;
        let rec;
        try { rec = JSON.parse(s); } catch (e) { continue; }
        if (o.source != null && rec.source !== o.source) continue;
        if (o.thread != null && rec.thread !== o.thread) continue;
        if (o.correlation != null && rec.correlation !== o.correlation) continue;
        if (o.id != null && rec.id !== o.id) continue;
        if (since != null && Date.parse(rec.at) < since) continue;
        if (until != null && Date.parse(rec.at) > until) continue;
        out.push(rec);
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  function stats() {
    return {
      enabled: enabled(),
      day: dayKey(nowFn()),
      lines: cur ? cur.lines : 0,
      lastAt: lastAt,
      skipped: skipped,
      bySource: Array.from(bySource.entries()).map(([k, v]) => ({ source: k, n: v })).slice(0, 20)
    };
  }

  return { append, query, stats, enabled };
}

module.exports = { create, DEF, ID_RE, DECISIONS, dayKey };
