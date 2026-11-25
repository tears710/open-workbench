/* ============================================================
 * 小橙 3D 数字人（assets/components/avatar3d.js · 经典脚本版）
 * 程序化几何体 + toon 光照，无模型文件；three.js r147 UMD 本地 vendored
 * （assets/vendor/three/three.min.js），惰性加载、运行时注入 script 标签。
 * 本站是 file:// 零依赖 MPA：ES module 在 file:// 下被 CORS 拦死，
 * 因此整条链路走经典脚本 + window.THREE 全局。
 * 契约：window.SA.mountAvatar(container, opts) → Promise<Avatar3D|null>
 *   （null = WebGL 缺失或 three 加载失败，宿主回退 SVG 桌宠）。
 * 状态机 idle/listening/thinking/speaking；driveLevel(0..1) 驱动嘴形；
 * 页面不可见自动暂停渲染；dispose() 释放全部 GPU 资源。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  if (!S || S.mountAvatar) return;

  let threeLoading = null;
  /* 基址只能在脚本求值时捕获：mount 发生在 promise 回调里，currentScript 已为 null */
  const HERE = (function () {
    try { return new URL('.', document.currentScript.src).href; } catch (e) { return ''; }
  })();
  function vendorUrl() {
    return HERE + '../vendor/three/three.min.js';
  }
  function ensureThree() {
    if (window.THREE) return Promise.resolve(window.THREE);
    if (threeLoading) return threeLoading;
    threeLoading = new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = vendorUrl();
      s.onload = function () {
        if (window.THREE) resolve(window.THREE);
        else { threeLoading = null; reject(new Error('three.js 加载后无全局对象')); }
      };
      s.onerror = function () { threeLoading = null; reject(new Error('three.js 加载失败')); };
      document.head.appendChild(s);
    });
    return threeLoading;
  }

  /* WebGL 探测：缺失时宿主应回退 SVG 桌宠（不去拉 three） */
  function avatar3dSupported() {
    try {
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) { return false; }
  }

  /* 稳定伪随机（橙皮小点位置固定，避免每次刷新换脸） */
  function rand(seed) {
    let s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  function mountAvatar(container, opts) {
    opts = opts || {};
    if (!container || !avatar3dSupported()) return Promise.resolve(null);
    return ensureThree().then(function (THREE) {
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      /* ---------- 场景骨架 ---------- */
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;';
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
      camera.position.set(0, 0.25, 4.6);

      scene.add(new THREE.HemisphereLight(0xfff3e0, 0x5a4632, 1.15));
      const key = new THREE.DirectionalLight(0xffffff, 1.5); key.position.set(2.2, 3, 2.5); scene.add(key);
      const rim = new THREE.DirectionalLight(0xffc98a, 0.7); rim.position.set(-2.5, 1, -2); scene.add(rim);

      /* ---------- 程序化小橙 ---------- */
      const root = new THREE.Group(); scene.add(root);
      const mat = function (color) { return new THREE.MeshToonMaterial({ color: color }); };

      const body = new THREE.Group(); root.add(body);
      const skin = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), mat(0xff9a3c));
      skin.scale.set(1, 0.92, 1); body.add(skin);

      const dots = new THREE.Group(); body.add(dots);
      const dotGeo = new THREE.SphereGeometry(0.028, 8, 6);
      const dotMat = mat(0xe07f24);
      const rng = rand(20261024);
      for (let i = 0; i < 12; i++) {
        const th = rng() * Math.PI * 2, ph = Math.acos(0.15 + rng() * 0.7); /* 只撒正面半球 */
        const d = new THREE.Mesh(dotGeo, dotMat);
        d.position.set(Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th));
        if (d.position.z < 0.25) d.position.z = 0.25 + rng() * 0.6;
        d.position.setLength(0.99).multiply(new THREE.Vector3(1, 0.92, 1));
        dots.add(d);
      }

      /* 果蒂 + 叶 */
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.075, 0.2, 12), mat(0x8a5a2b));
      stem.position.y = 0.95; body.add(stem);
      const leafGeo = new THREE.SphereGeometry(0.24, 16, 12);
      const leaf = new THREE.Mesh(leafGeo, mat(0x4caf50));
      leaf.scale.set(1, 0.22, 0.45); leaf.position.set(0.18, 1.05, 0); leaf.rotation.z = -0.5; body.add(leaf);
      const leaf2 = new THREE.Mesh(leafGeo, mat(0x3d8b40));
      leaf2.scale.set(0.8, 0.2, 0.38); leaf2.position.set(-0.16, 1.02, 0.05); leaf2.rotation.z = 0.7; body.add(leaf2);

      /* 语音耳机（点题：voice 数字人） */
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.045, 10, 40, Math.PI), mat(0x4a4a55));
      band.rotation.y = Math.PI / 2; band.position.y = 0.08; body.add(band);
      const cupGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.14, 20);
      const cupL = new THREE.Mesh(cupGeo, mat(0x4a4a55)); cupL.rotation.z = Math.PI / 2; cupL.position.set(-1.0, 0.05, 0); body.add(cupL);
      const cupR = cupL.clone(); cupR.position.x = 1.0; body.add(cupR);
      const ringMat = new THREE.MeshToonMaterial({ color: 0x6b7a8f });
      const ringGeo = new THREE.TorusGeometry(0.2, 0.028, 8, 24);
      const ringL = new THREE.Mesh(ringGeo, ringMat); ringL.rotation.y = Math.PI / 2; ringL.position.set(-1.08, 0.05, 0); body.add(ringL);
      const ringR = ringL.clone(); ringR.position.x = 1.08; body.add(ringR);

      /* 眼睛（含瞳孔视线组） */
      const eyeGeoW = new THREE.SphereGeometry(0.155, 20, 14);
      const eyeGeoP = new THREE.SphereGeometry(0.07, 14, 10);
      const eyes = new THREE.Group(); body.add(eyes);
      const pupils = [];
      [-0.33, 0.33].forEach(function (x) {
        const e = new THREE.Group(); e.position.set(x, 0.28, 0.83); eyes.add(e);
        e.add(new THREE.Mesh(eyeGeoW, mat(0xffffff)));
        const p = new THREE.Group(); p.position.z = 0.09; e.add(p);
        p.add(new THREE.Mesh(eyeGeoP, mat(0x33261a)));
        const hi = new THREE.Mesh(new THREE.SphereGeometry(0.024, 8, 6), mat(0xffffff));
        hi.position.set(0.03, 0.035, 0.055); p.add(hi);
        pupils.push(p);
      });

      /* 腮红 */
      const cheekGeo = new THREE.SphereGeometry(0.09, 12, 8);
      [-0.52, 0.52].forEach(function (x) {
        const c = new THREE.Mesh(cheekGeo, mat(0xff7a6b));
        c.scale.set(1, 0.55, 0.35); c.position.set(x, -0.02, 0.8); body.add(c);
      });

      /* 嘴：driveLevel 驱动开合；静止时用微笑弧 */
      const mouth = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), mat(0x5c3a21));
      mouth.position.set(0, -0.2, 0.88); body.add(mouth);
      const smile = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.024, 8, 20, Math.PI), mat(0x5c3a21));
      smile.position.set(0, -0.2, 0.88); smile.rotation.z = Math.PI; body.add(smile);

      /* ---------- 尺寸 ---------- */
      function resize() {
        const w = opts.size ? opts.size : (container.clientWidth || 240);
        const h = opts.size ? opts.size : (container.clientHeight || w);
        renderer.setSize(w, h, false);
        camera.aspect = w / Math.max(h, 1);
        camera.updateProjectionMatrix();
      }
      resize();
      const ro = ('ResizeObserver' in window && !opts.size) ? new ResizeObserver(resize) : null;
      if (ro) ro.observe(container);

      /* ---------- 交互/状态 ---------- */
      const st = { state: 'idle', level: 0, gaze: { x: 0, y: 0 }, gazeT: { x: 0, y: 0 }, blink: 0, nextBlink: 2.4, visible: true, t: 0 };
      function setState(s) { if (['idle', 'listening', 'thinking', 'speaking'].indexOf(s) >= 0) st.state = s; }
      function driveLevel(v) { st.level = Math.max(0, Math.min(1, Number(v) || 0)); }

      function onPointer(e) {
        const r = renderer.domElement.getBoundingClientRect();
        st.gazeT.x = ((e.clientX - r.left) / r.width) * 2 - 1;
        st.gazeT.y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      }
      window.addEventListener('pointermove', onPointer, { passive: true });

      /* 可见性暂停：IntersectionObserver + 标签页隐藏 */
      let io = null;
      if ('IntersectionObserver' in window) {
        io = new IntersectionObserver(function (es) { st.visible = !!(es[0] && es[0].isIntersecting) && !document.hidden; }, { threshold: 0 });
        io.observe(container);
      }
      const onVis = function () { st.visible = !document.hidden; };
      document.addEventListener('visibilitychange', onVis);

      /* ---------- 渲染循环 ---------- */
      let raf = 0, last = performance.now();
      function lerp(a, b, k) { return a + (b - a) * k; }
      function frame(now) {
        raf = requestAnimationFrame(frame);
        const dt = Math.min((now - last) / 1000, 0.1); last = now;
        if (!st.visible) return;
        st.t += dt;
        const t = st.t, amp = reduced ? 0.2 : 1;

        /* 身体：待机浮动 / 说话随音量弹跳 */
        const bounce = st.state === 'speaking' ? st.level * 0.08 : 0;
        body.position.y = (Math.sin(t * 1.6) * 0.035 + bounce) * amp;
        body.rotation.y = (st.state === 'thinking' ? Math.sin(t * 0.9) * 0.16 : Math.sin(t * 0.5) * 0.04) * amp;
        body.rotation.z = (st.state === 'listening' ? Math.sin(t * 2.2) * 0.02 : 0) * amp;
        const stretch = st.state === 'listening' ? 1.02 : 1;
        body.scale.set(lerp(body.scale.x, 2 - stretch, 0.12), lerp(body.scale.y, stretch, 0.12), lerp(body.scale.z, 2 - stretch, 0.12));

        /* 耳机环：listening 脉冲，speaking 随音量呼吸 */
        const pulse = st.state === 'listening' ? 1 + Math.sin(t * 5) * 0.1 : st.state === 'speaking' ? 1 + st.level * 0.25 : 1;
        ringL.scale.setScalar(lerp(ringL.scale.x, pulse, 0.25)); ringR.scale.copy(ringL.scale);
        ringMat.color.setHex(st.state === 'listening' || st.state === 'speaking' ? 0x7bd0ff : 0x6b7a8f);

        /* 视线：缓动跟随指针；thinking 抬眼 */
        const gx = st.gazeT.x * 0.06, gy = (st.state === 'thinking' ? 0.05 : 0) + st.gazeT.y * 0.045;
        st.gaze.x = lerp(st.gaze.x, gx, 0.1); st.gaze.y = lerp(st.gaze.y, gy, 0.1);
        pupils.forEach(function (p) { p.position.x = st.gaze.x; p.position.y = st.gaze.y; });

        /* 眨眼 */
        st.nextBlink -= dt;
        if (st.nextBlink <= 0 && st.blink <= 0) { st.blink = 0.24; st.nextBlink = 2.4 + Math.random() * 2.6; }
        if (st.blink > 0) {
          st.blink -= dt;
          const k = Math.max(0, Math.sin((st.blink / 0.24) * Math.PI));
          eyes.scale.y = 1 - 0.92 * k;
        } else eyes.scale.y = lerp(eyes.scale.y, 1, 0.4);

        /* 嘴：speaking 时 smile 让位给开口椭圆 */
        const open = st.state === 'speaking' ? st.level : 0;
        mouth.scale.set(lerp(mouth.scale.x, 0.9 + open * 0.5, 0.35), lerp(mouth.scale.y, 0.06 + open * 1.1, 0.35), lerp(mouth.scale.z, 0.4, 0.35));
        mouth.visible = open > 0.02;
        smile.visible = !mouth.visible;

        renderer.render(scene, camera);
      }
      raf = requestAnimationFrame(frame);

      /* ---------- 生命周期 ---------- */
      return {
        setState: setState,
        driveLevel: driveLevel,
        get state() { return st.state; },
        dispose: function () {
          cancelAnimationFrame(raf);
          window.removeEventListener('pointermove', onPointer);
          document.removeEventListener('visibilitychange', onVis);
          if (ro) ro.disconnect();
          if (io) io.disconnect();
          scene.traverse(function (o) {
            if (o.geometry) o.geometry.dispose();
            if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) { m.dispose(); });
          });
          renderer.dispose();
          if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
        }
      };
    });
  }

  S.mountAvatar = mountAvatar;
  S.avatar3dSupported = avatar3dSupported;
})();
