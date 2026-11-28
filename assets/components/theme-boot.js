/* Open Workbench · 主题引导（head 内同步执行，零依赖）
 *
 * 加载位置：pages/*.html 的 CSP meta 之后、app.css 之前。
 * 首次绘制前把 <html data-theme="dark|light"> 写好，避免浅色 → 深色闪屏。
 * 三态：auto（跟随系统）/ light / dark；偏好存本机 localStorage('sa.theme')，默认固定浅色。
 * localStorage 不可用（file:// 隐私模式等）时降级为「仅当前页生效」，不抛错。 */
(function () {
  var KEY = 'sa.theme';
  var root = document.documentElement;
  function read() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function isDemo() {
    try { if (localStorage.getItem('sa.demo') === '1') return true; } catch (e) { /* ignore */ }
    try { return new URLSearchParams(location.search).get('demo') === '1'; } catch (e) { return false; }
  }
  function resolve(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
    catch (e) { return 'light'; }
  }
  var mode = read();
  if (mode !== 'auto' && mode !== 'light' && mode !== 'dark') mode = 'light';
  var apply = function (m) {
    root.setAttribute('data-theme', isDemo() ? 'dark' : resolve(m));
    root.setAttribute('data-theme-mode', m);
  };
  apply(mode);
  window.OW_THEME = {
    keep: KEY,
    mode: function () { return mode; },
    resolved: function () { return root.getAttribute('data-theme'); },
    set: function (m) {
      mode = (m === 'auto' || m === 'dark') ? m : 'light';
      apply(mode);
      try { document.dispatchEvent(new CustomEvent('ow:theme', { detail: { mode: mode } })); } catch (e) { /* ignore */ }
    },
    setMode: function (m) {
      this.set(m);
      try { localStorage.setItem(KEY, mode); return true; } catch (e) { return false; }
    }
  };
})();