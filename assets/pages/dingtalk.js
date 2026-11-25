/* 钉钉办公：会话盘面 KPI / 客户&BTE 相关会话矩阵 / 近期活跃群 / 聊天待办工作项 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;

  function D() { return window.__DINGTALK__ || null; }
  function T() { return window.__DINGTALK_TODOS__ || null; }
  function TD() {
    const v = window.__DINGTALK_TODAY__;
    /* 占位模板（.example 铺设）没有 day/updatedAt：按「未生成」处理，别误报成非当日数据 */
    return v && v.day && v.updatedAt ? v : null;
  }
  function ready() {
    const d = D();
    return !!(d && d.status && d.status !== 'pending' && Array.isArray(d.conversations));
  }
  function groupsReady() {
    const d = D();
    return !!(d && Array.isArray(d.groups));
  }
  function groupCatalogComplete(d) {
    const integrity = d && d.scan && Array.isArray(d.scan.sourceIntegrity) ? d.scan.sourceIntegrity : [];
    const source = integrity.find(function (item) { return item && item.source === 'groups'; });
    return !!(source && source.complete === true && source.ok !== false && !(source.failures || []).length);
  }
  /* 客户分层：快照 custSeg 优先，CUST_META（core.js 述职静态层）兜底 */
  function segOf(key) {
    const d = D();
    if (d && d.custSeg && d.custSeg[key]) return d.custSeg[key];
    const m = (S.CUST_META || {})[key];
    return m ? m.seg : null;
  }

  /* ---------------- 数据新鲜度 ---------------- */
  function renderFresh() {
    const d = D();
    const items = [];
    if (d && d._fetchedAt) {
      items.push({ group: 'dingtalk', label: S.fresh.label('dingtalk'), fetchedAt: d._fetchedAt, hint: 'dws 扫描会话与消息 · ' + S.fresh.note('dingtalk') });
    }
    const sd = window.__SA_DATA__ || null;
    if (sd && sd._fetchedAt) items.push({ group: 'data', label: '探针聚合', fetchedAt: sd.generatedAt, hint: S.fresh.note('data') });
    if (ready() && d.scan && d.scan.messagesScanned != null) {
      items.push({ label: '扫描 ' + d.scan.messagesScanned + ' 条消息', fetchedAt: d._fetchedAt, hint: '窗口 ' + (d.window ? d.window.start + ' ~ ' + d.window.end : '—') });
    }
    if (!items.length) {
      S.setFresh([{ group: 'dingtalk', label: S.fresh.label('dingtalk'), bad: true, hint: '暂无钉钉数据 · 本地服务会自动取数（需本机 dws 已登录钉钉）' }]);
      return;
    }
    S.setFresh(items);
  }

  /* ---------------- KPI ---------------- */
  function renderKpis() {
    const el = document.getElementById('dtKpis');
    const d = D();
    if (!ready() || !groupsReady()) {
      el.innerHTML = '<span class="dt-k" tabindex="0" data-tip="' + (window.__DINGTALK_ERR__ || !D() ? '暂无钉钉数据' : '当前为占位模板') + '&#10;本地服务会自动取数（需本机 dws 已登录钉钉）"><b>—</b>钉钉数据未就绪</span>';
      return;
    }
    const st = d.stats || {};
    const groupDays = st.groupActivityDays || (d.window && d.window.groupActivityDays) || 30;
    const catalog = st.catalogGroups != null ? st.catalogGroups : d.groups.length;
    const convAdds = st.ledgerConvGroups != null ? st.ledgerConvGroups
      : d.groups.filter(function (g) { return g.ledgerSource === 'conv'; }).length;
    const kpi = function (n, l, s, color) { return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + s) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + l + '</span>'; };
    document.getElementById('dtGroupWindowHint').textContent = '活跃窗口 · 近 ' + groupDays + ' 天';
    el.innerHTML =
      kpi(catalog, '钉群目录', (convAdds ? '另有目录外客户群 ' + convAdds + ' 补入台账；' : '') + (groupCatalogComplete(d) ? 'group list-all 完整返回' : '目录可能不完整')) +
      kpi(st.customerMatchedGroups || 0, '客户已关联', '按规范化群名包含匹配' + (convAdds ? ' · 含目录外补入' : ''), st.customerMatchedGroups ? '#3b82f6' : null) +
      kpi(st.pendingCustomerGroups || 0, '待确认', '群名未命中客户短名/全名', st.pendingCustomerGroups ? '#d97706' : null) +
      kpi(st.activeGroups90 || 0, '近' + groupDays + '天活跃', '按真实会话 ID 关联', st.activeGroups90 ? '#0f9d58' : null) +
      kpi(st.knownCreatedGroups || 0, '创建时间已知', '群列表 createAt 字段') +
      kpi(st.todos || 0, '短窗口待办', '@我 / BTE 请求 / 关键词请求', st.todos ? '#e11d48' : null);
  }

  /* ---------------- 降级提示卡 ---------------- */
  function degradeCard() {
    const errFlag = window.__DINGTALK_ERR__ || !D();
    const note = errFlag
      ? '暂无钉钉数据。本地服务运行后会自动取数；首次需本机 dws CLI 已登录钉钉（<code>dws auth login</code>）。'
      : '当前为占位模板（<code>npm run init</code> 铺设）。本地服务会在下一轮自动取数，也可到<a href="datasource.html">数据源页</a>立即更新。';
    return '<div class="card pad" style="grid-column:1/-1;font-size:var(--fs-body);color:var(--ink-3);line-height:1.9">' + note +
      '<br/><span style="color:var(--ink-4)">全部钉群目录来自 chat group list-all；客户群台账只列近 ' + ((D() && D().window && D().window.groupActivityDays) || 30) + ' 天活跃的客户群（活跃由窗口内消息时间推导，仅取会话 ID 与时间）；消息与待办继续使用短窗口来源。</span></div>';
  }

  /* ---------------- 客户群台账（只列窗口内活跃的客户群） ---------------- */
  function customerChip(key) {
    const seg = segOf(key);
    const cls = seg === 'KA' ? ' amber' : seg === 'MaaS 平台类' ? ' blue' : seg === 'AICoding' ? ' purple' : '';
    /* 台账里的客户群不一定在快照池内：openable 强制为真，点开由抽屉按需实时拉取 */
    return S.atom.custChip(key, { cls: cls, openable: true, title: '打开客户画像' });
  }
  function bindCustomerChips(root) {
    root.querySelectorAll('.cchip[data-cust]').forEach(function (button) {
      button.onclick = function () { S.openCust(button.dataset.cust); };
    });
  }
  function ledgerDate(ms) {
    if (!ms) return '未知';
    return new Date(ms).toLocaleString('zh-CN', { hour12: false });
  }
  function renderGroupLedger() {
    const body = document.getElementById('dt-group-body');
    const warning = document.getElementById('dt-group-warning');
    const count = document.getElementById('dtGroupCount');
    const d = D();
    if (!groupsReady()) {
      warning.textContent = '';
      count.textContent = '客户群 · 近30天活跃';
      body.innerHTML = '<tr><td colspan="5" class="dim" style="padding:18px;text-align:center">当前尚无钉群台账，本地服务取数后即见。</td></tr>';
      return;
    }
    const groupDays = (d.window && d.window.groupActivityDays) || 30;
    const catalogComplete = groupCatalogComplete(d);
    const incomplete = d.groupLedgerStatus === 'degraded';
    const stats = d.stats || {};
    const convAdds = d.groups.filter(function (g) { return g.ledgerSource === 'conv'; }).length;
    if (catalogComplete && incomplete) {
      warning.textContent = '群目录完整；部分字段未知：创建时间 ' + (stats.knownCreatedGroups || 0) + ' 已知，'
        + Math.max(0, d.groups.length - (stats.knownCreatedGroups || 0)) + ' 未知（含目录外补入 ' + convAdds + ' 群）；活跃结果可能不完整，不能作完整否定。';
    } else {
      warning.textContent = incomplete ? '群目录或字段数据降级：当前返回可能不完整，不能作完整否定。' : '';
    }
    const q = (document.getElementById('dt-group-q').value || '').trim().toLowerCase();
    const segFilter = document.getElementById('dt-group-seg') ? document.getElementById('dt-group-seg').value : 'all';
    const daysFilter = document.getElementById('dt-group-days') ? document.getElementById('dt-group-days').value : 'all';
    const roleFilter = document.getElementById('dt-group-role') ? document.getElementById('dt-group-role').value : 'all';
    /* 台账口径：未关联客户、或窗口内未见活跃的群不进列表（全量目录与待确认数见钉群盘面统计） */
    let rows = d.groups.filter(function (group) { return group.customerStatus === 'matched' && group.active90 === true; });
    if (segFilter === 'none') {
      rows = rows.filter(function (group) { return !(group.custKeys || []).some(function (k) { return segOf(k); }); });
    } else if (segFilter !== 'all') {
      rows = rows.filter(function (group) { return (group.custKeys || []).some(function (k) { return segOf(k) === segFilter; }); });
    }
    if (daysFilter !== 'all') {
      const since = Date.now() - Number(daysFilter) * 86400000;
      rows = rows.filter(function (group) { return (group.lastActiveAtMs || 0) >= since; });
    }
    if (roleFilter !== 'all') {
      rows = rows.filter(function (group) { return group.myRole === roleFilter; });
    }
    if (q) rows = rows.filter(function (group) {
      return ((group.name || '') + ' ' + (group.custKeys || []).join(' ')).toLowerCase().indexOf(q) >= 0;
    });
    rows.sort(function (a, b) {
      if ((b.lastActiveAtMs || 0) !== (a.lastActiveAtMs || 0)) return (b.lastActiveAtMs || 0) - (a.lastActiveAtMs || 0);
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
    });
    count.textContent = '显示 ' + rows.length + ' 个客户群 · 近' + groupDays + '天活跃'
      + (catalogComplete ? ' · 群目录完整' : ' · 目录可能不完整')
      + (convAdds ? ' · 含目录外 ' + convAdds : '');
    body.innerHTML = rows.length ? rows.map(function (group) {
      const customers = (group.custKeys || []).map(customerChip).join(' ');
      const offCatalog = group.ledgerSource === 'conv'
        ? ' <span class="tag" title="不在 chat group list-all 目录（外部群/互通群等），由定向搜索与消息扫描补入，创建时间与角色未知">目录外</span>'
        : '';
      const last = group.lastActiveAtMs ? S.relAgeMs(group.lastActiveAtMs) : null;
      const lastText = last ? '<span title="' + esc(group.lastActiveAt || '') + '">' + esc(last.text) + '</span>' : '<span class="dim">未知</span>';
      const created = group.createdKnown === true && group.createdAtMs
        ? '<span title="' + esc(group.createdAt || '') + '">' + esc(ledgerDate(group.createdAtMs)) + '</span>'
        : '<span class="dim">未知</span>';
      const role = group.myRole == null || group.myRole === '' ? '未知' : String(group.myRole);
      const members = group.memberCount == null ? '未知' : String(group.memberCount) + ' 人';
      return '<tr>' +
        '<td><b>' + esc(group.name || '未知') + '</b>' + offCatalog + '</td>' +
        '<td>' + customers + '</td>' +
        '<td>' + lastText + '</td>' +
        '<td>' + created + '</td>' +
        '<td>' + esc(role) + ' / ' + esc(members) + '</td>' +
        '</tr>';
    }).join('') : (function () {
      const filtered = q || segFilter !== 'all' || daysFilter !== 'all' || roleFilter !== 'all';
      const text = filtered
        ? '当前筛选无匹配客户群。'
        : '近' + groupDays + '天无活跃客户群。';
      return '<tr><td colspan="5" class="dim" style="padding:18px;text-align:center">' + text + (incomplete ? '当前返回可能不完整，不能作完整否定。' : '') + '</td></tr>';
    })();
    bindCustomerChips(body);
  }

  /* ---------------- 重点关注战役群台账 ----------------
   * 归类只看群名关键词，不改钉钉快照：千问办公 / Qoder（含 QoderWork、QoderWake、QoderCN、灵码旧称）/ AutoWonder。
   * 群类型与最后消息时间优先取群明细边车（data/dingtalk-group-details.js，只覆盖客户群），
   * 缺失时退回群名前缀与 30 天消息扫描；两者都没有时标未知，不当作不活跃。 */
  const CAMPAIGNS = [
    { name: '千问办公', cls: 'blue', re: /千问\s*办公|qwen\s*office|qwenwork/i },
    { name: 'Qoder', cls: 'purple', re: /qoder|灵码/i },
    { name: 'AutoWonder', cls: 'green', re: /auto\s*wonder|(^|[^a-z])aw([^a-z]|$)/i }
  ];
  let campaignFilter = 'all';

  function campaignsOf(name) {
    const text = String(name || '');
    return CAMPAIGNS.filter(function (c) { return c.re.test(text); });
  }
  function campaignDetail(group) {
    const det = window.__DT_GROUPS__;
    const map = det && det.groups;
    return map && group && group.id != null && map[group.id] ? map[group.id] : null;
  }
  function campaignKind(group, detail) {
    const kind = detail && detail.kind;
    if (kind === 'internal') return { key: 'internal', label: '内部群', cls: '' };
    if (kind === 'external') return { key: 'external', label: '外部群', cls: 'blue' };
    const name = String((group && group.name) || '');
    if (/【\s*(内|云钉内部)|^内[-—]/.test(name)) return { key: 'internal', label: '内部群', cls: '' };
    if (/【\s*(客|客户)|^客[-—]|\[客\]/.test(name)) return { key: 'external', label: '外部群', cls: 'blue' };
    return { key: 'unknown', label: '未标注', cls: '' };
  }
  function campaignLastActive(group, detail) {
    const scanAt = group && group.lastActiveAtMs ? Number(group.lastActiveAtMs) : 0;
    const detailAt = detail && detail.lastMsgAtMs ? Number(detail.lastMsgAtMs) : 0;
    if (detailAt > scanAt) return { at: detailAt, src: 'detail' };
    if (scanAt) return { at: scanAt, src: 'scan' };
    return null;
  }
  /* 目录外群（只在会话索引里）也纳入：缺创建时间与角色，如实标注 */
  function campaignGroups(d) {
    const groups = Array.isArray(d.groups) ? d.groups.slice() : [];
    const seen = new Set(groups.map(function (g) { return String(g.id); }));
    (Array.isArray(d.conversations) ? d.conversations : []).forEach(function (c) {
      if (!c || c.single || !c.id || seen.has(String(c.id))) return;
      if (!campaignsOf(c.name).length) return;
      seen.add(String(c.id));
      groups.push({
        id: String(c.id),
        name: c.name,
        custKeys: c.custKeys || [],
        customerStatus: (c.custKeys || []).length ? 'matched' : 'pending',
        memberCount: c.memberCount != null ? c.memberCount : null,
        myRole: null,
        createdAt: null,
        createdAtMs: 0,
        createdKnown: false,
        ledgerSource: 'conv',
        active90: c.lastMsgAtMs ? true : null,
        lastActiveAt: c.lastMsgAt || null,
        lastActiveAtMs: c.lastMsgAtMs || 0
      });
    });
    return groups;
  }
  function campaignRows() {
    const d = D();
    if (!d) return [];
    const rows = [];
    campaignGroups(d).forEach(function (group) {
      const camps = campaignsOf(group.name);
      if (!camps.length) return;
      const detail = campaignDetail(group);
      rows.push({ group: group, camps: camps, detail: detail, kind: campaignKind(group, detail), last: campaignLastActive(group, detail) });
    });
    return rows;
  }
  function campaignRowIn(row, filter) {
    if (filter === 'all') return true;
    if (filter === 'unknown') return !row.last;
    if (filter === 'dormant') {
      const since = Date.now() - 30 * 86400000;
      if (row.last) return row.last.at < since;
      return row.group.active90 === false;
    }
    if (!row.last) return false;
    return row.last.at >= Date.now() - Number(filter) * 86400000;
  }
  function campaignTag(name) {
    const def = CAMPAIGNS.filter(function (c) { return c.name === name; })[0];
    return '<span class="tag' + (def && def.cls ? ' ' + def.cls : '') + '">' + esc(name) + '</span>';
  }
  function renderCampaignLedger() {
    const body = document.getElementById('dt-campaign-body');
    if (!body) return;
    const d = D();
    const all = campaignRows();
    const since30 = Date.now() - 30 * 86400000;
    const idOf = function (r) { return String(r.group.id); };
    const totalGroups = new Set(all.map(idOf)).size;
    const activeGroups = new Set(all.filter(function (r) { return r.last && r.last.at >= since30; }).map(idOf)).size;
    const custGroups = new Set(all.filter(function (r) { return (r.group.custKeys || []).length; }).map(idOf)).size;

    const kpis = document.getElementById('dtCampaignKpis');
    if (kpis) {
      const kpi = function (n, l, s, color) { return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + s) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + l + '</span>'; };
      kpis.innerHTML = kpi(totalGroups, '战役群', '千问办公 / Qoder / AutoWonder 按群名关键词命中', null)
        + kpi(activeGroups, '近30天活跃', '30 天消息扫描或群明细最后消息落在窗口内', activeGroups ? '#0f9d58' : null)
        + kpi(custGroups, '已关联客户', '群名匹配到客户池实体', custGroups ? '#3b82f6' : null);
    }
    const warning = document.getElementById('dt-campaign-warning');
    if (warning) {
      const notes = [];
      if (d && !groupCatalogComplete(d)) notes.push('群目录返回可能不完整，战役群可能有遗漏');
      if (!window.__DT_GROUPS__) notes.push('群明细未加载：类型与部分最近消息时间缺失，深链不可用');
      if (d && d.groupLedgerStatus === 'degraded') notes.push('活跃扫描降级：未知不代表不活跃');
      warning.textContent = notes.length ? notes.join(' · ') + '。' : '';
    }

    const chips = document.getElementById('dtCampaignChips');
    if (chips) {
      const countOf = function (name) {
        return new Set(all.filter(function (r) {
          return r.camps.some(function (c) { return c.name === name; });
        }).map(idOf)).size;
      };
      chips.innerHTML = '<button type="button" class="chip' + (campaignFilter === 'all' ? ' active' : '') + '" data-camp="all">全部<span class="c">' + totalGroups + '</span></button>'
        + CAMPAIGNS.map(function (c) {
          return '<button type="button" class="chip' + (campaignFilter === c.name ? ' active' : '') + '" data-camp="' + esc(c.name) + '">' + esc(c.name) + '<span class="c">' + countOf(c.name) + '</span></button>';
        }).join('');
      chips.querySelectorAll('[data-camp]').forEach(function (btn) {
        btn.onclick = function () { campaignFilter = btn.dataset.camp; renderCampaignLedger(); };
      });
    }

    const activity = document.getElementById('dt-campaign-activity');
    const kind = document.getElementById('dt-campaign-kind');
    const role = document.getElementById('dt-campaign-role');
    const qEl = document.getElementById('dt-campaign-q');
    const af = activity ? activity.value : 'all';
    const kf = kind ? kind.value : 'all';
    const rf = role ? role.value : 'all';
    const query = (qEl && qEl.value ? qEl.value : '').trim().toLowerCase();
    const rows = all.filter(function (r) {
      if (campaignFilter !== 'all' && !r.camps.some(function (c) { return c.name === campaignFilter; })) return false;
      if (kf !== 'all' && r.kind.key !== kf) return false;
      if (rf !== 'all' && r.group.myRole !== rf) return false;
      if (!campaignRowIn(r, af)) return false;
      if (query) {
        const hay = ((r.group.name || '') + ' ' + (r.group.custKeys || []).join(' ') + ' '
          + r.camps.map(function (c) { return c.name; }).join(' ')).toLowerCase();
        if (hay.indexOf(query) < 0) return false;
      }
      return true;
    });
    const order = {};
    CAMPAIGNS.forEach(function (c, i) { order[c.name] = i; });
    rows.sort(function (a, b) {
      const ca = order[a.camps[0].name];
      const cb = order[b.camps[0].name];
      if (ca !== cb) return ca - cb;
      const la = a.last ? a.last.at : 0;
      const lb = b.last ? b.last.at : 0;
      if (lb !== la) return lb - la;
      return String(a.group.name || '').localeCompare(String(b.group.name || ''), 'zh-CN');
    });

    const hint = document.getElementById('dtCampaignHint');
    if (hint) hint.textContent = '三个战役 · 共 ' + totalGroups + ' 个群 · 近30天活跃 ' + activeGroups;
    body.innerHTML = rows.length ? rows.map(function (r) {
      const group = r.group;
      const url = dingtalkConvUrl(r.detail && r.detail.link);
      const nameHtml = url
        ? '<a href="' + url + '" title="在钉钉客户端打开该群">' + esc(group.name || '未知') + '</a>'
        : esc(group.name || '未知');
      const offCatalog = group.ledgerSource === 'conv'
        ? ' <span class="tag" title="不在群目录（外部群/互通群等），由会话扫描补入，创建时间与角色未知">目录外</span>'
        : '';
      const customers = (group.custKeys || []).map(customerChip).join(' ') || '<span class="dim">—</span>';
      let lastHtml;
      if (r.last) {
        const rel = S.relAgeMs(r.last.at);
        const src = r.last.src === 'detail' ? '群明细最后消息' : '30 天消息扫描';
        lastHtml = '<span title="' + esc(ledgerDate(r.last.at) + ' · ' + src) + '">' + esc(rel.text) + '</span>';
      } else if (group.active90 === false) {
        lastHtml = '<span class="dim" title="30 天消息扫描完整且窗口内无消息">近30天无消息</span>';
      } else {
        lastHtml = '<span class="dim" title="30 天消息扫描未覆盖该群，且群明细无最后消息记录">未知</span>';
      }
      const created = group.createdKnown === true && group.createdAtMs ? esc(ledgerDate(group.createdAtMs)) : '<span class="dim">未知</span>';
      const roleText = group.myRole == null || group.myRole === '' ? '未知' : String(group.myRole);
      const members = group.memberCount == null ? '未知' : String(group.memberCount) + ' 人';
      return '<tr>' +
        '<td>' + r.camps.map(function (c) { return campaignTag(c.name); }).join(' ') + '</td>' +
        '<td><b>' + nameHtml + '</b>' + offCatalog + '</td>' +
        '<td><span class="tag' + (r.kind.cls ? ' ' + r.kind.cls : '') + '">' + esc(r.kind.label) + '</span></td>' +
        '<td>' + customers + '</td>' +
        '<td>' + lastHtml + '</td>' +
        '<td>' + created + '</td>' +
        '<td>' + esc(roleText) + ' / ' + esc(members) + '</td>' +
        '</tr>';
    }).join('') : (function () {
      const filtered = campaignFilter !== 'all' || af !== 'all' || kf !== 'all' || rf !== 'all' || !!query;
      const text = !d ? '暂无钉钉数据，本地服务取数后即见。'
        : filtered ? '当前筛选无匹配群。'
          : '群目录未命中千问办公 / Qoder / AutoWonder 相关群。';
      return '<tr><td colspan="7" class="dim" style="padding:18px;text-align:center;line-height:1.9">' + text + '</td></tr>';
    })();
    bindCustomerChips(body);
  }

  /* ---------------- 今日活跃会话（桥内当日增量扫描 → data/dingtalk-today.js） ----------------
   * 陈旧阈值 5 分钟，与「监听陈旧」同口径；桥离线时不会自动刷新，如实标陈旧而不是装作实时。
   * SSE today-active 到达 → 重读快照脚本后只重渲染本区块，不整页刷新（保住筛选与输入态）。 */
  const TODAY_STALE_MS = 5 * 60 * 1000;
  let BRIDGE_ON = false;
  let TODAY_ENABLED = true;
  /* 站内定位（msgcenter 待回复卡片 → dingtalk.html?conv=<openConversationId>#today）：
   * 命中首个渲染后滚到该行并短暂高亮，之后 SSE 重渲染不再抢滚动位置 */
  const CONV_FOCUS = (function () {
    try { return String(new URLSearchParams(location.search).get('conv') || '').slice(0, 128); } catch (e) { return ''; }
  })();
  let convFocusAt = 0;
  function focusTodayConv() {
    if (!CONV_FOCUS) return;
    /* 首屏会渲染两次（同步一次 + 桥 ping 回来再判陈旧一次），窗口内允许重贴高亮；
     * 8s 后停手，SSE 定时重渲染不再抢滚动位置 */
    if (convFocusAt && Date.now() - convFocusAt > 8000) return;
    const body = document.getElementById('dt-today-body');
    if (!body || !body.rows) return;
    let hit = null;
    for (let i = 0; i < body.rows.length; i += 1) {
      if (body.rows[i].dataset.convId === CONV_FOCUS) { hit = body.rows[i]; break; }
    }
    if (!hit) return;
    if (!convFocusAt) convFocusAt = Date.now();
    hit.classList.remove('row-hit');
    void hit.offsetWidth; /* 重新触发动画（重复点击同一链接时） */
    hit.classList.add('row-hit');
    const r = hit.getBoundingClientRect();
    const inView = r.top >= 0 && r.bottom <= (window.innerHeight || document.documentElement.clientHeight || 0);
    if (!inView && hit.scrollIntoView) hit.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(function () { hit.classList.remove('row-hit'); }, 2600);
  }
  function localDay(ms) {
    const d = new Date(ms), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function todayStatus(v) {
    if (!v) return { cls: 'tbd', label: '未启动', note: '今日活跃数据未生成' };
    const scan = v.scan || {};
    const at = Date.parse(v.updatedAt || scan.lastOkAt || '');
    const age = Number.isFinite(at) ? Date.now() - at : null;
    const ageText = age != null && age >= 0 ? S.relAgeMs(at).text : '';
    if (scan.status === 'error') return { cls: 'red', label: '扫描失败', note: (scan.lastError || '本轮扫描失败') + (ageText ? ' · 展示 ' + ageText + '的结果' : '') };
    if (v.day !== localDay(Date.now())) return { cls: 'amber', label: '非当日数据', note: '数据日期 ' + v.day + '；本地服务在线时跨日会自动重置当日口径' };
    if (scan.status === 'truncated') return { cls: 'amber', label: '早段可能不完整', note: scan.lastError || '单轮翻页触顶' };
    if (age == null || age > TODAY_STALE_MS) {
      const why = !BRIDGE_ON ? '本地服务未运行，不会自动更新'
        : !TODAY_ENABLED ? '当日扫描已关停（config dingtalkToday.mode=off）'
          : '超过 5 分钟未更新，检查本地服务与 dws 登录态';
      return { cls: 'amber', label: '陈旧', note: why };
    }
    return { cls: 'green', label: '实时', note: '增量扫描 · 更新于 ' + ageText };
  }
  /* 钉钉客户端深链：会话名点击后由 OS 交给钉钉打开该会话。
   * 客户端 scheme 只认内部数值 ID（群 cid=<数字>；单聊 cid=<uidA>:<uidB>），openConversationId
   * 直塞必报「会话不存在」——链接由扫描器经 AI 搜问反查数值 ID 后随快照发布（tools/fetch/dingtalk_today.js
   * 的 resolveDeepLinks）。此处只做形状白名单校验（固定 scheme + 纯数字/冒号参数）防注入。 */
  function dingtalkConvUrl(link) {
    return /^(dingtalk:\/\/dingtalkclient\/page\/(conversation|singleconversation)\?[a-z]+=[0-9:]+)$/.test(String(link || '')) ? String(link) : '';
  }
  /* 未回复等待时长：分钟 → 小时 → 天；起始时间缺失时如实给 —（旧快照兜底） */
  function waitText(ms) {
    if (!ms) return '—';
    const mins = Math.max(1, Math.round((Date.now() - (ms || 0)) / 60000));
    if (mins < 60) return mins + ' 分钟';
    if (mins < 48 * 60) return Math.round(mins / 60) + ' 小时';
    return Math.round(mins / 1440) + ' 天';
  }
  /* 任务清单展开态：模块级保留，SSE 局部重渲染（90 秒一轮）不丢；
   * key 用会话 id，此值的暴露级别与深链 cid 相同（同属钉钉快照已发布字段） */
  const todayExpanded = new Set();
  function todayTaskItem(t) {
    const tags = [
      realtimePriorityTag(t.priority),
      t.category === 'mention' ? '' : realtimeCategoryTag(t.category),
      t.atMe ? '<span class="tag blue">@我</span>' : '',
      t.aiTitle ? '<span class="tag b" title="模型按规则线索提炼的标题（只送已发布的标题/摘要/会话名/发言人）">AI 提炼</span>' : '',
      t.dueHint ? '<span class="tag amber">截止提示：' + esc(t.dueHint) + '</span>' : '',
      (t.models || []).map(function (m) { return '<span class="tag purple">' + esc(m) + '</span>'; }).join(' ')
    ].filter(Boolean).join(' ');
    const raw = t.aiTitle && t.title && t.title !== t.aiTitle
      ? '<div class="ti-raw">规则原句：' + esc(t.title) + '</div>' : '';
    const reasons = (t.reasons || []).map(function (r) { return '<span class="tag">' + esc(r) + '</span>'; }).join(' ');
    return '<div class="taskitem">' +
      '<div class="ti-h"><b class="ti-title">' + esc(t.aiTitle || t.title || '待办') + '</b>' + tags + '</div>' +
      raw +
      (t.summary ? '<div class="ti-sum">' + esc(t.summary) + '</div>' : '') +
      '<div class="ti-meta">发送人 ' + esc(t.sender || '—') + ' · ' + esc(realtimeTime(t.at))
        + ' · 规则分 ' + (t.score || 0) + (reasons ? ' ' + reasons : '') + '</div>' +
      '</div>';
  }
  function renderToday() {
    const body = document.getElementById('dt-today-body');
    const kpis = document.getElementById('dt-today-kpis');
    const hint = document.getElementById('dt-today-hint');
    const badge = document.getElementById('dt-today-live');
    if (!body || !kpis) return;
    const v = TD();
    const st = todayStatus(v);
    if (badge) badge.innerHTML = '<span class="tag ' + st.cls + '" title="' + esc(st.note || '') + '">● ' + esc(st.label) + '</span>';

    if (!v) {
      hint.textContent = '当日 · —';
      kpis.innerHTML = '';
      body.innerHTML = '<tr><td colspan="5" class="dim" style="padding:18px;text-align:center;line-height:1.9">'
        + '今日活跃数据未生成。本地服务运行后会按轮询自动聚合（冷启动整日回填约 20–40 秒）；'
        + '也可在终端手动跑一轮 <code>node tools/fetch/dingtalk_today.js --once</code> 后刷新本页。</td></tr>';
      return;
    }

    const s = v.stats || {};
    const src = v.source || {};
    /* v1 快照无「任务 / 未回复」字段：KPI 与筛选按未生成处理，等桥下一轮扫描自动升级 */
    const v2 = (v.version || 1) >= 2;
    const kpi = function (n, l, sub, color) {
      return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + sub) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + l + '</span>';
    };
    kpis.innerHTML =
      kpi(s.groups || 0, '客户群', 'CID 命中群台账', (s.groups || 0) ? '#3b82f6' : null) +
      kpi(s.singles || 0, '客户/BTE 私聊', '其中 BTE ' + (s.bteSingles || 0) + ' 个', (s.singles || 0) ? '#0f9d58' : null) +
      kpi(s.customers || 0, '涉及客户', '去重客户短名') +
      kpi(s.messages || 0, '今日消息', '仅列入会话', (s.messages || 0) ? '#e11d48' : null) +
      (v2 ? kpi(s.tasks || 0, '与我有关任务', '高 ' + (s.tasksHigh || 0) + ' · 中 ' + (s.tasksMedium || 0) + (s.tasksTruncated ? ' · 有截断' : ''), (s.tasks || 0) ? '#e11d48' : null)
        + kpi(s.unreplied || 0, '未回复会话', '群 ' + (s.unrepliedGroups || 0) + ' · 私聊 ' + (s.unrepliedSingles || 0) + ((s.atMe || 0) ? ' · @我 ' + s.atMe : ''), (s.unreplied || 0) ? '#d97706' : null) : '') +
      kpi((s.otherGroups || 0) + (s.otherSingles || 0), '未列入会话', '其他群 ' + (s.otherGroups || 0) + ' · 其他私聊 ' + (s.otherSingles || 0) + (s.otherCapped ? '+' : ''));
    hint.textContent = '当日 ' + (v.day || '—') + ' · 覆盖 ' + String(src.coveredFrom || '—').slice(11, 16)
      + ' → ' + String(src.coveredTo || '—').slice(11, 16) + ' · 扫描 ' + (v.scan && v.scan.messages || 0) + ' 条'
      + ((v.scan && v.scan.duplicates) || s.duplicates ? ' · 去重 ' + (s.duplicates || 0) : '');

    const qEl = document.getElementById('dt-today-q');
    const fEl = document.getElementById('dt-today-filter');
    const q = ((qEl && qEl.value) || '').trim().toLowerCase();
    const f = (fEl && fEl.value) || 'all';
    const allConvs = Array.isArray(v.conversations) ? v.conversations : [];
    let rows = allConvs.slice();
    if (f === 'group') rows = rows.filter(function (c) { return !c.single; });
    if (f === 'single') rows = rows.filter(function (c) { return !!c.single; });
    if (f === 'bte') rows = rows.filter(function (c) { return !!c.single && !!c.bte; });
    if (f === 'unreplied') rows = rows.filter(function (c) { return !!c.unreplied; });
    if (f === 'tasks') rows = rows.filter(function (c) { return (c.tasks || []).length > 0; });
    if (q) rows = rows.filter(function (c) {
      return [c.name, (c.custKeys || []).join(' '), (c.btePersons || []).join(' '),
        (c.senders || []).map(function (x) { return x.name; }).join(' '),
        (c.tasks || []).map(function (t) { return [t.aiTitle, t.title, t.summary].join(' '); }).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });

    const clsMap = { ok: 'up', warn: 'dim', bad: 'down' };
    body.innerHTML = rows.length ? rows.map(function (c) {
      const tasks = Array.isArray(c.tasks) ? c.tasks : [];
      const hot = tasks.some(function (t) { return t.priority === 'high'; });
      const expanded = todayExpanded.has(c.id);
      const custs = (c.custKeys || []).map(customerChip).join(' ') || '<span class="dim">—</span>';
      const bteTag = c.bte
        ? ' <span class="tag purple" title="命中 BTE 名单（tools/dingtalk_watch.json）">BTE'
          + ((c.btePersons || []).length ? ' · ' + esc(c.btePersons.join('、')) : '') + '</span>'
        : '';
      const partialTag = c.partial
        ? ' <span class="tag amber" title="仅因 @我 消息进列表（非客户会话），任务清单只纳入 @我 的消息">仅@我</span>' : '';
      const atMeTag = (c.atMeCount && !c.partial)
        ? ' <span class="tag blue" title="当日命中我的 @ 消息数">@我 ' + c.atMeCount + '</span>' : '';
      const taskChip = tasks.length
        ? '<button type="button" class="taskchip' + (hot ? ' hot' : '') + (expanded ? ' active' : '')
          + '" data-conv="' + esc(c.id) + '" aria-expanded="' + (expanded ? 'true' : 'false')
          + '" title="展开/收起该会话与我有关的任务">任务 ' + tasks.length + (c.tasksTruncated ? '+' : '') + '</button>'
        : '';
      const redDot = c.unreplied
        ? '<span class="dot-red" title="未回复 ' + (c.unrepliedCount || 0) + ' 条 · 等待 ' + esc(waitText(c.unrepliedSinceMs))
          + '（超 ' + (src.unrepliedNotifyMin != null ? src.unrepliedNotifyMin : 30) + ' 分钟推消息中心提醒）· 最近发言人 '
          + esc(c.lastSender || '—') + '"></span>'
        : '';
      const senders = (c.senders || []);
      const senderText = senders.slice(0, 4).map(function (x) {
        return esc(x.name) + (x.count > 1 ? '<span class="dim">×' + x.count + '</span>' : '');
      }).join('<span class="dim">、</span>') + (senders.length > 4 ? '<span class="dim"> 等' + senders.length + '人</span>' : '');
      const last = c.lastMsgAtMs ? S.relAgeMs(c.lastMsgAtMs) : { cls: 'bad', text: '—' };
      const convUrl = dingtalkConvUrl(c.link);
      const nameHtml = convUrl
        ? '<a href="' + convUrl + '" title="在钉钉客户端打开该会话">' + esc(c.name || '—') + '</a>'
        : esc(c.name || '—');
      const row = '<tr data-conv-id="' + esc(c.id) + '"' + (c.unreplied ? ' class="row-unreplied"' : '') + '>' +
        '<td><b>' + redDot + (c.single ? '👤 ' : '👥 ') + nameHtml + '</b>' + bteTag + partialTag + atMeTag + taskChip +
          (c.idsTruncated ? ' <span class="tag amber" title="当日消息数超出去重上限，计数可能少算">计数可能偏少</span>' : '') + '</td>' +
        '<td>' + custs + '</td>' +
        '<td class="num">' + (c.msgCount || 0) + '</td>' +
        '<td style="font-size:var(--fs-sub);color:var(--ink-3)">' + (senderText || '<span class="dim">—</span>') + '</td>' +
        '<td class="' + (clsMap[last.cls] || 'dim') + '" title="首条 ' + esc(c.firstMsgAt || '—') + ' · 末条 ' + esc(c.lastMsgAt || '—') + '">' + last.text + '</td>' +
        '</tr>';
      if (!expanded || !tasks.length) return row;
      return row + '<tr class="task-row" data-conv="' + esc(c.id) + '"><td colspan="5">'
        + '<div class="tasklist">' + tasks.map(todayTaskItem).join('') + '</div>'
        + (c.tasksTruncated ? '<div class="ti-more">该会话任务数超出发布上限，仅列前 ' + tasks.length + ' 条。</div>' : '')
        + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="dim" style="padding:18px;text-align:center;line-height:1.9">'
      + (allConvs.length
        ? ((f === 'unreplied' || f === 'tasks') && !v2
          ? '当日数据为旧版口径（无「任务 / 未回复」字段）；本地服务完成下一轮扫描后本页自动升级，无需操作。'
          : '当前筛选无匹配会话。')
        : '当日暂无客户群、客户/BTE 私聊或 @我 消息。其他会话 ' + ((s.otherGroups || 0) + (s.otherSingles || 0)) + ' 个未列入（口径见区块说明）。')
      + '</td></tr>';
    bindCustomerChips(body);
    /* 任务 chip → 切换展开态后整表重渲染；展开集合在模块级，SSE 刷新不丢 */
    body.querySelectorAll('.taskchip[data-conv]').forEach(function (btn) {
      btn.onclick = function () {
        const id = btn.dataset.conv;
        if (todayExpanded.has(id)) todayExpanded.delete(id); else todayExpanded.add(id);
        renderToday();
      };
    });
    /* 会话消失（跨日重置/筛选外）后清掉展开态，避免集合随天数累积 */
    if (todayExpanded.size) {
      const live = new Set(allConvs.map(function (c) { return c.id; }));
      todayExpanded.forEach(function (id) { if (!live.has(id)) todayExpanded.delete(id); });
    }
    focusTodayConv();
  }
  /* 重读快照脚本：同 URL 会命中浏览器 memory cache，加时间戳绕过（与 okr.js 同款）。
   * 这里由 SSE 每 90 秒自动触发一次，注入成功后摘掉上一个节点——否则一整天会在 head 里
   * 累积几百个 script 标签（okr.js 是人工点击，量级不同，不改它）。 */
  let SNAP_SCRIPT = null;
  function reloadSnapshot(src) {
    return new Promise(function (resolve) {
      const prev = SNAP_SCRIPT;
      const s = document.createElement('script');
      s.src = src + '?_ts=' + Date.now();
      s.onload = function () {
        SNAP_SCRIPT = s;
        if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
        resolve(true);
      };
      s.onerror = function () { resolve(false); };
      document.head.appendChild(s);
    });
  }

  /* ---------------- 实时客户待办候选 ---------------- */
  function realtimeStatusLabel(status, lastProcessedAt) {
    if (status === 'windowed') return '窗口采集';
    if (status === 'listening') {
      const processedAt = Date.parse(lastProcessedAt || '');
      if (!Number.isFinite(processedAt) || Date.now() - processedAt > 5 * 60 * 1000) return '监听陈旧';
      return '监听中';
    }
    if (status === 'stopped') return '已停止';
    return '未启动';
  }
  function realtimeTime(value) {
    if (!value) return '—';
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return '—';
    const relative = S.relAgeMs(ms);
    return relative && relative.text ? relative.text : new Date(ms).toLocaleString('zh-CN', { hour12: false });
  }
  function realtimeCategoryTag(category) {
    if (category === 'risk') return '<span class="tag" style="background:#fdecef;color:#b91c1c">风险</span>';
    if (category === 'maas') return '<span class="tag purple">模型需求</span>';
    if (category === 'opportunity') return '<span class="tag green">机会</span>';
    if (category === 'mention') return '<span class="tag blue">@我</span>';
    return '<span class="tag amber">请求</span>';
  }
  function realtimePriorityTag(priority) {
    if (priority === 'high') return '<span class="tag" style="background:#fdecef;color:#b91c1c">高优先</span>';
    if (priority === 'medium') return '<span class="tag amber">中优先</span>';
    return '<span class="tag">低优先</span>';
  }
  function renderRealtimeTodos() {
    const snapshot = T();
    const listener = snapshot && snapshot.listener ? snapshot.listener : {};
    const stats = snapshot && snapshot.stats ? snapshot.stats : {};
    const status = listener.status || 'not_started';
    const statusLabel = realtimeStatusLabel(status, listener.lastProcessedAt);
    const list = document.getElementById('dt-rt-list');
    document.getElementById('dt-rt-status').textContent = statusLabel;
    document.getElementById('dt-rt-last-event').textContent = '最后事件 · ' + realtimeTime(listener.lastEventAt);
    document.getElementById('dt-rt-groups').textContent = String(listener.matchedCustomerGroups || 0);
    document.getElementById('dt-rt-candidates').textContent = String(stats.candidates || 0);
    document.getElementById('dt-rt-high').textContent = String(stats.high || 0);

    if (!snapshot || window.__DINGTALK_TODOS_ERR__) {
      list.innerHTML = '<div class="li"><span class="sub">实时监听未启动。先启动本地事件消费者；候选需人工确认。</span></div>';
      return;
    }

    const filter = document.getElementById('dt-rt-filter').value;
    const query = (document.getElementById('dt-rt-q').value || '').trim().toLowerCase();
    let candidates = Array.isArray(snapshot.candidates) ? snapshot.candidates.slice() : [];
    if (filter === 'high') candidates = candidates.filter(function (candidate) { return candidate.priority === 'high'; });
    if (filter === 'risk') candidates = candidates.filter(function (candidate) { return candidate.category === 'risk'; });
    if (filter === 'opportunity') candidates = candidates.filter(function (candidate) { return candidate.category === 'opportunity'; });
    if (filter === 'maas') candidates = candidates.filter(function (candidate) { return candidate.category === 'maas' || (candidate.models || []).length > 0; });
    if (filter === 'mention') candidates = candidates.filter(function (candidate) { return candidate.atMe === true; });
    if (query) candidates = candidates.filter(function (candidate) {
      const searchable = [
        candidate.customer,
        (candidate.customerKeys || []).join(' '),
        candidate.groupName,
        candidate.sender,
        (candidate.models || []).join(' '),
        candidate.contentSummary
      ].join(' ').toLowerCase();
      return searchable.indexOf(query) >= 0;
    });

    if (!candidates.length) {
      const empty = status === 'not_started'
        ? '实时监听未启动。先启动本地事件消费者；候选需人工确认。'
        : status === 'windowed'
          ? '窗口采集已完成，当前暂无匹配候选。候选需人工确认。'
          : statusLabel === '监听中'
            ? '监听中，当前暂无匹配候选。候选需人工确认。'
            : statusLabel === '监听陈旧'
              ? '监听状态已陈旧，请检查本地事件消费者。候选需人工确认。'
              : '监听已停止，当前暂无匹配候选。候选需人工确认。';
      list.innerHTML = '<div class="li"><span class="sub">' + empty + '</span></div>';
      return;
    }

    list.innerHTML = candidates.map(function (candidate) {
      const customers = (candidate.customerKeys || []).map(customerChip).join(' ')
        || '<span class="dim">—</span>';
      const atMe = candidate.atMe ? '<span class="tag blue">@我</span>' : '';
      const due = candidate.dueHint
        ? '<span class="tag amber">截止提示：' + esc(candidate.dueHint) + '</span>'
        : '';
      /* 点名模型：与客户全生命周期页「MaaS 资源报备」的报备单按模型名对齐，这里只做展示 */
      const models = (candidate.models || []).map(function (model) {
        return '<span class="tag purple">' + esc(model) + '</span>';
      }).join(' ');
      const reasons = (candidate.reasons || []).map(function (reason) {
        return '<span class="tag">' + esc(reason) + '</span>';
      }).join(' ');
      return '<div class="li" style="align-items:flex-start">' +
        '<div class="col2" style="min-width:0;gap:5px">' +
          '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
            realtimePriorityTag(candidate.priority) + realtimeCategoryTag(candidate.category) + atMe + customers + due + models +
          '</div>' +
          '<span class="mn" style="white-space:normal;line-height:1.6">' + esc(candidate.title || candidate.contentSummary || '候选待办') + '</span>' +
          '<span class="sub" style="white-space:normal;line-height:1.7">' + esc(candidate.contentSummary || '—') + '</span>' +
          '<span class="sub">群：' + esc(candidate.groupName || '—') + ' · 发送人：' + esc(candidate.sender || '—') + ' · 来源：' + esc(realtimeTime(candidate.sourceAt)) + '</span>' +
          '<span style="display:flex;gap:5px;flex-wrap:wrap">' + reasons + '</span>' +
        '</div>' +
      '</div>';
    }).join('');
    bindCustomerChips(list);
  }

  /* ---------------- 客户 & BTE 相关会话矩阵 ---------------- */
  function renderMatrix() {
    const body = document.getElementById('dt-body');
    const d = D();
    if (!ready()) {
      document.getElementById('dtWindowHint').textContent = '短窗口 · —';
      body.innerHTML = '<tr><td colspan="5" class="dim" style="padding:18px;text-align:center">' + degradeCard() + '</td></tr>';
      return;
    }
    const hint = document.getElementById('dtWindowHint');
    hint.textContent = '短窗口 · ' + (d.window ? d.window.start.slice(5, 16) + ' ~ ' + d.window.end.slice(5, 16) : '—');
    const qEl = document.getElementById('dt-q');
    const q = (qEl && qEl.value || '').trim().toLowerCase();
    const tagEl = document.getElementById('dt-tag-filter');
    const tagSel = (tagEl && tagEl.value) || 'all';

    let rows = (d.conversations || []).filter(function (c) { return (c.tags || []).length > 0; });
    if (tagSel !== 'all') rows = rows.filter(function (c) { return (c.tags || []).indexOf(tagSel) >= 0; });
    if (q) rows = rows.filter(function (c) {
      return (c.name + ' ' + (c.custKeys || []).join(' ') + ' ' + (c.btePersons || []).join(' ') + ' ' + (c.tags || []).join(' ')).toLowerCase().indexOf(q) >= 0;
    });
    /* 排序：打标多 → 最近消息新 */
    rows.sort(function (a, b) {
      const ka = (a.tags || []).length, kb = (b.tags || []).length;
      if (kb !== ka) return kb - ka;
      return (b.lastMsgAtMs || 0) - (a.lastMsgAtMs || 0);
    });
    rows = rows.slice(0, 80);

    const segTag = function (k) {
      const seg = segOf(k);
      const cls = seg === 'KA' ? 'amber' : seg === 'MaaS 平台类' ? 'blue' : seg === 'AICoding' ? 'purple' : '';
      return S.atom.custChip(k, { cls: cls, openable: true, title: seg || '未分层' });
    };
    body.innerHTML = rows.length ? rows.map(function (c) {
      const tags = (c.tags || []).map(function (t) {
        if (t === 'customer') return '<span class="tag blue">客户</span>';
        if (t === 'bte') return '<span class="tag purple">BTE</span>';
        if (t === 'recent') return '<span class="tag green">活跃</span>';
        return '<span class="tag">' + esc(t) + '</span>';
      }).join(' ');
      const kaBadge = (c.custKeys || []).some(function (k) { return segOf(k) === 'KA'; }) ? ' <span class="tag amber">KA</span>' : '';
      const custs = (c.custKeys || []).map(segTag).join(' ') || '<span class="dim">—</span>';
      const last = c.lastMsgAtMs ? S.relAgeMs(c.lastMsgAtMs) : { cls: 'bad', text: '—' };
      const clsMap = { ok: 'up', warn: 'dim', bad: 'down' };
      const unread = c.unread ? ' <span class="tag" style="background:#fdecef;color:#e11d48" title="未读">' + c.unread + ' 未读</span>' : '';
      return '<tr>' +
        '<td><b>' + (c.single ? '👤 ' : '👥 ') + esc(c.name || '—') + '</b>' + unread + '</td>' +
        '<td>' + tags + kaBadge + '</td>' +
        '<td>' + custs + '</td>' +
        '<td class="num">' + (c.msgCount || 0) + '</td>' +
        '<td class="' + (clsMap[last.cls] || 'dim') + '" title="' + esc(c.lastMsgAt || '') + '">' + last.text + '</td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="5" class="dim" style="padding:18px;text-align:center">'
      + (tagSel !== 'all' ? '当前标签筛选无匹配会话。' : '窗口内无打标会话（客户 / BTE / 活跃 均未命中）') + '</td></tr>';

    /* 客户 chip → 画像抽屉（无画像时静默） */
    body.querySelectorAll('.cchip[data-cust]').forEach(function (b) {
      b.onclick = function () {
        const k = b.dataset.cust;
        if ((window.__CUST_PROFILES__ || {})[k]) S.openCust(k);
      };
    });
  }
  /* 标签筛选（会话矩阵）：下拉变化即重渲染（renderMatrix 直接读 select 当前值） */
  function bindMatrixFilters() {
    const tagEl = document.getElementById('dt-tag-filter');
    if (tagEl) tagEl.addEventListener('change', renderMatrix);
  }

  /* ---------------- 扫描口径说明 ---------------- */
  function renderNote() {
    const el = document.getElementById('dtNote');
    if (!el) return; /* 元素缺失时静默跳过，别炸断 boot 的事件绑定段 */
    const d = D() || {};
    const groupDays = (d.window && d.window.groupActivityDays) || 30;
    const btes = (d.btes || []).map(function (b) { return esc(b.name); }).join('、');
    const scan = d.scan || {};
    const failures = Array.isArray(d.sourceFailures) ? d.sourceFailures : [];
    const failureNames = Array.from(new Set(failures.map(function (failure) {
      return failure && failure.source ? String(failure.source) : '';
    }).filter(Boolean)));
    const degradedNote = d.status === 'degraded'
      ? '<br/><span style="color:#b45309"><b>数据降级</b>：' + failures.length + ' 个来源未完整返回'
        + (failureNames.length ? '（' + failureNames.map(esc).join('、') + '）' : '') + '。当前返回可能不完整，不能作完整否定。</span>'
      : '';
    el.innerHTML =
      '<b>群台账链路</b>：钉群目录来自 <code>dws chat group list-all --format json</code>（含创建时间）；不进目录的客户群（外部群/互通群等）由定向搜索与消息扫描按真实 CID 补入台账（创建时间与角色未知）；近 ' + groupDays + ' 天活跃由窗口内消息时间推导（一次消息扫描同时供台账活跃与短窗口分析，活跃判定仅取会话 ID 与消息时间、不落正文），按真实 CID 关联。<b>台账只列出近 ' + groupDays + ' 天活跃的客户群，未关联客户或窗口内未见活跃的群不进列表。</b>' +
      '<br/><b>重点关注战役群台账</b>：按群名关键词归入千问办公 / Qoder（含 QoderWork、QoderWake、QoderCN、灵码旧称）/ AutoWonder，包含内部群、客户群与目录外补入群；最近活跃取「30 天消息扫描」与「群明细边车最后消息」的较新值，未知不代表不活跃。' +
      '<br/><b>今日活跃链路</b>：桥内定时（默认 90 秒）按游标增量扫 <code>dws chat message list-all</code>，窗口＝当日 00:00 起、相邻两轮重叠 ' + ((TD() && TD().source && TD().source.overlapSec) || 120) + ' 秒并按消息 ID 去重；跨日自动重置当日口径，扫描失败不推进游标（下一轮从同一起点重扫，计数不留空洞）。<b>只列两类</b>：客户群（按真实 CID 命中群台账 <code>customerStatus=matched</code>，台账无此 CID 时退回群名匹配）与客户/BTE 私聊（会话名或首条发言人命中客户名单/别名，或命中 BTE 名单）；归类在会话当日首次出现时确定，之后不随发言人变化改判。其余会话只进「未列入」计数（仅记会话 ID 去重，不落名字与明细）。' +
      '<br/><b>与我有关任务 / 未回复</b>：会话行「任务 N」展开该会话与我有关的任务清单，候选沿用同一规则计分（阈值见 <code>source.taskMinScore</code>），桥内定时（默认 5 分钟）调本地配置的模型把命中线索提炼成短标题（<code>data/dingtalk-tasks.ai.json</code> 旁挂，只送已发布的标题/摘要/会话名/发言人），失败退回规则原句。<b>未回复</b>＝当日最后一条不是我发的（我发言即清零，红点＋等待时长）；新任务候选即时推消息中心，未回复超 ' + ((TD() && TD().source && TD().source.unrepliedNotifyMin != null) ? TD().source.unrepliedNotifyMin : 30) + ' 分钟每会话每日至多推一次超时提醒。候选为提示性线索而非确定性任务，请以钉钉客户端为准。<b>落表</b>：会话台账与任务清单由桥内定时（默认 10 分钟，<code>OW_DTTASK=off</code> 关停）幂等上推到钉钉 AI 表格「Open Workbench 数据」两张表（<code>tools/aitable_dttask.json</code> 未配置则跳过），只推变化行。' +
      '<br/><b>实时事件链路</b>：事件来源 <code>all-group + at-me</code>；仅按客户群真实 CID 白名单过滤，按消息 ID 去重。一期只进入工作台候选，不写入钉钉待办，候选需人工确认。监听进程显示“监听中”，定时短窗口使用“窗口采集”；最后处理超过 5 分钟会标记“监听陈旧”。<b>该链路依赖 <code>dws event +listen-im</code> 命令面（需 dws ≥1.0.62 并已登录；当前 QoderWork shim 已升级到 v1.0.68，具备该命令面）</b>；仅在二进制过旧或未登录时，宿主才会标 <code>fatal</code> 停机（不再空转重试），此时本区块为空、今日活跃会话仍按扫描通道独立工作。' +
      '<br/><b>短窗口会话分析</b>：置顶 + 按客户/BTE 名定向搜索 + 短窗口消息仅用于原会话、消息与待办分析，不代表全部钉群。' +
      (scan.totalGroups != null ? '<br/>本次返回：' + scan.totalGroups + ' 个钉群；旧会话分析 ' + (scan.conversations || 0) + ' 个会话 / ' + (scan.messagesScanned || 0) + ' 条短窗口消息' + (scan.truncated ? '（消息结果不完整）' : '') + '。' : '') +
      degradedNote +
      (btes ? '<br/><b>BTE 名单</b>（tools/dingtalk_watch.json 个人配置）：' + btes + '。' : '<br/><b>BTE 名单</b>：未配置（复制 tools/dingtalk_watch.json.example 为 dingtalk_watch.json 后填入）。') +
      '<br/><b>客户关联</b>：仅按群名包含客户 short/full 的规范化字符串匹配；零命中标记“待确认”，不读取消息正文、不做模糊猜测。' +
      '<br/><b>待办口径</b>：启发式按维度计分——@我 +3；强请求 +2；行动、截止各 +1；风险、机会各 +2，同一维度只计一次。普通非 @ 消息会先抑制“不需要跟进、无需处理、不用回复、勿同步、已解决、已恢复、已关闭”等否定/完成表达，且剩余正文必须包含请求或行动意图、总分至少 3 分才进入候选。为提示性线索而非确定性任务，请以钉钉客户端为准。' +
      '<br/><b>隐私边界</b>：实时候选摘要会写入本机 <code>data/dingtalk-todos.json</code>、<code>data/dingtalk-todos.js</code>，含内部标识的私有 state 写入 <code>data/dingtalk-realtime.state.json</code>；这些文件与短窗口消息数据均在本机 gitignore，不入仓库。今日活跃会话写入 <code>data/dingtalk-today.json</code>、<code>data/dingtalk-today.js</code>（会话名、单聊/群聊、客户键、条数、首末消息时间、发言人展示名与计数，<b>不含消息正文</b>）；<b>任务候选</b>另含规则标题与脱敏摘要（令牌/凭据等按关键词打码、截断 ≤200 字），模型提炼标题旁挂 <code>data/dingtalk-tasks.ai.json</code>——发送给模型的只限候选已发布的规则标题、脱敏摘要、会话名与发言人，无消息 ID、无 CID、无其他会话内容；<b>消息正文不进任何本机数据文件</b>。会话 CID 进页面仅用于拼 <code>dingtalk://</code> 深链（与 <code>data/dingtalk.js</code> 的 <code>conversations[].id</code> 同暴露级别），去重用的消息 ID 只留在 <code>data/dingtalk-today.state.json</code>、不进页面；三者同样 gitignore（0600）、不随站点分发。AI 表格两张表（会话台账 / 任务清单）的行键为当日哈希键（<code>dtconv:&lt;day&gt;:&lt;sha1 前 12 位&gt;</code> / <code>dttask:&lt;day&gt;:&lt;dtt-…&gt;</code>），推送字段与页面已发布字段同级，<b>无原始 CID、无消息 ID</b>；本地 <code>data/dttask.sync-state.json</code> 缓存行键↔recordId 映射（不入 git）。凭据由 dws CLI 自管（OAuth），本站与脚本不接触 token。';
  }

  /* ---------------- 最近文档（dingtalk.recentDocs · live） ----------------
   * 桥在线才挂载（file:// 纯快照阅读模式不出现）；dingding-doc MCP 的 URL key 即鉴权，
   * 无需 OAuth。无快照映射不硬凑：失败如实内联重试（live.js 现有语义）。
   * 载荷形状（实测缓存）：{recentItems:[{name,docUrl,extension,accessTime,updateTime}], hasMore}
   * 挂载点即「最近文档」Tab 面板（#dtRecentDocs）；挂载成功才把该 Tab 显出来。 */
  let TABS = null;
  function renderRecentDocs(data, meta) {
    const items = data && Array.isArray(data.recentItems) ? data.recentItems : null;
    const head = '<div class="sec-h"><h3>最近文档' + S.tipIcon('钉钉文档最近访问（实时）· dingding-doc MCP 通道' + (data && data.hasMore ? ' · 首页 20 项' : ''), '最近文档说明') + '</h3>' + S.live.badgeHtml(meta) + '</div>';
    if (!items) return head + '<div class="card pad" style="color:var(--ink-3);font-size:var(--fs-body)">实时返回形状无法解析，可点重试；页面其余区块不受影响。</div>';
    const EXT_CLS = { able: 'blue', xlsx: 'green', pptx: 'amber', pdf: 'b' };
    const rows = items.slice(0, 10).map(function (it) {
      const ext = String(it.extension || 'doc');
      const at = S.relAgeMs(Date.parse(it.accessTime || it.updateTime || '') || 0);
      const up = it.updateTime ? String(it.updateTime).slice(0, 10) : '—';
      return '<div class="li"><div class="col2"><span class="mn">'
        + '<a href="' + esc(S.safeUrl(it.docUrl)) + '" target="_blank" rel="noopener">' + esc(String(it.name || '未命名').trim()) + '</a>'
        + ' <span class="tag' + (EXT_CLS[ext] ? ' ' + EXT_CLS[ext] : '') + '">' + esc(ext) + '</span></span>'
        + '<span class="sub">更新 ' + esc(up) + (it.accessTime ? ' · 访问 ' + esc(String(it.accessTime).slice(5, 16)) : '') + '</span></div>'
        + '<div class="rt"><span class="num">' + esc((at && at.text) || '—') + '</span></div></div>';
    }).join('');
    return head + '<div class="card pad" style="padding:6px 0"><div class="list home-list">'
      + (rows || '<div class="li"><span class="sub">最近无访问文档</span></div>')
      + '</div>' + (data && data.hasMore && items.length > 10 ? '<div class="dim" style="padding:4px 12px 8px;font-size:var(--fs-sub)">仅展示前 10 项，完整列表见钉钉文档</div>' : '') + '</div>';
  }
  function mountRecentDocs() {
    if (!S.live) return;
    const el = document.getElementById('dtRecentDocs');
    if (!el) return;
    if (TABS) TABS.show('docs', true); else el.hidden = false;
    S.live.bind(el, 'dingtalk.recentDocs', {}, renderRecentDocs, { skel: 2, timeoutMs: 35000 });
  }

  /* ---------------- LIVE 徽标（T2.2 · /events SSE 接线） ----------------
   * 三态：ready=绿 LIVE；starting/backoff=琥珀 退避；im-event 到达=「有新事件 · 点击加载」。
   * 与顶部横幅同口径：不自动重载页面（保护筛选、输入与抽屉状态），点击才 location.reload()。
   * 桥离线或宿主关闭时徽标留空，页面照旧走快照渲染。 */
  function renderLiveBadge(state) {
    const el = document.getElementById('dt-live');
    if (!el) return;
    if (state === 'fatal') {
      el.innerHTML = '<span class="tag red" title="事件宿主不可用：需要 dws ≥1.0.62 的 +listen-im 命令面且已登录（QoderWork shim v1.0.68 已具备命令面，未登录仍会停机）。今日活跃会话走独立的增量扫描通道，不受影响。">● LIVE·不可用</span>';
      return;
    }
    if (state === 'new') {
      el.innerHTML = '<button type="button" class="tag amber" id="dt-live-new" title="收到新的钉钉事件；点击刷新页面以加载新候选">● 有新事件 · 点击加载</button>';
      const btn = document.getElementById('dt-live-new');
      if (btn) btn.onclick = function () { location.reload(); };
      return;
    }
    if (state === 'ready') {
      el.innerHTML = '<span class="tag green" title="事件宿主监听中 · /events 实时通道已连接">● LIVE</span>';
      return;
    }
    if (state === 'degraded') {
      el.innerHTML = '<span class="tag amber" title="事件宿主未就绪（启动中或断线退避重连）">● LIVE·退避</span>';
      return;
    }
    el.innerHTML = '';
  }
  function liveStateFromHost(hs) {
    if (hs === 'fatal') return 'fatal';
    return hs === 'ready' ? 'ready' : (hs === 'starting' || hs === 'backoff') ? 'degraded' : '';
  }
  function initLive() {
    if (!S.live || typeof S.live.eventsReady !== 'function') return;
    S.live.eventsReady(function (es) {
      es.addEventListener('hello', function (e) {
        let j = null;
        try { j = JSON.parse(e.data || '{}'); } catch (err) { j = null; }
        renderLiveBadge(liveStateFromHost(j && j.host && j.host.hostStatus));
        /* hello 带当日扫描 worker 状态：区分「桥没起」与「桥起了但扫描关停」，陈旧原因才说得准 */
        BRIDGE_ON = true;
        TODAY_ENABLED = !(j && j.today && j.today.enabled === false);
        renderToday();
      });
      es.addEventListener('host-status', function (e) {
        if (document.getElementById('dt-live-new')) return; /* 已有待加载提示，不降级覆盖 */
        let j = null;
        try { j = JSON.parse(e.data || '{}'); } catch (err) { j = null; }
        renderLiveBadge(liveStateFromHost(j && j.status));
      });
      es.addEventListener('im-event', function () { renderLiveBadge('new'); });
      /* 当日活跃：新一轮扫描已落盘 → 重读快照后局部重渲染（不整页刷新） */
      es.addEventListener('today-active', function () {
        BRIDGE_ON = true;
        reloadSnapshot('../data/dingtalk-today.js').then(renderToday);
      });
      es.onerror = function () {
        /* 断流由 EventSource 自动重连；重连成功前的空档如实回落 */
        if (!document.getElementById('dt-live-new')) renderLiveBadge('');
      };
    });
  }

  if (window.__SA_TEST__) {
    window.__DINGTALK_PAGE_TEST__ = {
      realtimeStatusLabel: realtimeStatusLabel,
      renderRealtimeTodos: renderRealtimeTodos,
      renderLiveBadge: renderLiveBadge,
      todayStatus: todayStatus,
      renderToday: renderToday,
      localDay: localDay,
      campaignsOf: campaignsOf,
      campaignKind: campaignKind,
      campaignLastActive: campaignLastActive,
      renderCampaignLedger: renderCampaignLedger,
      setBridgeState: function (on, todayEnabled) { BRIDGE_ON = !!on; TODAY_ENABLED = todayEnabled !== false; }
    };
  }

  S.boot(function () {
    if (!S.cap('dingtalk')) return; /* 能力未开通：capGate 会跳回驾驶舱，此处兜底防渲染 */
    renderFresh();
    TABS = S.panelTabs('#dtRoot', {
      persist: 'dingtalk', initial: 'today',
      /* 关系全景（原环境入口 Tab2）首次激活才挂载星图：面板可见时才量得到尺寸 */
      onChange: function (id) { if (id === 'rel' && window.OW_REL) window.OW_REL.mount(); }
    });
    /* 深链直达（env.html「关系全景 →」）：hash 命中 Tab 时无视上次停留的 Tab */
    const hTab = (location.hash || '').slice(1);
    if (hTab && Array.prototype.some.call(document.querySelectorAll('#dtRoot .pt-tab'), function (b) { return b.dataset.tab === hTab; })) TABS.set(hTab);
    /* 客户台账 → 客户群：?q=<客户名> 强制台账 Tab 并预填群筛选（lifecycle 客户矩阵 / 台账明细入口） */
    const groupSeed = new URLSearchParams(location.search).get('q');
    if (groupSeed) {
      TABS.set('ledger');
      const seedEl = document.getElementById('dt-group-q');
      if (seedEl) seedEl.value = groupSeed;
    }
    /* 待回复站内定位：强制今日 Tab 并清掉筛选，保证目标会话行在列表里 */
    if (CONV_FOCUS) {
      TABS.set('today');
      const focusFilter = document.getElementById('dt-today-filter');
      const focusQ = document.getElementById('dt-today-q');
      if (focusFilter) focusFilter.value = 'all';
      if (focusQ) focusQ.value = '';
    }
    renderKpis();
    renderToday();
    renderGroupLedger();
    renderCampaignLedger();
    renderRealtimeTodos();
    renderMatrix();
    renderNote();
    ['dt-group-seg', 'dt-group-days', 'dt-group-role'].forEach(function (id) {
      const select = document.getElementById(id);
      if (select) select.addEventListener('change', renderGroupLedger);
    });
    const groupQ = document.getElementById('dt-group-q');
    if (groupQ) groupQ.addEventListener('input', renderGroupLedger);
    ['dt-campaign-activity', 'dt-campaign-kind', 'dt-campaign-role'].forEach(function (id) {
      const select = document.getElementById(id);
      if (select) select.addEventListener('change', renderCampaignLedger);
    });
    const campaignQ = document.getElementById('dt-campaign-q');
    if (campaignQ) campaignQ.addEventListener('input', renderCampaignLedger);
    const todayQ = document.getElementById('dt-today-q');
    const todayFilter = document.getElementById('dt-today-filter');
    if (todayQ) todayQ.addEventListener('input', renderToday);
    if (todayFilter) todayFilter.addEventListener('change', renderToday);
    const realtimeQuery = document.getElementById('dt-rt-q');
    const realtimeFilter = document.getElementById('dt-rt-filter');
    if (realtimeQuery) realtimeQuery.addEventListener('input', renderRealtimeTodos);
    if (realtimeFilter) realtimeFilter.addEventListener('change', renderRealtimeTodos);
    const qEl = document.getElementById('dt-q');
    if (qEl) qEl.addEventListener('input', renderMatrix);
    bindMatrixFilters();
    initLive();
    /* 最近文档（dingtalk.recentDocs）：桥在线才挂，file:// 纯快照阅读模式不出现 */
    S.bridge.ping().then(function (on) {
      BRIDGE_ON = !!on;
      renderToday(); /* 桥在线/离线决定「陈旧」原因文案，重判一次 */
      if (!on) return;
      mountRecentDocs();
    });
  });
})();
