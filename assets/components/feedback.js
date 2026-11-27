/* ============================================================
 * assets/components/feedback.js
 * 问题反馈弹窗：顶栏按钮 / 头像菜单 / ⌘K 三处共用。
 * 提交走本地桥 POST /feedback（GitHub issue 或云效工作项，未配置则本地暂存）；
 * 桥离线时禁用提交并给出提示，避免把反馈丢在浏览器里。
 * ============================================================ */
(function () {
  'use strict';
  if (window.SA && window.SA.feedback) return;
  var S = window.SA;
  if (!S) return;
  var esc = S.esc;

  var ST = { built: false, open: false, busy: false, type: 'bug', status: null, statusErr: '', err: '', result: null };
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
      + '  <div class="fbk-h"><b id="fbkTitle">问题反馈</b>'
      + '    <button type="button" class="fbk-x" data-fbk-close aria-label="关闭">×</button></div>'
      + '  <div class="fbk-st" id="fbkSt" aria-live="polite"></div>'
      + '  <div class="fbk-b" id="fbkBody">'
      + '    <div class="fbk-types" role="group" aria-label="反馈类型">'
      + '      <button type="button" class="fbk-type on" data-fbk-type="bug">问题</button>'
      + '      <button type="button" class="fbk-type" data-fbk-type="idea">建议</button>'
      + '    </div>'
      + '    <label class="fbk-f"><span>标题</span><input id="fbkTitleInp" maxlength="120" autocomplete="off"'
      + '      placeholder="一句话说明问题或建议（至少 2 个字）"></label>'
      + '    <label class="fbk-f"><span>详细描述</span><textarea id="fbkDesc" rows="6" maxlength="8000"'
      + '      placeholder="发生了什么、期望是什么；可以附复现步骤。描述会写入仓库 issue。"></textarea></label>'
      + '    <label class="fbk-f"><span>联系方式 <small>可选</small></span><input id="fbkContact" maxlength="200"'
      + '      autocomplete="off" placeholder="花名 / 邮箱 / 工号，便于回访"></label>'
      + '    <label class="fbk-chk"><input type="checkbox" id="fbkEnv" checked> 附带运行环境（页面 / 版本 / 平台 / 浏览器）</label>'
      + '  </div>'
      + '  <div class="fbk-result" id="fbkResult" hidden></div>'
      + '  <div class="fbk-f-foot">'
      + '    <span class="fbk-err" id="fbkErr" aria-live="polite"></span>'
      + '    <button type="button" class="btn sm" data-fbk-close>取消</button>'
      + '    <button type="button" class="btn primary sm" id="fbkSubmit">提交</button>'
      + '  </div>'
      + '</div>';
    document.body.appendChild(host);
    ST.built = true;
    host.addEventListener('click', function (e) {
      if (e.target === host || e.target.closest('[data-fbk-close]')) close();
    });
    host.querySelector('#fbkTitleInp').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
    });
    host.querySelector('#fbkDesc').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
    host.querySelector('#fbkSubmit').addEventListener('click', submit);
    Array.prototype.forEach.call(host.querySelectorAll('[data-fbk-type]'), function (b) {
      b.addEventListener('click', function () {
        ST.type = b.dataset.fbkType;
        Array.prototype.forEach.call(host.querySelectorAll('[data-fbk-type]'), function (x) {
          x.classList.toggle('on', x === b);
        });
        renderError('');
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && ST.open) { e.stopPropagation(); close(); }
    }, true);
  }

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
    if (r.channel === 'github' || r.channel === 'a1') {
      var link = r.url ? ' <a href="' + esc(S.safeUrl ? S.safeUrl(r.url) : r.url) + '" target="_blank" rel="noopener">打开 #' + esc(r.id || '') + '</a>' : '';
      return '<div class="fbk-ok">' + esc(r.note || '已提交') + link + '</div>';
    }
    var h = '<div class="fbk-ok">已暂存本地：<span class="mono">' + esc(r.file || '') + '</span></div>'
      + '<div class="fbk-sub">远端通道未配置或暂不可达，反馈没有丢失；配置后可再次提交。</div>';
    if (r.prefillUrl) {
      h += '<div class="fbk-sub"><a href="' + esc(S.safeUrl ? S.safeUrl(r.prefillUrl) : r.prefillUrl)
        + '" target="_blank" rel="noopener">在 GitHub 预填 issue 页打开</a></div>';
    }
    if (r.remoteError) h += '<div class="fbk-sub" style="color:#b45309">远端失败原因：' + esc(r.remoteError) + '</div>';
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

  function resetForm(keepOpen) {
    ST.result = null;
    var body = host.querySelector('#fbkBody');
    var res = host.querySelector('#fbkResult');
    if (body) body.hidden = false;
    if (res) { res.hidden = true; res.innerHTML = ''; }
    var title = host.querySelector('#fbkTitleInp');
    var desc = host.querySelector('#fbkDesc');
    if (title) title.value = '';
    if (desc) desc.value = '';
    var btn = host.querySelector('#fbkSubmit');
    if (btn) { btn.textContent = '提交'; btn.disabled = false; }
    renderError('');
    if (keepOpen && title) title.focus();
  }

  function submit() {
    if (ST.busy) return;
    if (ST.result) { resetForm(true); return; }
    var title = (host.querySelector('#fbkTitleInp').value || '').trim();
    var desc = (host.querySelector('#fbkDesc').value || '').trim();
    if (title.length < 2) { renderError('标题至少 2 个字符'); return; }
    if (desc.length < 5) { renderError('问题描述至少 5 个字符'); return; }
    if (!S.bridge.state().on) { renderError('本地桥离线，暂不能提交'); return; }
    var withEnv = host.querySelector('#fbkEnv').checked;
    var payload = {
      type: ST.type,
      title: title,
      desc: desc,
      contact: (host.querySelector('#fbkContact').value || '').trim(),
      page: withEnv ? pageName() : '',
      ua: withEnv ? (navigator.userAgent || '') : '',
      at: new Date().toISOString()
    };
    ST.busy = true;
    var btn = host.querySelector('#fbkSubmit');
    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
    renderError('');
    S.bridge.post('/feedback', payload, 45000).then(function (j) {
      ST.busy = false;
      if (j && j.ok) { showResult(j); return; }
      if (btn) { btn.disabled = false; btn.textContent = '提交'; }
      renderError((j && (j.note || j.remoteError)) || (j && j.offline ? '本地桥不可达' : '提交失败'));
    }).catch(function (e) {
      ST.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '提交'; }
      renderError('提交失败：' + ((e && e.message) || e));
    });
  }

  function refreshStatus() {
    if (!S.bridge.state().on) { ST.status = null; ST.statusErr = ''; renderStatus(); return; }
    S.bridge.get('/feedback', 8000).then(function (j) {
      if (j && j.ok) { ST.status = j; ST.statusErr = ''; }
      else ST.statusErr = (j && j.note) || '读取失败';
      renderStatus();
    });
  }

  function open() {
    build();
    if (ST.open) return;
    ST.open = true;
    host.classList.add('on');
    host.setAttribute('aria-hidden', 'false');
    document.body.classList.add('fbk-lock');
    if (ST.result) resetForm(false);
    refreshStatus();
    setTimeout(function () { var t = host.querySelector('#fbkTitleInp'); if (t) t.focus(); }, 30);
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