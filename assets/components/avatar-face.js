/* ============================================================
 * Open Workbench · 小橙真人风数字人形象（avatar-face）
 * 契约：window.SA.mountFace(container, opts) -> Promise<api|null>
 *   api = { setState('idle'|'listening'|'thinking'|'speaking'),
 *           driveLevel(0..1), state, dispose() }
 * 与 avatar3d.js 同钩子契约：pet.js hero 挂载后注册 window.SA.petAvatar，
 * ask.js 语音流只认钩子，形象切换对语音链路无感。
 * 形象：assets/pet-avatar/ 四帧（base/blink/talk-a/talk-b），AI 生成虚构人物。
 * 动效：呼吸（CSS）、随机眨眼、口型按 driveLevel 三档切换（交叉淡化）；
 *   listening 微倾 + 呼吸光环，thinking 轻摆，speaking 轻点头；
 *   prefers-reduced-motion 全部静帧只保留口型。
 * 回退：base 资产加载失败 -> resolve(null)，调用方回落 three.js / SVG。
 * file:// 铁律：经典脚本 IIFE，基址在求值时捕获（currentScript 回调里为 null）。
 * ============================================================ */
(function () {
  'use strict';
  if (window.SA && window.SA.mountFace) return;
  const HERE = (function () { try { return new URL('.', document.currentScript.src).href; } catch (e) { return ''; } })();
  const DIR = HERE + '../pet-avatar/';
  const FRAMES = [['base', 'base.jpg'], ['blink', 'blink.jpg'], ['talkA', 'talk-a.jpg'], ['talkB', 'talk-b.jpg']];
  const STATES = ['idle', 'listening', 'thinking', 'speaking'];
  const BLINK_MS = 130;
  const HOLD_MS = 80;

  const CSS_ID = 'pavhd-style';
  function ensureCss() {
    if (document.getElementById(CSS_ID)) return;
    const s = document.createElement('style');
    s.id = CSS_ID;
    s.textContent =
      '.pavhd{position:absolute;inset:0;overflow:hidden;background:#e8ddd2}'
      + '.pavhd .pavhd-l{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 22%;opacity:0;transition:opacity .11s ease;will-change:opacity}'
      + '.pavhd .pavhd-l.on{opacity:1}'
      + '.pavhd .pavhd-m{position:absolute;inset:0;transform-origin:50% 88%;animation:pavhd-breath 3.9s ease-in-out infinite alternate;transition:transform .45s ease}'
      + '.pavhd-s-listening .pavhd-m{transform:rotate(-1.7deg) translateY(-1.5px);animation:none}'
      + '.pavhd-s-thinking .pavhd-m{animation:pavhd-sway 3.2s ease-in-out infinite alternate}'
      + '.pavhd-s-speaking .pavhd-m{animation:pavhd-nod 1.15s ease-in-out infinite alternate}'
      + '.pavhd::after{content:"";position:absolute;inset:-4px;border-radius:inherit;border:2px solid transparent;opacity:0;transition:opacity .3s;pointer-events:none}'
      + '.pavhd-s-listening::after{border-color:rgba(230,120,40,.5);opacity:1;animation:pavhd-pulse 1.6s ease-out infinite}'
      + '.pavhd-s-speaking::after{border-color:rgba(230,120,40,.4);opacity:1}'
      + '@keyframes pavhd-breath{from{transform:scale(1)}to{transform:scale(1.014)}}'
      + '@keyframes pavhd-sway{from{transform:rotate(-.8deg)}to{transform:rotate(.9deg)}}'
      + '@keyframes pavhd-nod{from{transform:translateY(0)}to{transform:translateY(-1.5px)}}'
      + '@keyframes pavhd-pulse{0%{box-shadow:0 0 0 0 rgba(230,120,40,.28)}100%{box-shadow:0 0 0 9px rgba(230,120,40,0)}}'
      + '@media (prefers-reduced-motion:reduce){.pavhd .pavhd-m{animation:none!important;transform:none!important}}';
    document.head.appendChild(s);
  }

  function load(name) {
    return new Promise(function (resolve) {
      const im = new Image();
      im.onload = function () { resolve(im.src); };
      im.onerror = function () { resolve(null); };
      im.src = DIR + name;
    });
  }

  function mountFace(container, opts) {
    if (!container) return Promise.resolve(null);
    ensureCss();
    return Promise.all(FRAMES.map(function (f) { return load(f[1]); })).then(function (urls) {
      if (!urls[0]) return null; /* base 缺失：交回调用方走回退链 */
      const root = document.createElement('div');
      root.className = 'pavhd pavhd-s-idle';
      root.setAttribute('aria-hidden', 'true');
      const mover = document.createElement('div');
      mover.className = 'pavhd-m';
      root.appendChild(mover);
      const els = {};
      FRAMES.forEach(function (f, i) {
        if (!urls[i]) return; /* 次要帧缺失：只用 base 静帧 */
        const im = document.createElement('img');
        im.className = 'pavhd-l';
        im.src = urls[i];
        im.alt = '';
        im.draggable = false;
        mover.appendChild(im);
        els[f[0]] = im;
      });
      els.base.classList.add('on');
      container.innerHTML = '';
      container.appendChild(root);

      let state = 'idle';
      let mouth = 'base';
      let lastSwap = 0;
      let blinkTimer = null;
      let disposed = false;

      function show(name) {
        for (const k in els) els[k].classList.toggle('on', k === name);
      }
      function blink() {
        if (disposed || document.hidden || !els.blink) return;
        if (state === 'speaking' && mouth !== 'base') return; /* 说话帧优先 */
        show('blink');
        setTimeout(function () { if (!disposed) show(state === 'speaking' ? mouth : 'base'); }, BLINK_MS);
      }
      (function blinkLoop() {
        if (disposed) return;
        blinkTimer = setTimeout(function () { blink(); blinkLoop(); }, 2400 + Math.random() * 2600);
      })();

      const api = {
        setState: function (s) {
          if (STATES.indexOf(s) < 0) return;
          state = s;
          root.className = 'pavhd pavhd-s-' + s;
          if (s !== 'speaking') { mouth = 'base'; show('base'); }
        },
        driveLevel: function (v) {
          if (disposed || state !== 'speaking') return;
          const level = Math.max(0, Math.min(1, Number(v) || 0));
          const want = level < 0.12 ? 'base' : (level < 0.5 ? 'talkA' : 'talkB');
          const now = Date.now();
          if (want !== mouth && now - lastSwap >= HOLD_MS) {
            mouth = want;
            lastSwap = now;
            show(els[mouth] ? mouth : 'base');
          }
        },
        dispose: function () {
          disposed = true;
          if (blinkTimer) clearTimeout(blinkTimer);
          if (root.parentNode) root.parentNode.removeChild(root);
        }
      };
      Object.defineProperty(api, 'state', { get: function () { return state; } });
      return api;
    });
  }

  window.SA.mountFace = mountFace;
})();
