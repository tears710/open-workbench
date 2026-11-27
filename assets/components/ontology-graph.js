/* Open Workbench · 统一关系图谱引擎（唯一渲染组件，三处挂载点共用）
 * 数据：graph-model.js 派生的视图图 {nodes, links}；身份一律本体，组件不做任何名称拼接。
 * 双布局：force = 力模拟星图（「我」钉在圆心，拖拽回稳）；radial = 确定性多环（稳定可读，无力学）。
 * 共用：邻接高亮 · 悬浮卡 · 过滤 chips · 图例 · resize · 入场动画（gsap，缺失或 reduced-motion 降级）·
 *       演示模式脱敏（源头 dn() 替换，节点随模拟反复重挂，core.js 后处理盖不住）。
 * 物理：自实现轻量力模拟（斥力 + 弹簧 + 半径层锚定），rAF 驱动，先静默预滚收敛再入场。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const RM = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const dn = (s) => (S && S.demoText ? S.demoText(s) : s);
  const LINK_LABEL = { own: '负责人', lead: '项目负责', direct: '直接客户', col: '协作关系', grp: '我在群', gcust: '群绑定客户', gme: '我在群发言', pgrp: '活跃于群' };
  const BASIS_LABEL = { fact: '事实', confirmed: '人工确认', aligned: '对齐', inferred: '名称推断' };
  const SVG_FS = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
  const SVG_FSX = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h3a2 2 0 0 0 2-2V3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/></svg>';

  /* ---------------- 点选明细卡（边 / 全屏态实体） ---------------- */
  function entName(n) { return dn(n.fullName || n.label || n.name || n.id); }
  function d5(d) { return String(d || '').slice(5, 10); }
  function kindLabel(n) {
    if (n.kind === 'cust') return '客户';
    if (n.kind === 'be') return '负责人';
    if (n.kind === 'col') return '协作人';
    if (n.kind === 'group') return (n.data && n.data.platform === 'wechat') ? '微信群' : '钉钉群';
    if (n.kind === 'person') return '联系人';
    return '我';
  }
  /* 实体摘要行（明细卡两端块共用；字段一律来自视图节点，无名称拼接） */
  function entRows(n) {
    const r = [];
    if (n.kind === 'cust') {
      if (n.wan != null) {
        r.push('项目额 <b>¥' + fmtWan(n.wan) + '</b> · ' + n.projects + ' 个项目' + (n.stageName ? ' · ' + esc(n.stageName) : ''));
        r.push('负责人：' + esc(((n.bes || []).length ? n.bes : ['直接客户']).map(dn).join('、')));
        if (n.touched) r.push('触达 ' + n.touched + ' 次' + (n.lastTouch ? ' · ' + d5(n.lastTouch) : ''));
      } else {
        /* 微信径向的客户节点只有绑定数（wxRadialView 无项目字段） */
        r.push('相关群 <b>' + (n.groups || 0) + '</b> 个');
      }
    } else if (n.kind === 'be') {
      r.push('关联 <b>' + n.custs + '</b> 家客户 · 项目额 <b>¥' + fmtWan(n.wan) + '</b>');
    } else if (n.kind === 'col') {
      if ((n.roles || []).length) r.push(esc((n.roles || []).join('/')));
      if (n.domain) r.push(esc(n.domain));
      r.push(n.met ? '<span style="color:var(--green);font-weight:650">已对接</span>' : '未对接');
    } else if (n.kind === 'group') {
      const d = n.data || {};
      r.push((d.awaiting ? '<b>@我待回 ' + d.awaiting + '</b> · ' : '') + (d.msgCount7 != null ? '近窗 ' + d.msgCount7 + ' 条 · ' : (d.msgAll ? '消息 ' + d.msgAll + ' 条 · ' : '')) + (d.memberCount ? d.memberCount + ' 人' : ''));
      if ((d.custKeys || []).length) r.push('客户：' + esc(d.custKeys.map(dn).join('/')));
    } else if (n.kind === 'person') {
      const d = n.data || {};
      if (d.org) r.push(esc(d.org));
      if (d.groups) r.push('活跃群 ' + d.groups + ' 个');
    } else if (n.kind === 'me') {
      if (n.job) r.push(esc(n.job));
      if ((n.okr || []).length) r.push('目标 ' + n.okr.length + ' 条');
    }
    return r;
  }
  function entBlock(n) {
    return '<div class="og-d-ent"><div class="og-d-enth"><i style="background:' + esc(n.color || '#64748b') + '"></i><b>' + esc(entName(n)) + '</b><span>' + esc(kindLabel(n)) + '</span></div>'
      + entRows(n).map(x => '<div class="og-d-r">' + x + '</div>').join('') + '</div>';
  }
  function linkDetailHtml(L) {
    const l = L.l, a = L.a.n, b = L.b.n;
    const head = '<div class="og-d-h">' + esc(LINK_LABEL[l.k] || l.k || '关系')
      + (l.basis ? '<span class="tag amber">依据：' + esc(BASIS_LABEL[l.basis] || l.basis) + '</span>' : '')
      + (l.k === 'col' ? '<span class="tag ' + (l.met ? 'green' : 'b') + '">' + (l.met ? '已对接' : '未对接') + '</span>' : '')
      + (l.msg ? '<span class="tag b">近窗 ' + l.msg + ' 条</span>' : '')
      + '<button type="button" class="og-d-x" aria-label="关闭明细">×</button></div>';
    return head + entBlock(a) + '<div class="og-d-link">⟶</div>' + entBlock(b);
  }
  function nodeDetailHtml(n) {
    const head = '<div class="og-d-h">' + esc(kindLabel(n))
      + (n.bucketLabel ? '<span class="tag" style="background:' + esc(n.color || '') + ';color:#fff">' + esc(n.bucketLabel) + '</span>' : '')
      + (n.met && n.kind === 'col' ? '<span class="tag green">已对接</span>' : '')
      + '<button type="button" class="og-d-x" aria-label="关闭明细">×</button></div>';
    const adjN = (sim && sim.adj && sim.adj[n.id]) ? sim.adj[n.id].n.length - 1 : 0;
    return head + entBlock(n)
      + '<div class="og-d-r" style="margin-top:7px">视图内关系 ' + adjN + ' 条</div>'
      + '<div class="og-d-r og-d-tip">退出全屏后点击节点可打开完整明细（画像 / 实体 360）</div>';
  }
  function showDetail(html) {
    if (!sim) return;
    const d = sim.canvas.querySelector('.og-detail');
    if (!d) return;
    d.innerHTML = html;
    d.hidden = false;
  }
  function hideDetail() {
    if (!sim) return;
    const d = sim.canvas.querySelector('.og-detail');
    if (d) d.hidden = true;
  }

  let sim = null; /* 单实例：当前画布的物理与 DOM 引用（页面同屏只有一张图） */

  /* ---------------- 节点 / 边 DOM ---------------- */
  function nodeHtml(n) {
    const shown = dn(n.fullName || n.label || n.name || n.id);
    const dotTxt = n.kind === 'me' || n.kind === 'be' ? esc((shown || '').charAt(0)) : '';
    const size = n.kind === 'me' ? 50 : Math.max(2, n.r * 2);
    return '<div class="rn kind-' + esc(n.kind) + (n.met ? ' met' : '') + (n.touched ? ' touched' : '') + (n.hot ? ' is-hot' : '') + (n.bound === false ? ' unbound' : '')
      + '" data-id="' + esc(n.id) + '" data-kind="' + esc(n.kind) + '" data-oid="' + esc(n.oid || '') + '">'
      + '<div class="rn-body"><div class="rn-dot" style="width:' + size + 'px;height:' + size + 'px;'
      + (n.kind !== 'me' ? 'background:' + (n.color || '#64748b') + ';font-size:' + Math.max(8, Math.round(n.r)) + 'px;' : '') + '">' + dotTxt + '</div>'
      + '<span class="rn-lb">' + esc(shown) + '</span></div></div>';
  }

  function fmtWan(w) { w = Number(w) || 0; return w >= 10000 ? (Math.round(w / 100) / 100) + '亿' : (w % 1 ? w.toFixed(1) : String(w)) + '万'; }

  /* 常亮标签的半宽估计（.rn-lb max-width 116px 封顶，10.5px CJK ≈ 5.3px/字）；非常亮标签不占位 */
  function lbW(n) {
    if (n.kind === 'col' && !n.met) return 0;
    if (n.kind === 'person') return 0;
    return Math.min(58, (n.label || '').length * 5.3 + 8);
  }

  /* ---------------- 力模拟（force 布局） ---------------- */
  function initForce(spec, canvas, svgEl, nodesEl) {
    const W = canvas.clientWidth || 600, H = canvas.clientHeight || 420;
    const cx = W / 2, cy = H / 2;
    const R = Math.max(150, Math.min(W, H) / 2 - 30);
    const ringFrac = spec.ringFrac || {};
    const nodes = spec.view.nodes.map(n => ({ n: n, x: cx, y: cy, vx: 0, vy: 0, el: null }));
    const byId = {}; nodes.forEach(o => { byId[o.n.id] = o; });
    const links = spec.view.links.map(l => ({ l: l, a: byId[l.s], b: byId[l.t], el: null })).filter(l => l.a && l.b);

    /* 极角播种：环内均匀 + 客户绕各自负责人成扇区 + 群/人按邻居角度 */
    const kinds = {};
    nodes.forEach(o => { (kinds[o.n.kind] = kinds[o.n.kind] || []).push(o); });
    Object.keys(kinds).forEach(kind => {
      if (kind === (spec.centerId || 'me')) return;
      const arr = kinds[kind];
      arr.forEach((o, i) => {
        let a = (i / Math.max(1, arr.length)) * Math.PI * 2 - Math.PI / 2;
        /* 有既有邻居（如负责人→客户）时取邻居均值角，形成扇区 */
        const nb = links.filter(L => L.b === o && L.a.n.kind !== (spec.centerId || 'me'));
        if (nb.length) {
          let sx = 0, sy = 0;
          nb.forEach(L => { sx += Math.cos(L.a._ang || 0); sy += Math.sin(L.a._ang || 0); });
          a = Math.atan2(sy, sx) + Math.sin(i * 12.9898) * 0.05;
        }
        o._ang = a;
        const rr = (o.n.ringFrac || ringFrac[o.n.kind] || 0.62) * R + Math.sin(i * 78.233) * 14;
        o.x = cx + Math.cos(a) * rr; o.y = cy + Math.sin(a) * rr;
      });
    });

    const svgNS = 'http://www.w3.org/2000/svg';
    svgEl.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    links.forEach(L => {
      const ln = document.createElementNS(svgNS, 'line');
      ln.setAttribute('class', 're' + (L.l.k ? ' re-k-' + L.l.k : '') + (L.l.k === 'col' && L.l.met ? ' colmet' : ''));
      if (L.l.w) ln.setAttribute('stroke-width', L.l.w);
      const hit = document.createElementNS(svgNS, 'line');
      hit.setAttribute('class', 're-hit');
      svgEl.appendChild(ln); svgEl.appendChild(hit);
      L.el = ln; L.hit = hit;
    });
    nodes.forEach(o => {
      const el = document.createElement('div');
      el.innerHTML = nodeHtml(o.n);
      const node = el.firstChild;
      nodesEl.appendChild(node); o.el = node;
      o.dot = node.querySelector('.rn-dot'); o.lb = node.querySelector('.rn-lb');
      node.style.transform = 'translate3d(' + o.x.toFixed(1) + 'px,' + o.y.toFixed(1) + 'px,0)';
    });

    return { mode: 'force', spec: spec, W: W, H: H, cx: cx, cy: cy, R: R, nodes: nodes, byId: byId, links: links, svg: svgEl, canvas: canvas, alpha: 1, running: false, raf: 0 };
  }

  function prefR(o, s) {
    if (o.n.ringFrac) return o.n.ringFrac * s.R;
    const f = (s.spec.ringFrac || {})[o.n.kind];
    if (f != null) return f * s.R;
    /* 有「上级邻居」（负责人→客户、群→我之外的边）的外层节点放外环 */
    const hasUpper = s.links.some(L => L.b === o && L.a.n.kind !== (s.spec.centerId || 'me'));
    return (hasUpper ? 0.86 : 0.62) * s.R;
  }

  function step(s, alpha) {
    const ns = s.nodes, vis = s._vis;
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i]; if (!vis(a.n.id)) continue;
      for (let j = i + 1; j < ns.length; j++) {
        const b = ns[j]; if (!vis(b.n.id)) continue;
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { d2 = 1; dx = 1; dy = 0; }
        const d = Math.sqrt(d2);
        /* 两侧标签都常亮的节点对，额外让出标签半宽，压住「名字叠在邻居点上」 */
        const lbGap = (lbW(a.n) && lbW(b.n)) ? 10 : 0;
        const minD = a.n.r + b.n.r + 14 + lbGap;
        let f = (a.n.r + b.n.r + lbGap) * 260 * alpha / d2;
        if (d < minD) f += (minD - d) * 0.32 * alpha;
        if (f > 3) f = 3;
        const ux = dx / d, uy = dy / d;
        a.vx -= ux * f; a.vy -= uy * f; b.vx += ux * f; b.vy += uy * f;
      }
    }
    const LINK_LEN = s.spec.linkLen || {};
    s.links.forEach(L => {
      if (!vis(L.l.s) || !vis(L.l.t)) return;
      const dx = L.b.x - L.a.x, dy = L.b.y - L.a.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const f = (d - (LINK_LEN[L.l.k] || 110)) * 0.05 * alpha;
      const ux = dx / d, uy = dy / d;
      L.a.vx += ux * f; L.a.vy += uy * f; L.b.vx -= ux * f; L.b.vy -= uy * f;
    });
    ns.forEach(o => {
      if (o.n.kind === (s.spec.centerId || 'me') || !vis(o.n.id)) return;
      const dx = o.x - s.cx, dy = o.y - s.cy;
      const d = Math.max(1, Math.hypot(dx, dy));
      const f = (prefR(o, s) - d) * 0.05 * alpha;
      o.vx += (dx / d) * f; o.vy += (dy / d) * f;
    });
    ns.forEach(o => {
      if (o.n.kind === (s.spec.centerId || 'me')) { o.x = s.cx; o.y = s.cy; o.vx = o.vy = 0; return; }
      o.vx *= 0.8; o.vy *= 0.8;
      if (o.vx > 9) o.vx = 9; else if (o.vx < -9) o.vx = -9;
      if (o.vy > 9) o.vy = 9; else if (o.vy < -9) o.vy = -9;
      o.x += o.vx; o.y += o.vy;
      const pad = o.n.r + 14;
      const padX = Math.max(pad, lbW(o.n) + 8);
      const padTop = Math.max(pad, o.n.r + 16), padBot = pad + 18;
      if (o.x < padX) { o.x = padX; o.vx *= -0.4; } else if (o.x > s.W - padX) { o.x = s.W - padX; o.vx *= -0.4; }
      if (o.y < padTop) { o.y = padTop; o.vy *= -0.4; } else if (o.y > s.H - padBot) { o.y = s.H - padBot; o.vy *= -0.4; }
    });
    ns.forEach(o => { o.el.style.transform = 'translate3d(' + o.x.toFixed(1) + 'px,' + o.y.toFixed(1) + 'px,0)'; });
    s.links.forEach(L => {
      L.el.setAttribute('x1', L.a.x.toFixed(1)); L.el.setAttribute('y1', L.a.y.toFixed(1));
      L.el.setAttribute('x2', L.b.x.toFixed(1)); L.el.setAttribute('y2', L.b.y.toFixed(1));
      L.hit.setAttribute('x1', L.a.x.toFixed(1)); L.hit.setAttribute('y1', L.a.y.toFixed(1));
      L.hit.setAttribute('x2', L.b.x.toFixed(1)); L.hit.setAttribute('y2', L.b.y.toFixed(1));
    });
  }
  function frame() {
    step(sim, sim.alpha);
    if (sim.alpha > 0.012) { sim.alpha *= 0.975; sim.raf = requestAnimationFrame(frame); }
    else { sim.raf = 0; sim.running = false; }
  }
  function heat(a) {
    if (!sim || sim.mode !== 'force') return;
    sim.alpha = Math.max(sim.alpha, a);
    if (!sim.running) { sim.running = true; cancelAnimationFrame(sim.raf); sim.raf = requestAnimationFrame(frame); }
  }

  /* ---------------- 确定性径向（radial 布局；layoutRadial 可重排：全屏/resize 后复算） ---------------- */
  function initRadial(spec, canvas, svgEl, nodesEl) {
    const centerId = spec.centerId || 'me';
    const byId = {}; spec.view.nodes.forEach(n => { byId[n.id] = { n: n }; });
    const links = spec.view.links.map(l => ({ l: l, a: byId[l.s], b: byId[l.t], el: null, hit: null })).filter(l => l.a && l.b);
    const svgNS = 'http://www.w3.org/2000/svg';
    links.forEach(L => {
      const ln = document.createElementNS(svgNS, 'line');
      ln.setAttribute('class', 're' + (L.l.k ? ' re-k-' + L.l.k : ''));
      if (L.l.w) ln.setAttribute('stroke-width', L.l.w);
      const hit = document.createElementNS(svgNS, 'line');
      hit.setAttribute('class', 're-hit');
      svgEl.appendChild(ln); svgEl.appendChild(hit);
      L.el = ln; L.hit = hit;
    });
    spec.view.nodes.forEach(n => {
      const el = document.createElement('div');
      el.innerHTML = nodeHtml(n);
      const node = el.firstChild;
      nodesEl.appendChild(node);
      byId[n.id].el = node;
      byId[n.id].dot = node.querySelector('.rn-dot'); byId[n.id].lb = node.querySelector('.rn-lb');
    });
    const s = { mode: 'radial', spec: spec, W: 0, H: 0, cx: 0, cy: 0, R: 0, nodes: Object.keys(byId).map(k => byId[k]), byId: byId, links: links, svg: svgEl, canvas: canvas, pos: {} };
    layoutRadial(s);
    return s;
  }

  function layoutRadial(s) {
    const spec = s.spec, W = s.canvas.clientWidth || 900, H = s.canvas.clientHeight || 640;
    const cx = W / 2, cy = H / 2;
    const R = Math.max(170, Math.min(W, H) / 2 - 26);
    const centerId = spec.centerId || 'me';
    const rings = spec.rings || [];
    s.W = W; s.H = H; s.cx = cx; s.cy = cy; s.R = R;
    s.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

    /* 参考环线 */
    let ringsG = '';
    rings.forEach(r => { ringsG += '<circle cx="' + cx + '" cy="' + cy + '" r="' + Math.round(r.frac * R) + '"/>'; });
    let rg = s.svg.querySelector('.re-rings');
    if (!rg) {
      rg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      rg.setAttribute('class', 're-rings');
      s.svg.insertBefore(rg, s.svg.firstChild);
    }
    rg.innerHTML = ringsG;

    const pos = {};
    s.byId[centerId] && (pos[centerId] = { x: cx, y: cy, a: 0 });
    /* 逐环放置：角度锚 = 内环邻居均值角；无锚者下弧均布 */
    rings.forEach((ring) => {
      const arr = spec.view.nodes.filter(n => n.kind === ring.kind);
      const used = new Set(Object.keys(pos));
      const anchored = [], loose = [];
      arr.forEach(n => {
        const nb = s.links.filter(L => (L.b.n === n && used.has(L.l.s)) || (L.a.n === n && used.has(L.l.t)));
        (nb.length ? anchored : loose).push({ n: n, nb: nb });
      });
      /* 同锚聚簇：按锚角排序成扇区，避免交叉 */
      anchored.sort((x, y) => anchorAngle(x) - anchorAngle(y));
      function anchorAngle(it) {
        let sx = 0, sy = 0;
        it.nb.forEach(L => {
          const o = L.b.n === it.n ? pos[L.l.s] : pos[L.l.t];
          if (o) { sx += Math.cos(o.a); sy += Math.sin(o.a); }
        });
        return Math.atan2(sy, sx);
      }
      const clusters = {};
      anchored.forEach(it => {
        const key = anchorAngle(it).toFixed(2);
        (clusters[key] = clusters[key] || []).push(it);
      });
      Object.keys(clusters).forEach(key => {
        const arr2 = clusters[key];
        const base = Number(key);
        const spread = Math.min(0.9, 0.16 * arr2.length) * (arr2.length > 1 ? 1 : 0);
        arr2.forEach((it, i) => {
          const a = arr2.length === 1 ? base : base - spread / 2 + (spread * i) / (arr2.length - 1);
          place(it.n, a, ring);
        });
      });
      loose.forEach((it, i) => {
        /* 无锚：下弧（0.15π ~ 0.85π）均布 */
        const a = Math.PI * 0.15 + (loose.length > 1 ? (Math.PI * 0.7 * i) / (loose.length - 1) : Math.PI * 0.5);
        place(it.n, a, ring);
      });
      function place(n, a, ring2) {
        const rr = ring2.frac * R + Math.sin((n.id || '').length * 7.3) * 8;
        pos[n.id] = { x: cx + rr * Math.cos(a), y: cy + rr * Math.sin(a), a: a };
      }
    });
    /* 未进任何 ring 声明的类型（如 center 之外的散点）：外圈均布兜底 */
    spec.view.nodes.forEach((n, i) => {
      if (pos[n.id]) return;
      const a = (i / Math.max(1, spec.view.nodes.length)) * Math.PI * 2;
      pos[n.id] = { x: cx + R * 1.02 * Math.cos(a), y: cy + R * 1.02 * Math.sin(a), a: a };
    });

    s.pos = pos;
    s.links.forEach(L => {
      const p1 = pos[L.l.s], p2 = pos[L.l.t];
      L.el.setAttribute('x1', p1.x.toFixed(1)); L.el.setAttribute('y1', p1.y.toFixed(1));
      L.el.setAttribute('x2', p2.x.toFixed(1)); L.el.setAttribute('y2', p2.y.toFixed(1));
      L.hit.setAttribute('x1', p1.x.toFixed(1)); L.hit.setAttribute('y1', p1.y.toFixed(1));
      L.hit.setAttribute('x2', p2.x.toFixed(1)); L.hit.setAttribute('y2', p2.y.toFixed(1));
    });
    s.nodes.forEach(o => {
      const p = pos[o.n.id];
      o.x = p.x; o.y = p.y;
      o.el.style.transform = 'translate3d(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px,0)';
    });
  }

  /* ---------------- 高亮 / 悬浮卡 / 过滤 ---------------- */
  function buildAdj(s) {
    const map = {};
    s.nodes.forEach(o => { map[o.n.id] = { n: [o.n.id], l: [] }; });
    s.links.forEach(L => {
      if (!map[L.l.s] || !map[L.l.t]) return;
      map[L.l.s].n.push(L.l.t); map[L.l.t].n.push(L.l.s);
      map[L.l.s].l.push(L); map[L.l.t].l.push(L);
    });
    return map;
  }
  function showAdj(id) {
    if (!sim) return;
    const adj = sim.adj[id]; if (!adj) return;
    sim.nodes.forEach(o => {
      o.el.classList.toggle('hot', adj.n.indexOf(o.n.id) >= 0 && o.n.id !== id);
      o.el.classList.toggle('dim', adj.n.indexOf(o.n.id) < 0);
    });
    sim.links.forEach(L => {
      L.el.classList.toggle('hot', adj.l.indexOf(L) >= 0);
      L.el.classList.toggle('dim', adj.l.indexOf(L) < 0);
    });
    showTip(sim.byId[id]);
  }
  function clearAdj() {
    if (!sim) return;
    sim.nodes.forEach(o => o.el.classList.remove('hot', 'dim', 'on'));
    sim.links.forEach(L => L.el.classList.remove('hot', 'dim'));
    hideTip();
  }
  function showTip(o) {
    if (!o || !sim || !sim.spec.tipHtml) return;
    const tip = sim.canvas.querySelector('.rel-tip');
    tip.innerHTML = sim.spec.tipHtml(o.n);
    const pad = 14;
    let x = o.x + pad, y = o.y - 12;
    tip.style.visibility = 'visible'; tip.style.opacity = '0';
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    if (x + tw > sim.W - 8) x = o.x - tw - pad;
    if (x < 8) x = 8;
    y = Math.max(8, Math.min(sim.H - th - 8, y));
    if (window.gsap && !RM) gsap.to(tip, { opacity: 1, x: x, y: y, duration: 0.16, overwrite: true });
    else { tip.style.opacity = '1'; tip.style.transform = 'translate(' + x + 'px,' + y + 'px)'; }
  }
  function hideTip() {
    if (!sim) return;
    const tip = sim.canvas.querySelector('.rel-tip');
    if (!tip) return;
    if (window.gsap && !RM) gsap.to(tip, { opacity: 0, duration: 0.12, overwrite: true });
    else tip.style.opacity = '0';
  }

  function applyFilters() {
    if (!sim) return;
    const state = sim.filterState;
    const visOf = id => {
      const o = sim.byId[id]; if (!o) return false;
      if (o.n.kind === (sim.spec.centerId || 'me')) return true;
      for (let i = 0; i < sim.spec.filters.length; i++) {
        const f = sim.spec.filters[i];
        if (f.enabled && !f.match(o.n)) return false;
      }
      return true;
    };
    sim._vis = visOf;
    sim.nodes.forEach(o => { o.el.style.display = visOf(o.n.id) ? '' : 'none'; });
    sim.links.forEach(L => {
      const show = visOf(L.l.s) && visOf(L.l.t);
      L.el.style.display = show ? '' : 'none';
      if (L.hit) L.hit.style.display = show ? '' : 'none';
    });
    clearAdj();
    heat(0.3);
  }

  /* ---------------- 挂载 ---------------- */
  function mount(root, spec) {
    unmount();
    if (!root) return;
    const empty = !spec.view || !spec.view.nodes || !spec.view.nodes.length;
    root.innerHTML = '<section class="rel-stage og-stage">'
      + (spec.toolbar ? '<div class="rel-toolbar">' + spec.toolbar + '</div>' : '')
      + '<div class="rel-canvas' + (spec.layout === 'radial' ? ' og-radial' : '') + '">'
      + (empty ? (spec.emptyHtml || '<div class="rel-empty">当前筛选没有可画的节点。</div>') : '<svg class="rel-edges"></svg><div class="rel-nodes"></div><div class="rel-tip"></div><button type="button" class="og-fsbtn" title="全屏查看" aria-label="全屏查看">' + SVG_FS + '</button><div class="og-detail" hidden></div>')
      + '</div>'
      + (spec.filters && spec.filters.length ? '<div class="rel-filters og-filters">' + spec.filters.map(f =>
          '<button type="button" class="rchip' + (f.enabled ? ' on' : '') + '" data-f="' + esc(f.id) + '">' + esc(f.label) + (f.count != null ? ' ' + f.count : '') + '</button>').join('') + '</div>' : '')
      + (spec.legend ? '<div class="rel-legend">' + spec.legend + '</div>' : '')
      + '</section>';
    if (empty) return;

    const stage = root.querySelector('.rel-stage');
    const canvas = root.querySelector('.rel-canvas');
    const svgEl = root.querySelector('svg.rel-edges');
    const nodesEl = root.querySelector('.rel-nodes');
    sim = spec.layout === 'radial' ? initRadial(spec, canvas, svgEl, nodesEl) : initForce(spec, canvas, svgEl, nodesEl);
    sim._root = root; sim._stage = stage; sim._spec = spec;
    sim.adj = buildAdj(sim);
    sim.filterState = {};
    sim._vis = function () { return true; };

    if (sim.mode === 'force') {
      for (let i = 0; i < 170; i++) step(sim, Math.max(0.06, 1 - i * 0.006));
      sim.alpha = 0.26; sim.running = true; sim.raf = requestAnimationFrame(frame);
    }
    bindResize(canvas);
    wire(spec, root);
    if (spec.entrance !== false) entrance(spec, sim, root);
  }

  function unmount() {
    if (!sim) return;
    cancelAnimationFrame(sim.raf);
    sim = null;
  }

  function wire(spec, root) {
    const nodesEl = root.querySelector('.rel-nodes');
    const svgEl = root.querySelector('svg.rel-edges');
    const canvas = sim.canvas;
    let drag = null, suppressClick = false;

    root.querySelectorAll('.og-filters .rchip').forEach(ch => {
      ch.addEventListener('click', function () {
        const f = sim.spec.filters.find(x => x.id === ch.dataset.f);
        if (!f) return;
        f.enabled = !f.enabled;
        ch.classList.toggle('on', f.enabled);
        applyFilters();
      });
    });

    /* 全屏：Fullscreen API + fullscreenchange 重排（force 走 ResizeObserver，radial 走 layoutRadial） */
    root.querySelector('.og-fsbtn').addEventListener('click', function () {
      if (!sim) return;
      if (document.fullscreenElement === sim._stage) {
        (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        return;
      }
      const req = sim._stage.requestFullscreen || sim._stage.webkitRequestFullscreen;
      if (req) Promise.resolve(req.call(sim._stage)).catch(function () {});
    });
    svgEl.addEventListener('click', function (e) {
      const h = e.target.closest('.re-hit');
      if (!h || drag) return;
      const L = sim.links.find(x => x.hit === h);
      if (!L) return;
      if (sim.spec.onLinkClick) sim.spec.onLinkClick(L.l, L.a.n, L.b.n);
      else showDetail(linkDetailHtml(L));
    });
    svgEl.addEventListener('pointerover', function (e) {
      const h = e.target.closest('.re-hit');
      if (!h || drag) return;
      const L = sim.links.find(x => x.hit === h);
      if (!L) return;
      L.el.classList.add('lit');
      L.a.el.classList.add('hot'); L.b.el.classList.add('hot');
    });
    svgEl.addEventListener('pointerout', function (e) {
      const h = e.target.closest('.re-hit');
      if (!h) return;
      const L = sim.links.find(x => x.hit === h);
      if (!L) return;
      L.el.classList.remove('lit');
      L.a.el.classList.remove('hot'); L.b.el.classList.remove('hot');
    });
    canvas.addEventListener('click', function (e) {
      if (e.target.closest('.og-d-x')) { hideDetail(); return; }
      if (e.target.closest('.rn') || e.target.closest('.re-hit') || e.target.closest('.og-detail') || e.target.closest('.og-fsbtn')) return;
      hideDetail();
    });

    if (sim.mode === 'force') {
      nodesEl.addEventListener('pointerdown', function (e) {
        const el = e.target.closest('.rn'); if (!el || el.dataset.kind === (sim.spec.centerId || 'me')) return;
        const o = sim.byId[el.dataset.id]; if (!o) return;
        drag = { o: o, px: e.clientX, py: e.clientY, moved: false };
        canvas.classList.add('grabbing');
        e.preventDefault();
      });
      window.addEventListener('pointermove', pointerMove);
      window.addEventListener('pointerup', pointerUp);
    }
    function pointerMove(e) {
      if (!drag || !sim) return;
      const rect = canvas.getBoundingClientRect();
      const nx = e.clientX - rect.left, ny = e.clientY - rect.top;
      if (Math.abs(e.clientX - drag.px) + Math.abs(e.clientY - drag.py) > 4) drag.moved = true;
      drag.o.x = Math.max(20, Math.min(sim.W - 20, nx));
      drag.o.y = Math.max(20, Math.min(sim.H - 20, ny));
      drag.o.vx = drag.o.vy = 0;
      heat(0.32);
    }
    function pointerUp() {
      if (drag) { suppressClick = drag.moved; drag = null; canvas.classList.remove('grabbing'); }
    }

    nodesEl.addEventListener('pointerover', function (e) {
      const el = e.target.closest('.rn'); if (!el || drag) return;
      showAdj(el.dataset.id);
      if (sim.spec.onHover) sim.spec.onHover(sim.byId[el.dataset.id] && sim.byId[el.dataset.id].n);
    });
    nodesEl.addEventListener('pointerout', function (e) {
      if (drag) return;
      const to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('.rn') : null;
      if (!to) { clearAdj(); if (sim.spec.onHover) sim.spec.onHover(null); }
    });
    nodesEl.addEventListener('click', function (e) {
      if (suppressClick) { suppressClick = false; return; }
      const el = e.target.closest('.rn'); if (!el) return;
      const o = sim.byId[el.dataset.id];
      if (!o) return;
      /* 全屏态下页面明细面板（360/画像抽屉）在视口外：出引擎内置实体明细卡 */
      if (document.fullscreenElement) { showDetail(nodeDetailHtml(o.n)); return; }
      if (sim.spec.onNodeClick) sim.spec.onNodeClick(o.n);
      else showDetail(nodeDetailHtml(o.n));
    });
    canvas.addEventListener('pointerleave', function () { if (!drag) { clearAdj(); if (sim.spec.onHover) sim.spec.onHover(null); } });
  }

  /* 外部联动：右栏行悬停高亮图内邻接 */
  function focus(id) { if (sim) showAdj(id); }
  function blur() { if (sim) clearAdj(); }

  /* 全屏切换：按钮图标/类名同步；radial 尺寸变化后确定性重排 */
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  function onFsChange() {
    if (!sim || !sim._stage) return;
    const on = document.fullscreenElement === sim._stage || document.webkitFullscreenElement === sim._stage;
    sim._stage.classList.toggle('og-fs', on);
    const btn = sim._stage.querySelector('.og-fsbtn');
    if (btn) { btn.innerHTML = on ? SVG_FSX : SVG_FS; btn.title = on ? '退出全屏' : '全屏查看'; }
    if (on && sim.mode === 'radial') requestAnimationFrame(function () { requestAnimationFrame(function () { if (sim && sim.mode === 'radial') layoutRadial(sim); }); });
  }

  function bindResize(canvas) {
    if (typeof ResizeObserver !== 'function') return;
    let t = 0;
    new ResizeObserver(function () {
      clearTimeout(t);
      t = setTimeout(function () {
        if (!sim) return;
        const W = canvas.clientWidth, H = canvas.clientHeight;
        if (!W || !H || (Math.abs(W - sim.W) < 4 && Math.abs(H - sim.H) < 4)) return;
        if (sim.mode === 'radial') { layoutRadial(sim); return; }
        const rx = W / sim.W, ry = H / sim.H;
        sim.W = W; sim.H = H; sim.cx = W / 2; sim.cy = H / 2; sim.R = Math.max(150, Math.min(W, H) / 2 - 30);
        sim.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
        sim.nodes.forEach(o => { o.x *= rx; o.y *= ry; });
        heat(0.25);
      }, 120);
    }).observe(canvas);
  }

  /* ---------------- 入场（force 同旧星图；radial 仅淡入） ---------------- */
  function entrance(spec, s, root) {
    const stage = root.querySelector('.rel-stage');
    if (RM || !window.gsap || s.mode === 'radial') {
      if (stage && window.gsap && !RM) { gsap.set(stage, { opacity: 0 }); gsap.to(stage, { opacity: 1, duration: 0.35, clearProps: 'opacity' }); }
      return;
    }
    const meKind = spec.centerId || 'me';
    const lines = s.links.map(L => {
      const len = Math.hypot(L.b.x - L.a.x, L.b.y - L.a.y);
      L.el.setAttribute('stroke-dasharray', len);
      L.el.setAttribute('stroke-dashoffset', len);
      return L;
    });
    const meDot = s.byId[spec.centerId || 'me'].dot, meLb = s.byId[spec.centerId || 'me'].lb;
    const dotsAll = s.nodes.map(o => o.dot);
    const lbsShow = s.nodes.filter(o => o.n.kind !== 'col' || o.n.met).map(o => o.lb);
    gsap.set(stage, { opacity: 0 });
    gsap.set(dotsAll, { scale: 0, transformOrigin: '50% 50%' });
    gsap.set(lbsShow.concat([meLb]), { opacity: 0 });
    const tl = gsap.timeline({ defaults: { ease: 'power2.out' }, onComplete: function () { gsap.set(stage, { clearProps: 'all' }); } });
    tl.to(stage, { opacity: 1, duration: 0.35, clearProps: 'opacity' }, 0)
      .to(meDot, { scale: 1, duration: 0.5, ease: 'back.out(1.7)', clearProps: 'scale' }, 0.1)
      .to(meLb, { opacity: 1, duration: 0.3, clearProps: 'opacity' }, 0.3);
    const kinds = [];
    s.nodes.forEach(o => { if (o.n.kind !== meKind && kinds.indexOf(o.n.kind) < 0) kinds.push(o.n.kind); });
    kinds.forEach(function (kind, i) {
      const dots = s.nodes.filter(o => o.n.kind === kind).map(o => o.dot);
      const lbs = s.nodes.filter(o => o.n.kind === kind && (o.n.kind !== 'col' || o.n.met)).map(o => o.lb);
      tl.to(dots, { scale: 1, duration: 0.42, ease: 'back.out(1.6)', stagger: { amount: 0.55 }, clearProps: 'scale' }, 0.22 + i * 0.1)
        .to(lbs, { opacity: 1, duration: 0.3, stagger: { amount: 0.55 }, clearProps: 'opacity' }, 0.3 + i * 0.1);
    });
    tl.to(lines.map(L => L.el), { strokeDashoffset: 0, duration: 0.6, stagger: 0.004, ease: 'power1.inOut' }, 0.35)
      .add(function () {
        lines.forEach(L => { L.el.removeAttribute('stroke-dasharray'); L.el.removeAttribute('stroke-dashoffset'); L.el.style.opacity = ''; });
      }, '>');
  }

  window.OW_ONGRAPH = {
    mount: mount, unmount: unmount, focus: focus, blur: blur, fmtWan: fmtWan,
    showNodeDetail: function (n) { showDetail(nodeDetailHtml(n)); },
    hideDetail: hideDetail,
    active: function () { return !!sim; }
  };
})();
