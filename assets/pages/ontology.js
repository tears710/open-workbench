/* ============================================================
 * 本体管理 ontology.html（Palantir 式实体管理面）
 * 四个分区：今日（待办/@我/日程/同事交流）/ 关系图谱（starView 全景 + 实体 360 右栏）/ 实体管理 / 治理。
 * 数据：桥 GET /ontology（状态/违例/冲突/审计/ops/个人 schema）· GET /ontology/graph（生效图）· GET /ontology/timeline（统一时间线）
 *       今日 = OW_GRAPH_MODEL.todayView（生效图 task 对象 + 时间线）；图谱派生 = starView（生效图单源）。
 * 写：POST /ontology/action → scripts/lib/ontology/actions.js（校验+幂等+审计；refresh 重建不丢人工整理）
 * 口径：派生图只读；一切修改走动作层；冲突与违例只报告不静默；视图不做名称模糊拼接。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const SCHEMA = window.OW_ONTOLOGY_SCHEMA || { objectTypes: {}, linkTypes: {}, basis: {} };
  const GM = window.OW_GRAPH_MODEL;
  const ST = {
    state: null, graph: null, timeline: null, q: '', type: null, onlyCurated: false, sel: null, limit: 200, msg: '', picker: null,
    layout: 'force', groupMode: 'all', groupCap: 30, selOid: null, needGraph: false, retried: false
  };
  let ROOT = null, TABS = null;

  const byUid = () => {
    const m = {};
    ((ST.graph && ST.graph.objects) || []).forEach(o => { if (o.uid) m[o.uid] = o; });
    return m;
  };
  const byId = id => (((ST.graph && ST.graph.objects) || []).filter(x => x.id === id)[0] || null);
  /* 相关实体明细：沿用 entity360 的 KPI 口径，按类型挑 3 个能说明「是谁、到哪一步」的字段，
   * 让关系列表不只是名字——客户看项目/阶段/群，群看绑定客户/@我/待办，人看角色/机构/活跃群。 */
  const BRIEF_KPI = {
    customer: ['项目', '最深阶段', '相关群'],
    group: ['平台', '绑定客户', '@我待回', '未闭环待办', '成员'],
    person: ['角色', '机构', '活跃群'],
    opportunity: ['金额', '阶段'],
    task: ['状态', '截止', '来源'],
    objective: ['进度', 'KR'],
    org: ['成员']
  };
  function briefOf(id, cache) {
    if (cache[id] !== undefined) return cache[id];
    const o = byId(id);
    if (!o) return (cache[id] = null);
    const d = GM.entity360(ST.graph, id) || { kpi: [] };
    const kv = {};
    (d.kpi || []).forEach(k => { kv[k.label] = k.value; });
    const pairs = (BRIEF_KPI[o.type] || [])
      .filter(k => { const v = kv[k]; return v != null && String(v).trim() !== '' && String(v) !== '—' && String(v) !== '0'; })
      .map(k => [k, String(kv[k])]);
    return (cache[id] = { type: o.type, name: o.name || o.title || o.id, pairs: pairs });
  }
  /* 当前实体的名字（客户名/群名）在「绑定客户」「客户」等字段里会重复，展示时剔掉；最多三条 */
  function partsOf(b, selfName) {
    return b ? b.pairs.filter(p => p[1] !== selfName).slice(0, 3).map(p => p[0] + ' ' + p[1]) : [];
  }
  function otherName(link, selfId) {
    const oid = link.from === selfId ? link.to : link.from;
    const o = ((ST.graph && ST.graph.objects) || []).filter(x => x.id === oid)[0];
    return o ? (o.name || o.title || oid) : oid;
  }
  function typeLabel(t) { return (SCHEMA.objectTypes[t] || {}).label || t; }
  function fmtWan(w) { w = Number(w) || 0; return w >= 10000 ? (Math.round(w / 100) / 100) + '亿' : (w % 1 ? w.toFixed(1) : String(w)) + '万'; }
  /* 演示模式脱敏：悬浮卡 / 360 面板由本页拼串，不走引擎 nodeHtml 的 dn，须自己过一遍 */
  const dn = (s) => (S && S.demoText ? S.demoText(s) : s);

  /* ---------------- 动作 ---------------- */
  function act(action, payload, note) {
    ST.msg = '执行中…';
    return S.bridge.post('/ontology/action', { action: action, payload: payload }, 60000).then(function (j) {
      if (j && j.ok) { ST.msg = (note || action) + ' 已落账（重建后生效；本页即时重算）'; return reload(); }
      ST.msg = '失败：' + ((j && j.note) || '未知错误'); renderStatus();
    });
  }
  /* 演示模式：本体实体名来自桥响应、不在 data/*.js 快照里，demo-mode.js 的静态词典扫不到 →
   * 主动喂进去。只喂企业 / 项目 / 组织类，person 不喂（同事真名不在脱敏范围，且会被误编成「客户NN」） */
  function demoLearnGraph() {
    if (!window.SA || !window.SA.demoLearn) return;
    const names = [];
    ((ST.graph && ST.graph.objects) || []).forEach(function (o) {
      if (!o || o.type === 'person') return;
      if (o.name) names.push(o.name);
      (o.aliases || []).forEach(function (a) { if (a) names.push(a); });
    });
    if (names.length) window.SA.demoLearn(names);
  }
  function reload() {
    return Promise.all([
      S.bridge.get('/ontology'),
      S.bridge.get('/ontology/graph', 60000),
      /* 时间线是后加产物：未物化时 404 不应拖垮整页 */
      S.bridge.get('/ontology/timeline', 60000).catch(function () { return null; })
    ]).then(function (r) {
      ST.state = r[0] && r[0].ok ? r[0] : null;
      ST.graph = r[1] && r[1].ok ? r[1] : null;
      ST.timeline = r[2] && r[2].ok ? r[2] : null;
      ST.needGraph = true;
      demoLearnGraph();
      render();
    }).catch(function () {
      /* 启动期桥瞬断：不 catch 会永远停在「加载中」；给一次自动重试 */
      ST.state = null; ST.graph = null; ST.needGraph = false;
      render();
      if (!ST.retried) { ST.retried = true; setTimeout(reload, 3000); }
    });
  }

  /* ---------------- 骨架：状态条 + 三分区 ---------------- */
  function render() {
    if (!ROOT) return;
    if (!ST.state || !ST.graph) {
      ROOT.removeAttribute('data-skel');
      ROOT.innerHTML = '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行或本体未构建</b>：服务恢复后会自动构建；也可到<a href="datasource.html">数据源页</a>立即更新「个人本体」。</div></div>';
      TABS = null;
      return;
    }
    if (ROOT.dataset.skel !== '1') { buildSkeleton(); }
    renderStatus();
    if (ST.needGraph) {
      if (TABS && TABS.active === 'graph') { ST.needGraph = false; mountGraph(); }
    }
    renderToday();
    renderEntities();
    renderGov();
  }
  function buildSkeleton() {
    ROOT.dataset.skel = '1';
    ROOT.innerHTML = '<div id="ontStatus"></div>'
      + '<div class="pt-root"><div class="ptabs">'
      + '<button type="button" class="tabbtn pt-tab active" data-tab="today">今日</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="graph">关系图谱</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="entities">实体管理</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="gov">治理</button>'
      + '</div>'
      + '<div class="ppanel fill active" data-panel="today"><div id="ontToday"></div></div>'
      + '<div class="ppanel fill" data-panel="graph">' + graphShell() + '</div>'
      + '<div class="ppanel fill" data-panel="entities"><div id="ontEntities"></div></div>'
      + '<div class="ppanel fill" data-panel="gov"><div id="ontGov"></div></div></div>';
    TABS = S.panelTabs('#ontRoot', {
      persist: 'ontology', initial: 'today',
      onChange: function (id) {
        if (id === 'graph' && ST.needGraph && ST.graph) { ST.needGraph = false; mountGraph(); }
      }
    });
  }
  function statusHtml() {
    const st = ST.state || {};
    return '<div class="card pad" style="margin:0 0 12px"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'
      + '<b style="font-size:var(--fs-h)">生效图</b><span class="tag ' + (st.kind === 'effective' ? 'green' : 'amber') + '">' + esc(st.kind === 'effective' ? '派生 + 策展' : '仅派生') + '</span>'
      + '<span class="rs">构建于 ' + esc(st.generatedAt || '—') + '</span>'
      + '<span class="tag b">ops ' + ((st.overlay || {}).ops || 0) + '</span>'
      + '<span class="tag ' + ((st.conflicts || []).length ? 'red' : 'green') + '">冲突 ' + (st.conflicts || []).length + '</span>'
      + '<span class="tag ' + ((st.violations || []).length ? 'amber' : 'green') + '">违例 ' + (st.violations || []).length + '</span>'
      + (ST.timeline ? '<span class="tag b">近 ' + (ST.timeline.windowDays || 90) + ' 天事件 ' + ST.timeline.total + '</span>' : '')
      + (ST.msg ? '<span class="pf-note">' + esc(ST.msg) + '</span>' : '')
      + '</div></div>';
  }
  function renderStatus() { const el = document.getElementById('ontStatus'); if (el) el.innerHTML = statusHtml(); }

  /* ---------------- 分区零：今日（待办 / @我 / 日程 / 同事） ---------------- */
  const pad2 = n => (n < 10 ? '0' : '') + n;
  /* 快照里的 ISO(UTC) 时间要按本地时区显示，直接切字符串会差 8 小时 */
  function fmtAt(ms, withTime) {
    const m = Number(ms);
    if (!Number.isFinite(m) || m <= 0) return '—';
    const d = new Date(m);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + (withTime ? ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : '');
  }
  function itemRow(opts) {
    return '<div class="rs" style="display:flex;gap:6px;align-items:center;padding:4px 0;border-top:1px solid var(--line-2);min-width:0">'
      + '<span class="mono" style="color:' + (opts.alert ? '#e11d48' : 'var(--ink-4)') + ';flex:none">' + esc(opts.lead || '') + '</span>'
      + '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(dn(opts.text || '')) + '</span>'
      + (opts.tag ? '<span class="tag b" style="flex:none">' + esc(dn(opts.tag)) + '</span>' : '')
      + (opts.uid ? '<button class="btn sm" type="button" data-go="' + esc(opts.uid) + '">实体</button>' : '')
      + (opts.doneUid ? '<button class="btn sm" type="button" data-done="' + esc(opts.doneUid) + '">完成</button>' : '')
      + '</div>';
  }
  function subhead(txt) { return '<div class="rs" style="margin-top:8px;color:var(--ink-3);font-weight:650">' + esc(txt) + '</div>'; }
  function renderToday() {
    const el = document.getElementById('ontToday');
    if (!el) return;
    if (!ST.graph || !GM || !GM.todayView) { el.innerHTML = '<div class="card pad dim" style="margin:0">生效图未就绪。</div>'; return; }
    const v = GM.todayView(ST.graph, ST.timeline);
    if (!v.ok) { el.innerHTML = '<div class="card pad dim" style="margin:0">生效图缺「我」，无法生成今日视图。</div>'; return; }
    const card = function (title, n, body, note) {
      return '<div class="card pad" style="margin:0"><h4>' + title + '<span class="h4n">' + n + '</span></h4>'
        + (note ? '<div class="rs" style="color:var(--ink-4)">' + esc(note) + '</div>' : '')
        + (body || '<div class="rs">无</div>') + '</div>';
    };
    const t = v.tasks;
    const taskRows = function (rows) { return rows.map(function (r) {
      return itemRow({
        lead: r.ms ? fmtAt(r.ms) : '—', alert: r.overdue, text: r.title,
        tag: (r.custs && r.custs[0]) || (r.groups && r.groups[0]) || '', uid: r.uid, doneUid: r.uid
      });
    }).join(''); };
    let taskBody = '';
    if (t.overdue.length) taskBody += subhead('逾期 ' + t.overdue.length) + taskRows(t.overdue.slice(0, 8));
    if (t.today.length) taskBody += subhead('今日到期 ' + t.today.length) + taskRows(t.today.slice(0, 8));
    if (t.soon.length) taskBody += subhead('未来 3 天 ' + t.soon.length) + taskRows(t.soon.slice(0, 8));
    if (t.undated.length) taskBody += subhead('待安排 ' + t.undated.length) + taskRows(t.undated);
    const awBody = v.awaiting.map(function (a) {
      return itemRow({ lead: a.count + ' 条', alert: a.count > 0, text: a.name, tag: a.custs[0] || '待确认客户', uid: a.uid });
    }).join('');
    const mtBody = v.meetings.map(function (m) {
      return itemRow({ lead: fmtAt(m.atMs, true), text: m.title, tag: m.subjects.join('/'), uid: '' });
    }).join('');
    const colBody = v.colleagues.map(function (c) {
      return itemRow({ lead: c.count + ' 条', text: c.name, tag: (c.topics || []).join('/') || fmtAt(Date.parse(String(c.lastAt).replace(' ', 'T'))), uid: c.uid });
    }).join('');
    const stat = '未闭环待办 ' + t.open + ' · 逾期 ' + t.overdue.length + ' · @我 ' + v.awaiting.length + ' 群 · 同事 ' + v.colleagues.length + ' 人'
      + (ST.timeline ? '' : ' · 时间线未物化（今日缺日程/同事）');
    el.innerHTML = '<div class="card pad" style="margin:0 0 12px"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'
      + '<b style="font-size:var(--fs-h)">今日</b><span class="rs">' + esc(stat) + '</span></div></div>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">'
      + card('待办', t.open, taskBody, '未完成 = todo/doing；无截止的 @我 归「@我未回」卡片')
      + card('@我未回', v.awaiting.length, awBody, '客户群优先，未绑定客户的群标「待确认客户」')
      + card('近期日程', v.meetings.length, mtBody, '未来 3 天（来自统一时间线）')
      + card('同事交流（7 天）', v.colleagues.length, colBody, '近 7 天有往来的同事 · 消息量为会话累计，不存正文')
      + '</div>';
  }

  /* ---------------- 分区一：关系图谱 ---------------- */
  function graphShell() {
    return '<div class="card pad" style="margin:0 0 12px;display:flex;flex-direction:row;gap:8px;align-items:center;flex-wrap:wrap;flex:none" id="ontGraphControls"></div>'
      + '<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,360px);gap:12px;align-items:start">'
      + '<div id="ontGraphMount" style="min-width:0"></div>'
      + '<div id="ontGraphSide" style="min-width:0"></div>'
      + '</div>';
  }
  function renderGraphControls() {
    const el = document.getElementById('ontGraphControls');
    if (!el) return;
    el.innerHTML = '<b style="font-size:var(--fs-h)">关系图谱</b>'
      + '<span class="ti" tabindex="0" aria-label="关系图谱说明" data-tip-html="#tip-ont-graph"></span>'
      + '<div id="tip-ont-graph" hidden>统一关系图谱：微信 + 钉钉两个旧图谱已合并于此，节点与关系一律来自本体生效图（不做名称拼接）。「我」居中：客户（按项目额着色分档）、负责人、协作人，群层可切钉钉/微信/仅客户绑定/全部——群为圆角方块，绑定客户的群实心、未绑定虚边弱化；群→客户的绑定边来自 bindsCustomer（confirmed 人工 / aligned 精确 / inferred 唯一推断），悬停看绑定客户与群内未闭环待办。上限截断时客户绑定群优先（其次 @我待回、近窗活跃）。布局可切力导星图（拖拽回稳）或环形（确定性、稳定可读）。点任意节点在右栏看<b>实体 360</b>（KPI · 关系分组 · 行为留痕），可继续跳实体管理做策展。</div>'
      + '<span class="rs" style="margin-left:10px">布局</span>'
      + '<button type="button" class="rchip' + (ST.layout === 'force' ? ' on' : '') + '" data-og-layout="force">力导星图</button>'
      + '<button type="button" class="rchip' + (ST.layout === 'radial' ? ' on' : '') + '" data-og-layout="radial">环形</button>'
      + '<span class="rs" style="margin-left:8px">群层</span>'
      + '<select id="ontGroupMode" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:3px 8px">'
      + [['none', '隐藏'], ['bound', '仅客户绑定'], ['dingtalk', '钉钉群'], ['wechat', '微信群'], ['all', '全部']].map(x =>
          '<option value="' + x[0] + '"' + (ST.groupMode === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('')
      + '</select>'
      + '<span class="rs">上限</span>'
      + '<select id="ontGroupCap" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:3px 8px">'
      + [15, 30, 60, 100].map(x => '<option value="' + x + '"' + (ST.groupCap === x ? ' selected' : '') + '>' + x + '</option>').join('')
      + '</select>'
      + '<span class="rs" style="margin-left:auto">点节点看实体 360 →</span>';
  }
  function mountGraph() {
    const el = document.getElementById('ontGraphMount');
    if (!el || !ST.graph || !window.OW_ONGRAPH || !GM) return;
    renderGraphControls();
    const v = GM.starView(ST.graph, { groups: ST.groupMode, groupCap: ST.groupCap });
    if (!v.ok) {
      el.innerHTML = '<div class="card pad dim">生效图缺「我」（person:me），无法画关系图谱。</div>';
      renderSide();
      return;
    }
    const radial = ST.layout === 'radial';
    const kinds = {};
    v.nodes.forEach(n => { kinds[n.kind] = true; });
    const ringOrder = [{ kind: 'col', frac: 0.35 }, { kind: 'be', frac: 0.5 }, { kind: 'cust', frac: 0.72 }, { kind: 'group', frac: 0.95 }];
    const sub = v.stats.cust + ' 家客户 · 项目额 ' + fmtWan(v.stats.pipelineWan) + ' · 协作人 ' + v.stats.col
      + (v.stats.groups ? ' · 群 ' + v.stats.groups + '（' + (v.stats.bound ? '绑定客户 ' + v.stats.bound : '未绑定') + (v.stats.awaiting ? ' · @我待回 ' + v.stats.awaiting : '') + '）' : '')
      + (v.stats.unresolved ? ' · 触达待确认 ' + v.stats.unresolved : '');
    window.OW_ONGRAPH.mount(el, {
      layout: ST.layout,
      view: { nodes: v.nodes, links: v.links },
      centerId: 'me',
      rings: radial ? ringOrder.filter(r => kinds[r.kind]) : undefined,
      ringFrac: { col: 0.42, be: 0.6, direct: 0.74, cust: 0.86 },
      linkLen: { own: 86, col: 96, lead: 120, direct: 150, grp: 150, gcust: 120 },
      toolbar: '<span class="rt-title">' + esc(v.stats.cust ? '关系全景' : '关系图谱') + '</span><span class="rt-sub">' + esc(sub) + '</span>',
      tipHtml: function (n) {
        if (n.kind === 'cust')
          return '<div class="tp-h">' + esc(dn(n.fullName || n.name)) + '<span class="tag" style="background:' + n.color + ';color:#fff">' + esc(n.bucketLabel) + '</span></div>'
            + '<div class="tp-d">项目额 <b>¥' + fmtWan(n.wan) + '</b> · ' + n.projects + ' 个项目 · ' + esc(n.stageName || '')
            + ((n.bes || []).length ? '<br>负责人：' + esc(n.bes.map(dn).join('、')) : '') + (n.touched ? '<br>触达 ' + n.touched + ' 次' : '') + '</div>';
        if (n.kind === 'be')
          return '<div class="tp-h">' + esc(dn(n.name)) + '<span class="tag" style="background:' + n.color + ';color:#fff">负责人</span></div>'
            + '<div class="tp-d">关联 <b>' + n.custs + '</b> 家客户 · 项目额 <b>¥' + fmtWan(n.wan) + '</b></div>';
        if (n.kind === 'group') {
          const d = n.data || {};
          const cust = (d.custs || []).length ? d.custs.map(dn).join('/') : ((d.custKeys || []).length ? d.custKeys.map(dn).join('/') + '（待确认）' : '待确认');
          return '<div class="tp-h">' + esc(dn(n.name)) + '<span class="tag" style="background:' + n.color + ';color:#fff">' + (d.platform === 'wechat' ? '微信群' : '钉钉群') + '</span></div>'
            + '<div class="tp-d">' + (d.awaiting ? '<b>@我待回 ' + d.awaiting + '</b> · ' : '')
            + (d.msgCount7 ? '近窗 ' + d.msgCount7 + ' 条 · ' : '') + (d.memberCount ? d.memberCount + ' 人' : '')
            + '<br>客户：' + esc(cust) + (d.openTasks ? '<br>未闭环待办 <b>' + d.openTasks + '</b>' : '') + '</div>';
        }
        if (n.kind === 'col')
          return '<div class="tp-h">' + esc(dn(n.name)) + (n.nick ? ' <i style="font-style:normal;color:var(--ink-4)">' + esc(dn(n.nick)) + '</i>' : '')
            + (n.met ? '<span class="tag green">已对接</span>' : '') + '</div>'
            + '<div class="tp-d">' + (n.roles || []).map(r => '<span class="tag blue">' + esc(r) + '</span>').join('') + (n.domain ? '<br>' + esc(n.domain) : '') + '</div>';
        return '<div class="tp-h">' + esc(dn(n.name || n.id)) + '</div>';
      },
      onNodeClick: function (n) { if (n.oid) { ST.selOid = n.oid; renderSide(); } },
      filters: [
        { id: 'cust', label: '客户', count: v.stats.cust, enabled: true, match: n => n.kind === 'cust' || n.kind === 'be' },
        { id: 'col', label: '协作人', count: v.stats.col, enabled: true, match: n => n.kind === 'col' },
        { id: 'grp', label: '群', count: v.stats.groups, enabled: ST.groupMode !== 'none', match: n => n.kind === 'group' }
      ],
      legend: v.buckets.map(x => '<span class="lg"><i style="background:' + x.color + '"></i>' + esc(x.label) + '</span>').join('')
        + '<span class="lg"><i style="background:#0f766e"></i>负责人</span>'
        + '<span class="lg"><i style="background:#334155"></i>协作人·已对接</span>'
        + '<span class="lg"><i style="background:#b6c2d4"></i>协作人</span>'
        + (v.stats.groups ? '<span class="lg"><i style="background:#2563eb;border-radius:3px"></i>钉钉群</span><span class="lg"><i style="background:#0f9d58;border-radius:3px"></i>微信群</span>'
          + '<span class="lg"><i style="background:transparent;box-shadow:0 0 0 1.5px #ffd9b3"></i>@我待回</span>' : '')
        + '<span class="lg"><i style="background:transparent;box-shadow:0 0 0 1.5px var(--green)"></i>近期触达</span>'
    });
    renderSide();
  }

  /* 实体 360 右栏 */
  function renderSide() {
    const el = document.getElementById('ontGraphSide');
    if (!el) return;
    if (!ST.selOid) {
      el.innerHTML = '<div class="card pad" style="margin:0"><h4>实体 360<span class="h4n">未选择</span></h4>'
        + '<div class="rs">在图谱中点任意节点：这里聚合它的 KPI、关系分组（按链接类型）与行为留痕，并可跳实体管理策展。</div>'
        + '<div class="rs" style="margin-top:8px">类型清单：' + Object.keys(SCHEMA.objectTypes).map(t => '<span class="tag b" style="margin:2px 4px 2px 0">' + esc(typeLabel(t)) + '</span>').join('') + '</div></div>';
      return;
    }
    const d = GM.entity360(ST.graph, ST.selOid);
    if (!d) { el.innerHTML = '<div class="card pad" style="margin:0"><div class="rs">实体不在生效图：' + esc(ST.selOid) + '</div></div>'; return; }
    const typeTagCls = { customer: 'b', group: 'green', person: 'blue', opportunity: 'purple', org: 'amber' };
    const kpiHtml = d.kpi.map(k =>
      '<div style="padding:6px 8px;background:var(--line-2);border-radius:8px"><div class="rs" style="color:var(--ink-4)">' + esc(k.label) + '</div>'
      + '<b style="font-size:var(--fs-sub);word-break:break-all">' + esc(String(k.value)) + '</b></div>').join('');
    const bcache = {};
    const selfName = d.name;
    const linksHtml = Object.keys(d.links).map(function (t) {
      const rows = d.links[t].slice(0, 12).map(function (x) {
        const b = briefOf(x.id, bcache);
        const parts = partsOf(b, selfName);
        return '<div class="rs" data-side-oid="' + esc(x.id) + '" title="查看 ' + esc(dn(x.name)) + ' 的实体 360" style="cursor:pointer;border-radius:6px;padding:2px 2px">'
          + '<div style="display:flex;gap:6px;align-items:center;min-width:0">'
          + (x.dir === 'out' ? '→' : '←') + ' <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(dn(x.name)) + '</span>'
          + (b ? '<span class="tag b">' + esc(typeLabel(b.type)) + '</span>' : '')
          + (x.basis ? '<span class="tag tbd">' + esc((SCHEMA.basis[x.basis] || {}).label || x.basis) + '</span>' : '')
          + (x.count ? '<span class="rs mono">×' + x.count + '</span>' : '')
          + (x.msg ? '<span class="rs mono">' + x.msg + ' 条</span>' : '') + '</div>'
          + (parts.length ? '<div style="color:var(--ink-4);margin:1px 0 2px 14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(parts.join(' · ')) + '</div>' : '')
          + '</div>';
      }).join('');
      const more = d.links[t].length > 12 ? '<div class="rs" style="color:var(--ink-4)">…共 ' + d.links[t].length + ' 条</div>' : '';
      return '<div style="margin-top:8px"><b class="rs" style="color:var(--ink-3)">' + esc((SCHEMA.linkTypes[t] || {}).label || t)
        + ' <span class="mono">' + d.links[t].length + '</span></b><div style="display:grid;gap:2px;margin-top:3px">' + rows + more + '</div></div>';
    }).join('');
    const EVT = { touch: '触达', atme: '@我', meeting: '日程', report: '日志', crs: '报备' };
    const evHtml = (d.events || []).slice(0, 8).map(ev =>
      '<div class="rs"><span class="mono">' + esc(String(ev.at || '').slice(0, 16)) + '</span> · <b>' + esc(EVT[ev.type] || ev.type) + '</b>'
      + (ev.count ? ' ×' + ev.count : '') + (ev.sender ? ' · ' + esc(ev.sender) : '') + (ev.title ? ' · ' + esc(ev.title) : '') + '</div>').join('');
    el.innerHTML = '<div class="card pad" style="margin:0">'
      + '<div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap"><b style="font-size:var(--fs-h)">' + esc(dn(d.name)) + '</b>'
      + '<span class="tag ' + (typeTagCls[d.type] || 'b') + '">' + esc(typeLabel(d.type)) + '</span>'
      + (d.manual ? '<span class="tag purple">手工</span>' : '') + (d.curated ? '<span class="tag blue">已整理</span>' : '') + '</div>'
      + (d.uid ? '<div class="rs mono" style="margin-top:2px">' + esc(d.uid) + (d.platform ? ' · ' + esc(d.platform) : '') + '</div>' : '')
      + '<div style="margin-top:8px;display:flex;gap:6px"><button class="btn sm" type="button" data-a="selEntity">实体管理中策展 →</button></div>'
      + (d.kpi.length ? '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:10px">' + kpiHtml + '</div>' : '')
      + (linksHtml ? '<h4 style="margin:12px 0 0;font-size:var(--fs-body)">关系</h4>' + linksHtml : '')
      + '<h4 style="margin:12px 0 0;font-size:var(--fs-body)">行为留痕（' + (d.events || []).length + '）</h4>'
      + '<div style="display:grid;gap:2px;margin-top:3px">' + (evHtml || '<div class="rs">无（行为来自 worklog / 钉钉 / CRS 数据）</div>') + '</div>'
      + (d.sources && d.sources.length ? '<div class="rs" style="margin-top:10px">来源：' + esc(d.sources.join(' / ')) + '</div>' : '')
      + '</div>';
  }

  /* ---------------- 分区二：实体管理 ---------------- */
  function typeChips() {
    const counts = {};
    ((ST.graph && ST.graph.objects) || []).forEach(o => { counts[o.type] = (counts[o.type] || 0) + 1; });
    return Object.keys(SCHEMA.objectTypes).concat(Object.keys(counts).filter(k => !SCHEMA.objectTypes[k])).map(function (t) {
      const on = ST.type === t;
      return '<button type="button" class="rchip' + (on ? ' on' : '') + '" data-type="' + esc(t) + '">' + esc(typeLabel(t)) + ' ' + (counts[t] || 0) + '</button>';
    }).join('');
  }
  function filtered() {
    const q = ST.q.trim().toLowerCase();
    return ((ST.graph && ST.graph.objects) || []).filter(function (o) {
      if (ST.type && o.type !== ST.type) return false;
      if (ST.onlyCurated && !o.curated && !o.manual) return false;
      if (!q) return true;
      const hay = [o.name, o.nick, o.uid, o.org, o.platform, (o.aliases || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function listHtml() {
    const rows = filtered();
    const shown = rows.slice(0, ST.limit);
    return '<div class="card pad" style="margin:0"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">'
      + '<input id="ontQ" value="' + esc(ST.q) + '" placeholder="搜名称 / 别名 / uid / 机构…" style="flex:1;min-width:200px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:6px 10px"/>'
      + '<label class="st-sw"><input type="checkbox" id="ontCur"' + (ST.onlyCurated ? ' checked' : '') + '/>仅人工整理</label>'
      + '<button class="btn sm primary" type="button" data-a="create">新建实体</button>'
      + '</div><div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">' + typeChips() + '</div>'
      + '<div class="ctbl-wrap" style="max-height:52vh;margin-top:10px"><table class="st-users"><tbody>'
      + (shown.map(function (o) {
        return '<tr data-uid="' + esc(o.uid || '') + '" style="cursor:pointer' + (ST.sel === o.uid ? ';background:var(--brand-soft)' : '') + '">'
          + '<td><b>' + esc(o.name || o.title || o.id) + '</b>' + (o.nick ? ' <span class="rs">' + esc(o.nick) + '</span>' : '')
          + (o.manual ? ' <span class="tag purple">手工</span>' : '') + (o.curated ? ' <span class="tag blue">已整理</span>' : '') + '</td>'
          + '<td><span class="tag b">' + esc(typeLabel(o.type)) + '</span></td>'
          + '<td class="rs mono">' + esc(o.uid || '') + '</td>'
          + '<td class="rs">' + esc(o.platform || o.org || '') + '</td></tr>';
      }).join('') || '<tr><td class="rs">无匹配实体</td></tr>')
      + '</tbody></table></div>'
      + (rows.length > shown.length ? '<div class="rs" style="margin-top:6px">显示 ' + shown.length + ' / ' + rows.length + ' · <button class="btn sm" type="button" data-a="more">再加载 200</button></div>' : '')
      + '</div>';
  }
  function propForm(o) {
    const props = ((SCHEMA.objectTypes[o.type] || {}).properties || []);
    return '<div style="display:grid;gap:6px;margin-top:8px">' + props.map(function (p) {
      return '<label class="rs" style="display:flex;gap:8px;align-items:center"><span style="width:88px;color:var(--ink-3)">' + esc(p.label) + '</span>'
        + '<input data-prop="' + esc(p.key) + '" value="' + esc(o[p.key] == null ? '' : o[p.key]) + '" style="flex:1;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:4px 8px"/></label>';
    }).join('') + '<div><button class="btn sm" type="button" data-a="setprop">保存属性（entity.setProp）</button></div></div>';
  }
  function drawerHtml() {
    if (!ST.sel) return '<div class="card pad" style="margin:0"><div class="rs">左侧选择实体查看属性 / 关系 / 行为留痕与策展动作。</div></div>';
    const m = byUid();
    const o = m[ST.sel];
    if (!o) return '<div class="card pad" style="margin:0"><div class="rs">uid 不在生效图：' + esc(ST.sel) + '</div></div>';
    const links = ((ST.graph && ST.graph.links) || []).filter(l => l.from === o.id || l.to === o.id);
    const briefCache = {};
    const selfName = o.name || o.title || o.id;
    const ops = ((ST.state && ST.state.overlay.opsList) || []).filter(function (op) {
      return [op.uid, op.fromUid, op.toUid].indexOf(ST.sel) >= 0 || (op.absorbedKeys || []).indexOf(o.id) >= 0;
    });
    const mergeOps = ops.filter(op => op.op === 'entity.merge' && op.uid === ST.sel);
    const audit = ((ST.state && ST.state.audit) || []).filter(function (a) {
      const p = a.payload || {};
      return [p.uid, p.fromUid, p.toUid].indexOf(ST.sel) >= 0;
    });
    const typeOpts = Object.keys(SCHEMA.objectTypes).map(function (t) { return '<option value="' + t + '"' + (t === o.type ? ' selected' : '') + '>' + esc(typeLabel(t)) + '</option>'; }).join('');
    return '<div class="card pad" style="margin:0">'
      + '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b style="font-size:var(--fs-h)">' + esc(o.name || o.title || o.id) + '</b>'
      + '<span class="tag b">' + esc(typeLabel(o.type)) + '</span>'
      + (o.manual ? '<span class="tag purple">手工实体</span>' : '') + (o.curated ? '<span class="tag blue">已整理</span>' : '')
      + '<span class="rs mono">' + esc(o.uid) + '</span></div>'
      + '<div class="rs" style="margin-top:4px">来源：' + esc((o.sources || []).join(' / ') || '—') + (o.platform ? ' · 平台 ' + esc(o.platform) : '') + '</div>'
      + '<div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">'
      + '<button class="btn sm" type="button" data-a="rename">重命名</button>'
      + '<select id="ontRetag" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:4px 8px">' + typeOpts + '</select>'
      + '<button class="btn sm" type="button" data-a="retag">改类型</button>'
      + '<button class="btn sm" type="button" data-a="merge">合并到…</button>'
      + (mergeOps.length ? '<button class="btn sm" type="button" data-a="split">拆分…</button>' : '')
      + '<button class="btn sm danger" type="button" data-a="archive">归档</button>'
      + '</div>'
      + '<h4 style="margin:12px 0 4px;font-size:var(--fs-body)">属性</h4>' + propForm(o)
      + '<h4 style="margin:12px 0 4px;font-size:var(--fs-body)">关系（' + links.length + '）</h4>'
      + '<div style="display:grid;gap:2px">' + (links.slice(0, 40).map(function (l) {
        const other = l.from === o.id ? l.to : l.from;
        const b = briefOf(other, briefCache);
        const parts = partsOf(b, selfName);
        const rel = byId(other);
        return '<div' + (rel && rel.uid ? ' data-seluid="' + esc(rel.uid) + '" title="查看该实体详情"' : '') + ' class="rs" style="padding:2px 0;border-bottom:1px dashed var(--line-2)' + (rel && rel.uid ? ';cursor:pointer' : '') + '">'
          + '<div style="display:flex;gap:6px;align-items:center;min-width:0;flex-wrap:wrap">'
          + (l.from === o.id ? '→' : '←') + ' <b>' + esc((SCHEMA.linkTypes[l.type] || {}).label || l.type) + '</b> '
          + '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(otherName(l, o.id)) + '</span>'
          + (b ? '<span class="tag b">' + esc(typeLabel(b.type)) + '</span>' : '')
          + ' <span class="tag tbd">' + esc((SCHEMA.basis[l.basis] || {}).label || l.basis || '') + '</span>'
          + '<button class="btn sm" type="button" data-retract="' + esc(l.type) + '|' + esc(l.from) + '|' + esc(l.to) + '">撤销</button></div>'
          + (parts.length ? '<div style="color:var(--ink-4);margin-left:12px">' + esc(parts.join(' · ')) + '</div>' : '')
          + '</div>';
      }).join('') || '<div class="rs">无</div>') + '</div>'
      + '<div style="margin-top:8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">'
      + '<select id="ontLinkType" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:4px 8px">'
      + Object.keys(SCHEMA.linkTypes).map(function (t) { return '<option value="' + t + '">' + esc(SCHEMA.linkTypes[t].label || t) + '（' + SCHEMA.linkTypes[t].from + '→' + SCHEMA.linkTypes[t].to + '）</option>'; }).join('')
      + '</select><button class="btn sm" type="button" data-a="assert">新建链接（选目标）</button></div>'
      + (ST.picker ? pickerHtml() : '')
      + '<h4 style="margin:12px 0 4px;font-size:var(--fs-body)">行为留痕（' + ((o.events || []).length) + '）</h4>'
      + '<div class="rs" style="display:grid;gap:3px;max-height:160px;overflow:auto">' + ((o.events || []).slice(0, 20).map(function (ev) {
        const T = { touch: '触达', atme: '@我', meeting: '日程', report: '日志', crs: '报备' };
        return '<div><span class="mono">' + esc(String(ev.at || '').slice(0, 16)) + '</span> · <b>' + esc(T[ev.type] || ev.type) + '</b>'
          + (ev.count ? ' ×' + ev.count : '') + (ev.sender ? ' · ' + esc(ev.sender) : '') + (ev.title ? ' · ' + esc(ev.title) : '') + (ev.model ? ' · ' + esc(ev.model) : '') + '</div>';
      }).join('') || '<div>无（行为来自 worklog / 钉钉 / CRS 数据）</div>') + '</div>'
      + '<h4 style="margin:12px 0 4px;font-size:var(--fs-body)">策展操作历史（' + ops.length + '）</h4>'
      + '<div class="rs" style="display:grid;gap:3px;max-height:140px;overflow:auto">' + (ops.slice(0, 30).map(function (op) {
        return '<div><span class="mono">' + esc(op.at || '') + '</span> · ' + esc(op.op) + ' · by ' + esc(op.by || '') + (op.absorbedNames && op.absorbedNames.length ? ' · 吸收 ' + esc(op.absorbedNames.join('、')) : '') + '</div>';
      }).join('') || '<div>无</div>') + '</div>'
      + '<h4 style="margin:12px 0 4px;font-size:var(--fs-body)">审计（' + audit.length + '）</h4>'
      + '<div class="rs" style="display:grid;gap:3px;max-height:140px;overflow:auto">' + (audit.slice(0, 30).map(function (a) {
        return '<div><span class="mono">' + esc(a.at || '') + '</span> · ' + esc(a.action) + ' · ' + esc(a.by || '') + ' · ' + esc(a.result || '') + '</div>';
      }).join('') || '<div>无</div>') + '</div>'
      + '</div>';
  }
  function pickerHtml() {
    const q = (ST.picker.q || '').trim().toLowerCase();
    const hits = q ? ((ST.graph && ST.graph.objects) || []).filter(function (o) {
      return o.uid !== ST.sel && ([o.name, o.uid, o.org].join(' ').toLowerCase().indexOf(q) >= 0);
    }).slice(0, 30) : [];
    return '<div class="card pad" style="margin-top:10px;border-color:var(--brand)"><b>' + esc(ST.picker.mode === 'merge' ? '合并目标' : '链接目标') + '</b>'
      + '<input id="ontPickQ" value="' + esc(ST.picker.q || '') + '" placeholder="输入名称搜索…" style="width:100%;margin-top:6px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 9px"/>'
      + '<div style="display:grid;gap:3px;margin-top:6px;max-height:180px;overflow:auto">' + (hits.map(function (o) {
        return '<button class="btn sm" type="button" data-pick="' + esc(o.uid) + '" style="justify-content:flex-start">' + esc(o.name || o.title || o.id) + ' <span class="rs mono">' + esc(o.uid) + '</span></button>';
      }).join('') || '<div class="rs">输入关键词搜索目标实体</div>') + '</div>'
      + '<button class="btn sm" type="button" data-a="pickcancel">取消</button></div>';
  }
  function renderEntities() {
    const el = document.getElementById('ontEntities');
    if (!el) return;
    el.innerHTML = '<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,420px);gap:12px;align-items:start">'
      + listHtml() + drawerHtml() + '</div>';
  }

  /* ---------------- 分区三：治理 ---------------- */
  function panelsHtml() {
    const st = ST.state || {};
    const card = function (t, n, body) {
      return '<div class="card pad" style="margin:0"><h4>' + t + '<span class="h4n">' + n + '</span></h4>' + body + '</div>';
    };
    const vio = (st.violations || []).slice(0, 30).map(function (v) {
      return '<div class="rs" style="color:#b45309">[' + esc(v.rule) + '] ' + esc(v.id) + ' · ' + esc(v.note) + '</div>';
    }).join('') || '<div class="rs">无违例</div>';
    const con = (st.conflicts || []).slice(0, 30).map(function (c) {
      return '<div class="rs" style="color:#e11d48">[' + esc(c.op) + '] uid ' + esc(c.uid || '') + ' · ' + esc(c.note) + '</div>';
    }).join('') || '<div class="rs">无冲突</div>';
    const aud = (st.audit || []).slice(0, 20).map(function (a) {
      return '<div class="rs"><span class="mono">' + esc(a.at || '') + '</span> · ' + esc(a.action) + ' · ' + esc(a.by || '') + (a.key ? ' · key ' + esc(a.key) : '') + '</div>';
    }).join('') || '<div class="rs">尚无动作</div>';
    const sch = st.schema || {};
    const personal = (sch.objectTypes || []).filter(function (x) { return x.personal; }).map(function (x) { return '<span class="tag purple" style="margin:0 4px 4px 0">' + esc(x.id) + ' ' + esc(x.label) + '</span>'; }).join('')
      + (sch.constraints || []).filter(function (c) { return c.personal; }).map(function (c) { return '<span class="tag amber" style="margin:0 4px 4px 0">约束 ' + esc(c.id) + '</span>'; }).join('');
    return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-top:12px">'
      + card('约束违例', (st.violations || []).length, '<div style="display:grid;gap:3px;max-height:160px;overflow:auto">' + vio + '</div>')
      + card('overlay 冲突', (st.conflicts || []).length, '<div style="display:grid;gap:3px;max-height:160px;overflow:auto">' + con + '</div>')
      + card('审计（尾 20）', (st.audit || []).length, '<div style="display:grid;gap:3px;max-height:160px;overflow:auto">' + aud + '</div>')
      + card('个人 schema 扩展', ((sch.objectTypes || []).filter(function (x) { return x.personal; }).length + (sch.constraints || []).filter(function (c) { return c.personal; }).length),
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><input id="ontNewType" placeholder="新类型 id（小写）" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:4px 8px"/>'
        + '<input id="ontNewTypeLabel" placeholder="显示名" style="width:90px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:4px 8px"/>'
        + '<button class="btn sm" type="button" data-a="addtype">schema.addType</button></div>'
        + '<div>' + (personal || '<span class="rs">无个人扩展（共享词汇见 assets/models/ontology-schema.js）</span>') + '</div>')
      + '</div>';
  }
  function createFormHtml() {
    return '<div class="card pad" style="margin:0 0 12px;border-color:var(--brand)"><b>新建实体（entity.create）</b>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">'
      + '<select id="ontNewObjType" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px">'
      + Object.keys(SCHEMA.objectTypes).map(function (t) { return '<option value="' + t + '">' + esc(typeLabel(t)) + '</option>'; }).join('')
      + '</select>'
      + '<input id="ontNewName" placeholder="名称（必填）" style="width:180px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 9px"/>'
      + '<input id="ontNewOrg" placeholder="机构（可选）" style="width:140px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 9px"/>'
      + '<button class="btn sm primary" type="button" data-a="docreate">创建</button>'
      + '<button class="btn sm" type="button" data-a="createcancel">取消</button></div></div>';
  }
  function renderGov() {
    const el = document.getElementById('ontGov');
    if (!el) return;
    el.innerHTML = (ST.creating ? createFormHtml() : '') + panelsHtml();
  }

  /* ---------------- 事件 ---------------- */
  function wire() {
    ROOT.addEventListener('click', async function (e) {
      const row = e.target.closest('tr[data-uid]');
      const t = e.target.closest('button');
      if (row && !t) { ST.sel = row.dataset.uid || null; renderEntities(); return; }
      /* 实体 360 的关系行可点：沿关系跳到对端实体（客户 ↔ 群 ↔ 人 ↔ 待办） */
      const side = e.target.closest('[data-side-oid]');
      if (side) { ST.selOid = side.dataset.sideOid; renderSide(); return; }
      /* 实体管理详情的关系行：切到对端实体的详情 */
      const relRow = e.target.closest('[data-seluid]');
      if (relRow && !t) { ST.sel = relRow.dataset.seluid; renderEntities(); return; }
      if (!t) return;
      const a = t.dataset.a;
      if (t.dataset.go) {
        const o = byUid()[t.dataset.go];
        if (o) {
          ST.selOid = o.id;
          if (TABS) TABS.set('graph');
          if (ST.needGraph) ST.needGraph = false;
          mountGraph();
          renderSide();
        }
        return;
      }
      if (t.dataset.done) {
        const ok = await OWGlass.confirm({ title: '标记待办为已完成？', message: '该实体状态将变更为 done。', okText: '标记完成' });
        if (ok) act('entity.setProp', { uid: t.dataset.done, props: { status: 'done' } }, '待办完成');
        return;
      }
      if (t.dataset.ogLayout) {
        ST.layout = t.dataset.ogLayout;
        renderGraphControls();
        mountGraph();
        return;
      }
      if (t.dataset.type !== undefined) { ST.type = ST.type === t.dataset.type ? null : t.dataset.type; renderEntities(); return; }
      if (t.dataset.retract) {
        const parts = t.dataset.retract.split('|');
        const ok = await OWGlass.confirm({
          title: '撤销该链接？',
          message: '将执行 link.retract，撤销后关系从生效图移除。',
          okText: '撤销',
          tone: 'danger'
        });
        if (ok) act('link.retract', { fromUid: idToUid(parts[1]), toUid: idToUid(parts[2]), type: parts[0] });
        return;
      }
      if (t.dataset.pick) {
        const uid = t.dataset.pick;
        if (ST.picker && ST.picker.mode === 'merge') {
          const ok = await OWGlass.confirm({
            title: '确认合并实体？',
            message: '当前实体将被并入所选目标；其源键重指目标 uid（可经 split 还原）。',
            okText: '合并',
            tone: 'danger'
          });
          if (ok) act('entity.merge', { uid: uid, fromUid: ST.sel });
          ST.picker = null; renderEntities(); return;
        }
        if (ST.picker) { act('link.assert', { fromUid: ST.sel, toUid: uid, type: ST.picker.linkType }); ST.picker = null; }
        return;
      }
      if (a === 'selEntity') {
        const o = ((ST.graph && ST.graph.objects) || []).filter(x => x.id === ST.selOid)[0];
        if (o && o.uid) { ST.sel = o.uid; TABS && TABS.set('entities'); }
        return;
      }
      if (a === 'more') { ST.limit += 200; renderEntities(); return; }
      if (a === 'create') { ST.creating = true; renderGov(); TABS && TABS.set('gov'); return; }
      if (a === 'createcancel') { ST.creating = false; renderGov(); return; }
      if (a === 'docreate') {
        const type = document.getElementById('ontNewObjType').value;
        const name = document.getElementById('ontNewName').value.trim();
        const org = document.getElementById('ontNewOrg').value.trim();
        if (!name) { ST.msg = '名称必填'; renderStatus(); return; }
        ST.creating = false;
        act('entity.create', { type: type, props: Object.assign({ name: name }, org ? { org: org } : {}) }, '新建实体');
        return;
      }
      if (a === 'rename') {
        const v = await OWGlass.prompt({ title: '重命名实体', label: '新名称', value: '', okText: '重命名' });
        if (v && v.trim()) act('entity.rename', { uid: ST.sel, name: v.trim() }, '重命名');
        return;
      }
      if (a === 'retag') { act('entity.retag', { uid: ST.sel, type: document.getElementById('ontRetag').value }, '改类型'); return; }
      if (a === 'archive') {
        const ok = await OWGlass.confirm({
          title: '归档该实体？',
          message: '归档后该实体与其链接从生效图移除（可经审计回溯）。',
          okText: '归档',
          tone: 'danger'
        });
        if (ok) act('entity.archive', { uid: ST.sel }, '归档');
        return;
      }
      if (a === 'merge') { ST.picker = { mode: 'merge', q: '', selfUid: ST.sel }; renderEntities(); return; }
      if (a === 'assert') { ST.picker = { mode: 'link', q: '', linkType: document.getElementById('ontLinkType').value }; renderEntities(); return; }
      if (a === 'pickcancel') { ST.picker = null; renderEntities(); return; }
      if (a === 'setprop') {
        const props = {};
        ROOT.querySelectorAll('[data-prop]').forEach(function (i) { props[i.dataset.prop] = i.value; });
        act('entity.setProp', { uid: ST.sel, props: props }, '属性保存');
        return;
      }
      if (a === 'split') {
        const ops = ((ST.state.overlay || {}).opsList || []).filter(op => op.op === 'entity.merge' && op.uid === ST.sel);
        const keys = (ops[0] && ops[0].absorbedKeys) || [];
        const v = await OWGlass.prompt({
          title: '拆分实体',
          message: '输入要还原的源键（逗号分隔，可选：' + keys.join(' / ') + '）。',
          label: '源键',
          okText: '拆分'
        });
        if (v && v.trim()) act('entity.split', { uid: ST.sel, absorbedKeys: v.split(/[,，]/).map(s => s.trim()).filter(Boolean) }, '拆分');
        return;
      }
      if (a === 'addtype') {
        const id = document.getElementById('ontNewType').value.trim();
        const label = document.getElementById('ontNewTypeLabel').value.trim();
        if (!id || !label) { ST.msg = 'id 与显示名必填'; renderStatus(); return; }
        act('schema.addType', { id: id, type: { label: label, properties: [{ key: 'name', label: '名称', type: 'string', required: true }] } }, '个人类型');
        return;
      }
    });
    ROOT.addEventListener('change', function (e) {
      if (e.target.id === 'ontCur') { ST.onlyCurated = e.target.checked; renderEntities(); return; }
      if (e.target.id === 'ontGroupMode') { ST.groupMode = e.target.value; mountGraph(); return; }
      if (e.target.id === 'ontGroupCap') { ST.groupCap = Number(e.target.value); mountGraph(); }
    });
    ROOT.addEventListener('input', function (e) {
      if (e.target.id === 'ontQ') { ST.q = e.target.value; ST.limit = 200; renderEntities(); focusQ(); }
      if (e.target.id === 'ontPickQ' && ST.picker) { ST.picker.q = e.target.value; renderEntities(); const el = document.getElementById('ontPickQ'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
    });
  }
  function focusQ() { const el = document.getElementById('ontQ'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
  function idToUid(id) {
    const o = ((ST.graph && ST.graph.objects) || []).filter(x => x.id === id)[0];
    return o ? o.uid : null;
  }

  S.boot(function () {
    ROOT = document.getElementById('ontRoot');
    if (!ROOT) return;
    wire();
    reload();
  });
})();
