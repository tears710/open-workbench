'use strict';
/*
 * CLI 接入范围（health 页自动扫描 → 按用途分组 → 人工选择范围）
 * 覆盖：注册表用途分组 / 能力 / 修复入口契约、scan 段的 cat·caps·adapter、桥批量 ks 校验与单次落盘、
 *      页面分组与批量应用装配、缺口提示与持久化语义。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model.js'));
const scan = require(path.join(root, 'scripts', 'lib', 'scan'));

/* 临时 HOME：PATH 里的补充目录跟着搬家，候选枚举不被本机真实安装污染 */
function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-scope-'));
  const prev = { HOME: process.env.HOME, PATH: process.env.PATH };
  process.env.HOME = dir;
  t.after(() => {
    process.env.HOME = prev.HOME;
    process.env.PATH = prev.PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
function fakeCli(dir, name, ver) {
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, name);
  fs.writeFileSync(fp, '#!/bin/sh\necho "' + name + ' ' + ver + '"\n', { mode: 0o755 });
  return fp;
}

test('注册表：分组顺序固定，扫描项带 cat/caps，登记项带修复命令与目标页', () => {
  assert.deepEqual(MODEL.cliCats().map(c => c.id), ['aliyun', 'dingtalk', 'dev', 'ai', 'other'], '用途分组顺序变了页面分组会乱');
  const ids = MODEL.cliCats().map(c => c.id);
  for (const s of MODEL.cliScanSet()) {
    assert.ok(ids.indexOf(s.cat) >= 0, '未登记用途分组：' + s.k);
    assert.ok(Array.isArray(s.caps), 'caps 须为数组：' + s.k);
  }
  for (const c of MODEL.cliChecks()) {
    assert.ok(c.fixCmd, '登记项缺登录修复命令：' + c.k);
    assert.ok(c.fixHref, '登记项缺修复目标页：' + c.k);
    assert.ok(fs.existsSync(path.join(root, 'pages', c.fixHref)), '修复目标页不存在：' + c.fixHref);
  }
  /* 市场候选＝暂无数据适配：不声明能力，也不跑登录态检测 */
  for (const m of MODEL.cliMarket()) assert.equal(m.caps.length, 0, '市场候选不应声明数据能力：' + m.k);
});

test('scan：用途 / 能力 / 适配器来自注册表，默认范围遵循 integrated', async t => {
  const home = tmpHome(t);
  const d = path.join(home, 'bin');
  const dwsBin = fakeCli(d, 'dws', '1.0.23');
  const kubBin = fakeCli(d, 'kubectl', '9.9.9');
  process.env.PATH = d;
  /* 显式 bins：绕过本机真实安装（默认 bins 里带 home 绝对路径），结果只取决于假 CLI */
  const bins = { dws: dwsBin, kubectl: kubBin };

  const items = (await scan.scanClis({ bins })).items;
  const dws = items.filter(i => i.k === 'dws')[0];
  assert.ok(dws, '已装的登记项须出现在扫描段');
  assert.equal(dws.cat, 'dingtalk', '用途分组取自注册表');
  assert.deepEqual(dws.caps, ['日程', '待办', '群消息', 'AI 表格']);
  assert.equal(dws.adapter, true, '登记项＝有登录态检测适配');
  assert.equal(dws.fixCmd, 'dws auth login');
  assert.equal(dws.fixHref, 'dingtalk.html');
  assert.equal(dws.enabled, true, '登记项默认接入');

  const kub = items.filter(i => i.k === 'kubectl')[0];
  assert.ok(kub, '市场候选已装即进扫描段');
  assert.equal(kub.cat, 'other');
  assert.deepEqual(kub.caps, []);
  assert.equal(kub.adapter, false, '市场候选无数据适配');
  assert.equal(kub.enabled, false, '新发现默认不接入');

  const cfg = { bins, integrations: { cli: { dws: false, kubectl: true } } };
  const override = (await scan.scanClis(cfg)).items;
  assert.equal(override.filter(i => i.k === 'dws')[0].enabled, false, '显式关闭优先于注册表默认');
  assert.equal(override.filter(i => i.k === 'kubectl')[0].enabled, true, '显式开启市场项');
});

test('桥：批量 ks 逐项按注册表校验，单次落盘单次重检，保留单键 k 兼容', () => {
  const bridge = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /Array\.isArray\(body\.ks\) \? body\.ks : \[body\.k\]/, '须兼容单键 k 与批量 ks');
  assert.match(bridge, /ks\.length > 100/, '批量键数须设上限');
  assert.match(bridge, /MODEL\.cliScanSet\(\)\.some\(s => s\.k === k\)/, 'cli 键须逐个对注册表校验');
  assert.match(bridge, /\{ integrations: \{ \[kind\]: map \} \}/, '批量开关须一次写盘');
  assert.match(bridge, /const map = \{\};/, '批量落盘前先聚合 map');
});

test('页面：按用途分组渲染、组/全选草稿与批量应用、缺口提示齐备', () => {
  const page = fs.readFileSync(path.join(root, 'assets', 'pages', 'health.js'), 'utf8');
  assert.match(page, /MODEL\.cliCats\(\)/, '分组须取自模型注册表');
  assert.match(page, /data-cli-grp=/, '缺分组全选');
  assert.match(page, /data-cli-pick=/, '缺单项勾选');
  assert.match(page, /id="cliAllOn"/, '缺全选');
  assert.match(page, /id="cliAllOff"/, '缺全清');
  assert.match(page, /id="cliApply"/, '缺应用范围按钮');
  assert.match(page, /S\.bridge\.put\('\/integrations\/toggle', \{ kind: 'cli', ks: j\.ks/, '批量应用须走既有开关接口');
  assert.match(page, /暂不支持接入/, '无适配器须明示');
  assert.match(page, /data-cli-copy/, '登录失效须给可复制的修复命令');
  assert.match(page, /去修复/, '缺口提示须给目标页入口');

  const html = fs.readFileSync(path.join(root, 'pages', 'health.html'), 'utf8');
  assert.match(html, /id="cliScopeMsg"/, '缺应用结果提示位');
  assert.match(html, /按用途分组/, '提示文案须说明分组与范围选择');
  assert.match(html, /integrations\.cli/, '提示文案须说明持久化位置');
});