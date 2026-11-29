/* Open Workbench · 演示模式（assets/components/demo-mode.js）
 * 一键脱敏，防对客演示 / 对外分享透出真实经营数据与客户名单。从 core.js 抽出为独立模块：
 * core.js 已 2100+ 行且承载登录 / 导航 / 抽屉 / ⌘K 等职责，演示模式是正交关注点（SRP）；
 * 抽出后测试可直接求值本文件，不再用正则从 core.js 切片（切片对重构零容忍，是隐性耦合）。
 *
 * 加载顺序：data/demo_alias.js（head）→ assets/models/demo-model.js → 本文件 → core.js → pages/*。
 * 本文件求值期即同步落 html.demo 类（先于首帧绘制，无闪帧）；按钮注入与全量包裹由 core.js 的
 * boot 回调 OW_DEMO_UI.init() / OW_DEMO_UI.ready()（后者必须在 pageInit 渲染完成后）。
 *
 * 两条正交管线，范围都限定 .wrap / #cust-drawer / #drill-drawer / #cmdk / #sa-tip / .ntf-panel：
 *   · 数值 → blur（<span data-dnum>）。真值仍在 DOM，故不可交出屏幕控制权。
 *   · 客户名 / 项目名 → 替换为「客户NN / 项目NN」别名（<span data-dname>）。模糊对名字不够：
 *     轮廓与字数仍可辨认，截图外流即真实客户名单；替换后真名不落 DOM（原文存闭包 Map，退出还原）。
 * 词典收集 / 归并 / 派生规则在 assets/models/demo-model.js（浏览器与 refresh 生成器共用）。
 * 动态内容（live 层 / 抽屉 / ⌘K / 通知面板）由 MutationObserver 兜底。
 * 入口：顶栏按钮 / 左下角徽标 / Shift+D。状态 localStorage[sa.demo]；别名编号 localStorage[sa.demo.alias]。 */
(function () {
  'use strict';
  /* ---------------- 演示模式（一键脱敏，防对客演示透出真实经营数据与客户名单） ----------------
   * 状态存 localStorage(sa.demo)；core.js 模块求值期同步落 html.demo 类（先于页面渲染
   * 脚本执行），包裹在 pageInit 渲染后同步完成 → 首帧绘制时已脱敏，无闪帧。
   * 两条正交的管线，都限定在 .wrap / #cust-drawer / #drill-drawer / #cmdk / #sa-tip / .ntf-panel：
   *   · 数值 → 模糊（blur）。识别见 demoNumRanges：
   *     - 节点整体仅由数字/分隔符组成（"702.12"、"49 / 62"、"83%"、IP）→ 整体包裹；
   *     - 片段：千分位/小数 token，或数字后跟经营单位（万亿|元|户|个|条|次|人|单|倍|项|
   *       笔|台|核|天|场|分钟|小时|w k），或 · 分隔的整数计数（"待办 0 · @我 12"），或裸整数
   *       （"914 → 948"）→ 仅包数字部分（"133.22 万"→万清晰、数值模糊）；
   *     - 日期（10/13、2026-10-12、2026.10）、时间（14:00）、FY27Q2/MC6 等编号 → 保持清晰。
   *     包裹为 <span data-dnum>（CSS 仅在 html.demo 下 blur），退出时 unwrap 还原纯文本。
   *   · 客户名 / 项目名 → 替换为别名（"客户07"、"项目12"）。模糊对名字不够：轮廓与字数仍可
   *     辨认，截图外流即真实客户名单。词典与别名机制见下方「名称脱敏」段。
   * 页面结构、文字说明、日期时间、同事姓名保持清晰可讲解。
   * 已知盖不住的面（演示时注意）：data-cust 等功能属性（改了会断交互，且不可见）、表单
   * value、跨域 iframe（案例预览已 CSS 隐藏）、新开的外部页面。
   * .lv-dock 实时角标仍整体隐藏（弹层含内部 URL）。入口：顶栏按钮 / 左下角徽标 / Shift+D。 */
  const DEMO_KEY = 'sa.demo';
  /* URL 参数自启：?demo=1 → 写入演示模式标记（仍可被顶栏按钮 / 左下角徽标 / Shift+D / ?demo=0 清除）；
   * ?demo=0 → 强制退出。供外部系统（演示文稿 iframe 等）跨源嵌入时直达演示态——
   * localStorage 跨源不可写，外部无法替本页开启，只能由本页加载期自查 URL。 */
  try {
    const __demoQ = new URLSearchParams(location.search).get('demo');
    if (__demoQ === '1') localStorage.setItem(DEMO_KEY, '1');
    else if (__demoQ === '0') localStorage.removeItem(DEMO_KEY);
  } catch (e) { /* 存储受限环境（隐私模式等）：忽略，不影响后续初始化 */ }
  /* dict：名称词典缓存（新增数据源 / demoLearn 后置 null 重建）
   * orig：data-dname 元素 → 真实名（退出时还原；真名只活在闭包里，不落 DOM）
   * attrs：被替换过的属性 [{el,a,v}]，退出时逐条还原 */
  const DEMO = { mo: null, dict: null, alias: null, scanning: false, orig: new Map(), attrs: [] };
  const DEMO_ICO_SCREEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3.5" width="19" height="13" rx="2"/><path d="M12 16.5v4M8.5 20.5h7"/></svg>';
  const DEMO_ICO_EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="m1 1 22 22"/></svg>';
  /* 数字 + lookahead 经营单位（单位留在原文清晰可见）；含空格容忍（"62 户"、"2 小时"）。
   * 前缀排除字母数字（FY27Q2 / MC6 贴邻编号的尾数字）与 ./（2026.10、10/13 日期片段）。
   * \s* 收进 lookahead：m[0] 恒等于前缀+数字，区间起点 = m.index + m[0].length - m[1].length。 */
  const DEMO_RE_UNIT = /(?:^|[^A-Za-z0-9./])(\d[\d,]*(?:\.\d+)?)(?=\s*(?:万亿|万|亿|元|户|个|条|次|人|单|倍|项|笔|台|核|天|场|分钟|小时|[wWkK]))/g;
  /* 间隔号 · 分隔的整数计数（"真实待办 0 · 群消息 @我 12"）：仅限整数——"2026.10 ·" 这类
   * 小数形年月不命中；裸 19xx/20xx 年份后跟 · 多为标签（"2026 ·"），同样保持清晰。 */
  const DEMO_RE_DOT = /(?:^|[^A-Za-z0-9./])(\d[\d,]*)(?=\s*·)/g;
  /* 千分位 / 小数 / 整数百分比：自身就是数值的 token；形如 2026.10 的年月除外（时间轴） */
  const DEMO_RE_NUM = /(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d+%)/g;
  /* 裸整数（"914 → 948"、"149 潜在商机"、"Δ+34"）：前后不贴字母数字与 . : / - #（编号 / 日期 /
   * 时间 / IP / 端口 / #序号），"第 N"序数、后跟年月日周期级阶段环节等序词、0 打头两位阶段码、
   * 裸 19xx/20xx 年份保持清晰 */
  const DEMO_RE_INT = /(?:^|[^A-Za-z0-9_.:\/\-#第])([+\-]?\d+)(?![\dA-Za-z_.,:\/\-%]|\s*(?:年|月|日|号|周|季|期|级|阶段|环节|步|版|代|楼|层|章|节|[:：]))/g;
  const DEMO_RE_WHOLE = /^[\s\d.,%\/]+$/;
  /* 4 位年开头的年月 / 日期整体（"2026.10"、"2026-03-20"）：时间轴标签，保持清晰 */
  const DEMO_RE_DATE = /^20\d{2}[.\-/]\d{1,2}(?:[.\-/]\d{1,2})?$/;
  /* 返回文本中的数值区间 [{s,e}]；无命中返回 null。纯日期/编号/时间不带单位不命中 */
  function demoNumRanges(t) {
    if (!t || !/\d/.test(t)) return null;
    if (DEMO_RE_WHOLE.test(t)) {
      if (DEMO_RE_DATE.test(t.trim())) return null;
      return [{ s: 0, e: t.length }];
    }
    const rs = [];
    let m;
    DEMO_RE_UNIT.lastIndex = 0;
    while ((m = DEMO_RE_UNIT.exec(t))) { const s = m.index + m[0].length - m[1].length; rs.push([s, s + m[1].length]); }
    DEMO_RE_DOT.lastIndex = 0;
    while ((m = DEMO_RE_DOT.exec(t))) {
      if (/^(?:19|20)\d{2}$/.test(m[1])) continue; /* 裸年份 + · 视为标签 */
      const s = m.index + m[0].length - m[1].length; rs.push([s, s + m[1].length]);
    }
    DEMO_RE_NUM.lastIndex = 0;
    while ((m = DEMO_RE_NUM.exec(t))) { if (!DEMO_RE_DATE.test(m[0])) rs.push([m.index, m.index + m[0].length]); }
    DEMO_RE_INT.lastIndex = 0;
    while ((m = DEMO_RE_INT.exec(t))) {
      const v = m[1].replace(/^[+\-]/, '');
      if (/^0\d$/.test(v) || /^(?:19|20)\d{2}$/.test(v)) continue;
      const s = m.index + m[0].length - m[1].length;
      if (/第\s*$/.test(t.slice(0, s))) continue;
      rs.push([s, s + m[1].length]);
    }
    if (!rs.length) return null;
    rs.sort(function (a, b) { return a[0] - b[0]; });
    const out = [];
    for (let i = 0; i < rs.length; i++) {
      const last = out[out.length - 1];
      if (last && rs[i][0] <= last.e) { if (rs[i][1] > last.e) last.e = rs[i][1]; }
      else out.push({ s: rs[i][0], e: rs[i][1] });
    }
    return out;
  }
  /* 文本节点里的数值片段替换为 <span data-dnum>（原文与单位保持原位） */
  function demoWrapText(node) {
    /* 表单控件的"文本"不是可渲染节点：插入 span 会让 textarea.value 丢掉被包裹的数值
     * （周报编辑器在演示模式下打开会静默丢数字，保存即损坏文档） */
    const pn = node.parentNode && node.parentNode.nodeName;
    if (pn === 'TEXTAREA' || pn === 'INPUT') return;
    const ranges = demoNumRanges(node.nodeValue);
    if (!ranges) return;
    const raw = node.nodeValue, frag = document.createDocumentFragment();
    let pos = 0;
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i];
      if (r.s > pos) frag.appendChild(document.createTextNode(raw.slice(pos, r.s)));
      const sp = document.createElement('span');
      sp.setAttribute('data-dnum', '');
      sp.textContent = raw.slice(r.s, r.e);
      frag.appendChild(sp);
      pos = r.e;
    }
    if (pos < raw.length) frag.appendChild(document.createTextNode(raw.slice(pos)));
    node.parentNode.replaceChild(frag, node);
  }

  /* ---------------- 演示模式·名称脱敏（客户名 / 项目名 → 稳定演示别名） ----------------
   * 数值 blur 就够（糊掉的数字不泄密），名称必须替换：模糊后的名字长度与轮廓仍可辨认，
   * 截图 / 录屏一旦外流就是一份真实客户名单。故名称走词典替换，真名不落 DOM——原文只存在
   * 闭包 Map（DEMO.orig）里，退出演示模式按 Map 还原。
   * 词典逐快照显式取值，不做「递归收集所有 name 字段」的通用遍历：relations / dingtalk /
   * wechat 里的 name 是同事真名与群名，通用收集会把人一起换成「客户NN」。同一家企业的各种
   * 叫法（短名 / 法人全称 / CRM 名 / 人工别名）按 ecid 并查集归并成一个实体，共用一个编号。
   * 别名按首次出现顺序编号并持久化 localStorage(sa.demo.alias)，跨页面跨刷新稳定；不做跨
   * 机器统一编号（目的是不透出真名，不是让所有人编号一致）。
   * 桥接页（本体管理等名字来自 bridge 响应、不在快照里）自行调 SA.demoLearn(names) 补词典。 */
  const DEMO_ALIAS_KEY = 'sa.demo.alias';
  /* 悬停即显示、且文本遍历盖不住的可见属性（data-cust 是点击用的真实键，改了会断交互，故不动） */
  const DEMO_ATTRS = ['title', 'aria-label', 'placeholder', 'alt', 'data-tip'];
  const DEMO_LEARN = [];
  function demoEscRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function demoEscCls(s) { return s.replace(/[\\\]^-]/g, '\\$&'); }
  function demoAliasStore() {
    if (DEMO.alias) return DEMO.alias;
    let s = null;
    try { s = JSON.parse(localStorage.getItem(DEMO_ALIAS_KEY) || 'null'); } catch (e) { s = null; }
    DEMO.alias = { c: (s && s.c) || {}, p: (s && s.p) || {}, n: (s && s.n) || { c: 0, p: 0 } };
    return DEMO.alias;
  }
  function demoAliasSave() {
    if (!DEMO.alias) return;
    try { localStorage.setItem(DEMO_ALIAS_KEY, JSON.stringify(DEMO.alias)); } catch (e) { /* 隐私模式：本会话内仍稳定 */ }
  }
  function demoHas(map, k) { return Object.prototype.hasOwnProperty.call(map, k); }
  /* kind: 'c' 企业（客户 / 客户池实体 / 拓新线索）· 'p' 项目（商务项目 / 报备诉求）。
   * 企业按实体归并取别名：同一家客户的短名 / 法人全称 / CRM 名必须共用一个编号，否则演示里
   * 前后对不上（"客户04" 与 "客户09" 其实是同一家）。编号计数单独存 n，不按 map 键数推。 */
  function demoAlias(kind, real) {
    const st = demoAliasStore(), map = kind === 'p' ? st.p : st.c;
    if (demoHas(map, real)) return map[real];
    const grp = kind === 'p' ? [real] : ((demoDict().group.get(real)) || [real]);
    let a = null;
    for (let i = 0; i < grp.length; i++) if (demoHas(map, grp[i])) { a = map[grp[i]]; break; }
    if (!a) {
      st.n[kind] = (st.n[kind] || 0) + 1;
      const n = st.n[kind];
      a = (kind === 'p' ? '项目' : '客户') + (n < 10 ? '0' + n : String(n));
    }
    for (let i = 0; i < grp.length; i++) map[grp[i]] = a;
    demoAliasSave();
    return a;
  }
  function demoUnalias(kind, alias) {
    const st = demoAliasStore(), map = kind === 'p' ? st.p : st.c;
    const ks = Object.keys(map);
    for (let i = 0; i < ks.length; i++) if (map[ks[i]] === alias) return ks[i];
    return null;
  }
  /* 词典三处合并（收集与归并规则在 assets/models/demo-model.js，浏览器与 refresh 生成器共用）：
   *   1. data/demo_alias.js —— refresh 末尾用全量快照生成的全站词典，各页统一引用（首选）；
   *   2. OW_DEMO.collect(window) —— 本页已加载快照的运行时收集（1 缺失时兜底、有新数据时补充）；
   *   3. 桥接页 demoLearn + DOM 上 [data-cust] chip —— 名字来自 bridge 响应、不在任何快照里。
   * 只靠 2 会因页面而异：日周报 / 知识库 / 消息中心页快照稀疏 → 词典缺名 → 真名漏出。 */
  function demoCollect() {
    const extra = { groups: [], projects: [], names: DEMO_LEARN.slice() };
    const pre = window.__DEMO_ALIAS__;
    if (pre && Array.isArray(pre.entities)) {
      extra.groups = pre.entities;
      extra.projects = pre.projects || [];
    }
    /* 客户 chip 的 data-cust 就是客户短名，全站通用 */
    if (typeof document !== 'undefined' && document.querySelectorAll) {
      const chips = document.querySelectorAll('[data-cust]');
      for (let i = 0; i < chips.length; i++) {
        const v = chips[i].getAttribute('data-cust');
        if (v) extra.names.push(v);
      }
    }
    const M = window.OW_DEMO;
    const r = M ? M.collect(window, extra) : { entities: extra.groups.concat(extra.names.map(function (n) { return [n]; })), projects: extra.projects };
    const group = new Map(), proj = new Set(r.projects || []);
    const ents = r.entities || [];
    for (let i = 0; i < ents.length; i++) for (let j = 0; j < ents[i].length; j++) group.set(ents[i][j], ents[i]);
    return { group: group, proj: proj };
  }
  function demoDict() {
    if (DEMO.dict) return DEMO.dict;
    const c = demoCollect();
    const kind = new Map();
    c.proj.forEach(function (n) { kind.set(n, 'p'); });
    c.group.forEach(function (g, n) { if (!kind.has(n)) kind.set(n, 'c'); });
    if (!kind.size) { DEMO.dict = { re: null, pre: null, kind: kind, group: c.group }; return DEMO.dict; }
    /* 长名优先：项目名内嵌客户名（"FY27Q3-中国示例客户甲-GPU续约"），短的先命中会把项目名切碎 */
    const names = Array.from(kind.keys()).sort(function (a, b) { return b.length - a.length || (a < b ? -1 : 1); });
    DEMO.dict = {
      re: new RegExp(names.map(demoEscRe).join('|'), 'g'),
      /* 首字字符类做廉价预筛：绝大多数文本节点一个都不含，不必跑大 alternation */
      pre: new RegExp('[' + names.map(function (n) { return demoEscCls(n.charAt(0)); }).join('') + ']'),
      kind: kind,
      group: c.group
    };
    return DEMO.dict;
  }
  /* 给渲染方用的纯替换（写 DOM 之前就换掉）：星图标签这类会被 CSS 截断、或被力学模拟 /
   * SVG 重绘反复重写的文本，靠 DOM 后处理会漏真名——在源头替换才稳。非演示态原样返回。 */
  function demoText(t) {
    if (!demoOn() || typeof t !== 'string' || !t) return t;
    const r = demoAliasText(t);
    return r == null ? t : r;
  }
  /* 桥接页喂名字（本体管理等）：入词典并失效缓存，演示中即时重扫 */
  function demoLearn(names) {
    const arr = Array.isArray(names) ? names : [names];
    let n = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v === 'string' && v.trim() && DEMO_LEARN.indexOf(v.trim()) < 0) { DEMO_LEARN.push(v.trim()); n++; }
    }
    if (!n) return;
    DEMO.dict = null;
    if (demoOn() && !DEMO.scanning) demoScanAll();
  }
  /* 返回文本中的真实名区间 [{s,e,real,kind}]；无命中返回 null */
  function demoNameRanges(t) {
    if (!t) return null;
    const d = demoDict();
    if (!d.re || !d.pre.test(t)) return null;
    d.re.lastIndex = 0;
    const out = [];
    let m;
    while ((m = d.re.exec(t))) {
      if (!m[0]) { d.re.lastIndex++; continue; }
      out.push({ s: m.index, e: m.index + m[0].length, real: m[0], kind: d.kind.get(m[0]) || 'c' });
    }
    return out.length ? out : null;
  }
  function demoAliasText(t) {
    const rs = demoNameRanges(t);
    if (!rs) return null;
    let out = '', pos = 0;
    for (let i = 0; i < rs.length; i++) { out += t.slice(pos, rs[i].s) + demoAlias(rs[i].kind, rs[i].real); pos = rs[i].e; }
    return out + t.slice(pos);
  }
  /* 真实名替换为别名并包 <span data-dname>；原文存 DEMO.orig（不进 DOM）。命中返回 true */
  function demoNameText(node) {
    const pn = node.parentNode && node.parentNode.nodeName;
    if (pn === 'TEXTAREA' || pn === 'INPUT') return false;
    const rs = demoNameRanges(node.nodeValue);
    if (!rs) return false;
    const raw = node.nodeValue, frag = document.createDocumentFragment();
    let pos = 0;
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i];
      if (r.s > pos) frag.appendChild(document.createTextNode(raw.slice(pos, r.s)));
      const sp = document.createElement('span');
      sp.setAttribute('data-dname', '');
      sp.textContent = demoAlias(r.kind, r.real);
      DEMO.orig.set(sp, r.real);
      frag.appendChild(sp);
      pos = r.e;
    }
    if (pos < raw.length) frag.appendChild(document.createTextNode(raw.slice(pos)));
    node.parentNode.replaceChild(frag, node);
    return true;
  }
  /* 属性值一次过（title / aria-label / data-tip 等悬浮即显，blur 对属性无效）：
   * 名称区间替换为别名，其余数值区间按位打点（保留分隔符与单位，形状仍可读）。
   * 必须一趟做完——分两趟会互相破坏：先打点会把项目名里的数字糊掉导致名称匹配不上，
   * 先换名又会让别名「客户12」里的数字被打点。重叠区间名称优先。 */
  function demoAttrText(t) {
    const ns = demoNameRanges(t) || [], gs = demoNumRanges(t) || [];
    if (!ns.length && !gs.length) return null;
    const pick = [];
    let i;
    for (i = 0; i < ns.length; i++) pick.push({ s: ns[i].s, e: ns[i].e, a: demoAlias(ns[i].kind, ns[i].real) });
    for (i = 0; i < gs.length; i++) {
      const r = gs[i];
      let dup = false;
      for (let j = 0; j < pick.length; j++) if (r.s < pick[j].e && pick[j].s < r.e) { dup = true; break; }
      if (!dup) pick.push({ s: r.s, e: r.e, a: t.slice(r.s, r.e).replace(/\d/g, '•') });
    }
    pick.sort(function (a, b) { return a.s - b.s; });
    let out = '', pos = 0;
    for (i = 0; i < pick.length; i++) {
      if (pick[i].s < pos) continue;
      out += t.slice(pos, pick[i].s) + pick[i].a;
      pos = pick[i].e;
    }
    return out === t ? null : out + t.slice(pos);
  }
  /* 只给命中过的元素打 data-dattr 标记，避免重扫；无命中的靠预筛，重扫成本可忽略 */
  function demoNameAttrs(root) {
    if (!root || root.nodeType !== 1 || !root.querySelectorAll || root.hasAttribute('data-dattr')) return;
    const els = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (!el.getAttribute || el.hasAttribute('data-dattr')) continue;
      let hit = false;
      for (let j = 0; j < DEMO_ATTRS.length; j++) {
        const a = DEMO_ATTRS[j], v = el.getAttribute(a);
        if (!v) continue;
        const nv = demoAttrText(v);
        if (nv == null) continue;
        DEMO.attrs.push({ el: el, a: a, v: v });
        el.setAttribute(a, nv);
        hit = true;
      }
      if (hit) el.setAttribute('data-dattr', '');
    }
  }

  const DEMO_SCOPE = '.wrap,#cust-drawer,#drill-drawer,#cmdk,#sa-tip,.ntf-panel';
  /* 名称先行、数值随后：别名（"客户07"）本身是整数形，会被裸整数规则误模糊，故数值遍历
   * 跳过 [data-dname] 子树 */
  function demoPass(root, fn) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const todo = [];
    let n;
    while ((n = w.nextNode())) {
      const p = n.parentNode;
      if (!p || (p.closest && p.closest('[data-dnum],[data-dname]'))) continue; /* 已包裹的不再处理 */
      if (p.nodeName === 'SCRIPT' || p.nodeName === 'STYLE' || p.nodeName === 'TEXTAREA' || p.nodeName === 'INPUT') continue;
      todo.push(n);
    }
    /* 先收集后替换：边遍历边改 DOM 会让 TreeWalker 在当前节点被移除后中断 */
    for (let i = 0; i < todo.length; i++) fn(todo[i]);
  }
  function demoWalk(root) {
    if (!root) return;
    if (root.nodeType === 1 && root.closest && root.closest('[data-dnum],[data-dname]')) return;
    demoNameAttrs(root);
    demoPass(root, demoNameText);
    demoPass(root, demoWrapText);
  }
  function demoScanAll() {
    if (DEMO.scanning) return;
    DEMO.scanning = true;
    try {
      const roots = document.querySelectorAll(DEMO_SCOPE);
      for (let i = 0; i < roots.length; i++) demoWalk(roots[i]);
    } finally { DEMO.scanning = false; }
  }
  function demoUnwrap() {
    const sps = document.querySelectorAll('[data-dnum]');
    for (let i = 0; i < sps.length; i++) {
      const sp = sps[i];
      if (sp.parentNode) sp.parentNode.replaceChild(document.createTextNode(sp.textContent), sp);
    }
    const nms = document.querySelectorAll('[data-dname]');
    for (let i = 0; i < nms.length; i++) {
      const sp = nms[i], o = DEMO.orig.get(sp);
      if (sp.parentNode) sp.parentNode.replaceChild(document.createTextNode(o == null ? sp.textContent : o), sp);
    }
    DEMO.orig.clear();
    for (let i = 0; i < DEMO.attrs.length; i++) {
      const r = DEMO.attrs[i];
      try { r.el.setAttribute(r.a, r.v); r.el.removeAttribute('data-dattr'); } catch (e) { /* 节点已脱离文档 */ }
    }
    DEMO.attrs.length = 0;
  }
  /* 动态内容兜底：live 层 / 抽屉 / ⌘K 结果 / 悬浮说明注入后即时包裹（自己插入的 span 由
   * [data-dnum] 跳过，不会循环触发） */
  function ensureDemoObserver() {
    if (DEMO.mo || typeof MutationObserver !== 'function') return;
    DEMO.mo = new MutationObserver(function (muts) {
      if (!demoOn()) return;
      for (let i = 0; i < muts.length; i++) {
        const add = muts[i].addedNodes;
        for (let j = 0; j < add.length; j++) {
          const n = add[j];
          if (n.nodeType === 3) {
            const p = n.parentNode;
            /* 名称命中会拆节点，剩下的片段由本次 replaceChild 触发的新 mutation 再走数值包裹 */
            if (p && p.closest && p.closest(DEMO_SCOPE) && !p.closest('[data-dnum],[data-dname]') && !demoNameText(n)) demoWrapText(n);
          } else if (n.nodeType === 1 && n.closest && n.closest(DEMO_SCOPE)) {
            demoWalk(n);
          }
        }
      }
    });
    DEMO.mo.observe(document.body, { childList: true, subtree: true });
  }
  function demoOn() {
    try { return localStorage.getItem(DEMO_KEY) === '1'; } catch (e) { return false; }
  }
  function demoApply(on) {
    document.documentElement.classList.toggle('demo', on);
    /* 演示态强制深色 / 退出时按用户选择重算（theme-boot 依据 sa.demo 判定，这里只触发） */
    const T = window.OW_THEME;
    if (T) T.set(T.mode());
    else document.documentElement.setAttribute('data-theme', on ? 'dark' : 'light');
    const btn = document.getElementById('demoBtn');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.innerHTML = (on ? DEMO_ICO_EYE_OFF : DEMO_ICO_SCREEN) + '<span class="mk-t">演示模式</span>';
      /* 名称进 data-tip（顶栏图标态），状态与快捷键留给读屏的 aria-label */
      btn.setAttribute('data-tip', on ? '演示模式 · 已开启' : '演示模式');
      btn.setAttribute('aria-label', (on
        ? '演示模式已开启：数值已模糊、客户名与项目名已替换为别名，点击退出'
        : '演示模式：模糊金额等数值，客户名与项目名替换为别名，结构说明保持清晰') + '（Shift+D）');
    }
    const badge = document.getElementById('demoBadge');
    if (badge) badge.hidden = !on;
    /* 每次开启重建词典：页面渲染后新增的 data-cust chip、桥接页 demoLearn 的名字都要收进来 */
    if (on) { DEMO.dict = null; demoScanAll(); } else demoUnwrap();
  }
  function demoSet(on) {
    try { if (on) localStorage.setItem(DEMO_KEY, '1'); else localStorage.removeItem(DEMO_KEY); } catch (e) { /* 隐私模式等：本会话内仍生效 */ }
    demoApply(on);
  }
  /* pageInit 渲染完成后调用（boot 内）：同步全量包裹 → 首帧即模糊；observer 兜底异步渲染 */
  function demoReady() {
    ensureDemoObserver();
    if (demoOn()) demoScanAll();
  }
  function initDemo() {
    const meta = document.querySelector('.topbar .meta');
    if (!meta) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'demoBtn';
    btn.className = 'pill dbtn';
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', function () { demoSet(!demoOn()); });
    /* 排在健康徽标前：搜索 → 演示模式 → 健康 → 新鲜度 → 账号；无健康徽标的页面锚定头像菜单前，保证头像最右 */
    meta.insertBefore(btn, meta.querySelector('#topHealth') || meta.querySelector('.uwrap') || null);
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.id = 'demoBadge';
    badge.className = 'demo-badge';
    badge.hidden = true;
    badge.innerHTML = DEMO_ICO_EYE_OFF + '<span>演示模式 · 数值已模糊 · 客户名与项目名已替换 · 点击退出</span>';
    badge.addEventListener('click', function () { demoSet(false); });
    document.body.appendChild(badge);
    demoApply(demoOn());
    ensureDemoObserver();
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'D' || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const t = e.target;
      if (t && t.closest && t.closest('input,textarea,select,[contenteditable="true"]')) return;
      e.preventDefault();
      demoSet(!demoOn());
    });
  }
  /* 同步先行（见段首注释）：只动 <html> 类；数值包裹 demoReady 在页面渲染后同步完成 */
  if (demoOn()) document.documentElement.classList.add('demo');

  /* ---------------- 对外契约 ---------------- */
  /* 对外契约：init/ready 由 core.js boot 回调；set/on/learn/text 经 window.SA 转发给页面；
   * numRanges/nameRanges/aliasText/attrText 是纯函数，供单测与渲染方复用（不再需要切源码） */
  window.OW_DEMO_UI = {
    init: initDemo, ready: demoReady, set: demoSet, on: demoOn,
    learn: demoLearn, text: demoText, alias: demoAlias, unalias: demoUnalias,
    numRanges: demoNumRanges, nameRanges: demoNameRanges, aliasText: demoAliasText,
    attrText: demoAttrText, collect: demoCollect, wrapText: demoWrapText
  };
  /* 同步先行（见段首注释）：只动 <html> 类；包裹在 core.js boot 的 ready() 里完成 */
})();
