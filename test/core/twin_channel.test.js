'use strict';
/* 数字分身 · 钉钉渠道适配
 *
 * 锁定：回调验签（企业应用机器人 HMAC + 1h 容差）、载荷解析、发送护栏
 * （AI 角标 --ai-tag=true、单飞、指纹去重、日志只含 hash 与长度）。
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

const dt = require('../../scripts/lib/twin/channel/dingtalk');

const SECRET = 'unit-secret';
function sign(ts, secret) {
  return crypto.createHmac('sha256', secret || SECRET).update(ts + '\n' + (secret || SECRET)).digest('base64');
}

test('验签：正确签名通过；过期/错签/缺密钥拒绝', function () {
  const ts = 1700000000000;
  assert.deepEqual(dt.verifySign({ timestamp: ts, sign: sign(ts) }, { appSecret: SECRET, now: ts + 60000 }), { ok: true });
  assert.equal(dt.verifySign({ timestamp: ts, sign: sign(ts) }, { appSecret: SECRET, now: ts + 2 * 3600000 }).code, 'expired');
  assert.equal(dt.verifySign({ timestamp: ts, sign: 'bad' }, { appSecret: SECRET, now: ts }).code, 'bad_sign');
  assert.equal(dt.verifySign({ timestamp: ts, sign: sign(ts) }, { appSecret: '', now: ts }).code, 'not_configured');
  assert.equal(dt.verifySign({ timestamp: 'x', sign: 'y' }, { appSecret: SECRET, now: ts }).code, 'bad_request');
});

test('载荷解析：@ 前缀剥离、atMe 判定、字段兜底', function () {
  const m = dt.parseCallback({
    msgId: 'm1', conversationId: 'c1', conversationTitle: '内部群',
    text: { content: '@售前分身 这个方案怎么落地' }, createAt: 1700000000000
  });
  assert.equal(m.msgId, 'm1');
  assert.equal(m.convId, 'c1');
  assert.equal(m.convName, '内部群');
  assert.equal(m.text, '这个方案怎么落地');
  assert.equal(m.atMe, true);

  const plain = dt.parseCallback({ messageId: 'm2', openConversationId: 'c2', content: '普通消息', atMe: false });
  assert.equal(plain.msgId, 'm2');
  assert.equal(plain.convId, 'c2');
  assert.equal(plain.text, '普通消息');
  assert.equal(plain.atMe, false);
});

test('发送：AI 角标、指纹去重、缺正文拒绝、只回 hash', async function () {
  dt.reset();
  const args = [];
  const res = await dt.send({ convId: 'cid_1', text: '正文 [1]', fp: 'fp1' }, {
    run: async function (a) {
      args.push(a);
      return { ok: true, json: { success: true, result: { openMessageId: 'mid_1', deliveryStatus: 'sent' } } };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.messageId, 'mid_1');
  assert.equal(res.aiTag, true);
  assert.ok(args[0].indexOf('--ai-tag=true') >= 0);
  assert.ok(args[0].indexOf('--group') >= 0);
  assert.ok(res.messageHash && res.messageHash.length === 24);
  assert.ok(!('text' in res), '发送结果不返回正文');

  const again = await dt.send({ convId: 'cid_1', text: '正文 [1]', fp: 'fp1' }, {
    run: async function () { throw new Error('should not run'); }
  });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'already_sent');

  const empty = await dt.send({ convId: 'cid_1', text: '   ' }, { run: async function () { return { ok: true, json: {} }; } });
  assert.equal(empty.code, 'no_text');

  dt.reset();
});

test('发送失败：dws 业务失败按 send_failed 回真因，不伪装成功', async function () {
  dt.reset();
  const biz = await dt.send({ convId: 'cid_2', text: '正文', fp: 'fp2' }, {
    run: async function () { return { ok: true, json: { success: false, errorCode: 'rate_limited', errorMsg: 'too many' } }; }
  });
  assert.equal(biz.ok, false);
  assert.equal(biz.code, 'send_failed');

  const auth = await dt.send({ convId: 'cid_3', text: '正文', fp: 'fp3' }, {
    run: async function () { return { ok: false, code: 'need_auth', message: 'login' }; }
  });
  assert.equal(auth.ok, false);
  assert.equal(auth.code, 'need_auth');
  dt.reset();
});
