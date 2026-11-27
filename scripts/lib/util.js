'use strict';
/*
 * Open Workbench · 刷新链路共用工具（refresh.js / 桥触发场景，零依赖）
 *
 * atomicWrite：tmp 带 pid 后缀——两个刷新进程并发写同一快照时互不覆盖对方的半成品。
 * 刷新锁：data/.refresh.lock 记录持有者 pid；带存活检测，持有进程已死则自动接管，
 * 避免崩溃残留锁文件导致后续刷新永久跳过。
 */
const fs = require('fs');

function atomicWrite(fp, content) {
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}

function lockInfo(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/* 非阻塞获取：他人持有且存活 → {ok:false,holder}；无锁 / 死进程残留 / 本进程已持有 → 获取并覆写 */
function acquireLock(fp) {
  const cur = lockInfo(fp);
  if (cur && Number(cur.pid) !== process.pid && pidAlive(Number(cur.pid))) {
    return { ok: false, holder: cur };
  }
  fs.writeFileSync(fp, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  return { ok: true };
}

/* 只释放自己持有的锁（异常场景下不误删他人的） */
function releaseLock(fp) {
  try {
    const cur = lockInfo(fp);
    if (!cur || Number(cur.pid) === process.pid) fs.unlinkSync(fp);
  } catch (e) { /* 忽略 */ }
}

/* 刷新锁卡死判定（logaudit 与 P2 看门狗共用口径）：持有者仍存活且持有超 2 小时 = 卡死 */
function lockStuckInfo(lockFp, now) {
  let lock = null;
  try { lock = JSON.parse(fs.readFileSync(lockFp, 'utf8')); } catch (e) { return { present: false }; }
  if (!lock) return { present: false };
  const pid = Number(lock.pid) || null;
  const alive = pid ? pidAlive(pid) : false;
  const started = Date.parse(lock.startedAt);
  const ageSec = isFinite(started) ? Math.max(0, Math.round((now - started) / 1000)) : null;
  return {
    present: true, pid: pid, alive: alive, startedAt: lock.startedAt || null, ageSec: ageSec,
    stuck: !!(alive && ageSec != null && ageSec > 2 * 3600)
  };
}

module.exports = { atomicWrite, acquireLock, releaseLock, pidAlive, lockStuckInfo };
