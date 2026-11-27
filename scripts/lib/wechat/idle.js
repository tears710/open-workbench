'use strict';
/*
 * 用户空闲时长（macOS）：自动回复抢焦点发送前，先看人是不是正在用电脑。
 * HIDIdleTime 来自 IOHIDSystem（纳秒），不受前台应用影响；读不到返回 null，由调用方决定放行。
 */
const { execFileSync } = require('child_process');

function parseIdle(text) {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(String(text == null ? '' : text));
  if (!m) return null;
  const ns = Number(m[1]);
  return isFinite(ns) ? Math.floor(ns / 1e6) : null;
}

function idleMs(opts) {
  const o = opts || {};
  const run = o.execSync || execFileSync;
  try {
    const out = run('ioreg', ['-c', 'IOHIDSystem', '-r', '-d', '1'],
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    return parseIdle(out);
  } catch (e) { return null; }
}

/* 前台应用名：HID 空闲只说明人在动键鼠，分不清是在微信里打字还是在别的应用里干活。
 * 自动发送只在本人正待在微信里时才让路，别的地方再忙也不该把回复拖到过期。 */
function frontApp(opts) {
  const o = opts || {};
  const run = o.execSync || execFileSync;
  try {
    const out = run('osascript', ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true'],
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    return String(out == null ? '' : out).trim();
  } catch (e) { return ''; }
}

module.exports = { idleMs, parseIdle, frontApp };
