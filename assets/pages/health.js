/* 系统健康：会话与 Cookie（当前账号 + OA 登录态 + 逐平台判活）/ CLI 登录态 / MCP 连接器 / Agent 应用 / 凭据托管
   全部由 data/health.js 快照驱动（window.__SA_HEALTH__）；本地桥在线时可逐类现场重检与接入 MCP。
   CLI / Cookie 域 / Agent 的接入走自动扫描＋开关（config.integrations）：已接入默认开、
   新发现默认关且默认隐藏，展开「接入管理」可开可关。四类之外的旧检测项（Chrome CDP /
   QoderWake daemon / 自定义服务探针 / 案例库）已移出本页，状态仍可在 env.html 与 datasource.html 查到。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc, stColor = S.stColor, stText = S.stText, stTag = S.stTag,
    icoHtml = S.icoHtml;
  const MODEL = window.OW_DATASOURCE || null;
  let H = window.__SA_HEALTH__ || null;
  const BUSY = {};

  function H0() { return H || window.__SA_HEALTH__ || null; }
  function ago(ts) { return ts ? S.relAge(String(ts).replace(' ', 'T')).text : '—'; }
  function dot(st) { return '<span class="d" style="background:' + stColor(st === 'unknown' || st === 'unauthorized' ? 'unconfigured' : st) + '"></span>'; }
  /* 本地服务离线提示：不做假动作，出路统一指向顶栏灰条（含可复制的修复命令） */
  function offlineHint(what) {
    return '<div class="pf-note">本地服务未运行，无法现场重检' + esc(what || '') + '。服务恢复后即可重试；启动方式见顶栏提示条。</div>';
  }
  /* 复制终端命令：file:// 双击打开时 clipboard API 可能被拒，退化为 execCommand */
  function copyText(text, done) {
    function fallback() {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok && done) done();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { if (done) done(); }, fallback);
    } else fallback();
  }

  /* ---------------- CLI 登录态 ---------------- */
  function renderCli() {
    const tb = document.getElementById('cliBody');
    if (!tb) return;
    const h = H0(), items = (h && h.cli) || [];
    const meta = document.getElementById('cliMeta');
    if (meta) meta.textContent = items.length
      ? items.filter(x => x.status === 'ok').length + '/' + items.length + ' 项登录态有效 · ' + ago(h.generatedAt)
      : '';
    if (!items.length) {
      tb.innerHTML = '<tr><td colspan="5" class="dim" style="white-space:normal">'
        + (h ? '未检测到任何已安装且已配置的 CLI（未装 / 未配置凭据的项整项隐藏）。' : '暂无健康检查结果 · 本地服务会自动更新。')
        + '</td></tr>';
      return;
    }
    tb.innerHTML = items.map(function (c) {
      const idn = (c.identity || []).map(function (x) { return '<span class="kv"><i>' + esc(x.label) + '</i>' + esc(x.value) + '</span>'; }).join('');
      const at = (c.checkedAt || '—') + '<span class="tsub">' + (c.ms != null ? c.ms + ' ms · ' : '') + ago(c.checkedAt) + '</span>';
      const fix = c.status === 'ok'
        ? '<span class="dim">—</span>'
        : esc(c.fix || '') + (c.fixCmd ? '<div class="tsub"><code>' + esc(c.fixCmd) + '</code><button type="button" class="btn xs" data-copy="' + esc(c.fixCmd) + '">复制</button></div>' : '');
      return '<tr>'
        + '<td style="font-weight:650">' + esc(c.name) + '<span class="tsub">' + esc(c.via || '') + '</span></td>'
        + '<td>' + stTag(c.status) + '</td>'
        + '<td class="wc">' + (idn || '<span class="dim">—</span>') + (c.note ? '<div class="tsub">' + esc(c.note) + '</div>' : '') + '</td>'
        + '<td class="dim">' + at + '</td>'
        + '<td class="wc dim">' + fix + '</td>'
        + '</tr>';
    }).join('');
  }

  /* ---------------- MCP 连接器（Qoder 连接器口径） ---------------- */
  const MCP_TAG = {
    ok: ['green', '已连接'], unauthorized: ['tbd', '需宿主授权'], degraded: ['amber', '降级'],
    error: ['red', '握手失败'], down: ['red', '不可达'], disabled: ['tbd', '已禁用'],
    unknown: ['tbd', '未握手'], unconfigured: ['tbd', '定义不完整']
  };
  function mcpTag(st) {
    const t = MCP_TAG[st] || ['tbd', stText(st) === st ? (st || '未知') : stText(st)];
    return '<span class="tag ' + t[0] + '">' + esc(t[1]) + '</span>';
  }
  const TR = { stdio: 'STDIO', http: 'HTTP', sse: 'SSE', unknown: '—' };
  function renderMcpSrcs(m) {
    const el = document.getElementById('mcpSrcs');
    if (!el) return;
    if (!m || !(m.sources || []).length) { el.innerHTML = ''; return; }
    const s = m.summary || {};
    el.innerHTML = '<div class="mcp-srcs">' + m.sources.map(function (x) {
      return '<button type="button" class="mcp-src' + (x.effective ? ' eff' : '') + (MCP_UI.src === x.role ? ' on' : '')
        + '" data-role="' + esc(x.role) + '" title="' + esc(x.shown) + ' · 点击筛选该来源登记的连接器，再点还原">'
        + '<b>' + esc(x.label) + '</b>' + (x.effective ? '<span class="tag green">生效宿主</span>' : '')
        + '<span class="n">' + (x.exists ? x.count + ' 个' : '未找到') + '</span>'
        + '<code>' + esc(x.shown) + '</code>' + (x.error ? '<span class="tsub">' + esc(x.error) + '</span>' : '')
        + '</button>';
    }).join('') + '</div>'
      + '<div class="mcp-sum">'
      + '<span><b>' + (s.total || 0) + '</b> 个连接器</span>'
      + '<span><b>' + (s.ok || 0) + '</b> 已连接 · <b>' + (s.tools || 0) + '</b> 个工具</span>'
      + '<span><b>' + (s.failed || 0) + '</b> 异常</span>'
      + (s.hostAuth ? '<span class="dim"><b>' + s.hostAuth + '</b> 个需宿主授权（HTTP 型，命令行不可验证）</span>' : '')
      + (s.notLoaded ? '<span class="warn"><b>' + s.notLoaded + '</b> 个未被生效宿主加载</span>' : '')
      + (s.disabled ? '<span><b>' + s.disabled + '</b> 已禁用</span>' : '')
      + (m.liveMs ? '<span class="dim">握手 ' + m.liveMs + ' ms' + (m.skipped ? ' · ' + m.skipped + ' 项超预算未检' : '') + '</span>' : '')
      + '</div>';
  }
  function mcpTarget(s) {
    if (s.command) return '<code>' + esc(s.command) + (s.args && s.args.length ? ' ' + esc(s.args.join(' ')) : '') + '</code>';
    if (s.url) return '<code>' + esc(s.url) + '</code>';
    return '<span class="dim">定义缺 command / url</span>';
  }
  function mcpCard(s, m) {
    const srcs = ((m || {}).sources) || [];
    const labelOf = function (r) {
      for (let i = 0; i < srcs.length; i++) if (srcs[i].role === r) return srcs[i].label;
      return r;
    };
    const acts = [];
    acts.push('<button type="button" class="btn xs" data-mcp="check" data-name="' + esc(s.name) + '">重新检测</button>');
    if (!s.effective && s.valid) {
      const from = (s.sources || [])[0];
      acts.push('<button type="button" class="btn xs primary" data-mcp="copy" data-name="' + esc(s.name) + '" data-from="' + esc(from || '') + '">接入生效宿主</button>');
    }
    if (s.valid && (s.sources || []).length) {
      acts.push('<button type="button" class="btn xs" data-mcp="toggle" data-name="' + esc(s.name) + '" data-role="' + esc(s.sources[0]) + '" data-op="' + (s.disabled ? 'enable' : 'disable') + '">' + (s.disabled ? '启用' : '禁用') + '</button>');
    }
    acts.push('<button type="button" class="btn xs" data-mcp="snippet" data-name="' + esc(s.name) + '">配置片段</button>');
    const env = (s.env || []).length
      ? '<div class="tsub">env：' + s.env.map(function (e) { return '<code>' + esc(e.name) + (e.secret ? '=***' : '') + '</code>'; }).join(' ') + '</div>' : '';
    const tools = (s.tools && s.tools.length)
      ? '<details class="mcp-tools"><summary>' + (s.toolCount || s.tools.length) + ' 个工具</summary><div>' + s.tools.map(function (t) { return '<code>' + esc(t) + '</code>'; }).join('') + '</div></details>'
      : (s.toolCount ? '<div class="tsub">' + s.toolCount + ' 个工具</div>' : '');
    const chips = (s.sources || []).map(function (r) {
      return '<span class="chip">' + esc(labelOf(r)) + '</span>';
    }).join('');
    return '<div class="mcp-c' + (s.effective ? '' : ' nl') + (s.disabled ? ' off' : '') + '">'
      + '<div class="mcp-h">' + dot(s.status) + '<b title="' + esc(s.name) + '">' + esc(s.name) + '</b>'
      + '<span class="mcp-tr">' + esc(TR[s.transport] || s.transport) + '</span>'
      + mcpTag(s.status)
      + (s.effective ? '' : '<span class="tag amber">未加载</span>')
      + '</div>'
      + '<div class="mcp-t">' + mcpTarget(s) + '</div>'
      + env
      + '<div class="mcp-m dim">' + esc(s.note || '') + (s.ms ? ' · ' + s.ms + ' ms' : '') + (s.checkedAt ? ' · ' + ago(s.checkedAt) : '') + '</div>'
      + tools
      + '<div class="mcp-from">' + chips + '</div>'
      + '<div class="mcp-a">' + acts.join('') + '</div>'
      + '<div class="mcp-msg" data-msg="' + esc(s.name) + '" hidden></div>'
      + '</div>';
  }
  /* 未连接连接器默认折叠：网格只出已连接项；展开看全部。
     来源卡（Qoder 宿主 / Open Workbench …）与搜索是筛选，与折叠叠加——未展开时筛选后仍只出已连接；
     宿主卡即生效清单里的已连接项，展开后看该来源全部 */
  const MCP_UI = { q: '', exp: false, src: '' };
  function mcpSrcLabel(m) {
    const srcs = ((m || {}).sources) || [];
    for (let i = 0; i < srcs.length; i++) if (srcs[i].role === MCP_UI.src) return srcs[i].label;
    return MCP_UI.src;
  }
  function mcpHay(s) {
    const t = MCP_TAG[s.status];
    return [s.name, s.transport, s.command, (s.args || []).join(' '), s.url, s.note,
      t ? t[1] : (s.status || ''), (s.sources || []).join(' ')].join(' ').toLowerCase();
  }
  /* 筛选（来源 + 搜索）后的集合；折叠态再取其中已连接项 */
  function mcpFiltered(servers) {
    let list = servers;
    if (MCP_UI.src) list = list.filter(function (s) { return (s.sources || []).indexOf(MCP_UI.src) >= 0; });
    const q = MCP_UI.q.trim().toLowerCase();
    if (q) list = list.filter(function (s) { return mcpHay(s).indexOf(q) >= 0; });
    return list;
  }
  function renderMcpGrid(m) {
    const grid = document.getElementById('mcpGrid');
    if (!grid) return;
    const servers = (m && m.servers) || [];
    const cnt = document.getElementById('mcpCount');
    if (!m || !servers.length) {
      if (cnt) cnt.textContent = '';
      grid.innerHTML = '<div class="pf-note">' + (H0() ? '未发现任何 MCP 连接器配置。' : '暂无健康检查结果 · 本地服务会自动更新。') + '</div>';
      return;
    }
    const list = mcpFiltered(servers);
    const vis = MCP_UI.exp ? list : list.filter(function (s) { return s.status === 'ok'; });
    if (cnt) cnt.textContent = '显示 ' + vis.length + ' / ' + servers.length + ' 个';
    if (!vis.length) {
      const filtered = MCP_UI.q.trim() || MCP_UI.src;
      grid.innerHTML = '<div class="pf-note">' + (!list.length
        ? (MCP_UI.q.trim()
          ? '无匹配「' + esc(MCP_UI.q.trim()) + '」的连接器。'
          : '「' + esc(mcpSrcLabel(m)) + '」来源下无连接器。')
        : (filtered ? '筛选范围内无已连接连接器；共 ' : '当前无已连接连接器；共 ')
          + list.length + ' 个未连接，点「展开未连接」查看。') + '</div>';
      return;
    }
    grid.innerHTML = vis.map(function (s) { return mcpCard(s, m); }).join('');
  }
  function renderMcpBar(m) {
    const bar = document.getElementById('mcpBar');
    if (!bar) return;
    const servers = (m && m.servers) || [];
    if (!m || !servers.length) { bar.hidden = true; bar.innerHTML = ''; renderMcpGrid(m); return; }
    const hid = servers.filter(function (s) { return s.status !== 'ok'; }).length;
    bar.hidden = false;
    bar.innerHTML = '<input class="ct-search" id="mcpSearch" type="search" value="' + esc(MCP_UI.q)
      + '" placeholder="搜索连接器：名称 / 命令 / 地址 / 备注" aria-label="搜索 MCP 连接器">'
      + '<button type="button" class="btn sm" id="mcpExpand"' + (hid ? '' : ' disabled') + '>'
      + (MCP_UI.exp ? '收起未连接' : '展开未连接') + (hid ? '（' + hid + '）' : '') + '</button>'
      + (MCP_UI.src ? '<button type="button" class="btn sm" id="mcpSrcClear">清除筛选：' + esc(mcpSrcLabel(m)) + '</button>' : '')
      + '<span class="hint" id="mcpCount"></span>';
    renderMcpGrid(m);
  }
  function renderMcp() {
    const grid = document.getElementById('mcpGrid');
    if (!grid) return;
    const h = H0(), m = (h && h.mcp) || null;
    const meta = document.getElementById('mcpMeta');
    renderMcpSrcs(m);
    if (m && (m.servers || []).length) {
      if (meta) meta.textContent = (m.summary || {}).total + ' 个 · ' + ago(m.checkedAt || h.generatedAt);
    } else if (meta) meta.textContent = '';
    renderMcpBar(m);
  }

  /* ---------------- 本地技能（Skill）----------------
   * 结构与 MCP 连接器同构，因此卡片直接复用 .mcp-* 系列样式类：来源卡 → 汇总条 → 筛选条 → 卡片网格。
   * 不另起一套 .sk-* CSS——同构的东西抄两份，改一处就漂移。 */
  const SK_TAG = {
    ok: ['green', '正常'], degraded: ['amber', 'frontmatter 不完整'], error: ['red', '缺 SKILL.md'],
    disabled: ['tbd', '已停用'], 'broken-link': ['red', '软链断裂'], unknown: ['tbd', '未知']
  };
  const SK_REUSE = { 'prompt-only': ['green', '可复用'], 'tool-using': ['tbd', '需工具'], 'unknown': ['tbd', '未知'] };
  const SK_CONFLICT = { 'multi-effective': '多个来源同时生效', 'version-diff': '同名技能版本不一致', 'size-diff': '同名技能内容大小不一致' };
  function skTag(st) {
    const t = SK_TAG[st] || ['tbd', st || '未知'];
    return '<span class="tag ' + t[0] + '">' + esc(t[1]) + '</span>';
  }
  function skReuseTag(s) {
    const t = SK_REUSE[s.reusability] || ['tbd', s.reusability || '—'];
    /* 只有「生效 ＋ 纯提示词」才真能被工作台的 AI 调用用上；其余给出原因而不是只标灰 */
    const why = s.reusable ? '可被工作台 AI 调用复用（生效 ＋ 纯提示词技能）'
      : s.reusability === 'tool-using' ? '带 scripts/ 或 references/：AI 调用只放开 Skill 工具，读不到附属文件'
        : s.reusability === 'unknown' ? '读不到 SKILL.md 内容，无从判断（先看状态徽章）'
          : '未被生效宿主加载，或状态异常';
    return '<span class="tag ' + t[0] + '" title="' + esc(why) + '">' + esc(t[1]) + '</span>';
  }
  function renderSkillSrcs(sk) {
    const el = document.getElementById('skSrcs');
    if (!el) return;
    if (!sk || !(sk.sources || []).length) { el.innerHTML = ''; return; }
    const s = sk.summary || {};
    el.innerHTML = '<div class="mcp-srcs">' + sk.sources.map(function (x) {
      return '<button type="button" class="mcp-src' + (x.effective ? ' eff' : '') + (SK_UI.src === x.role ? ' on' : '')
        + '" data-skrole="' + esc(x.role) + '" title="' + esc(x.shown) + ' · 点击筛选该来源的技能，再点还原">'
        + '<b>' + esc(x.label) + '</b>' + (x.effective ? '<span class="tag green">生效宿主</span>' : '')
        + '<span class="n">' + (x.exists ? x.count + ' 个' : '未找到') + '</span>'
        + '<code>' + esc(x.shown) + '</code>' + (x.error ? '<span class="tsub">' + esc(x.error) + '</span>' : '')
        + '</button>';
    }).join('') + '</div>'
      + '<div class="mcp-sum">'
      + '<span><b>' + (s.total || 0) + '</b> 个技能</span>'
      + '<span><b>' + (s.effective || 0) + '</b> 已生效 · <b>' + (s.ok || 0) + '</b> 正常</span>'
      + '<span><b>' + (s.reusable || 0) + '</b> 可被 AI 复用</span>'
      + (s.broken ? '<span class="warn"><b>' + s.broken + '</b> 个软链断裂</span>' : '')
      + (s.notLoaded ? '<span class="warn"><b>' + s.notLoaded + '</b> 个未被生效宿主加载</span>' : '')
      + (s.disabled ? '<span><b>' + s.disabled + '</b> 已停用</span>' : '')
      + (s.bytes ? '<span class="dim">正文合计 ' + (s.bytes / 1048576).toFixed(1) + ' MB（加载即注入上下文）</span>' : '')
      + '</div>';
  }
  function skillCard(s, sk) {
    const srcs = ((sk || {}).sources) || [];
    const labelOf = function (r) {
      for (let i = 0; i < srcs.length; i++) if (srcs[i].role === r) return srcs[i].label;
      return r;
    };
    const acts = ['<button type="button" class="btn xs" data-sk="copy" data-name="' + esc(s.name) + '">复制技能名</button>'];
    if (s.reusable) acts.push('<a class="btn xs primary" href="settings.html#prompts?skill=' + encodeURIComponent(s.name) + '">用于提示词…</a>');
    acts.push('<a class="btn xs" href="settings.html#skillmcp">引入 / 管理…</a>');
    const fm = [];
    if (s.version) fm.push('<code>version ' + esc(s.version) + '</code>');
    if (s.author) fm.push('<code>' + esc(String(s.author).slice(0, 60)) + '</code>');
    if (s.userInvocable != null) fm.push('<code>user-invocable: ' + (s.userInvocable ? 'true' : 'false') + '</code>');
    if (s.pluginKey) fm.push('<code>' + esc(s.pluginKey) + '</code>');
    const meta = '<details class="mcp-tools"><summary>'
      + (s.bytes ? (s.bytes / 1024).toFixed(1) + ' KB' : '—')
      + (s.usage ? ' · 用过 ' + s.usage.usageCount + ' 次' : ' · 未用过')
      + (fm.length ? ' · ' + fm.length + ' 项元数据' : '')
      + ((s.variants || []).length > 1 ? ' · 同名 ' + s.variants.length + ' 处' : '')
      + '</summary><div>'
      + (fm.length ? fm.join('') : '<span class="dim">无额外 frontmatter</span>')
      + (s.usage && s.usage.lastUsedAt ? '<code>最近 ' + esc(ago(new Date(s.usage.lastUsedAt).toISOString())) + '</code>' : '')
      + (s.argumentHint ? '<div class="tsub">调用提示：' + esc(String(s.argumentHint).slice(0, 120)) + '</div>' : '')
      + (s.symlink ? '<div class="tsub">软链 → <code>' + esc(s.linkTarget || '?') + '</code></div>' : '')
      + ((s.variants || []).length > 1 ? '<div class="tsub">' + s.variants.map(function (v) {
        return '<div>' + esc(labelOf(v.role)) + (v.version ? ' v' + esc(v.version) : '')
          + (v.effective ? ' · <b>生效</b>' : '') + (v.status && v.status !== 'ok' ? ' · ' + esc(v.status) : '')
          + ' <code>' + esc(v.path) + '</code></div>';
      }).join('') + '</div>' : '')
      + '<div class="tsub">' + esc(s.path) + '</div>'
      + '</div></details>';
    const chips = (s.sources || []).map(function (r) { return '<span class="chip">' + esc(labelOf(r)) + '</span>'; }).join('');
    const desc = s.description || s.descriptionZh || '';
    const conflictWhy = (s.conflictReason || []).map(function (r) { return SK_CONFLICT[r] || r; }).join('、');
    return '<div class="mcp-c' + (s.effective ? '' : ' nl') + (s.status === 'disabled' ? ' off' : '') + '">'
      + '<div class="mcp-h">' + dot(s.status === 'ok' ? 'ok' : s.status === 'degraded' || s.status === 'disabled' ? 'unknown' : 'error')
      + '<b title="' + esc(s.name) + '">' + esc(s.name) + '</b>'
      + skReuseTag(s)
      + skTag(s.status)
      + (s.conflict ? '<span class="tag red" title="' + esc(conflictWhy) + '">多源冲突</span>' : '')
      + (s.effective ? '' : '<span class="tag amber">未加载</span>')
      + '</div>'
      + (desc ? '<div class="mcp-m">' + esc(String(desc).slice(0, 220)) + (String(desc).length > 220 ? '…' : '') + '</div>' : '')
      + (s.note ? '<div class="mcp-m dim">' + esc(s.note) + '</div>' : '')
      + meta
      + '<div class="mcp-from">' + chips + '</div>'
      + '<div class="mcp-a">' + acts.join('') + '</div>'
      + '<div class="mcp-msg" data-skmsg="' + esc(s.name) + '" hidden></div>'
      + '</div>';
  }
  /* 与 MCP 同款折叠：默认只出「正常」项，异常与未加载要点开；来源卡与搜索是筛选，与折叠叠加 */
  const SK_UI = { q: '', exp: false, src: '', reuse: false };
  function skSrcLabel(sk) {
    const srcs = ((sk || {}).sources) || [];
    for (let i = 0; i < srcs.length; i++) if (srcs[i].role === SK_UI.src) return srcs[i].label;
    return SK_UI.src;
  }
  function skHay(s) {
    return [s.name, s.dirName, s.description, s.descriptionZh, s.note, s.path, s.pluginKey,
      (SK_TAG[s.status] || [])[1] || s.status, (SK_REUSE[s.reusability] || [])[1] || '',
      (s.conflictReason || []).map(function (r) { return SK_CONFLICT[r] || r; }).join(' '),
      (s.sources || []).join(' ')].join(' ').toLowerCase();
  }
  function skFiltered(list) {
    let out = list;
    if (SK_UI.src) out = out.filter(function (s) { return (s.sources || []).indexOf(SK_UI.src) >= 0; });
    if (SK_UI.reuse) out = out.filter(function (s) { return s.reusable; });
    const q = SK_UI.q.trim().toLowerCase();
    if (q) out = out.filter(function (s) { return skHay(s).indexOf(q) >= 0; });
    return out;
  }
  function renderSkillGrid(sk) {
    const grid = document.getElementById('skGrid');
    if (!grid) return;
    const list = (sk && sk.skills) || [];
    const cnt = document.getElementById('skCount');
    if (!sk || !list.length) {
      if (cnt) cnt.textContent = '';
      grid.innerHTML = '<div class="pf-note">' + (H0() ? '未发现任何本机技能。' : '暂无健康检查结果 · 本地服务会自动更新。') + '</div>';
      return;
    }
    const filtered = skFiltered(list);
    const vis = SK_UI.exp ? filtered : filtered.filter(function (s) { return s.status === 'ok'; });
    if (cnt) cnt.textContent = '显示 ' + vis.length + ' / ' + list.length + ' 个';
    if (!vis.length) {
      grid.innerHTML = '<div class="pf-note">' + (!filtered.length
        ? (SK_UI.q.trim() ? '无匹配「' + esc(SK_UI.q.trim()) + '」的技能。' : '「' + esc(skSrcLabel(sk)) + '」来源下无技能。')
        : '筛选范围内无正常状态的技能；共 ' + filtered.length + ' 个异常或未加载，点「展开异常」查看。') + '</div>';
      return;
    }
    grid.innerHTML = vis.map(function (s) { return skillCard(s, sk); }).join('');
  }
  function renderSkillBar(sk) {
    const bar = document.getElementById('skBar');
    if (!bar) return;
    const list = (sk && sk.skills) || [];
    if (!sk || !list.length) { bar.hidden = true; bar.innerHTML = ''; renderSkillGrid(sk); return; }
    const hid = list.filter(function (s) { return s.status !== 'ok'; }).length;
    const reusable = (sk.summary || {}).reusable || 0;
    bar.hidden = false;
    bar.innerHTML = '<input class="ct-search" id="skSearch" type="search" value="' + esc(SK_UI.q)
      + '" placeholder="搜索技能：名称 / 描述 / 路径 / 来源" aria-label="搜索本地技能">'
      + '<button type="button" class="btn sm' + (SK_UI.reuse ? ' primary' : '') + '" id="skReuse"' + (reusable ? '' : ' disabled')
      + '>只看可复用' + (reusable ? '（' + reusable + '）' : '') + '</button>'
      + '<button type="button" class="btn sm" id="skExpand"' + (hid ? '' : ' disabled') + '>'
      + (SK_UI.exp ? '收起异常' : '展开异常') + (hid ? '（' + hid + '）' : '') + '</button>'
      + (SK_UI.src ? '<button type="button" class="btn sm" id="skSrcClear">清除筛选：' + esc(skSrcLabel(sk)) + '</button>' : '')
      + '<span class="hint" id="skCount"></span>';
    renderSkillGrid(sk);
  }
  function renderSkills() {
    const grid = document.getElementById('skGrid');
    if (!grid) return;
    const h = H0(), sk = (h && h.skills) || null;
    const meta = document.getElementById('skMeta');
    renderSkillSrcs(sk);
    if (meta) meta.textContent = sk && (sk.skills || []).length
      ? (sk.summary || {}).total + ' 个 · ' + ago(sk.checkedAt || h.generatedAt) : '';
    renderSkillBar(sk);
  }
  /* 技能区交互：搜索 / 只看可复用 / 展开异常 / 来源筛选 / 复制技能名 */
  function bindSkillEvents() {
    const root = document.getElementById('hRoot');
    if (!root) return;
    root.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'skSearch') { SK_UI.q = e.target.value; renderSkillGrid(H0() && H0().skills); }
    });
    root.addEventListener('click', function (e) {
      const src = e.target.closest && e.target.closest('[data-skrole]');
      if (src) {
        const r = src.getAttribute('data-skrole');
        SK_UI.src = SK_UI.src === r ? '' : r;
        renderSkills();
        return;
      }
      if (e.target.closest && e.target.closest('#skReuse')) { SK_UI.reuse = !SK_UI.reuse; renderSkillBar(H0() && H0().skills); return; }
      if (e.target.closest && e.target.closest('#skExpand')) { SK_UI.exp = !SK_UI.exp; renderSkillBar(H0() && H0().skills); return; }
      if (e.target.closest && e.target.closest('#skSrcClear')) { SK_UI.src = ''; renderSkills(); return; }
      const cp = e.target.closest && e.target.closest('[data-sk="copy"]');
      if (cp) {
        const name = cp.getAttribute('data-name') || '';
        const box = document.querySelector('[data-skmsg="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"]');
        const done = function (ok) { if (box) { box.hidden = false; box.textContent = ok ? '已复制技能名：' + name : '复制失败，技能名：' + name; } };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(name).then(function () { done(true); }, function () { done(false); });
        else done(false);
      }
    });
  }

  /* ---------------- 本地 Cookie 直连 ---------------- */
  /* 一键续期按钮：仅当有过期平台时出现；BUSY.cookie 期间禁用（桥侧同一把锁，重复点击会 423） */
  function renewCount() {
    const h = H0(), c = (h && h.cookie) || null;
    return ((c && c.platforms) || []).filter(function (p) { return p.status === 'expired'; }).length;
  }
  function syncRenewBtn() {
    const btn = document.getElementById('cookieRenew');
    if (!btn) return;
    const n = renewCount(), busyNow = !!BUSY._any || !!BUSY.cookie;
    btn.hidden = !n;
    btn.disabled = busyNow;
    btn.textContent = busyNow ? '续期复检中…' : '续期并复检（' + n + ' 项过期）';
  }
  /* ---------------- Cookie 矩阵（平台 · 来源 · 登录态 · 能力 · 最近检测 · 操作） ----------------
   * 快照 cookie 子段：source（生效来源）· platforms（逐平台判活）·
   * scan{domains,sources,cap,totalHosts,truncated}（多来源只计数扫描 + 候选判活）。
   * 来源切换复用桥 PUT /profile/source + POST /health/check；接入开关复用 PUT /integrations/toggle。 */
  const MAP_UI = {}; /* host → 人工确认的平台 key：仅本页展示用，接入仍按域名生效 */
  function cookieOf() { return (H0() || {}).cookie || null; }
  function scanOfCookie() { return (cookieOf() || {}).scan || {}; }
  const BROWSER_NAME = { chrome: 'Chrome', chromium: 'Chromium', edge: 'Edge', brave: 'Brave', vivaldi: 'Vivaldi', safari: 'Safari' };
  function srcText(mode, browser, profile) {
    if (mode === 'manual') return '手工粘贴';
    if (mode === 'auto') return '自动（手工优先）';
    if (mode === 'cdp') return '工作台专用浏览器';
    return (BROWSER_NAME[browser] || browser || '浏览器') + ' · ' + (profile || 'Default');
  }
  function capTags(list) {
    return (list || []).map(function (u) {
      /* usedBy 混登记了能力 id 与刷新组 id（platforms.json 口径）：能力出蓝标，组出灰标 */
      const c = MODEL && MODEL.capOf ? MODEL.capOf(u) : null;
      if (c) return '<span class="tag blue">' + esc(c.t) + '</span>';
      const g = MODEL && MODEL.groupOf ? MODEL.groupOf(u) : null;
      return '<span class="tag tbd">' + esc(g ? '刷新组 ' + g.id : u) + '</span>';
    }).join(' ') || '<span class="dim">—</span>';
  }
  const LIVE_TAG = {
    candidate: '<span class="tag blue">候选可桥接</span>',
    reachable: '<span class="tag green">可达 · 未判登录</span>',
    down: '<span class="tag red">不可达</span>',
    unchecked: '<span class="tag tbd">未探测</span>'
  };

  function renderCookieSrcSel(c) {
    const sel = document.getElementById('cookieSrcSel');
    if (!sel) return;
    /* 当前值以快照 source 为准（gen_sysstatus 记 mode/browser/profile）；S.user() 只有身份来源，不含浏览器来源 */
    const cur = Object.assign({ mode: 'chrome', browser: 'chrome', profile: 'Default' }, (c && c.source) || {});
    const opts = [], seen = {};
    function add(mode, browser, profile, disabled, label) {
      const v = mode + '|' + (browser || '') + '|' + (profile || '');
      if (seen[v]) return;
      seen[v] = 1;
      opts.push({ v: v, t: label || srcText(mode, browser, profile), disabled: !!disabled });
    }
    add(cur.mode, cur.browser, cur.profile);
    const srcs = (c && c.scan && c.scan.sources) || [];
    srcs.forEach(function (s) {
      if (s.kind === 'chromium' && s.status !== 'blocked' && s.status !== 'unavailable') add('chrome', s.browser, s.profile);
      else if (s.kind === 'workbench' && s.status !== 'blocked' && s.status !== 'unavailable') add('cdp', '', '');
      else if (s.kind === 'safari') opts.push({ v: '', t: 'Safari（仅扫描，不可切换）', disabled: true });
    });
    add('manual', '', '');
    add('auto', '', '');
    const curV = cur.mode + '|' + (cur.browser || '') + '|' + (cur.profile || '');
    sel.innerHTML = opts.map(function (o) {
      return '<option value="' + esc(o.v) + '"' + (o.disabled ? ' disabled' : '') + (o.v === curV ? ' selected' : '') + '>' + esc(o.t) + '</option>';
    }).join('');
    sel.disabled = false;
  }

  function renderCookie() {
    const tb = document.getElementById('cookieBody');
    if (!tb) return;
    const c = cookieOf(), h = H0() || {};
    const meta = document.getElementById('cookieMeta');
    const src = (c && c.source) || null;
    syncRenewBtn();
    renderCookieSrcSel(c);
    if (meta) {
      meta.textContent = src
        ? '生效来源 ' + srcText(src.mode, src.browser, src.profile) + ' · ' + (src.cookieCount || 0) + ' 条 / ' + (src.domainCount || 0) + ' 域名 · ' + ago(h.generatedAt)
        : '';
    }
    const plats = (c && c.platforms) || [];
    const shown = {};
    plats.forEach(function (p) { shown[p.domain] = 1; });
    const cands = (((c && c.scan) || {}).domains || []).filter(function (d) { return !shown[d.host]; }).slice(0, 8);
    if (!plats.length && !cands.length) {
      tb.innerHTML = '<tr><td colspan="6" class="dim" style="white-space:normal">'
        + (c ? '无平台判活结果：' + esc(c.note || '') : '暂无健康检查结果 · 本地服务会自动更新。') + '</td></tr>';
      return;
    }
    tb.innerHTML = plats.map(function (p) {
      const renew = p.renew && p.renew !== '#'
        ? '<a href="' + esc(S.safeUrl(p.renew)) + '" target="_blank" rel="noopener" class="hint" style="color:var(--blue);font-weight:650">续期 →</a>' : '';
      const srcTxt = p.source || (src ? srcText(src.mode, src.browser, src.profile) : '—');
      return '<tr>'
        + '<td style="font-weight:650">' + esc(p.name || p.key) + '<span class="tsub">' + esc(p.domain || '') + (p.identity ? ' · 身份校验源' : '') + '</span></td>'
        + '<td class="dim">' + esc(srcTxt) + '</td>'
        + '<td>' + stTag(p.status) + '<div class="tsub" style="white-space:normal">' + esc(p.note || '—') + (p.cookieCount != null ? ' · 该域 Cookie ' + p.cookieCount + ' 条' : '') + '</div></td>'
        + '<td>' + capTags(p.usedBy) + '</td>'
        + '<td class="dim">' + esc(p.checkedAt || '—') + '<span class="tsub">' + ago(p.checkedAt) + '</span></td>'
        + '<td style="white-space:nowrap">' + renew + (renew ? ' ' : '') + intBtn('cookie', p.domain, true) + '</td>'
        + '</tr>';
    }).concat(cands.map(candRow)).join('');
  }

  /* 扫描发现但未判活的域：自动适配到平台；命中多个标「需确认」，人工选定后才给接入按钮 */
  function candRow(d) {
    const chosen = MAP_UI[d.host] || (d.ambiguous ? '' : d.platform);
    let caps = chosen ? '<span class="tag blue">→ ' + esc(chosen) + '</span>' : capTags(d.caps);
    let act;
    if (d.ambiguous && !chosen) {
      caps = '<span class="dim">待确认</span>';
      act = '<select class="ct-sel" data-map="' + esc(d.host) + '" aria-label="确认 ' + esc(d.host) + ' 命中的平台">'
        + '<option value="">选择平台…</option>'
        + (d.hits || []).map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + '</option>'; }).join('')
        + '</select>';
    } else {
      act = intBtn('cookie', d.host, !!d.enabled);
    }
    const live = d.enabled || d.registered
      ? '<span class="tag ' + (d.enabled ? 'green">已接入' : 'tbd">已登记 · 未开启') + '</span>'
      : (LIVE_TAG[d.liveness] || LIVE_TAG.unchecked);
    return '<tr>'
      + '<td class="mono" style="font-weight:650">' + esc(d.host) + '<span class="tsub">' + d.cookieCount + ' 条 · '
      + (d.ambiguous ? '命中多个平台，需确认' : (d.platform ? '自动适配' : '扫描发现')) + '</span></td>'
      + '<td class="dim">' + esc(d.source || '—') + '</td>'
      + '<td>' + live + (d.livenessNote && !d.enabled ? '<div class="tsub">' + esc(d.livenessNote) + '</div>' : '') + '</td>'
      + '<td>' + caps + '</td>'
      + '<td class="dim">' + esc(scanOfCookie().checkedAt || '—') + '<span class="tsub">' + ago(scanOfCookie().checkedAt) + '</span></td>'
      + '<td>' + act + '</td></tr>';
  }

  /* 空态/降级说明：来源不可读（权限）、清单截断、无任何来源时的桥连接入口 */
  function renderCookieNotice() {
    const el = document.getElementById('cookieNotice');
    if (!el) return;
    const c = cookieOf(), scan = scanOfCookie();
    const bits = [];
    (scan.sources || []).forEach(function (s) {
      if (s.status !== 'blocked' && s.status !== 'unavailable') return;
      bits.push('<b>' + esc(BROWSER_NAME[s.browser] || s.browser || s.kind || '') + ' · ' + esc(s.profile || 'Default') + '</b>：' + esc(s.note || '不可读'));
    });
    if (scan.truncated) bits.push('扫描命中 ' + (scan.totalHosts || 0) + ' 个域，按 Cookie 条数只展示前 ' + (scan.cap || 50) + ' 个；可在「接入管理」逐域查看。');
    if (!(scan.sources || []).length && c) {
      const on = S.bridge.state && S.bridge.state().on;
      bits.push('未发现本机 Cookie 来源（浏览器未装 / 未登录 / 未配置扫描域）。'
        + (on ? '本地桥在线，可点「重新检测」重试；或在个人中心手工粘贴会话。'
          : '<button type="button" class="btn xs" data-connect="1">检查本地桥连接</button>'));
    }
    if (!bits.length) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = bits.map(function (b) { return '<div>' + b + '</div>'; }).join('');
  }

  /* ---------------- 接入管理（自动扫描 · 开启/关闭） ----------------
   * 三处共用：CLI（市场候选）/ Cookie（扫描发现的域）/ Agent 应用。快照 scan 段只含已装项；
   * 未接入默认关闭、默认隐藏，展开后可开可关；开关经桥写 config.integrations 并回传新快照。 */
  const SCAN_UI = { cli: false, cookie: false, agents: false };
  /* CLI 接入范围草稿：k → 勾选态，只收与快照 enabled 不同的项；应用后清空。
   * 勾选＝接入（跑登录态检测 + 进检测表 + 计入数据能力），不勾则不检测不展示。 */
  let CLI_DRAFT = {};
  function scanOf() { return (H0() || {}).scan || null; }
  function cliItems() { return (scanOf() || {}).cli || []; }
  function cliPicked(i) { return Object.prototype.hasOwnProperty.call(CLI_DRAFT, i.k) ? !!CLI_DRAFT[i.k] : !!i.enabled; }
  function cliChanged(items) {
    return items.filter(function (i) {
      return Object.prototype.hasOwnProperty.call(CLI_DRAFT, i.k) && CLI_DRAFT[i.k] !== !!i.enabled;
    });
  }
  function intBtn(kind, k, on) {
    return '<button type="button" class="btn xs' + (on ? '' : ' primary') + '" data-int="'
      + esc(kind) + '" data-k="' + esc(k) + '" data-on="' + (on ? '0' : '1') + '">'
      + (on ? '关闭接入' : '开启接入') + '</button>';
  }
  function intRow(cells) { return '<tr>' + cells.join('') + '</tr>'; }
  function cliScopeMsg(text, bad) {
    const el = document.getElementById('cliScopeMsg');
    if (!el) return;
    el.hidden = !text;
    el.className = 'mcp-msg' + (bad ? ' bad' : '');
    el.textContent = text || '';
  }

  /* 登录态列：与检测表按 k 对齐；未接入不检测，市场候选无登录态检测规格即标明，不跑无意义探测 */
  function cliLoginCell(i) {
    if (!cliPicked(i)) return '<span class="dim">未检测（未接入）</span>';
    if (!i.adapter) return '<span class="dim">—</span><div class="tsub dim">无登录态检测</div>';
    const rows = (H0() || {}).cli || [];
    const st = rows.filter(function (r) { return r.k === i.k; })[0];
    if (!st) return '<span class="dim">待检测</span>';
    let out = stTag(st.status) + (st.note ? '<div class="tsub dim">' + esc(st.note) + '</div>' : '');
    /* 缺口提示：登录态失败给可复制的修复命令 + 目标页链接 */
    if (st.status !== 'ok' && i.fixCmd) {
      out += '<div class="tsub"><code>' + esc(i.fixCmd) + '</code>'
        + '<button type="button" class="btn xs" data-cli-copy="' + esc(i.fixCmd) + '">复制</button>'
        + (i.fixHref ? ' <a href="' + esc(S.safeUrl(i.fixHref)) + '" style="color:var(--blue);font-weight:650">去修复 →</a>' : '')
        + '</div>';
    }
    return out;
  }
  function cliBinCell(i) {
    /* 同名多安装（如 dws 的 ~/.qoder/bin 与 ~/.qoderwork/bin）：来源目录出下拉，切换写 config.bins[k] */
    const cands = i.candidates || [];
    if (cands.length <= 1) return esc(i.bin || '') + (i.pinned ? '<div class="tsub">手动指定</div>' : '');
    return '<select class="ct-sel" data-cli-bin="' + esc(i.k) + '" data-prev="' + esc(i.bin || '') + '" aria-label="切换同名 CLI 的安装路径">'
      + (i.pinned ? '<option value="">自动（PATH 首选' + (i.autoBin ? '：' + esc(i.autoBin) : '') + '）</option>' : '')
      + cands.map(function (c) {
        return '<option value="' + esc(c.bin) + '" title="' + esc(c.bin + (c.version ? ' · ' + c.version : '')) + '"' + (c.current ? ' selected' : '') + '>'
          + esc(c.label + (c.ver || c.version ? ' · ' + (c.ver || c.version) : '')) + '</option>';
      }).join('')
      + '</select><div class="tsub mono">' + esc(i.bin || '') + (i.pinned ? ' · 手动指定' : ' · PATH 首选') + '</div>';
  }
  function renderCliScan() {
    const bar = document.getElementById('cliScanBar'), list = document.getElementById('cliScanList');
    if (!bar || !list) return;
    const items = cliItems();
    if (!items.length) { bar.hidden = true; list.hidden = true; list.innerHTML = ''; return; }
    const on = items.filter(function (i) { return i.enabled; }).length;
    const pending = cliChanged(items).length;
    const market = items.filter(function (i) { return !i.integrated; });
    bar.hidden = false;
    bar.innerHTML = '<span class="hint">本机扫描 ' + items.length + ' 项 · 已接入 ' + on + ' 项'
      + (pending ? ' · <b style="color:var(--blue)">待应用 ' + pending + ' 项</b>' : '') + '</span>'
      + '<button type="button" class="btn xs" id="cliAllOn">全选</button>'
      + '<button type="button" class="btn xs" id="cliAllOff">全清</button>'
      + '<button type="button" class="btn sm primary" id="cliApply"' + (pending ? '' : ' disabled') + '>'
      + '应用范围' + (pending ? '（' + pending + '）' : '') + '</button>'
      + (market.length ? '<button type="button" class="btn sm" id="cliScanExp">'
        + (SCAN_UI.cli ? '收起' : '展开') + '其他已装 CLI（' + market.length + '）</button>' : '');
    /* 已登记项常显；市场候选默认隐藏，展开后才参与勾选 */
    const vis = items.filter(function (i) { return i.integrated || SCAN_UI.cli; });
    list.hidden = !vis.length;
    if (!vis.length) { list.innerHTML = ''; return; }
    const cats = (MODEL && MODEL.cliCats ? MODEL.cliCats() : [{ id: 'other', t: '其他' }]);
    const rows = [];
    cats.forEach(function (cat) {
      const gs = vis.filter(function (i) { return (i.cat || 'other') === cat.id; });
      if (!gs.length) return;
      rows.push('<tr><td colspan="6" style="background:var(--bg-2)">'
        + '<label style="display:flex;align-items:center;gap:8px;font-weight:650">'
        + '<input type="checkbox" data-cli-grp="' + esc(cat.id) + '" aria-label="整组接入：' + esc(cat.t) + '">'
        + esc(cat.t) + '<span class="dim" style="font-weight:400">' + gs.length + ' 项</span></label></td></tr>');
      gs.forEach(function (i) {
        const caps = (i.caps || []).map(function (c) { return '<span class="tag blue">' + esc(c) + '</span>'; }).join(' ')
          || '<span class="dim">—</span>';
        rows.push(intRow([
          '<td><input type="checkbox" data-cli-pick="' + esc(i.k) + '"' + (cliPicked(i) ? ' checked' : '')
            + ' aria-label="接入 ' + esc(i.name) + '"></td>',
          '<td style="font-weight:650">' + esc((i.ico || '⌨️') + ' ' + i.name)
            + (i.integrated ? ' <span class="tag blue">已登记检测</span>' : '')
            + (!i.adapter ? ' <span class="tag tbd">暂不支持接入</span>' : '')
            + ((i.candidates || []).length > 1 ? ' <span class="tag amber">' + i.candidates.length + ' 个安装</span>' : '') + '</td>',
          '<td class="dim mono" style="font-size:var(--fs-meta);max-width:340px">' + cliBinCell(i) + '</td>',
          '<td class="dim">' + esc(i.version || '—') + '</td>',
          '<td style="max-width:320px">' + cliLoginCell(i) + '</td>',
          '<td>' + caps + '</td>'
        ]));
      });
    });
    list.innerHTML = '<table class="ctbl"><thead><tr><th scope="col">接入</th><th scope="col">CLI</th>'
      + '<th scope="col">来源目录</th><th scope="col">版本</th><th scope="col">登录态</th><th scope="col">数据能力</th></tr></thead>'
      + '<tbody>' + rows.join('') + '</tbody></table>';
    /* 组头三态：全勾 / 全不勾 / 部分勾（indeterminate） */
    Array.prototype.forEach.call(list.querySelectorAll('input[data-cli-grp]'), function (el) {
      const id = el.getAttribute('data-cli-grp');
      const gs = vis.filter(function (i) { return (i.cat || 'other') === id; });
      const picked = gs.filter(cliPicked).length;
      el.checked = picked === gs.length;
      el.indeterminate = picked > 0 && picked < gs.length;
    });
  }
  /* 草稿批量提交：按目标态分 1-2 次 PUT（每种一次写盘重检），成功后清草稿重渲染 */
  function applyCliScope(btn) {
    const changed = cliChanged(cliItems());
    if (!changed.length) return;
    const on = [], off = [];
    changed.forEach(function (i) { (CLI_DRAFT[i.k] ? on : off).push(i.k); });
    const jobs = [];
    if (on.length) jobs.push({ ks: on, enabled: true });
    if (off.length) jobs.push({ ks: off, enabled: false });
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '应用中…';
    (async function () {
      for (const j of jobs) {
        const r = await S.bridge.put('/integrations/toggle', { kind: 'cli', ks: j.ks, enabled: j.enabled }, 600000);
        if (!r || !r.ok) {
          btn.disabled = false; btn.textContent = old;
          cliScopeMsg('应用失败：' + ((r && r.note) || '未知错误'), true);
          return;
        }
        if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
      }
      CLI_DRAFT = {};
      renderAll();
      cliScopeMsg('已应用接入范围：' + changed.length + ' 项');
    })();
  }

  function renderCookieScan() {
    const bar = document.getElementById('cookieScanBar'), list = document.getElementById('cookieScanList');
    if (!bar || !list) return;
    const scan = (((H0() || {}).cookie || {}).scan || {});
    const doms = scan.domains || [];
    if (!doms.length) { bar.hidden = true; list.hidden = true; list.innerHTML = ''; return; }
    const off = doms.filter(function (d) { return !d.enabled; }).length;
    bar.hidden = false;
    bar.innerHTML = '<span class="hint">cookie 库发现 ' + doms.length + ' 个内网域'
      + (scan.truncated ? '（共 ' + (scan.totalHosts || doms.length) + '，仅列前 ' + (scan.cap || 50) + '）' : '')
      + ' · ' + (doms.length - off) + ' 个已接入</span>'
      + '<button type="button" class="btn sm" id="cookieScanExp">' + (SCAN_UI.cookie ? '收起' : '展开未接入') + '（' + off + '）</button>';
    list.hidden = !SCAN_UI.cookie;
    if (!SCAN_UI.cookie) { list.innerHTML = ''; return; }
    list.innerHTML = '<table class="ctbl"><thead><tr><th scope="col">域</th><th scope="col">Cookie</th><th scope="col">判活</th><th scope="col">状态</th><th scope="col">接入</th></tr></thead><tbody>'
      + doms.map(function (d) {
        const st = d.enabled ? '<span class="tag green">已接入</span>'
          : d.ambiguous ? '<span class="tag amber">命中多平台 · 待确认</span>'
            : d.registered ? '<span class="tag amber">已登记 · 已关</span>' : '<span class="tag tbd">未接入</span>';
        const live = d.enabled || d.registered ? '<span class="dim">—</span>' : (LIVE_TAG[d.liveness] || LIVE_TAG.unchecked);
        return intRow([
          '<td class="mono" style="font-weight:650">' + esc(d.host) + (d.platform && !d.ambiguous ? '<span class="tsub">→ ' + esc(d.platform) + '</span>' : '') + '</td>',
          '<td class="dim">' + d.cookieCount + ' 条</td>',
          '<td>' + live + '</td>',
          '<td>' + st + '</td>',
          '<td>' + (d.ambiguous && !MAP_UI[d.host] ? '<span class="dim">先在矩阵确认平台</span>' : intBtn('cookie', d.host, d.enabled)) + '</td>'
        ]);
      }).join('') + '</tbody></table>';
  }

  /* Agent 应用：默认只出已接入；展开看全部（含未接入） */
  function agentCard(a) {
    return '<div class="mcp-c">'
      + '<div class="mcp-h"><span class="d" style="background:var(--green)"></span><b title="' + esc(a.k) + '">' + esc((a.ico || '🤖') + ' ' + a.name) + '</b>'
      + (a.enabled ? '<span class="tag green">已接入</span>' : '<span class="tag tbd">未接入</span>')
      + (a.integrated ? '<span class="tag blue">工作台通道</span>' : '') + '</div>'
      + '<div class="mcp-t"><code>' + esc(a.bin || a.cfgDir || a.k) + '</code></div>'
      + (a.version ? '<div class="tsub">' + esc(a.version) + '</div>' : '')
      + (a.viaDir ? '<div class="tsub dim">bin 不在 PATH · 依配置目录发现</div>' : '')
      + '<div class="mcp-a">' + intBtn('agent', a.k, a.enabled) + '</div>'
      + '</div>';
  }
  function renderAgents() {
    const grid = document.getElementById('agGrid');
    if (!grid) return;
    const items = (scanOf() || {}).agents || [];
    const meta = document.getElementById('agMeta');
    const on = items.filter(function (a) { return a.enabled; });
    if (meta) meta.textContent = items.length
      ? on.length + '/' + items.length + ' 项已接入 · ' + ago((scanOf() || {}).checkedAt) : '';
    if (!items.length) {
      grid.innerHTML = '<div class="pf-note">未发现任何本机 Agent 应用（QoderCLI / Claude Code / Codex / OpenCode / OpenClaw / WorkBuddy 等）。每轮数据更新时自动扫描。</div>';
      return;
    }
    const vis = SCAN_UI.agents ? items : on;
    grid.innerHTML = vis.length
      ? vis.map(agentCard).join('')
      : '<div class="pf-note">当前无已接入 Agent；点上方「展开未接入（' + (items.length - on.length) + '）」查看本机扫描发现。</div>';
  }
  function renderAgentsBar() {
    const bar = document.getElementById('agScanBar');
    if (!bar) return;
    const items = (scanOf() || {}).agents || [];
    const off = items.filter(function (a) { return !a.enabled; }).length;
    if (!items.length || !off) { bar.hidden = true; bar.innerHTML = ''; return; }
    bar.hidden = false;
    bar.innerHTML = '<span class="hint">本机扫描：' + items.length + ' 个 Agent · ' + (items.length - off) + ' 个已接入</span>'
      + '<button type="button" class="btn sm" id="agScanExp">' + (SCAN_UI.agents ? '收起未接入' : '展开未接入') + '（' + off + '）</button>';
  }

  function renderAll() {
    renderCli(); renderCliScan(); renderMcp(); renderCookie(); renderCookieScan();
    renderCookieNotice(); renderAgents(); renderAgentsBar(); renderSkills(); renderNote(); S.renderTop();
  }

  /* ---------------- 现场重检 / MCP 接入（本地桥） ---------------- */
  function setMsg(name, text, bad) {
    const el = document.querySelector('[data-msg="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"]');
    if (!el) return;
    el.hidden = !text;
    el.className = 'mcp-msg' + (bad ? ' bad' : '');
    el.textContent = text || '';
  }
  function busy(key, on) {
    BUSY[key] = on;
    document.querySelectorAll('[data-recheck]').forEach(function (b) {
      const k = b.getAttribute('data-recheck');
      b.disabled = !!BUSY[k] || !!BUSY._any;
      b.textContent = BUSY[k] ? '检测中…' : '重新检测';
    });
    syncRenewBtn();
  }
  function recheck(group) {
    if (BUSY[group] || BUSY._any) return;
    busy(group, true);
    S.bridge.post('/health/check', { group: group }, 300000).then(function (r) {
      busy(group, false);
      if (!r || !r.ok) { alert((r && r.note) || '重检失败'); return; }
      if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
      renderAll();
    });
  }
  /* 添加连接器：贴 Qoder 连接器 JSON（{"mcpServers":{...}} 或裸定义），后端校验后写入所选来源 */
  function renderAddPanel() {
    const el = document.getElementById('mcpAddPanel');
    if (!el) return;
    const h = H0(), srcs = ((h && h.mcp) || {}).sources || [];
    el.innerHTML = '<div class="card mcp-add">'
      + '<h4>添加连接器</h4>'
      + '<p class="pf-note">粘贴 Qoder 连接器配置（<code>{"mcpServers":{"名字":{…}}}</code> 或裸定义 <code>{"command":…}</code> / <code>{"url":…}</code>）。'
      + '后端只收白名单字段（command / args / env / url / type / headers / disabled），写前自动备份，只动 <code>mcpServers</code> 一个键。'
      + '凭据值写进目标配置文件后<b>不回显</b>。</p>'
      + '<textarea id="mcpAddJson" rows="7" spellcheck="false" placeholder=\'{"mcpServers":{"my-connector":{"command":"npx","args":["-y","some-mcp"]}}}\'></textarea>'
      + '<div class="mcp-add-row"><label>写入来源 <select id="mcpAddRole">'
      + srcs.map(function (s) { return '<option value="' + esc(s.role) + '"' + (s.writable ? '' : ' disabled') + '>' + esc(s.label) + (s.effective ? '（生效宿主）' : '') + (s.writable ? '' : ' · 未开放写入') + '</option>'; }).join('')
      + '</select></label><button type="button" class="btn sm primary" id="mcpAddSave">校验并写入</button>'
      + '<button type="button" class="btn sm" id="mcpAddClose">取消</button></div>'
      + '<div class="pf-note" id="mcpAddMsg" hidden></div></div>';
    el.hidden = false;
    document.getElementById('mcpAddClose').onclick = function () { el.hidden = true; el.innerHTML = ''; };
    document.getElementById('mcpAddSave').onclick = function () {
      const msg = document.getElementById('mcpAddMsg');
      let parsed;
      try { parsed = JSON.parse(document.getElementById('mcpAddJson').value); }
      catch (e) { msg.hidden = false; msg.textContent = 'JSON 解析失败：' + e.message; return; }
      const wrap = parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : null;
      const names = wrap ? Object.keys(wrap) : ['(裸定义)'];
      if (wrap && !names.length) { msg.hidden = false; msg.textContent = 'mcpServers 是空的'; return; }
      const role = document.getElementById('mcpAddRole').value;
      const jobs = wrap
        ? names.map(function (n) { return { role: role, name: n, def: wrap[n], confirm: role === 'host' ? n : undefined }; })
        : [{ role: role, name: String(parsed.name || '').slice(0, 80), def: parsed, confirm: role === 'host' ? String(parsed.name || '') : undefined }];
      if (!wrap && !jobs[0].name) { msg.hidden = false; msg.textContent = '裸定义需要在请求里带 name 字段，建议改用 {"mcpServers":{…}} 包裹'; return; }
      msg.hidden = false; msg.textContent = '写入中…';
      jobs.reduce(function (p, j) {
        return p.then(function (acc) {
          return S.bridge.put('/mcp/server', j, 30000).then(function (r) {
            acc.push((r && r.ok ? '✓ ' : '✗ ') + j.name + '：' + ((r && r.note) || '失败'));
            if (r && r.ok && r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
            return acc;
          });
        });
      }, Promise.resolve([])).then(function (lines) {
        msg.textContent = lines.join('\n');
        renderAll();
      });
    };
  }
  async function mcpAction(act, btn) {
    const name = btn.getAttribute('data-name');
    if (!name) return;
    if (act === 'check') {
      setMsg(name, '握手中…');
      S.bridge.post('/mcp/check', { name: name }, 120000).then(function (r) {
        if (!r || !r.ok) { setMsg(name, (r && r.note) || '握手失败', true); return; }
        if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
        renderMcp();
        setMsg(name, ((r.results || [])[0] || {}).note || '已重检');
      });
      return;
    }
    if (act === 'snippet') {
      S.bridge.get('/mcp?snippet=' + encodeURIComponent(name), 15000).then(function (r) {
        if (!r || !r.ok || !r.snippet) { setMsg(name, (r && r.note) || '取不到片段', true); return; }
        setMsg(name, '');
        const el = document.querySelector('[data-msg="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"]');
        if (!el) return;
        el.hidden = false; el.className = 'mcp-msg pre';
        el.textContent = r.snippet + '\n（凭据位已替换为占位符；粘贴进目标配置的 mcpServers 即可）';
        if (navigator.clipboard) navigator.clipboard.writeText(r.snippet).then(function () { el.setAttribute('data-copied', '已复制到剪贴板'); }, function () { /* 忽略 */ });
      });
      return;
    }
    if (act === 'copy') {
      const from = btn.getAttribute('data-from');
      const ok = await OWGlass.confirm({
        title: '接入连接器「' + name + '」？',
        message: '从「' + from + '」接入生效宿主配置 ~/.qoder/settings.json。写前会自动备份，只动 mcpServers 一个键。写入后需重启 Qoder 会话才会加载它。',
        okText: '接入'
      });
      if (!ok) return;
      setMsg(name, '接入中…');
      S.bridge.put('/mcp/server', { role: 'host', name: name, op: 'copy', fromRole: from, confirm: name }, 30000).then(function (r) {
        if (!r || !r.ok) { setMsg(name, (r && r.note) || '接入失败', true); return; }
        if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
        renderAll();
        setMsg(name, r.note || '已接入');
      });
      return;
    }
    if (act === 'toggle') {
      const role = btn.getAttribute('data-role'), op = btn.getAttribute('data-op');
      setMsg(name, op === 'disable' ? '禁用中…' : '启用中…');
      S.bridge.put('/mcp/server', { role: role, name: name, op: op, confirm: role === 'host' ? name : undefined }, 30000).then(function (r) {
        if (!r || !r.ok) { setMsg(name, (r && r.note) || '操作失败', true); return; }
        if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
        renderAll();
        setMsg(name, r.note || '已更新');
      });
    }
  }

  /* ---------------- 凭据托管 ---------------- */
  /* 只展示用途与托管方式，凭据值本身永不入页面。清单随 config.syshost 物化进 data/_site.js，未配置整段隐藏。 */
  const SYSHOST = (window.__SA_SITE__ || {}).syshost || [];
  function renderHosts() {
    const grid = document.getElementById('hostGrid');
    const secH = grid.previousElementSibling;
    if (!SYSHOST.length) {
      grid.style.display = 'none';
      if (secH) secH.style.display = 'none';
      return;
    }
    grid.innerHTML = SYSHOST.map(function (h) {
      return '<div class="card ins">' +
        '<div class="num" style="background:var(--green-soft);color:var(--green)">' + icoHtml(h.ico) + '</div>' +
        '<div style="min-width:0"><h4>' + esc(h.t) + '</h4><p>' + esc(h.use) + '</p>' +
        '<div class="badge-row"><span class="tag green">已托管 · 不入页面</span>' + (h.rot ? '<span class="tag tbd">轮换周期待确认</span>' : '') + '</div>' +
        '<div class="tsub">' + esc(h.way) + '</div></div></div>';
    }).join('');
  }

  function renderNote() {
    const el = document.getElementById('healthNote');
    const h = H0();
    const m = (h && h.mcp) || {};
    el.innerHTML =
      '<b>四类口径</b>：<b>CLI 登录态</b>由 <code>scripts/lib/health.js</code> 跑各 CLI 自己的登录态子命令（<code>a1 auth whoami</code> / <code>aliyun sts GetCallerIdentity</code> / <code>ossutil ls</code> / <code>dws auth status</code>），工作台不读也不存任何令牌；未装或未配置凭据的项整项隐藏。'
      + '<b>MCP 连接器</b>由 <code>scripts/lib/mcp.js</code> 读四处配置发现，握手走 <code>initialize</code> → <code>tools/list</code>；只有 <code>~/.qoder/settings.json</code> 对当前 Qoder 桌面宿主生效，只注册在别处的标「未加载」。HTTP 型连接器需宿主 OAuth，命令行握手 401 属预期，标「需宿主授权」不计异常。'
      + '<b>本地 Cookie</b>由 <code>tools/fetch/gen_sysstatus.py</code> 对已登记平台逐平台判活（平台清单为可选登记，示例见 <code>config/platforms.example.json</code>，未登记则不探测），Cookie 只在 Python 侧内存拼请求头，cookie 库里的域名自动扫描发现（只记条数）。'
      + '<b>Agent 应用</b>由 <code>scripts/lib/scan.js</code> 扫描注册表（<code>AGENT_APPS</code>）：bin ＋ 配置目录特征，只探存在与版本号。'
      + '四类在每轮数据更新（data 组）时一次探测并落 <code>data/health.js</code>，页面打开零请求；本地服务在线时可逐类现场重检。'
      + '<b>接入开关</b>统一持久化在 <code>~/.open-workbench/config.json</code> 的 <code>integrations</code> 段：已接入默认开、扫描发现默认关、未接入默认隐藏。'
      + '<b>同名多安装</b>（如 dws 的 <code>~/.qoder/bin</code> 与 <code>~/.qoderwork/bin</code>）在「发现于」列出下拉可手动切换，写 <code>config.json</code> 的 <code>bins.&lt;k&gt;</code>；选项只含本机扫描到的候选路径，空值＝恢复自动。'
      + (h && h.generatedAt ? '本轮检查生成于 ' + esc(h.generatedAt) + (m.liveMs ? '，MCP 握手耗时 ' + m.liveMs + ' ms' : '') + '。' : '')
      + '<br><b>凭据红线</b>：Basic Auth / API Key / SSH 密钥等凭据全部经 <code>tools/credctl.js</code> 加密托管（AES-256-GCM），值不入页面、不入数据文件、不入 git；MCP 的 url query 值与 env 值一律掩码后才出站；写宿主配置前自动备份到 <code>~/.open-workbench/backup/</code>。';
  }

  /* ---------------- 当前账号会话 ---------------- */
  const SESS_SNAP = [
    { k: 'crd', cap: 'okr', name: 'CRD 目标管理' },
    { k: 'kunpeng', cap: 'cust', name: '鲲鹏 / 企典 Cookie' },
    { k: 'devata', cap: 'cust', name: '鲲鹏 CRM（devata）' },
    { k: 'opportunity', cap: 'ppl', name: '项目中心' }
  ];
  function sessItem(color, name, note, fix) {
    return '<div class="sess-it" title="' + esc(note || '') + '"><span class="d" style="background:' + color + '"></span><b>' + esc(name) + '</b>'
      + '<span style="color:var(--ink-4);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0">' + esc(note || '') + '</span>'
      + (fix ? '<a href="profile.html#cookies">修复</a>' : '') + '</div>';
  }
  /* 同一 OA 登录态覆盖多个平台：在线只展示这一行（覆盖平台作为说明） */
  function sessFromProfile(p) {
    const s = p.session || {}, lc = s.lastCheck, st = s.state;
    const color = st === 'ok' || st === 'chrome-ok' ? stColor('ok') : st === 'bad' ? '#e11d48' : st === 'unset' ? '#94a3b8' : '#d97706';
    const note = (st === 'ok' || st === 'chrome-ok' ? '有效' + (lc && lc.at ? ' · ' + S.relAge(lc.at).text : '')
      : st === 'bad' ? '失效' + (lc && lc.note ? ' · ' + lc.note : '')
        : st === 'chrome' ? '取自浏览器 · 未校验'
          : st === 'set' ? '已配置 · 未校验' : '未配置')
      + ' · 覆盖 ' + (p.platforms || []).map(function (x) { return x.name; }).join(' / ');
    return sessItem(color, 'OA 登录态（各平台共享）', note, st !== 'ok' && st !== 'chrome-ok');
  }
  /* 离线优先取四类快照的 Cookie 层：汇总成一行共享会话（逐平台明细在下面的 Cookie 表，不重复铺）；
   * 无 Cookie 层则退回旧登录态快照的按键行 */
  function sessFromSnap() {
    const h = H0(), c = h && h.cookie;
    if (c && (c.platforms || []).length) {
      const ps = c.platforms, ok = ps.filter(function (x) { return x.status === 'ok'; }).length;
      const dead = ps.filter(function (x) { return x.status === 'expired' || x.status === 'down'; }).length;
      const st = dead ? 'expired' : ok === ps.length ? 'ok' : 'degraded';
      const at = ps.map(function (x) { return x.checkedAt; }).filter(Boolean).sort().pop();
      const src = c.source || {};
      return sessItem(stColor(st), 'OA 登录态（各平台共享）',
        ok + '/' + ps.length + ' 平台登录态有效 · Cookie ' + (src.cookieCount || 0) + ' 条 / ' + (src.domainCount || 0) + ' 域名'
        + (at ? ' · 判活 ' + at.slice(5, 16) : ''), st !== 'ok');
    }
    const snap = window.__SYS_STATUS__ || {};
    return SESS_SNAP.filter(function (x) { return S.cap(x.cap) && snap[x.k]; }).map(function (x) {
      const s = snap[x.k];
      return sessItem(s.status === 'ok' ? stColor('ok') : s.status === 'expired' ? '#e11d48' : stColor(s.status), x.name,
        (s.status === 'ok' ? '有效' : stText(s.status) === s.status ? '失效' : stText(s.status)) + (s.checkedAt ? ' · ' + s.checkedAt.slice(5, 16) + ' 上次结果' : ''), s.status !== 'ok');
    }).join('') || '<div class="pf-note">暂无登录态检查结果</div>';
  }
  /* 会话卡取「更新的证据」：本地桥 /profile 的 lastCheck 与四类快照的 Cookie 层谁新用谁。
   * 两者结论可能相反（上次校验有效、刚才逐平台实测已失效），按时间取新才不会自相矛盾。 */
  function snapNewer(p) {
    const h = H0(), c = h && h.cookie;
    if (!c || !(c.platforms || []).length) return false;
    const ts = function (s) { const t = Date.parse(String(s || '').replace(' ', 'T')); return isFinite(t) ? t : 0; };
    let snapAt = 0;
    c.platforms.forEach(function (x) { snapAt = Math.max(snapAt, ts(x.checkedAt)); });
    return snapAt > ts((p.session || {}).lastCheck && p.session.lastCheck.at);
  }
  function renderSession(p) {
    const el = document.getElementById('sessWrap');
    if (!el) return;
    const u = S.user(), on = S.bridge.state().on;
    const who = u
      ? '<div style="display:flex;gap:12px;align-items:center">' + S.avatarHtml(u, 48, on ? 'on' : 'off') + '<div><b style="font-size:var(--fs-h)">' + esc(u.nick || u.realName || u.empId) + '</b>'
        + '<div class="mono" style="font-size:var(--fs-sub);color:var(--ink-4)">' + esc(u.empId) + '</div>'
        + '<div class="pf-note">' + esc(S.srcLabel(u.source)) + '</div></div></div>'
      : '<div style="display:flex;gap:12px;align-items:center">' + S.avatarHtml(null, 48) + '<div><b>未登录</b><div class="pf-note"><a href="profile.html#login" data-login="1">使用 OA 登录态登录 →</a></div></div></div>';
    const useProfile = !!(p && p.ok) && !snapNewer(p);
    const list = useProfile ? sessFromProfile(p) : sessFromSnap();
    const h = H0(), hasCookieLayer = !!(h && h.cookie && (h.cookie.platforms || []).length);
    const src = useProfile
      ? '<div class="pf-note" style="grid-column:1/-1;margin-top:-6px">来源：个人中心 OA 登录态最近校验（本地桥在线）· <a href="profile.html#cookies">去校验 →</a></div>'
      : '<div class="pf-note" style="grid-column:1/-1;margin-top:-6px">来源：' + (hasCookieLayer ? '四类健康检查 data/health.js（Cookie 层逐平台判活）' : '登录态检查 sysstatus.js')
        + (p && p.ok ? ' · 比个人中心上次校验更新' : '') + (on ? '' : '（本地服务离线，恢复后显示共享会话校验）') + '</div>';
    el.innerHTML = who + '<div class="sess-list">' + list + '</div>' + src;
    const a = el.querySelector('[data-login]');
    if (a) a.addEventListener('click', function (e) { e.preventDefault(); S.gotoLogin(); });
  }
  function renderOwnBar() {
    const el = document.getElementById('ownBar');
    if (!el) return;
    if (!S.ownerMismatch()) { el.innerHTML = ''; return; }
    const o = S.snapOwner();
    el.innerHTML = '<div class="own-bar">' + S.svgIcon('shuffle') + '<span>当前健康检查结果由 <b>' + esc(o.nick || o.empId) + '（' + esc(o.empId) + '）</b>于 ' + esc(o.at || '—') + ' 生成，与当前登录用户不一致——登录态检测结果可能不是你的会话。</span>'
      + '<a class="btn sm" href="datasource.html">用我的身份刷新</a></div>';
  }
  function loadSession() {
    renderSession(null); renderOwnBar();
    S.bridge.ping().then(function (on) {
      if (!on || !S.user()) { renderSession(null); return; }
      S.bridge.get('/profile', 8000).then(function (p) { renderSession(p); renderOwnBar(); });
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  /* 接入开关：经桥写 config.integrations 并重跑受影响组，回传新快照后整页重渲染。
   * 桥离线时 bridgeReq 也走 resolve（offline:true）——统一弹提示，不做假动作。 */
  function toggleInt(btn) {
    const kind = btn.getAttribute('data-int'), k = btn.getAttribute('data-k');
    const on = btn.getAttribute('data-on') === '1';
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = on ? '开启中…' : '关闭中…';
    S.bridge.put('/integrations/toggle', { kind: kind, k: k, enabled: on }, 300000).then(function (r) {
      if (!r || !r.ok) {
        btn.disabled = false; btn.textContent = old;
        alert((r && r.note) || '开关失败');
        return;
      }
      if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
      renderAll();
    });
  }
  /* 同名 CLI 多安装切换：写 config.bins[k] 后重跑 CLI 组并回传新快照；失败回退下拉选中项。
   * 空值＝恢复自动（清手动指定），桥侧同样按注册表候选校验路径。 */
  function switchCliBin(sel) {
    const k = sel.getAttribute('data-cli-bin'), bin = sel.value, old = sel.getAttribute('data-prev') || '';
    sel.disabled = true;
    S.bridge.ping().then(function (on) {
      if (!on) { sel.disabled = false; sel.value = old; S.fresh.offlineBar(true); return; }
      S.bridge.post('/cli/switch', { k: k, bin: bin }, 300000).then(function (r) {
        if (!r || !r.ok) {
          sel.disabled = false; sel.value = old;
          alert((r && r.note) || '切换失败');
          return;
        }
        if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
        renderAll();
      });
    });
  }
  /* Cookie 来源人工切换：写个人中心 source（PUT /profile/source）→ 复检 Cookie 组回传新快照。
   * 值与选项都来自已扫描来源/个人中心清单，不接受自由输入；Safari 只在扫描侧出现，桥不支持切换。 */
  function switchCookieSrc(sel) {
    const v = sel.value;
    if (!v) return;
    const parts = v.split('|'), mode = parts[0];
    const body = { mode: mode };
    if (mode === 'chrome') {
      body.browser = parts[1] || 'chrome';
      body.chromeProfile = parts[2] || 'Default';
    }
    sel.disabled = true;
    S.bridge.ping().then(function (on) {
      if (!on) { sel.disabled = false; S.fresh.offlineBar(true); return; }
      S.bridge.put('/profile/source', body, 30000).then(function (r) {
        if (!r || !r.ok) {
          sel.disabled = false;
          alert((r && r.note) || '切换 Cookie 来源失败');
          loadSession();
          return;
        }
        sel.disabled = false;
        loadSession();
        recheck('cookie');
      });
    });
  }
  function wire() {
    document.addEventListener('change', function (e) {
      const t = e.target;
      if (!t || !t.closest) return;
      const ms = t.closest('select[data-map]');
      if (ms) { if (ms.value) { MAP_UI[ms.getAttribute('data-map')] = ms.value; renderCookie(); renderCookieScan(); } return; }
      if (t.id === 'cookieSrcSel') { switchCookieSrc(t); return; }
      const sel = t.closest('select[data-cli-bin]');
      if (sel) { switchCliBin(sel); return; }
      /* 接入范围勾选只改本地草稿；组头全选/全不选作用于该组当前可见项 */
      const pick = t.closest('input[data-cli-pick]');
      if (pick) { CLI_DRAFT[pick.getAttribute('data-cli-pick')] = pick.checked; renderCliScan(); return; }
      const grp = t.closest('input[data-cli-grp]');
      if (grp) {
        const id = grp.getAttribute('data-cli-grp');
        cliItems().filter(function (i) { return (i.cat || 'other') === id && (i.integrated || SCAN_UI.cli); })
          .forEach(function (i) { CLI_DRAFT[i.k] = grp.checked; });
        renderCliScan();
      }
    });
    document.addEventListener('click', function (e) {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-connect')) { S.fresh.offlineBar(true); return; }
      if (b.id === 'cliScanExp') { SCAN_UI.cli = !SCAN_UI.cli; renderCliScan(); return; }
      if (b.id === 'cliAllOn' || b.id === 'cliAllOff') {
        const on = b.id === 'cliAllOn';
        cliItems().filter(function (i) { return i.integrated || SCAN_UI.cli; })
          .forEach(function (i) { CLI_DRAFT[i.k] = on; });
        renderCliScan();
        return;
      }
      if (b.id === 'cliApply') {
        S.bridge.ping().then(function (on) {
          if (!on) { S.fresh.offlineBar(true); return; }
          applyCliScope(b);
        });
        return;
      }
      if (b.id === 'cookieScanExp') { SCAN_UI.cookie = !SCAN_UI.cookie; renderCookieScan(); return; }
      if (b.id === 'agScanExp') { SCAN_UI.agents = !SCAN_UI.agents; renderAgents(); renderAgentsBar(); return; }
      if (b.hasAttribute('data-int')) {
        S.bridge.ping().then(function (on) {
          if (!on) { S.fresh.offlineBar(true); return; }
          toggleInt(b);
        });
      }
    });
    document.querySelectorAll('[data-recheck]').forEach(function (b) {
      b.addEventListener('click', function () {
        const g = b.getAttribute('data-recheck');
        S.bridge.ping().then(function (on) {
          if (!on) { S.fresh.offlineBar(true); return; }
          recheck(g);
        });
      });
    });
    /* 一键续期：开浏览器 → 等 SSO 静默续期 → 桥自动重检 Cookie 层并回传新快照 */
    const rn = document.getElementById('cookieRenew');
    if (rn) rn.addEventListener('click', async function () {
      S.bridge.ping().then(async function (on) {
        if (!on) { S.fresh.offlineBar(true); return; }
        const n = renewCount();
        if (!n) { recheck('cookie'); return; }
        const ok = await OWGlass.confirm({
          title: '打开 ' + n + ' 个续期入口？',
          message: '将用默认浏览器打开 ' + n + ' 个「登录态过期」平台的续期入口（各开一个标签页），约 12 秒后自动重跑本页判活。\n\n若浏览器停在 SSO 登录页，请先完成登录。续期全部在浏览器侧完成，工作台不碰 Cookie。',
          okText: '打开续期'
        });
        if (!ok) return;
        const msg = document.getElementById('cookieMsg');
        if (msg) { msg.hidden = false; msg.textContent = '已打开续期入口，等待 SSO 静默续期后自动复检…'; }
        busy('cookie', true);
        S.bridge.post('/health/renew', {}, 420000).then(function (r) {
          busy('cookie', false);
          if (!r || !r.ok) { if (msg) { msg.hidden = false; msg.textContent = '续期失败：' + ((r && r.note) || '未知错误'); } return; }
          if (r.snapshot) { H = r.snapshot; window.__SA_HEALTH__ = H; }
          renderAll();
          if (msg) { msg.hidden = false; msg.textContent = r.note || '已复检'; }
        });
      });
    });
    /* CLI 修复命令复制（行内按钮，事件委托到 tbody）；接入管理的缺口提示同样可复制 */
    const cliTb = document.getElementById('cliBody');
    if (cliTb) cliTb.addEventListener('click', function (e) {
      const b = e.target.closest('[data-copy]');
      if (!b) return;
      copyText(b.getAttribute('data-copy'), function () {
        const old = b.textContent;
        b.textContent = '已复制';
        setTimeout(function () { b.textContent = old; }, 1200);
      });
    });
    const cliScanList = document.getElementById('cliScanList');
    if (cliScanList) cliScanList.addEventListener('click', function (e) {
      const b = e.target.closest('[data-cli-copy]');
      if (!b) return;
      copyText(b.getAttribute('data-cli-copy'), function () {
        const old = b.textContent;
        b.textContent = '已复制';
        setTimeout(function () { b.textContent = old; }, 1200);
      });
    });
    const add = document.getElementById('mcpAdd');
    if (add) add.addEventListener('click', function () {
      const el = document.getElementById('mcpAddPanel');
      if (!el.hidden) { el.hidden = true; el.innerHTML = ''; return; }
      S.bridge.ping().then(function (on) {
        if (!on) { el.innerHTML = offlineHint('与接入 MCP'); el.hidden = false; return; }
        renderAddPanel();
      });
    });
    const grid = document.getElementById('mcpGrid');
    if (grid) grid.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-mcp]');
      if (!btn) return;
      S.bridge.ping().then(function (on) {
        if (!on) { S.fresh.offlineBar(true); return; }
        mcpAction(btn.getAttribute('data-mcp'), btn);
      });
    });
    /* MCP 工具条：搜索只重渲染网格（保住输入焦点），展开/收起重建工具条 */
    const mcpBar = document.getElementById('mcpBar');
    if (mcpBar) {
      mcpBar.addEventListener('input', function (e) {
        if (e.target.id !== 'mcpSearch') return;
        MCP_UI.q = e.target.value;
        renderMcpGrid((H0() || {}).mcp || null);
      });
      mcpBar.addEventListener('click', function (e) {
        if (e.target.id === 'mcpExpand') { MCP_UI.exp = !MCP_UI.exp; renderMcp(); return; }
        if (e.target.id === 'mcpSrcClear') { MCP_UI.src = ''; renderMcp(); return; }
      });
    }
    /* 来源卡即筛选器：点卡只列该来源登记的连接器，再点还原 */
    const mcpSrcs = document.getElementById('mcpSrcs');
    if (mcpSrcs) mcpSrcs.addEventListener('click', function (e) {
      const card = e.target.closest('.mcp-src');
      if (!card) return;
      const role = card.getAttribute('data-role');
      MCP_UI.src = MCP_UI.src === role ? '' : role;
      renderMcp();
    });
  }

  S.boot(function () {
    S.panelTabs('#hRoot', { persist: 'health' });
    loadSession();
    S.onUser(function () { loadSession(); });
    renderAll();
    renderHosts();
    wire();
    bindSkillEvents();
    /* 桥在线时拉一次实时发现（配置文件可能刚被 Qoder 改过，快照会滞后）；离线纯快照渲染 */
    S.bridge.ping().then(function (on) {
      if (!on) return;
      S.bridge.get('/health/state', 8000).then(function (r) {
        if (r && r.ok && r.snapshot && r.snapshot.generatedAt && (!H || r.snapshot.generatedAt > H.generatedAt)) {
          H = r.snapshot; window.__SA_HEALTH__ = H; renderAll();
        }
      });
    });
  });
})();
