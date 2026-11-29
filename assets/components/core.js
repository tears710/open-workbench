/* ============================================================
 * Open Workbench · core.js（多页共享运行时，零依赖）
 * 职责：工具函数 / SVG 图标 / 侧边导航 / ⌘K 命令面板 /
 *       客户画像抽屉（#/cust/ 深链）/ topbar 健康徽标 / 数据新鲜度
 * 数据契约：页面 <head> 以 <script src="data/*.js"> 注入全局快照
 *   window.__SA_DATA__      data/data.js     （探针聚合，含 _fetchedAt / daemons）
 *   window.__SA_HEALTH__    data/health.js   （三类健康快照：CLI / MCP / Cookie，顶栏徽标主源）
 *   window.__SYS_STATUS__   data/sysstatus.js（登录态快照，各项 checkedAt；env / datasource 状态列兜底）
 *   window.__OKR__          data/okr.js      （CRD OKR，含 _fetchedAt）
 *   window.__CUST_PROFILES__ / __CUST_POOL__ data/cust_profiles.js
 * ============================================================ */
(function () {
  'use strict';
  /* 无 JS 降级开关：页面 <head> 已先行标记；此处兜底，避免漏标页面套用静态清单布局 */
  try { document.documentElement.classList.add('ow-js'); } catch (e) { /* 非 DOM 环境忽略 */ }

  /* ---------------- 基础工具 ---------------- */
  function esc(s) {
    return (s == null ? '' : String(s)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* URL 白名单：快照/实时数据拼接进 href、window.open、iframe src 前过滤。
   * esc 只转义引号防属性逃逸，拦不住 javascript: 等危险协议，必须配合本函数。 */
  function safeUrl(u) {
    const s = String(u == null ? '' : u).trim();
    if (!s) return '#';
    if (/^https?:/i.test(s) || /^\/\//.test(s)) return s;
    if (/^(\/|\.{1,2}\/|#|\?)/.test(s)) return s;
    if (/^[a-z][a-z0-9+.\-]*:/i.test(s)) return '#';
    return s;
  }
  function wan(v) { if (v == null || v === '') return '—'; const n = +v; if (!isFinite(n)) return v; return (n / 10000).toFixed(2); }
  function fmtPct(v) { if (v == null || v === '') return '—'; const n = +v; if (!isFinite(n)) return v; return (n > 0 ? '+' : '') + (n * 100).toFixed(2) + '%'; }
  function stColor(st) { return st === 'ok' ? '#0f9d58' : (st === 'snapshot' || st === 'degraded') ? '#d97706' : st === 'unconfigured' ? '#6b7280' : '#e11d48'; }
  function stText(st) { return st === 'ok' ? '正常' : st === 'snapshot' ? '上次结果' : st === 'degraded' ? '降级' : st === 'offline' ? '离线' : st === 'error' ? '异常' : st === 'expired' ? '过期' : st === 'unconfigured' ? '未配置' : st || '—'; }
  function stTag(st) {
    if (st === 'ok') return '<span class="tag green">正常</span>';
    if (st === 'degraded' || st === 'snapshot' || st === 'paused') return '<span class="tag amber">' + (st === 'paused' ? '暂停' : '降级') + '</span>';
    if (st === 'unconfigured') return '<span class="tag tbd">未配置</span>';
    if (st === 'expired') return '<span class="tag" style="background:#fdecef;color:#e11d48">过期</span>';
    if (st === 'down' || st === 'error' || st === 'offline') return '<span class="tag" style="background:#fdecef;color:#e11d48">不可达</span>';
    return '<span class="tag tbd">未知</span>';
  }
  function healthCls(st) { return st === 'ok' ? 'green' : (st === 'down' || st === 'error' || st === 'offline') ? 'red' : 'amber'; }
  function healthLabel(st) { return st === 'ok' ? '正常' : (st === 'down' || st === 'error' || st === 'offline') ? '不可达' : st === 'expired' ? '过期' : st === 'unknown' ? '未知' : '降级'; }
  function relAge(ts) {
    const t = ts ? new Date(String(ts).replace(' ', 'T')) : null;
    if (!t || isNaN(t.getTime())) return { cls: 'bad', text: '—' };
    const m = Math.floor((Date.now() - t.getTime()) / 60000);
    if (m < 1) return { cls: 'ok', text: '刚刚' };
    if (m < 60) return { cls: 'ok', text: m + ' 分钟前' };
    const h = Math.floor(m / 60);
    if (h < 24) return { cls: 'ok', text: h + ' 小时前' };
    const d = Math.floor(h / 24);
    if (d < 30) return { cls: 'warn', text: d + ' 天前' };
    return { cls: 'bad', text: Math.floor(d / 30) + ' 个月前' };
  }
  function relAgeMs(ms) {
    const n = +ms;
    if (!isFinite(n) || n <= 0) return { cls: 'bad', text: '—' };
    const m = Math.floor((Date.now() - n) / 60000);
    if (m < 1) return { cls: 'ok', text: '刚刚' };
    if (m < 60) return { cls: 'ok', text: m + ' 分钟前' };
    const h = Math.floor(m / 60);
    if (h < 24) return { cls: 'ok', text: h + ' 小时前' };
    const d = Math.floor(h / 24);
    if (d < 30) return { cls: 'warn', text: d + ' 天前' };
    return { cls: 'bad', text: Math.floor(d / 30) + ' 个月前' };
  }

  /* ---------------- Icon system（lucide 风格内联 SVG） ---------------- */
  const ICONS = {
    compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
    building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M16 6h.01M12 6h.01M8 10h.01M16 10h.01M12 10h.01M8 14h.01M16 14h.01M12 14h.01"/>',
    building2: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4M10 10h4M10 14h4M10 18h4"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><path d="M6 6h.01M6 18h.01"/>',
    satellite: '<path d="M13 7 9 3 5 7l4 4"/><path d="m17 11 4 4-4 4-4-4"/><path d="m8 12 4 4 6-6-4-4Z"/><path d="m16 8 3-3"/><path d="M9 21a6 6 0 0 0-6-6"/>',
    hexagon: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8M16 17H8M10 9H8"/>',
    cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
    rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
    github: '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>',
    id: '<path d="M16 10h2"/><path d="M16 14h2"/><path d="M6.17 15a3 3 0 0 1 5.66 0"/><circle cx="9" cy="11" r="2"/><rect x="2" y="5" width="20" height="14" rx="2"/>',
    cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
    key: '<path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
    database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
    book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    shuffle: '<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/>',
    bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    cart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
    trend: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
    home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    'git-branch': '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    command: '<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>',
    'ext-link': '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    radar: '<path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><path d="M12 18h.01"/><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
    'list-checks': '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8M13 12h8M13 18h8"/>',
    calendar: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'
  };
  function svgIcon(name, cls) {
    const p = ICONS[name] || ICONS['arrow-right'];
    return '<svg ' + (cls ? 'class="' + cls + '" ' : '') + 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }
  const EMOJI_MAP = {
    '🧭': 'compass', '🏛': 'building', '📊': 'chart', '🔧': 'wrench', '💬': 'message', '🔌': 'plug', '🌐': 'globe',
    '🖥': 'server', '🛰': 'satellite', '⬡': 'hexagon', '🌍': 'globe', '🏢': 'building2', '📑': 'file', '☁': 'cloud',
    '🚀': 'rocket', '🐙': 'github', '🪪': 'id', '🧮': 'cpu', '🔑': 'key', '◱': 'database', '📚': 'book', '🔐': 'lock',
    '🔀': 'shuffle', '🤖': 'bot', '🐾': 'zap', '📨': 'mail', '🛒': 'cart', '📈': 'trend', '🏠': 'home', '👤': 'user',
    '🛡': 'shield', '🅰': 'git-branch', '🎯': 'target', '🚩': 'flag'
  };
  function icoHtml(e, cls) {
    const key = String(e == null ? '' : e).replace(/\uFE0F/g, '').trim();
    return EMOJI_MAP[key] ? svgIcon(EMOJI_MAP[key], cls) : esc(String(e == null ? '' : e));
  }

  /* ---------------- 功能说明 icon + 悬浮提示（全站） ----------------
   * 静态页写法：<span class="ti" tabindex="0" data-tip="说明文案"></span>（图标由 CSS mask 渲染，
   * 文案内 \n 换行）；富文本长说明：触发元素 data-tip-html="#模板id"，模板为页内 <div id="模板id" hidden>…</div>。
   * 动态渲染用 S.tipIcon(text) / S.tipChip(label, text)。悬停 / 键盘聚焦显示，移出 180ms 隐藏，
   * 气泡本身可悬停滚动阅读（长文），滚动 / 缩放窗口时跟随锚点重定位。 */
  function tipIcon(text, label) {
    return '<span class="ti" tabindex="0" aria-label="' + esc(label || '功能说明') + '" data-tip="' + esc(text) + '"></span>';
  }
  function tipChip(label, tip) {
    return '<button type="button" class="tipchip" aria-label="' + esc(label) + '" data-tip="' + esc(tip) + '"><span class="ti" aria-hidden="true"></span>' + esc(label) + '</button>';
  }
  const TIP = { el: null, cur: null, hideT: 0 };
  function tipShow(node) {
    clearTimeout(TIP.hideT);
    if (TIP.cur === node && TIP.el.classList.contains('on')) return;
    TIP.cur = node;
    const src = node.getAttribute('data-tip-html');
    if (src) {
      const tpl = document.querySelector(src);
      TIP.el.innerHTML = tpl ? tpl.innerHTML : '';
    } else {
      TIP.el.textContent = node.getAttribute('data-tip') || '';
    }
    TIP.el.classList.add('on');
    tipPlace();
  }
  function tipPlace() {
    if (!TIP.cur || !TIP.el) return;
    const r = TIP.cur.getBoundingClientRect();
    const w = TIP.el.offsetWidth, h = TIP.el.offsetHeight;
    const x = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    const below = r.bottom + 8;
    const y = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 8) : below;
    TIP.el.style.left = x + 'px';
    TIP.el.style.top = y + 'px';
  }
  function tipHide() {
    clearTimeout(TIP.hideT);
    if (TIP.el) TIP.el.classList.remove('on');
    TIP.cur = null;
  }
  function tipHideSoon() {
    clearTimeout(TIP.hideT);
    TIP.hideT = setTimeout(tipHide, 180);
  }
  function initTip() {
    TIP.el = document.createElement('div');
    TIP.el.id = 'sa-tip';
    TIP.el.setAttribute('role', 'tooltip');
    document.body.appendChild(TIP.el);
    document.addEventListener('mouseover', function (e) {
      const t = e.target.closest ? e.target.closest('[data-tip],[data-tip-html]') : null;
      if (t) { tipShow(t); return; }
      if (TIP.cur && !TIP.el.contains(e.target)) tipHideSoon();
    });
    document.addEventListener('mouseout', function (e) {
      if (TIP.cur && !e.relatedTarget) tipHideSoon(); /* 移出窗口：无后续 mouseover 兜底 */
    });
    TIP.el.addEventListener('mouseenter', function () { clearTimeout(TIP.hideT); });
    TIP.el.addEventListener('mouseleave', tipHideSoon);
    document.addEventListener('focusin', function (e) {
      const t = e.target.closest ? e.target.closest('[data-tip],[data-tip-html]') : null;
      if (t) tipShow(t); else tipHideSoon();
    });
    document.addEventListener('focusout', tipHideSoon);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') tipHide(); });
    window.addEventListener('resize', function () { if (TIP.cur) tipPlace(); });
    document.addEventListener('scroll', function () { if (TIP.cur) tipPlace(); }, true);
  }

  /* ---------------- 页面导航（单点定义 · 产品域） ----------------
   * 左栏只渲染 MODULES（产品域），域内页面收进顶部 Tab 条（initModuleTabs）。
   * grp → 所属域 id；tab:false → 不进域内 Tab 条（配置页 / 助手页 / 系统页），仅 ⌘K 与头像菜单可达。
   * 域内可见页全隐藏时域入口一并隐藏；system 域 hidden 不进侧栏，统一由头像菜单与 ⌘K 承载。 */
  const MODULES = [
    { id: 'cockpit', t: '驾驶舱', ico: '◎', d: '今天先看什么：待办清单、指标快照、今日行动与团队动态', pages: ['index', 'todo'] },
    { id: 'comm', t: '沟通协作', ico: '✉', d: '谁在等我：待回复、钉钉与微信三渠道', pages: ['msgcenter', 'dingtalk', 'wechat', 'reply-workflow'] },
    { id: 'knowledge', t: '知识资产', ico: '▤', d: '找答案：工作台问答、多源知识库检索与个人助手；专题认知页由插件市场按需安装', pages: ['ask', 'kb', 'pet'] },
    { id: 'ontology', t: '本体管理', ico: '⌬', d: '把人、客户、项目、群组与关系边沉淀成可查询的个人本体', pages: ['ontology'] },
    { id: 'cases', t: '案例库', ico: '⌸', d: '多源案例与素材汇总：统一库叠加解决方案、行业专题、产品案例与案例索引', pages: ['cases', 'industry', 'qwc', 'intel'] },
    { id: 'system', t: '系统', ico: '⚙', d: '插件中心 / 健康 / 日志合并为一个系统工作台（头像菜单 / 左下角 / ⌘K 可达）', pages: ['plugins', 'arch', 'health', 'logs', 'setup', 'profile', 'settings', 'access'], hidden: true }
  ];
  const MODULE_T = {};      /* 域 id → 域标题 */
  const MODULE_NAMES = {};  /* 域标题集合（cmdk 默认视图判定） */
  /* ---------------- 界面语言（壳与导航） ----------------
   * 词典在 assets/i18n.js（window.OW_I18N）；缺词回落中文原文。
   * 语言优先级：?lang= 参数（会记住）> localStorage > 默认中文。 */
  const I18N = (typeof window !== 'undefined' && window.OW_I18N) || {};
  function currentLang() {
    try {
      const q = new URLSearchParams(location.search).get('lang');
      if (q === 'en-US' || q === 'zh-CN') {
        try { localStorage.setItem('ow-lang', q); } catch (e) { /* file:// 或隐私模式 */ }
        return q;
      }
    } catch (e) { /* 非浏览器环境 */ }
    try { return localStorage.getItem('ow-lang') === 'en-US' ? 'en-US' : 'zh-CN'; } catch (e) { return 'zh-CN'; }
  }
  function tr(section, key, fallback) {
    const l = I18N[currentLang()];
    return (l && l[section] && l[section][key]) || fallback;
  }
  function langHref() {
    const next = currentLang() === 'en-US' ? 'zh-CN' : 'en-US';
    try { return location.pathname.replace(/^.*\//, '') + '?lang=' + encodeURIComponent(next) + (location.hash || ''); }
    catch (e) { return '?lang=' + encodeURIComponent(next); }
  }
  function localizeTitles(list, section) {
    const l = I18N[currentLang()];
    if (!l || !l[section]) return;
    list.forEach(function (x) { if (l[section][x.id]) x.t = l[section][x.id]; });
  }
  localizeTitles(MODULES, 'modules');
  MODULES.forEach(function (m) { MODULE_T[m.id] = m.t; MODULE_NAMES[m.t] = 1; });
  const PAGES = [
    { id: 'index', file: 'index.html', t: '驾驶舱', ico: '◎', grp: 'cockpit' },
    { id: 'todo', file: 'todo.html', t: '待办清单', ico: '☑', cap: 'todo', grp: 'cockpit' },
    { id: 'msgcenter', file: 'msgcenter.html', t: '消息中心', ico: '✉', grp: 'comm' },
    { id: 'dingtalk', file: 'dingtalk.html', t: '钉钉办公', ico: '❖', cap: 'dingtalk', grp: 'comm' },
    { id: 'wechat', file: 'wechat.html', t: '微信办公', ico: '✆', cap: 'wechat', grp: 'comm' },
    { id: 'reply-workflow', file: 'reply-workflow.html', t: '回复工作流', ico: '⎇', tab: false, grp: 'comm' },
    { id: 'ask', file: 'ask.html', t: '工作台问答', ico: '◐', grp: 'knowledge' },
    { id: 'kb', file: 'kb.html', t: '知识库', ico: '▤', cap: 'kb', grp: 'knowledge' },
    { id: 'ontology', file: 'ontology.html', t: '本体管理', ico: '⌬', cap: 'ontology', grp: 'ontology' },
    { id: 'cases', file: 'cases.html', t: '案例库', ico: '⌸', cap: 'cases', grp: 'cases' },
    /* 案例库的两个子库不再是独立页面：作为 cases.html 的库面板存在，file 自带 #/<id>，
     * 子库条与 ⌘K 点击都是同页切面板（不重载）；cap / 插件开关仍按各自 id 生效 */
    { id: 'industry', file: 'cases.html#/industry', t: '行业专题', ico: '⧉', cap: 'industry', grp: 'cases', sub: 'cases' },
    { id: 'qwc', file: 'cases.html#/qwc', t: '产品案例', ico: '◫', cap: 'qwc', grp: 'cases', sub: 'cases' },
    { id: 'intel', file: 'cases.html#/intel', t: '案例索引', ico: '⌗', cap: 'intel', grp: 'cases', sub: 'cases' },
    { id: 'pet', file: 'pet.html', t: '小橙', ico: '◕', tab: false, grp: 'knowledge' },
    { id: 'plugins', file: 'plugins.html', t: '插件中心', ico: '⇱', tab: false, grp: 'system' },
    { id: 'arch', file: 'arch.html', t: '数据流架构', ico: '⤳', tab: false, grp: 'system' },
    { id: 'health', file: 'health.html', t: '系统健康', ico: '◱', grp: 'system' },
    { id: 'logs', file: 'logs.html', t: '日志审计', ico: '≣', grp: 'system' },
    { id: 'setup', file: 'setup.html', t: '接入向导', ico: '🧭', tab: false, grp: 'system' },
    { id: 'profile', file: 'profile.html', t: '个人中心', ico: '◉', tab: false, grp: 'system' },
    { id: 'settings', file: 'settings.html', t: '系统设置', ico: '⚙', tab: false, grp: 'system' },
    { id: 'access', file: 'access.html', t: '访问与设备', ico: '🛡', tab: false, grp: 'system' }
  ];
  localizeTitles(PAGES, 'pages');
  const PAGE_BY_ID = {};
  PAGES.forEach(function (p) { PAGE_BY_ID[p.id] = p; });
  function pageOf(id) { return PAGE_BY_ID[id] || null; }
  function moduleOf(id) {
    return MODULES.filter(function (m) { return m.pages.indexOf(id) >= 0; })[0] || null;
  }
  /* 产品域插件状态（data/_caps.js modules 段）：关闭 / 卸载后整域不进导航，域内页面一并不再直达。
   * 旧快照没有 modules 字段时一律视为呈现，行为与插件化之前一致。 */
  function moduleState(id) { return (CAPS && CAPS.modules && CAPS.modules[id]) || null; }
  function moduleVisible(id) {
    const st = moduleState(id);
    return !st || st.visible !== false;
  }
  function modulePages(m) {
    return m.pages.map(pageOf).filter(function (p) { return p && pageVisible(p.id); });
  }
  function moduleTabs(m) {
    /* 子库页（sub）不进一级 Tab 条，统一收在父页的第二级条里 */
    return modulePages(m).filter(function (p) { return p.tab !== false && !p.sub; });
  }
  function subPagesOf(id) {
    return PAGES.filter(function (p) { return p.sub === id && p.tab !== false && pageVisible(p.id); });
  }
  /* 办公场景价值头：总览三页面向负责人，其余页面在顶部用价值语言说明「这一页能解决什么」。
   * pts 固定三维：价值 / 提效 / 风控；up 指向该场景汇入的总览页；
   * k 仅存英文后缀，前缀取所在产品域名（MODULE_T），菜单域名与 kicker 单点对齐。 */
  const SCENE_VALUE = {
    todo: { k: 'TODO', up: 'index', t: '把散在各处的待办，收成今天该做的一件事', d: '钉钉 @我、待回复、聊天任务、审批与任务中心汇成一条清单，按逾期 / 今天 / 本周排开，日历视图看未来安排。',
      pts: ['多个入口的待办不再靠记忆拼接', '逾期与今日事项优先露出', '完成与忽略本地留痕，随时可放回'] },
    dingtalk: { k: 'DINGTALK', up: 'index', t: '把群聊里的信号变成可跟进的事项', d: '活跃群聊自动归户，待办候选从对话中识别，消息内容只存本机。',
      pts: ['群聊沟通热度按对象维度可见', '待办自动识别，跟进不漏项', '消息内容不出本机，数据可控'] },
    wechat: { k: 'WECHAT', up: 'index', t: '微信里的日常沟通，同样纳入统一视野', d: '微信群聊与钉钉同一口径归户，与我有关的消息集中呈现，数据全程不出本机。',
      pts: ['双渠道沟通统一归户', '与我有关的消息集中处理', '本机处理、不联网，不留外泄口'] },
    msgcenter: { k: 'RESPONSE', up: 'index', t: '谁在等我回复，一个入口看全', d: '微信与钉钉的待回复汇成一条按紧急度排序的收件流，可结合对象上下文生成回复建议。',
      pts: ['重要消息不遗漏，响应更及时', '回复建议参考对象画像与历史上下文', '正文不出本机，发送前由本人逐条确认'] },
    kb: { k: 'KNOWLEDGE', up: 'index', t: '一次提问，检索全部可用知识', d: '多个知识库并发检索、融合排序，AI 总结附带引用出处，只读不写回。',
      pts: ['分散的经验与资料变成可复用能力', '免逐库翻找，答案集中给出', '结论附出处，可核对、可追溯'] },
    ontology: { k: 'ONTOLOGY', up: 'index', t: '把人、客户、项目的关系沉淀为组织资产', d: '从日常协作中自动构建关系图谱，机器构建与人工整理并存。',
      pts: ['关系网络不随人员变动而流失', '找谁协同有据可查', '每次修改经校验与审计，可回溯'] },
    cases: { k: 'CASES', up: 'index', t: '让成功方案沉淀下来、复用出去', d: '已发布的方案与演示材料统一汇总，对外与内部材料分级标注。',
      pts: ['成功经验可复制到同类客户', '快速找到同类案例与方案', '对外可用材料明确标识，内部材料不外流'] },
    industry: { k: 'INDUSTRY', up: 'cases', t: '把行业理解变成可复用的方案素材', d: '历史工作、行业案例与现场记录收在一页：方向分布、厂商实践与客户证据放在同一个上下文里。',
      pts: ['按方向沉淀可复用的行业判断', '厂商实践与量化结果一处可查', '现场素材本机浏览，对外有边界'] },
    qwc: { k: 'PRODUCT CASES', up: 'cases', t: '把产品官方案例变成随手可用的素材', d: '产品官方案例库的本地镜像：场景提示词、还原产物与效果 GIF 直接看，客户级 PPT、案例卡与逐字稿按客户归档。',
      pts: ['场景先看效果，再决定做不做', '提示词原样保留，制作同款少走一轮探索', '对外素材按客户口径标注，避免误用'] },
    intel: { k: 'CASE INDEX', up: 'cases', t: '做 PPT 时，先在这里找到能引用的证据', d: '跨来源的案例索引：每条只留主体、可引用事实与索引地址，数字带口径与时点，来源按访问级别标注。',
      pts: ['找案例从翻材料变成一次筛选', '引用块直接带口径与出处，减少核对', 'A / B / C 分级，对外使用边界清楚'] },
    hub: { k: 'CASE HUB', up: 'index', t: '所有案例，一个找法', d: '发布材料、产品资料、内部证据与行业案例收进同一个筛选器：按客户 / 行业找素材，按口径判断能不能对外讲，按形态直达用法。',
      pts: ['找素材不再先想进哪个库', '客户 / 行业 / 口径一次筛到位', '可复现 Demo 与发布材料直达用法'] }
  };
  const SV_DIMS = ['价值', '提效', '风控'];
  /* 默认压成一行标题，把首屏留给数据；价值说明按需展开，不跨页记忆——记住展开会让 30 页一起撑高。 */
  let svEl = null, svId = '';
  /* 价值头按场景 id 渲染：合并页（案例库三库同页）切库时用 sceneSet 换成该库的价值口径 */
  function renderSceneValue(id) {
    /* 原子闸门：scene-value 未登记（旧快照）或已关闭时整段不渲染 */
    const st = atomState('scene-value');
    if (!st || st.enabled === false) return;
    const sv = SCENE_VALUE[id];
    const host = document.querySelector('.wrap');
    if (!sv || !host) return;
    const min = svEl ? svEl.classList.contains('min') : true; /* 同页切库（案例库三库）保持当前开合 */
    const page = pageOf(id);
    const kicker = page && MODULE_T[page.grp] ? MODULE_T[page.grp] + ' · ' + sv.k : sv.k;
    const pid = document.body.dataset.page || '';
    const up = sv.up && sv.up !== pid ? pageOf(sv.up) : null;
    const tgLabel = min ? '展开价值说明' : '收起价值说明';
    const el = document.createElement('header');
    el.className = 'sv-hero' + (min ? ' min' : '');
    el.setAttribute('aria-label', '场景价值');
    el.innerHTML = '<div class="sv-main"><span class="sv-kicker">' + esc(kicker) + '</span>'
      + '<h3>' + esc(sv.t) + '</h3><p>' + esc(sv.d) + '</p>'
      + (up ? '<a class="sv-up" href="' + up.file + '">汇入「' + esc(up.t) + '」 →</a>' : '') + '</div>'
      + '<ul class="sv-pts">' + sv.pts.map(function (v, i) {
        return '<li><b>' + SV_DIMS[i] + '</b><span>' + esc(v) + '</span></li>';
      }).join('') + '</ul>'
      + '<button class="sv-tg" type="button" aria-expanded="' + (min ? 'false' : 'true') + '" aria-label="' + tgLabel + '" title="' + tgLabel + '">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg></button>';
    const tg = el.querySelector('.sv-tg');
    tg.addEventListener('click', function () {
      const next = !el.classList.contains('min');
      el.classList.toggle('min', next);
      const label = next ? '展开价值说明' : '收起价值说明';
      tg.setAttribute('aria-expanded', next ? 'false' : 'true');
      tg.setAttribute('aria-label', label);
      tg.title = label;
    });
    if (svEl && svEl.parentNode) svEl.parentNode.replaceChild(el, svEl);
    else host.insertBefore(el, host.firstChild);
    svEl = el;
    svId = id;
  }
  function initSceneValue() { renderSceneValue(document.body.dataset.page || ''); }
  function sceneSet(id) { if (id && id !== svId && SCENE_VALUE[id]) renderSceneValue(id); }
  /* ---------------- 吸顶偏移与滚动区可达性 ----------------
   * 页面整段滚动后，吸顶件（.topbar / .modtabs / 页内 .ptabs）与锚点偏移都依赖顶栏实测高度：
   * 窄屏顶栏会换行（390px 下实测 ~145px），不能写死数值。 */
  function initTopbarVar() {
    const tb = document.querySelector('.topbar');
    if (!tb) return;
    const set = function () {
      document.documentElement.style.setProperty('--tb-h', tb.offsetHeight + 'px');
    };
    set();
    if (window.ResizeObserver) new ResizeObserver(set).observe(tb);
    else window.addEventListener('resize', set, { passive: true });
  }
  /* 卡片内保留的少量内滚容器（宽表 / 长列表）必须能被键盘进入，否则键盘用户看不到后面的行。
   * 页面脚本在 pageInit 及之后陆续渲染，故按「溢出才标」多轮扫描；只给真能滚的容器加 tab 停靠点，
   * 免得不溢出的列表白占一个 Tab 位。 */
  const SCROLL_SEL = '.ctbl-wrap,.list,.home-list,.am-body,.kbs-opts';
  function markScrollRegion(el) {
    if (el.hasAttribute('tabindex')) return;
    if (el.scrollHeight <= el.clientHeight + 2 && el.scrollWidth <= el.clientWidth + 2) return;
    el.setAttribute('tabindex', '0');
    if (!el.getAttribute('role')) el.setAttribute('role', 'region');
    if (!el.getAttribute('aria-label')) {
      const sec = el.closest('section,.card');
      const h = sec && sec.querySelector('.sec-h h3,.lead b,h3,h4');
      const root = el.closest('.pt-root');
      const tab = !h && root && root.querySelector('.pt-tab.active');
      const t = h || tab;
      el.setAttribute('aria-label', t ? (t.textContent || '').trim().slice(0, 24) : '可滚动数据区');
    }
  }
  function scanScrollRegions() {
    Array.prototype.forEach.call(document.querySelectorAll(SCROLL_SEL), markScrollRegion);
  }
  function initScrollRegions() {
    scanScrollRegions();
    /* 数据渲染后内容才撑高的容器：补扫两轮，覆盖桥取数（实测 1~2s 内落定） */
    setTimeout(scanScrollRegions, 600);
    setTimeout(scanScrollRegions, 1800);
  }
  /* ---------------- 双浮层导航（rail + 悬浮面板） ----------------
   * rail 只放域图标；点击 / 悬浮 / 键盘展开右侧面板，面板列域内可见页面。
   * 时序与账号菜单一致：悬浮 120ms 开 / 250ms 关；点击钉住，Esc 或外点关闭。
   * 面板挂在 body：.side 的 backdrop-filter 会成为 fixed 子元素的包含块。 */
  const NAVP = { open: '', pinned: false, tOpen: null, tClose: null, groups: {}, cur: '', rail: null, panel: null };

  function navGroups() {
    const cur = document.body.dataset.page || 'index';
    const out = [];
    MODULES.forEach(function (m) {
      if (m.hidden) return;
      if (!moduleVisible(m.id)) return;
      const items = modulePages(m);
      if (!items.length) return;
      out.push({
        id: m.id, t: m.t, ico: m.ico, d: m.d,
        items: items,
        land: moduleTabs(m)[0] || items[0],
        active: items.some(function (p) { return p.id === cur; })
      });
    });
    /* 新页面忘配域时兜底收录在末尾，避免静默从菜单消失 */
    const orphan = PAGES.filter(function (p) {
      return p.tab !== false && pageVisible(p.id) && !moduleOf(p.id);
    });
    if (orphan.length) out.push({
      id: '__orphan', t: tr('ui', 'ungrouped', '未归类'), ico: '•', d: tr('ui', 'ungrouped', '未归类'),
      items: orphan, land: orphan[0],
      active: orphan.some(function (p) { return p.id === cur; })
    });
    return out;
  }
  function navPanelEl() {
    if (NAVP.panel) return NAVP.panel;
    let p = document.getElementById('nav-panel');
    if (!p) {
      p = document.createElement('div');
      p.id = 'nav-panel';
      p.className = 'nav-panel';
      p.setAttribute('role', 'menu');
      p.setAttribute('aria-label', tr('ui', 'workGroups', '工作域'));
      p.setAttribute('aria-hidden', 'true');
      document.body.appendChild(p);
    }
    NAVP.panel = p;
    return p;
  }
  function navPanelHtml(g) {
    return '<div class="np-h"><b>' + esc(g.t) + '</b><span>' + esc(g.d) + '</span></div>'
      + g.items.map(function (p) {
        const on = p.id === NAVP.cur;
        return '<a role="menuitem"' + (on ? ' class="active"' : '') + ' href="' + esc(safeUrl(p.file)) + '" tabindex="-1"'
          + (on ? ' aria-current="page"' : '') + '>'
          + '<span class="ico" aria-hidden="true">' + p.ico + '</span><span>' + esc(p.t) + '</span></a>';
      }).join('');
  }
  function navOpen(id, pin, focusFirst) {
    const g = NAVP.groups[id];
    if (!g) return;
    clearTimeout(NAVP.tOpen); clearTimeout(NAVP.tClose);
    if (pin) NAVP.pinned = true;
    const panel = navPanelEl();
    panel.innerHTML = navPanelHtml(g);
    NAVP.open = id;
    panel.classList.add('on');
    panel.setAttribute('aria-hidden', 'false');
    Array.prototype.forEach.call(NAVP.rail.querySelectorAll('[data-nav]'), function (a) {
      a.setAttribute('aria-expanded', a.dataset.nav === id ? 'true' : 'false');
    });
    if (focusFirst) { const f = panel.querySelector('[role="menuitem"]'); if (f) f.focus(); }
    const act = panel.querySelector('[aria-current="page"]');
    if (act && act.scrollIntoView) { try { act.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 老浏览器忽略 */ } }
  }
  function navClose(refocus) {
    clearTimeout(NAVP.tOpen); clearTimeout(NAVP.tClose);
    if (!NAVP.open) return;
    const id = NAVP.open;
    NAVP.open = ''; NAVP.pinned = false;
    if (NAVP.panel) { NAVP.panel.classList.remove('on'); NAVP.panel.setAttribute('aria-hidden', 'true'); }
    if (NAVP.rail) Array.prototype.forEach.call(NAVP.rail.querySelectorAll('[data-nav]'), function (a) { a.setAttribute('aria-expanded', 'false'); });
    if (refocus && NAVP.rail) { const a = NAVP.rail.querySelector('[data-nav="' + id + '"]'); if (a) a.focus(); }
  }
  function navScheduleClose() {
    if (NAVP.open && !NAVP.pinned && !NAVP.tClose) NAVP.tClose = setTimeout(function () { navClose(false); }, 250);
  }
  function initNavRail() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    const panel = navPanelEl();
    if (NAVP.rail === nav) return;
    NAVP.rail = nav;
    nav.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      const a = e.target.closest('[data-nav]');
      if (!a) return;
      clearTimeout(NAVP.tClose); clearTimeout(NAVP.tOpen);
      const id = a.dataset.nav;
      if (NAVP.open === id) return;
      /* 已展开时换域原地替换内容；未展开才等 120ms，避免扫过整条 rail 时闪面板 */
      if (NAVP.open) { navOpen(id, false); return; }
      NAVP.tOpen = setTimeout(function () { navOpen(id, false); }, 120);
    });
    nav.addEventListener('pointerleave', function (e) {
      if (e.pointerType === 'touch') return;
      clearTimeout(NAVP.tOpen);
      navScheduleClose();
    });
    panel.addEventListener('pointerenter', function () { clearTimeout(NAVP.tClose); clearTimeout(NAVP.tOpen); });
    panel.addEventListener('pointerleave', navScheduleClose);
    nav.addEventListener('click', function (e) {
      const a = e.target.closest('[data-nav]');
      if (!a) return;
      /* 窄屏抽屉的域项保持跳转落地页 */
      if (window.matchMedia('(max-width:900px)').matches) return;
      e.preventDefault();
      const id = a.dataset.nav;
      if (NAVP.open === id && NAVP.pinned) navClose(false);
      else navOpen(id, true);
    });
    nav.addEventListener('keydown', function (e) {
      const its = Array.prototype.slice.call(nav.querySelectorAll('[data-nav]'));
      if (!its.length) return;
      const i = its.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (its[(i + 1) % its.length] || its[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (its[(i - 1 + its.length) % its.length] || its[0]).focus(); }
      else if (e.key === 'Home') { e.preventDefault(); its[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); its[its.length - 1].focus(); }
      else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) { e.preventDefault(); navOpen(its[i].dataset.nav, true, true); }
    });
    panel.addEventListener('keydown', function (e) {
      const its = Array.prototype.slice.call(panel.querySelectorAll('[role="menuitem"]'));
      if (!its.length) return;
      const i = its.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (its[(i + 1) % its.length] || its[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (its[(i - 1 + its.length) % its.length] || its[0]).focus(); }
      else if (e.key === 'Home') { e.preventDefault(); its[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); its[its.length - 1].focus(); }
      else if (e.key === 'Tab') navClose(false);
      else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) { e.preventDefault(); its[i].click(); }
    });
    document.addEventListener('click', function (e) {
      if (!NAVP.open) return;
      if (nav.contains(e.target) || panel.contains(e.target)) return;
      navClose(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && NAVP.open) { e.stopPropagation(); navClose(true); }
    }, true);
    window.addEventListener('resize', function () {
      if (window.matchMedia('(max-width:900px)').matches && NAVP.open) navClose(false);
    });
  }
  function renderNav() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    NAVP.cur = document.body.dataset.page || 'index';
    NAVP.groups = {};
    const groups = navGroups();
    nav.innerHTML = groups.length ? groups.map(function (g) {
      NAVP.groups[g.id] = g;
      return '<a class="rail-item' + (g.active ? ' active' : '') + '" href="' + esc(safeUrl(g.land.file)) + '"'
        + ' data-nav="' + esc(g.id) + '" title="' + esc(g.t + ' · ' + g.d) + '" aria-label="' + esc(g.t) + '"'
        + ' aria-haspopup="menu" aria-expanded="false" aria-controls="nav-panel"'
        + (g.active ? ' aria-current="page"' : '') + '>'
        + '<span class="ico" aria-hidden="true">' + g.ico + '</span><span class="nv-t">' + esc(g.t) + '</span></a>';
    }).join('') : '<div class="nav-grp">' + tr('ui', 'workGroups', '工作域') + '</div>';
    initNavRail();
  }
  /* 域内 Tab 条：进入域内任一页面时，在 topbar 下横向列出同域页面。
   * 单页域 / 配置页（tab:false）不渲染；system 域虽不进侧栏，但其运维两页（系统健康 / 日志审计）
   * 在这里合并成同一个「系统」工作台，左侧加域标签补位侧栏缺失的归属感。 */
  function initModuleTabs() {
    const pid = document.body.dataset.page || '';
    const m = moduleOf(pid);
    const cur = pageOf(pid);
    if (!m || !cur || cur.tab === false) return;
    const tabs = moduleTabs(m);
    const main = document.querySelector('.main');
    const topbar = main && main.querySelector('.topbar');
    if (!main || !topbar) return;
    let anchor = topbar;
    if (tabs.length >= 2) {
      const bar = document.createElement('nav');
      bar.className = 'modtabs';
      bar.setAttribute('aria-label', m.t + ' · ' + tr('ui', 'inDomain', '域内导航'));
      bar.innerHTML = '<div class="modtabs-in">'
        + (m.hidden ? '<span class="modtabs-tag" aria-hidden="true">' + esc(m.t) + '</span>' : '')
        + tabs.map(function (p) {
          return '<a class="modtab' + (p.id === pid ? ' active' : '') + '" href="' + p.file + '"'
            + (p.id === pid ? ' aria-current="page"' : '') + '>'
            + '<span class="ico" aria-hidden="true">' + p.ico + '</span><span>' + esc(p.t) + '</span></a>';
        }).join('') + '</div>';
      topbar.insertAdjacentElement('afterend', bar);
      anchor = bar;
    }
    /* 第二级：案例库下设子库（行业专题 / 产品案例 / 案例索引）。子库已并进父页做库面板，
     * 所以这一条就是「多选一切换器」：父库自己也是可点项，子库 href 自带 #/<id>，
     * 同页点击只改 hash（不重载）由父页脚本切面板；active 由 syncSubNav 跟随 hash。
     * 案例库是单页域，没有一级域内 Tab 时仍要渲染这一条。 */
    const fam = cur.sub || (subPagesOf(pid).length ? pid : '');
    if (!fam) return;
    const kids = subPagesOf(fam);
    const host = pageOf(fam);
    if (!kids.length || !host) return;
    const sub = document.createElement('nav');
    sub.className = 'modtabs sub';
    sub.setAttribute('aria-label', host.t + ' · ' + tr('ui', 'shelf', '库切换'));
    sub.innerHTML = '<div class="modtabs-in">'
      + [host].concat(kids).map(function (p) {
        return '<a class="modtab" data-page="' + esc(p.id) + '" href="' + esc(safeUrl(p.file)) + '">'
          + '<span class="ico" aria-hidden="true">' + p.ico + '</span><span>' + esc(p.t) + '</span></a>';
      }).join('') + '</div>';
    anchor.insertAdjacentElement('afterend', sub);
    syncSubNav();
    window.addEventListener('hashchange', syncSubNav);
  }
  /* 当前库取自 hash 首段（#/qwc、#/industry/work/x 都算）；hash 不是本族页面时回落 body[data-page]，
   * 免得 #/case/<id>、#/vid/<id> 这类详情深链把整条切换器的选中态清空 */
  function hashLib() {
    const m = /^#\/([a-z][a-z0-9-]*)(?:[/?]|$)/.exec(location.hash || '');
    return m ? m[1] : '';
  }
  function syncSubNav() {
    const sub = document.querySelector('.modtabs.sub');
    if (!sub) return;
    const tabs = sub.querySelectorAll('.modtab[data-page]');
    const lib = hashLib();
    const known = Array.prototype.some.call(tabs, function (a) { return a.dataset.page === lib; });
    const cur = known ? lib : (document.body.dataset.page || '');
    Array.prototype.forEach.call(tabs, function (a) {
      const on = a.dataset.page === cur;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }
  function setSide(open) {
    document.body.classList.toggle('sideopen', open);
    const s = document.querySelector('.side'); if (s) s.classList.toggle('open', open);
    const b = document.getElementById('mbtn'); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  /* ---------------- 导航轨隐藏（桌面，全站生效） ----------------
   * body.smin → 整条 rail 隐藏，正文回到左边界；状态记忆 localStorage('sa.sideMin')。
   * 恢复入口：左侧浮出的 .side-restore 把手（主入口）、⌘\、⌘K 命令面板；
   * <900px 抽屉不适用（CSS 复原）。 */
  const SIDE_MIN_KEY = 'sa.sideMin';
  let sideApply = null;
  function toggleSideMin(force) {
    if (!sideApply || window.matchMedia('(max-width:900px)').matches) return;
    const min = typeof force === 'boolean' ? force : !document.body.classList.contains('smin');
    sideApply(min);
    try { localStorage.setItem(SIDE_MIN_KEY, min ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
  }
  function initSideToggle() {
    const side = document.querySelector('.side');
    if (!side) return;
    const tg = document.createElement('button');
    tg.className = 'side-toggle';
    tg.type = 'button';
    tg.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
    side.appendChild(tg); /* 位于 side-foot 之后，贴底 */
    /* rail 整条隐藏后，把手上没有任何按钮；留一个贴左边缘的恢复把手，
     * 否则只能靠 ⌘\ 或命令面板，鼠标用户会以为导航丢了。 */
    const rs = document.createElement('button');
    rs.className = 'side-restore';
    rs.type = 'button';
    rs.setAttribute('aria-label', '显示导航栏');
    rs.title = '显示导航栏（⌘\\）';
    rs.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
    rs.onclick = function () { toggleSideMin(false); };
    document.body.appendChild(rs);
    function apply(min) {
      document.body.classList.toggle('smin', min);
      if (min && typeof navClose === 'function') navClose(false);
      tg.setAttribute('aria-label', min ? '显示导航栏' : '隐藏导航栏');
      tg.title = min ? '显示导航栏（⌘\\）' : '隐藏导航栏（⌘\\）';
      rs.setAttribute('aria-expanded', min ? 'false' : 'true');
      rs.hidden = !min;
    }
    sideApply = apply;
    tg.onclick = function () { toggleSideMin(); };
    /* 品牌 logo 回驾驶舱（可点击、可键盘激活） */
    const logo = side.querySelector('.brand .logo');
    if (logo) {
      logo.setAttribute('role', 'link');
      logo.setAttribute('tabindex', '0');
      logo.setAttribute('aria-label', '返回驾驶舱');
      const goHome = function () {
        if ((document.body.dataset.page || 'index') !== 'index') location.href = 'index.html';
      };
      logo.addEventListener('click', goHome);
      logo.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
      });
    }
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); toggleSideMin(); }
    });
    let saved = null;
    try { saved = localStorage.getItem(SIDE_MIN_KEY); } catch (e) { /* 隐私模式忽略 */ }
    apply(saved === '1'); /* 首帧前同步应用，恢复无动画闪烁 */
  }

  /* ---------------- 共享静态数据 ---------------- */
  /* 站点快照（data/_site.js 由 scripts/lib/site.js 物化）：品牌 + 个人入口分组；未加载时用默认 */
  const SITE = window.__SA_SITE__ || {};
  /* 远程部署（MacMini）：serve.js 注入同源桥前缀（如 /bridge）与 OW_REMOTE。
   * 必须在能力门禁/pageVisible 之前求值；file:// 本机使用没有这两个变量，行为与旧版一致。 */
  const BRIDGE_BASE = (typeof window.OW_BRIDGE_BASE === 'string' && window.OW_BRIDGE_BASE)
    ? window.OW_BRIDGE_BASE.replace(/\/+$/, '') : '';
  const REMOTE = window.OW_REMOTE === true || window.OW_REMOTE === 1 || !!(window.OW_REMOTE && typeof window.OW_REMOTE === 'object');
  const ACCESS = (REMOTE && window.OW_ACCESS && typeof window.OW_ACCESS === 'object') ? window.OW_ACCESS : null;
  /* 演示服务（scripts/demo.js）物化 __SA_SITE__.demo：数据全为合成快照，不探测本地桥，
   * 也不做登录门禁——直接按只读快照渲染，避免对 8765–8769 的无效请求与 CORS 噪音。 */
  const DEMO = SITE.demo === true || window.OW_DEMO === true;
  /* 数据源/能力注册表（datasource-model.js 须先于本文件加载）：组/健康键/新鲜度/入口/能力单一登记处 */
  const MODEL = window.OW_DATASOURCE || {
    channels: [], sources: [], groups: [], caps: [], envSections: [],
    capOf: function () { return null; }, groupIds: function () { return []; },
    healthKeys: function () { return []; }, freshGroups: function () { return []; },
    /* 注册表没加载到时的降级：TTL 一律未知，页面退回「按需更新」口径，不抛错 */
    freshIds: function () { return []; }, freshEntry: function () { return null; },
    freshTtl: function () { return null; }, freshLabel: function (g) { return String(g || ''); },
    freshNote: function () { return ''; }, freshIsAuto: function () { return false; },
    freshAutoGroups: function () { return []; }, freshState: function () { return 'ok'; },
    freshAtMs: function (v) { const t = Date.parse(String(v == null ? '' : v).replace(' ', 'T')); return isFinite(t) ? t : null; },
    freshHuman: function () { return ''; }, freshAgo: function () { return '尚无记录'; },
    freshRel: function () { return '尚无记录'; },
    entries: function (x) { return x || []; }
  };

  /* ---------------- 能力开关（data/_caps.js 由 doctor / refresh / bridge 物化） ----------------
   * _caps.js 缺失（旧实例 / 未跑 doctor）→ 一切视为开启，行为与接入前完全一致。
   * pages 键缺省 = 可见，仅显式 false 隐藏（与后端 capsdoc 约定一致）；
   * 健康键 / 新鲜度组与能力的关联从注册表反推（sources.hk → cap、cap.grp → 刷新组），
   * 一组能力全未就绪时对应行 / 组整体隐藏，而非显示灰色 down。 */
  const CAPS = window.__SA_CAPS__ || null;
  function capState(id) {
    const c = CAPS && CAPS.caps && CAPS.caps[id];
    return c ? (c.state || 'ok') : 'ok';
  }
  function capOk(id) { return capState(id) === 'ok'; }
  /* 远端镜像（serve.js）不提供依赖「访问者自己 127.0.0.1」的页面：
   * 本机助手 Console 内嵌的是桥主机的本地 daemon，远端浏览器没有这个端口。 */
  const REMOTE_HIDDEN = ['agents'];
  /* 插件层优先（data/_caps.js plugins 段，P0 起物化）；旧快照无 plugins 字段时回落能力层 pages 判定 */
  function pageVisible(id) {
    if (REMOTE && REMOTE_HIDDEN.indexOf(id) >= 0) return false;
    const pg = PAGE_BY_ID[id];
    if (pg && !moduleVisible(pg.grp)) return false;
    const pl = CAPS && CAPS.plugins && CAPS.plugins[id];
    if (pl) return pl.visible !== false;
    return !(CAPS && CAPS.pages && CAPS.pages[id] === false);
  }
  function pluginState(id) { return (CAPS && CAPS.plugins && CAPS.plugins[id]) || null; }
  /* 外置插件包（data/_caps.js registry，由桥物化）：产品域与页面运行时并入，页面文件由桥托管。
   * file:// 直开不并入（没有桥托管 /<id>.html，避免死链）；id 与主包重名时主包优先（安装期也已拦页面重名）。 */
  (function mergePluginRegistry() {
    const reg = CAPS && CAPS.registry;
    if (!reg || location.protocol === 'file:') return;
    let sysAt = MODULES.findIndex(function (m) { return m.id === 'system'; });
    (reg.modules || []).forEach(function (m) {
      if (MODULE_T[m.id]) return;
      MODULES.splice(sysAt >= 0 ? sysAt++ : MODULES.length, 0, { id: m.id, t: m.t, ico: m.ico, d: m.d || '', pages: [], plugin: m.plugin });
      MODULE_T[m.id] = m.t;
      MODULE_NAMES[m.t] = 1;
    });
    (reg.pages || []).forEach(function (p) {
      if (PAGE_BY_ID[p.id]) return;
      const page = { id: p.id, file: p.file, t: p.t, ico: p.ico, grp: p.grp, plugin: p.plugin };
      if (p.tab === false) page.tab = false;
      PAGES.push(page);
      PAGE_BY_ID[p.id] = page;
      const mod = MODULES.filter(function (m) { return m.id === p.grp; })[0];
      if (mod) mod.pages.push(p.id);
    });
  })();
  /* 原子能力开关（data/_caps.js atoms 段，P3 起物化）：缺省/旧快照视为开启；
   * 关闭的原子由组件层降级为只读文本或空串，页面给出说明，绝不抛错。 */
  function atomState(id) { return (CAPS && CAPS.atoms && CAPS.atoms[id]) || null; }
  function atomEnabled(id) { const a = atomState(id); return !a || a.enabled !== false; }
  /* 主题薄封装：解析逻辑只在 theme-boot.js（head 内同步），这里只转发 */
  function themeGet() { const T = window.OW_THEME; return T ? T.mode() : 'light'; }
  function themeSet(m) { const T = window.OW_THEME; return T ? T.setMode(m) : false; }
  function capName(id) { const c = MODEL.capOf(id); return c ? c.t : id; }
  /* 健康键 k 的关联能力集合（由引用它的取数源反推） */
  function hkCaps(k) {
    const set = {};
    (MODEL.sources || []).forEach(function (s) { if ((s.hk || []).indexOf(k) >= 0 && s.cap) set[s.cap] = 1; });
    return Object.keys(set);
  }
  function hkVisible(k) { const cs = hkCaps(k); return !cs.length || cs.some(capOk); }
  /* 刷新组 g 关联的全部能力都未就绪 → 该组新鲜度行隐藏 */
  function groupCapOk(g) {
    const rel = (MODEL.caps || []).filter(function (c) { return c.grp === g; });
    return !rel.length || rel.some(capOk);
  }
  const ENTRIES = MODEL.entries(SITE.entries);

  /* 健康检测项（内置公共项；个人探针由 config.json probes 随快照携带 name/fix，health.js 动态插入行）。
     hidden:true 的项不在 health 页出 row，但名字/修复指引仍供 datasource 页状态列使用 */
  const HEALTH_KEYS = MODEL.healthKeys();

  /* 战役口径人工层：tools/campaign.json → npm run refresh -- --only campaign → data/campaign.js。
   * 未配置（无快照）时 CUST_META 为空对象，战役泳道 / 分层 / 客户金额段整体不渲染。 */
  const CAMP = window.__CAMPAIGN__ || null;
  const CUST_META = (CAMP && CAMP.meta) || {};
  const CAMPAIGN_BASE = (CAMP && CAMP.base) || {};
  const CAMP_LABELS = (CAMP && CAMP.labels) || {};
  const CAMP_SEGS = (CAMP && CAMP.segDefs) || [];
  const CAMP_FOCUS = (CAMP && CAMP.focus) || [];
  const FIN_ROUND = { 'private-placement': '定向增发', 'round-a': 'A 轮', 'round-b': 'B 轮', 'round-c': 'C 轮', 'round-c-plus': 'C+ 轮', 'round-d': 'D 轮', 'round-d-plus': 'D+ 轮', ipo: 'IPO', 'post-ipo': '上市后', 'strategic-investment': '战略投资', merger: '并购', seed: '种子轮', angel: '天使轮', 'pre-a': 'Pre-A 轮', 'pre-ipo': 'Pre-IPO', 'debt-financing': '债权融资', 'equity-financing': '股权融资', 'equity-crowdfunding': '股权众筹' };
  const EBIZ = { not_cooperation: '未电商合作', cooperation: '电商合作', institution: '机构', bank: '银行客户', individual: '个人' };

  /* 客户名 → 短名映射（__CUST_PROFILES__ 键即短名） */
  const CUST_SHORT = (function () {
    const m = {};
    Object.entries(window.__CUST_PROFILES__ || {}).forEach(function (kv) { if (kv[1] && kv[1].pool) { m[kv[1].pool] = kv[0]; } m[kv[0]] = kv[0]; });
    return m;
  })();

  /* 演示模式实现抽到 assets/components/demo-mode.js（先于本文件加载，求值期即落 html.demo 类）。
   * 本文件只保留窄桥接：boot 回调、客户抽屉 hash 别名、⌘K 不预填、SA 导出。缺模块时全部 no-op。 */
  const DM = window.OW_DEMO_UI || {
    init: function () {}, ready: function () {}, set: function () {}, on: function () { return false; },
    learn: function () {}, text: function (t) { return t; }, alias: function (k, n) { return n; }, unalias: function () { return null; }
  };

  /* ---------------- 战役口径（campaign.json 数值字段的聚合视图） ---------------- */
  /* 大盘与 basis 随快照携带（由「金额 ÷ 占比」反推，引用处必须标注「按占比推算」） */

  /* 战役榜单：f = 'maas' | 'agent'，按金额降序；rk/sh 仅在 meta 明确写出时才带 */
  function campaign(f, n) {
    const out = [];
    Object.keys(CUST_META).forEach(function (key) {
      const m = CUST_META[key], w = m[f + 'W'];
      if (typeof w !== 'number') return;
      out.push({ key: key, w: w, rk: m[f + 'Rk'] || null, sh: m[f + 'Sh'] || null, mc: m.mc, seg: m.seg, agentW: m.agentW, maasW: m.maasW });
    });
    out.sort(function (a, b) { return b.w - a.w; });
    return n ? out.slice(0, n) : out;
  }

  /* ---------------- 数据访问 ---------------- */
  function D() { return window.__SA_DATA__ || null; }
  /* 三类快照里的 CLI 项（按 k 索引）：env / datasource 的状态列与顶栏徽标共用 */
  function cliSnap(k) {
    const H = window.__SA_HEALTH__;
    if (!H || !H.cli) return null;
    for (let i = 0; i < H.cli.length; i++) if (H.cli[i].k === k) return H.cli[i];
    return null;
  }
  /* Cookie 层的逐平台判活结果：env 页平台卡（hkey=devata/codict/crd…）据此显示真实会话状态，
   * 而不是「cookie 库可读」——后者会在会话已失效时误报正常 */
  function cookieSnap(k) {
    const H = window.__SA_HEALTH__;
    const ps = (H && H.cookie && H.cookie.platforms) || null;
    if (!ps) return null;
    for (let i = 0; i < ps.length; i++) if (ps[i].key === k) return ps[i];
    return null;
  }
  function healthState(k) {
    if (!k) return null;
    const cli = cliSnap(k);
    if (cli) return { status: cli.status, detail: cli.note || '', at: (cli.checkedAt || '') + ' · 三类检查' };
    const ck = cookieSnap(k);
    if (ck) return { status: ck.status, detail: ck.note || '', at: (ck.checkedAt || '') + ' · 三类检查' };
    if (k === 'opportunity' && window.__PPL__) return { status: window.__PPL__.status || 'unknown', detail: window.__PPL__.note || ((window.__PPL__.rows || []).length + ' 个项目'), at: (window.__PPL__.fetchedAt || '') + ' · 上次结果' };
    if (k === 'dws') {
      const wiki = window.__PRESALES__ && window.__PRESALES__.dingWiki;
      const ops = window.__OPS__;
      if (wiki || ops) {
        const status = (wiki && wiki.status === 'ok') || (ops && ops.status === 'ok') ? 'ok' : ((wiki && wiki.status) || (ops && ops.status) || 'unknown');
        return { status: status, detail: (wiki && wiki.note) || (ops && ops.note) || 'DWS 数据已就绪', at: ((window.__PRESALES__ || {}).fetchedAt || (ops || {}).fetchedAt || '') + ' · 上次结果' };
      }
    }
    if (k === 'cases' && window.__CASES__) {
      const C = window.__CASES__, ss = C.sources || {};
      const part = ['code', 'oss'].map(function (s) { return (s === 'code' ? 'Code ' : 'OSS ') + ((ss[s] || {}).count || 0) + '（' + stText((ss[s] || {}).status) + '）'; }).join(' · ');
      return { status: C.status || 'unknown', detail: (C.total || 0) + ' 个案例 · ' + part + (C.note ? ' · ' + C.note : ''), at: String(C.fetchedAt || '').replace('T', ' ').slice(0, 19) + ' · 上次结果' };
    }
    const live = window.__SA_DATA__ && window.__SA_DATA__.syshealth && window.__SA_DATA__.syshealth[k];
    if (live) return { status: live.status, detail: live.note || ('HTTP ' + (live.http != null ? live.http : '—')), at: (window.__SA_DATA__.generatedAt || '').replace('T', ' ').slice(0, 19) + ' · 探针聚合' };
    const snap = (window.__SYS_STATUS__ || {})[k];
    if (snap) return { status: snap.status, detail: snap.note || '', at: (snap.checkedAt || '') + ' · 上次结果' };
    return { status: 'unknown', detail: '', at: '—' };
  }

  /* ---------------- topbar：健康徽标 + 数据新鲜度徽标 ---------------- */
  /* 徽标只统计三类（CLI / MCP / Cookie）。三类之外的旧检测项（Chrome CDP / QoderWake daemon /
   * 自定义服务探针 / 案例库）已移出健康页，也不再计入徽标——它们的状态仍在 env / datasource 页可查。
   * MCP 里「已禁用 / 未握手 / 定义不合法 / 需宿主授权（HTTP 型命令行恒 401，预期）」不算坏，
   * 只在健康页提示。 */
  const HK_INDEX = (function () { const m = {}; HEALTH_KEYS.forEach(function (h) { m[h.k] = h; }); return m; })();
  const MCP_QUIET = { disabled: 1, unknown: 1, unconfigured: 1, unauthorized: 1 };
  function badgeItems() {
    const H = window.__SA_HEALTH__;
    if (H && (H.cli || H.mcp || H.cookie)) {
      const out = [];
      (H.cli || []).forEach(function (c) { if (c && c.status) out.push({ name: c.name || c.k, status: c.status }); });
      (((H.mcp || {}).servers) || []).forEach(function (s) {
        if (!s || MCP_QUIET[s.status]) return;
        out.push({ name: s.name, status: s.status });
      });
      ((((H.cookie || {})).platforms) || []).forEach(function (p) {
        if (!p || p.status === 'unknown' || p.status === 'unconfigured') return;
        out.push({ name: p.name || p.key, status: p.status });
      });
      return out;
    }
    /* 无三类快照：按同类键退回旧快照（__SYS_STATUS__ / data.js syshealth），保证徽标不空 */
    const live = {};
    Object.entries(window.__SYS_STATUS__ || {}).forEach(function (kv) { if (kv[1] && kv[1].status) live[kv[0]] = kv[1]; });
    const d = D();
    if (d && d.syshealth) Object.entries(d.syshealth).forEach(function (kv) { if (kv[1] && kv[1].status) live[kv[0]] = kv[1]; });
    const CAT = {};
    MODEL.cliChecks().forEach(function (c) { CAT[c.k] = 1; });
    const ss = window.__SYS_STATUS__ || {};
    if (ss.cookie && ss.cookie.platforms) ss.cookie.platforms.forEach(function (p) { CAT[p.key] = 1; });
    else ['kunpeng', 'devata', 'crd', 'opportunity'].forEach(function (k) { CAT[k] = 1; });
    return Object.keys(live).filter(function (k) { return CAT[k] && hkVisible(k); })
      .map(function (k) { return { name: live[k].name || (HK_INDEX[k] || {}).name || k, status: live[k].status }; });
  }
  function renderTop() {
    const hEl = document.getElementById('topHealth');
    renderTopFresh();
    const fEl = document.getElementById('topFresh');
    if (fEl) fEl.onclick = function () { location.href = 'health.html'; };
    if (!hEl) return;
    const vis = badgeItems();
    const sts = vis.map(function (it) { return it.status; });
    if (!sts.length) { hEl.className = 'pill sdot'; hEl.textContent = '健康未知'; TOP_SUM = { cls: '', text: '未知' }; }
    else {
      const red = sts.filter(function (s) { return s === 'down' || s === 'error' || s === 'offline'; }).length;
      const amber = sts.filter(function (s) { return s !== 'ok' && s !== 'down' && s !== 'error' && s !== 'offline'; }).length;
      hEl.className = 'pill sdot ' + (red ? 'red' : amber ? 'amber' : 'green');
      hEl.textContent = red ? (red + ' 项不可达') : amber ? (amber + ' 项降级') : '系统全部正常';
      hEl.title = vis.map(function (it) { return it.name + ': ' + healthLabel(it.status); }).join('\n');
      TOP_SUM = { cls: red ? 'red' : amber ? 'amber' : 'green', text: red ? (red + ' 项不可达') : amber ? (amber + ' 项降级') : '全部正常' };
    }
    hEl.onclick = function () { location.href = 'health.html'; };
  }
  let TOP_SUM = { cls: '', text: '' }; /* renderTop 汇总，账号菜单「系统健康」右侧复用 */

  /* ---------------- 本地桥客户端（scripts/bridge.js，npm run bridge 手动启动） ----------------
   * SA.bridge.ping/get/post/put/patch/del：自动探测 8765–8769，ping 结果 sessionStorage 缓存 30 秒
   * （离线结论只缓存 3 秒并自动重探，桥恢复后无需刷新页面）；
   * 所有业务请求带 X-Open-Workbench:1（强制 CORS 预检，防跨站写入）。桥离线时 resolve {ok:false, offline:true}。 */
  const BRIDGE_PORTS = [8765, 8766, 8767, 8768, 8769];
  /* 由桥自身托管的页面（桌面端 / OW_BRIDGE_PORT 自定义端口）优先连当前 origin，
   * 再回退固定端口；file:// 打开时为空。 */
  const SELF_ORIGIN = (function () {
    try {
      if (location.protocol !== 'http:') return '';
      if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname)) return '';
      return location.origin;
    } catch (e) { return ''; }
  })();
  const BR_CACHE_KEY = 'sa.bridgePing';
  const BR = { base: '', on: false, health: null, mismatch: false, p: null, offAt: 0 };
  /* 离线探活冷却：页面加载时桥未起，结果不再永久缓存；冷却后自动重探，
   * 桥起来后无需刷新页面即可接上（否则登录等动作会一直报「本地服务未运行」）。 */
  const BR_RETRY_MS = 3000;
  /* 只认属于本工作台目录的新版桥：旧目录残留桥（同 service 名）会把动作执行到别的
   * data/ 上（多实例遮蔽）。rootHash 由 site.js 物化进 __SA_SITE__，与桥 /health 对账；
   * 快照尚未物化出 rootHash 时（旧 _site.js）退回仅验版本。 */
  function bridgeMatch(j) {
    return !!(j && j.ok === true && j.service === 'open-workbench-bridge' && (j.version || 0) >= 2
      && (!SITE.rootHash || j.rootHash === SITE.rootHash));
  }
  function fetchT(url, opt, ms) {
    const ctl = window.AbortController ? new AbortController() : null;
    const t = ctl ? setTimeout(function () { ctl.abort(); }, ms || 1500) : null;
    return fetch(url, Object.assign({ cache: 'no-store' }, opt || {}, ctl ? { signal: ctl.signal } : {}))
      .finally(function () { if (t) clearTimeout(t); });
  }
  function probeBridge(base, ms) {
    return fetchT(base + '/health', {}, ms).then(function (r) { return r.json(); })
      .then(function (j) {
        if (j && j.ok === true && j.service === 'open-workbench-bridge') {
          if (bridgeMatch(j)) { BR.health = j; return base; }
          BR.mismatch = true;
        }
        return '';
      })
      .catch(function () { return ''; });
  }
  function bridgePing(force) {
    if (DEMO) { BR.base = ''; BR.on = false; BR.health = null; return Promise.resolve(false); }
    if (!force && BR.p) {
      const stale = !BR.on && BR.offAt && Date.now() - BR.offAt >= BR_RETRY_MS;
      if (!stale) return BR.p;
    }
    if (!force) {
      try {
        const c = JSON.parse(sessionStorage.getItem(BR_CACHE_KEY) || 'null');
        const sameBase = !BRIDGE_BASE || (c && c.base === BRIDGE_BASE);
        /* 离线缓存只挡一个冷却窗口，在线才复用 30 秒——否则桥起来后页面仍按旧结论报离线 */
        const ttl = c && c.base ? 30000 : BR_RETRY_MS;
        if (c && sameBase && Date.now() - c.at < ttl) { BR.base = c.base || ''; BR.on = !!c.base; BR.health = c.health || null; BR.mismatch = !!c.mismatch; BR.offAt = c.base ? 0 : c.at; return (BR.p = Promise.resolve(BR.on)); }
      } catch (e) { /* 隐私模式忽略 */ }
    }
    BR.mismatch = false;
    let probing;
    if (BRIDGE_BASE) probing = probeBridge(BRIDGE_BASE, 4000);
    else {
      const bases = [];
      if (SELF_ORIGIN) bases.push(SELF_ORIGIN);
      BRIDGE_PORTS.forEach(function (port) {
        const b = 'http://127.0.0.1:' + port;
        if (bases.indexOf(b) < 0) bases.push(b);
      });
      probing = bases.reduce(function (p, base) {
        return p.then(function (found) {
          if (found) return found;
          return probeBridge(base, 1200);
        });
      }, Promise.resolve(''));
    }
    BR.p = probing.then(function (base) {
      BR.base = base; BR.on = !!base; BR.offAt = base ? 0 : Date.now();
      try { sessionStorage.setItem(BR_CACHE_KEY, JSON.stringify({ at: Date.now(), base: base, health: BR.health, mismatch: BR.mismatch })); } catch (e) { /* 忽略 */ }
      return BR.on;
    });
    return BR.p;
  }
  function bridgeReq(method, path, body, timeoutMs) {
    return bridgePing().then(function (on) {
      if (!on) return { ok: false, offline: true, note: BR.mismatch
        ? '检测到本地服务实例，但它属于其他目录或版本过旧；请在当前目录重启本地服务'
        : (REMOTE ? '本地桥未运行，正在显示上次成功的结果' : '本地服务未运行，正在显示上次成功的结果') };
      const opt = { method: method, headers: { 'X-Open-Workbench': '1' } };
      if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body || {}); }
      return fetchT(BR.base + path, opt, timeoutMs || 30000)
        .then(function (r) { return r.json().catch(function () { return { ok: false, note: 'HTTP ' + r.status }; }); })
        .catch(function (e) {
          /* 缓存命中但桥已退出：清缓存，下次重新探测 */
          try { sessionStorage.removeItem(BR_CACHE_KEY); } catch (x) { /* 忽略 */ }
          BR.p = null; BR.on = false; BR.offAt = Date.now();
          return { ok: false, offline: true, note: (e && e.name === 'AbortError') ? '本地桥请求超时' : '本地桥不可达：' + (e && e.message || e) };
        });
    });
  }
  /* 原始字节上传（Logo 图片等）：与 bridgeReq 同款探活/自定义头，但不 JSON.stringify。
   * body 传 Blob / ArrayBuffer，Content-Type 取 blob.type；空类型用 octet-stream（桥按魔数自判）。 */
  function bridgeUpload(path, blob, ms) {
    return bridgePing().then(function (on) {
      if (!on) return { ok: false, offline: true, note: BR.mismatch
        ? '检测到本地服务实例，但它属于其他目录或版本过旧；请在当前目录重启本地服务'
        : (REMOTE ? '本地桥未运行，正在显示上次成功的结果' : '本地服务未运行，正在显示上次成功的结果') };
      const opt = { method: 'POST', headers: { 'X-Open-Workbench': '1', 'Content-Type': (blob && blob.type) || 'application/octet-stream' }, body: blob };
      return fetchT(BR.base + path, opt, ms || 90000)
        .then(function (r) { return r.json().catch(function () { return { ok: false, note: 'HTTP ' + r.status }; }); })
        .catch(function (e) {
          try { sessionStorage.removeItem(BR_CACHE_KEY); } catch (x) { /* 忽略 */ }
          BR.p = null; BR.on = false; BR.offAt = Date.now();
          return { ok: false, offline: true, note: (e && e.name === 'AbortError') ? '本地桥上传超时' : '本地桥不可达：' + (e && e.message || e) };
        });
    });
  }
  const bridge = {
    ping: bridgePing,
    get: function (p, ms) { return bridgeReq('GET', p, null, ms); },
    post: function (p, b, ms) { return bridgeReq('POST', p, b, ms); },
    put: function (p, b, ms) { return bridgeReq('PUT', p, b, ms); },
    patch: function (p, b, ms) { return bridgeReq('PATCH', p, b, ms); },
    del: function (p, b, ms) { return bridgeReq('DELETE', p, b, ms); },
    upload: function (p, blob, ms) { return bridgeUpload(p, blob, ms); },
    state: function () { return { on: BR.on, base: BR.base, health: BR.health }; }
  };

  /* ---------------- 当前用户（OA 身份，localStorage sa.user；不含任何凭据） ----------------
   * 首帧用 localStorage 立即渲染；bridge 在线时 /auth/status 对账（以 bridge 为准覆盖或清空）。 */
  const USER_KEY = 'sa.user';
  const USER_FIELDS = ['empId', 'nick', 'realName', 'avatar', 'avatarAlt', 'dept', 'deptShort', 'bu', 'email', 'job', 'isManager', 'source', 'loginAt', 'verifiedAt'];
  const UST = { user: null, subs: [], bridge: null, sessionState: '', synced: false };
  function cleanUser(u) {
    if (!u || !u.empId) return null;
    const o = {};
    USER_FIELDS.forEach(function (k) { if (u[k] != null && u[k] !== '') o[k] = u[k]; });
    o.empId = String(o.empId);
    return o;
  }
  try { UST.user = cleanUser(JSON.parse(localStorage.getItem(USER_KEY) || 'null')); } catch (e) { UST.user = null; }
  function getUser() { return UST.user; }
  function setUser(u) {
    const prev = UST.user ? JSON.stringify(UST.user) : '';
    UST.user = cleanUser(u);
    try { if (UST.user) localStorage.setItem(USER_KEY, JSON.stringify(UST.user)); else localStorage.removeItem(USER_KEY); } catch (e) { /* 隐私模式忽略 */ }
    if (UST.user) { try { sessionStorage.removeItem('sa.authPromptLater'); } catch (e) { /* 忽略 */ } }
    renderUserMenu();
    if ((UST.user ? JSON.stringify(UST.user) : '') !== prev) UST.subs.forEach(function (fn) { try { fn(UST.user); } catch (e) { /* 订阅方异常不影响其余 */ } });
  }
  /* OA 登录态共用一个通道：只关心它一项的状态（bad 失效 / unset 手工模式未配置） */
  function setSessionState(st) { UST.sessionState = st || ''; renderUserMenu(); }
  function onUser(fn) { if (typeof fn === 'function') UST.subs.push(fn); }
  function userKey(base) { const u = UST.user; return u ? base + ':' + u.empId : base; }
  function srcLabel(src) {
    const s = src || {};
    if (s.mode === 'manual') return '手工 Cookie';
    if (s.mode === 'auto') return '自动（手工优先）';
    if (s.mode === 'cdp') return '工作台浏览器';
    if (s.mode === 'chrome') {
      const b = { chrome: 'Chrome', chromium: 'Chromium', edge: 'Edge', brave: 'Brave', vivaldi: 'Vivaldi' }[s.browser] || s.browser;
      return (b || '浏览器') + ' · ' + (s.chromeProfileName || s.chromeProfile || 'Default');
    }
    return '未知来源';
  }
  /* 头像模板来自 config.login.avatarTemplate（物化为 __SA_SITE__.identity）；空 = 不请求 */
  function photoUrl(empId) {
    const tpl = SITE.identity && SITE.identity.avatarTemplate;
    return empId && tpl ? String(tpl).replace(/\{id\}/g, encodeURIComponent(empId)) : '';
  }
  /* 头像 HTML：img（avatar）→ onerror 换 avatarAlt → 再失败换花名首字（document 捕获阶段统一处理） */
  function avatarHtml(u, size, dot) {
    const s = size || 32;
    const dotHtml = dot === 'off' ? '<span class="uoff" title="本地桥离线，显示缓存身份"></span>' : dot === 'on' ? '<span class="uon" title="本地桥在线"></span>' : '';
    if (!u) return '<span class="uav anon" style="--s:' + s + 'px">' + svgIcon('user') + dotHtml + '</span>';
    const ini = esc(String(u.nick || u.realName || u.empId || '?').trim().charAt(0));
    const src = u.avatar || photoUrl(u.empId);
    return '<span class="uav" style="--s:' + s + 'px" data-ini="' + ini + '">'
      + (src ? '<img class="uav-img" src="' + esc(src) + '" alt="" referrerpolicy="no-referrer" loading="lazy"' + (u.avatarAlt ? ' data-alt="' + esc(u.avatarAlt) + '"' : '') + '/>' : ini)
      + dotHtml + '</span>';
  }
  document.addEventListener('error', function (e) {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.classList.contains('uav-img')) return;
    if (img.dataset.alt && !img.dataset.tried) { img.dataset.tried = '1'; img.src = img.dataset.alt; return; }
    const box = img.parentNode;
    if (box) { const t = document.createTextNode(box.dataset.ini || '?'); box.replaceChild(t, img); }
  }, true);

  /* 快照归属：refresh 写入 _owner:{empId,nick,at}；与当前用户不一致时提示 */
  const OWNER_GLOBALS = ['__SA_DATA__', '__OKR__', '__SA_HEALTH__', '__SYS_STATUS__', '__PPL__', '__PRESALES__', '__OPS__', '__DINGTALK__', '__WORKLOG__'];
  function snapOwner() {
    for (let i = 0; i < OWNER_GLOBALS.length; i++) {
      const g = window[OWNER_GLOBALS[i]];
      if (g && g._owner && g._owner.empId) return g._owner;
    }
    /* cust_profiles.js 的画像表以客户名为键（cmdk 遍历），归属单独写在 __CUST_OWNER__ */
    const co = window.__CUST_OWNER__;
    return co && co.empId ? co : null;
  }
  function ownerMismatch() {
    const o = snapOwner(), u = UST.user;
    return !!(o && u && String(o.empId) !== String(u.empId));
  }
  function refreshMine(group) {
    return bridge.post('/refresh', group ? { group: group } : {}, 900000);
  }
  async function ownerRefreshClick() {
    const o = snapOwner();
    const who = (o && o.nick) || (o && o.empId) || '其他用户';
    if (!BR.on) { renderOfflineBar(true); return; }
    const ok = await OWGlass.confirm({
      title: '用你的身份重新拉取？',
      message: '当前数据属于 ' + who + '。重新拉取会覆盖本机快照，耗时数分钟。',
      okText: '开始拉取'
    });
    if (!ok) return;
    refreshMine().then(function (j) {
      if (j && j.ok) {
        OWGlass.toast('更新完成，页面将重新加载。', 'success');
        setTimeout(function () { location.reload(); }, 700);
        return;
      }
      OWGlass.alert({ title: '刷新失败', message: (j && j.note) || '未知错误', tone: 'danger' });
    });
  }
  function renderOwnerWarn() {
    const meta = document.querySelector('.topbar .meta');
    if (!meta) return;
    let el = document.getElementById('topOwner');
    if (!ownerMismatch()) { if (el) el.remove(); return; }
    const o = snapOwner();
    if (!el) {
      el = document.createElement('button');
      el.type = 'button'; el.id = 'topOwner'; el.className = 'pill sdot amber own-warn';
      const h = document.getElementById('topHealth');
      if (h && h.parentNode === meta) meta.insertBefore(el, h.nextSibling); else meta.insertBefore(el, meta.firstChild);
      el.addEventListener('click', ownerRefreshClick);
    }
    el.textContent = '数据属于 ' + (o.nick || o.empId);
    el.title = '当前数据由 ' + (o.nick || '') + '（' + o.empId + '）于 ' + (o.at || '—') + ' 生成，与当前登录用户不一致；点击用你的身份重新拉取';
  }

  /* ---------------- 右上角用户区：头像胶囊 + 悬浮/点击账号菜单 ---------------- */
  const UM = { wrap: null, btn: null, menu: null, open: false, pinned: false, tOpen: 0, tClose: 0 };
  function sinceText(ts) {
    const r = relAge(ts);
    return r.text === '—' ? '' : r.text.replace('前', '');
  }
  function menuHtml() {
    const u = UST.user, on = BR.on, o = snapOwner();
    const au = REMOTE && ACCESS;
    const ad = au && ACCESS.device ? ACCESS.device : null;
    const d = D();
    const item = function (tag, attrs, ico, text, right, cls) {
      return '<' + tag + ' class="um-it' + (cls ? ' ' + cls : '') + '" role="menuitem" tabindex="-1" ' + attrs + '>'
        + svgIcon(ico, 'ico') + '<span>' + text + '</span>' + (right || '') + '</' + tag + '>';
    };
    let h = '';
    if (u) {
      const st = '<span class="tag">' + esc(srcLabel(u.source)) + '</span>'
        + (u.loginAt ? '<span>登录 ' + esc(sinceText(u.loginAt)) + '</span>' : '')
        + '<span><i class="bd" style="background:' + (on ? 'var(--green)' : '#94a3b8') + '"></i>本地桥' + (on ? '在线' : '离线') + '</span>';
      h += '<div class="um-id">' + avatarHtml(u, 48) + '<div class="um-t">'
        + '<div class="um-n"><b>' + esc(u.nick || u.realName || u.empId) + '</b>' + (u.realName && u.realName !== u.nick ? '<span>' + esc(u.realName) + '</span>' : '') + '</div>'
        + '<span class="um-e">' + esc(u.empId) + '</span>'
        + (u.deptShort || u.dept ? '<div class="um-d" title="' + esc(u.dept || '') + '">' + esc(u.deptShort || u.dept) + '</div>' : '')
        + '<div class="um-st">' + st + '</div></div></div>';
      h += '<div class="um-g">'
        + item('a', 'href="profile.html"', 'id', '个人中心', UST.sessionState === 'bad' ? '<span class="um-r red">会话失效</span>' : UST.sessionState === 'unset' ? '<span class="um-r red">未配置</span>' : '')
        + '</div>';
    } else if (au) {
      const st = '<span class="tag">' + (ad && ad.write ? '可写' : '只读') + '</span>'
        + (ad && ad.trusted ? '<span class="tag green">可信设备</span>' : '')
        + '<span><i class="bd" style="background:' + (on ? 'var(--green)' : '#94a3b8') + '"></i>本地桥' + (on ? '在线' : '离线') + '</span>';
      h += '<div class="um-id">' + avatarHtml(null, 48) + '<div class="um-t">'
        + '<div class="um-n"><b>访问账号</b><span>' + esc(ACCESS.user || 'sa') + '</span></div>'
        + '<span class="um-e">' + esc(ad ? ad.name : '本设备') + '</span>'
        + '<div class="um-d">远端登录已生效；OA 登录态仅用于业务取数</div>'
        + '<div class="um-st">' + st + '</div></div></div>';
      h += '<div class="um-g">'
        + item('a', 'href="profile.html#login"', 'lock', 'OA 身份登录')
        + '</div>';
    } else {
      h += '<div class="um-id">' + avatarHtml(null, 48) + '<div class="um-t"><div class="um-n"><b>未登录</b></div>'
        + '<div class="um-d">登录 OA 账号后按你的身份拉取数据</div>'
        + '<div class="um-st"><span><i class="bd" style="background:' + (on ? 'var(--green)' : '#94a3b8') + '"></i>本地桥' + (on ? '在线' : '离线') + '</span></div></div></div>';
      h += '<div class="um-g">' + item('a', 'href="profile.html#login"', 'lock', '登录') + '</div>';
    }
    const setupDone = CAPS && CAPS.setup && CAPS.setup.done === true;
    h += '<div class="um-g">'
      + item('a', 'href="plugins.html"', 'plug', '插件中心')
      + item('a', 'href="health.html"', 'shield', '系统健康', TOP_SUM.text ? '<span class="um-r ' + TOP_SUM.cls + '"><i class="bd"></i>' + esc(TOP_SUM.text) + '</span>' : '')
      + (setupDone ? '' : item('a', 'href="setup.html"', 'compass', '接入向导'))
      + '</div>';
    if (u || au) {
      h += '<div class="um-g">'
        + (u ? item('button', 'type="button" data-act="switch"', 'shuffle', '切换账号') : '')
        + item('button', 'type="button" data-act="logout"', 'arrow-right', '退出登录', '', 'danger')
        + '</div>';
    }
    const at = d && d.generatedAt ? d.generatedAt.slice(0, 16).replace('T', ' ') : '—';
    if (ownerMismatch()) h += '<div class="um-foot amber" data-act="own" role="menuitem" tabindex="-1">数据属于 ' + esc(o.nick || o.empId) + ' · 点击用我的身份更新</div>';
    else h += '<div class="um-foot">数据' + (o ? '归属 ' + esc(o.nick || o.empId) + ' · ' : '') + '更新于 ' + esc(at) + '</div>';
    return h;
  }
  function renderUserMenu() {
    if (!UM.btn) return;
    const u = UST.user;
    const au = REMOTE && ACCESS;
    const dot = u && UST.synced && !BR.on ? 'off' : '';
    UM.btn.classList.toggle('anon', !u && !au);
    UM.btn.innerHTML = u
      ? avatarHtml(u, 32, dot) + '<span class="unm"><b>' + esc(u.nick || u.realName || u.empId) + '</b><small>' + esc(u.empId) + '</small></span>'
        + '<svg class="uchev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
      : au
        ? avatarHtml(null, 32) + '<span class="unm"><b>访问账号</b><small>' + esc(ACCESS.user || 'sa') + '</small></span>'
          + '<svg class="uchev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
        : avatarHtml(null, 32) + '<span class="unm"><b>登录</b></span>';
    UM.btn.setAttribute('aria-label', u ? '账号菜单：' + (u.nick || u.empId) + '（' + u.empId + '）' : au ? '访问账号菜单' : '登录');
    UM.btn.title = u && dot === 'off' ? '本地桥离线，显示缓存身份' : '';
    UM.menu.innerHTML = menuHtml();
    renderOwnerWarn();
  }
  function umItems() { return Array.prototype.slice.call(UM.menu.querySelectorAll('[role="menuitem"]')); }
  function umOpen(pin, focusFirst) {
    clearTimeout(UM.tClose); clearTimeout(UM.tOpen);
    if (pin) UM.pinned = true;
    if (!UM.open) { UM.menu.innerHTML = menuHtml(); }
    UM.open = true;
    UM.menu.classList.add('on'); UM.menu.removeAttribute('aria-hidden');
    UM.btn.setAttribute('aria-expanded', 'true');
    if (focusFirst) { const it = umItems()[0]; if (it) it.focus(); }
  }
  function umClose(refocus) {
    clearTimeout(UM.tClose); clearTimeout(UM.tOpen);
    if (!UM.open) return;
    UM.open = false; UM.pinned = false;
    UM.menu.classList.remove('on'); UM.menu.setAttribute('aria-hidden', 'true');
    UM.btn.setAttribute('aria-expanded', 'false');
    if (refocus) UM.btn.focus();
  }
  /* 跳登录页前记下来源页：登录成功 1 秒后跳回 */
  function gotoLogin() {
    try { const cur = location.pathname.split('/').pop() || 'index.html'; if (cur !== 'profile.html') sessionStorage.setItem('sa.loginFrom', cur); } catch (e) { /* 忽略 */ }
    if ((location.pathname.split('/').pop() || '') === 'profile.html') { location.hash = '#login'; return; }
    location.href = 'profile.html#login';
  }
  async function doLogout(isSwitch) {
    const u = UST.user;
    const remote = REMOTE && ACCESS;
    if (!u && !remote) return;
    const who = u ? (u.nick || u.empId) + '（' + u.empId + '）' : '当前访问设备';
    const msg = remote
      ? '退出 ' + who + '？\n本设备会立即失去免密登录，其他已登录设备不受影响。'
      : isSwitch
        ? '切换账号：先退出 ' + who + '，再用另一个 Chrome profile 或另一组 Cookie 登录。继续？'
        : '退出登录 ' + who + '？\n本地 profile 与凭据默认保留，再次登录可复用。';
    const ok = await OWGlass.confirm({
      title: isSwitch ? '切换账号' : '退出登录',
      message: msg,
      okText: isSwitch ? '退出并切换' : '退出登录',
      tone: 'danger'
    });
    if (!ok) return;
    if (remote) {
      fetch('/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-SA-Access': '1' } })
        .then(function (r) { return r.json().catch(function () { return {}; }); })
        .then(function (j) {
          if (j && j.ok === false) { alert(j.note || '退出失败'); return; }
          try { setUser(null); } catch (e) { /* 忽略 */ }
          location.replace('/login');
        })
        .catch(function () { alert('本地服务不可达，未能退出'); });
      return;
    }
    bridge.post('/auth/logout', {}).then(async function (j) {
      if (j && j.offline) {
        const onlyLocal = await OWGlass.confirm({
          title: '本地桥离线',
          message: '无法清除桥侧登录状态，仅清除本页缓存身份？',
          okText: '仅清除本页'
        });
        if (!onlyLocal) return;
      }
      setUser(null);
      gotoLogin();
    });
  }
  /* ---------------- 登录态对账（单次共享） ----------------
   * bridge 是登录态的唯一权威：在线 → /auth/status 覆盖或清空本地缓存身份；
   * 离线 → 以 localStorage 缓存身份为准（离线仍可看快照）。 */
  const AUTH = { p: null };
  function authSync() {
    if (AUTH.p) return AUTH.p;
    AUTH.p = bridgePing().then(function (on) {
      if (!on) { UST.synced = true; renderUserMenu(); return { on: false, user: UST.user }; }
      return bridge.get('/auth/status', 4000).then(function (j) {
        UST.synced = true;
        if (j && j.ok) {
          UST.sessionState = j.sessionState || '';
          setUser(j.user ? Object.assign({}, j.user, { source: j.source }) : null);
        }
        renderUserMenu();
        return { on: true, user: UST.user };
      });
    });
    return AUTH.p;
  }
  function initUserMenu() {
    const meta = document.querySelector('.topbar .meta');
    if (!meta) return;
    const wrap = document.createElement('div');
    wrap.className = 'uwrap';
    wrap.innerHTML = '<button type="button" class="ubtn" id="ubtn" aria-haspopup="menu" aria-expanded="false" aria-controls="umenu"></button>'
      + '<div class="umenu" id="umenu" role="menu" aria-label="账号菜单" aria-hidden="true"></div>';
    meta.appendChild(wrap);
    UM.wrap = wrap; UM.btn = wrap.querySelector('.ubtn'); UM.menu = wrap.querySelector('.umenu');
    renderUserMenu();
    /* 悬浮：120ms 打开 / 250ms 关闭（容许斜穿）；触屏只认点击 */
    wrap.addEventListener('pointerenter', function (e) {
      if (e.pointerType === 'touch') return;
      clearTimeout(UM.tClose);
      if (!UM.open) UM.tOpen = setTimeout(function () { umOpen(false); }, 120);
    });
    wrap.addEventListener('pointerleave', function (e) {
      if (e.pointerType === 'touch') return;
      clearTimeout(UM.tOpen);
      if (UM.open && !UM.pinned) UM.tClose = setTimeout(function () { umClose(false); }, 250);
    });
    UM.btn.addEventListener('click', function () {
      if (!UST.user && !(REMOTE && ACCESS) && !UM.open) { gotoLogin(); return; }
      if (UM.open && UM.pinned) umClose(false); else umOpen(true);
    });
    UM.btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || ((e.key === 'Enter' || e.key === ' ') && !UST.user && !(REMOTE && ACCESS))) { e.preventDefault(); umOpen(true, true); }
    });
    UM.menu.addEventListener('keydown', function (e) {
      const its = umItems(), i = its.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (its[(i + 1) % its.length] || its[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (its[(i - 1 + its.length) % its.length] || its[0]).focus(); }
      else if (e.key === 'Home') { e.preventDefault(); its[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); its[its.length - 1].focus(); }
      else if (e.key === 'Tab') umClose(false);
      else if ((e.key === 'Enter' || e.key === ' ') && document.activeElement && document.activeElement.dataset.act) { e.preventDefault(); document.activeElement.click(); }
    });
    UM.menu.addEventListener('click', function (e) {
      const lk = e.target.closest('a[href="profile.html#login"]');
      if (lk) { e.preventDefault(); umClose(false); gotoLogin(); return; }
      const a = e.target.closest('[data-act]');
      if (!a) return;
      const act = a.dataset.act;
      umClose(false);
      if (act === 'logout') doLogout(false);
      else if (act === 'switch') doLogout(true);
      else if (act === 'own') ownerRefreshClick();
      else if (act === 'feedback') openFeedback();
    });
    document.addEventListener('click', function (e) { if (UM.open && !wrap.contains(e.target)) umClose(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && UM.open) { e.stopPropagation(); umClose(true); } }, true);
    /* 启动对账：bridge 在线 → /auth/status 为准；离线 → 缓存身份 + 灰点 */
    authSync();
  }

  /* ---------------- 数据新鲜度（右上角统一徽标 + 悬浮明细） ----------------
   * 全站唯一位置：topbar 右上角 #topFresh。
   * 口径：数据由本地服务按各组 TTL 自动维护（scripts/lib/live/stale.js 巡检 → 过期即自动补），
   * 用户不需要知道底层是快照文件。徽标只给三态结论——自动维护中 / 正在更新 / 更新异常；
   * 悬浮或键盘聚焦展开逐源明细（更新时间 · 自动节奏），点击进系统健康页。
   * 页面用 SA.setFresh(items) 声明本页业务口径；未声明时按 FRESH_GROUPS 自动收录本页已引入的数据源。
   * items: [{group?, label, fetchedAt | fetchedMs, warnMs, hint, note, bad, link:{href,text}}] */
  const FRESH_GROUPS = MODEL.freshGroups();
  const FRESH = { items: null };
  function freshMs(it) {
    if (it.fetchedMs != null && isFinite(+it.fetchedMs) && +it.fetchedMs > 0) return +it.fetchedMs;
    if (it.fetchedAt) {
      const t = MODEL.freshAtMs(it.fetchedAt);
      if (t != null) return t;
    }
    return null;
  }
  /* bad：显式降级 / 尚无数据 / 超过本页给的 warnMs；否则按该组 TTL 的三档判定 */
  function freshState(it) {
    if (it.bad) return 'bad';
    const ms = freshMs(it);
    if (ms == null) return 'bad';
    if (it.warnMs != null) return Date.now() - ms > it.warnMs ? 'bad' : 'ok';
    if (it.group && MODEL.freshEntry(it.group)) {
      const st = MODEL.freshState(it.group, Date.now() - ms);
      return st === 'hard' ? 'bad' : st === 'warn' ? 'warn' : 'ok';
    }
    return relAgeMs(ms).cls;
  }
  function absMin(ms) {
    const d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function autoFreshItems() {
    /* 收录判据：能力组未全部关闭，且数据全局已注入，或时间戳本身可读（cust 组的归属戳 __CUST_OWNER__ 可能缺写） */
    const items = FRESH_GROUPS.filter(function (G) {
      return groupCapOk(G.g) && (!!window[G.glob] || (G.ms && G.ms() != null));
    }).map(function (G) {
      const it = { group: G.g, label: G.t, hint: G.d + ' · ' + MODEL.freshNote(G.g) };
      if (G.ms) it.fetchedMs = G.ms(); else it.fetchedAt = G.at(window[G.glob]);
      return it;
    });
    const ss = window.__SYS_STATUS__;
    if (ss && ss.generatedAt) items.push({ group: 'data', label: '登录态', fetchedAt: ss.generatedAt, hint: 'Chrome cookie 状态 · 随探针聚合每半小时自动核对' });
    return items;
  }
  function freshDetail(items) {
    const rows = items.map(function (it) {
      const ms = freshMs(it), r = ms != null ? relAgeMs(ms) : null;
      const sub = [it.note, it.hint].filter(Boolean).join(' · ');
      return '<div class="fr-r"><i class="fr-d ' + freshState(it) + '"></i><b>' + esc(it.label) + '</b>'
        + '<span class="fr-a">' + esc(ms != null ? absMin(ms) + ' · ' + r.text : '尚无数据') + '</span></div>'
        + (sub ? '<div class="fr-s">' + esc(sub) + '</div>' : '')
        + (it.link ? '<div class="fr-s"><a href="' + esc(safeUrl(it.link.href)) + '" target="_blank" rel="noopener">' + esc(it.link.text || '打开 ↗') + '</a></div>' : '');
    }).join('');
    return '<div class="frx"><div class="fr-h">数据更新 · ' + items.length + ' 个源</div>'
      + (rows || '<div class="fr-s">本页未引入需要更新的数据</div>')
      + '<div class="fr-f">' + esc(fresh.autoSummary()) + ' · <a href="health.html">系统健康明细 →</a></div></div>';
  }
  function renderTopFresh() {
    const el = document.getElementById('topFresh');
    if (!el) return;
    if (DEMO) {
      el.className = 'pill sdot green';
      el.textContent = '演示数据 · 只读';
      el.setAttribute('aria-label', '内置合成数据，只读演示');
      return;
    }
    const items = FRESH.items || autoFreshItems();
    let oldest = null, bad = 0, warn = 0;
    items.forEach(function (it) {
      const st = freshState(it);
      if (st === 'bad') bad++; else if (st === 'warn') warn++;
      const ms = freshMs(it);
      if (ms != null && (oldest == null || ms < oldest)) oldest = ms;
    });
    /* 三态：异常 > 正在更新 > 自动维护中。徽标只给结论，细节留给悬浮明细 */
    const sup = FRESH.sup;
    const updating = !!(sup && sup.running) || BR.on && !!(FRESH.busy);
    let cls, text;
    if (!items.length || bad) { cls = 'red'; text = '数据 · 更新异常'; }
    else if (updating) { cls = 'amber'; text = '数据 · 正在更新'; }
    else if (warn) { cls = 'amber'; text = '数据 · ' + warn + ' 个源偏旧'; }
    else { cls = 'green'; text = '数据 · ' + (oldest == null ? '自动维护中' : relAgeMs(oldest).text); }
    el.className = 'pill sdot ' + cls;
    el.textContent = text;
    el.setAttribute('aria-label', '数据更新状态：' + text + '，展开明细');
    let tip = document.getElementById('sa-fresh-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'sa-fresh-tip';
      tip.hidden = true;
      document.body.appendChild(tip);
    }
    tip.innerHTML = freshDetail(items);
  }
  function setFresh(items) {
    FRESH.items = items && items.length ? items.slice() : null;
    renderTopFresh();
  }

  /* ---------------- S.fresh：全站「数据新鲜度」措辞唯一出口 ----------------
   * 去快照感知的落点：页面不再自己拼「快照 / npm run refresh」，一律调这里。
   * 节奏与 TTL 文案来自 datasource-model.js 的 FRESH_TTL —— 与后端 stale 监督器同一张表，
   * 因此页面上说的「每 12 小时自动更新」和后台真正执行的口径不会各说各话。 */
  const OFFLINE_FIX_CMD = 'launchctl kickstart -k gui/$(id -u)/com.open-workbench.bridge';
  const fresh = {
    /* 组名 / 节奏 / 说明 */
    label: function (g) { return MODEL.freshLabel(g); },
    cadence: function (g) { const t = MODEL.freshTtl(g); return t ? MODEL.freshHuman(t) : ''; },
    note: function (g) { return MODEL.freshNote(g); },
    isAuto: function (g) { return MODEL.freshIsAuto(g); },
    state: function (g, ageMs) { return MODEL.freshState(g, ageMs); },
    ago: function (ms) { return MODEL.freshAgo(ms); },
    at: function (v) { return MODEL.freshRel(v); },
    /* 「数据由本地服务每 X 自动维护 · 最近更新 Y 前」——替代各页自拼的快照脚注 */
    autoNote: function (g, atValue) {
      const parts = [];
      const cad = fresh.cadence(g);
      if (MODEL.freshIsAuto(g) && cad) parts.push('每 ' + cad + '自动更新');
      else if (cad) parts.push('按需更新');
      if (atValue != null) {
        const t = typeof atValue === 'number' ? atValue : MODEL.freshAtMs(atValue);
        if (t != null) parts.push('最近更新 ' + MODEL.freshAgo(Date.now() - t));
      }
      return parts.join(' · ');
    },
    /* 悬浮明细脚注用的一句话总结 */
    autoSummary: function () {
      const sup = FRESH.sup;
      if (!BR.on) return REMOTE ? '本地桥未运行，正在显示上次成功的结果' : '本地服务未运行，正在显示上次成功的结果';
      if (sup && sup.halted) return '自动更新已连续失败并暂停，可在系统健康页查看原因';
      if (sup && sup.enabled) return '数据由本地服务自动维护（每 ' + MODEL.freshHuman(sup.cadenceMs) + '巡检一次）';
      return '数据由本地服务自动维护';
    },
    /* 单组立即更新：手动入口降级为高级动作，文案统一「立即更新」，不再提快照与终端命令 */
    retry: function (group) {
      if (!BR.on) { fresh.offlineBar(true); return Promise.resolve({ ok: false, offline: true }); }
      return refreshMine(group);
    },
    offlineBar: null,   /* 下方定义后回填（renderOfflineBar 需要 fresh.retry） */
    fixCmd: OFFLINE_FIX_CMD
  };

  /* ---------------- 桥离线灰条 ----------------
   * 替代原先散落在各页的 alert「本地桥离线：终端运行 npm run refresh」。
   * 只说事实与出路：现在看的是上次成功的结果 + 一条可复制的修复命令。桥恢复即自动撤下。 */
  /* file:// 等非安全上下文下 navigator.clipboard 不可用，退回隐藏 textarea + execCommand；
   * 两条路都失败就如实说失败，绝不谎报「已复制」 */
  function legacyCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) { return false; }
  }
  /* 全站共用的复制入口：先试异步 Clipboard API，非安全上下文（file://）退回 execCommand。
   * resolve(false) = 两条路都失败，调用方必须如实提示，绝不谎报「已复制」 */
  function copyText(text) {
    const s = String(text == null ? '' : text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(s).then(function () { return true; }, function () { return legacyCopy(s); });
    }
    return Promise.resolve(legacyCopy(s));
  }
  function renderOfflineBar(force) {
    const host = document.querySelector('.wrap') || document.body;
    if (!host) return;
    let el = document.getElementById('sa-offline-bar');
    if (BR.on) { if (el) el.remove(); return; }
    /* 只在页面确实依赖桥动作时才打扰；force 用于用户点了「立即更新」却连不上 */
    if (!force && el) return;
    if (!el) {
      el = document.createElement('div');
      el.id = 'sa-offline-bar';
      el.className = 'sa-offline';
      el.setAttribute('role', 'status');
      host.insertBefore(el, host.firstChild);
    }
    el.innerHTML = '<span class="sa-offline-t">' + (REMOTE
      ? 'MacMini 本地桥未运行 · 正在显示同步快照，实时刷新与写操作不可用'
      : '本地服务未运行 · 正在显示上次成功的结果，数据不会自动更新') + '</span>'
      + (REMOTE ? '<a class="btn xs" href="access.html">访问与设备</a>' : '<button type="button" class="btn xs" data-off-copy>复制修复命令</button>')
      + '<button type="button" class="btn xs" data-off-hide aria-label="收起提示">收起</button>';
    const copyBtn = el.querySelector('[data-off-copy]');
    if (copyBtn) copyBtn.onclick = function () {
      const cmd = 'npm run bridge    # 或已装常驻服务时：' + OFFLINE_FIX_CMD;
      const b = el.querySelector('[data-off-copy]');
      copyText(cmd).then(function (ok) {
        b.textContent = ok ? '已复制' : '复制失败，请手动选择';
        setTimeout(function () { b.textContent = '复制修复命令'; }, 2000);
      });
    };
    el.querySelector('[data-off-hide]').onclick = function () { el.remove(); };
    if (force) el.classList.add('flash');
  }
  fresh.offlineBar = renderOfflineBar;

  /* ---------------- 「有新数据」横幅 ----------------
   * 轮询 GET /freshness：数据文件 mtime 晚于本页 timeOrigin = 页面打开后又被更新过。
   * 仍不自动整页重载（会丢抽屉 / Tab / 编辑态），但改为广播 sa:data-updated 事件，
   * 让支持局部重渲的页面自己接管；横幅只是给不支持局部重渲的页面兜底。
   * refresh 任务收尾（busy→null）立刻补一拍；页签转可见时也查一次。桥离线全程静默。 */
  const NEW = { shown: false, busy: null };
  function newerSnapshots(snaps) {
    /* timeOrigin＝本次导航起点：之后落盘的数据，<script> 拿到的可能是旧份 */
    const boot = (function () { try { return performance.timeOrigin || (Date.now() - (performance.now ? performance.now() : 0)); } catch (e) { return Date.now(); } })();
    return (snaps || []).filter(function (s) { return s && s.mtimeMs > boot; });
  }
  function showNewBanner(list) {
    if (NEW.shown) return;
    NEW.shown = true;
    const meta = document.querySelector('.topbar .meta');
    if (!meta) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'topNew';
    btn.className = 'pill sdot amber';
    btn.textContent = '⟳ 数据已更新 · 点击载入';
    btn.title = list.map(function (s) { return String(s.file).replace(/^data\//, '') + ' · ' + absMin(s.mtimeMs); }).join('\n')
      + '\n页面打开后数据又被更新过。点击整页载入最新（不会自动重载，避免丢失抽屉 / Tab / 编辑态）。';
    btn.setAttribute('aria-label', '数据已更新，点击载入最新');
    btn.onclick = function () { location.reload(); };
    meta.insertBefore(btn, meta.firstChild);
  }
  function pollFreshness() {
    bridgeReq('GET', '/freshness', null, 8000).then(function (j) {
      /* 桥离线时 bridgeReq 是 resolve {ok:false,offline:true} 而不是 reject，
       * 所以灰条必须在这里判，不能只挂在 catch 上 */
      if (!j || !j.ok) { FRESH.sup = null; renderOfflineBar(false); renderTopFresh(); return; }
      FRESH.sup = j.stale || null;
      FRESH.busy = j.busy || null;
      const newer = newerSnapshots(j.snapshots);
      if (newer.length) {
        /* 先给页面一次局部重渲的机会（cancelable 才能被 preventDefault）；没人接管时才亮横幅 */
        const ev = new CustomEvent('sa:data-updated', {
          cancelable: true,
          detail: { files: newer.map(function (s) { return s.file; }) }
        });
        document.dispatchEvent(ev);
        if (!ev.defaultPrevented) showNewBanner(newer);
      }
      renderOfflineBar(false);
      renderTopFresh();
      const busy = j.busy || null;
      /* refresh 刚收尾：紧跟着再查一次，让提示在一分钟内出现而不是等下个周期 */
      if (NEW.busy && !busy && !NEW.shown) setTimeout(pollFreshness, 1200);
      NEW.busy = busy;
    }).catch(function () { renderOfflineBar(false); });
  }
  function initNewDataBanner() {
    if (DEMO) return;
    pollFreshness();
    setInterval(pollFreshness, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { pollFreshness(); if (!NEW.shown) renderOfflineBar(false); } });
  }

  /* ---------------- 首启向导横幅 ----------------
   * _caps.js 物化的 setup.done !== true 时各页顶部出引导（sessionStorage 本次关闭不打扰）；
   * setup 页自身不显示；无 CAPS（从未物化）视为未完成——新克隆恰好需要向导。 */
  function initSetupBanner() {
    if (DEMO) return;
    try {
      if ((document.body.dataset.page || '') === 'setup') return;
      if (CAPS && CAPS.setup && CAPS.setup.done === true) return;
      if (sessionStorage.getItem('sa.setupBannerOff') === '1') return;
      const host = document.querySelector('.wrap');
      if (!host) return;
      const el = document.createElement('div');
      el.className = 'card pad';
      el.style.cssText = 'border-color:var(--brand);display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px';
      el.innerHTML = '<b>👋 首次使用？</b><span style="color:var(--ink-3);font-size:var(--fs-sub)">从接入向导（Cookie / CLI / Agent）开始，一步步完成本地化适配。</span>'
        + '<a class="btn sm primary" href="setup.html">进入接入向导</a>'
        + '<button type="button" class="btn sm" id="setupBannerOff">本次不再提示</button>';
      host.insertBefore(el, host.firstChild);
      document.getElementById('setupBannerOff').onclick = function () {
        try { sessionStorage.setItem('sa.setupBannerOff', '1'); } catch (e) { /* 隐私模式忽略 */ }
        el.remove();
      };
    } catch (e) { /* 横幅失败不影响页面 */ }
  }

  /* ---------------- QoderWake iframe Tabs（懒加载 + 保活 + 循环重载熔断） ---------------- */
  function wakeFrames(container, options) {
    const el = typeof container === 'string' ? document.querySelector(container) : container;
    if (!el) return null;
    const opt = options || {}, base = String(opt.base || '').replace(/\/$/, '');
    const tabs = opt.tabs || [
      { id: 'console', t: 'Console', path: '/' },
      { id: 'wakers', t: 'Wakers', path: '/wakers' },
      { id: 'knowledge', t: 'Knowledge', path: '/knowledge' },
      { id: 'conversations', t: 'Conversations', path: '/conversations' }
    ];
    const key = opt.key || 'sa.wakeTab', loaded = {}, configured = !!base;
    const brand = opt.brand || 'QoderWake';
    if (!configured || opt.embeddable === false) {
      const reason = !configured ? '端点尚未配置' : '端点禁止 iframe 嵌入（X-Frame-Options / CSP）';
      el.innerHTML = '<div class="card pad" style="text-align:center"><b>' + esc(reason) + '</b>'
        + (base ? '<div style="margin-top:12px"><a class="cfg-open" href="' + esc(safeUrl(base)) + '" target="_blank" rel="noopener">新窗口打开 ↗</a></div>' : '') + '</div>';
      return { switchTab: function () {} };
    }
    let saved = null;
    try { saved = localStorage.getItem(key); } catch (e) { /* 隐私模式忽略 */ }
    let active = tabs.some(function (t) { return t.id === saved; }) ? saved : (opt.initial || tabs[0].id);
    /* bare：Tab 行由宿主页面外置（工具条统一承载），此处只出 iframe 区 */
    el.innerHTML = (opt.bare ? '' : '<div class="tabs">' + tabs.map(function (t) {
      return '<button class="tabbtn" data-wake-tab="' + esc(t.id) + '">' + esc(t.t) + '</button>';
    }).join('') + '</div>') + '<div class="iframe-wrap">' + tabs.map(function (t) {
      return '<iframe data-wake-frame="' + esc(t.id) + '" data-src="' + esc(safeUrl(base + t.path)) + '" title="' + esc(brand) + ' ' + esc(t.t) + '" referrerpolicy="no-referrer"></iframe>';
    }).join('') + '<div class="iframe-down"><div><b>' + esc(brand) + ' 无法加载</b><br/><span style="font-size:var(--fs-sub);color:var(--ink-3)">端点离线、认证过期或端口变化</span></div></div>'
      + '<div class="iframe-pause"><div class="ifp-card"><b>' + esc(brand) + ' 内嵌加载已暂停</b>'
      + '<p class="ifp-p">内嵌窗口在短时间内反复自动跳转——通常是登录 / 授权在内嵌上下文不可用，服务端持续重定向到登录页。已停止加载，避免本页跟着不停刷新。</p>'
      + '<p class="ifp-sub">可先在独立窗口完成一次访问，再回到这里重试；若独立窗口可用而内嵌仍循环，说明该服务当前限制 iframe 嵌入，请直接使用独立窗口。</p>'
      + '<div class="ifp-act"><a class="btn primary ifp-open" target="_blank" rel="noopener">新窗口打开 ↗</a>'
      + '<button type="button" class="btn ifp-retry">重新加载内嵌</button></div></div></div></div>';
    /* —— 循环重载熔断：内嵌 SPA 因授权不可用反复 location.replace 时，本页只能观察到同一
     * frame 不停 load。正常会话的一条重定向链是 <2s 的连续跳转且只走一轮；60s 窗口内出现
     * ≥2 次「间隔 ≥2s 的重载」（或 ≥6 次）即判为风暴：停载 + 出恢复卡。端点级生效——
     * 同端点其余视图也不再自动加载，切 Tab 直接看到恢复卡而非再来一轮风暴。 */
    let storm = false, pausedId = null;
    const hist = {};
    function noteLoad(id) {
      const st = hist[id] || (hist[id] = []);
      const t = Date.now();
      st.push(t);
      while (st.length && t - st[0] > 60000) st.shift();
      let slow = 0;
      for (let i = 1; i < st.length; i++) if (st[i] - st[i - 1] >= 2000) slow++;
      if (slow >= 2 || st.length >= 6) pauseFrame(id);
    }
    function pauseFrame(id) {
      storm = true;
      pausedId = id;
      delete hist[id];
      loaded[id] = false;
      const f = el.querySelector('[data-wake-frame="' + id + '"]');
      try { if (f) f.src = 'about:blank'; } catch (e) { /* 忽略 */ }
      syncPause();
    }
    function syncPause() {
      const wrap = el.querySelector('.iframe-wrap');
      if (!wrap) return;
      wrap.classList.toggle('paused', !!pausedId && pausedId === active);
      const a = wrap.querySelector('.ifp-open');
      const f = pausedId ? el.querySelector('[data-wake-frame="' + pausedId + '"]') : null;
      if (a) a.href = f ? f.dataset.src : safeUrl(base);
    }
    function resume() {
      storm = false;
      pausedId = null;
      Object.keys(hist).forEach(function (k) { delete hist[k]; });
      syncPause();
      if (!loaded[active]) switchTab(active); /* 重设 src 并重探 */
    }
    function switchTab(id) {
      if (!tabs.some(function (t) { return t.id === id; })) return;
      active = id;
      el.querySelectorAll('[data-wake-tab]').forEach(function (b) { b.classList.toggle('active', b.dataset.wakeTab === id); });
      el.querySelectorAll('[data-wake-frame]').forEach(function (f) { f.classList.toggle('active', f.dataset.wakeFrame === id); });
      if (!loaded[id]) {
        if (storm) pausedId = id; /* 端点已见循环：其余视图不再自动加载，直接出恢复卡 */
        else {
          const f = el.querySelector('[data-wake-frame="' + id + '"]');
          if (f) { f.src = f.dataset.src; loaded[id] = true; probeFrame(f, f.dataset.src); }
        }
      }
      syncPause();
      try { localStorage.setItem(key, id); } catch (e) { /* 隐私模式忽略 */ }
    }
    /* iframe 网络层失败时浏览器不派发 error 事件（跨域不可知），改用 no-cors fetch 探测：
     * reject（离线/端口变化/https 下嵌 http 被拦）→ 加 .down 显示提示；load 后移除。 */
    function probeFrame(f, url) {
      const wrap = f.closest('.iframe-wrap');
      wrap.classList.remove('down');
      let ctrl = null;
      try { ctrl = new AbortController(); } catch (e) { /* 无 AbortController 则不设超时 */ }
      const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 8000) : null;
      fetch(url, { mode: 'no-cors', signal: ctrl && ctrl.signal })
        .then(function () { if (timer) clearTimeout(timer); })
        .catch(function () { if (timer) clearTimeout(timer); wrap.classList.add('down'); });
    }
    el.addEventListener('click', function (e) {
      const b = e.target.closest('[data-wake-tab]');
      if (b) { switchTab(b.dataset.wakeTab); return; }
      if (e.target.closest('.ifp-retry')) resume();
    });
    el.querySelectorAll('iframe').forEach(function (f) {
      /* 先清 .down 再判熔断：熔断后 about:blank 的收尾 load 不得计入循环判定 */
      f.addEventListener('load', function () { f.closest('.iframe-wrap').classList.remove('down'); const id = f.dataset.wakeFrame; if (!(storm && (!loaded[id] || pausedId === id))) noteLoad(id); });
    });
    switchTab(active);
    return { switchTab: switchTab };
  }

  /* ---------------- 客户画像抽屉（#/cust/ 深链） ---------------- */
  const CD_FOOT_CUST = CAMP_LABELS.footer || '收入口径以客户池为准，产品线拆分以接入快照为准，与其他口径不可相加。';
  /* live.js 按需加载：抽屉要在全部页面可用，不为 16 个 html 各加 script 标签 */
  let LIVE_LOADER = null;
  function loadLive() {
    if (window.SA && window.SA.live) return Promise.resolve(window.SA.live);
    if (LIVE_LOADER) return LIVE_LOADER;
    LIVE_LOADER = new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../assets/components/live.js';
      s.onload = function () { resolve(window.SA && window.SA.live ? window.SA.live : null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return LIVE_LOADER;
  }
  /* notify.js 按需加载：消息中心铃铛全站右上角，同款零 HTML 改动（桥离线时铃铛自行隐藏） */
  let NOTIFY_LOADER = null;
  function loadNotify() {
    if (window.SA && window.SA.notify) return Promise.resolve(window.SA.notify);
    if (NOTIFY_LOADER) return NOTIFY_LOADER;
    NOTIFY_LOADER = new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../assets/components/notify.js';
      s.onload = function () { resolve(window.SA && window.SA.notify ? window.SA.notify : null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return NOTIFY_LOADER;
  }
  /* pet.js 按需加载：桌宠全站右下角常驻，偏好 sa.pet.off 时脚本仍加载但不挂载（⌘K 可再唤出） */
  let PET_LOADER = null;
  function loadPet() {
    if (window.SA && window.SA.pet) return Promise.resolve(window.SA.pet);
    if (PET_LOADER) return PET_LOADER;
    PET_LOADER = new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../assets/components/pet.js';
      s.onload = function () { resolve(window.SA && window.SA.pet ? window.SA.pet : null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return PET_LOADER;
  }
  /* ask.js 按需加载：桌宠单击与 ⌘K 都从任意页面唤起浮层问答 */
  let ASK_LOADER = null;
  function loadAsk() {
    if (window.SA && window.SA.ask) return Promise.resolve(window.SA.ask);
    if (ASK_LOADER) return ASK_LOADER;
    ASK_LOADER = new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../assets/components/ask.js';
      s.onload = function () { resolve(window.SA && window.SA.ask ? window.SA.ask : null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return ASK_LOADER;
  }
  /* feedback.js 按需加载：顶栏 / 头像菜单 / ⌘K 三处入口共用，页面零 script 行 */
  let FBK_LOADER = null;
  function loadFeedback() {
    if (window.SA && window.SA.feedback) return Promise.resolve(window.SA.feedback);
    if (FBK_LOADER) return FBK_LOADER;
    FBK_LOADER = new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../assets/components/feedback.js';
      s.onload = function () { resolve(window.SA && window.SA.feedback ? window.SA.feedback : null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return FBK_LOADER;
  }
  function openFeedback() {
    loadFeedback().then(function (f) {
      if (f) f.open();
      else alert('反馈组件加载失败，请刷新页面重试');
    });
  }
  /* qr-tree.js 组件化注入：右下角公众号二维码卡片全站常驻，页面零 script 行；
   * 先加载个人数据 data/wechat_qr.js（缺失/加载失败即无卡片），再挂组件
   * （url 为空时组件自行不渲染，与「未配置即隐藏」口径一致）。 */
  let QR_LOADER = null;
  function loadQrTree() {
    if (QR_LOADER) return QR_LOADER;
    QR_LOADER = new Promise(function (resolve) {
      const d = document.createElement('script');
      d.src = '../data/wechat_qr.js';
      d.onload = function () {
        const s = document.createElement('script');
        s.src = '../assets/components/qr-tree.js';
        s.onload = function () { resolve(true); };
        s.onerror = function () { resolve(false); };
        document.head.appendChild(s);
      };
      d.onerror = function () { resolve(false); };
      document.head.appendChild(d);
    });
    return QR_LOADER;
  }
  /* 可开抽屉 = 有画像快照，或客户池内带 ECID（按需实时拉鲲鹏） */
  function custOpenable(key) {
    if ((window.__CUST_PROFILES__ || {})[key]) return true;
    const R = window.__CUST_POOL__ || [];
    for (let i = 0; i < R.length; i++) if (CUST_SHORT[R[i].name] === key && R[i].ecid) return true;
    return false;
  }
  function poolRow(key) {
    const R = window.__CUST_POOL__ || [];
    for (let i = 0; i < R.length; i++) if (CUST_SHORT[R[i].name] === key) return R[i];
    return null;
  }
  /* live 原文 → 抽屉分区形状：base 包一层 {data}，value 是 snake_case（与快照 camelCase 不同） */
  function unwrapData(d) {
    return d && typeof d === 'object' && d.data && typeof d.data === 'object' ? d.data : (d || {});
  }
  function normCustBase(d) {
    const v = unwrapData(d);
    return {
      orgName: v.orgName || v.name || '', socialCreditCode: v.socialCreditCode || '', orgType: v.orgType || '',
      entStatus: v.entStatus || '', esDate: v.esDate || '', regCap: v.regCap != null ? String(v.regCap) : '', entAddress: v.entAddress || ''
    };
  }
  function normCustValue(d) {
    const v = unwrapData(d);
    const num = function (x) { return x == null || x === '' ? null : +x; };
    return {
      ebizStatus: v.ebizStatus || '', layerLabel: v.layerLabel || '',
      layerDesc: v.layerDesc || '',
      sumScore: num(v.sum_score != null ? v.sum_score : v.sumScore),
      latentScore: num(v.latentScore), wishScore: num(v.wishScore), industryScore: num(v.industryScore),
      finRound: v.fin_round || v.finRound || ''
    };
  }
  function cdCell(k, v) { return '<div class="cd-cell"><div class="k">' + k + '</div><div class="v" title="' + esc(v) + '">' + esc(v) + '</div></div>'; }
  function cdLi(d, t) { return '<div class="cd-li"><span class="d">' + esc(d) + '</span><span class="t">' + t + '</span></div>'; }
  function sec(title, cells) { return '<div class="cd-sec"><h4>' + title + '</h4></div><div class="cd-grid">' + cells.join('') + '</div>'; }
  function secLv(id, title) { return '<div class="cd-sec"><h4>' + title + '<span class="cd-lv" id="' + id + '"></span></h4></div>'; }
  function cdSkeleton() { return '<div class="lv-skel" aria-hidden="true"><div class="lv-skel-r"></div><div class="lv-skel-r" style="width:72%"></div></div>'; }
  function orgHtml(o) {
    return sec('企业信息（企典）', [
      cdCell('企业名称', o.orgName || '—'), cdCell('统一社会信用代码', o.socialCreditCode || '—'),
      cdCell('企业类型', o.orgType || '—'), cdCell('登记状态', o.entStatus || '—'),
      cdCell('成立日期', o.esDate || '—'), cdCell('注册资本', o.regCap || '—'),
      cdCell('注册地址', o.entAddress || '—')
    ]);
  }
  function valueHtml(v) {
    const ld = (v.layerDesc && v.layerDesc.length > 40) ? v.layerDesc.slice(0, 40) + '…' : (v.layerDesc || '');
    return sec('价值评估', [
      cdCell('价值分层', v.layerLabel || '—'),
      cdCell('综合分', v.sumScore != null && v.sumScore !== '' ? v.sumScore : '—'),
      cdCell('潜客分', v.latentScore != null && v.latentScore !== '' ? v.latentScore : '—'),
      cdCell('意愿分', v.wishScore != null && v.wishScore !== '' ? v.wishScore : '—'),
      cdCell('行业分', v.industryScore != null && v.industryScore !== '' ? v.industryScore : '—'),
      cdCell('融资轮次', v.finRound ? (FIN_ROUND[v.finRound] || v.finRound) : '—'),
      cdCell('电商状态', EBIZ[v.ebizStatus] || v.ebizStatus || '—')
    ]) + (ld ? '<div class="cd-dyn" style="margin-top:6px;font-size:var(--fs-sub);color:var(--ink-4)">分层说明：' + esc(ld) + '</div>' : '');
  }
  /* live 按需补丁：有快照 → 静默 revalidate 后软替换 + 徽标；无快照 → bind（骨架 → live → 内联重试） */
  /* 上游业务错误（MCP 传输层 ok 但载荷 ok:false，如 devata SSO 失效）：如实展示信息与修复指引，不渲染成空表 */
  function bizErrHtml(d) {
    if (!d || d.ok !== false || !d.message) return '';
    return '<div class="cd-dyn" style="color:#b45309;font-size:var(--fs-sub)">上游业务错误：' + esc(String(d.message).slice(0, 200)) + '</div>';
  }
  /* 管线行归一：容忍 {rows}/{data:{rows|list}}/裸数组/包络；字段名兼容 crs 与鲲鹏两路 */
  function normPplRows(d) {
    let arr = null;
    if (Array.isArray(d)) arr = d;
    else if (d && Array.isArray(d.rows)) arr = d.rows;
    else if (d && Array.isArray(d.list)) arr = d.list;
    else if (d && d.data && Array.isArray(d.data.rows)) arr = d.data.rows;
    else if (d && d.data && Array.isArray(d.data.list)) arr = d.data.list;
    else if (d && d.data && Array.isArray(d.data)) arr = d.data;
    else if (d && d.result && Array.isArray(d.result.rows)) arr = d.result.rows;
    else if (d && d.result && Array.isArray(d.result.list)) arr = d.result.list;
    if (!arr) return null;
    return arr.map(function (r) {
      return {
        projectId: r.projectId || r.bpid || r.id || '',
        projectName: r.projectName || r.bpName || r.name || '未命名项目',
        customerName: r.customerName || r.custName || '',
        cid: r.cid != null ? String(r.cid) : '',
        stage: r.projectStageNameCn || r.stageName || '',
        price: r.projectPrice,
        due: r.expectedContractDate || r.expectedGaapStartDate || ''
      };
    });
  }
  /* 抽屉「商务项目管线（实时）」渲染：customer 模糊检索 → 按快照 cid 映射精确归属，无映射回退名称包含 */
  function pplCidMap() {
    const map = {};
    ((window.__PPL__ || {}).rows || []).forEach(function (r) {
      const k = r.cid != null && r.cid !== '' ? String(r.cid) : '';
      if (!k) return;
      const short = CUST_SHORT[r.poolName || r.customerName || ''];
      if (short && !map[k]) map[k] = short;
    });
    return map;
  }
  function pplPipeHtml(key, data) {
    const err = bizErrHtml(data);
    if (err) return err;
    const arr = normPplRows(data);
    if (!arr) return '<div class="cd-dyn" style="color:var(--ink-3)">实时管线返回形状无法解析，已如实展示（不影响其余分区）</div>';
    const cidMap = pplCidMap();
    const mine = arr.filter(function (r) {
      if (r.cid && cidMap[r.cid]) return cidMap[r.cid] === key;
      return (r.customerName || '').indexOf(key) >= 0;
    });
    if (!mine.length) return '<div class="cd-dyn" style="color:var(--ink-4)">实时检索无该客户项目（在管项目 ' + arr.length + ' 个）</div>';
    const wanN = function (v) { const n = +v; return isFinite(n) && n ? S.wan(n) + ' 万' : ''; };
    return '<div class="cd-li-list">' + mine.slice(0, 12).map(function (r) {
      return cdLi((r.projectName || '未命名') + (r.stage ? ' · ' + esc(r.stage) : '') + (r.due ? ' · ' + esc(String(r.due).slice(0, 10)) : ''),
        esc(r.projectId ? String(r.projectId) : '') + (r.price ? (r.projectId ? ' · ' : '') + esc(wanN(r.price)) : ''));
    }).join('') + '</div>'
      + (mine.length > 12 ? '<div class="cd-dyn" style="font-size:var(--fs-sub);color:var(--ink-4)">另有 ' + (mine.length - 12) + ' 个项目未展开</div>' : '');
  }
  /* 客户盘面总览条（kunpeng_my_overview）：形状未知键直呈，已知键翻译；业务错误如实显示 */
  function overviewHtml(d) {
    const o = unwrapData(d);
    const obj = o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    if (!obj) return '<span style="color:var(--ink-3)">总览返回形状无法解析</span>';
    const LBL = { total: '客户数', customerCount: '客户数', totalCustomers: '客户数',
      yesterdayGaap: '昨日 GAAP', gaapYesterday: '昨日 GAAP', dayGaap: '日 GAAP', todayGaap: '日 GAAP',
      gaapD: '日 GAAP', lmGaap: '上月 GAAP', gaapDRate: '日环比', viewName: '视图' };
    const cells = Object.keys(obj).filter(function (k) { return obj[k] != null && typeof obj[k] !== 'object' && obj[k] !== ''; })
      .slice(0, 10).map(function (k) {
        return '<span class="tag" title="' + esc(k) + '">' + esc(LBL[k] || k) + ' ' + esc(String(obj[k])) + '</span>';
      }).join(' ');
    return '<div class="badge-row" style="margin:0">' + (cells || '<span class="dim">总览无标量指标</span>') + '</div>';
  }
  function custLivePatch(ecid, hasP, key) {
    loadLive().then(function (live) {
      if (!live) return;
      const orgSlot = document.getElementById('cd-sec-org'), valSlot = document.getElementById('cd-sec-value');
      const orgBadge = document.getElementById('cd-lv-org'), valBadge = document.getElementById('cd-lv-value');
      if (!orgSlot || !valSlot) return;
      if (hasP) {
        /* 业务错误不吞快照：错误注记置于快照之上，仅在拿到有效数据时才软替换 */
        live.get('cust.base', { ecid: ecid }).then(function (r) {
          if (orgBadge) orgBadge.innerHTML = live.badgeHtml(r);
          if (!r.ok) return;
          const err = bizErrHtml(r.data);
          if (!err) orgSlot.innerHTML = orgHtml(normCustBase(r.data));
          else if (orgSlot.innerHTML.indexOf('cd-grid') < 0) orgSlot.innerHTML = err;
          else orgSlot.insertAdjacentHTML('afterbegin', err);
        });
        live.get('cust.value', { ecid: ecid }).then(function (r) {
          if (valBadge) valBadge.innerHTML = live.badgeHtml(r);
          if (!r.ok) return;
          const err = bizErrHtml(r.data);
          if (!err) valSlot.innerHTML = valueHtml(normCustValue(r.data));
          else if (valSlot.innerHTML.indexOf('cd-grid') < 0) valSlot.innerHTML = err;
          else valSlot.insertAdjacentHTML('afterbegin', err);
        });
      } else {
        live.bind(orgSlot, 'cust.base', { ecid: ecid }, function (d) { return bizErrHtml(d) || orgHtml(normCustBase(d)); }, { badgeEl: orgBadge, skel: 2 });
        live.bind(valSlot, 'cust.value', { ecid: ecid }, function (d) { return bizErrHtml(d) || valueHtml(normCustValue(d)); }, { badgeEl: valBadge, skel: 2 });
      }
      /* T1.3 该客户商务项目管线（鲲鹏实时检索，customer 模糊词＝客户短名） */
      const pplSlot = document.getElementById('cd-sec-ppl'), pplBadge = document.getElementById('cd-lv-ppl');
      if (pplSlot && key) {
        live.bind(pplSlot, 'ppl.custPipe', { customer: key }, function (d) { return pplPipeHtml(key, d); }, { badgeEl: pplBadge, skel: 2, timeoutMs: 35000 });
      }
    });
  }
  let custReturn = location.pathname.split('/').pop() || 'index.html';
  function openCust(key) {
    const P = (window.__CUST_PROFILES__ || {})[key], m = CUST_META[key];
    const R = poolRow(key);
    if (!P && !R) return;
    const ecid = (P && P.ecid) || (R && R.ecid) || '';
    const _cf = document.querySelector('#cust-drawer .cd-foot');
    if (_cf && _cf.innerHTML !== CD_FOOT_CUST) _cf.innerHTML = CD_FOOT_CUST;
    document.getElementById('cd-name').textContent = key;
    document.getElementById('cd-pool').textContent = P ? (P.pool && P.pool !== key ? '客户池实体：' + P.pool : '客户池实体：' + key) : (R ? R.name : key);
    const badges = [];
    const gc = (P && P.gc) || (R && R.gc);
    if (gc) badges.push([null, 'GC' + gc]);
    if (m) {
      badges.push([m.seg === 'MaaS 平台类' ? 'blue' : m.seg === 'AICoding' ? 'purple' : m.seg === '其他' ? 'amber' : null, m.seg]);
      if (m.mc) badges.push(['blue', m.mc]);
    }
    if (P && P.value && P.value.layerLabel) badges.push(['purple', P.value.layerLabel]);
    if (P && P.org && P.org.entStatus) badges.push([null, P.org.entStatus]);
    document.getElementById('cd-badges').innerHTML = badges.map(function (b) { return '<span class="cchip' + (b[0] ? ' ' + b[0] : '') + '" style="pointer-events:auto;cursor:default">' + esc(b[1]) + '</span>'; }).join('');
    const B = [];
    const pick = function (a, b) { return a != null && a !== '' ? a : b; };
    B.push(sec('客户池盘面', [
      cdCell('上月 GAAP', wan(pick(P && P.lmGaap, R && R.lmGaap)) + ' 万元'),
      cdCell('日 GAAP', pick(P && P.gaapD, R && R.gaapD) != null && pick(P && P.gaapD, R && R.gaapD) !== '' ? wan(pick(P && P.gaapD, R && R.gaapD)) + ' 万' : '—'),
      cdCell('日环比', fmtPct(pick(P && P.gaapDRate, R && R.gaapDRate))),
      cdCell('行业', pick(P && P.biz, R && R.biz) || '—'),
      cdCell('地区', pick(P && P.area, R && R.area) || '—'),
      cdCell('ecid', ecid || '—')
    ]));
    if (m) {
      B.push(sec('业务口径', [cdCell('业务线', m.maas), cdCell('产品线', m.agent), cdCell('分层', m.mc || '—')]));
      B.push('<div class="cd-sec"><h4>合作动态与 S2 打法</h4></div><div class="cd-dyn">' + esc(m.dyn || '暂未录入') + '</div>');
    }
    B.push(secLv('cd-lv-org', '企业信息') + '<div id="cd-sec-org">' + (P && P.org && Object.keys(P.org).length ? orgHtml(P.org) : cdSkeleton()) + '</div>');
    B.push(secLv('cd-lv-value', '价值评估') + '<div id="cd-sec-value">' + (P && P.value && (P.value.sumScore != null || P.value.layerLabel) ? valueHtml(P.value) : cdSkeleton()) + '</div>');
    B.push(secLv('cd-lv-ppl', '商务项目管线（实时）') + '<div id="cd-sec-ppl">' + cdSkeleton() + '</div>');
    if (P) {
      const h = P.hr || {};
      B.push(sec('组织与招聘', [
        cdCell('在职规模', h.validHc != null && h.validHc !== '' ? h.validHc + ' 人' : '—'),
        cdCell('平均月薪', h.avgSalary != null && h.avgSalary !== '' ? h.avgSalary + ' 元' : '—'),
        cdCell('近 1 月新增', h.hc1m != null && h.hc1m !== '' ? h.hc1m + ' 人' : '—'),
        cdCell('近 3 月新增', h.hc3m != null && h.hc3m !== '' ? h.hc3m + ' 人' : '—'),
        cdCell('算法岗', h.algoEmp != null && h.algoEmp !== '' ? h.algoEmp + ' 人' : '—'),
        cdCell('数据岗', h.dataEmp != null && h.dataEmp !== '' ? h.dataEmp + ' 人' : '—')
      ]) + ((h.keyRecruit && h.keyRecruit !== '0' && h.keyRecruit !== 0) ? cdLi('重点在招', esc(h.keyRecruit)) : ''));
      const be = P.behavior || {};
      const inter = (be.interest || []).slice(0, 3).map(function (x) { return cdLi(x.cat || x.p || '—', 'PV ' + esc(x.pv != null ? x.pv : '—')); }).join('');
      B.push('<div class="cd-sec"><h4>云研行为（30 天）</h4></div>' + (
        (inter || be.topCat || be.bpPv)
          ? (inter || '') + (be.topCat ? cdLi('高频类目', esc(be.topCat) + (be.topTitle ? ' · ' + esc(be.topTitle) : '')) : '') + (be.bpPv ? cdLi('BP 浏览', esc(be.bpPv) + ' 次') : '') + (be.stayAll ? cdLi('停留时长', esc(be.stayAll)) : '')
          : '<div class="cd-dyn" style="color:var(--ink-4)">近 30 天无云研行为数据</div>'));
      const f = P.finance || {}, rounds = f.rounds || [];
      const rl = rounds.slice(0, 5).map(function (r) { return cdLi(r.date || '日期未知', esc(r.turn || '—') + (r.amt ? ' · ' + esc(r.amt) : '') + (r.inv ? ' · 投资方 ' + esc(r.inv) : '')); }).join('');
      B.push('<div class="cd-sec"><h4>融资与数据账号</h4></div>' + (rl || '<div class="cd-dyn" style="color:var(--ink-4)">暂无公开融资记录</div>')
        + (f.total ? '<div class="cd-dyn" style="font-size:var(--fs-sub);color:var(--ink-4)">共 ' + f.total + ' 条融资记录</div>' : '')
        + (Array.isArray(P.uids) && P.uids.length ? cdLi('数据账号', esc(P.uids.join('、'))) : (P.uids ? cdLi('数据账号数', esc(P.uids) + ' 个') : '')));
    }
    if (m && m.rel && m.rel.length) {
      B.push('<div class="cd-sec"><h4>关联实体</h4></div><div style="display:flex;flex-wrap:wrap;gap:6px">'
        + m.rel.map(function (r) { return '<button class="cchip" data-cust="' + esc(r) + '">' + esc(r) + '</button>'; }).join('') + '</div>');
    }
    /* 相关案例（案例库快照，按客户归属匹配；页面未引入 data/cases.js 时自动跳过） */
    const relCases = capOk('cases') && window.OW_CASES ? window.OW_CASES.byCustomer((window.__CASES__ || {}).cases || [], key) : [];
    if (relCases.length) {
      B.push('<div class="cd-sec"><h4>相关案例（' + relCases.length + '）</h4></div><div style="display:flex;flex-wrap:wrap;gap:6px">'
        + relCases.slice(0, 12).map(function (c) {
          return '<button class="cchip blue" data-case-id="' + esc(c.id) + '" title="' + esc([c.type, (c.srcs || []).join('+')].join(' · ')) + '">' + esc(c.title) + '</button>';
        }).join('') + '</div>');
    }
    document.getElementById('cd-body').innerHTML = B.join('');
    document.getElementById('cust-mask').classList.add('on');
    document.getElementById('cust-drawer').classList.add('on');
    document.getElementById('cust-drawer').setAttribute('aria-hidden', 'false');
    const nh = '#/cust/' + encodeURIComponent(DM.on() ? DM.alias('c', key) : key);
    if (location.hash !== nh) { custReturn = location.pathname.split('/').pop() || 'index.html'; location.hash = nh; }
    custLivePatch(ecid, !!(P && (P.org || P.value)), key);
  }
  function closeCust(viaRoute) {
    const dr = document.getElementById('cust-drawer');
    if (!dr) return;
    document.getElementById('cust-mask').classList.remove('on');
    dr.classList.remove('on');
    dr.setAttribute('aria-hidden', 'true');
    if (!viaRoute && location.hash.indexOf('#/cust/') === 0) location.hash = '';
  }
  function applyCustRoute() {
    const parts = (location.hash || '').replace(/^#\/?/, '').split('/');
    if (parts[0] === 'cust' && parts.length > 1) {
      let key = decodeURIComponent(parts.slice(1).join('/'));
      /* 演示模式下 hash 写的是别名（地址栏不外露真名），进抽屉前解回真实键 */
      if (DM.on()) { const real = DM.unalias('c', key); if (real) key = real; }
      if (custOpenable(key)) { openCust(key); return true; }
    }
    const dr = document.getElementById('cust-drawer');
    if (dr && dr.classList.contains('on')) closeCust(true);
    return false;
  }

  /* ---------------- ⌘K 命令面板 ---------------- */
  const CK = { open: false, q: '', sel: 0, items: [], view: [] };
  function ckBaseItems() {
    const items = [];
    const vico = { index: 'home', todo: 'list-checks', workflow: 'git-branch', strategy: 'compass', lifecycle: 'shuffle', presales: 'edit', leads: 'radar', okr: 'target', dingtalk: 'message', report: 'trend', msgcenter: 'mail', agents: 'bot', agentloop: 'satellite', dispatch: 'shuffle', kb: 'book', ask: 'message', pet: 'bot', cases: 'file', env: 'globe', datasource: 'database', health: 'shield', logs: 'trend', profile: 'id', settings: 'wrench', setup: 'compass', access: 'shield', 'reply-workflow': 'message' };
    PAGES.forEach(function (p) { if (!pageVisible(p.id)) return; items.push({ g: MODULE_T[p.grp] || '页面', ico: vico[p.id] || 'arrow-right', t: p.t, d: p.id === 'pet' ? '人设 · 技能 · 记忆 · 进化（也可右键桌宠）' : (p.plugin ? '插件『' + p.plugin + '』· 打开页面' : '打开页面'), run: function () { location.href = safeUrl(p.file); } }); });
    items.push({ g: '操作', ico: 'command', t: document.body.classList.contains('smin') ? '显示导航栏' : '隐藏导航栏', d: '⌘\\ 隐藏 / 显示左侧导航栏', run: function () { toggleSideMin(); } });
    items.push({ g: '操作', ico: 'message', t: '问工作台', d: '检索本体 / 知识库 / 关系 / 客户 / 目标 / 案例并生成带引用回答', run: function () { loadAsk().then(function (a) { if (a) a.open(); }); } });
    items.push({ g: '操作', ico: 'bot', t: '问小橙', d: '小橙个人助手 · 人设 / 记忆 / 已启用技能 · 仅本机生成', run: function () { loadAsk().then(function (a) { if (a) a.open({ profile: 'pet' }); }); } });
    items.push({ g: '操作', ico: 'message', t: '问题反馈', d: '提交问题或建议，写入仓库 issue（GitHub / 云效工作项）', run: openFeedback });
    items.push({ g: '操作', ico: 'bot', t: window.SA && window.SA.pet && window.SA.pet.on() ? '隐藏桌宠' : '显示桌宠', d: '右下角桌宠 · 右键可换宠物 / 尺寸', run: function () { loadPet().then(function (p) { if (p) p.toggle(); }); } });
    const opened = {};
    if (capOk('cust')) Object.keys(window.__CUST_PROFILES__ || {}).forEach(function (k) {
      opened[k] = 1;
      items.push({ g: '客户画像', ico: 'user', t: k, d: (CUST_META[k] || {}).seg || '', run: function () { openCust(k); } });
    });
    const prof = new Set(Object.keys(window.__CUST_PROFILES__ || {}));
    if (capOk('cust')) (window.__CUST_POOL__ || []).forEach(function (r) {
      const short = CUST_SHORT[r.name];
      if (!short || prof.has(short)) return;
      opened[short] = 1;
      if (r.ecid) items.push({ g: '客户画像', ico: 'user', t: short, d: r.biz || '', run: function () { openCust(short); } });
    });
    ENTRIES.forEach(function (grp) { grp.links.forEach(function (l) {
      const key = String(l.ico || '').replace(/\uFE0F/g, '').trim();
      items.push({ g: '入口', ico: EMOJI_MAP[key] || 'ext-link', t: l.t, d: l.d, run: function () { if (l.url === '#') return; window.open(safeUrl(l.url), '_blank', 'noopener'); } });
    }); });
    if (capOk('cases')) ((window.__CASES__ || {}).cases || []).slice(0, 40).forEach(function (c) {
      items.push({ g: '案例', ico: 'file', t: c.title || c.key, d: [c.type, c.cust, (c.srcs || []).join('+')].filter(Boolean).join(' · '), run: function () {
        if ((document.body.dataset.page || '') === 'cases') { location.hash = '#/case/' + encodeURIComponent(c.id); return; }
        location.href = safeUrl('cases.html#/case/' + encodeURIComponent(c.id));
      }});
    });
    if (capOk('aone')) ((D() && D().aoneRepos) || []).forEach(function (r) { items.push({ g: 'Aone 仓库', ico: 'git-branch', t: r.name || '—', d: r.path || '', run: function () { if (r.webUrl) window.open(safeUrl(r.webUrl), '_blank', 'noopener'); } }); });
    return items;
  }
  function ckRender() {
    const list = document.getElementById('ck-list');
    const q = CK.q.trim().toLowerCase();
    let arr = q ? CK.items.filter(function (it) { return (it.t + ' ' + (it.d || '')).toLowerCase().indexOf(q) >= 0; })
      : CK.items.filter(function (it) { return MODULE_NAMES[it.g] || it.g === '页面' || it.g === '操作'; }).concat(CK.items.filter(function (it) { return it.g === '客户画像'; }).slice(0, 8));
    CK.view = arr.slice(0, 60);
    if (q) {
      const kq = CK.q.trim().slice(0, 200);
      if (capOk('kb')) CK.view = CK.view.slice(0, 59).concat([{ g: '知识库', ico: 'book', t: '在知识库中搜索 “' + kq + '”', d: '钉钉 / Obsidian / 百炼统一检索', run: function () { location.href = safeUrl('kb.html?q=' + encodeURIComponent(kq)); } }]);
    }
    if (CK.sel >= CK.view.length) CK.sel = 0;
    if (!CK.view.length) { list.innerHTML = '<div class="ck-empty">没有匹配 "<b>' + esc(CK.q) + '</b>" 的结果<br/>试试客户名、入口名或仓库关键词</div>'; return; }
    let html = '', lastG = '';
    CK.view.forEach(function (it, i) {
      if (it.g !== lastG) { html += '<div class="ck-g">' + it.g + '</div>'; lastG = it.g; }
      html += '<div class="ck-it' + (i === CK.sel ? ' on' : '') + '" data-i="' + i + '" role="option" aria-selected="' + (i === CK.sel) + '">' + svgIcon(it.ico) + '<span class="ct">' + esc(it.t) + '</span>' + (it.d ? '<span class="cd">' + esc(it.d) + '</span>' : '') + '</div>';
    });
    list.innerHTML = html;
    const on = list.querySelector('.ck-it.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function ckOpen() {
    if (CK.open) return;
    CK.open = true; CK.items = ckBaseItems(); CK.q = ''; CK.sel = 0;
    document.getElementById('ck-q').value = '';
    ckRender();
    document.getElementById('cmdk-mask').classList.add('on');
    const el = document.getElementById('cmdk');
    el.classList.add('on'); el.setAttribute('aria-hidden', 'false');
    setTimeout(function () { document.getElementById('ck-q').focus(); }, 30);
  }
  function ckClose() {
    if (!CK.open) return;
    CK.open = false;
    document.getElementById('cmdk-mask').classList.remove('on');
    const el = document.getElementById('cmdk');
    el.classList.remove('on'); el.setAttribute('aria-hidden', 'true');
  }
  function ckRun(i) {
    const it = CK.view[i];
    if (!it) return;
    ckClose();
    setTimeout(function () { if (it.run) it.run(); }, 30);
  }
  function ckMove(d) {
    if (!CK.view.length) return;
    CK.sel = (CK.sel + d + CK.view.length) % CK.view.length;
    ckRender();
  }
  function initCmdk() {
    /* 注入 DOM */
    const frag = document.createElement('div');
    frag.innerHTML =
      '<div id="cmdk-mask"></div>' +
      '<div id="cmdk" role="dialog" aria-modal="true" aria-label="命令面板" aria-hidden="true">' +
        '<div class="ck-head">' + svgIcon('search') + '<input id="ck-q" type="text" aria-label="' + esc(tr('ui', 'palette', '搜索页面、客户、入口、仓库')) + '" placeholder="' + esc(tr('ui', 'palette', '搜索页面、客户、入口、仓库')) + '…" autocomplete="off" spellcheck="false"/><span class="kb">ESC</span></div>' +
        '<div class="ck-list" id="ck-list" role="listbox" aria-label="搜索结果"></div>' +
        '<div class="ck-foot"><span><b>↑↓</b> 选择</span><span><b>↵</b> 打开</span><span><b>⌘K</b> 呼出/关闭</span></div>' +
      '</div>';
    while (frag.firstChild) document.body.appendChild(frag.firstChild);
    document.getElementById('kbtn').addEventListener('click', ckOpen);
    document.getElementById('cmdk-mask').addEventListener('click', ckClose);
    const q = document.getElementById('ck-q');
    q.addEventListener('input', function () { CK.q = q.value; CK.sel = 0; ckRender(); });
    const list = document.getElementById('ck-list');
    list.addEventListener('click', function (e) { const it = e.target.closest('.ck-it'); if (it) ckRun(+it.dataset.i); });
    list.addEventListener('mouseover', function (e) {
      const it = e.target.closest('.ck-it'); if (!it) return;
      const i = +it.dataset.i;
      if (i !== CK.sel) { CK.sel = i; Array.prototype.forEach.call(list.querySelectorAll('.ck-it'), function (x) { const on = +x.dataset.i === CK.sel; x.classList.toggle('on', on); x.setAttribute('aria-selected', on); }); }
    });
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); CK.open ? ckClose() : ckOpen(); return; }
      if (!CK.open) return;
      if (e.key === 'Escape') { e.preventDefault(); ckClose(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); ckMove(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); ckMove(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); ckRun(CK.sel); }
    });
  }

  /* ---------------- 客户抽屉 DOM 注入 ---------------- */
  function initCustDrawer() {
    const frag = document.createElement('div');
    frag.innerHTML =
      '<div id="cust-mask"></div>' +
      '<aside id="cust-drawer" aria-hidden="true">' +
        '<div class="cd-head">' +
          '<div class="row1"><h3 id="cd-name">—</h3><button class="cd-close" id="cd-close" title="关闭">✕</button></div>' +
          '<div class="poolname" id="cd-pool"></div>' +
          '<div class="cd-badges" id="cd-badges"></div>' +
        '</div>' +
        '<div class="cd-body" id="cd-body"></div>' +
        '<div class="cd-foot">' + CD_FOOT_CUST + '</div>' +
      '</aside>';
    while (frag.firstChild) document.body.appendChild(frag.firstChild);
    document.addEventListener('click', function (e) {
      const c = e.target.closest('.cchip[data-cust]');
      if (c) { openCust(c.dataset.cust); return; }
      const cs = e.target.closest('[data-case-id]');
      if (cs) {
        const h = '#/case/' + encodeURIComponent(cs.dataset.caseId);
        if ((document.body.dataset.page || '') === 'cases') location.hash = h;
        else location.href = safeUrl('cases.html' + h);
        return;
      }
      if (e.target.id === 'cust-mask' || e.target.id === 'cd-close') closeCust();
    });
    window.addEventListener('hashchange', applyCustRoute);
    applyCustRoute();
  }


  /* ---------------- 启动 ---------------- */
  /* 远端镜像标识（serve.js 注入 OW_REMOTE=1）：直接链到设备台账；桥离线时明确告知只读；
   * 本机 file:// 无此变量，不渲染任何额外元素。 */
  /* 演示模式标识：合成数据 + 只读，不写本机任何数据。 */
  function markDemo() {
    if (document.getElementById('saDemoBadge')) return;
    const meta = document.querySelector('.topbar .meta');
    if (!meta) return;
    const el = document.createElement('span');
    el.id = 'saDemoBadge';
    el.className = 'tag amber';
    el.textContent = '演示数据';
    el.title = '内置合成数据 · 只读 · 不会写入本机';
    meta.insertBefore(el, meta.firstChild);
  }
  function markRemote() {
    if (!REMOTE) return;
    document.documentElement.classList.add('sa-remote');
    let el = document.getElementById('saRemoteBadge');
    if (!el) {
      const meta = document.querySelector('.topbar .meta');
      if (!meta) return;
      el = document.createElement('a');
      el.id = 'saRemoteBadge';
      el.href = 'access.html';
      el.style.color = 'inherit';
      el.style.textDecoration = 'none';
      meta.insertBefore(el, meta.firstChild);
    }
    const ad = ACCESS && ACCESS.device ? ACCESS.device : null;
    const write = !!(ad && ad.write);
    el.className = 'tag' + (BR.on && write ? '' : ' amber');
    el.textContent = BR.on ? '远程 · ' + (write ? '可写' : '只读') : '远程 · 桥离线';
    el.title = BR.on
      ? '远程镜像：' + (ad ? ad.name + ' · ' : '') + (write ? '已授权写操作' : '只读') + '；点击管理访问设备'
      : '远程镜像：本地桥离线，当前只显示快照；点击管理访问设备';
  }
  /* 偏好·默认落地页：每个标签会话首次打开驾驶舱时按 sa.prefs:<工号>.landing 跳转一次（个人中心「偏好」镜像写入） */
  function landingRedirect() {
    if ((document.body.dataset.page || 'index') !== 'index') return false;
    try {
      if (sessionStorage.getItem('sa.landed')) return false;
      sessionStorage.setItem('sa.landed', '1');
      if (!UST.user) return false;
      const pf = JSON.parse(localStorage.getItem(userKey('sa.prefs')) || 'null');
      const pg = pf && pf.landing && PAGES.filter(function (p) { return p.id === pf.landing && p.id !== 'index'; })[0];
      if (pg && !location.hash) { location.replace(pg.file); return true; }
    } catch (e) { /* 隐私模式忽略 */ }
    return false;
  }
  /* 登录守卫：只做对账与一次性提示，不再阻塞页面——未配置 / 未登录时功能页仍可只读浏览。 */
  const PUBLIC_PAGE = 'profile';
  let GATE_EL = null;
  function gatePending(on) {
    if (!on) { if (GATE_EL) { GATE_EL.remove(); GATE_EL = null; } return; }
    if (GATE_EL) return;
    GATE_EL = document.createElement('div');
    GATE_EL.id = 'auth-gate';
    GATE_EL.innerHTML = '<div class="card pad" style="text-align:center;min-width:240px"><b style="font-size:var(--fs-h)">正在校验登录态…</b></div>';
    document.body.appendChild(GATE_EL);
  }
  /* 未登录提示：不再强制跳登录页——功能页按缓存 / 快照只读可用，登录只影响刷新与写入 */
  function loginPrompt() {
    if (document.getElementById('auth-prompt')) return;
    try { if (sessionStorage.getItem('sa.authPromptLater')) return; } catch (e) { /* 隐私模式忽略 */ }
    const el = document.createElement('div');
    el.id = 'auth-prompt';
    el.innerHTML = '<div class="card pad"><b>尚未登录 · 当前只读</b>'
      + '<div style="margin-top:4px;font-size:var(--fs-sub);color:var(--ink-3)">浏览与快照不受影响；登录后可刷新、保存与切换数据归属。</div>'
      + '<div style="display:flex;gap:8px;margin-top:10px"><button class="btn sm primary" type="button" id="auth-go">使用 OA 登录态登录</button>'
      + '<button class="btn sm" type="button" id="auth-later">稍后</button></div></div>';
    document.body.appendChild(el);
    el.querySelector('#auth-go').addEventListener('click', function () { el.remove(); gotoLogin(); });
    el.querySelector('#auth-later').addEventListener('click', function () {
      el.remove();
      try { sessionStorage.setItem('sa.authPromptLater', '1'); } catch (e) { /* 忽略 */ }
    });
  }
  /* 左下角：系统设置与关于平台常驻入口（rail 底部，图标 + 悬浮说明）。 */
  function initSideLinks() {
    const side = document.querySelector('.side');
    if (!side || document.querySelector('.rail-acts')) return;
    const box = document.createElement('div');
    box.className = 'rail-acts';
    box.innerHTML = '<a class="rail-act" href="settings.html" title="系统设置" aria-label="系统设置">⚙</a>'
      + '<a class="rail-act" href="settings.html#about" title="关于平台" aria-label="关于平台">ⓘ</a>';
    const tg = side.querySelector('.side-toggle');
    if (tg && tg.parentNode === side) side.insertBefore(box, tg); else side.appendChild(box);
  }

  /* 品牌注入：侧栏 brand 区文本与 Logo 由 __SA_SITE__.brand 覆盖（html 静态文本为未配置默认值）；
   * logo 为图片地址时作背景图，否则当文本/emoji（≤8 字符）写入 Logo 块，空串保持壳默认。 */
  /* 顶栏常驻动作：主题 / 语言 / 小橙。全站注入，右侧只保留这组 + 消息铃铛 + 反馈 + 头像。
   * 图标态：名称由 CSS 藏起（.mk-t），悬浮 / 聚焦走 data-tip 全局气泡（#sa-tip）。 */
  function injectTopActions() {
    const meta = document.querySelector('.topbar .meta');
    if (!meta) return;
    const btn = function (id, label, svg, tip) {
      const b = document.createElement('button');
      b.type = 'button'; b.id = id; b.className = 'kbtn';
      b.setAttribute('aria-label', tip);
      b.setAttribute('data-tip', label || tip);
      b.innerHTML = svg + '<span class="mk-t">' + esc(label) + '</span>';
      return b;
    };
    const THEME_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
    const LANG_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a14.5 14.5 0 0 1 0 20 14.5 14.5 0 0 1 0-20"/></svg>';
    const PET_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><circle cx="9" cy="9" r="1"/><circle cx="15" cy="9" r="1"/></svg>';
    const modeT = { auto: '跟随系统', light: '浅色', dark: '深色' };
    const themeBtn = btn('themeBtn', '', THEME_SVG, '主题：切换浅色 / 深色 / 跟随系统');
    const paintTheme = function () {
      const m = themeGet();
      const t = modeT[m] || m;
      themeBtn.setAttribute('aria-label', '主题：' + t + '（点击切换）');
      themeBtn.setAttribute('data-tip', '主题：' + t);
      themeBtn.querySelector('.mk-t').textContent = t;
    };
    paintTheme();
    themeBtn.addEventListener('click', function () {
      const order = ['auto', 'light', 'dark'];
      const cur = order.indexOf(themeGet());
      themeSet(order[(cur + 1) % order.length]);
      paintTheme();
    });
    const langA = document.createElement('a');
    langA.id = 'langBtn'; langA.className = 'kbtn';
    langA.href = safeUrl(langHref());
    const langTip = currentLang() === 'en-US' ? '切换到中文' : 'Switch to English';
    langA.setAttribute('aria-label', langTip);
    langA.setAttribute('data-tip', langTip);
    langA.innerHTML = LANG_SVG + '<span class="mk-t">' + (currentLang() === 'en-US' ? 'EN' : '中') + '</span>';
    const petBtn = btn('petBtn', '小橙', PET_SVG, '小橙对话：个人助手 · 仅本机生成');
    petBtn.addEventListener('click', function () {
      loadAsk().then(function (a) { if (a) a.open({ profile: 'pet' }); });
    });
    const fb = document.getElementById('feedbackBtn');
    [themeBtn, langA, petBtn].forEach(function (el) {
      if (fb && fb.parentNode === meta) meta.insertBefore(el, fb); else meta.appendChild(el);
    });
  }
  /* 顶栏常驻问题反馈入口：与插件市场并排，所有页面零 HTML 改动 */
  function injectFeedbackBtn() {
    const meta = document.querySelector('.topbar .meta');
    if (!meta || document.getElementById('feedbackBtn')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'feedbackBtn';
    b.className = 'kbtn';
    b.setAttribute('aria-label', tr('actions', 'feedback', '问题反馈') + '：提交问题或建议，写入仓库 issue（GitHub / 云效工作项）');
    b.setAttribute('data-tip', tr('actions', 'feedback', '问题反馈'));
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/></svg>'
      + '<span class="mk-t">' + esc(tr('actions', 'feedback', '问题反馈')) + '</span>';
    b.addEventListener('click', openFeedback);
    const m = document.getElementById('marketBtn');
    if (m && m.parentNode === meta) meta.insertBefore(b, m); else meta.appendChild(b);
  }

  function injectBrand() {
    const el = document.querySelector('.brand');
    if (!el) return;
    const b = SITE.brand || {};
    const h = el.querySelector('h1'), p = el.querySelector('p'), lg = el.querySelector('.logo');
    if (h && b.title) h.textContent = b.title;
    if (p && b.subtitle) p.textContent = b.subtitle;
    if (lg && b.logo) {
      if (/^(https?:\/\/|\/|data:image\/)/.test(b.logo)) {
        /* OSS 桶带 Referer 白名单（只放行品牌站点域名，允许空 Referer）：
         * CSS background 无法声明 referrerpolicy，浏览器带本地页 Referer 取图会被 403，
         * 再被 ORB 拦掉，表现为 Logo 不显示。统一用 <img referrerpolicy="no-referrer">。 */
        lg.style.backgroundImage = '';
        lg.textContent = '';
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.draggable = false;
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block';
        img.onerror = function () {
          lg.textContent = '本';
          lg.style.backgroundImage = '';
        };
        img.src = b.logo;
        lg.appendChild(img);
      } else {
        lg.style.backgroundImage = '';
        lg.textContent = b.logo.slice(0, 8);
      }
    }
  }
  /* ---------------- 能力门禁（boot 前置） ----------------
   * 静态 DOM：data-cap="a|b"（任一 ok 即保留）不满足时整块移除，页面脚本无需逐个判空；
   * 直达被隐藏页：覆盖层提示 3 秒后回驾驶舱（先于登录门禁——无论登录与否页面都不可用）。 */
  function applyCaps() {
    document.querySelectorAll('[data-cap]').forEach(function (el) {
      const cs = String(el.dataset.cap || '').split('|');
      if (!cs.filter(Boolean).some(capOk)) el.remove();
    });
  }
  let GATE_TM = null;
  function capGate() {
    const id = document.body.dataset.page || 'index';
    if (REMOTE && REMOTE_HIDDEN.indexOf(id) >= 0) {
      const el = document.createElement('div');
      el.id = 'cap-gate';
      el.innerHTML = '<div class="card pad" style="text-align:center;min-width:250px;box-shadow:var(--shadow)">'
        + '<b style="font-size:var(--fs-h)">本机助手控制台在远程镜像下不可用</b>'
        + '<div style="margin-top:8px;font-size:var(--fs-sub);color:var(--ink-3)">该页内嵌 MacMini 本机 daemon，请回 MacBook 打开 · 3 秒后返回驾驶舱</div></div>';
      document.body.appendChild(el);
      GATE_TM = setTimeout(function () { location.replace('index.html'); }, 3000);
      return true;
    }
    if (pageVisible(id)) return false;
    /* 家族页（案例库三库同页）：本体被关但任一子库仍开 → 放行，由页面脚本收掉对应库面板 */
    if (subPagesOf(id).some(function (p) { return pageVisible(p.id); })) return false;
    const pg = PAGES.filter(function (p) { return p.id === id; })[0];
    const pl = pluginState(id);
    const title = pg ? pg.t : capName(id);
    /* 关闭原因分流：插件关闭 → 插件中心；缺依赖且有指引 → 接入指引；其余 → 插件中心 */
    let why = '能力未开通', href = 'plugins.html', hrefT = '前往插件中心';
    if (pl && (pl.mode === 'off' || pl.mode === 'removed')) { why = '页面已在插件中心关闭'; hrefT = '前往插件中心开启'; }
    else if (pl && pl.guide) { why = '数据源依赖未接入'; href = 'setup.html#guide/' + pl.guide; hrefT = '前往接入指引'; }
    const el = document.createElement('div');
    el.id = 'cap-gate';
    el.innerHTML = '<div class="card pad" style="text-align:center;min-width:250px;box-shadow:var(--shadow)">'
      + '<b style="font-size:var(--fs-h)">「' + esc(title) + '」' + esc(why) + '</b>'
      + '<div style="margin-top:8px;font-size:var(--fs-sub);color:var(--ink-3)">3 秒后返回驾驶舱 · <a href="' + href + '">' + hrefT + '</a></div></div>';
    document.body.appendChild(el);
    GATE_TM = setTimeout(function () { location.replace('index.html'); }, 3000);
    return true;
  }
  function boot(pageInit) {
    if (capGate()) return;
    if (landingRedirect()) return;
    const start = function () {
      applyCaps();
      renderNav();
      initModuleTabs();
      initSceneValue();
      initTopbarVar();
      initScrollRegions();
      injectBrand();
      const mbtn = document.getElementById('mbtn');
      if (mbtn) mbtn.addEventListener('click', function () { setSide(!document.querySelector('.side').classList.contains('open')); });
      const smask = document.getElementById('side-mask');
      if (smask) smask.addEventListener('click', function () { setSide(false); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !CK.open) { closeCust(); setSide(false); } });
      initSideToggle();
      initSideLinks();
      initCustDrawer();
      initCmdk();
      initTip();
      renderTop();
      injectFeedbackBtn();
      injectTopActions();
      initUserMenu();
      initNewDataBanner();
      DM.init();
      if (pageInit) pageInit();
      DM.ready();
      loadNotify(); /* notify.js 自挂载（ST.mounted 防重入）；此处仅触发加载 */
      loadPet(); /* pet.js 自挂载；偏好关闭时不渲染 */
      loadQrTree(); /* qr-tree.js 自挂载（QR_LOADER 防重入）；数据缺失/未配置即无卡片 */
      initSetupBanner(); /* 首启向导横幅（放最后：依赖 .wrap 已就位，失败静默） */
    };
    if (DEMO) { start(); markDemo(); return; }
    if ((document.body.dataset.page || 'index') === PUBLIC_PAGE) { start(); if (REMOTE) bridgePing().then(markRemote); return; }
    if (UST.user) {
      /* 缓存身份先渲染；桥在线对账若发现桥侧已无登录（如在别处退出）→ 只提示，不打断浏览 */
      start();
      authSync().then(function (r) {
        markRemote();
        if (!r.user && !REMOTE && r.on) loginPrompt();
      });
      return;
    }
    /* 无任何登录数据：先与桥对账（可能只是本页缓存缺失）；确认未登录后提示登录但不跳转。
     * 远端镜像（MacMini 供页面）桥离线时不提示——Basic Auth 已挡住访问，直接按快照只读展示。 */
    gatePending(true);
    authSync().then(function (r) {
      gatePending(false);
      if (!r.user && !REMOTE && r.on) loginPrompt();
      start();
      markRemote();
    });
  }

  /* ---------------- 页级 Tab（一屏壳） ----------------
   * 骨架约定（HTML 先行）：root 下 .ptabs（button.pt-tab[data-tab=id]）+ .ppanel[data-panel=id]。
   * 面板吃满剩余高度、内部滚动（.ppanel.active）；仅剩一个可见 Tab 时整行自动隐藏。
   * 返回 {set, show, setCount, sync, active}：show 切换 Tab 可见性（空数据/能力缺失场景），
   * setCount 挂徽标数字，sync 在外部直接改 hidden 后兜底重算。 */
  function panelTabs(rootSel, opts) {
    const root = typeof rootSel === 'string' ? document.querySelector(rootSel) : rootSel;
    if (!root) return null;
    const opt = opts || {};
    const bar = root.querySelector('.ptabs');
    const btns = Array.prototype.slice.call(root.querySelectorAll('.ptabs .pt-tab'));
    const panelOf = {};
    root.querySelectorAll('.ppanel[data-panel]').forEach(function (p) { panelOf[p.dataset.panel] = p; });
    if (!btns.length || !bar) return null;
    const storeKey = opt.persist ? 'sa.ptab.' + opt.persist : null;
    let saved = null;
    if (storeKey) { try { saved = localStorage.getItem(storeKey); } catch (e) { /* 隐私模式忽略 */ } }
    let active = null;
    function btnOf(id) { return btns.filter(function (b) { return b.dataset.tab === id; })[0]; }
    function visibleIds() { return btns.filter(function (b) { return !b.hidden; }).map(function (b) { return b.dataset.tab; }); }
    function set(id) {
      const b = btnOf(id);
      if (!b || b.hidden) id = visibleIds()[0];
      if (!id) return;
      active = id;
      btns.forEach(function (x) { x.classList.toggle('active', x.dataset.tab === id); });
      Object.keys(panelOf).forEach(function (k) { panelOf[k].classList.toggle('active', k === id); });
      if (storeKey) { try { localStorage.setItem(storeKey, id); } catch (e) { /* 隐私模式忽略 */ } }
      /* 面板重新可见后才知道自己是否溢出：切 Tab 时补标内滚区（隐藏时量为 0，不会被误标） */
      scanScrollRegions();
      if (opt.onChange) opt.onChange(id);
      /* 整段滚动页：切 Tab 把视图拉回 Tab 行，否则沿用上一个面板的滚动深度，短面板会被浏览器夹到底部。
       * 只往上拉不往下推，首屏加载不受影响（Tab 行吸顶在 --tb-h 处，留 8px 呼吸位）。 */
      const top = root.getBoundingClientRect().top - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tb-h')) || 0) - 8;
      if (top < 0) window.scrollBy({ top: top, behavior: 'auto' });
    }
    function sync() {
      const vis = visibleIds();
      bar.hidden = vis.length < 2;
      if (vis.indexOf(active) < 0) set(vis[0]);
    }
    btns.forEach(function (b) {
      b.addEventListener('click', function () { if (!b.hidden && b.dataset.tab !== active) set(b.dataset.tab); });
    });
    active = (saved && btnOf(saved) && !btnOf(saved).hidden) ? saved
      : (opt.initial && btnOf(opt.initial) && !btnOf(opt.initial).hidden) ? opt.initial
      : visibleIds()[0];
    set(active);
    return {
      set: set, sync: sync,
      get active() { return active; },
      show: function (id, on) {
        const b = btnOf(id);
        if (!b) return;
        b.hidden = !on;
        if (panelOf[id]) panelOf[id].hidden = !on;
        sync();
      },
      setCount: function (id, n) {
        const b = btnOf(id);
        if (!b) return;
        let c = b.querySelector('.qcnt');
        if (n == null || n === '') { if (c) c.remove(); return; }
        if (!c) { c = document.createElement('span'); c.className = 'qcnt'; b.appendChild(c); }
        c.textContent = n;
      }
    };
  }

  /* ---------------- 导出 ---------------- */
  window.SA = {
    esc: esc, safeUrl: safeUrl, wan: wan, fmtPct: fmtPct, stColor: stColor, stText: stText, stTag: stTag,
    cap: capOk, capState: capState, pageVisible: pageVisible, capName: capName, pluginState: pluginState,
    atomState: atomState, atomEnabled: atomEnabled,
    theme: { get: themeGet, set: themeSet },
    capMissing: function (id) { const c = CAPS && CAPS.caps && CAPS.caps[id]; return (c && c.missing) || []; },
    hkVisible: hkVisible, groupCapOk: groupCapOk,
    healthCls: healthCls, healthLabel: healthLabel, healthState: healthState, relAge: relAge,
    svgIcon: svgIcon, icoHtml: icoHtml, EMOJI_MAP: EMOJI_MAP,
    tipIcon: tipIcon, tipChip: tipChip,
    PAGES: PAGES, MODULES: MODULES, moduleOf: moduleOf, ENTRIES: ENTRIES, CUST_META: CUST_META, CUST_SHORT: CUST_SHORT,
    CAMPAIGN_BASE: CAMPAIGN_BASE, CAMP_LABELS: CAMP_LABELS, CAMP_SEGS: CAMP_SEGS, CAMP_FOCUS: CAMP_FOCUS,
    campaign: campaign,
    HEALTH_KEYS: HEALTH_KEYS, CD_FOOT_CUST: CD_FOOT_CUST,
    setFresh: setFresh, FRESH_GROUPS: FRESH_GROUPS, fresh: fresh, copyText: copyText,
    wakeFrames: wakeFrames, renderTop: renderTop, cdCell: cdCell, cdLi: cdLi,
    panelTabs: panelTabs, sceneSet: sceneSet,
    openCust: openCust, closeCust: closeCust, boot: boot, openFeedback: openFeedback,
    custOpenable: custOpenable, poolRow: poolRow, loadLive: loadLive, loadAsk: loadAsk, normCustBase: normCustBase, normCustValue: normCustValue,
    bizErrHtml: bizErrHtml, normPplRows: normPplRows, pplPipeHtml: pplPipeHtml, overviewHtml: overviewHtml,
    bridge: bridge, bridgeRemote: REMOTE, access: ACCESS, user: getUser, setUser: setUser, onUser: onUser, userKey: userKey,
    avatarHtml: avatarHtml, photoUrl: photoUrl, srcLabel: srcLabel, snapOwner: snapOwner, ownerMismatch: ownerMismatch,
    refreshMine: refreshMine, toggleSideMin: toggleSideMin, relAgeMs: relAgeMs, gotoLogin: gotoLogin, setSessionState: setSessionState,
    lang: currentLang, tr: tr,
    demo: DM.set, demoOn: DM.on, demoLearn: DM.learn, demoText: DM.text
  };
})();
