/* Open Workbench · 素材只读预览弹层（assets/components/artview.js）
 * AI×工业软件（会话产物）与千问办公案例库（PPT / 案例卡 / GIF / 还原产物 / 操作视频）共用：
 * 一处实现弹层、md 渲染与各类资产的预览方式，避免两个页面各写一套预览逻辑后又走样。
 *
 * 只认 token，不认路径：真身路径只在本机索引里（data/artifacts.index.json / data/qwc.index.json），
 * 页面拿 base + '/artifact/<token>' 取流；视频同样走这条通道（Range 由桥支持，可拖进度）。
 * 沙箱口径：html 用 sandbox 属性 + 桥侧 CSP sandbox 双保险，沙箱页是不透明源，碰不到桥的写接口。
 * 演示模式：调用方负责拦截（素材里含客户真名，DOM 脱敏盖不住 iframe / 视频画面）。 */
(function () {
  'use strict';
  function S() { return window.SA || {}; }
  function esc(s) { return (S().esc || String)(s == null ? '' : s); }

  function kindOf(ext) {
    const x = String(ext || '').toLowerCase();
    if (x === 'md') return 'md';
    if (x === 'txt' || x === 'csv' || x === 'json') return 'text';
    if (x === 'png' || x === 'jpg' || x === 'jpeg' || x === 'gif' || x === 'webp' || x === 'svg') return 'img';
    if (x === 'pdf') return 'pdf';
    if (x === 'html' || x === 'htm') return 'html';
    if (x === 'mp4' || x === 'mov' || x === 'm4v' || x === 'webm') return 'video';
    return 'file';
  }
  function fmtSize(n) {
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return Math.max(1, Math.round(n / 1024)) + ' KB';
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  /* 轻量 md 渲染：标题 / 列表 / 表格 / 引用 / 代码块 / 行内强调与链接，够看逐字稿与说明 */
  function mdInline(s) {
    const safeUrl = S().safeUrl || String;
    let t = esc(s);
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, function (_, txt, url) {
      return '<a href="' + esc(safeUrl(url)) + '" target="_blank" rel="noopener">' + txt + '</a>';
    });
    return t;
  }
  function mdToHtml(src) {
    const lines = String(src || '').replace(/\r/g, '').split('\n');
    const out = [];
    let i = 0, list = null;
    const closeList = function () { if (list) { out.push('</' + list + '>'); list = null; } };
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) {
        closeList();
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (!l.trim()) { closeList(); i++; continue; }
      let m = /^(#{1,4})\s+(.*)$/.exec(l);
      if (m) { closeList(); const n = m[1].length; out.push('<h' + n + '>' + mdInline(m[2]) + '</h' + n + '>'); i++; continue; }
      if (/^(?:---|\*\*\*|___)\s*$/.test(l)) { closeList(); out.push('<hr>'); i++; continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        closeList();
        const cells = function (row) {
          return row.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return mdInline(c.trim()); });
        };
        const head = cells(l);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push('<table><thead><tr>' + head.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr></thead><tbody>'
          + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('')
          + '</tbody></table>');
        continue;
      }
      m = /^\s*[-*+]\s+(.*)$/.exec(l);
      if (m) { if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + mdInline(m[1]) + '</li>'); i++; continue; }
      m = /^\s*\d+[.)]\s+(.*)$/.exec(l);
      if (m) { if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + mdInline(m[1]) + '</li>'); i++; continue; }
      m = /^>\s?(.*)$/.exec(l);
      if (m) { closeList(); out.push('<blockquote>' + mdInline(m[1]) + '</blockquote>'); i++; continue; }
      const buf = [l]; i++;
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>|[-*+]\s|\d+[.)]\s)/.test(lines[i])) buf.push(lines[i++]);
      out.push('<p>' + mdInline(buf.join('\n')).replace(/\n/g, '<br>') + '</p>');
    }
    closeList();
    return out.join('\n');
  }

  let BOX = null;
  function ensure() {
    if (BOX && document.getElementById('artModal')) return BOX;
    const m = document.createElement('div');
    m.id = 'artModal'; m.className = 'art-modal'; m.setAttribute('aria-hidden', 'true');
    m.innerHTML = '<div class="am-mask" data-am-close></div>'
      + '<div class="am-box" role="dialog" aria-modal="true" aria-label="素材预览">'
      + '<div class="am-head"><b id="amTitle"></b><span id="amMeta" class="dim"></span>'
      + '<span class="am-acts"><span class="am-nav" id="amNav" hidden>'
      + '<button type="button" data-am-prev aria-label="上一个" title="上一个">‹</button>'
      + '<span id="amCount"></span>'
      + '<button type="button" data-am-next aria-label="下一个" title="下一个">›</button></span>'
      + '<a id="amOpen" target="_blank" rel="noopener">新窗口 ↗</a><a id="amDl" download>下载</a>'
      + '<button type="button" class="vm-x" data-am-close aria-label="关闭素材">✕</button></span></div>'
      + '<div class="am-body" id="amBody"></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) {
      if (e.target.closest('[data-am-close]')) { close(); return; }
      if (e.target.closest('[data-am-prev]')) { step(-1); return; }
      if (e.target.closest('[data-am-next]')) step(1);
    });
    BOX = {
      root: m,
      title: m.querySelector('#amTitle'),
      meta: m.querySelector('#amMeta'),
      body: m.querySelector('#amBody'),
      open: m.querySelector('#amOpen'),
      dl: m.querySelector('#amDl'),
      nav: m.querySelector('#amNav'),
      count: m.querySelector('#amCount'),
      token: ''
    };
    return BOX;
  }

  /* 组内翻页（如一个客户的 4 张风格 1 页图）：open(list[0], list) 即可逐张看 */
  let LIST = [], AT = 0;
  function step(d) {
    if (LIST.length < 2) return;
    AT = (AT + d + LIST.length) % LIST.length;
    show(LIST[AT]);
  }

  /* item: { token, name, ext, size, title }；list 可选，给出即可在弹层里前后翻看同组素材 */
  function open(item, list) {
    if (!item || !item.token) return;
    LIST = (list || []).filter(function (x) { return x && x.token; });
    AT = Math.max(0, LIST.indexOf(item));
    if (!LIST.length) LIST = [item];
    show(item);
  }
  function show(item) {
    if (!item || !item.token) return;
    const box = ensure();
    const safeUrl = S().safeUrl || String;
    const kind = kindOf(item.ext);
    const title = item.title || item.name || '素材';
    const page = kind === 'pdf' ? Math.max(0, Math.floor(Number(item.page) || 0)) : 0;
    box.token = item.token;
    box.title.textContent = title;
    box.meta.textContent = [String(item.ext || '').toUpperCase(), page ? 'P' + page : '', fmtSize(item.size)].filter(Boolean).join(' · ');
    if (box.nav) {
      box.nav.hidden = LIST.length < 2;
      if (box.count) box.count.textContent = (AT + 1) + ' / ' + LIST.length;
    }
    box.body.className = 'am-body k-' + kind;
    box.body.innerHTML = '<div class="am-loading">正在从本地桥读取…</div>';
    box.open.removeAttribute('href'); box.dl.removeAttribute('href');
    box.root.classList.add('on'); box.root.setAttribute('aria-hidden', 'false');
    const x = box.root.querySelector('[data-am-close]');
    if (x) x.focus();
    (S().bridge ? S().bridge.ping() : Promise.resolve(false)).then(function (on) {
      const base = on ? (((S().bridge.state() || {}).base) || '') : '';
      if (!box.root.classList.contains('on') || box.token !== item.token) return;
      if (!base) { box.body.innerHTML = '<div class="am-file"><b>本地桥未运行</b><p>素材预览依赖本地服务；启动桥后重试。</p></div>'; return; }
      const url = base + '/artifact/' + item.token;
      /* 案例合集 PDF 常一份装多页案例：page 走浏览器 PDF 阅读器的 #page 定位，不切文件 */
      const view = page ? url + '#page=' + page : url;
      box.open.href = safeUrl(view); box.dl.href = safeUrl(url + '?dl=1');
      const label = esc(title);
      if (kind === 'img') { box.body.innerHTML = '<img alt="' + label + '" src="' + esc(url) + '">'; return; }
      if (kind === 'pdf') { box.body.innerHTML = '<iframe title="' + label + '" src="' + esc(view) + '"></iframe>'; return; }
      if (kind === 'html') {
        /* 产物常引外部 CDN：脚本挂起时 iframe 会长时间空白，给一句加载提示（load 后撤掉），
         * 并指向右上「新窗口」——外网可用时那边能直接打开 */
        box.body.innerHTML = '<div class="am-hint" id="amHint">正在加载还原产物…若一直空白，产物可能引用了外网 CDN，可点右上「新窗口」打开</div>'
          + '<iframe title="' + label + '" sandbox="allow-scripts allow-popups allow-forms" src="' + esc(url) + '"></iframe>';
        const fr = box.body.querySelector('iframe');
        fr.addEventListener('load', function () {
          const h = box.body.querySelector('.am-hint');
          if (h) h.remove();
        });
        return;
      }
      if (kind === 'video') {
        box.body.innerHTML = '<video controls playsinline preload="metadata" src="' + esc(url) + '"></video>';
        return;
      }
      if (kind === 'file') {
        box.body.innerHTML = '<div class="am-file"><b>' + esc(item.name || title) + '</b><p>浏览器不能直接预览该格式，下载后用本地应用打开。</p>'
          + '<a class="rfbtn" href="' + esc(safeUrl(url + '?dl=1')) + '" download>下载文件</a></div>';
        return;
      }
      box.body.innerHTML = '<div class="am-loading">正在读取正文…</div>';
      fetch(url, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      }).then(function (txt) {
        if (!box.root.classList.contains('on') || box.token !== item.token) return;
        if (kind === 'md') box.body.innerHTML = '<div class="art-doc">' + mdToHtml(txt) + '</div>';
        else {
          if (kind === 'text' && String(item.ext).toLowerCase() === 'json') {
            try { txt = JSON.stringify(JSON.parse(txt), null, 2); } catch (e) { /* 原样显示 */ }
          }
          if (txt.length > 400000) txt = txt.slice(0, 400000) + '\n…（已截断）';
          box.body.innerHTML = '<pre class="art-pre">' + esc(txt) + '</pre>';
        }
        box.body.scrollTop = 0;
      }).catch(function (e) {
        box.body.innerHTML = '<div class="note">读取失败：' + esc((e && e.message) || e) + '（确认本地桥在运行）</div>';
      });
    });
  }

  /* 关闭并释放 iframe / video（暂停取流）；返回是否真的关掉了（路由与 ESC 依赖这个返回值） */
  function close() {
    const m = document.getElementById('artModal');
    if (!m || !m.classList.contains('on')) return false;
    if (m.contains(document.activeElement) && document.activeElement.blur) document.activeElement.blur();
    const v = m.querySelector('video');
    if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 已释放 */ } }
    const body = document.getElementById('amBody');
    if (body) body.innerHTML = '';
    m.classList.remove('on'); m.setAttribute('aria-hidden', 'true');
    if (BOX) BOX.token = '';
    LIST = []; AT = 0;
    return true;
  }

  window.OW_ART = { kindOf: kindOf, fmtSize: fmtSize, mdToHtml: mdToHtml, open: open, close: close, isOpen: function () {
    const m = document.getElementById('artModal'); return !!(m && m.classList.contains('on'));
  } };
})();
