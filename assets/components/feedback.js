/* ============================================================
 * assets/components/feedback.js
 * 问题反馈弹窗：顶栏按钮 / 头像菜单 / ⌘K 三处共用。
 * 提交走本地桥 POST /feedback（GitHub issue 或云效工作项，未配置则本地暂存）；
 * 桥离线时禁用提交并给出提示，避免把反馈丢在浏览器里。
 *
 * 截图：Electron 桌面端打开弹窗前自动截当前页面（window.owDesktop.capture，见 desktop/preload.js）；
 * 浏览器无法静默截屏，降级为粘贴 / 拖拽 / 选文件。截图随反馈落 ~/.open-workbench/feedback/，
 * 反馈 ID（FB-YYYYMMDD-XXXX）同时写进 issue 正文与本机 logs/feedback.jsonl，便于追溯日志。
 * ============================================================ */
(function () {
  'use strict';
  if (window.SA && window.SA.feedback) return;
  var S = window.SA;
  if (!S) return;
  var esc = S.esc;

  var MAX_SHOTS = 3;
  var SHOT_MAX_BYTES = 3 * 1024 * 1024;
  var ST = { built: false, open: false, busy: false, type: 'bug', status: null, statusErr: '', err: '', result: null, shots: [] };
  var host = null;

  function pageName() {
    var p = (location.pathname || '').split('/').pop();
    return p || 'index.html';
  }

  function build() {
    if (ST.built) return;
    host = document.createElement('div');
    host.id = 'fbkMask';
    host.className = 'fbk-mask';
    host.setAttribute('aria-hidden', 'true');
    host.innerHTML = ''
      + '<div class="fbk" role="dialog" aria-modal="true" aria-labelledby="fbkTitle">'
      + '  <div class="fbk-h">'
      + '    <div class="fbk-ttl"><b id="fbkTitle">有什么想反馈的</b>'
      + '      <span>告诉我们你遇到的问题或建议，这些信息将用于改进工作台。</span></div>'
      + '    <button type="button" class="fbk-x" data-fbk-close aria-label="关闭">×</button></div>'
      + '  <div class="fbk-st" id="fbkSt" aria-live="polite"></div>'
      + '  <div class="fbk-b" id="fbkBody">'
      + '    <div class="fbk-types" role="group" aria-label="反馈类型">'
      + '      <button type="button" class="fbk-type on" data-fbk-type="bug">问题</button>'
      + '      <button type="button" class="fbk-type" data-fbk-type="idea">建议</button>'
      + '    </div>'
      + '    <label class="fbk-f"><span>问题或建议 <b class="fbk-req">必填</b></span><textarea id="fbkDesc" rows="7" maxlength="8000"'
      + '      placeholder="描述你看到了什么、期望发生什么，以及可以稳定复现的操作步骤"></textarea></label>'
      + '    <div class="fbk-f"><span>屏幕截图 <small>最多 3 张，可粘贴 / 拖拽 / 选择文件</small></span>'
      + '      <div class="fbk-shots" id="fbkShots"></div>'
      + '      <input type="file" id="fbkFile" accept="image/*" multiple hidden></div>'
      + '    <label class="fbk-f"><span>联系邮箱 <small>可选</small></span><input id="fbkContact" maxlength="200"'
      + '      autocomplete="email" placeholder="便于回访（留空则用当前登录身份）"></label>'
      + '    <label class="fbk-chk"><input type="checkbox" id="fbkEnv" checked> 附带运行环境（页面 / 版本 / 平台 / 浏览器）</label>'
      + '  </div>'
      + '  <div class="fbk-result" id="fbkResult" hidden></div>'
      + '  <div class="fbk-f-foot">'
      + '    <span class="fbk-err" id="fbkErr" aria-live="polite"></span>'
      + '    <button type="button" class="btn sm" data-fbk-close>取消</button>'
      + '    <button type="button" class="btn primary sm" id="fbkSubmit">发送反馈</button>'
      + '  </div>'
      + '</div>';
    document.body.appendChild(host);
    ST.built = true;
    host.addEventListener('click', function (e) {
      if (e.target === host || e.target.closest('[data-fbk-close]')) { close(); return; }
      var cp = e.target.closest('[data-fbk-copy]');
      if (cp) { copyRef(cp.getAttribute('data-fbk-copy')); return; }
      var rm = e.target.closest('[data-fbk-rm]');
      if (rm) { ST.shots.splice(+rm.getAttribute('data-fbk-rm'), 1); renderShots(); return; }
      var add = e.target.closest('[data-fbk-pick]');
      if (add) { var fi = host.querySelector('#fbkFile'); if (fi) fi.click(); return; }
    });
    host.querySelector('#fbkDesc').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
    host.querySelector('#fbkSubmit').addEventListener('click', submit);
    var file = host.querySelector('#fbkFile');
    file.addEventListener('change', function () {
      Array.prototype.forEach.call(file.files || [], function (f) { addFile(f); });
      file.value = '';
    });
    Array.prototype.forEach.call(host.querySelectorAll('[data-fbk-type]'), function (b) {
      b.addEventListener('click', function () {
        ST.type = b.dataset.fbkType;
        Array.prototype.forEach.call(host.querySelectorAll('[data-fbk-type]'), function (x) {
          x.classList.toggle('on', x === b);
        });
        renderError('');
      });
    });
    /* 截图补充入口：粘贴（⌘V）与拖拽都挂在这个弹窗上，不污染页面其它输入 */
    host.addEventListener('paste', function (e) {
      if (!ST.open || ST.busy || ST.result) return;
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var f = items[i].getAsFile();
          if (f) { e.preventDefault(); addFile(f); return; }
        }
      }
    });
    ['dragenter', 'dragover'].forEach(function (t) {
      host.addEventListener(t, function (e) { e.preventDefault(); });
    });
    host.addEventListener('drop', function (e) {
      if (!ST.open || ST.busy || ST.result) return;
      e.preventDefault();
      Array.prototype.forEach.call((e.dataTransfer && e.dataTransfer.files) || [], function (f) {
        if (/^image\//.test(f.type)) addFile(f);
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && ST.open) { e.stopPropagation(); close(); }
    }, true);
  }

  /* ---------------- 截图 ---------------- */
  function shrink(dataUrl) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width;
        var h = img.naturalHeight || img.height;
        if (!w || !h) { resolve(''); return; }
        var maxW = 1280;
        var scale = w > maxW ? maxW / w : 1;
        var cw = Math.round(w * scale);
        var ch = Math.round(h * scale);
        try {
          var c = document.createElement('canvas');
          c.width = cw; c.height = ch;
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#fff'; /* 截图统一转 JPEG，先铺白底避免透明区域变黑 */
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          resolve(c.toDataURL('image/jpeg', 0.8));
        } catch (e) { resolve(dataUrl); }
      };
      img.onerror = function () { resolve(''); };
      img.src = dataUrl;
    });
  }
  function addFile(f) {
    if (!f || !/^image\//.test(f.type || '')) return;
    var rd = new FileReader();
    rd.onload = function () { addShot(rd.result, { auto: false }); };
    rd.readAsDataURL(f);
  }
  function addShot(dataUrl, opt) {
    if (!dataUrl || typeof dataUrl !== 'string') return Promise.resolve(false);
    if (ST.shots.length >= MAX_SHOTS) { renderError('截图最多 ' + MAX_SHOTS + ' 张'); return Promise.resolve(false); }
    return shrink(dataUrl).then(function (d) {
      if (!d) return false;
      if (!/^data:image\/(png|jpeg);base64,/.test(d)) return false;
      if (d.length > SHOT_MAX_BYTES) { renderError('截图太大（压缩后仍超过 3MB），请裁切后再试'); return false; }
      if (ST.shots.some(function (s) { return s.data === d; })) return false;
      ST.shots.push({ data: d, auto: !!(opt && opt.auto) });
      renderShots();
      renderError('');
      return true;
    });
  }
  function renderShots() {
    var box = host.querySelector('#fbkShots');
    if (!box) return;
    var h = ST.shots.map(function (s, i) {
      return '<div class="fbk-shot"><img src="' + esc(s.data) + '" alt="截图 ' + (i + 1) + '">'
        + (s.auto ? '<span class="fbk-shot-badge">当前页面</span>' : '')
        + '<button type="button" class="fbk-shot-x" data-fbk-rm="' + i + '" aria-label="移除截图">×</button></div>';
    }).join('');
    if (ST.shots.length < MAX_SHOTS) {
      h += '<button type="button" class="fbk-shot-add" data-fbk-pick>'
        + '<span class="fbk-shot-plus" aria-hidden="true">+</span><span>添加或粘贴截图</span></button>';
    }
    box.innerHTML = h;
  }
  function autoCapture() {
    var d = window.owDesktop;
    if (!d || typeof d.capture !== 'function') return null;
    try {
      var p = d.capture();
      return p && typeof p.then === 'function' ? p : null;
    } catch (e) { return null; }
  }

  /* ---------------- 状态 / 错误 / 结果 ---------------- */
  function statusHtml() {
    if (!S.bridge.state().on) {
      return '<span class="tag red">本地桥离线</span> 服务恢复后才能提交；也可在设置页配置 GitHub 仓库后用预填链接直接开 issue。'
        + ' <a href="settings.html#feedback">前往设置</a>';
    }
    if (ST.statusErr) return '<span class="tag amber">状态未知</span> ' + esc(ST.statusErr);
    if (!ST.status) return '<span class="tag b">检测中…</span>';
    var s = ST.status;
    var label = s.active === 'github' ? 'GitHub · ' + s.github.owner + '/' + s.github.repo
      : s.active === 'a1' ? '云效工作项 · 项目 ' + s.a1.projectId
        : '本地暂存';
    var tag = s.ready ? '<span class="tag green">' + esc(label) + '</span>'
      : '<span class="tag amber">' + esc(label) + '（未就绪）</span>';
    var note = s.ready ? s.note : s.note + '；提交会先落本地暂存';
    return tag + ' ' + esc(note) + ' <a href="settings.html#feedback">配置写入通道</a>';
  }
  function renderStatus() {
    var el = host.querySelector('#fbkSt');
    if (el) el.innerHTML = statusHtml();
  }
  function renderError(msg) {
    ST.err = msg || '';
    var el = host.querySelector('#fbkErr');
    if (el) el.textContent = ST.err;
  }

  function resultHtml(r) {
    var h = '';
    if (r.channel === 'github' || r.channel === 'a1') {
      var link = r.url ? ' <a href="' + esc(S.safeUrl ? S.safeUrl(r.url) : r.url) + '" target="_blank" rel="noopener">打开 #' + esc(r.id || '') + '</a>' : '';
      h += '<div class="fbk-ok">' + esc(r.note || '已提交') + link + '</div>';
    } else {
      h += '<div class="fbk-ok">已暂存本地：<span class="mono">' + esc(r.file || '') + '</span></div>'
        + '<div class="fbk-sub">远端通道未配置或暂不可达，反馈没有丢失；配置后可再次提交。</div>';
      if (r.prefillUrl) {
        h += '<div class="fbk-sub"><a href="' + esc(S.safeUrl ? S.safeUrl(r.prefillUrl) : r.prefillUrl)
          + '" target="_blank" rel="noopener">在 GitHub 预填 issue 页打开</a></div>';
      }
      if (r.remoteError) h += '<div class="fbk-sub fbk-warn">远端失败原因：' + esc(r.remoteError) + '</div>';
    }
    if (r.ref) {
      h += '<div class="fbk-ref"><span>反馈 ID</span><b class="mono">' + esc(r.ref) + '</b>'
        + '<button type="button" class="btn xs" data-fbk-copy="' + esc(r.ref) + '">复制</button></div>'
        + '<div class="fbk-sub">反馈 ID 已写入本机日志（设置 → 日志审计可按它检索 / 追溯），排查时把它发给值班同学即可定位。</div>';
    }
    var n = (r.shots || []).length;
    if (n) h += '<div class="fbk-sub">已随反馈保存 ' + n + ' 张截图。</div>';
    return h;
  }

  function showResult(r) {
    ST.result = r;
    var body = host.querySelector('#fbkBody');
    var res = host.querySelector('#fbkResult');
    if (body) body.hidden = true;
    if (res) { res.hidden = false; res.innerHTML = resultHtml(r); }
    var btn = host.querySelector('#fbkSubmit');
    if (btn) { btn.textContent = '继续反馈'; btn.disabled = false; }
    renderError('');
  }
  function copyRef(ref) {
    if (!S.copyText) return;
    S.copyText(ref).then(function (ok) {
      if (ok && window.OWGlass && OWGlass.toast) OWGlass.toast('反馈 ID 已复制：' + ref, 'success');
    });
  }
  function resetForm(keepOpen) {
    ST.result = null;
    ST.shots = [];
    var body = host.querySelector('#fbkBody');
    var res = host.querySelector('#fbkResult');
    if (body) body.hidden = false;
    if (res) { res.hidden = true; res.innerHTML = ''; }
    var desc = host.querySelector('#fbkDesc');
    if (desc) desc.value = '';
    renderShots();
    var btn = host.querySelector('#fbkSubmit');
    if (btn) { btn.textContent = '发送反馈'; btn.disabled = false; }
    renderError('');
    if (keepOpen && desc) desc.focus();
  }

  /* 首行即 issue 标题：Qoder 式单输入框，不用再单独填标题 */
  function deriveTitle(desc) {
    var line = String(desc || '').split('\n')[0] || '';
    line = line.replace(/^[-*#>\s]+/, '').trim();
    if (line.length > 80) line = line.slice(0, 80) + '…';
    return line.length >= 2 ? line : '问题反馈';
  }

  function submit() {
    if (ST.busy) return;
    if (ST.result) { resetForm(true); return; }
    var desc = (host.querySelector('#fbkDesc').value || '').trim();
    if (desc.length < 5) { renderError('请把问题或建议写完整（至少 5 个字）'); return; }
    if (!S.bridge.state().on) { renderError('本地桥离线，暂不能提交'); return; }
    var withEnv = host.querySelector('#fbkEnv').checked;
    var u = safeUser();
    var payload = {
      type: ST.type,
      title: deriveTitle(desc),
      desc: desc,
      contact: (host.querySelector('#fbkContact').value || '').trim() || (u && u.email) || '',
      page: withEnv ? pageName() : '',
      ua: withEnv ? (navigator.userAgent || '') : '',
      at: new Date().toISOString(),
      shots: ST.shots.map(function (s) { return s.data; })
    };
    ST.busy = true;
    var btn = host.querySelector('#fbkSubmit');
    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
    renderError('');
    S.bridge.post('/feedback', payload, 60000).then(function (j) {
      ST.busy = false;
      if (j && j.ok) { showResult(j); return; }
      if (btn) { btn.disabled = false; btn.textContent = '发送反馈'; }
      renderError((j && (j.note || j.remoteError)) || (j && j.offline ? '本地桥不可达' : '提交失败'));
    }).catch(function (e) {
      ST.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '发送反馈'; }
      renderError('提交失败：' + ((e && e.message) || e));
    });
  }

  function safeUser() {
    try { return typeof S.user === 'function' ? S.user() : null; } catch (e) { return null; }
  }

  function refreshStatus() {
    if (!S.bridge.state().on) { ST.status = null; ST.statusErr = ''; renderStatus(); return; }
    S.bridge.get('/feedback', 8000).then(function (j) {
      if (j && j.ok) { ST.status = j; ST.statusErr = ''; }
      else ST.statusErr = (j && j.note) || '读取失败';
      renderStatus();
    });
  }

  function prefillContact() {
    var inp = host.querySelector('#fbkContact');
    if (!inp || inp.value) return;
    var u = safeUser();
    if (u && u.email) inp.value = u.email;
  }

  function reveal() {
    host.classList.add('on');
    host.setAttribute('aria-hidden', 'false');
    renderShots();
    var t = host.querySelector('#fbkDesc');
    if (t) t.focus();
  }

  function open() {
    build();
    if (ST.open) return;
    ST.open = true;
    document.body.classList.add('fbk-lock');
    if (ST.result) resetForm(false);
    prefillContact();
    refreshStatus();
    /* 自动截图要在遮罩显示前发出，否则会截到弹窗本身；没拿到（浏览器 / 截屏失败）就直接开 */
    var cap = ST.shots.length ? null : autoCapture();
    var done = false;
    var go = function () { if (done) return; done = true; if (ST.open) reveal(); };
    if (cap) {
      var t = setTimeout(go, 1500);
      cap.then(function (url) {
        clearTimeout(t);
        return addShot(url, { auto: true });
      }).catch(function () { clearTimeout(t); }).then(go);
    } else {
      go();
    }
  }

  function close() {
    if (!ST.built) return;
    ST.open = false;
    host.classList.remove('on');
    host.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('fbk-lock');
  }

  window.SA.feedback = { open: open, close: close };
})();