#!/usr/bin/env node
'use strict';
/*
 * 本地读取 AI 建议草稿库（OW_HOME/reply-suggest.db，0600，仓库外）
 *
 *   node scripts/replyhist.js                      最近 20 条（元数据 + 正文首行）
 *   node scripts/replyhist.js --limit 50           条数上限（≤500）
 *   node scripts/replyhist.js --json               全字段 JSON（含完整正文，供脚本/智能体消费）
 *   node scripts/replyhist.js --show <sid>         单条全文
 *   node scripts/replyhist.js --channel wechat     渠道过滤（wechat | dingtalk）
 *   node scripts/replyhist.js --fp <fp>            按会话指纹过滤
 *   node scripts/replyhist.js --stats              库统计（行数 / 会话数 / 被复制数 / 文件与大小）
 *
 * 只读打开（readOnly），不写不锁；库不存在时给出提示而非报错堆栈。
 * 库内只有建议草稿与元数据，没有对话正文——正文从不出本机解密库与内存。
 */
const store = require('./lib/reply/store');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? (process.argv[i + 1] || '') : null;
}
function has(name) { return process.argv.indexOf('--' + name) >= 0; }
function fmtAt(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function line(r) {
  const first = String(r.text || '').split('\n')[0].slice(0, 60);
  return fmtAt(r.at) + '  ' + (r.channel || '').padEnd(8) + (r.needReply ? '需回' : '免回')
    + '  ' + (r.convName || r.convId || '').slice(0, 22).padEnd(24)
    + '  ' + (r.tone || '-') + '  ' + String(r.text || '').length + '字  ' + (r.copiedAt ? '已复制' : '      ')
    + '  ' + first + (r.sid ? '  [' + r.sid + ']' : '');
}

const st = store.stats();
if (!require('fs').existsSync(st.file)) {
  console.log('草稿库尚不存在：' + st.file + '\n（在消息中心展开过「✦ AI 建议回复」后自动生成）');
  process.exit(0);
}
if (has('stats')) {
  console.log(JSON.stringify(st, null, 2));
  process.exit(0);
}
const show = arg('show');
if (show) {
  const hit = store.list({ limit: 500 }).rows.filter(r => r.sid === show || r.id === show)[0];
  if (!hit) { console.log('找不到 sid/id = ' + show); process.exit(1); }
  console.log(JSON.stringify(hit, null, 2));
  process.exit(0);
}
const q = { limit: arg('limit') || 20, offset: arg('offset') || 0, channel: arg('channel'), fp: arg('fp') };
const r = store.list(q);
if (has('json')) {
  console.log(JSON.stringify(Object.assign({ ok: true }, r, { stats: st }), null, 1));
  process.exit(0);
}
console.log('# ' + st.file + ' · ' + r.total + ' 条草稿（显示 ' + r.rows.length + ' 条）· 被复制 ' + st.copied + ' 条');
for (const row of r.rows) console.log(line(row));
