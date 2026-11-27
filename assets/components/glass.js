/* ============================================================
 * Open Workbench · Liquid Glass 对话框
 *
 * 替代原生 confirm / prompt / alert 的玻璃弹窗：
 *   OWGlass.confirm('删除？')                  → Promise<boolean>
 *   OWGlass.confirm({title,message,tone:'danger',okText:'删除'})
 *   OWGlass.prompt({title,label,value})        → Promise<string|null>
 *   OWGlass.alert({title,message,tone:'success'}) → Promise<void>
 *   OWGlass.toast('已保存')                    → 轻提示，不阻塞
 *
 * 原生 window.alert 自动转成玻璃 toast（只做通知，不阻塞流程），
 * 需要「看完再继续」的场景请改用 await OWGlass.alert()。
 * confirm / prompt 是同步返回值的原生 API，无法在不改调用点的情况下
 * 接管，页面里已逐个改为 await OWGlass.*。
 * ============================================================ */
(function () {
  'use strict';
  if (window.OWGlass) return;

  var ICON = {
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/></svg>',
    danger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.6 19.2a1 1 0 0 0 .86 1.5h17.08a1 1 0 0 0 .86-1.5Z"/><path d="M12 9v4.5"/><path d="M12 17h.01"/></svg>',
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.2 12.4 2.6 2.6 5-5.4"/></svg>'
  };
  var TOAST_ICON = {
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/></svg>',
    success: ICON.success,
    danger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16h.01"/></svg>'
  };

  var uid = 0;
  var locks = 0;
  var queue = Promise.resolve();

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function norm(o, kind) {
    if (typeof o === 'string') o = { message: o };
    o = o || {};
    return {
      kind: kind,
      title: o.title || (kind === 'confirm' ? '请确认' : kind === 'prompt' ? '请输入' : '提示'),
      message: o.message || o.text || '',
      tone: o.tone || (kind === 'alert' ? 'info' : 'default'),
      okText: o.okText || o.confirmText || (kind === 'alert' ? '知道了' : '确定'),
      cancelText: o.cancelText || '取消',
      label: o.label || '',
      value: o.value != null ? String(o.value) : '',
      placeholder: o.placeholder || '',
      danger: !!(o.danger || o.tone === 'danger')
    };
  }

  function lockBody() {
    locks += 1;
    document.body.classList.add('glass-lock');
  }
  function unlockBody() {
    locks = Math.max(0, locks - 1);
    if (!locks) document.body.classList.remove('glass-lock');
  }

  function chain(fn) {
    var p = queue.then(fn, fn);
    queue = p.then(function () {}, function () {});
    return p;
  }

  function openDialog(kind, opts) {
    var o = norm(opts, kind);
    return chain(function () {
      return new Promise(function (resolve) {
        var restore = document.activeElement;
        lockBody();

        var mask = el('div', 'glass-dlg-mask');
        mask.setAttribute('role', 'presentation');

        var box = el('div', 'glass-dlg');
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        var tid = 'glass-dlg-title-' + (++uid);
        var mid = 'glass-dlg-msg-' + uid;
        box.setAttribute('aria-labelledby', tid);
        if (o.message) box.setAttribute('aria-describedby', mid);

        var ico = el('div', 'glass-dlg-ico' + (o.danger ? ' danger' : o.tone === 'success' ? ' success' : ''));
        ico.setAttribute('aria-hidden', 'true');
        ico.innerHTML = o.danger ? ICON.danger : o.tone === 'success' ? ICON.success : ICON.info;
        box.appendChild(ico);

        var h = el('h3', '', o.title);
        h.id = tid;
        box.appendChild(h);

        if (o.message) {
          var msg = el('div', 'gd-msg', o.message);
          msg.id = mid;
          box.appendChild(msg);
        }

        var input = null;
        if (kind === 'prompt') {
          var field = el('label', 'gd-field');
          if (o.label) field.appendChild(el('span', '', o.label));
          input = el('input', 'gd-input');
          input.type = 'text';
          input.value = o.value;
          if (o.placeholder) input.placeholder = o.placeholder;
          input.setAttribute('autocomplete', 'off');
          field.appendChild(input);
          box.appendChild(field);
        }

        var acts = el('div', 'gd-acts');
        var hint = el('span', 'gd-shortcut', kind === 'prompt' ? 'Enter 确认 · Esc 取消' : '');
        acts.appendChild(hint);

        var cancel = null;
        if (kind !== 'alert') {
          cancel = el('button', 'gd-btn', o.cancelText);
          cancel.type = 'button';
          acts.appendChild(cancel);
        }
        var ok = el('button', 'gd-btn ' + (o.danger ? 'danger primary' : 'primary'), o.okText);
        ok.type = 'button';
        acts.appendChild(ok);
        box.appendChild(acts);
        mask.appendChild(box);

        var settled = false;
        function close(result) {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', onKey, true);
          mask.classList.remove('on');
          unlockBody();
          setTimeout(function () {
            if (mask.parentNode) mask.parentNode.removeChild(mask);
            if (restore && restore.focus && document.contains(restore)) {
              try { restore.focus({ preventScroll: true }); } catch (e) { /* 元素已卸载 */ }
            }
          }, 220);
          resolve(result);
        }

        function onKey(e) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close(kind === 'prompt' ? null : kind === 'confirm' ? false : undefined);
            return;
          }
          if (e.key !== 'Enter' || e.isComposing) return;
          var a = document.activeElement;
          if (a && a.classList && a.classList.contains('gd-btn')) return;
          e.preventDefault();
          close(kind === 'prompt' ? input.value : kind === 'confirm' ? true : undefined);
        }
        document.addEventListener('keydown', onKey, true);

        mask.addEventListener('mousedown', function (e) {
          if (e.target === mask) close(kind === 'prompt' ? null : kind === 'confirm' ? false : undefined);
        });
        if (cancel) cancel.addEventListener('click', function () {
          close(kind === 'prompt' ? null : false);
        });
        ok.addEventListener('click', function () {
          close(kind === 'prompt' ? input.value : kind === 'confirm' ? true : undefined);
        });

        document.body.appendChild(mask);
        requestAnimationFrame(function () {
          mask.classList.add('on');
          setTimeout(function () {
            if (settled) return;
            try { (input || ok).focus({ preventScroll: true }); } catch (e) { (input || ok).focus(); }
            if (input) input.select();
          }, 60);
        });
      });
    });
  }

  /* ---------- Toast ---------- */
  var toastBox = null;
  function ensureToastBox() {
    if (toastBox && document.contains(toastBox)) return toastBox;
    toastBox = el('div', 'glass-toasts');
    toastBox.setAttribute('aria-live', 'polite');
    toastBox.setAttribute('aria-atomic', 'false');
    document.body.appendChild(toastBox);
    return toastBox;
  }
  function guessTone(text) {
    var s = String(text);
    if (/^(✖|×)|失败|错误|异常|不可用|不可达|拒绝|无效/.test(s)) return 'danger';
    if (/成功|完成|已保存|已更新|已复制|已发送/.test(s)) return 'success';
    return 'info';
  }
  function toast(message, tone) {
    var text = String(message == null ? '' : message);
    if (!text) return;
    var kind = tone || guessTone(text);
    var box = ensureToastBox();
    while (box.children.length >= 4) box.removeChild(box.firstChild);
    var n = el('div', 'glass-toast ' + kind);
    n.setAttribute('role', kind === 'danger' ? 'alert' : 'status');
    var ico = el('span', 'gt-ico');
    ico.innerHTML = TOAST_ICON[kind] || TOAST_ICON.info;
    var msg = el('span', 'gt-msg', text);
    n.appendChild(ico);
    n.appendChild(msg);
    box.appendChild(n);

    var out = false;
    function dismiss() {
      if (out) return;
      out = true;
      n.classList.add('out');
      setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, 240);
    }
    n.addEventListener('click', dismiss);
    setTimeout(dismiss, kind === 'danger' ? 5600 : 3800);
  }

  window.OWGlass = {
    confirm: function (o) { return openDialog('confirm', o); },
    prompt: function (o) { return openDialog('prompt', o); },
    alert: function (o) { return openDialog('alert', o); },
    toast: toast
  };
  window.OWDialog = window.OWGlass;

  var nativeAlert = window.alert;
  window.alert = function (msg) {
    try { toast(msg); } catch (e) { nativeAlert.call(window, msg); }
  };
})();
