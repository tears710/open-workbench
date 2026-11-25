'use strict';
/*
 * Open Workbench · 钉钉渠道适配（内部群）
 *
 * 复用建议回复链路的发送护栏（scripts/lib/reply/send.js）：同一套正文规整、
 * AI 角标（--ai-tag=true）、单飞与指纹去重语义，不另造发送口径。
 * 与 reply/send 的差别只在寻址：分身的草稿来自 qa 队列，直接按 convId 发送。
 *
 * 隐私：正文只经 argv 传给 dws 子进程，不落盘、不进日志（日志只记 hash 与长度）。
 * 回调验签按钉钉企业内部应用机器人：sign = base64(HMAC-SHA256(timestamp + "\n" + appSecret, appSecret))，
 * 时间戳容差 1 小时；验签失败或重放一律拒绝。P0 未配置 appSecret 时只允许 mock 测试，
 * 服务端不开放未验签回调。
 */
const crypto = require('crypto');
const replySend = require('../../reply/send');

const DEF = Object.freeze({ aiTag: true, maxChars: 600, timeoutMs: 45000, toleranceMs: 60 * 60 * 1000 });
const inflight = new Map();
const recent = new Map(); /* fp -> {at, messageId}：进程内指纹去重（qa 状态是持久挡轮） */

function normText(v, maxChars) { return replySend.normText(v, maxChars); }

function verifySign(d, opts) {
  const o = opts || {};
  const appSecret = String(o.appSecret || '');
  if (!appSecret) return { ok: false, code: 'not_configured' };
  const ts = String((d && d.timestamp) || '');
  const sign = String((d && d.sign) || '');
  if (!/^\d{1,20}$/.test(ts) || !sign) return { ok: false, code: 'bad_request' };
  const now = Number(o.now) || Date.now();
  if (Math.abs(now - Number(ts)) > (Number(o.toleranceMs) || DEF.toleranceMs)) return { ok: false, code: 'expired' };
  const want = crypto.createHmac('sha256', appSecret).update(ts + '\n' + appSecret).digest('base64');
  const a = Buffer.from(want, 'utf8'), b = Buffer.from(sign, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, code: 'bad_sign' };
}

/* 回调载荷 → 内部消息。钉钉字段随消息类型变化，这里只取需要且稳定的部分。
 * 群消息正文只放在内存 msg.text，不写库；调用方用完即弃。 */
function parseCallback(body) {
  const b = body && typeof body === 'object' ? body : {};
  const text = String((b.text && b.text.content) || b.content || '').replace(/^\s*@\S+\s*/, '').trim();
  return {
    msgId: String(b.msgId || b.messageId || b.processQueryKey || ''),
    convId: String(b.conversationId || b.openConversationId || b.chatId || ''),
    convName: String(b.conversationTitle || b.conversationName || ''),
    sender: String(b.senderStaffId || (b.sender && (b.sender.staffId || b.sender.userId)) || ''),
    text: text,
    atMe: b.atMe === true || /@/.test(String((b.text && b.text.content) || '')),
    atMs: Number(b.createAt) || Date.now()
  };
}

function cfgOf(opts) {
  const c = Object.assign({}, DEF, (opts || {}).cfg || {});
  if (String(process.env.OW_TWIN_SEND || '').toLowerCase() === 'off') c.enabled = false;
  return c;
}

/* run(args, timeoutMs) 默认走 dws shim（与 reply/send 同一入口）；测试注入 fake */
function send(d, opts) {
  const o = opts || {};
  const cfg = cfgOf(o);
  const convId = String((d && d.convId) || '');
  const fp = String((d && d.fp) || '');
  const fail = (code, note, extra) => Object.assign({ ok: false, code: code, note: note }, extra || {});
  if (cfg.enabled === false) return Promise.resolve(fail('disabled', '分身发送通道已关停'));
  if (!convId) return Promise.resolve(fail('bad_request', '缺少群会话 ID'));
  const body = normText(d && d.text, cfg.maxChars);
  if (body.err === 'too_long') return Promise.resolve(fail('too_long', '正文 ' + body.text.length + ' 字，超过上限 ' + cfg.maxChars + ' 字'));
  if (!body.text) return Promise.resolve(fail('no_text', '没有可发送的正文'));
  const hit = fp && recent.get(fp);
  if (hit) return Promise.resolve(fail('already_sent', '同一会话指纹已发送过', { messageId: hit.messageId, at: hit.at }));
  if (inflight.has(convId)) return Promise.resolve(fail('busy', '该群正在发送中，请勿重复提交'));

  const args = ['chat', 'message', 'send', '--group', convId, '--text', body.text,
    cfg.aiTag === false ? '--ai-tag=false' : '--ai-tag=true', '-y', '--format', 'json'];
  const run = o.run || ((a, ms) => require('../../../tools/fetch/fetch_dingtalk.js').dws(a, ms));
  const t0 = Date.now();
  const task = (async function () {
    let res;
    try { res = await run(args, cfg.timeoutMs); } catch (e) { res = { ok: false, code: 'dws_exit', message: String((e && e.message) || e) }; }
    const ms = Math.max(0, Date.now() - t0);
    const biz = !!(res && res.ok && res.json && res.json.success === false);
    if (!res || !res.ok || biz) {
      const code = (res && res.code) === 'need_auth' ? 'need_auth' : 'send_failed';
      if (o.log) o.log('twin.send fail ' + code + ' ms=' + ms + ' hash=' + crypto.createHash('sha256').update(body.text).digest('hex').slice(0, 12));
      return fail(code, '钉钉发送失败：' + String((res && (res.code || res.message)) || 'dws-error').slice(0, 120), { ms: ms });
    }
    const got = replySend.pickResult(res.json);
    if (fp) recent.set(fp, { at: Date.now(), messageId: got.messageId });
    if (o.log) o.log('twin.send ok ms=' + ms + ' hash=' + crypto.createHash('sha256').update(body.text).digest('hex').slice(0, 12) + ' len=' + body.text.length);
    return {
      ok: true, convId: convId, chars: body.text.length, aiTag: cfg.aiTag !== false,
      messageId: got.messageId, delivery: got.delivery, ms: ms,
      messageHash: crypto.createHash('sha256').update(body.text).digest('hex').slice(0, 24)
    };
  })();
  inflight.set(convId, task);
  return task.finally(() => { inflight.delete(convId); });
}

function reset() { inflight.clear(); recent.clear(); }

module.exports = { DEF, verifySign, parseCallback, send, normText, reset, cfgOf };
