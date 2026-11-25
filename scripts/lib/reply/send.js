'use strict';
/*
 * Open Workbench · 建议回复的发送通道（仅钉钉）
 *
 * 口径变更（2026-10-18 用户拍板）：早先「只建议不自动发送」在钉钉侧放开一档——
 *   钉钉  真发送：dws chat message send --group <openConversationId>，以本人身份发出；
 *         保留 CLI 默认的「AI 角标」（--ai-tag=true），对客明示这条由 AI 辅助生成。
 *         2026-10-19 起支持 @指定成员（--at-open-dingtalk-ids + 正文 <@id> 占位符，仅群聊）：
 *         对象来自本体找人（suggest 回传的 atList），只认带 openDingTalkId 的条目、id 形态从严校验。
 *   微信  仍然不发：本机解密库只读，UI 脚本只能靠坐标点击、发错人不可撤回，
 *         所以微信侧只有「一键复制 + weixin:// 唤起客户端」，发送这一下始终由人完成。
 *
 * 二进制走 fetch_dingtalk 的定位链（QoderWork shim 优先），**不用 config bins.dws**：
 * 后者指向新版 dws，桥进程内 spawn 会被 esa 企业安全策略按祖先链恒拒
 * （ENTERPRISE_NOT_AUTHORIZED，见 ~/.qoder/bin/.dws/esa/agent.log）；shim 自管 OAuth、不经 esa，
 * 正是当日扫描在桥内跑通的原因。真被拒时按 no_enterprise 报真因，不做绕过。
 *
 * 护栏：
 *   1. 只认候选清单里已存在的 id，且渠道必须是 dingtalk —— 不接受凭空指定的会话；
 *   2. 正文只发页面确认过的那一段（缺省回草稿库最近一条），长度上限与生成侧同口径；
 *   3. shim v1.0.52 没有幂等键，重复发送只能自己挡：同一候选单飞 + 同一会话指纹发过即拒（force 才放行）；
 *   4. 正文只经 argv 传给子进程（shim 无 stdin 入口，会短暂出现在本机 ps），落盘只进 OW_HOME 的
 *      审计库；不进 data/、不进日志（日志只记 hash + 长度 + 耗时）；
 *   5. 失败按 need_auth / no_enterprise / dws-error 分类回真因，不静默、不假装发出去了。
 */
const dtCli = require('../../../tools/fetch/fetch_dingtalk.js');
const replyIndex = require('./index');
const store = require('./store');
const { dtErrOf } = require('./context');

const DEF = Object.freeze({
  enabled: true,
  aiTag: true,           /* 保留「AI 角标」：对客明示由 AI 辅助生成（用户 2026-10-18 选定） */
  maxChars: 600,         /* 与 suggest.DEF.maxTextChars 同口径：能生成出来的就能发出去 */
  timeoutMs: 45000
});

const inflight = new Map();   /* id -> Promise：没有幂等键，重复提交只能在这里挡 */

function cfgOf(opts) {
  const c = Object.assign({}, DEF, (opts || {}).cfg || {});
  if (String(process.env.OW_REPLY_SEND || '').toLowerCase() === 'off') c.enabled = false;
  return c;
}
function itemOf(root, id) {
  const doc = replyIndex.load(root);
  return ((doc && doc.items) || []).filter(function (x) { return x && x.id === id; })[0] || null;
}
/* 正文规整：统一换行、去首尾空白；超限不截断（截半句发出去比不发更糟），直接拒 */
function normText(v, maxChars) {
  const t = String(v == null ? '' : v).replace(/\r\n/g, '\n').trim();
  if (!t) return { text: '', err: 'no_text' };
  if (t.length > maxChars) return { text: t, err: 'too_long' };
  return { text: t, err: null };
}
function idemOf(fp, text) { return replyIndex.sha(fp + '|' + text, 24); }
/* @对象：只认带 openDingTalkId 的条目（名字独用的没有寻址能力，发送侧静默降级为纯文本提及）。
 * id 形态从严校验：占位符 <@id> 会原样进正文、id 列表会原样进 argv，不做任何宽容解析。 */
function atOf(raw) {
  const list = (Array.isArray(raw) ? raw : []).map(function (x) {
    const name = String((x && x.name) || '').replace(/^@/, '').trim().slice(0, 20);
    const dtId = String((x && x.dtId) || '').trim();
    return name && /^[A-Za-z0-9_.@:-]{1,64}$/.test(dtId) ? { name: name, dtId: dtId } : null;
  }).filter(Boolean);
  const seen = new Set();
  return list.filter(x => (seen.has(x.dtId) ? false : seen.add(x.dtId))).slice(0, 2);
}
/* shim 成功响应形如 {success:true, result:{...}}；messageId 的键名随消息类型变，逐个兜 */
function pickResult(json) {
  const r = (json && json.result) || {};
  const one = Array.isArray(r) ? (r[0] || {}) : r;
  return {
    messageId: String(one.openMessageId || one.messageId || one.processQueryKey || (json && json.messageId) || ''),
    delivery: String(one.deliveryStatus || one.sendStatus || one.status || '')
  };
}
function noteOf(code, raw) {
  if (code === 'need_auth') return 'dws 未登录：在终端跑 dws auth login 后重试';
  if (code === 'no_enterprise') {
    return 'dws 被企业安全策略拒绝（ENTERPRISE_NOT_AUTHORIZED）：桥内必须用 QoderWork shim（~/.qoderwork/bin/dws）；'
      + '若环境里设了 DWS_BIN/OW_DWS_BIN 指向 ~/.qoder/bin/dws 请去掉，或走 DWS 信任通道申请把桥执行上下文加白';
  }
  return raw || 'dws 发送失败';
}
function audit(ST, item, text, r) {
  try {
    return !!ST.recordSend({
      id: item.id, fp: item.fp, channel: item.channel, convId: item.convId, convName: item.convName,
      text: text, ok: !!r.ok, code: r.code || '', messageId: r.messageId || '', delivery: r.delivery || '',
      idem: r.idem || '', ms: r.ms || 0, at: Date.now()
    });
  } catch (e) { return false; }
}

/* 发送一条建议到候选对应的钉钉会话。返回：
 *   {ok:true, id, fp, channel, convId, convName, text, chars, messageId, delivery, idem, aiTag, ms, audited, at}
 *   {ok:false, id, code:'disabled'|'not_found'|'unsupported_channel'|'no_text'|'too_long'
 *             |'already_sent'|'busy'|'need_auth'|'no_enterprise'|'send_failed', note}
 * opts: { cfg, text, force, run, store, log }
 */
async function send(root, id, opts) {
  const o = opts || {};
  const cfg = cfgOf(o);
  const ST = o.store || store;
  const log = typeof o.log === 'function' ? o.log : null;
  const fail = function (code, note, extra) { return Object.assign({ ok: false, id: id, code: code, note: note }, extra || {}); };

  if (!cfg.enabled) return fail('disabled', '发送通道已关停（config replyAi.send.enabled=false 或 OW_REPLY_SEND=off）');
  const item = itemOf(root, id);
  if (!item) return fail('not_found', '候选不存在或已过期，请刷新待回复清单');
  if (item.channel !== 'dingtalk') {
    return fail('unsupported_channel', '微信没有可用的发送通道：请一键复制后在微信里粘贴发送', { channel: item.channel });
  }

  let body = normText(o.text, cfg.maxChars);
  if (body.err === 'too_long') return fail('too_long', '正文 ' + body.text.length + ' 字，超过上限 ' + cfg.maxChars + ' 字，请删减后再发');
  if (!body.text) {
    /* 页面没带正文（例如刷新后直接点发送）：回草稿库取该会话最近一条，取不到就让人先生成 */
    const draft = ST.latestForFp ? ST.latestForFp(item.fp) : null;
    if (!draft || !draft.text) return fail('no_text', '没有可发送的正文：请先展开生成建议');
    body = normText(draft.text, cfg.maxChars);
    if (!body.text) return fail('no_text', '草稿正文不可用：请重新生成建议');
    if (body.err === 'too_long') return fail('too_long', '草稿正文超过上限 ' + cfg.maxChars + ' 字');
  }

  /* 重复挡轮：同一会话指纹已成功发过就不再发。对话一推进 fp 就变，挡轮自然解除。 */
  if (!o.force && ST.lastOkSendForFp) {
    const prev = ST.lastOkSendForFp(item.fp);
    if (prev) {
      return fail('already_sent', '这条会话已按当前内容发过（' + new Date(prev.at).toLocaleString('zh-CN') + '）；对方有新消息后可再发',
        { at: prev.at, messageId: prev.messageId, force: true });
    }
  }
  if (inflight.has(id)) return fail('busy', '这条正在发送中，请不要重复点击');

  /* @指定成员（2026-10-19）：正文末尾补 <@id> 占位符 + --at-open-dingtalk-ids（shim 要求两者同时给）。
   * 占位符不算正文字数（上限管的是人话部分）；审计存的是最终 argv 里的完整正文（含占位符）。 */
  const atList = atOf(o.at);
  let outText = body.text;
  if (atList.length) {
    outText = body.text + '\n' + atList.map(x => '<@' + x.dtId + '>').join('');
  }

  const idem = idemOf(item.fp, outText);
  const args = ['chat', 'message', 'send', '--group', item.convId, '--text', outText,
    cfg.aiTag === false ? '--ai-tag=false' : '--ai-tag=true', '-y', '--format', 'json'];
  if (atList.length) args.push('--at-open-dingtalk-ids', atList.map(x => x.dtId).join(','));
  const run = o.run || function (a, ms) { return dtCli.dws(a, ms); };
  const t0 = Date.now();

  const task = (async function () {
    let res;
    try {
      res = await run(args, cfg.timeoutMs);
    } catch (e) {
      res = { ok: false, code: 'dws_exit', message: String((e && e.message) || e).split('\n')[0] };
    }
    const ms = Math.max(0, Date.now() - t0);
    /* shim 的业务失败是 {success:false, errorCode, errorMsg}，fetch_dingtalk.dws 会当成功回传 */
    const biz = !!(res && res.ok && res.json && res.json.success === false);
    if (!res || !res.ok || biz) {
      const e = dtErrOf(res);
      const code = e.code === 'dws-error' ? 'send_failed' : e.code;
      const audited = audit(ST, item, outText, { ok: false, code: code, idem: idem, ms: ms });
      if (log) log('reply.send fail ' + code + ' id=' + id + ' ms=' + ms + ' chars=' + body.text.length);
      return fail(code, noteOf(e.code, e.note), { ms: ms, convName: item.convName, audited: audited, raw: e.raw });
    }
    const got = pickResult(res.json);
    const at = Date.now();
    const audited = audit(ST, item, outText, { ok: true, messageId: got.messageId, delivery: got.delivery, idem: idem, ms: ms });
    /* 状态位落候选清单：页面据此显示「已发送」并禁用按钮（fp 变化即自动失效） */
    replyIndex.setState(root, id, { sentAt: at });
    if (log) log('reply.send ok id=' + id + ' hash=' + replyIndex.sha(outText, 12) + ' len=' + body.text.length
      + (atList.length ? ' at=' + atList.length : '') + ' ms=' + ms + (got.messageId ? ' msgId=1' : ' msgId=0') + (audited ? '' : ' audit=0'));
    return {
      ok: true, id: id, fp: item.fp, channel: 'dingtalk', convId: item.convId, convName: item.convName,
      text: outText, chars: body.text.length, ats: atList, messageId: got.messageId, delivery: got.delivery,
      idem: idem, aiTag: cfg.aiTag !== false, ms: ms, audited: audited, at: at
    };
  })();

  inflight.set(id, task);
  try {
    return await task;
  } finally {
    inflight.delete(id);
  }
}

/* 供页面与 /freshness 显示：通道开不开、AI 角标留不留、dws 定位到哪个二进制、发过几条。
 * binKind 用来一眼看出会不会撞 esa 策略：qoderwork=shim（桥内可用）、qoder=新版（桥内被拒）。 */
function state(root, opts) {
  const cfg = cfgOf(opts);
  const bin = String((dtCli.findDwsBin && dtCli.findDwsBin()) || 'dws');
  const binKind = /\.qoderwork[\/\\]bin/.test(bin) ? 'qoderwork' : (/\.qoder[\/\\]bin/.test(bin) ? 'qoder' : 'other');
  const ST = (opts || {}).store || store;
  const s = ST.sendStats ? ST.sendStats() : { ok: 0, failed: 0 };
  return {
    enabled: !!cfg.enabled, aiTag: cfg.aiTag !== false, maxChars: cfg.maxChars,
    dws: bin.replace(/^.*[\/\\]/, ''), binKind: binKind, sends: s.ok || 0, sendsFailed: s.failed || 0
  };
}
function reset() { inflight.clear(); }

module.exports = { send, state, reset, cfgOf, normText, idemOf, atOf, pickResult, noteOf, DEF };
