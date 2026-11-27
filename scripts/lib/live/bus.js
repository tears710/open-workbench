'use strict';
/*
 * Open Workbench · 进程内事件总线 → SSE 扇出（T2.2）
 *
 * 桥内单一 bus：evhost 的 im-event / host-status 经 emit() 进来，
 * GET /events 订阅者（本机页面 EventSource）经 sse() 拿到实时帧。
 * 词汇表：im-event（有新钉钉事件，仅元数据不含消息正文）/ host-status（事件宿主状态迁移）。
 * 响应帧：event: <type>\ndata: <json>\n\n；空闲期每 ~25s 写一行 `: ping` 心跳防代理断流。
 */
const { EventEmitter } = require('events');

function create() {
  const ee = new EventEmitter();
  /* SSE 订阅者 = 打开的页面数，默认 10 上限不够 */
  ee.setMaxListeners(64);

  function emit(type, data) {
    ee.emit('ev', { type: String(type || 'event'), at: new Date().toISOString(), data: data == null ? {} : data });
  }
  function subscribe(fn) {
    ee.on('ev', fn);
    return function unsubscribe() { ee.removeListener('ev', fn); };
  }
  function subscriberCount() { return ee.listenerCount('ev'); }

  /* 把订阅者接到一个 SSE 响应上：首帧 hello → 实时帧 → 心跳；返回清理函数（断开时调用） */
  function sse(res, opts) {
    const o = opts || {};
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    }, o.headers || {}));
    const send = (event, data) => res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    send('hello', o.hello || {});
    const unsubscribe = subscribe(e => {
      try { send(e.type, e.data); } catch (err) { /* 单帧失败不断流，等 close 清理 */ }
    });
    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (err) { /* 同上 */ }
    }, o.pingMs || 25000);
    if (typeof ping.unref === 'function') ping.unref();
    return function detach() { clearInterval(ping); unsubscribe(); };
  }

  return { emit, subscribe, subscriberCount, sse };
}

module.exports = { create };
