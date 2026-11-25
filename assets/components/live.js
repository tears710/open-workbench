/* ============================================================
 * Open Workbench · live.js（/live 前端数据层，零依赖；须在 core.js 之后引入）
 * 职责（docs/live-architecture-plan.md §5 T0.4）：
 *   SA.live.get(id, args)          经桥 GET /live/<id>；失败/离线 → 页面快照全局回落
 *   SA.live.revalidate(id, args)   force=1 跳过网关新鲜缓存，直打上游
 *   SA.live.bind(el, id, args, render, opts)  骨架屏 → 渲染 → via 徽标；失败内联重试/授权
 *   SA.live.badgeHtml(meta)        via 状态徽标（复用全站 .tag 色系）
 *   SA.live.schema()               /live/schema 目录（会话内缓存）
 *   SA.live.eventsReady(cb)        /events SSE 单例（桥就绪后建连并回调）
 * envelope 契约（scripts/lib/live/index.js）：
 *   {ok, id, via: live|cache|stale|snapshot|need_auth|offline, at, ageMs, ttlMs, data, note}
 * 快照回落：live.js 只负责拿到「可渲染的数据 + 来源标记」；render(data, meta) 由页面提供，
 * 须容忍 live（MCP 原文）与 snapshot（快照全局）两种形态。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  if (!S || !S.bridge) return; /* core.js 未加载：本文件不生效 */

  /* ---------------- 快照回落映射（live id → 快照全局） ----------------
   * 只映射与快照结构对得上的数据面；没有干净映射的（dingtalk.recentDocs /
   * cust.overview）不硬凑，失败就如实报错。 */
  function profileByEcid(ecid) {
    if (!ecid) return null;
    const ps = window.__CUST_PROFILES__ || {};
    const ks = Object.keys(ps);
    for (let i = 0; i < ks.length; i++) {
      const p = ps[ks[i]];
      if (p && (p.ecid === ecid || (p.org && p.org.ecid === ecid))) return p;
    }
    return null;
  }
  function custAt() {
    const ms = +window.__CUST_FETCHED_AT__ || 0;
    return ms > 0 ? new Date(ms).toISOString() : '';
  }
  const SNAPSHOT = {
    'okr.mine': function () {
      const o = window.__OKR__;
      return o && (o.objectives || []).length ? { at: o.generatedAt || o._fetchedAt || '', data: o } : null;
    },
    'ppl.myProjects': function () {
      const p = window.__PPL__;
      return p && p.status === 'ok' && (p.rows || []).length ? { at: p.fetchedAt || '', data: p } : null;
    },
    'cust.base': function (a) {
      const p = profileByEcid(a && a.ecid);
      return p ? { at: custAt(), data: p } : null;
    },
    'cust.value': function (a) {
      const p = profileByEcid(a && a.ecid);
      return p && p.value ? { at: custAt(), data: p.value } : null;
    }
  };

  /* ---------------- 桥调用 ---------------- */
  function qs(args, force) {
    const q = [], a = args || {};
    Object.keys(a).forEach(function (k) {
      const v = a[k];
      if (v == null || v === '') return;
      q.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
    });
    if (force) q.push('force=1');
    return q.length ? '?' + q.join('&') : '';
  }

  function fmtAge(ms) {
    const n = +ms;
    if (!isFinite(n) || n < 0) return '';
    if (n < 60000) return '刚刚';
    if (n < 3600000) return Math.floor(n / 60000) + ' 分钟前';
    return Math.floor(n / 3600000) + ' 小时前';
  }

  /* 统一出口：网关 ok → 原样透传；其余 → 快照回落（有则 via:snapshot + code 记因，无则如实失败） */
  function get(id, args, opts) {
    const o = opts || {};
    return S.bridge.get('/live/' + encodeURIComponent(id) + qs(args, o.force), o.timeoutMs || 30000).then(function (j) {
      if (j && j.ok) {
        return { ok: true, via: j.via || 'live', id: id, at: j.at || '', ageMs: j.ageMs, ttlMs: j.ttlMs, data: j.data, note: j.note || '', channel: j.channel || '' };
      }
      const code = j && j.code === 'need_auth' ? 'need_auth' : 'offline';
      const note = (j && j.note) || (j && j.offline ? '本地服务未运行' : '请求失败');
      const snap = SNAPSHOT[id] ? SNAPSHOT[id](args || {}) : null;
      if (snap) return { ok: true, via: 'snapshot', id: id, at: snap.at, ageMs: null, data: snap.data, note: '实时不可用，正在显示上次成功的结果：' + note, code: code };
      return { ok: false, via: code, id: id, note: note, code: code };
    });
  }
  function revalidate(id, args) { return get(id, args, { force: true }); }

  /* ---------------- schema 目录与授权（need_auth 内联处理用） ---------------- */
  let SCHEMA_P = null;
  function schema(force) {
    if (!force && SCHEMA_P) return SCHEMA_P;
    SCHEMA_P = S.bridge.get('/live/schema', 8000).then(function (j) {
      return (j && j.ok) ? j : { ok: false, entries: [] };
    }).catch(function () { return { ok: false, entries: [] }; });
    return SCHEMA_P;
  }
  function serverOf(id) {
    return schema().then(function (s) {
      const e = (s.entries || []).filter(function (x) { return x.id === id; })[0];
      return e && e.via && e.via[0] ? String(e.via[0]).replace(/^mcp:/, '') : null;
    }).catch(function () { return null; });
  }
  /* POST /live/auth：桥侧起回环回调并打开浏览器完成 OAuth；用户在浏览器确认后 resolve */
  function authorize(server) {
    if (!server) return Promise.resolve({ ok: false, note: '未识别该数据面对应的连接器' });
    return S.bridge.post('/live/auth', { server: server }, 330000);
  }

  /* ---------------- via 徽标 ---------------- */
  /* via 徽标面向用户，不暴露内部分层：cache / stale / snapshot 三种回落一律说「稍早数据」，
   * 只用颜色区分可信度（green 仍算新、amber 偏旧）。内部 via 值不变，页面判定逻辑不受影响。 */
  const VIA_LABEL = { live: '实时', cache: '稍早数据', stale: '稍早数据', snapshot: '稍早数据', need_auth: '待授权', offline: '离线' };
  const VIA_CLS = { live: 'green', cache: 'green', stale: 'amber', snapshot: 'amber', need_auth: 'red', offline: 'red' };
  function badgeHtml(r) {
    const via = (r && r.via) || 'offline';
    const label = VIA_LABEL[via] || via;
    const cls = VIA_CLS[via] || 'tbd';
    const age = r && r.ageMs != null && via !== 'live' ? ' · ' + fmtAge(r.ageMs) : '';
    const tip = [r && r.note, r && r.at ? '数据时间 ' + String(r.at).replace('T', ' ').slice(0, 19) : ''].filter(Boolean).join(' · ');
    return '<span class="tag ' + cls + ' lv-badge"' + (tip ? ' title="' + S.esc(tip) + '"' : '') + '>' + S.esc(label + age) + '</span>';
  }

  /* ---------------- bind：骨架屏 → 渲染 → 失败内联重试 ---------------- */
  function errHtml(r) {
    const authBtn = r.code === 'need_auth' ? '<button type="button" class="btn" data-lv-auth>去授权</button>' : '';
    return '<div class="lv-err"><span>' + S.esc(r.note || '数据不可用') + '</span>'
      + '<span class="lv-err-act">' + authBtn + '<button type="button" class="btn" data-lv-retry>重试</button></span></div>';
  }
  function bind(el, id, args, render, opts) {
    const o = opts || {};
    const node = typeof el === 'string' ? document.querySelector(el) : el;
    if (!node || typeof render !== 'function') return null;
    const badgeEl = o.badgeEl ? (typeof o.badgeEl === 'string' ? document.querySelector(o.badgeEl) : o.badgeEl) : null;

    function skeleton() {
      let h = '<div class="lv-skel" aria-hidden="true">';
      const n = o.skel || 3;
      for (let i = 0; i < n; i++) h += '<div class="lv-skel-r" style="width:' + Math.max(40, 100 - i * 16) + '%"></div>';
      node.innerHTML = h + '</div>';
    }
    function paint(r) {
      if (badgeEl) badgeEl.innerHTML = badgeHtml(r);
      if (!r.ok) { node.innerHTML = errHtml(r); return; }
      try { node.innerHTML = render(r.data, r); }
      catch (e) { node.innerHTML = errHtml({ code: 'offline', note: '渲染失败：' + String(e && e.message || e) }); }
    }
    function load(force) {
      skeleton();
      return get(id, args, { force: force, timeoutMs: o.timeoutMs }).then(paint).catch(function (e) {
        if (badgeEl) badgeEl.innerHTML = badgeHtml({ via: 'offline' });
        node.innerHTML = errHtml({ code: 'offline', note: '请求失败：' + String(e && e.message || e) });
      });
    }
    node.addEventListener('click', function (ev) {
      const t = ev.target.closest ? ev.target.closest('[data-lv-retry],[data-lv-auth]') : null;
      if (!t) return;
      if (t.hasAttribute('data-lv-retry')) { load(true); return; }
      serverOf(id).then(function (srv) {
        t.disabled = true;
        t.textContent = '等待浏览器授权…';
        return authorize(srv);
      }).then(function () { return load(true); });
    });
    load(!!o.force);
    return { refresh: function () { return load(true); }, el: node };
  }

  /* ---------------- watch：bind + 定时 revalidate（页面卸载由浏览器回收定时器） ---------------- */
  function watch(el, id, args, render, opts) {
    const o = opts || {};
    const h = bind(el, id, args, render, o);
    if (!h) return null;
    const timer = setInterval(function () { h.refresh(); }, o.intervalMs || 60000);
    return { refresh: h.refresh, stop: function () { clearInterval(timer); } };
  }

  /* ---------------- SSE 事件流（T2.2）：本页 EventSource 单例 ----------------
   * /events 豁免 X-Open-Workbench（EventSource 带不了自定义头），桥侧仍有 Host/Origin 回环检查。
   * 事件词汇：im-event（有新钉钉事件通知）/ host-status（事件宿主状态迁移）。
   * 桥探测是异步的：eventsReady(cb) 等 ping 就绪后建连并回调；离线 / 不支持 → resolve null，
   * 页面照旧走快照。重复调用共享同一连接，cb 都会收到。 */
  let ES = null;
  const ES_CBS = [];
  function openES() {
    if (!ES) {
      const st = S.bridge.state();
      try { ES = new EventSource(st.base + '/events'); } catch (e) { ES = null; }
    }
    return ES;
  }
  function eventsReady(cb) {
    return S.bridge.ping().then(function (on) {
      if (!on || typeof window.EventSource !== 'function') return null;
      openES();
      if (typeof cb === 'function') { ES_CBS.push(cb); if (ES) cb(ES); }
      return ES;
    });
  }
  /* 离页即断流：bfcache 里的旧页会一直占着 SSE，连切几页就占满浏览器对桥的 6 条 HTTP/1.1 连接，新页排队数十秒 */
  window.addEventListener('pagehide', function () { if (ES) { ES.close(); ES = null; } });
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted || ES || !ES_CBS.length) return;
    if (openES()) ES_CBS.forEach(function (cb) { cb(ES); });
  });

  S.live = { get: get, revalidate: revalidate, bind: bind, watch: watch, badgeHtml: badgeHtml, schema: schema, serverOf: serverOf, authorize: authorize, fmtAge: fmtAge, eventsReady: eventsReady };
})();
