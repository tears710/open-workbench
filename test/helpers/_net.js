'use strict';
/* 测试共用：向内核要一个空闲回环端口，避免并发用例的随机端口段互相抢占用。 */
const net = require('node:net');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

module.exports = { freePort };
