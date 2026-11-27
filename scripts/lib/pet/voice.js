/* ============================================================
 * Open Workbench · 小橙语音通道（百炼 ASR/TTS）
 * 边界（2026-10-24 用户拍板，与判定层同级的显式出机项）：
 *   ① 回答生成永远在本机 QoderCLI；这里只做「语音 ⇄ 文本」转换，不碰回答内容；
 *   ② 录音音频与待朗读文本经百炼（dashscope.aliyuncs.com）出本机；
 *      OW_PET_VOICE=off 或 config.pet.voice.enabled=false 整体关停；
 *   ③ key 复用既有链：OW_LLM_API_KEY / DASHSCOPE_API_KEY → credctl llm-api-key → bl 配置
 *      （~/.bailian/config.json，bl 子进程同源）；全程不打印、不进日志，错误只回脱敏 note。
 * API（2026-10-24 实测）：
 *   ASR qwen3-asr-flash —— OpenAI 兼容 chat/completions；input_audio base64 Data URI
 *     （wav/mp3/aac，≤10MB / 5 分钟，任意采样率）；文本在 choices[0].message.content。
 *   TTS qwen3-tts-flash —— multimodal-generation；input{text≤600字, voice, language_type}；
 *     回 output.audio.url（24h 有效 OSS wav，24kHz/16bit/单声道），本模块代取后转 base64 回页。
 * ============================================================ */
'use strict';
const config = require('../config');

const ASR_BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const TTS_BASE = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';
const FORMATS = ['wav', 'mp3', 'aac'];
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;   /* 页面录 16k 单声道 wav（≈32KB/s），30s ≈ 1MB，4MB 上限兜底 */
const MAX_TTS_BYTES = 6 * 1024 * 1024;     /* TTS 成品 wav 兜底 */
const ASR_TIMEOUT = 20000;
const TTS_TIMEOUT = 25000;
const VOICE_RE = /^[\w.-]{1,40}$/;

function cfgOf() {
  const v = ((config.load().pet || {}).voice) || {};
  return {
    enabled: v.enabled !== false,
    autoTts: v.autoTts !== false,
    asrModel: v.asrModel || 'qwen3-asr-flash',
    ttsModel: v.ttsModel || 'qwen3-tts-flash',
    ttsVoice: v.ttsVoice || 'Cherry'
  };
}
function envOff() { return String(process.env.OW_PET_VOICE || '').toLowerCase() === 'off'; }
function bailianKey() {
  const fs = require('fs'), os = require('os'), path = require('path');
  const fp = process.env.BAILIAN_CONFIG_FILE || path.join(os.homedir(), '.bailian', 'config.json');
  let doc; try { doc = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return ''; }
  if (typeof doc.api_key === 'string' && doc.api_key.trim()) return doc.api_key.trim();
  const ps = doc.profiles;
  if (ps && typeof ps === 'object' && !Array.isArray(ps)) {
    for (const k of Object.keys(ps)) {
      const p = ps[k];
      if (p && typeof p.api_key === 'string' && p.api_key.trim()) return p.api_key.trim();
    }
  }
  return '';
}
function keyOf() {
  if (process.env.OW_LLM_API_KEY) return process.env.OW_LLM_API_KEY;
  if (process.env.DASHSCOPE_API_KEY) return process.env.DASHSCOPE_API_KEY;
  try {
    const ai = require('../ai');
    const k = ai.dashscopeKey({});
    if (k) return k;
  } catch (e) { /* credctl 缺失走 bl 兜底 */ }
  return bailianKey();
}
function status() {
  const c = cfgOf();
  return {
    enabled: c.enabled && !envOff(),
    envOff: envOff(),
    keyReady: !!keyOf(),
    autoTts: c.autoTts,
    asrModel: c.asrModel, ttsModel: c.ttsModel, ttsVoice: c.ttsVoice,
    maxSecs: 30, privacy: '语音识别与朗读经百炼（出本机）；回答生成仍只在本机 QoderCLI'
  };
}
function readRaw(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0, done = false;
    const chunks = [];
    function fail(e) { if (done) return; done = true; reject(e); try { req.destroy(); } catch (x) { /* 已断 */ } }
    req.on('data', function (c) {
      if (done) return;
      size += c.length;
      if (size > limit) return fail(Object.assign(new Error('录音超过 ' + Math.round(limit / 1024 / 1024) + 'MB'), { status: 413 }));
      chunks.push(c);
    });
    req.on('end', function () { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', fail);
  });
}
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/\0/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/* ---------------- ASR：原始音频字节 → 文本（桥在 JSON 解析前分流到这里） ---------------- */
async function asrUpload(req, u, send) {
  const c = cfgOf();
  if (!c.enabled || envOff()) { send(403, { ok: false, note: '小橙语音已关停（设置页或 OW_PET_VOICE=off）' }); return true; }
  const key = keyOf();
  if (!key) { send(400, { ok: false, note: '未配置百炼 API key（OW_LLM_API_KEY / DASHSCOPE_API_KEY / bl 登录）' }); return true; }
  const format = FORMATS.indexOf(String(u.searchParams.get('format') || 'wav')) >= 0 ? String(u.searchParams.get('format')) : 'wav';
  let buf;
  try { buf = await readRaw(req, MAX_AUDIO_BYTES); } catch (e) {
    send((e && e.status) === 413 ? 413 : 400, { ok: false, note: (e && e.message) || '录音读取失败' });
    return true;
  }
  if (!buf || buf.length < 800) { send(400, { ok: false, note: '录音太短或为空' }); return true; }
  const t0 = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, ASR_TIMEOUT);
    const res = await fetch(ASR_BASE + '/chat/completions', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: c.asrModel,
        messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'data:audio/' + (format === 'aac' ? 'aac' : (format === 'mp3' ? 'mpeg' : 'wav')) + ';base64,' + buf.toString('base64') } }] }],
        stream: false
      })
    });
    clearTimeout(timer);
    if (!res.ok) { send(502, { ok: false, note: '百炼 ASR HTTP ' + res.status }); return true; }
    const j = await res.json();
    const text = cleanText((((j.choices || [])[0] || {}).message || {}).content, 800);
    send(200, { ok: true, text: text, ms: Date.now() - t0 });
  } catch (e) {
    send(502, { ok: false, note: '语音识别失败：' + String((e && e.message) || e).split('\n')[0].slice(0, 160) });
  }
  return true;
}

/* ---------------- TTS：文本 → wav（base64） ---------------- */
async function tts(body) {
  const c = cfgOf();
  if (!c.enabled || envOff()) return { code: 403, obj: { ok: false, note: '小橙语音已关停（设置页或 OW_PET_VOICE=off）' } };
  const key = keyOf();
  if (!key) return { code: 400, obj: { ok: false, note: '未配置百炼 API key（OW_LLM_API_KEY / DASHSCOPE_API_KEY / bl 登录）' } };
  const text = cleanText(body && body.text, 600);
  if (!text) return { code: 400, obj: { ok: false, note: '朗读内容为空' } };
  const voice = (body && typeof body.voice === 'string' && VOICE_RE.test(body.voice)) ? body.voice : c.ttsVoice;
  const t0 = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, TTS_TIMEOUT);
    const res = await fetch(TTS_BASE, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ model: c.ttsModel, input: { text: text, voice: voice, language_type: 'Auto' } })
    });
    if (!res.ok) { clearTimeout(timer); return { code: 502, obj: { ok: false, note: '百炼 TTS HTTP ' + res.status } }; }
    const j = await res.json();
    const url = j.output && j.output.audio && j.output.audio.url;
    if (!url) { clearTimeout(timer); return { code: 502, obj: { ok: false, note: '百炼 TTS 未返回音频：' + String(j.code || j.message || '').slice(0, 120) } }; }
    const dl = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!dl.ok) return { code: 502, obj: { ok: false, note: '音频下载 HTTP ' + dl.status } };
    const buf = Buffer.from(await dl.arrayBuffer());
    if (!buf.length || buf.length > MAX_TTS_BYTES) return { code: 502, obj: { ok: false, note: '音频大小异常' } };
    return { code: 200, obj: { ok: true, audio: buf.toString('base64'), format: 'wav', chars: text.length, ms: Date.now() - t0 } };
  } catch (e) {
    return { code: 502, obj: { ok: false, note: '语音合成失败：' + String((e && e.message) || e).split('\n')[0].slice(0, 160) } };
  }
}

module.exports = { cfgOf, envOff, keyOf, status, asrUpload, tts, cleanText, FORMATS, MAX_AUDIO_BYTES };
