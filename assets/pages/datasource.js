/* 数据源管理（assets/models/datasource-model.js 驱动）
   三个问题——每个通道怎么管（凭据续期 / 配置 / 命令 / 护栏）、九个刷新组怎么触发（桥在线一键刷新，离线给终端命令；本页是刷新动作的唯一入口，个人中心不再重复按钮）、
   40 个数据源从哪来到哪去（通道总表）。环境入口目录在 env.html，健康检测明细在 health.html，能力开关与待开通修复在系统设置，本页均不重复。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc, icoHtml = S.icoHtml, stTag = S.stTag, stText = S.stText,
    healthState = S.healthState, HEALTH_KEYS = S.HEALTH_KEYS;
  const M = window.OW_DATASOURCE || { channels: [], sources: [], groups: [], caps: [] };

  /* 状态排序：取最差的一项（多健康键时暴露问题，而不是被 ok 掩盖）；unconfigured 未配置灰、disabled 已关闭最末 */
  const RANK = { ok: 5, unknown: 4, snapshot: 3, degraded: 3, paused: 3, unconfigured: 2, down: 1, error: 1, offline: 1, expired: 1, disabled: 0 };
  const ALL_TXT = '↻ 全部刷新（九组）';
  let chFilter = '', query = '';
  const BRIDGE = { on: false };
  let BUSY = false;

  function chTag(id) {
    const c = M.channelOf(id);
    return c ? '<span class="tag ' + (c.cls || 'b') + '">' + icoHtml(c.ico) + esc(c.short) + '</span>' : '';
  }
  function chStyle(cls) {
    const m = { blue: ['var(--blue-soft)', 'var(--blue)'], purple: ['var(--purple-soft)', 'var(--purple)'],
      green: ['var(--green-soft)', 'var(--green)'], amber: ['var(--amber-soft)', 'var(--amber)'],
      b: ['var(--brand-soft)', 'var(--brand-ink)'], tbd: ['#fffaf3', '#a8620e'] };
    return m[cls] || ['var(--line-2)', 'var(--ink-3)'];
  }
  function pageOf(id) { return (S.PAGES || []).filter(function (p) { return p.id === id; })[0] || null; }

  /* ---------------- 通道管理卡 ---------------- */
  function renderChannels() {
    const n = {};
    M.sources.forEach(function (s) { (s.ch || []).forEach(function (c) { n[c] = (n[c] || 0) + 1; }); });
    document.getElementById('dsCount').textContent = M.sources.length + ' 个数据源 · ' + M.channels.length + ' 类通道 · 注册表版本 ' + M.version;
    document.getElementById('dsChannels').innerHTML = M.channels.map(function (c) {
      const st = chStyle(c.cls);
      const mgmt = (c.mgmt || []).map(function (m) {
        return '<div class="tsub"><span style="font-weight:650">' + esc(m.k) + '：</span>' + esc(m.v) + '</div>';
      }).join('');
      return '<div class="card ins"><div class="num" style="background:' + st[0] + ';color:' + st[1] + '">' + (n[c.id] || 0) + '</div>'
        + '<div style="min-width:0"><h4>' + icoHtml(c.ico) + ' ' + esc(c.name) + '</h4>'
        + '<p>' + esc(c.desc) + '</p>'
        + '<div class="tsub"><span style="font-weight:650">凭据：</span>' + esc(c.auth) + '</div>'
        + mgmt + '</div></div>';
    }).join('');
  }

  /* ---------------- 刷新组管理 ---------------- */
  function grpHks(grpId) {
    const keys = [];
    M.sources.forEach(function (s) {
      if (s.grp === grpId) (s.hk || []).forEach(function (k) { if (k && keys.indexOf(k) < 0) keys.push(k); });
    });
    return keys;
  }
  function grpState(grpId) {
    const keys = grpHks(grpId);
    if (!keys.length) return { st: 'unknown', at: '—' };
    let worst = null, at = '';
    keys.forEach(function (k) {
      const s = healthState(k) || { status: 'unknown', at: '' };
      if (!worst || (RANK[s.status] || 0) < (RANK[worst.status] || 0)) worst = s;
      if (s.at && s.at > at) at = s.at;
    });
    return { st: worst.status, at: at || '—' };
  }
  /* 组级能力门：注册表 grp 挂到该组的 cap 全部未就绪 → unconfigured / 全部显式关闭 → disabled */
  function grpCapState(grpId) {
    const cs = (M.caps || []).filter(function (c) { return c.grp === grpId; });
    if (!cs.length) return null;
    const states = cs.map(function (c) { return S.capState(c.id); });
    if (states.every(function (s) { return s === 'disabled'; })) return 'disabled';
    return states.every(function (s) { return s !== 'ok'; }) ? 'unconfigured' : null;
  }
  function grpCapFix(grpId) {
    const c = (M.caps || []).filter(function (x) { return x.grp === grpId && S.capState(x.id) !== 'ok'; })[0];
    if (!c) return '';
    const m = S.capMissing(c.id)[0];
    return m ? (m.name + (m.fix ? ' — ' + m.fix : '')) : '已在设置中关闭';
  }
  /* 刷新组动作是原子能力（可关闭）：关闭后按钮禁用，点击不再触达桥 */
  function rfrOn() { return !S.atom || S.atom.enabled('refresh-group'); }
  function renderGroups() {
    document.getElementById('dsGroups').innerHTML = M.groups.map(function (g) {
      const n = M.sources.filter(function (s) { return s.grp === g.id; }).length;
      const gcs = grpCapState(g.id);
      const st = gcs ? { st: gcs, at: '能力未就绪 · ' + grpCapFix(g.id) } : grpState(g.id);
      return '<div class="card pad">'
        + '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b class="mono">' + esc(g.id) + '</b>'
        + '<span class="tag green">' + n + ' 源</span>'
        + (g.id === 'ops' ? '<span class="tag amber">花 LLM 费</span>' : '')
        + stTag(st.st) + '</div>'
        + '<p style="font-size:var(--fs-sub);color:var(--ink-3);margin:6px 0 0">' + esc(g.d) + '</p>'
        + '<div class="tsub mono">' + esc(S.fresh.note(g.id) || g.id) + '</div>'
        + '<div class="tsub">最近检测 ' + esc(st.at) + '</div>'
        + '<div style="margin-top:10px"><button type="button" class="rfbtn" data-grp="' + esc(g.id) + '"'
        + (BUSY || !rfrOn() ? ' disabled' : '') + (!rfrOn() ? ' title="刷新组动作能力已关闭（系统设置 · 能力与页面）"' : '') + '>↻ 刷新本组</button></div>'
        + '</div>';
    }).join('');
  }
  /* 待开通清单已收敛到系统设置「能力」：此处不再重复只读视图 */
  function runRefresh(grp) {
    if (BUSY) return;
    if (!rfrOn()) { alert('刷新组动作能力已关闭：在「系统设置 · 能力与页面」中开启后重试'); return; }
    if (!BRIDGE.on) {
      S.fresh.offlineBar(true);
      return;
    }
    const cost = !grp || grp === 'ops' ? '\n注意：包含 ops 组的外部大模型调用，会产生 API 费用。' : '';
    if (!confirm('经本地触发桥执行 refresh' + (grp ? ' -- --only ' + grp : '（九组全部，最长 40 分钟）') + '？' + cost + '\n执行期间锁定其他刷新动作，完成后页面自动重载。')) return;
    BUSY = true;
    const btns = document.querySelectorAll('.rfbtn');
    for (let i = 0; i < btns.length; i++) btns[i].disabled = true;
    const clicked = document.querySelector('.rfbtn[data-grp="' + (grp || '') + '"]');
    if (clicked) { clicked.dataset.orig = clicked.textContent; clicked.textContent = '刷新中…'; }
    S.atom.refreshGroup(grp).then(function (j) {
      if (j && j.ok) { alert('刷新完成，页面将重新加载。'); location.reload(); return; }
      BUSY = false;
      renderGroups();
      const all = document.getElementById('dsAllRfr');
      if (all) { all.disabled = false; all.textContent = ALL_TXT; }
      alert('刷新失败：' + (j && j.offline ? '本地桥已离线，请改走终端命令' : ((j && j.note) || '未知错误')));
    });
  }

  /* ---------------- 定时任务（监督器 + 常驻 worker + 远端 QoderWake） ----------------
   * 桥在线：GET /schedule（状态与当前节奏配置）+ GET /report/automations（远端日报任务，SSH 读有缓存）。
   * 桥离线：仍用共享注册表渲染 17 组 TTL 只读清单；设置区隐藏，不装样子。 */
  const SCH = { data: null, remote: null, remoteNote: '', busy: null, msg: {} };
  /* 页面可编辑项的分钟区间（与服务端 sanitize 钳制同口径；越界保存会被服务端夹紧） */
  const SCH_BOUNDS = {
    dingtalkToday: [0.5, 60], wechat: [0.5, 60], dingtalkTaskAi: [1, 60],
    dingtalkDttask: [1, 60], reply: [0.25, 60], triage: [1, 120]
  };
  function fmtMin(ms) {
    const n = Number(ms);
    if (!isFinite(n) || n <= 0) return '—';
    if (n < 60000) return Math.round(n / 1000) + ' 秒';
    const m = n / 60000;
    return (Number.isInteger(m) ? m : Math.round(m * 10) / 10) + ' 分钟';
  }
  function schInp(attrs, val, opt) {
    opt = opt || {};
    return '<input ' + attrs + ' type="number" min="' + opt.min + '" max="' + opt.max + '"' + (opt.step ? ' step="' + opt.step + '"' : '')
      + ' value="' + esc(val) + '" placeholder="' + esc(opt.ph || '') + '"'
      + ' style="width:' + (opt.w || 96) + 'px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"'
      + (SCH.busy || opt.dis ? ' disabled' : '') + ' spellcheck="false"/>';
  }
  function schSel(attrs, cur, opts) {
    return '<select ' + attrs + ' style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px;width:96px"'
      + (SCH.busy ? ' disabled' : '') + '>'
      + opts.map(function (o) { return '<option value="' + o[0] + '"' + (cur === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('')
      + '</select>';
  }
  function schMsg(k) {
    const m = SCH.msg[k];
    if (!m) return '';
    return ' <span style="font-size:var(--fs-sub);color:' + (m.ok ? 'var(--green,#2a7f2a)' : '#b45309') + '">' + esc(m.t) + '</span>';
  }
  function schSaveBtn(k, label) {
    return '<div style="margin-top:12px"><button type="button" class="btn primary sm" data-ssave="' + k + '"' + (SCH.busy ? ' disabled' : '') + '>'
      + (SCH.busy === k ? '保存中…' : (label || '保存')) + '</button>' + schMsg(k) + '</div>';
  }
  function schRunTag(st) {
    if (!st) return '<span class="tag tbd">未知</span>';
    if (st.enabled === false) return '<span class="tag tbd">已关停</span>';
    if (st.running) return '<span class="tag green">运行中</span>';
    return '<span class="tag amber">待首轮</span>';
  }
  function schRunCell(st) {
    if (!st) return '—';
    const parts = [];
    if (st.halted) parts.push('<span style="color:#b45309" title="连续失败已达停摆阈值，' + esc(String(st.haltCooldownMs || 0)) + 'ms 后自动解除">已停摆</span>');
    if (st.lastOkAt) parts.push('上次成功 ' + esc(S.fresh.at(st.lastOkAt)));
    else if (st.lastRunAt) parts.push('上次尝试 ' + esc(S.fresh.at(st.lastRunAt)));
    if (st.nextAt) parts.push('下次 ' + esc(S.fresh.at(st.nextAt)));
    if (st.fails) parts.push('<span style="color:#b45309">连败 ' + esc(String(st.fails)) + '</span>');
    if (st.lastError) parts.push('<span style="color:#b45309" title="' + esc(st.lastError) + '">有错误</span>');
    return parts.length ? parts.join(' · ') : '尚无记录';
  }
  /* 离线兜底：共享注册表也能给出 17 组的 TTL / 节奏 / 是否自动，只有运行状态拿不到 */
  function schGroupRows() {
    if (SCH.data && SCH.data.supervisor && SCH.data.supervisor.rows && SCH.data.supervisor.rows.length) return SCH.data.supervisor.rows;
    return (M.freshIds ? M.freshIds() : []).map(function (g) {
      const e = M.freshEntry(g) || {};
      return { group: g, label: e.label || g, ttlMs: e.ttlMs || null, note: e.note || '', auto: !!e.auto, cost: e.cost === 'high', state: 'unknown', at: '', fails: 0 };
    });
  }
  const ST_LABEL = { ok: '', warn: '临期', hard: '已过期', stale: '已过期', unknown: '', fresh: '新鲜' };
  function schGroupsSec() {
    const rows = schGroupRows();
    const autoCfg = SCH.data ? (SCH.data.groupAuto || {}) : {};
    const editable = !!SCH.data;
    const body = rows.map(function (r) {
      const regAuto = M.freshIsAuto ? M.freshIsAuto(r.group) : r.auto;
      const on = autoCfg[r.group] !== false;
      const cad = r.ttlMs ? fmtMin(r.ttlMs) : (S.fresh.cadence(r.group) || '—');
      const stl = ST_LABEL[r.state] || '';
      const sw = !regAuto
        ? '<span class="tag tbd">按需手动</span>'
        : '<label class="st-sw"><input type="checkbox" data-sg="' + esc(r.group) + '"' + (on ? ' checked' : '') + (editable && !SCH.busy ? '' : ' disabled') + '/>' + (on ? '参与' : '停用') + '</label>';
      return '<tr><td><b>' + esc(r.label || r.group) + '</b> <span class="mono" style="color:var(--ink-4)">' + esc(r.group) + '</span>'
        + (r.cost ? ' <span class="tag amber">花费高</span>' : '')
        + '<div class="tsub">' + esc(r.note || '') + '</div></td>'
        + '<td><span class="mono">' + esc(cad) + '</span></td>'
        + '<td>' + (stl ? '<span class="tag ' + (stl === '临期' ? 'amber' : stl === '已过期' ? 'red' : 'green') + '">' + stl + '</span>' : '<span class="tag green">正常</span>')
          + '<div class="tsub">' + esc(r.at || '—') + (r.fails ? ' · 连败 ' + esc(String(r.fails)) : '') + '</div></td>'
        + '<td style="text-align:right">' + sw + '</td></tr>';
    }).join('');
    return '<div class="card pad st-sec" id="sch-groups"><h3>数据更新节奏（17 组 TTL）</h3>'
      + '<div class="sub">TTL 是全站唯一口径（assets/models/datasource-model.js，前后端同一张表），页面不改时长；「参与」关闭后该组不再被自动补刷挑中，全量刷新也会跳过（与系统设置「数据更新」同一份配置）。「按需手动」的组构建成本高或由宿主产出，只提供手动刷新。</div>'
      + '<table class="st-users"><thead><tr><th>刷新组</th><th>TTL 节奏</th><th>当前状态</th><th style="text-align:right">参与自动更新</th></tr></thead><tbody>' + body + '</tbody></table>'
      + (editable ? schSaveBtn('groups', '保存组开关') : '<div class="tsub" style="margin-top:10px">本地桥离线：只读展示；启动本地服务后可改组开关。</div>')
      + '</div>';
  }
  function schSupSec() {
    if (!SCH.data) {
      return '<div class="card pad st-sec" id="sch-sup"><h3>数据自动补刷监督器</h3><div class="sub">按各组 TTL 巡检过期快照，自动挑一组补刷（与手动刷新共用 BUSY 与刷新锁）。</div>'
        + '<div class="tsub">本地桥离线：状态与设置不可用。启动：<code>launchctl kickstart -k gui/$(id -u)/com.open-workbench.bridge</code></div></div>';
    }
    const d = SCH.data.supervisor, c = d.conf, st = d.state || {};
    const line = ['巡检周期 ' + fmtMin(c.intervalMs), '允许时段 ' + String(c.activeFrom).padStart(2, '0') + ':00–' + String(c.activeTo).padStart(2, '0') + ':00',
      '今日已自动补刷 ' + (st.dayCount != null ? st.dayCount : '—') + '/' + c.maxAutoPerDay];
    if (st.globalFails) line.push('全局连败 ' + st.globalFails);
    if (d.envOff) line.push('env 强制关停（OW_STALE=off）');
    return '<div class="card pad st-sec" id="sch-sup"><h3>数据自动补刷监督器</h3>'
      + '<div class="sub">按各组 TTL 巡检过期快照，自动挑一组补刷（与手动刷新共用 BUSY 与刷新锁）；连续失败会熔断停摆，冷却后自动解除。</div>'
      + '<div class="st-row"><b>状态</b><div>' + schRunTag(st) + ' <span class="tsub">' + esc(line.join(' · ')) + (st.lastGroup ? ' · 最近补刷 ' + esc(st.lastGroup) : '') + '</span></div><span>' + schRunCell(st) + '</span></div>'
      + '<div class="st-row"><b>监督器开关</b><div>' + schSel('data-ssup="mode"', c.mode === 'off' ? 'off' : 'auto', [['auto', '自动补刷'], ['off', '关停']])
        + '<div class="tsub">关停后快照过期只提示不补刷，手动刷新不受影响</div></div><span></span></div>'
      + '<div class="st-row"><b>巡检周期（分钟）</b><div>' + schInp('data-ssup="intervalMin"', c.intervalMs / 60000, { min: 1, max: 60, step: 1 }) + '<div class="tsub">判过期是纯本地读文件，5 分钟即可；改后下一轮生效</div></div><span></span></div>'
      + '<div class="st-row"><b>允许时段（本地时）</b><div>'
        + schInp('data-ssup="from"', c.activeFrom, { min: 0, max: 23, w: 72 }) + ' – ' + schInp('data-ssup="to"', c.activeTo, { min: 1, max: 24, w: 72 })
        + '<div class="tsub">时段外不自动补刷（夜间静默）；结束不含（22 = 到 22:00）</div></div><span></span></div>'
      + '<div class="st-row"><b>每日自动补刷上限</b><div>' + schInp('data-ssup="day"', c.maxAutoPerDay, { min: 5, max: 200 }) + '<div class="tsub">控外部 API 消耗；手动刷新不计入</div></div><span></span></div>'
      + '<div class="st-row"><b>单组每小时上限</b><div>' + schInp('data-ssup="hour"', c.maxPerGroupPerHour, { min: 1, max: 10 }) + '<div class="tsub">防止某组反复失败时空转</div></div><span></span></div>'
      + '<div class="st-row"><b>两次补刷最小间隔（分钟）</b><div>' + schInp('data-ssup="gap"', c.minGapMs / 60000, { min: 0.5, max: 60, step: 0.5 }) + '<div class="tsub">相邻两次自动补刷的全局最小间隔</div></div><span></span></div>'
      + schSaveBtn('sup')
      + '</div>';
  }
  function schWorkersSec() {
    if (!SCH.data) return '';
    const pollers = (SCH.data.pollers || []).map(function (p) {
      const b = SCH_BOUNDS[p.id] || [0.25, 120];
      const ivMin = p.conf.intervalMs ? p.conf.intervalMs / 60000 : '';
      const envTag = p.envOff ? ' <span class="tag tbd" title="环境变量 ' + esc(p.env) + '=off，页面改不动">env 强制关停</span>' : '';
      const masterNote = p.master && (SCH.data.pollers.filter(function (x) { return x.id === p.master; })[0] || {}).conf;
      const depNote = (masterNote && masterNote.mode === 'off') ? '<div class="tsub" style="color:#b45309">随「待回复聚合」关停而停用</div>' : '';
      const ctrl = p.envOff ? '<span class="tsub">由环境变量控制</span>'
        : '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:flex-end">'
          + schSel('data-swm="' + esc(p.id) + '"', p.conf.mode === 'off' ? 'off' : 'auto', [['auto', '自动'], ['off', '关停']])
          + schInp('data-swi="' + esc(p.id) + '"', ivMin, { min: b[0], max: b[1], step: 0.5, ph: '分钟' })
          + '</div>';
      return '<tr><td><b>' + esc(p.name) + '</b>' + (p.cost ? ' <span class="tag amber">花模型费</span>' : '') + envTag
        + '<div class="tsub">' + esc(p.desc) + '</div>'
        + '<div class="tsub mono">' + esc('config.' + p.confKey + (p.env ? ' · env ' + p.env : '')) + '</div>' + depNote + '</td>'
        + '<td style="text-align:right">' + ctrl + '</td>'
        + '<td>' + schRunTag(p.state) + '<div class="tsub">' + schRunCell(p.state) + '</div></td></tr>';
    }).join('');
    const ro = (SCH.data.readonly || []).map(function (r) {
      return '<tr><td><b>' + esc(r.name) + '</b> <span class="tag tbd">只读</span><div class="tsub">' + esc(r.desc) + '</div></td>'
        + '<td style="text-align:right"><span class="tsub">事件 / 固定节奏</span></td>'
        + '<td>' + schRunTag(r.state) + '<div class="tsub">' + schRunCell(r.state) + '</div></td></tr>';
    }).join('');
    return '<div class="card pad st-sec" id="sch-workers"><h3>常驻 worker（桥内轮询任务）</h3>'
      + '<div class="sub">周期单位为分钟；保存即生效——worker 每轮重读配置，被「关停」过的会在保存后自动拉起，无需重启桥。花模型费的两项有各自的省成本设计（无新内容自动跳过）。</div>'
      + '<table class="st-users"><thead><tr><th>任务</th><th style="text-align:right">开关 / 周期</th><th>运行状态</th></tr></thead><tbody>' + pollers + ro + '</tbody></table>'
      + schSaveBtn('workers', '保存 worker 设置')
      + '</div>';
  }
  const REMOTE_KEY_T = { draft: '日报初稿', submit: '日报提交', weekly: '双周报' };
  function schRemoteSec() {
    let inner = '';
    if (!BRIDGE.on) {
      inner = '<div class="tsub">本地桥离线：远端任务状态不可用。这些任务的排程在 ECS QoderWake 上，与本机桥无关。</div>';
    } else if (SCH.remote && SCH.remote.ok) {
      inner = '<div class="grid" style="grid-template-columns:repeat(3,1fr)">' + (SCH.remote.jobs || []).map(function (j) {
        return '<div class="card ins"><div class="num" style="background:var(--blue-soft);color:var(--blue)">' + esc(REMOTE_KEY_T[j.key] || j.key) + '</div>'
          + '<div style="min-width:0"><h4>' + esc(j.name || j.key) + ' ' + (j.enabled ? '<span class="tag green">启用</span>' : '<span class="tag tbd">停用</span>') + '</h4>'
          + (j.cond ? '<p>' + esc(j.cond) + '</p>' : '')
          + '<div class="tsub">上次：' + esc(j.lastStatus || '—') + (j.lastAt ? ' · ' + esc(j.lastAt) : '') + '</div>'
          + '<div class="tsub">下次：' + esc(j.nextAt || '—') + '</div>'
          + '<div class="tsub mono">' + esc(j.id) + '</div></div></div>';
      }).join('') + '</div>'
        + '<div class="tsub" style="margin-top:8px">编辑排程 / 触发条件需在 ECS 上改 QoderWake automation（<code>qoderwake automation</code>）；日周报正文与手动触发见 <a href="report.html">日周报页 →</a></div>';
    } else if (SCH.remote) {
      inner = '<div class="tsub">' + esc((SCH.remote && SCH.remote.note) || '未配置远端日报任务（daily_report.json remote 段）；不影响本机定时任务。') + '</div>';
    } else {
      inner = '<div class="tsub">读取中…（经 SSH 查询 ECS QoderWake，首次可能要十几秒）</div>';
    }
    return '<div class="card pad st-sec" id="sch-remote"><h3>远端定时任务（ECS QoderWake）</h3>'
      + '<div class="sub">日周报三任务跑在 ECS 上：初稿生成 / 定时提交 / 双周报生成。此处只读汇总，改动在 ECS 侧。</div>' + inner + '</div>';
  }
  function renderSchedule() {
    const el = document.getElementById('dsSchedule');
    if (!el) return;
    el.innerHTML = schSupSec() + schGroupsSec() + schWorkersSec() + schRemoteSec();
  }
  function schCollect(k) {
    const root = document;
    const num = function (sel, lo, hi, label) {
      const el = root.querySelector(sel);
      if (!el) return null;
      const v = parseFloat(el.value);
      if (!isFinite(v) || v < lo || v > hi) return { err: label + ' 需在 ' + lo + '–' + hi + ' 之间' };
      return v;
    };
    if (k === 'sup') {
      const mode = (root.querySelector('[data-ssup="mode"]') || {}).value || 'auto';
      const g = function (n, lo, hi, label) { const v = num('[data-ssup="' + n + '"]', lo, hi, label); return v && v.err ? v : v; };
      const iv = g('intervalMin', 1, 60, '巡检周期'); if (iv && iv.err) return { err: iv.err };
      const from = g('from', 0, 23, '起始时'); if (from && from.err) return { err: from.err };
      const to = g('to', 1, 24, '结束时'); if (to && to.err) return { err: to.err };
      if (from != null && to != null && from >= to) return { err: '允许时段起始需早于结束' };
      const day = g('day', 5, 200, '每日上限'); if (day && day.err) return { err: day.err };
      const hour = g('hour', 1, 10, '单组每小时上限'); if (hour && hour.err) return { err: hour.err };
      const gap = g('gap', 0.5, 60, '最小间隔'); if (gap && gap.err) return { err: gap.err };
      return { stale: {
        mode: mode,
        intervalMs: Math.round(iv * 60000), activeFrom: Math.round(from), activeTo: Math.round(to),
        maxAutoPerDay: Math.round(day), maxPerGroupPerHour: Math.round(hour), minGapMs: Math.round(gap * 60000)
      } };
    }
    if (k === 'workers') {
      const patch = {};
      (SCH.data.pollers || []).forEach(function (p) {
        const mEl = root.querySelector('[data-swm="' + p.id + '"]');
        const iEl = root.querySelector('[data-swi="' + p.id + '"]');
        const b = SCH_BOUNDS[p.id] || [0.25, 120];
        const seg = {};
        if (mEl && mEl.value) seg.mode = mEl.value;
        if (iEl && iEl.value !== '') {
          const v = parseFloat(iEl.value);
          if (!isFinite(v) || v < b[0] || v > b[1]) { patch.err = p.name + ' 周期需在 ' + b[0] + '–' + b[1] + ' 分钟之间'; return; }
          seg.intervalMs = Math.round(v * 60000);
        }
        if (!Object.keys(seg).length) return;
        if (p.confKey === 'replyAi') patch.replyAi = Object.assign({}, patch.replyAi, seg);
        else if (p.confKey === 'replyAi.triage') patch.replyAi = Object.assign({}, patch.replyAi, { triage: Object.assign({}, (patch.replyAi || {}).triage, seg) });
        else patch[p.confKey] = seg;
      });
      if (patch.err) return { err: patch.err };
      return { replyAi: patch.replyAi, dingtalkToday: patch.dingtalkToday, wechatLive: patch.wechatLive, dingtalkTaskAi: patch.dingtalkTaskAi, dingtalkDttask: patch.dingtalkDttask };
    }
    if (k === 'groups') {
      const groups = {};
      document.querySelectorAll('[data-sg]').forEach(function (i) { groups[i.dataset.sg] = i.checked; });
      return { refresh: { groups: groups } };
    }
    return {};
  }
  function schSave(k) {
    if (SCH.busy) return;
    if (!BRIDGE.on) { S.fresh.offlineBar(true); return; }
    const patch = schCollect(k);
    if (patch.err) { SCH.msg[k] = { ok: false, t: patch.err }; renderSchedule(); return; }
    SCH.busy = k; SCH.msg[k] = null;
    renderSchedule();
    S.bridge.put('/config', patch).then(function (j) {
      SCH.busy = null;
      if (j && j.ok) { SCH.msg[k] = { ok: true, t: '已保存 · 改动下一轮生效' }; loadSchedule(); }
      else { SCH.msg[k] = { ok: false, t: (j && j.note) || '保存失败' }; renderSchedule(); }
    });
  }
  function loadSchedule() {
    renderSchedule();
    S.bridge.ping().then(function (on) {
      BRIDGE.on = !!on;
      const stEl = document.getElementById('dsSchSt');
      if (stEl) stEl.textContent = on ? '本地桥在线 · 可页面内设置' : '本地桥离线 · 只读汇总';
      if (!on) { SCH.data = null; SCH.remote = null; renderSchedule(); return; }
      S.bridge.get('/schedule').then(function (j) { SCH.data = j && j.ok ? j : null; renderSchedule(); });
      /* 远端任务走 SSH（桥侧 60s 缓存），给足超时；失败只影响远端卡，不影响本机区 */
      S.bridge.get('/report/automations', 95000).then(function (j) {
        SCH.remote = j || null;
        SCH.remoteNote = j && !j.ok ? ((j.code === 'unconfigured' ? '未配置：' : '') + (j.note || '')) : '';
        renderSchedule();
      });
    });
  }


  /* ---------------- 取数通道总表 ---------------- */
  function stCell(keys) {
    const list = (keys || []).filter(Boolean);
    if (!list.length) return '<span class="tag tbd">无探活</span>';
    const rows = list.map(function (k) {
      const s = healthState(k) || { status: 'unknown', detail: '', at: '—' };
      const hit = HEALTH_KEYS.filter(function (h) { return h.k === k; })[0];
      const ent = hit ? null : ((window.__SA_DATA__ && window.__SA_DATA__.syshealth || {})[k] || (window.__SYS_STATUS__ || {})[k]);
      return { name: hit ? hit.name : (ent && ent.name) || k, s: s };
    }).sort(function (a, b) { return (RANK[a.s.status] || 0) - (RANK[b.s.status] || 0); });
    const tip = rows.map(function (r) {
      return r.name + '：' + stText(r.s.status) + (r.s.detail ? '（' + r.s.detail + '）' : '') + ' · ' + (r.s.at || '—');
    }).join('\n');
    return '<span title="' + esc(tip) + '">' + stTag(rows[0].s.status) + '</span>'
      + '<div class="tsub">' + esc(rows[0].s.at || '—') + (rows.length > 1 ? ' · ' + rows.length + ' 项取最差' : '') + '</div>';
  }
  function pagesCell(ids) {
    const list = (ids || []).filter(Boolean);
    if (!list.length) return '<span class="dim">—</span>';
    return '<div style="display:flex;gap:4px;flex-wrap:wrap">' + list.map(function (id) {
      const p = pageOf(id);
      return p
        ? '<a class="tag blue" href="' + esc(S.safeUrl(p.file)) + '" style="text-decoration:none">' + esc(p.t) + '</a>'
        : '<span class="tag tbd">' + esc(id) + '</span>';
    }).join('') + '</div>';
  }
  function match(s) {
    if (chFilter && (s.ch || []).indexOf(chFilter) < 0) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const hay = [s.sys, s.via, s.api, s.snap, s.cmd, s.note, s.auth, s.grp,
      (s.globals || []).join(' '), (s.pages || []).join(' '),
      (s.ch || []).map(function (c) { const x = M.channelOf(c); return x ? x.name + ' ' + x.short : c; }).join(' ')
    ].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  }
  function renderChips() {
    const n = {};
    M.sources.forEach(function (s) { (s.ch || []).forEach(function (c) { n[c] = (n[c] || 0) + 1; }); });
    document.getElementById('dsChips').innerHTML =
      '<button class="chip' + (chFilter ? '' : ' active') + '" data-ch="">全部<span class="c">' + M.sources.length + '</span></button>'
      + M.channels.map(function (c) {
        return '<button class="chip' + (chFilter === c.id ? ' active' : '') + '" data-ch="' + esc(c.id) + '">' + esc(c.short) + '<span class="c">' + (n[c.id] || 0) + '</span></button>';
      }).join('');
  }
  function renderTable() {
    const rows = M.sources.filter(function (s) { return match(s) && (!s.cap || S.cap(s.cap)); });
    document.getElementById('dsBody').innerHTML = rows.map(function (s) {
      const globals = (s.globals || []).length ? '<div class="tsub mono">' + esc(s.globals.join(' · ')) + '</div>' : '';
      return '<tr>'
        + '<td class="wc" style="min-width:230px"><b>' + icoHtml(s.ico) + ' ' + esc(s.sys) + '</b>'
          + (s.note ? '<div class="tsub" style="white-space:normal;line-height:1.6">' + esc(s.note) + '</div>' : '') + '</td>'
        + '<td><div style="display:flex;gap:4px;flex-wrap:wrap">' + (s.ch || []).map(chTag).join('') + '</div></td>'
        + '<td class="wc" style="min-width:300px"><span class="mono" style="font-weight:650;color:var(--ink-2)">' + esc(s.via) + '</span>'
          + '<div class="tsub" style="white-space:normal;line-height:1.6">' + esc(s.api) + '</div>'
          + '<div class="tsub" style="white-space:normal">凭据：' + esc(s.auth) + '</div></td>'
        + '<td class="wc" style="min-width:190px"><span class="mono">' + esc(s.snap) + '</span>' + globals + '</td>'
        + '<td class="wc">' + (s.grp ? '<span class="tag green">' + esc(s.grp) + ' 组</span>' : '<span class="tag tbd">不进 refresh</span>')
          + '<div class="tsub mono" style="white-space:normal">' + esc(s.cmd) + '</div></td>'
        + '<td>' + pagesCell(s.pages) + '</td>'
        + '<td>' + stCell(s.hk) + '</td>'
        + '</tr>';
    }).join('') || '<tr><td colspan="7" class="dim" style="text-align:center;padding:20px">无匹配数据源</td></tr>';
  }

  /* ---------------- 数据契约与口径 ---------------- */
  function renderNote() {
    const el = document.getElementById('dsNote');
    const groups = {};
    M.sources.forEach(function (s) { if (s.grp) (groups[s.grp] = groups[s.grp] || []).push(s.sys); });
    el.innerHTML =
      '<b>数据契约</b>：每页 <code>&lt;head&gt;</code> 用 <code>&lt;script src="data/*.js"&gt;</code> 注入 <code>window.__XXX__</code> 全局量，'
      + '<code>onerror</code> 置 <code>window.__XXX_ERR__</code> 让页面按缺失降级。所有数据文件原子写（<code>.tmp</code> → <code>renameSync</code>），'
      + '每份都盖 <code>_owner</code>（empId / nick / at），与当前登录用户不一致时页面顶部告警。'
      + '打开页面零请求零等待——现场探测只发生在数据更新进程里（过期由本地服务自动补）。<br>'
      + '<b>刷新组</b>（九组各自独立降级，单组失败不影响其余组，退出码仍为 0）：'
      + Object.keys(groups).map(function (g) { return '<code>' + esc(g) + '</code>（' + groups[g].length + ' 源）'; }).join(' · ') + '。<br>'
      + '<b>凭据红线</b>：Chrome Cookie 只在 Python 侧内存里拼请求头，绝不打印 / 落盘；Node 不碰凭据。'
      + 'Basic Auth / API Key / SSH 密钥经 <code>tools/credctl.js</code> 加密托管（AES-256-GCM，<code>~/.open-workbench/</code>，刻意在站点目录之外），值不入页面、不入数据文件、不入 git。<br>'
      + '<b>隐私边界</b>：钉群消息只在更新进程内存中流转，落盘仅存 AI 概要 / 机会 / 风险 / 待办与计数，不存消息原文；钉钉日志摘录 ≤120 字。<br>'
      + '<b>写通道</b>：全站只有两条对外部系统的写——CRD OKR 回写（<code>tools/sync/okr_write.py</code>）与钉钉 AI 表格 upsert。'
      + '两者都必须逐项人工确认（本地桥 <code>/sync-dry</code> → <code>/sync-confirm</code>），不自动跳过任何一步。<br>'
      + '<b>口径红线</b>：不报价 · DTU 不透卡型 · POC 不对客；战役口径（FBI 1842553，山东区域 44 户）/ 述职池口径 / BI detail-166 全产品口径三套不可相加。';
  }

  S.boot(function () {
    S.panelTabs('#dsRoot', { persist: 'datasource' });
    renderChannels();
    renderChips();
    renderGroups();
    renderTable();
    renderNote();
    renderSchedule();
    loadSchedule();
    /* 全部刷新按钮在 HTML 里静态渲染：能力关闭时直接禁用，避免点了才提示 */
    const allRfr = document.getElementById('dsAllRfr');
    if (allRfr && !rfrOn()) { allRfr.disabled = true; allRfr.title = '刷新组动作能力已关闭（系统设置 · 能力与页面）'; }
    document.addEventListener('click', function (e) {
      const b = e.target.closest('[data-ssave]');
      if (!b || b.disabled) return;
      schSave(b.dataset.ssave);
    });
    document.getElementById('dsChips').addEventListener('click', function (e) {
      const b = e.target.closest('.chip[data-ch]');
      if (!b) return;
      chFilter = b.dataset.ch;
      renderChips();
      renderTable();
    });
    const q = document.getElementById('dsQ');
    q.addEventListener('input', function () { query = q.value; renderTable(); });
    document.addEventListener('click', function (e) {
      const b = e.target.closest('.rfbtn');
      if (!b || b.disabled) return;
      runRefresh(b.dataset.grp || null);
    });
    /* 桥探测结果只改提示文案；按钮点击时再读 BRIDGE.on，离线即降级为终端命令 */
    S.bridge.ping().then(function (on) {
      BRIDGE.on = !!on;
      const el = document.getElementById('dsBridgeSt');
      if (el) el.textContent = on ? '本地桥在线 · 可页面内一键刷新' : '本地桥离线 · 点击按钮给出终端命令';
    });
  });
})();
