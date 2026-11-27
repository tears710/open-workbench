'use strict';
/*
 * Open Workbench · QoderWake CLI 薄适配层
 *
 * 数字员工的事实源在 QoderWake：这里只做命令调用、JSON 解析与错误翻译，
 * 不复制员工/技能/权限逻辑。优先 `--json` / `--format json`，CLI 契约变化由本层吸收。
 * 红线：不读取/落盘 QoderWake 凭据；登录态由 QoderWake 自己维护；正文不进日志。
 *
 * 发现顺序：QODERWAKE_BIN → ~/.qoderwake/qoderwake(.exe) → PATH。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const DEF = Object.freeze({
  quickMs: 30000,
  sessionMs: 300000,
  waitSeconds: 240,
  maxBuffer: 16 * 1024 * 1024
});

function discover(bin) {
  const p = String(bin || '').trim();
  if (p) return isFile(p) ? p : '';
  const env = String(process.env.QODERWAKE_BIN || '').trim();
  if (env && isFile(env)) return env;
  const home = os.homedir();
  for (const name of ['qoderwake', 'qoderwake.exe', 'qoderwake.cmd']) {
    const fp = path.join(home, '.qoderwake', name);
    if (isFile(fp)) return fp;
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of ['qoderwake', 'qoderwake.exe', 'qoderwake.cmd']) {
      const fp = path.join(dir, name);
      if (isFile(fp)) return fp;
    }
  }
  return '';
}
function isFile(fp) {
  try { return fs.statSync(fp).isFile(); } catch (e) { return false; }
}

function oneLine(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 300);
}

/* CLI 返回的 JSON 形状随版本漂移：按键名递归找第一个非空字符串。 */
function findStringByKeys(v, keys, depth) {
  if (depth > 5 || v == null) return '';
  if (typeof v === 'object') {
    for (const k of keys) {
      if (typeof v[k] === 'string' && v[k].trim()) return v[k].trim();
    }
    for (const k of Object.keys(v)) {
      const hit = findStringByKeys(v[k], keys, (depth || 0) + 1);
      if (hit) return hit;
    }
  } else if (Array.isArray(v)) {
    for (const x of v) {
      const hit = findStringByKeys(x, keys, (depth || 0) + 1);
      if (hit) return hit;
    }
  }
  return '';
}

function create(opts) {
  const o = opts || {};
  const bin = discover(o.bin);
  const quickMs = Number(o.quickMs) || DEF.quickMs;
  const sessionMs = Number(o.sessionMs) || DEF.sessionMs;

  function run(args, timeoutMs) {
    if (!bin) return Promise.reject(Object.assign(new Error('QoderWake CLI 不可用'), { code: 'cli_missing' }));
    return new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: timeoutMs || quickMs, maxBuffer: DEF.maxBuffer, encoding: 'utf8' },
        (err, stdout, stderr) => {
          if (err) {
            const timedOut = err.killed || err.signal === 'SIGTERM';
            const detail = oneLine(stderr || stdout || err.message, 300);
            const e = new Error(timedOut
              ? 'qoderwake ' + args.slice(0, 3).join(' ') + ' 超时'
              : 'qoderwake ' + args.slice(0, 3).join(' ') + ' 失败: ' + detail);
            e.code = timedOut ? 'timeout' : 'cli_error';
            return reject(e);
          }
          resolve(String(stdout || ''));
        });
    });
  }

  async function runJSON(args, timeoutMs) {
    const out = await run(args, timeoutMs);
    const text = out.trim();
    if (!text) return null;
    const start = text.indexOf('{');
    const arr = text.indexOf('[');
    const from = start < 0 ? arr : (arr < 0 ? start : Math.min(start, arr));
    if (from < 0) throw new Error('qoderwake 返回非 JSON');
    try { return JSON.parse(text.slice(from)); } catch (e) { throw new Error('qoderwake 返回 JSON 解析失败'); }
  }

  async function status() {
    const st = { installed: !!bin, running: false, reachable: false, version: '', agents: 0, sessions: 0, error: '' };
    if (!bin) { st.error = '未找到 qoderwake（QODERWAKE_BIN / ~/.qoderwake / PATH）'; return st; }
    try {
      const j = await runJSON(['status', '--format', 'json']);
      const data = (j && j.status && j.status.data) || {};
      st.running = !!(j && j.running);
      st.reachable = !!(j && j.reachable);
      st.agents = Number(data.agents) || 0;
      st.sessions = Number(data.sessions && data.sessions.total) || 0;
      return st;
    } catch (e) {
      st.error = oneLine(e.message, 200);
      return st;
    } finally {
      try {
        const v = await runJSON(['version', '--format', 'json'], quickMs);
        st.version = findStringByKeys(v, ['version', 'Version'], 0);
      } catch (e) {
        try { st.version = oneLine(await run(['version'], quickMs), 60); } catch (e2) { /* 版本不可得不影响状态 */ }
      }
    }
  }

  async function listWakers() {
    if (!bin) throw Object.assign(new Error('QoderWake CLI 不可用'), { code: 'cli_missing' });
    const raw = await runJSON(['waker', 'list', '--format', 'json']);
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.wakers) ? raw.wakers : []);
    return list.map(w => {
      const id = String(w.agentId || w.employeeId || w.staffId || '').trim();
      return {
        id,
        agentId: String(w.agentId || '').trim(),
        employeeId: String(w.employeeId || '').trim(),
        name: String(w.name || '').trim(),
        executionLocation: String(w.executionLocation || '').trim(),
        onlineStatus: String(w.onlineStatus || (w.machine && w.machine.online_status) || w.status || '').trim()
      };
    }).filter(w => w.id && w.name);
  }

  async function createSession(d) {
    const wakerId = String((d && d.wakerId) || '').trim();
    if (!wakerId) throw new Error('wakerId 为空');
    const args = ['session', 'create', '--waker-id', wakerId, '--json'];
    if (d.title) args.push('--title', String(d.title).slice(0, 120));
    if (d.message) args.push('--message', String(d.message));
    if (d.model) args.push('--model', String(d.model));
    const raw = await runJSON(args, sessionMs);
    const id = findStringByKeys(raw, ['sessionId', 'session_id'], 0);
    if (!id) throw new Error('QoderWake 未返回 sessionId');
    return id;
  }

  async function sendSession(sessionId, message, model) {
    const sid = String(sessionId || '').trim();
    if (!sid) throw new Error('sessionId 为空');
    const args = ['session', 'send', '--session-id', sid, '--message', String(message || ''), '--json'];
    if (model) args.push('--model', String(model));
    await runJSON(args, sessionMs);
    return true;
  }

  async function waitSession(sessionId, seconds) {
    const sec = Math.max(1, Math.min(Number(seconds) || DEF.waitSeconds, 3600));
    await runJSON(['session', 'wait', '--session-id', String(sessionId), '--timeout', String(sec), '--interval', '2', '--json'], (sec + 20) * 1000);
    return true;
  }

  async function sessionEvents(sessionId, after) {
    const args = ['session', 'events', '--session-id', String(sessionId), '--json'];
    if (Number(after) > 0) args.push('--after-sequence-num', String(Math.floor(Number(after))));
    const raw = await runJSON(args, quickMs);
    if (Array.isArray(raw)) return raw;
    if (raw && Array.isArray(raw.data)) return raw.data;
    return [];
  }

  /* 从事件里取本轮最终答复：优先 result，缺失回落最后一条 assistant 文本。
   * 与 agent-twins 同口径，工具过程消息不进草稿。 */
  function extractReply(events) {
    let text = '', err = '', sequence = 0, lastAssistant = '';
    for (const ev of Array.isArray(events) ? events : []) {
      const seq = Number(ev && (ev.sequence_num != null ? ev.sequence_num : ev.sequenceNum)) || 0;
      if (seq > sequence) sequence = seq;
      const type = String((ev && (ev.event_type || ev.eventType)) || '');
      const payload = ev && ev.payload;
      if (type === 'result' && payload && typeof payload === 'object') {
        if (payload.is_error || (payload.subtype && payload.subtype !== 'success')) {
          err = oneLine(payload.result || payload.subtype || 'QoderWake 执行失败', 300);
          continue;
        }
        const t = String(payload.result || '').trim();
        if (t) { text = t; err = ''; }
      } else if (type === 'assistant' && payload && payload.message && Array.isArray(payload.message.content)) {
        const t = payload.message.content.filter(c => c && c.type === 'text' && String(c.text || '').trim())
          .map(c => String(c.text)).join('').trim();
        if (t) lastAssistant = t;
      }
    }
    if (!text && !err) text = lastAssistant;
    return { text, error: err, sequence };
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* 一轮问答复用会话：会话内发送失败自动新建会话重试一次。 */
  async function ask(d) {
    const q = d || {};
    const wakerId = String(q.wakerId || '').trim();
    if (!wakerId) throw new Error('wakerId 为空');
    if (!String(q.message || '').trim()) throw new Error('消息正文为空');
    let sid = String(q.sessionId || '').trim();
    let baseline = Number(q.baseline) || 0;
    if (sid) {
      try {
        await sendSession(sid, q.message, q.model);
      } catch (e) {
        sid = '';
        baseline = 0;
      }
    }
    if (!sid) {
      sid = await createSession({ wakerId, title: q.title, message: q.message, model: q.model });
      baseline = 0;
    }
    const seconds = Math.max(30, Math.min(Number(q.timeoutSeconds) || DEF.waitSeconds, 900));
    let waitErr = null;
    try { await waitSession(sid, seconds); } catch (e) { waitErr = e; }
    let events;
    try { events = await sessionEvents(sid, baseline); } catch (e) {
      throw Object.assign(new Error('拉取 QoderWake 会话事件失败: ' + oneLine(e.message, 200)), { code: 'events_failed' });
    }
    let res = extractReply(events);
    for (let i = 0; i < 4 && !res.text && !res.error; i++) {
      await sleep(2000);
      try {
        const more = await sessionEvents(sid, baseline);
        const next = extractReply(more);
        if (next.sequence > res.sequence || next.text || next.error) res = next;
      } catch (e) { break; }
    }
    if (res.error) throw Object.assign(new Error(res.error), { code: 'waker_error' });
    if (!res.text) {
      throw Object.assign(new Error(waitErr ? 'QoderWake 未产出答复: ' + oneLine(waitErr.message, 160) : 'QoderWake 未产出答复'), { code: 'empty_reply' });
    }
    return { text: res.text, sessionId: sid, sequence: Math.max(res.sequence, baseline) };
  }

  return {
    bin,
    installed: !!bin,
    status,
    listWakers,
    createSession,
    sendSession,
    waitSession,
    sessionEvents,
    extractReply,
    ask
  };
}

module.exports = { create, discover, findStringByKeys, DEF };
