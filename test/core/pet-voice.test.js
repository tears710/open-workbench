'use strict';
/* 小橙语音通道（scripts/lib/pet/voice.js）契约测试：
 * 百炼 ASR/TTS 以 stub fetch 替换（绝不真调云）；key/env/开关/上限守卫逐条验。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const config = require('../../scripts/lib/config');
const pet = require('../../scripts/lib/pet');
const voice = require('../../scripts/lib/pet/voice');

function useHome(t, env) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-voice-'));
  const prev = { OW_HOME: process.env.OW_HOME, KEY: process.env.OW_LLM_API_KEY, OFF: process.env.OW_PET_VOICE, BL: process.env.BAILIAN_CONFIG_FILE };
  process.env.OW_HOME = home;
  process.env.OW_LLM_API_KEY = 'sk-test-key';
  delete process.env.OW_PET_VOICE;
  /* 屏蔽真机 ~/.bailian/config.json 的 key 兜底，否则「未配置 key」用例被穿透 */
  process.env.BAILIAN_CONFIG_FILE = path.join(home, 'no-bailian.json');
  if (env) for (const k of Object.keys(env)) process.env[k] = env[k];
  t.after(() => {
    if (prev.OW_HOME === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev.OW_HOME;
    if (prev.KEY === undefined) delete process.env.OW_LLM_API_KEY; else process.env.OW_LLM_API_KEY = prev.KEY;
    if (prev.OFF === undefined) delete process.env.OW_PET_VOICE; else process.env.OW_PET_VOICE = prev.OFF;
    if (prev.BL === undefined) delete process.env.BAILIAN_CONFIG_FILE; else process.env.BAILIAN_CONFIG_FILE = prev.BL;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}
/* 假 req：把 buffer 塞成流 */
function reqOf(buf) {
  const p = new PassThrough();
  p.headers = { 'content-length': String(buf.length) };
  p.end(buf);
  return p;
}
function uOf(q) { return new URL('http://x/pet/voice/asr' + (q || '')); }
const WAV_1S = Buffer.concat([Buffer.from('RIFF....WAVEfmt '), Buffer.alloc(16000 * 2, 7)]);

test('voice.status：key 链就绪、OW_PET_VOICE=off 关停、enabled=false 关停', (t) => {
  useHome(t);
  const on = voice.status();
  assert.equal(on.enabled, true);
  assert.equal(on.keyReady, true, 'OW_LLM_API_KEY 兜底');
  assert.equal(on.asrModel, 'qwen3-asr-flash');
  assert.equal(on.ttsModel, 'qwen3-tts-flash');
  assert.match(on.privacy, /百炼/);
  assert.match(on.privacy, /本机 QoderCLI/);

  process.env.OW_PET_VOICE = 'off';
  assert.equal(voice.status().enabled, false);
  assert.equal(voice.status().envOff, true);
  delete process.env.OW_PET_VOICE;

  config.save({ pet: { voice: { enabled: false } } });
  assert.equal(voice.status().enabled, false);
  config.save({ pet: { voice: { enabled: true } } });
  assert.equal(voice.status().enabled, true);
});

test('voice.tts：正常路径两次 fetch（合成+下载），base64 可还原；守卫逐条', async (t) => {
  useHome(t);
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opt) => {
    const u = String(url);
    calls.push(u.slice(0, 80));
    if (/multimodal-generation/.test(u)) {
      const body = JSON.parse(opt.body);
      assert.equal(body.model, 'qwen3-tts-flash');
      assert.equal(body.input.voice, 'Cherry');
      assert.ok(body.input.text.length <= 600);
      return { ok: true, json: async () => ({ output: { audio: { url: 'https://oss.example.com/a.wav' } } }) };
    }
    assert.match(u, /oss\.example\.com/, '第二跳下载音频');
    return { ok: true, arrayBuffer: async () => Uint8Array.from('RIFF-fake-wav-audio', c => c.charCodeAt(0)).buffer };
  };
  try {
    const r = await voice.tts({ text: '你好，我是小橙。' });
    assert.equal(r.code, 200);
    assert.equal(r.obj.ok, true);
    assert.equal(r.obj.format, 'wav');
    assert.equal(Buffer.from(r.obj.audio, 'base64').toString(), 'RIFF-fake-wav-audio');
    assert.equal(calls.length, 2);

    const off = await voice.tts({ text: 'x' });
    assert.equal(off.code, 200, 'enabled 默认开');
    const empty = await voice.tts({ text: '   ' });
    assert.equal(empty.code, 400);
    const v = await voice.tts({ text: 'x'.repeat(700) });
    assert.equal(v.code, 200, '超长文本在服务端截断到 600 而不报错');
  } finally { global.fetch = realFetch; }
});

test('voice.tts：上游失败给脱敏 502；未配置 key 给 400', async (t) => {
  const home = useHome(t);
  const prev = process.env.OW_LLM_API_KEY;
  delete process.env.OW_LLM_API_KEY;
  delete process.env.DASHSCOPE_API_KEY;
  /* 临时 OW_HOME 里没有 bl 配置 ⇒ keyOf 为空 */
  const noKey = await voice.tts({ text: '你好' });
  assert.equal(noKey.code, 400);
  assert.match(noKey.obj.note, /百炼 API key/);
  if (prev === undefined) delete process.env.OW_LLM_API_KEY; else process.env.OW_LLM_API_KEY = prev;

  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
  try {
    const r = await voice.tts({ text: '你好' });
    assert.equal(r.code, 502);
    assert.match(r.obj.note, /HTTP 401/);
    assert.ok(r.obj.note.indexOf('sk-test') < 0, '错误不泄漏 key');
  } finally { global.fetch = realFetch; }
});

test('voice.asrUpload：raw 字节走 chat/completions，文本回 choices[0]；守卫逐条', async (t) => {
  useHome(t);
  const out = [];
  const send = (code, obj) => out.push({ code, obj });
  const realFetch = global.fetch;
  let seenBody = null;
  global.fetch = async (url, opt) => {
    assert.match(String(url), /compatible-mode\/v1\/chat\/completions/);
    seenBody = JSON.parse(opt.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: ' 帮我总结今天的工作 ' } }] }) };
  };
  try {
    const r1 = await voice.asrUpload(reqOf(WAV_1S), uOf('?format=wav'), send);
    assert.equal(r1, true, '路由接管');
    assert.equal(out[0].code, 200);
    assert.equal(out[0].obj.text, '帮我总结今天的工作', '文本清洗首尾空白');
    assert.equal(seenBody.model, 'qwen3-asr-flash');
    assert.match(seenBody.messages[0].content[0].input_audio.data, /^data:audio\/wav;base64,/);
    assert.ok(seenBody.messages[0].content[0].input_audio.data.length > 100);

    /* 太短拒绝 */
    await voice.asrUpload(reqOf(Buffer.alloc(10)), uOf(''), send);
    assert.equal(out[1].code, 400);
    /* 超限拒绝 */
    const big = Buffer.alloc(voice.MAX_AUDIO_BYTES + 1024, 1);
    await voice.asrUpload(reqOf(big), uOf(''), send);
    assert.equal(out[2].code, 413);
    /* 关停拒绝 */
    process.env.OW_PET_VOICE = 'off';
    await voice.asrUpload(reqOf(WAV_1S), uOf(''), send);
    assert.equal(out[3].code, 403);
    delete process.env.OW_PET_VOICE;
    /* 未配置 key 拒绝 */
    const prev = process.env.OW_LLM_API_KEY;
    delete process.env.OW_LLM_API_KEY;
    await voice.asrUpload(reqOf(WAV_1S), uOf(''), send);
    assert.equal(out[4].code, 400);
    assert.match(out[4].obj.note, /百炼 API key/);
    if (prev === undefined) delete process.env.OW_LLM_API_KEY; else process.env.OW_LLM_API_KEY = prev;
  } finally { global.fetch = realFetch; }
});

test('config.sanitize：voice 段白名单（模型枚举/音色正则/布尔）', (t) => {
  useHome(t);
  const out = config.sanitize({ pet: { voice: {
    enabled: false, autoTts: false,
    asrModel: 'evil-model', ttsModel: 'qwen-tts-latest',
    ttsVoice: '  longanhuan_v3.1  '
  } } });
  const v = out.pet.voice;
  assert.equal(v.enabled, false);
  assert.equal(v.autoTts, false);
  assert.equal(v.asrModel, undefined, '未知名拒绝');
  assert.equal(v.ttsModel, 'qwen-tts-latest', '白名单模型放行');
  assert.equal(v.ttsVoice, 'longanhuan_v3.1');
  const bad = config.sanitize({ pet: { voice: { ttsVoice: 'a; rm -rf' } } });
  assert.ok(!bad.pet || !bad.pet.voice, '非法音色整段不出');
});

test('pet.saveConfig：voice 补丁透传 sanitize 白名单，configView 回读', (t) => {
  useHome(t);
  const svc = pet.create({ cfg: () => config.load(), save: (p) => config.save(p) });
  const r1 = svc.saveConfig({ voice: { enabled: false, autoTts: false, ttsVoice: ' Ethan_v2 ', asrModel: 'evil-model' } });
  assert.equal(r1.ok, true);
  assert.equal(r1.cfg.voice.enabled, false);
  assert.equal(r1.cfg.voice.autoTts, false);
  assert.equal(r1.cfg.voice.ttsVoice, 'Ethan_v2', '音色 trim 后放行');
  assert.equal(r1.cfg.voice.asrModel, 'qwen3-asr-flash', '未知名不落库，configView 回默认');
  const r2 = svc.saveConfig({ voice: { ttsVoice: 'a; rm -rf' } });
  assert.equal(r2.ok, true);
  assert.equal(r2.cfg.voice.ttsVoice, 'Ethan_v2', '非法音色被丢弃，保持现值');
});
