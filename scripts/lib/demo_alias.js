#!/usr/bin/env node
/*
 * Open Workbench · 演示模式全站脱敏词典生成 → data/demo_alias.js
 *
 * 为什么要这份产物：每个页面只 <script> 引自己那份快照，core.js 运行时现收词典会因页面而异
 * ——日周报 / 知识库 / 消息中心页快照稀疏，词典缺名，客户名就漏出去了。这里用 data/ 下的
 * 全量快照 + 本体生效图算一份统一词典，各页都引它，演示模式在每一页等价。
 *
 * 收集与归并规则单一来源在 assets/models/demo-model.js（浏览器与本生成器共用，不分叉）。
 * refresh 末尾调用；也可单跑：node scripts/lib/demo_alias.js
 *
 * 产物含真实客户名 → 走 data/ 白名单 gitignore（不入库），并登记 userspace.SNAPSHOT_FILES
 * （切换登录用户时随其他个人快照一起归档 / 清除，不串上一用户的客户名单）。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const OUT_REL = path.join('data', 'demo_alias.js');
const OUT = path.join(ROOT, OUT_REL);
const OW_DEMO = require(path.join(ROOT, 'assets', 'models', 'demo-model.js'));
const MAX_FILE = 8 * 1024 * 1024;

/* data/*.js 都是 `window.__X__ = {…};`，vm 沙箱求值取全局。单文件坏 / 超大就跳过——
 * 与 refresh「各源独立降级」同口径：缺一份快照只是词典少几个名字，不该整份不生成。 */
function loadSnapshots(dir) {
  const d = dir || DATA;
  const win = {};
  const sandbox = { window: win };
  vm.createContext(sandbox);
  let files = [];
  try {
    files = fs.readdirSync(d).filter(f => f.endsWith('.js') && !f.endsWith('.example') && f !== 'demo_alias.js');
  } catch (e) { return win; }
  for (const f of files) {
    const fp = path.join(d, f);
    try {
      if (fs.statSync(fp).size > MAX_FILE) continue;
      vm.runInContext(fs.readFileSync(fp, 'utf8'), sandbox, { timeout: 5000, filename: f });
    } catch (e) { /* 坏快照跳过 */ }
  }
  /* 本体生效图：已做过实体解析，name + aliases 天然是同一实体，比逐快照拼更准 */
  try { win.__ONTOLOGY_EFF__ = JSON.parse(fs.readFileSync(path.join(d, 'ontology_effective.json'), 'utf8')); } catch (e) { /* 未生成则跳过 */ }
  return win;
}

function build(dir) {
  const r = OW_DEMO.collect(loadSnapshots(dir));
  return { generatedAt: new Date().toISOString(), entities: r.entities, projects: r.projects };
}

/* 读现存词典的组数（用于缩水保护）；读不到返回 null */
function prevCount(fp) {
  try {
    const m = fs.readFileSync(fp, 'utf8').match(/window\.__DEMO_ALIAS__=(\{[\s\S]*\});/);
    if (!m) return null;
    const j = JSON.parse(m[1]);
    return Array.isArray(j.entities) ? j.entities.length : null;
  } catch (e) { return null; }
}

/* 缩水保护：某次 refresh 若因快照损坏 / 缺失算出明显偏小的词典，直接覆盖会让原本盖得住的
 * 客户名重新漏出去——比"词典旧一点"危险得多。跌幅超过一半时保留旧文件、返回 skipped，
 * 由调用方告警；确认数据确已变少时用 --force 覆盖。 */
function write(dict, outRel, opts) {
  const fp = path.join(ROOT, outRel || OUT_REL);
  const prev = prevCount(fp);
  if (prev != null && dict.entities.length < prev * 0.5 && !(opts && opts.force)) {
    return { skipped: true, fp: fp, note: '词典疑似缩水（' + prev + ' → ' + dict.entities.length + ' 组），保留旧文件；确认数据无误后 node scripts/lib/demo_alias.js --force' };
  }
  const body = '// Open Workbench · 演示模式全站脱敏词典（npm run refresh 生成，勿手改）\n'
    + '// 含真实客户名与项目名 → 不入库；缺失时 demo-mode.js 退回按本页快照现收（词典会偏小）\n'
    + 'window.__DEMO_ALIAS__=' + JSON.stringify(dict) + ';\n';
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, body, 'utf8');
  try { fs.chmodSync(tmp, 0o600); } catch (e) { /* 忽略 */ }
  fs.renameSync(tmp, fp);
  return { skipped: false, fp: fp };
}

module.exports = { build, write, loadSnapshots, OUT_REL, OW_DEMO };

if (require.main === module) {
  const d = build();
  const r = write(d, undefined, { force: process.argv.includes('--force') });
  const names = d.entities.reduce((a, g) => a + g.length, 0);
  if (r.skipped) console.warn('跳过写入：' + r.note);
  else console.log(`${OUT_REL} · 企业实体 ${d.entities.length} 组 / ${names} 个叫法 · 项目名 ${d.projects.length} 个`);
}
