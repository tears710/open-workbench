'use strict';
/* 人设与个人上下文（scripts/lib/persona.js）：存储（OW_HOME 临时目录）· 选取纯函数 · 上下文组装 · config 清洗 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-persona-'));
process.env.OW_HOME = TMP;
delete process.env.OW_CONTEXT;

const persona = require('../../scripts/lib/persona');
const config = require('../../scripts/lib/config');

test('人设三文件存储：写读清单、0600、未知 id 与超限拒写', function () {
  const l0 = persona.list();
  assert.strictEqual(l0.length, 3);
  assert.ok(l0.every(f => !f.exists), '初始应全未配置');
  const w = persona.writeDoc('identity', '# 身份\n负责 MaaS 线解决方案架构。');
  assert.ok(w.ok);
  const st = fs.statSync(path.join(TMP, 'persona', 'identity.md'));
  assert.strictEqual(st.mode & 0o777, 0o600, '人设文件必须 0600');
  const r = persona.readDoc('identity');
  assert.strictEqual(r.text, '# 身份\n负责 MaaS 线解决方案架构。');
  assert.strictEqual(persona.list().filter(f => f.exists).length, 1);
  assert.ok(!persona.writeDoc('nope', 'x').ok, '未知 id 应拒');
  assert.ok(!persona.writeDoc('identity', 'x'.repeat(persona.TEXT_MAX + 1)).ok, '超限应拒');
  assert.ok(!persona.writeDoc('identity', 42).ok, '非字符串应拒');
});

test('选取纯函数：中文整串/二元组与拉丁词命中并按分排序', function () {
  const entries = [
    { scope: 'user', file: 'a.md', name: '鲲鹏工具链', desc: 'kunpeng-ecid MCP 与导出包', body: '导出 zip 在 FY26/kunpeng-export/ 下' },
    { scope: 'project', file: 'b.md', name: '日报数据', desc: '上游逐日改键名', body: 'refresh 报未映射键即补别名' }
  ];
  const hits = persona.selectEntries(entries, '鲲鹏 导出包在哪里', 2);
  assert.strictEqual(hits.length, 1, '只有一条相关');
  assert.strictEqual(hits[0].file, 'a.md');
  assert.ok(hits[0].score > 0);
  assert.ok(hits[0].excerpt.includes('kunpeng-export'), '摘录应落在命中词附近');
  assert.strictEqual(persona.selectEntries(entries, '完全无关查询 zzz', 2).length, 0);
  assert.strictEqual(persona.selectEntries(entries, '鲲鹏', 0).length, 0, '上限 0 即不选');
});

test('contextSync：人设层注入全文与可信头；OW_CONTEXT=off 恒空串', function () {
  const on = persona.contextSync('鲲鹏', { memory: false });
  assert.ok(on.includes('个人上下文'), '应有可信头部');
  assert.ok(on.includes('identity.md'));
  assert.ok(on.includes('MaaS 线'));
  process.env.OW_CONTEXT = 'off';
  assert.strictEqual(persona.contextSync('鲲鹏'), '');
  delete process.env.OW_CONTEXT;
});

test('config context 段 sanitize：布尔照收、上限夹紧、非法忽略', function () {
  const o = config.sanitize({ context: { persona: false, kb: true, maxMemory: 99, maxChars: 'abc', maxKb: 3 } });
  assert.deepStrictEqual(o.context, { persona: false, kb: true, maxMemory: 10, maxKb: 3 });
  assert.strictEqual(config.sanitize({ context: { persona: 'yes' } }).context, undefined, '非布尔不收');
});

test('preview：空查询不报错，命中清单含 persona 层', async function () {
  const p = await persona.preview('');
  assert.ok(p.ok);
  assert.strictEqual(p.chars, p.text.length);
  const p2 = await persona.preview('鲲鹏');
  assert.ok(p2.sources.some(s => s.layer === 'persona'));
  assert.ok(p2.cfg && typeof p2.cfg.maxChars === 'number');
});
