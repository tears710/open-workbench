/* ============================================================
 * Open Workbench · qr-tree.js（右下角微信图标，悬停展开公众号二维码树，零依赖）
 * 直接嵌入 ICQR Magic Tree 服务（tree.icqr.com），不再本地自绘：
 *   · 默认仅右下角一枚微信图标按钮；悬停 / 键盘聚焦向上展开取景窗卡片，
 *     iframe 与可达性探测均延迟到首次悬停才发起——不悬浮不请求外部服务。
 *   · ICQR 内部按 400×640 竖版渲染（拒绝横版/小视口，"Unsupported
 *     screen size"），缩放裁掉其 logo 与底部输入条，取景带 [104,436]
 *     同时罩住 3D 树（树冠顶 113 / 地面底 416）与摊平后的平面码（161..433）。
 *   · 点击树由 ICQR 就地 3D⇄2D 摊平/还原（它只认可信触摸/点击），
 *     摊平码透过取景窗 jsQR 实测可扫（2026-10 headless 验证）。
 *   · 季节按月份编码进分享 URL：q = base64url(<季节><配色><链接>)，
 *     0 春 / 1 夏 / 2 秋（ICQR 无冬景，12/1/2 月回落秋景），配色 0 为默认。
 *   · 可达性探测失败（离线）时摘 iframe 退化为纯占位。
 *   · 演示模式整组 CSS 隐藏（app.css html.demo .qrdock）：对客演示
 *     不展示个人公众号入口；lifecycle 的 .lv-dock 异常角标同角时本组让位。
 *
 * 数据契约：data/wechat_qr.js 注入 window.__SA_WECHAT_QR__
 *   { url: "公众号链接（原二维码解码内容）" }
 *   缺失或为空时不渲染（未配置即隐藏）。
 * ============================================================ */
(function () {
  'use strict';

  var D = window.__SA_WECHAT_QR__;
  if (!D || !D.url || !/^https?:\/\//i.test(D.url)) return;

  var BASE = 'https://tree.icqr.com/';
  var PROBE = BASE + 'favicon/favicon-96x96.png';

  /* ICQR 分享编码：q = base64url(<季节><配色><链接>)，utf-8 安全。
     解码端按两位数字前缀切分，缺位或顺序不对会整块回退默认站点。 */
  function seasonDigit(m) {
    if (m >= 3 && m <= 5) return '0';
    if (m >= 6 && m <= 8) return '1';
    return '2';
  }
  function b64url(s) {
    var b = new TextEncoder().encode(s), o = '', i;
    for (i = 0; i < b.length; i++) o += String.fromCharCode(b[i]);
    return btoa(o).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  var SHARE = BASE + '?q=' + b64url(seasonDigit(new Date().getMonth() + 1) + '0' + D.url);

  var ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<path d="M9.2 3.4C5.5 3.4 2.5 6 2.5 9.1c0 1.8.95 3.4 2.45 4.5l-.6 2.2a.5.5 0 0 0 .73.57l2.4-1.35c.53.13 1.08.2 1.65.2h.32a6.7 6.7 0 0 1-.26-1.8c0-3.2 3-5.8 6.7-5.8h.36C15.2 5.2 12.5 3.4 9.2 3.4z"/>' +
    '<path d="M16.6 8.7c-3.3 0-6 2.3-6 5.1s2.7 5.1 6 5.1c.6 0 1.2-.08 1.75-.22l2.13 1.17a.45.45 0 0 0 .66-.5l-.56-2c1.3-.95 2.07-2.2 2.07-3.56 0-2.8-2.7-5.1-6.05-5.1z"/>' +
    '<circle cx="6.9" cy="8.7" r="1" fill="#fff"/>' +
    '<circle cx="11.2" cy="8.7" r="1" fill="#fff"/>' +
    '<circle cx="14.6" cy="13.7" r=".9" fill="#fff"/>' +
    '<circle cx="18.4" cy="13.7" r=".9" fill="#fff"/>' +
    '</svg>';

  function mount() {
    var el = document.createElement('div');
    el.className = 'qrdock';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qrdock-btn';
    btn.title = '微信公众号二维码';
    btn.setAttribute('aria-label', '微信公众号二维码');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = ICON;

    var pop = document.createElement('div');
    pop.className = 'qrpop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '微信公众号二维码树');
    pop.innerHTML = '<div class="qrt"><span class="qrt-stage"><span class="qrt-skel" aria-hidden="true"></span></span></div>';

    /* 首次悬停 / 聚焦才挂 iframe 与探测，不悬浮不请求外部服务 */
    var built = false;
    function build() {
      if (built) return;
      built = true;
      btn.setAttribute('aria-expanded', 'true');

      var stage = pop.querySelector('.qrt-stage');
      var f = document.createElement('iframe');
      f.className = 'qrt-frame';
      f.src = SHARE;
      f.title = '微信公众号二维码树，点树摊平为可扫平面码';
      f.setAttribute('referrerpolicy', 'no-referrer');
      f.setAttribute('allow', 'autoplay');
      f.addEventListener('load', function () { stage.classList.add('qrt-live'); });
      stage.appendChild(f);

      /* 可达性探测：离线时退化为纯占位，不渲染半截 iframe */
      var img = new Image(), settled = false;
      var probeT = setTimeout(function () { if (!settled) { settled = true; markOffline(); } }, 8000);
      img.onload = function () { if (!settled) { settled = true; clearTimeout(probeT); } };
      img.onerror = function () { if (!settled) { settled = true; clearTimeout(probeT); markOffline(); } };
      img.src = PROBE + '?t=' + Date.now();

      function markOffline() {
        stage.classList.add('qrt-dead');
        if (f.parentNode) f.parentNode.removeChild(f);
        pop.title = '微信公众号二维码树 · 需联网后重试';
      }
    }

    el.addEventListener('mouseenter', build);
    el.addEventListener('focusin', build);

    el.appendChild(pop);
    el.appendChild(btn);
    document.body.appendChild(el);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
