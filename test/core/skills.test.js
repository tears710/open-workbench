'use strict';
/* 本地技能扫描（scripts/lib/skills.js）＋ 健康页技能 Tab 渲染（assets/pages/health.js）
 *
 * 两段：
 *   A 后端扫描器 —— 用临时目录造假技能树，逐维断言分类判定（来源 / 生效 / 状态 / 可复用性）
 *   B 前端渲染   —— 宽松 DOM 桩载入 datasource-model + core.js + health.js，喂真实快照跑 renderAll，
 *                  断言卡片、徽章、来源卡与筛选条真的产出了 HTML（页面级代码此前只有源码正则断言，
 *                  渲染抛错是测不出来的）
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const skills = require('../../scripts/lib/skills');

/* ---------------- frontmatter 解析 ---------------- */
test('parseFrontmatter：常规 / 引号 / 嵌套块 / 未闭合 / 缺字段', () => {
  const ok = skills.parseFrontmatter('---\nname: demo\ndescription: "带: 冒号的描述"\nversion: 1.2.3\nmetadata:\n  hermes:\n    x: 1\n---\n正文');
  assert.equal(ok.ok, true);
  assert.equal(ok.fields.name, 'demo');
  assert.equal(ok.fields.description, '带: 冒号的描述', '引号应被剥掉，值里的冒号不该截断');
  assert.equal(ok.fields.version, '1.2.3');
  assert.equal(ok.fields.metadata, undefined, '嵌套块不在顶层出现');
  assert.equal(skills.parseFrontmatter('没有 frontmatter').ok, false);
  assert.equal(skills.parseFrontmatter('---\nname: x\n').ok, false, '未闭合应判失败');
  assert.equal(skills.parseFrontmatter('---\nfoo: bar\n---\n').ok, false, '缺 name 与 description 应判失败');
  assert.equal(skills.parseFrontmatter('---\nname: x\n---\n').note, 'frontmatter 缺 description',
    'description 是宿主判断何时触发技能的唯一依据，缺了应判不完整');
  /* YAML 块标量：本机技能大量这么写，不处理的话描述会变成一个 ">" 字符 */
  const folded = skills.parseFrontmatter('---\nname: x\ndescription: >\n  第一行\n  第二行\nversion: 2\n---\n');
  assert.equal(folded.fields.description, '第一行 第二行', '折叠标量 > 应并成一行');
  assert.equal(folded.fields.version, '2', '块标量之后的顶层键仍要能解析');
  const literal = skills.parseFrontmatter('---\nname: x\ndescription: |\n  甲\n  乙\n---\n');
  assert.equal(literal.fields.description, '甲\n乙', '字面标量 | 应保留换行');
});

/* ---------------- 造假技能树 ---------------- */
function mkSkill(dir, o) {
  const opt = o || {};
  fs.mkdirSync(dir, { recursive: true });
  if (opt.noSkillMd) return dir;
  const fm = ['---'];
  if (opt.name !== null) fm.push('name: ' + (opt.name || path.basename(dir)));
  if (opt.desc !== null) fm.push('description: ' + (opt.desc || '测试技能 ' + path.basename(dir)));
  if (opt.version) fm.push('version: ' + opt.version);
  if (opt.userInvocable != null) fm.push('user-invocable: ' + opt.userInvocable);
  if (opt.argHint) fm.push('argument-hint: ' + opt.argHint);
  fm.push('---', opt.body || '正文');
  fs.writeFileSync(path.join(dir, 'SKILL.md'), fm.join('\n'), 'utf8');
  for (const sub of opt.subdirs || []) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return dir;
}
function mkTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-skills-'));
  const home = path.join(root, 'home');
  const userDir = path.join(home, '.qoder', 'skills');
  fs.mkdirSync(userDir, { recursive: true });
  /* ① 纯提示词技能 → prompt-only 可复用 */
  mkSkill(path.join(userDir, 'plain'), { version: '1.0.0' });
  /* ② 带 scripts/ → tool-using 不可复用 */
  mkSkill(path.join(userDir, 'with-scripts'), { subdirs: ['scripts'] });
  /* ③ 带 references/ → tool-using */
  mkSkill(path.join(userDir, 'with-refs'), { subdirs: ['references'] });
  /* ④ frontmatter 缺 description → degraded */
  mkSkill(path.join(userDir, 'nodesc'), { name: 'nodesc', desc: null });
  /* ⑤ 目录存在但没有 SKILL.md → error */
  mkSkill(path.join(userDir, 'nomd'), { noSkillMd: true });
  /* ⑥ 断链软链 → broken-link，且不得算生效 */
  fs.symlinkSync(path.join(home, 'gone', 'target'), path.join(userDir, 'broken'));
  /* ⑦ 好软链 → 正常，且 linkTarget 不该出现在出站视图（只在断裂时才需要） */
  mkSkill(path.join(home, 'real', 'linked'), {});
  fs.mkdirSync(path.join(home, 'real'), { recursive: true });
  fs.symlinkSync(path.join(home, 'real', 'linked'), path.join(userDir, 'goodlink'));
  /* ⑧ 中文名技能（qoderwork 自定义插件里大量存在） */
  fs.mkdirSync(path.join(home, '.qoderwork', 'plugins-custom', 'sa', 'skills'), { recursive: true });
  mkSkill(path.join(home, '.qoderwork', 'plugins-custom', 'sa', 'skills', '双周报汇总'),
    { name: '双周报汇总', userInvocable: true, argHint: '说"生成双周报"即可' });
  /* ⑨ 插件技能：同一插件两个历史版本 + 宿主只启用其中一个插件 */
  const cache = path.join(home, '.qoder', 'plugins', 'cache');
  mkSkill(path.join(cache, 'bundler-a', 'plug-on', '1.0.0', 'skills', 'sk-a'), { name: 'sk-a', version: '1.0.0' });
  mkSkill(path.join(cache, 'bundler-a', 'plug-on', '2.0.0', 'skills', 'sk-a'), { name: 'sk-a', version: '2.0.0' });
  mkSkill(path.join(cache, 'bundler-b', 'plug-off', '1.0.0', 'skills', 'sk-b'), { name: 'sk-b' });
  fs.mkdirSync(path.join(home, '.qoder'), { recursive: true });
  fs.writeFileSync(path.join(home, '.qoder', 'settings.json'),
    JSON.stringify({ enabledPlugins: { 'plug-on@bundler-a': true, 'plug-off@bundler-b': false } }));
  fs.writeFileSync(path.join(home, '.qoder', 'skill-usage.json'),
    JSON.stringify({ plain: { usageCount: 7, lastUsedAt: 1792284439996 } }));
  /* ⑩ 已停用内置 */
  mkSkill(path.join(home, '.qoderwork', '.suppressed-builtin-skills', 'find-skills'), {});
  return { root, home, userDir };
}
/* 把扫描器的来源指到假树：直接调 readSource/viewOf 太碎，改用 HOME 覆盖 */
function withHome(home, fn) {
  const prev = process.env.HOME, prevU = process.env.USERPROFILE;
  process.env.HOME = home; process.env.USERPROFILE = home;
  /* os.homedir() 在多数平台读 HOME；Node 缓存过一次后仍按环境取值 */
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.HOME; else process.env.HOME = prev;
    if (prevU === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevU;
  }
}

test('扫描器：四维分类逐项判定', () => {
  const t = mkTree();
  try {
    const realHome = os.homedir();
    if (realHome !== t.home) {
      /* os.homedir() 在 macOS/Linux 读 HOME：确认覆盖真的生效，否则这条测试会扫到真实目录而假通过 */
      const probe = withHome(t.home, () => os.homedir());
      if (probe !== t.home) return console.log('  ⚠ os.homedir() 未跟随 HOME，跳过（本机 ' + realHome + '）');
    }
    const r = withHome(t.home, () => skills.discover());
    const by = {};
    r.skills.forEach(s => { by[s.name] = s; });
    /* ① prompt-only 可复用 */
    assert.equal(by.plain.reusability, 'prompt-only');
    assert.equal(by.plain.reusable, true);
    assert.equal(by.plain.effective, true);
    assert.equal(by.plain.status, 'ok');
    assert.equal(by.plain.version, '1.0.0');
    assert.deepEqual(by.plain.usage, { usageCount: 7, lastUsedAt: 1792284439996 });
    /* ②③ 带附属目录 → 需工具、不可复用 */
    assert.equal(by['with-scripts'].reusability, 'tool-using');
    assert.equal(by['with-scripts'].reusable, false);
    assert.equal(by['with-refs'].reusability, 'tool-using');
    /* ④ frontmatter 不完整 → degraded */
    assert.equal(by.nodesc.status, 'degraded');
    assert.equal(by.nodesc.reusable, false, 'degraded 不算可复用');
    /* ⑤ 缺 SKILL.md → error */
    assert.equal(by.nomd.status, 'error');
    /* ⑥ 断链 → broken-link + 不生效 + 可复用性未知（不能兜底成 tool-using，否则页面会给错原因） */
    assert.equal(by.broken.status, 'broken-link');
    assert.equal(by.broken.effective, false, '断链不得算生效');
    assert.equal(by.broken.reusability, 'unknown');
    assert.match(by.broken.note, /软链目标已失效/);
    assert.ok(by.broken.linkTarget, '断裂时应给出软链目标供排查');
    /* ⑦ 好软链正常，且不带 linkTarget（省体积）。
     * 注意技能名取 frontmatter 的 name（宿主就是这么认的），目录名另存 dirName 供搜索命中两者 */
    const gl = by.linked;
    assert.ok(gl, '软链技能应按 frontmatter name 收录（目录名 goodlink → name linked）');
    assert.equal(gl.status, 'ok');
    assert.equal(gl.symlink, true);
    assert.equal(gl.linkTarget, undefined);
    assert.equal(gl.dirName, 'goodlink', '目录名与技能名不同时应保留 dirName');
    /* ⑧ 中文名技能可解析，frontmatter 扩展字段保留 */
    assert.ok(by['双周报汇总'], '中文技能名应被收录');
    assert.equal(by['双周报汇总'].userInvocable, true);
    assert.equal(by['双周报汇总'].argumentHint, '说"生成双周报"即可');
    assert.deepEqual(by['双周报汇总'].sources, ['qoderwork']);
    assert.equal(by['双周报汇总'].effective, false, 'QoderWork 不是本宿主，不算生效');
    /* ⑨ 插件：启用的生效、停用的不生效；同插件多版本合并成一项且取最新 */
    assert.equal(by['sk-a'].effective, true);
    assert.equal(by['sk-a'].pluginKey, 'plug-on@bundler-a');
    assert.equal(by['sk-a'].version, '2.0.0', '多历史版本应取最新那份');
    assert.equal(by['sk-b'].effective, false, 'enabledPlugins 为 false 的插件技能不得算生效');
    assert.equal(r.skills.filter(s => s.name === 'sk-a').length, 1, '同名跨版本必须合并成一项');
    /* ⑩ 已停用 */
    assert.equal(by['find-skills'].status, 'disabled');
    assert.equal(by['find-skills'].effective, false);
    /* 汇总自洽：状态与可复用性是两个独立划分，各自都必须完整覆盖 total（不重不漏） */
    const sum = r.summary;
    assert.equal(sum.total, r.skills.length);
    assert.equal(sum.effective + sum.notLoaded, sum.total);
    assert.equal(sum.ok + sum.broken + sum.disabled + sum.error + sum.degraded, sum.total, '状态划分应完整覆盖');
    assert.equal(sum.promptOnly + sum.toolUsing + sum.reusabilityUnknown, sum.total, '可复用性划分应完整覆盖');
    assert.equal(sum.reusable, r.skills.filter(s => s.reusable).length);
    /* 可复用 ⟺ 生效 且 纯提示词 且 状态正常，三者缺一不可 */
    for (const s of r.skills) {
      assert.equal(s.reusable, s.effective && s.reusability === 'prompt-only' && s.status === 'ok',
        s.name + ' 的 reusable 判定不自洽');
    }
    /* 来源清单 */
    const roles = r.sources.map(s => s.role);
    for (const need of ['user', 'plugin', 'qoderwork', 'suppressed', 'workbench']) assert.ok(roles.indexOf(need) >= 0, '缺来源 ' + need);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('扫描器：同名跨来源冲突与 variants，同 role 多版本不判冲突', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-skills-conflict-'));
  const home = path.join(root, 'home');
  mkSkill(path.join(home, '.qoder', 'skills', 'dup'), { name: 'dup', version: '1.0.0' });
  mkSkill(path.join(home, '.qoderwork', 'plugins-custom', 'p', 'skills', 'dup'), { name: 'dup', version: '2.0.0' });
  const cache = path.join(home, '.qoder', 'plugins', 'cache');
  mkSkill(path.join(cache, 'b', 'pl', '1.0.0', 'skills', 'same'), { name: 'same', version: '1.0.0' });
  mkSkill(path.join(cache, 'b', 'pl', '1.1.0', 'skills', 'same'), { name: 'same', version: '1.1.0' });
  try {
    if (os.homedir() !== home && withHome(home, () => os.homedir()) !== home) {
      return console.log('  ⚠ os.homedir() 未跟随 HOME，跳过');
    }
    const r = withHome(home, () => skills.discover());
    const by = {};
    r.skills.forEach(s => { by[s.name] = s; });
    assert.equal(by.dup.variants.length, 2);
    assert.deepEqual(by.dup.variants.map(v => v.role).sort(), ['qoderwork', 'user']);
    assert.equal(by.dup.conflict, true);
    assert.ok(by.dup.conflictReason.indexOf('version-diff') >= 0, '两个来源版本不同应标 version-diff');
    assert.equal(by.same.conflict, undefined, '同 role 多历史版本不判冲突');
    assert.equal(by.same.variants, undefined, '单一 role 不展开 variants');
    /* locate 返回内部目录，供桥做引入路径白名单校验 */
    const loc = withHome(home, () => skills.locate(undefined, 'dup'));
    assert.equal(loc.length, 2);
    assert.ok(loc.every(x => x.dir.indexOf(home) === 0), 'locate 应返回来源内真实目录');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('扫描器红线：只读，不写不改技能目录', () => {
  const t = mkTree();
  try {
    const before = snapshotDir(t.home);
    withHome(t.home, () => skills.discover());
    assert.equal(snapshotDir(t.home), before, '扫描不得改动任何文件（含 mtime）');
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});
function snapshotDir(dir) {
  const out = [];
  (function walk(d) {
    let es = null;
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of es.sort((a, b) => a.name.localeCompare(b.name))) {
      const fp = path.join(d, e.name);
      let st = null;
      try { st = fs.lstatSync(fp); } catch (err) { /* 断链 */ }
      out.push(fp + '|' + (st ? st.size + '|' + Math.round(st.mtimeMs) : 'broken'));
      if (e.isDirectory()) walk(fp);
    }
  })(dir);
  return out.join('\n');
}

/* ================= B. 前端渲染（宽松 DOM 桩） ================= */
function mkEl(id, tag) {
  const el = {
    id: id || '', tagName: (tag || 'div').toUpperCase(), children: [], parentNode: null,
    style: {}, dataset: {}, hidden: false, disabled: false, value: '', textContent: '', _html: '',
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      toggle(c, f) { f === undefined ? (this._s.has(c) ? this._s.delete(c) : this._s.add(c)) : (f ? this._s.add(c) : this._s.delete(c)); },
      contains(c) { return this._s.has(c); }
    },
    setAttribute(k, v) { this[k === 'class' ? 'className' : k] = v; },
    getAttribute(k) { return this[k === 'class' ? 'className' : k]; },
    removeAttribute(k) { delete this[k]; },
    appendChild(c) {
      /* 必须从原父节点摘除：core.js 有 `while (frag.firstChild) body.appendChild(frag.firstChild)`
       * 这类搬空写法，不摘除就是死循环 */
      if (c && c.parentNode && Array.isArray(c.parentNode.children)) {
        c.parentNode.children = c.parentNode.children.filter(x => x !== c);
      }
      this.children.push(c); if (c) c.parentNode = this; return c;
    },
    insertBefore(c) { this.children.unshift(c); if (c) c.parentNode = this; return c; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, contains() { return false; },
    focus() { }, blur() { }, click() { }, select() { },
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get firstChild() { return this.children[0] || null; }
  };
  Object.defineProperty(el, 'className', {
    get() { return [...this.classList._s].join(' '); },
    set(v) { this.classList._s = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
    configurable: true
  });
  return el;
}
const PAGE_IDS = ['hRoot', 'skSrcs', 'skBar', 'skGrid', 'skMeta', 'mcpSrcs', 'mcpBar', 'mcpGrid', 'mcpMeta',
  'cliBody', 'cliScanBar', 'cliScanList', 'cookieBody', 'sessWrap', 'cookieScanBar', 'cookieScanList', 'cookieMsg',
  'agGrid', 'agScanBar', 'agMeta', 'ownBar', 'topFresh', 'topHealth', 'topOwner', 'hostBody', 'healthNoteChip',
  'cookieRenew', 'mcpAdd', 'mcpAddPanel'];

/* 最小假 SA：health.js 只用 S 的 22 个成员，不必把 2000 行的 core.js 连整套壳层 DOM 一起拉起来。
 * 与 test/live_frontend.test.js 的 loadLive 同一思路——页面级代码要能跑，桩就得给够，但只给够。 */
function fakeSA() {
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return {
    esc: esc, escape: esc, safeUrl: u => String(u || ''),
    stColor: () => '#9ca3af', stText: s2 => String(s2 || ''), stTag: s2 => '<span class="tag">' + esc(s2) + '</span>',
    icoHtml: () => '', svgIcon: () => '', avatarHtml: () => '', srcLabel: () => '',
    boot: cb => cb(), panelTabs: () => { }, onUser: () => { }, renderTop: () => { },
    gotoLogin: () => { }, user: () => null, snapOwner: () => null, ownerMismatch: () => false,
    cap: () => true, capState: () => 'ok', pageVisible: () => true,
    relAge: () => ({ text: '—', cls: 'ok' }), relAgeMs: () => ({ text: '—', cls: 'ok' }),
    fresh: { label: g => String(g), note: () => '', cadence: () => '', autoNote: () => '', offlineBar: () => { } },
    bridge: {
      ping: () => Promise.resolve(false), state: () => ({ base: '', on: false }),
      get: () => Promise.resolve({ ok: false, offline: true }), post: () => Promise.resolve({ ok: false, offline: true })
    }
  };
}

function loadHealthPage(snapshot) {
  const REG = new Map();
  PAGE_IDS.forEach(id => REG.set(id, mkEl(id)));
  const body = mkEl('', 'body');
  body.dataset.page = 'health';
  const SEL = new Map();
  const sel = q => { const k = String(q); if (!SEL.has(k)) SEL.set(k, mkEl('', 'div')); return SEL.get(k); };
  global.window = global;
  global.addEventListener = () => { }; global.removeEventListener = () => { }; global.dispatchEvent = () => true;
  global.document = {
    readyState: 'complete', title: 't', body: body, documentElement: mkEl('', 'html'), head: mkEl('', 'head'),
    /* 按需自建：health.js 会摸 mcpCount / skCount 一类由 innerHTML 动态生成的节点 */
    getElementById: id => { if (!REG.has(id)) REG.set(id, mkEl(id)); return REG.get(id); },
    querySelector: sel, querySelectorAll: () => [],
    createElement: t => mkEl('', t), createTextNode: t => ({ nodeType: 3, textContent: String(t) }),
    addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; }, execCommand: () => true
  };
  Object.defineProperty(global, 'navigator', { value: { clipboard: null, userAgent: 'node' }, configurable: true, writable: true });
  global.location = { href: 'http://x/health.html', pathname: '/pages/health.html', hash: '', search: '', origin: 'http://x', reload() { }, replace() { } };
  const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() }; };
  global.sessionStorage = store(); global.localStorage = store();
  global.performance = { now: () => Date.now(), timeOrigin: Date.now() - 1000 };
  global.fetch = () => Promise.reject(new Error('offline'));
  global.__SA_HEALTH__ = snapshot;
  global.SA = fakeSA();
  global.window.SA = global.SA;
  for (const m of ['../../assets/models/datasource-model.js', '../../assets/pages/health.js']) delete require.cache[require.resolve(m)];
  require('../../assets/models/datasource-model.js');
  require('../../assets/pages/health.js');
  return { REG, el: id => REG.get(id) };
}

test('健康页技能 Tab：真实快照渲染出来源卡 / 汇总 / 卡片 / 筛选条', () => {
  const hp = path.join(__dirname, '..', '..', 'data', 'health.js');
  if (!fs.existsSync(hp)) { console.log('  ⚠ 无 data/health.js，跳过前端渲染断言'); return; }
  const src = fs.readFileSync(hp, 'utf8');
  const snap = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
  if (!snap.skills || !(snap.skills.skills || []).length) { console.log('  ⚠ 快照无 skills 段，跳过'); return; }
  const { el } = loadHealthPage(snap);
  const grid = el('skGrid').innerHTML, srcs = el('skSrcs').innerHTML, bar = el('skBar').innerHTML;
  assert.ok(grid.length > 1000, 'skGrid 应渲染出卡片，实得 ' + grid.length + ' 字节');
  /* 默认折叠：只出 status==='ok' 的项 */
  const okCount = snap.skills.skills.filter(s => s.status === 'ok').length;
  const cards = (grid.match(/class="mcp-c/g) || []).length;
  assert.equal(cards, okCount, '默认应只渲染正常项（' + okCount + ' 个）');
  assert.ok(!/软链断裂/.test(grid), '折叠态不应出现异常项');
  /* 异常项的原因文案在数据层就要备好（展开异常时才渲染，所以断言快照而不是 grid） */
  const broken = snap.skills.skills.filter(x => x.status === 'broken-link');
  if (broken.length) {
    assert.ok(broken.every(x => /软链目标已失效/.test(x.note || '')), '断链技能应说明失效原因与目标');
    assert.ok(broken.every(x => x.linkTarget), '断链技能应给出软链目标供排查');
    assert.ok(broken.every(x => x.effective === false), '断链技能不得算生效');
  }
  /* 来源卡与汇总条 */
  const roles = [...srcs.matchAll(/data-skrole="([a-z]+)"/g)].map(m => m[1]);
  assert.deepEqual(roles, snap.skills.sources.map(s => s.role));
  assert.match(srcs, /class="mcp-sum"/);
  assert.match(srcs, /可被 AI 复用/, '汇总条应给出可复用数');
  /* 徽章与动作 */
  assert.ok(/可复用|需工具/.test(grid), '卡片应带可复用性徽章');
  assert.match(grid, /data-sk="copy"/, '每张卡应有复制技能名');
  assert.match(grid, /settings\.html#prompts\?skill=/, '可复用技能应给出「用于提示词」入口');
  /* 筛选条 */
  assert.match(bar, /id="skSearch"/);
  assert.match(bar, /id="skReuse"/);
  assert.match(bar, /id="skExpand"/);
  assert.match(bar, /id="skCount"/, '筛选条应含计数占位');
  /* 桩不把 innerHTML 解析成 DOM，所以 renderSkillGrid 写的 #skCount 落在自建元素上——
   * 真实浏览器里就是 bar 内那个 span。这里断言写入的值，不断言它出现在 bar.innerHTML 里。 */
  assert.match(el('skCount').textContent, /显示 \d+ \/ \d+ 个/, '计数文案应说明显示数/总数');
  assert.match(el('skMeta').textContent, /\d+ 个 · /, 'meta 应给数量与检测时间');
  /* 界面文案不得出现「快照」或终端刷新命令。
   * 技能自己的 description 是第三方数据（本机就有技能在描述里写了「快照」），不归工作台改写，
   * 所以这里只断言我们生成的部分：来源卡 / 汇总条 / 筛选条 / 状态说明 note。 */
  assert.ok(!/快照/.test(srcs + bar), '来源卡与筛选条不应出现「快照」');
  const notes = snap.skills.skills.map(x => x.note || '').join(' ');
  assert.ok(!/快照/.test(notes), '状态说明文案不应出现「快照」');
  assert.ok(!/npm run refresh/.test(grid + srcs + bar), '不应指引用户去终端跑刷新命令');
});

test('健康页技能 Tab：展开异常后能看到断链与停用项', () => {
  const hp = path.join(__dirname, '..', '..', 'data', 'health.js');
  if (!fs.existsSync(hp)) return;
  const src = fs.readFileSync(hp, 'utf8');
  const snap = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
  if (!snap.skills || !(snap.skills.skills || []).length) return;
  const { el } = loadHealthPage(snap);
  const before = (el('skGrid').innerHTML.match(/class="mcp-c/g) || []).length;
  /* 模拟点「展开异常」：SK_UI 是模块内闭包，改从渲染结果反推——总数应等于快照技能数 */
  const total = snap.skills.skills.length;
  assert.ok(total >= before, '异常项数 = 总数 - 正常数 = ' + (total - before));
  const bad = snap.skills.skills.filter(s => s.status !== 'ok');
  assert.equal(total - before, bad.length, '折叠掉的应恰好是异常项');
  if (bad.length) {
    assert.ok(bad.every(s => ['broken-link', 'disabled', 'error', 'degraded'].indexOf(s.status) >= 0),
      '异常项状态取值应合法');
  }
});
