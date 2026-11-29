/* ============================================================
 * 系统设置 settings.html
 * 分区：能力与页面（插件中心＋能力开关，唯一开关家）/ 插件市场（外置包安装·升级·启停·卸载）/ 外观（浅色·深色·自动）/ 本地桥 /
 *       可执行文件与路径 / 浏览器 / 数据刷新 / 本地工作 LIVE / AI 提示词 / 待回复与上下文 / 知识库接入 /
 *       用户空间 / 安全 / 公众号与品牌 / 系统工具 / 问题反馈 / 版本与升级 / 关于
 * 数据：本地桥 GET|PUT /config · GET|POST /plugins* · GET /users · DELETE /users/:empId · GET /health · GET|PUT /wechat-qr
 *      问题反馈通道状态读 GET /feedback（不含 token），页面提交走顶栏反馈弹窗。
 *      品牌 Logo 图片经 POST /brand/logo 上传到用户配置的 OSS 桶（未配置时禁用并提示），返回 URL 回填 brand.logo 后显式保存
 * AI 提示词分区改的是 config.json 的 prompts 段（scripts/lib/prompts.js 覆盖层），提交带 baseHash，
 * 与其他 tab 同时编辑时后到者得 409 并可一键载入对方的改动，不会静默互相覆盖。
 * 配置写 ~/.open-workbench/config.json（env > config.json > 默认值）；env 覆盖项只读提示。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('stRoot');
  const ST = { on: false, cfg: null, users: null, health: null, caps: null, pk: null, wechat: null, upd: null, updCheck: null, busy: '', msg: {}, fb: null, skills: null, mkeys: null, mcpNew: null, skRes: null };
  const VERSION = '2.0.0';

  const SECS = [
    { id: 'caps', t: '能力与页面' },
    { id: 'market', t: '插件市场' },
    { id: 'appearance', t: '外观' },
    { id: 'skillmcp', t: '技能与 MCP' },
    { id: 'bridge', t: '本地桥' },
    { id: 'bins', t: '可执行文件与路径' },
    { id: 'browser', t: '浏览器' },
    { id: 'refresh', t: '数据刷新' },
    { id: 'wlive', t: '本地工作 LIVE' },
    { id: 'prompts', t: 'AI 提示词' },
    { id: 'reply', t: '待回复与上下文' },
    { id: 'kb', t: '知识库接入' },
    { id: 'users', t: '用户空间' },
    { id: 'security', t: '安全' },
    { id: 'wechat', t: '公众号与品牌' },
    { id: 'syslinks', t: '系统工具' },
    { id: 'feedback', t: '问题反馈' },
    { id: 'update', t: '版本与升级' },
    { id: 'about', t: '关于' }
  ];
  /* 旧锚点兼容：#plugins 并入「能力与页面」tab 后仍可深链 */
  const HASH_ALIAS = { plugins: 'caps' };
  const BIN_META = {
    a1: { t: 'a1 CLI', d: 'Aone / NCS 登录态探活与代码库清单（data 组）' },
    dws: { t: '钉钉 DWS CLI', d: '日程 / 待办 / 知识库 / 钉群（dingtalk · presales · ops 组）' },
    qoderwake: { t: 'qoderwake CLI', d: '本地 daemon 探活与端点（data · presales 组）' },
    python3: { t: 'python3', d: 'tools/*.py 取数脚本解释器' },
    bl: { t: '百炼 CLI（bl）', d: '待回复判定层：decision-model-preview（npm i -g bailian-cli）' },
    kunpengTools: { t: 'kunpengTools 目录', d: 'kunpeng_ecid.py 所在目录；留空按 ~/.qoder/skills/kunpeng-ecid-mcp → ~/.qoderwork/tools/kunpeng-ecid 自动查找' }
  };
  const GROUP_T = { data: '探针聚合', okr: '目标', cust: '客户画像', custfiles: '客户文件', leads: '线索', ppl: '商务项目', presales: '知识与资料', ops: '群运营', dingtalk: '钉钉办公', worklog: '工作日志' };

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(String(ts).replace(' ', 'T'));
    if (isNaN(d.getTime())) return String(ts).slice(0, 16);
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function bytes(n) {
    n = +n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function srcTag(it) {
    if (it.source === 'env') return '<span class="tag amber" title="环境变量 ' + esc(it.env) + ' 覆盖，页面修改不生效">env · ' + esc(it.env) + '</span>';
    if (it.source === 'file') return '<span class="tag blue">config.json</span>';
    return '<span class="tag b">默认值</span>';
  }
  function existTag(it) {
    return it.exists ? '<span class="tag green">存在</span>' : '<span class="tag red">未找到</span>';
  }
  function msgHtml(k) {
    const m = ST.msg[k];
    if (!m) return '';
    return '<span class="pf-note" style="color:' + (m.ok ? 'var(--green)' : '#e11d48') + '">' + esc(m.t) + '</span>';
  }
  function saveBtn(k, label) {
    return '<div class="pf-row" style="margin-top:12px"><button class="btn primary sm" type="button" data-save="' + k + '"' + (ST.busy ? ' disabled' : '') + '>'
      + (ST.busy === k ? '保存中…' : (label || '保存')) + '</button>' + msgHtml(k) + '</div>';
  }
  function offlineHtml() {
    return '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：系统设置需要本地服务读写 <code>~/.open-workbench/config.json</code>。服务恢复后'
      + '<button class="btn sm" type="button" data-a="reping" style="margin:0 6px">重新检测</button>。</div></div>';
  }

  /* ---------------- 各分区 ---------------- */
  /* 插件中心（产品层开关，两级）：一级按产品域批量控制，二级是域内原子能力 / 数据能力 / 页面。
   * - 原子能力登记在 assets/models/atoms-model.js（跨页复用组件，可独立关闭）；
   * - 数据能力来自 datasource-model.caps（取数通道，带缺失修复提示）；
   * - 页面来自 core.PAGES / plugins-model。
   * 三者语义一致：自动＝依赖就绪即开；开启＝强制；关闭＝隐藏页面 / 降级组件。 */
  function pluginsSec() {
    const reg = (window.OW_PLUGINS && window.OW_PLUGINS.plugins) || [];
    const atoms = (window.OW_ATOMS_MODEL && window.OW_ATOMS_MODEL.atoms) || [];
    const plModes = (ST.cfg && ST.cfg.plugins) || {};
    const atomModesCfg = (ST.cfg && ST.cfg.atoms) || {};
    const atomStates = (ST.caps && ST.caps.atoms) || null;
    const capsState = (ST.caps && ST.caps.caps) || {};
    const capReg = (window.OW_DATASOURCE && window.OW_DATASOURCE.caps) || [];
    const pt = {}; (S.PAGES || []).forEach(function (p) { pt[p.id] = p; });
    const regById = {};
    reg.forEach(function (pl) { regById[pl.id] = pl; });
    const MODE = { auto: '自动', on: '开启', off: '关闭' };
    const BULK = { auto: '批量：自动', on: '批量：开启', off: '批量：关闭' };
    const sel = function (attr, id, cur) {
      return '<select ' + attr + '="' + esc(id) + '" class="fld-sel pl-sel"' + (ST.busy ? ' disabled' : '') + '>'
        + Object.keys(MODE).map(function (m) { return '<option value="' + m + '"' + (cur === m ? ' selected' : '') + '>' + MODE[m] + '</option>'; }).join('')
        + '</select>';
    };
    const bulkSel = function (id) {
      return '<select data-plgall="' + esc(id) + '" class="fld-sel pl-sel"' + (ST.busy ? ' disabled' : '') + '>'
        + Object.keys(BULK).map(function (m) { return '<option value="' + m + '">' + BULK[m] + '</option>'; }).join('')
        + '</select>';
    };

    /* 页面卡 */
    function cardOf(pl) {
      const pg = pt[pl.id] || { t: pl.id, ico: '⬡', file: pl.id + '.html' };
      const capsList = capReg.filter(function (c) { return (c.pages || []).indexOf(pl.id) >= 0; });
      const depsOk = capsList.length > 0 && capsList.some(function (c) { return capsState[c.id] && capsState[c.id].state === 'ok'; });
      const chips = capsList.length ? capsList.map(function (c) {
        const ok = capsState[c.id] && capsState[c.id].state === 'ok';
        return '<span class="tag ' + (ok ? 'green' : 'amber') + '" title="能力 ' + esc(c.id) + '">' + esc(c.t) + (ok ? '' : ' · 未配置') + '</span>';
      }).join(' ') : (pl.core ? '<span class="tag b">无外部依赖</span>' : '<span class="tag b">默认关闭 · 可设置开启</span>');
      const cur = plModes[pl.id] || 'auto';
      const ctrl = pl.core ? '<span class="tag blue">内置 · 常显</span>' : sel('data-pluginf', pl.id, cur);
      const guideBtn = (!pl.core && pl.guide && !depsOk)
        ? ' <a class="btn sm" href="setup.html#guide/' + esc(pl.guide) + '" style="margin-left:6px">接入指引 →</a>' : '';
      return '<div class="card pad" style="margin:0">'
        + '<div style="display:flex;align-items:center;gap:8px"><span style="font-size:18px">' + esc(pg.ico) + '</span><b>' + esc(pg.t) + '</b>'
        + '<span class="mono pl-cid">' + esc(pl.id) + '</span>'
        + '<span style="margin-left:auto">' + ctrl + '</span></div>'
        + '<div class="rs" style="margin-top:6px">' + esc(pl.d || '') + '</div>'
        + '<div style="margin-top:8px;display:flex;align-items:center;flex-wrap:wrap;gap:4px">' + chips + guideBtn + '</div>'
        + '</div>';
    }

    /* 原子能力行：状态来自 caps 快照（atomStates），配置模式兜底 config.atoms */
    function atomRow(a) {
      const st = atomStates ? atomStates[a.id] : null;
      const cur = (st && st.mode) || atomModesCfg[a.id] || 'auto';
      const tag = st
        ? (st.enabled ? '<span class="tag green">已开启</span>'
          : (st.mode === 'auto' && !st.depsOk ? '<span class="tag amber">依赖未就绪</span>' : '<span class="tag tbd">已关闭</span>'))
        : '<span class="tag b">状态未知</span>';
      const pages = (a.pages || []).map(function (p) { return (pt[p] && pt[p].t) || p; });
      const deps = (a.deps || []).map(function (d) { const c = capReg.filter(function (x) { return x.id === d; })[0]; return (c && c.t) || d; });
      return '<div class="pl-row"><div class="pl-row-main"><b>' + esc(a.t) + '</b> <span class="mono pl-cid">' + esc(a.id) + '</span>'
        + '<div class="rs">' + esc(a.d || '') + '</div>'
        + (pages.length ? '<div class="rs">影响页面：' + esc(pages.join('、')) + '</div>' : '')
        + (deps.length ? '<div class="rs">依赖能力：' + esc(deps.join('、')) + (st && st.mode === 'auto' && !st.depsOk ? '（未就绪）' : '') + '</div>' : '')
        + '</div><div class="pl-row-side">' + tag + ' ' + sel('data-atomf', a.id, cur) + '</div></div>';
    }

    /* 数据能力行：沿用能力页的缺失项 / 修复链接口径 */
    function capRow(c) {
      const v = ST.caps ? (capsState[c.id] || null) : null;
      const st = v ? v.state : null;
      const cur = ((ST.cfg && ST.cfg.features) || {})[c.id] || 'auto';
      const stTag = st === 'ok' ? '<span class="tag green">就绪</span>'
        : st === 'disabled' ? '<span class="tag tbd">已关闭</span>'
          : st == null ? '<span class="tag tbd">未知</span>' : '<span class="tag amber">未配置</span>';
      const fixLink = function (m) {
        if ((m.fix || '').indexOf('bins.') >= 0) return ' · <a href="#bins">前往可执行文件设置 →</a>';
        if (m.name === 'kb.sources') return ' · <a href="#kb">前往知识库设置 →</a>';
        return '';
      };
      const miss = (v && v.missing) || [];
      const det = st === 'disabled' ? '<div class="rs">已手动关闭：相关页面 / 区块隐藏，刷新组跳过</div>'
        : st == null ? '<div class="rs">实时状态不可用（本地桥需重启以支持能力判定），仍可修改开关</div>'
          : miss.length ? miss.map(function (m) { return '<div class="rs" style="color:#b45309">缺：' + esc(m.fix) + fixLink(m) + '</div>'; }).join('')
            : (v.forced ? '<div class="rs" style="color:var(--amber)">强制开启中：依赖缺失，功能可能报错</div>' : '');
      const pages = (c.pages || []).map(function (p) { return (pt[p] && pt[p].t) || p; });
      return '<div class="pl-row"><div class="pl-row-main"><b>' + esc((v && v.t) || c.t) + '</b> <span class="mono pl-cid">' + esc(c.id)
        + (c.grp ? ' · 刷新组 ' + esc(c.grp) : '') + '</span>'
        + (pages.length ? '<div class="rs">影响页面：' + esc(pages.join('、')) + '</div>' : '')
        + det + '</div><div class="pl-row-side">' + stTag + ' ' + sel('data-capsf', c.id, cur) + '</div></div>';
    }

    /* 归属：原子按首个影响页面所在域，数据能力同理；无页面的进「跨域能力」 */
    const domOfPage = function (id) { const m = S.moduleOf ? S.moduleOf(id) : null; return (m && m.id) || '__common'; };
    const atomDom = {}, capDom = {};
    atoms.forEach(function (a) { atomDom[a.id] = (a.pages || []).length ? domOfPage(a.pages[0]) : '__common'; });
    capReg.forEach(function (c) { capDom[c.id] = (c.pages || []).length ? domOfPage(c.pages[0]) : '__common'; });

    const groups = [];
    const grouped = {};
    (S.MODULES || []).forEach(function (m) {
      const aids = atoms.filter(function (a) { return atomDom[a.id] === m.id; });
      const cids = capReg.filter(function (c) { return capDom[c.id] === m.id; });
      const pids = (m.pages || []).filter(function (id) { return regById[id]; });
      if (!aids.length && !cids.length && !pids.length) return;
      pids.forEach(function (id) { grouped[id] = 1; });
      groups.push('<div class="pl-grp" data-domain="' + esc(m.id) + '">'
        + '<div class="pl-grp-h"><b>' + esc(m.t) + '</b><span>' + esc(m.d || '') + '</span><span class="pl-grp-ctl">' + bulkSel(m.id) + '</span></div>'
        + (aids.length ? '<div class="pl-sub"><div class="pl-sub-h">原子能力</div>' + aids.map(atomRow).join('') + '</div>' : '')
        + (cids.length ? '<div class="pl-sub"><div class="pl-sub-h">数据能力</div>' + cids.map(capRow).join('') + '</div>' : '')
        + (pids.length ? '<div class="pl-sub"><div class="pl-sub-h">页面</div><div class="pl-grid">' + pids.map(function (id) { return cardOf(regById[id]); }).join('') + '</div></div>' : '')
        + '</div>');
    });
    const commonAtoms = atoms.filter(function (a) { return atomDom[a.id] === '__common'; });
    const commonCaps = capReg.filter(function (c) { return capDom[c.id] === '__common'; });
    if (commonAtoms.length || commonCaps.length) {
      groups.push('<div class="pl-grp" data-domain="__common"><div class="pl-grp-h"><b>跨域能力</b><span>未绑定具体页面的数据能力 / 原子</span><span class="pl-grp-ctl">' + bulkSel('__common') + '</span></div>'
        + (commonAtoms.length ? '<div class="pl-sub"><div class="pl-sub-h">原子能力</div>' + commonAtoms.map(atomRow).join('') + '</div>' : '')
        + (commonCaps.length ? '<div class="pl-sub"><div class="pl-sub-h">数据能力</div>' + commonCaps.map(capRow).join('') + '</div>' : '')
        + '</div>');
    }
    const orphans = reg.filter(function (pl) { return !grouped[pl.id]; });
    if (orphans.length) {
      groups.push('<div class="pl-grp" data-domain="__other"><div class="pl-grp-h"><b>其他页面</b><span>未归属产品域的页面</span></div>'
        + '<div class="pl-sub"><div class="pl-grid">' + orphans.map(cardOf).join('') + '</div></div></div>');
    }
    return '<div class="card pad st-sec" id="plugins"><h3>能力与页面</h3>'
      + '<div class="sub">两级开关：产品域可批量设置，域内再分「原子能力（跨页复用组件）· 数据能力（取数通道）· 页面」。'
      + '自动＝依赖就绪即开启（未配置即隐藏 / 降级）；开启＝强制启用（缺依赖可能报错）；关闭＝隐藏页面、降级组件、刷新组跳过。保存后立即生效并重写能力清单</div>'
      + groups.join('') + saveBtn('caps') + '</div>';
  }
  function bridgeSec() {
    const b = (ST.cfg && ST.cfg.bridge) || {}, h = ST.health || {};
    const row = function (k, v) { return '<div class="st-row"><b>' + k + '</b><div>' + v + '</div><span></span></div>'; };
    return '<div class="card pad st-sec" id="bridge"><h3>本地桥</h3><div class="sub">scripts/bridge.js · 仅监听 127.0.0.1，命令白名单；页面写请求必带 X-Open-Workbench 头</div>'
      + (ST.on
        ? row('状态', '<span class="tag green">在线</span>' + (b.busy ? ' <span class="tag amber">执行中 · ' + esc(b.busy) + '</span>' : ''))
          + row('端口', '<span class="mono">127.0.0.1:' + esc(b.port || h.port || '') + '</span>')
          + row('pid', '<span class="mono">' + esc(b.pid || h.pid || '') + '</span>' + (b.node ? ' · Node ' + esc(b.node) : ''))
          + row('启动时间', esc(fmtTime(b.startedAt || h.startedAt)))
          + row('动作白名单', ((b.actions || h.actions || []).map(function (a) { return '<span class="tag b" style="margin:0 4px 4px 0">' + esc(a) + '</span>'; }).join('') || '—'))
          + row('项目目录', '<span class="mono">' + esc((ST.cfg && ST.cfg.root) || h.root || '') + '</span>')
        : row('状态', '<span class="tag red">离线</span>') + row('启动', '随开机常驻（<code>npm run agent:install</code>）· 手动 <code>npm run bridge</code> · 端口 8765–8769 依次尝试'))
      + '</div>';
  }
  function binsSec() {
    const bins = ST.cfg.bins;
    return '<div class="card pad st-sec" id="bins"><h3>可执行文件与路径</h3><div class="sub">值留空即恢复默认；「实际解析」为 refresh / bridge 子进程将使用的路径（含 ~/.qoder/bin、~/.local/bin、Homebrew 补充 PATH）</div>'
      + Object.keys(BIN_META).filter(function (k) { return bins[k]; }).map(function (k) {
        const it = bins[k], m = BIN_META[k];
        return '<div class="st-row"><div><b>' + esc(m.t) + '</b><div class="rs">' + esc(m.d) + '</div></div>'
          + '<div><input data-bin="' + k + '" value="' + esc(it.source === 'file' ? it.value : '') + '" placeholder="' + esc(it.def || '（自动查找）') + '"' + (it.source === 'env' ? ' disabled' : '') + ' spellcheck="false"/>'
          + '<div class="rs">实际解析：<span class="mono">' + esc(it.resolved || '—') + '</span></div></div>'
          + '<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">' + srcTag(it) + existTag(it) + '</div></div>';
      }).join('') + saveBtn('bins') + '</div>';
  }
  function browserSec() {
    const br = ST.cfg.browser, cdp = br.cdp;
    return '<div class="card pad st-sec" id="browser"><h3>浏览器</h3><div class="sub">Chrome CDP 用于 data 组标签实时取数。Chrome profile（Cookie 来源）唯一入口在个人中心「Cookie 来源」；全局兜底默认可经环境变量 CHROME_PROFILE 覆盖，此处不再重复选择</div>'
      + '<div class="st-row"><div><b>Chrome CDP 地址</b><div class="rs">只允许 127.0.0.1 / localhost</div></div>'
      + '<div><input data-br="cdp" value="' + esc(cdp.value || '') + '" placeholder="' + esc(cdp.def) + '"' + (cdp.source === 'env' ? ' disabled' : '') + ' spellcheck="false"/></div>'
      + '<div>' + srcTag(cdp) + '</div></div>'
      + saveBtn('browser') + '</div>';
  }
  function refreshSec() {
    const r = ST.cfg.refresh || {}, gs = ST.cfg.groups || Object.keys(GROUP_T);
    const on = r.groups || {}, to = r.timeoutSec || {};
    return '<div class="card pad st-sec" id="refresh"><h3>数据更新</h3><div class="sub">关闭的数据源在全量更新时跳过（单独指定仍执行），也不会被自动更新挑中；超时留空用内置值（10–7200 秒）</div>'
      + '<table class="st-users"><thead><tr><th>刷新组</th><th>启用</th><th>超时（秒）</th></tr></thead><tbody>'
      + gs.map(function (g) {
        return '<tr><td><b>' + esc(GROUP_T[g] || g) + '</b> <span class="mono" style="color:var(--ink-4)">' + esc(g) + '</span></td>'
          + '<td><label class="st-sw"><input type="checkbox" data-rg="' + g + '"' + (on[g] !== false ? ' checked' : '') + '/>' + (on[g] !== false ? '启用' : '停用') + '</label></td>'
          + '<td><input data-rt="' + g + '" type="number" min="10" max="7200" value="' + esc(to[g] != null ? to[g] : '') + '" placeholder="内置" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></td></tr>';
      }).join('') + '</tbody></table>' + saveBtn('refresh') + '</div>';
  }
  function wliveSec() {
    const w = ST.wlive || {}, cfg = w.cfg || {}, watcher = w.watcher || {};
    const snap = watcher.snapshot || {};
    const dirs = ST.wliveDirs || [];
    const dirRows = dirs.length ? dirs.map(function (d, i) {
      return '<tr><td class="mono" style="word-break:break-all">' + esc(d) + '</td>'
        + '<td style="text-align:right"><button class="btn sm danger" type="button" data-wlive-del="' + i + '"' + (ST.busy ? ' disabled' : '') + '>移除</button></td></tr>';
    }).join('') : '<tr><td class="pf-note">未监听人工目录（智能体会话采集不受影响）</td><td></td></tr>';
    const wstate = watcher.running
      ? '<span class="tag green">运行中</span>' + (snap.status === 'degraded' ? ' <span class="tag amber">部分实例异常</span>' : '')
      : (watcher.enabled === false ? '<span class="tag tbd">已关停</span>' : '<span class="tag red">未运行</span>');
    return '<div class="card pad st-sec" id="wlive"><h3>本地工作 LIVE</h3>'
      + '<div class="sub">桥内 watcher 每 ' + esc(String(cfg.pollSec || 45)) + 's 自动扫描本机 Qoder* / QwenWork* / Codex 智能体会话（AI 初分类，走 QoderCLI 免 Key），并监听下列人工治理目录的文件变更；统一落 <code>data/worklog-live.js</code>，工作流页「执行记录」顶部待复核。保存后自动重载 watcher</div>'
      + '<div class="st-row"><div><b>采集器状态</b><div class="rs">更新于 ' + esc(fmtTime((snap.lastRunAt || '').replace('T', ' '))) + ' · 清单 ' + esc(String((snap.counts && snap.counts.total) || 0)) + ' 项 · 实例在线 ' + ((snap.instances || []).filter(function (x) { return x.ok; }).length) + '/' + ((snap.instances || []).length) + '</div></div><div>' + wstate + '</div><span></span></div>'
      + '<div class="st-row"><div><b>人工治理目录</b><div class="rs">文件变更防抖 6s 归并；仓库内目录存相对路径，仓库外用绝对路径</div></div>'
      + '<div><table class="st-users"><tbody>' + dirRows + '</tbody></table>'
      + '<div class="pf-row" style="margin-top:8px"><button class="btn sm" type="button" data-a="wlive-pick"' + (ST.busy ? ' disabled' : '') + '>＋ 选择目录…</button>' + msgHtml('wlive-pick') + '</div></div><span></span></div>'
      + '<div class="st-row"><div><b>Obsidian 笔记窗口（天）</b><div class="rs">库内该天数内编辑过的笔记入 LIVE（frontmatter tags 映射环节、双链与 deep link 回跳）；空库或未安装自动隐藏</div></div>'
      + '<div><input data-wlive="obsidianDays" type="number" min="1" max="90" value="' + esc(cfg.obsidianDays != null ? cfg.obsidianDays : 7) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></div><span></span></div>'
      + '<div class="st-row"><div><b>沉默阈值（分钟）</b><div class="rs">会话末轮距今不足该时长视为进行中，暂缓入清单</div></div>'
      + '<div><input data-wlive="silenceMin" type="number" min="1" max="120" value="' + esc(cfg.silenceMin != null ? cfg.silenceMin : 10) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></div><span></span></div>'
      + '<div class="st-row"><div><b>轮询间隔（秒）</b><div class="rs">智能体实例库扫描周期，最小 15s</div></div>'
      + '<div><input data-wlive="pollSec" type="number" min="15" max="600" value="' + esc(cfg.pollSec != null ? cfg.pollSec : 45) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></div><span></span></div>'
      + '<div class="st-row"><div><b>AI 初分类</b><div class="rs">关闭后新条目全部按关键词规则兜底（置信度低）</div></div>'
      + '<div><label class="st-sw"><input type="checkbox" data-wlive="ai"' + (cfg.ai !== false ? ' checked' : '') + '/>' + (cfg.ai !== false ? '启用' : '停用') + '</label></div><span></span></div>'
      + saveBtn('wlive') + '</div>';
  }

  /* ---------------- AI 提示词 ----------------
   * 清单来自桥 GET /config 的 prompts 段（scripts/lib/prompts.js 注册表 + 覆盖层）。
   * 覆盖层存 ~/.open-workbench/config.json 的 prompts 段；某条与代码内默认一致就不进覆盖表（= 恢复默认）。
   * 保存带 baseHash：别的 tab 先改过就 409，回传当前清单让你对照，不会静默盖掉别人的改动。 */
  const PROMPT_SCOPE_T = { 'ai-suggest': '生成建议', extract: '信息提炼', classify: '分类打标' };
  function promptCard(p) {
    const vars = (p.vars || []).map(function (v) { return '<code>{{' + esc(v.name) + '}}</code> ' + esc(v.desc || ''); }).join(' · ');
    const over = p.source === 'override';
    return '<details class="pm-item' + (over ? ' open' : '') + '" data-pm="' + esc(p.id) + '">'
      + '<summary><b>' + esc(p.title) + '</b> <span class="mono" style="color:var(--ink-4)">' + esc(p.id) + '</span> '
      + '<span class="tag ' + (over ? 'amber' : 'b') + '">' + (over ? '已改' : '内置') + '</span>'
      + '<span class="tag">' + esc(PROMPT_SCOPE_T[p.scope] || p.scope || '') + '</span>'
      + (p.engine === 'local-only' ? '<span class="tag green" title="含不可外发素材，只走本机 QoderCLI，云端引擎直接拒绝">仅本机</span>' : '')
      + '<span class="hint" style="margin-left:auto">' + esc(p.owner || '') + '</span></summary>'
      + '<div class="pm-body">'
      + (p.untrustedData ? '<div class="pf-note">素材段由代码拼装并标注为不可信数据；这里只改<b>指令</b>部分。回包仍有白名单校验，越界的字段会被丢弃。</div>' : '')
      + '<textarea data-prompt="' + esc(p.id) + '" rows="11" spellcheck="false" aria-label="' + esc(p.title) + ' 提示词">' + esc(p.text) + '</textarea>'
      + '<div class="hint" style="margin-top:6px">占位符：' + (vars || '无')
      + ' · <code>{{data}}</code> = 不可信素材注入位（删掉也会自动追加到末尾，素材永远在指令之后）</div>'
      + (p.jsonSchema ? '<div class="hint">要求模型输出：<code>' + esc(p.jsonSchema) + '</code>（改 schema 需同步改调用方的校验，否则回包会被丢弃）</div>' : '')
      + '<div class="pf-row" style="margin-top:8px;gap:8px">'
      + '<button class="btn xs" type="button" data-prompt-reset="' + esc(p.id) + '">恢复默认</button>'
      + '<span class="hint">' + (over ? '改于 ' + esc(fmtTime(p.updatedAt)) : '与代码内默认一致') + ' · ' + (p.text || '').length + ' 字</span>'
      + '</div></div></details>';
  }
  function promptsSec() {
    const list = (ST.cfg && ST.cfg.prompts) || [];
    if (!list.length) {
      return '<div class="card pad st-sec" id="prompts"><h3>AI 提示词</h3>'
        + '<div class="pf-note">未取到提示词清单：本地服务版本过旧（需含 <code>scripts/lib/prompts.js</code>）。</div></div>';
    }
    const changed = list.filter(function (p) { return p.source === 'override'; }).length;
    return '<div class="card pad st-sec" id="prompts"><h3>AI 提示词</h3>'
      + '<div class="sub">工作台内置的 ' + list.length + ' 条提示词' + (changed ? '，其中 <b>' + changed + '</b> 条已被改过' : '，全部为代码内默认')
      + '。改动存 <code>~/.open-workbench/config.json</code>，写前自动备份、可随时恢复默认；升级工作台不会丢，但代码内默认变了也不会自动跟进。</div>'
      + '<div class="pf-note" style="margin-top:6px">个人上下文：AI 调用时会动态叠人设三文件与 Qoder 记忆等可信背景（注入在提示词之前、不可信素材之前），开关与上限在 <a href="profile.html#persona">个人中心 → 人设与上下文</a> 维护；整体回滚开关 <code>OW_CONTEXT=off</code>。</div>'
      + list.map(promptCard).join('')
      + '<div class="pf-row" style="margin-top:12px;gap:8px">'
      + '<button class="btn sm" type="button" data-prompts-resetall>全部恢复默认</button>'
      + '<span class="hint">保存是全量提交：没改的条目按当前文本原样提交，与默认一致的自动从覆盖层移除</span>'
      + '</div>'
      + (ST.promptsConflict
        ? '<div class="pf-note" style="margin-top:10px;color:#b45309">检测到其他页面已改过提示词。'
          + '<button class="btn xs" type="button" data-prompts-take style="margin-left:6px">载入其他页面的改动</button></div>' : '')
      + saveBtn('prompts', '保存全部提示词') + '</div>';
  }
  /* ---------------- 待回复与上下文 ----------------
   * 改 config.json 的 replyAi.context 段（scripts/lib/reply/enrich.js 消费）：
   * KB 联邦检索的查询词只由会话名 / 客户名 / 机会名拼出（绝不含聊天正文），默认全关、在此逐源放开；
   * 客户组织架构数据存 data/cust_org.json（仓库外 0600），与画像 / 本体找人一样恒本机。 */
  const CO_SAMPLE = '{"customers":{"示例客户":{"items":[{"dept":"交付部","name":"张三","title":"交付经理","contact":"钉钉：张三"}]}}}';
  function replySec() {
    const ra = (ST.cfg || {}).replyAi || {};
    const c = ra.context || {};
    const d = ra.decision || {};
    const de = ra.decisionEngine || {};
    const modeVal = ['auto', 'on', 'off'].indexOf(d.mode) >= 0 ? d.mode : 'auto';
    const kb = c.kb || {};
    const kbConf = (ST.kb && ST.kb.kb) || { sources: [] };
    const picked = kb.sources || [];
    const enabledSources = (kbConf.sources || []).filter(function (s) { return s.enabled; });
    const srcRows = enabledSources.length ? enabledSources.map(function (s) {
      const on = picked.indexOf(s.id) >= 0;
      return '<tr><td><div><b>' + esc(s.name) + '</b><div class="rs mono">' + esc(s.type) + ' · ' + esc(s.id) + '</div></div></td>'
        + '<td style="text-align:right"><label class="st-sw"><input type="checkbox" data-rkbs="' + esc(s.id) + '"' + (on ? ' checked' : '') + (kb.enabled ? '' : ' disabled') + '/>' + (on ? '已选' : '未选') + '</label></td></tr>';
    }).join('') : '<tr><td class="pf-note">暂无已启用的知识库源。先到 <a href="#kb">知识库接入</a> 启用并测试源，再回来勾选待回复要查哪些。</td><td></td></tr>';
    const org = ST.custorg || { customers: [] };
    const orgRows = (org.customers || []).map(function (cu) {
      return '<tr><td><b>' + esc(cu.name || cu.key) + '</b> <span class="mono" style="color:var(--ink-4);font-size:var(--fs-meta)">' + esc(cu.key) + '</span>'
        + '<div class="rs">' + (cu.items || []).map(function (r) { return esc([r.dept, r.name, r.title].filter(Boolean).join(' · ')); }).filter(Boolean).join('；') + '</div></td>'
        + '<td class="mono" style="text-align:right">' + esc(String(cu.rows || 0)) + ' 行</td></tr>';
    }).join('');
    return '<div class="card pad st-sec" id="reply"><h3>AI 上下文增强</h3>'
      + '<div class="sub">「消息中心 → 待回复」展开生成建议时自动叠加四类上下文：客户画像（<code>data/cust_profiles.js</code>）、组织架构数据、本体找人（谁管这个客户 / 谁在群里）、知识库产品资料。前三类恒本机不出网；知识库检索经云通道，查询词只由<b>会话名 / 客户名 / 项目名</b>拼出（绝不含聊天正文），默认全关、在此逐源放开。钉钉建议可勾选 @ 本体找到的人，发送时随正文 @ 对方。</div>'
      + '<div class="st-row"><div><b>知识库产品资料检索</b><div class="rs">开启后按会话名查已勾选的知识库源，命中片段注入建议生成；AI 只可引用、不作事实依据</div></div>'
      + '<div><label class="st-sw"><input type="checkbox" data-rkc="kben"' + (kb.enabled ? ' checked' : '') + '/>' + (kb.enabled ? '启用' : '停用') + '</label></div><span></span></div>'
      + '<div class="st-row"><div><b>参与检索的源</b><div class="rs">只列「知识库接入」里已启用的源；全部不勾＝不做 KB 检索</div></div>'
      + '<div><table class="st-users" style="max-width:520px"><tbody>' + srcRows + '</tbody></table></div><span></span></div>'
      + '<div class="st-row"><div><b>命中片段上限</b><div class="rs">每次生成注入的 KB 片段数（0–8）</div></div>'
      + '<div><input data-rkc="maxKbHits" type="number" min="0" max="8" value="' + esc(String(c.maxKbHits != null ? c.maxKbHits : 3)) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></div><span></span></div>'
      + '<div class="st-row"><div><b>上下文总字数上限</b><div class="rs">画像＋组织＋找人＋KB 合计截断长度（400–6000 字符）</div></div>'
      + '<div><input data-rkc="maxChars" type="number" min="400" max="6000" value="' + esc(String(c.maxChars != null ? c.maxChars : 1600)) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></div><span></span></div>'
      + '<div class="st-row"><div><b>回复工作流</b><div class="rs">按对话分类（产品答疑 / 技术求助 / …）走不同回复流程：每类可配专属要求、语气、上下文来源与引擎，默认本机、云端须逐类显式确认。配置在独立页面</div></div>'
      + '<div><a class="btn xs" href="reply-workflow.html">打开回复工作流页</a></div><span></span></div>'
      + '<h3 style="margin-top:18px;font-size:var(--fs-body)">待回复判定（百炼决策模型）</h3>'
      + '<div class="sub">每次聚合后，对新出现 / 对话推进的候选调百炼 <code>decision-model-preview</code>，一次前向给出「是否需回复 / 是否寒暄 / 是否问句 / 紧急度」，按会话指纹缓存不重跑。判定层允许出机：只发<b>对方最后一条</b>（≤' + esc(String(d.maxMsgChars != null ? d.maxMsgChars : 400)) + ' 字）+ 会话元数据，经 stdin→TLS，不落盘、不进日志；落库只有概率与标签。建议正文仍由本机 QoderCLI 生成（localOnly 硬失败）。</div>'
      + '<div class="st-row"><div><b>判定引擎</b><div class="rs">' + esc(modeVal === 'off' ? '已关停，按规则层判定'
        : (de.ready ? 'bl + API Key + 业务空间齐备' : (de.note || '未就绪，当前按规则层判定')))
      + (de.workspaceId ? ' · 空间 <span class="mono">' + esc(de.workspaceId) + '</span>' : '') + '</div></div>'
      + '<div>' + (modeVal === 'off' ? '<span class="tag b">已关停</span>'
        : (de.ready ? '<span class="tag green">就绪</span>' : '<span class="tag amber">规则层兜底</span>')) + '</div><span></span></div>'
      + '<div class="st-row"><div><b>启用方式</b><div class="rs">自动＝bl / Key / 空间齐备即启用；强制开启在缺件时会失败并按退避重试，仅排障用</div></div>'
      + '<div><select data-rkd="mode" class="fld-sel" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px;width:110px">'
      + ['auto', 'on', 'off'].map(function (v) { return '<option value="' + v + '"' + (modeVal === v ? ' selected' : '') + '>' + ({ auto: '自动', on: '强制开启', off: '关停' })[v] + '</option>'; }).join('')
      + '</select></div><span></span></div>'
      + '<div class="st-row"><div><b>百炼业务空间 ID</b><div class="rs">端点按空间隔离，API Key 须属于同一空间（错配报 403）。密钥用 <code>bl auth login --api-key</code> 或 <code>node tools/credctl.js set llm-api-key</code> 录入，本页面不收密钥</div></div>'
      + '<div><input data-rkd="workspaceId" value="' + esc(d.workspaceId || '') + '" placeholder="llm-xxxxxxxxxxxxxxxx" spellcheck="false"/></div><span></span></div>'
      + '<div class="st-row"><div><b>每轮判定上限</b><div class="rs">新候选最多判定几条（0–20）；指纹命中缓存后稳态不再调用</div></div>'
      + '<div><input data-rkd="maxPerTick" type="number" min="0" max="20" value="' + esc(String(d.maxPerTick != null ? d.maxPerTick : 6)) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/></div><span></span></div>'
      + saveBtn('reply')
      + '<h3 style="margin-top:18px;font-size:var(--fs-body)">客户组织架构</h3>'
      + '<div class="sub">粘贴 JSON 或 CSV / TSV 文本导入（CSV 表头须含「客户」列）。存 <code>data/cust_org.json</code>（仓库外 · 0600），生成建议时按客户键注入「该客户该找谁」。同名客户重复导入＝替换该客户，其余保留。含真人姓名，只经本机回环桥读写。</div>'
      + ((org.customers || []).length
        ? '<table class="st-users" style="max-width:640px"><thead><tr><th>客户</th><th style="text-align:right">条目数</th></tr></thead><tbody>' + orgRows + '</tbody></table>'
        : '<div class="pf-note">尚未导入任何组织架构。</div>')
      + '<textarea data-co="text" rows="5" spellcheck="false" placeholder="' + esc(CO_SAMPLE) + '" style="width:100%;margin-top:8px;font:inherit;font-size:var(--fs-meta)" aria-label="组织架构导入内容"></textarea>'
      + '<div class="pf-row" style="margin-top:6px;gap:8px">'
      + '<button class="btn sm primary" type="button" data-co="import"' + (ST.busy ? ' disabled' : '') + '>' + (ST.busy === 'custorg' ? '导入中…' : '导入') + '</button>'
      + '<button class="btn sm danger" type="button" data-coclear="1"' + (ST.busy ? ' disabled' : '') + '>清空全部</button>'
      + msgHtml('custorg') + '</div>'
      + '</div>';
  }
  function custorgImport() {
    const ta = root.querySelector('[data-co="text"]');
    const text = ta ? ta.value : '';
    if (!text.trim()) { ST.msg.custorg = { ok: false, t: '先粘贴 JSON 或 CSV 文本' }; render(); return; }
    ST.busy = 'custorg'; ST.msg.custorg = null; render();
    S.bridge.post('/custorg/import', { text: text }).then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        if (ta) ta.value = '';
        return S.bridge.get('/custorg').then(function (v) {
          if (v && v.ok) ST.custorg = v;
          ST.msg.custorg = { ok: true, t: '已导入 ' + j.added + ' 行 · 覆盖 ' + j.convs + ' 个客户 · 共 ' + j.total + ' 行' };
          render();
        });
      }
      ST.msg.custorg = { ok: false, t: (j && j.note) || '导入失败' };
      render();
    });
  }
  async function custorgClear() {
    const ok = await OWGlass.confirm({
      title: '清空客户组织架构数据？',
      message: '全部客户组织架构数据将被清除，该操作不可恢复。',
      okText: '清空',
      tone: 'danger'
    });
    if (!ok) return;
    ST.busy = 'custorg'; ST.msg.custorg = null; render();
    S.bridge.post('/custorg/clear', {}).then(function (j) {
      ST.busy = '';
      if (j && j.ok) return S.bridge.get('/custorg').then(function (v) {
        if (v && v.ok) ST.custorg = v;
        ST.msg.custorg = { ok: true, t: '已清空' };
        render();
      });
      ST.msg.custorg = { ok: false, t: (j && j.note) || '清除失败' };
      render();
    });
  }
  function usersSec() {    const U = ST.users || { users: [] };
    const rows = (U.users || []).map(function (u) {
      const own = u.ownsWorkspace ? '<span class="tag green">持有当前工作区</span>' : '';
      return '<tr><td><div style="display:flex;gap:10px;align-items:center">' + S.avatarHtml(u, 32) + '<div><b>' + esc(u.nick || u.realName || u.empId) + '</b>'
        + (u.realName && u.realName !== u.nick ? ' <span style="color:var(--ink-4)">' + esc(u.realName) + '</span>' : '') + '<div class="mono" style="font-size:var(--fs-meta);color:var(--ink-4)">' + esc(u.empId) + '</div></div></div></td>'
        + '<td>' + (u.active ? '<span class="tag blue">当前登录</span> ' : '') + own + (u.hasProfile ? '' : ' <span class="tag tbd">无 profile</span>') + '</td>'
        + '<td>' + esc(u.source ? S.srcLabel({ mode: u.source }) : '—') + '</td>'
        + '<td class="mono">' + esc(bytes(u.snapshotBytes)) + '</td>'
        + '<td>' + esc(fmtTime(u.loginAt)) + '</td>'
        + '<td style="text-align:right"><button class="btn sm danger" type="button" data-deluser="' + esc(u.empId) + '"' + (u.active || ST.busy ? ' disabled title="当前登录用户不可删除，先退出登录"' : '') + '>删除本地数据</button></td></tr>';
    }).join('');
    const ow = U.owner;
    return '<div class="card pad st-sec" id="users"><h3>用户空间</h3><div class="sub"><span class="mono">~/.open-workbench/users/&lt;工号&gt;/</span> · profile.json（凭据）+ snapshots/（切换账号时归档的个人数据）'
      + (ow && ow.empId ? ' · 当前数据归属 <b>' + esc(ow.nick || ow.empId) + '（' + esc(ow.empId) + '）</b>' : ' · 当前数据未认领') + '</div>'
      + (rows ? '<div class="ctbl-wrap" style="max-height:none"><table class="st-users"><thead><tr><th>用户</th><th>状态</th><th>Cookie 来源</th><th>数据归档</th><th>最近登录</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<div class="pf-note">还没有用户空间。<a href="profile.html#login" data-login="1">去登录 →</a></div>')
      + '<div class="pf-row" style="margin-top:8px">' + msgHtml('users') + '</div></div>';
  }
  function securitySec() {
    const sec = ST.cfg.security || {}, perms = ST.cfg.perms || [];
    const bad = perms.filter(function (p) { return !p.ok; }).length;
    return '<div class="card pad st-sec" id="security"><h3>安全</h3><div class="sub">个人中心的 OA 登录态 Cookie 对以下后缀的全部子域生效（修改后需在个人中心重新保存一次会话）；凭据文件目录 0700 / 文件 0600，写入走 tmp → rename → chmod</div>'
      + '<div class="st-row"><div><b>会话生效域后缀</b><div class="rs">逗号或换行分隔，最多 20 项</div></div>'
      + '<div><input data-sec="domains" value="' + esc((sec.cookieDomains || []).join(', ')) + '" spellcheck="false"/></div><span></span></div>'
      + saveBtn('security')
      + '<h3 style="margin-top:18px;font-size:var(--fs-body)">权限自检 ' + (perms.length ? (bad ? '<span class="tag red">' + bad + ' 项过宽</span>' : '<span class="tag green">全部合规</span>') : '') + '</h3>'
      + (perms.length ? '<table class="st-users"><thead><tr><th>路径</th><th>当前</th><th>期望</th><th></th></tr></thead><tbody>' + perms.map(function (p) {
        return '<tr><td class="mono" style="word-break:break-all">' + esc(p.path) + '</td><td class="mono">' + esc(p.mode) + '</td><td class="mono">' + esc(p.want) + '</td><td>'
          + (p.ok ? '<span class="tag green">OK</span>' : '<span class="tag red">过宽 · chmod ' + esc(p.want.slice(1)) + '</span>') + '</td></tr>';
      }).join('') + '</tbody></table>' : '<div class="pf-note">尚无凭据文件（未登录过）。</div>')
      + '</div>';
  }
  /* 品牌自定义（名称 / 副标题 / Logo）与公众号二维码同 Tab：品牌是站点门面配置，与公众号入口同属「对外形象」。
   * Logo 支持上传：图片原始字节经桥 POST /brand/logo 传到用户配置的 OSS 桶（env OW_LOGO_BUCKET 或 tools/cases.json oss 段），
   * 返回 URL 回填输入框；未配置桶时按钮禁用并提示配置；不上传也可继续手填图片地址或 ≤8 字符文本 / emoji。 */
  const LOGO_MAX = 2 * 1024 * 1024;
  /* 外部图片统一 no-referrer 取，避免依赖方 Referer 策略导致 403 */
  function logoBoxHtml(logo, boxId) {
    const isImg = logo && /^(https?:\/\/|\/|data:image\/)/.test(logo);
    const attr = boxId ? ' data-brand-preview="' + esc(boxId) + '"' : '';
    return isImg
      ? '<span' + attr + ' style="width:36px;height:36px;border-radius:10px;background:#f3f4f6;display:inline-block;vertical-align:middle;overflow:hidden">'
        + '<img referrerpolicy="no-referrer" alt="" src="' + esc(logo) + '" style="width:100%;height:100%;object-fit:cover;display:block"/></span>'
      : '<span' + attr + ' style="width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,var(--brand),#ff9548);color:#fff;font-weight:800;display:inline-grid;place-items:center;vertical-align:middle">' + esc(logo || '本') + '</span>';
  }
  function brandSec() {
    const b = (ST.cfg && ST.cfg.brand) || {};
    const bl = (ST.cfg && ST.cfg.brandLogo) || {};
    const uploadOk = !!bl.configured;
    return '<h3 style="margin-top:2px;font-size:var(--fs-body)">品牌自定义</h3>'
      + '<div class="sub">全站侧栏品牌与页面标题后缀的运行时来源；留空回退默认（个人本体工作台 / Personal Ontology Workbench / Logo「本」）。保存后重写站点清单，<b>刷新任意页面生效</b>。</div>'
      + '<div class="st-row"><div><b>项目名称</b><div class="rs">侧栏主标题；页面 <span class="mono">&lt;title&gt;</span> 后缀同源</div></div>'
      + '<div><input data-brand="title" value="' + esc(b.title || '') + '" placeholder="个人本体工作台（默认）" maxlength="40" spellcheck="false"/></div><span></span></div>'
      + '<div class="st-row"><div><b>副标题</b><div class="rs">侧栏主标题下的小字</div></div>'
      + '<div><input data-brand="subtitle" value="' + esc(b.subtitle || '') + '" placeholder="Personal Ontology Workbench（默认）" maxlength="60" spellcheck="false"/></div><span></span></div>'
      + '<div class="st-row"><div><b>Logo</b><div class="rs">图片地址（http/https、站内相对路径）、≤8 字符文本 / emoji，或直接上传图片；留空 = 默认</div></div>'
      + '<div><input data-brand="logo" value="' + esc(b.logo || '') + '" placeholder="留空 = 默认" maxlength="300" spellcheck="false"/>'
      + '<div class="pf-row" style="margin-top:8px;gap:8px;flex-wrap:wrap">'
      + '<button class="btn sm" type="button" data-brand-upload' + (ST.busy || !uploadOk ? ' disabled' : '') + '>上传图片…</button>'
      + '<span class="hint">' + (uploadOk
        ? 'PNG / JPEG / WEBP / GIF，≤2MB；传到已配置的 OSS 桶（open-workbench/brand/），上传后点下方「保存」生效'
        : '未配置上传桶：设置环境变量 <span class="mono">OW_LOGO_BUCKET</span>（或在 <span class="mono">tools/cases.json</span> 的 oss.bucket 指定）后启用上传；也可直接手填图片地址或 ≤8 字符文本 / emoji') + '</span>'
      + '<span data-brandlogo-msg>' + msgHtml('brandlogo') + '</span>'
      + '</div><input type="file" data-brand-file accept="image/png,image/jpeg,image/webp,image/gif" style="display:none"/></div>'
      + '<div>' + logoBoxHtml(b.logo, 'logo') + '</div></div>'
      + saveBtn('brand')
      + '<h3 style="margin-top:18px;font-size:var(--fs-body)">公众号二维码</h3><div class="sub">右下角微信图标，悬停展开二维码树（ICQR Magic Tree，全站组件由 core.js 注入）；改链接后刷新页面生效，留空不渲染图标</div>';
  }
  /* Logo 上传：不重渲整页（避免冲掉用户正在编辑的名称/副标题）；成功后只更新输入框与预览块。
   * 同一张图按内容 sha256 落同一个对象（URL 稳定），重复上传不会堆积垃圾对象。 */
  function uploadBrandLogo(file) {
    if (!file) return;
    const btn = root.querySelector('[data-brand-upload]');
    const fileEl = root.querySelector('[data-brand-file]');
    const msgEl = root.querySelector('[data-brandlogo-msg]');
    const setMsg = function (ok, t) {
      ST.msg.brandlogo = { ok: ok, t: t };
      if (msgEl) msgEl.innerHTML = msgHtml('brandlogo');
    };
    const done = function () {
      if (btn) { btn.disabled = false; btn.textContent = '上传图片…'; }
      if (fileEl) fileEl.value = '';
    };
    if (file.type && !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setMsg(false, '只支持 PNG / JPEG / WEBP / GIF 位图（SVG 不收）'); return;
    }
    if (file.size > LOGO_MAX) { setMsg(false, '图片超过 2MB，请先压缩'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '上传中…'; }
    setMsg(true, '上传中…');
    S.bridge.upload('/brand/logo?name=' + encodeURIComponent(file.name || 'logo'), file).then(function (j) {
      done();
      if (!j || !j.ok) { setMsg(false, (j && j.note) || '上传失败'); return; }
      const input = root.querySelector('[data-brand="logo"]');
      if (input) input.value = j.url;
      const box = root.querySelector('[data-brand-preview]');
      if (box && box.parentNode) box.parentNode.innerHTML = logoBoxHtml(j.url, 'logo');
      setMsg(true, '已上传 ' + bytes(j.size) + ' · ' + j.note + ' · 点「保存」生效');
    });
  }
  function wechatSec() {
    const w = ST.wechat || {};
    return '<div class="card pad st-sec" id="wechat">' + brandSec()
      + '<div class="st-row"><div><b>公众号链接</b><div class="rs">原二维码的解码内容（http(s)，如 <span class="mono">http://weixin.qq.com/r/…</span>）</div></div>'
      + '<div><input data-wx="url" value="' + esc(w.url || '') + '" placeholder="http://weixin.qq.com/r/…" spellcheck="false"/></div><span></span></div>'
      + saveBtn('wechat') + '</div>';
  }
  /* 低频系统页入口：访问与设备 / 日志审计从头像菜单收进来；接入向导完成后从菜单隐藏，从这里可达 */
  function syslinksSec() {
    const row = function (href, t, d) {
      return '<a class="st-row" href="' + href + '"><b>' + esc(t) + '</b><div>' + esc(d) + '</div><span>→</span></a>';
    };
    return '<div class="card pad st-sec" id="syslinks"><h3>系统工具</h3><div class="sub">低频系统页的统一入口；头像菜单只保留日常高频项</div>'
      + row('access.html', '访问与设备', '远端访问账号、可信设备与读写授权')
      + row('logs.html', '日志审计', '桥进程与数据抓取日志检索')
      + row('setup.html', '接入向导', '首启配置引导；配置完成后从头像菜单自动隐藏')
      + '</div>';
  }

  /* 版本与升级：桥提供 status/check/apply/rollback；apply 由独立进程执行并重启桥 */
  /* 插件市场（外置包）：目录在仓库 plugins/<id>，安装到 ~/.open-workbench/plugins/<id>。
   * 只声明页面与产品域，安装 / 启用 / 停用 / 卸载都走桥（幂等 + 改动保护 + 回收目录）。
   * 导航来自 data/_caps.js 快照，故操作后提示「刷新页面生效」而不是自动跳转打断操作。 */
  function marketSec() {
    const d = ST.pk;
    if (!d) return '<div class="card pad st-sec" id="market"><h3>插件市场</h3>'
      + '<div class="sub">读取插件目录失败：本地桥未运行或版本过旧。</div>' + msgHtml('market') + '</div>';
    const capsState = (ST.caps && ST.caps.caps) || {};
    const packs = d.packs || [];
    const sum = d.summary || {};
    const row = function (p) {
      const tags = [];
      if (p.installed) tags.push('<span class="tag green">已安装 ' + esc(p.installedVersion || p.version) + '</span>');
      if (p.enabled) tags.push('<span class="tag blue">已启用</span>');
      if (p.updateAvailable) tags.push('<span class="tag amber">可升级 ' + esc(p.version) + '</span>');
      if (p.modified) tags.push('<span class="tag red" title="安装后文件被改动">本地已修改</span>');
      if (p.orphan) tags.push('<span class="tag b">市场外</span>');
      if (p.signed) {
        tags.push('<span class="tag ' + (p.trusted ? 'green' : 'red') + '" title="' + esc('keyId=' + (p.keyId || '') + (p.verifyError ? ' · ' + p.verifyError : '')) + '">'
          + (p.trusted ? '已签名·受信任' : '签名未受信任') + '</span>');
      } else {
        tags.push('<span class="tag b" title="未签名：安装时不做来源校验">未签名</span>');
      }
      if (p.error) tags.push('<span class="tag red" title="' + esc(p.error) + '">清单异常</span>');
      const deps = [];
      (p.pages || []).forEach(function (pg) { (pg.requires || []).forEach(function (c) { if (deps.indexOf(c) < 0) deps.push(c); }); });
      const depHtml = deps.length ? deps.map(function (c) {
        const ok = capsState[c] && capsState[c].state === 'ok';
        return '<span class="tag ' + (ok ? 'green' : 'amber') + '" title="能力 ' + esc(c) + '">' + esc(c) + (ok ? '' : ' · 未就绪') + '</span>';
      }).join(' ') : '<span class="tag b">无能力依赖</span>';
      const pages = (p.pages || []).map(function (pg) { return esc(pg.t); }).join('、');
      const acts = [];
      const dis = ST.busy ? ' disabled' : '';
      if (!p.installed) {
        acts.push('<button class="btn primary sm" type="button" data-pk="install" data-pk-id="' + esc(p.id) + '"' + dis + '>安装</button>');
      } else {
        if (p.updateAvailable) acts.push('<button class="btn primary sm" type="button" data-pk="install" data-pk-id="' + esc(p.id) + '"' + dis + '>更新到 ' + esc(p.version) + '</button>');
        if (p.modified) acts.push('<button class="btn sm" type="button" data-pk="install" data-pk-id="' + esc(p.id) + '" data-pk-force="1"' + dis + '>覆盖安装</button>');
        acts.push('<button class="btn sm" type="button" data-pk="toggle" data-pk-id="' + esc(p.id) + '" data-pk-on="' + (p.enabled ? '0' : '1') + '"' + dis + '>' + (p.enabled ? '停用' : '启用') + '</button>');
        acts.push('<button class="btn sm" type="button" data-pk="uninstall" data-pk-id="' + esc(p.id) + '"' + dis + '>卸载</button>');
        if (p.enabled && p.pages && p.pages.length) {
          acts.push('<a class="btn sm" href="' + esc(S.safeUrl(p.pages[0].file)) + '">打开</a>');
        }
      }
      return '<div class="pl-row"><div class="pl-row-main">'
        + '<b>' + esc(p.name || p.id) + '</b> <span class="mono pl-cid">' + esc(p.id) + ' · v' + esc(p.version) + (p.minCore ? ' · 需核心 ≥ ' + esc(p.minCore) : '') + '</span>'
        + '<div class="rs">' + esc(p.description || '') + (p.publisher ? ' · ' + esc(p.publisher) : '') + '</div>'
        + (pages ? '<div class="rs">页面：' + pages + '</div>' : '')
        + '<div class="rs">' + depHtml + '</div>'
        + '</div><div class="pl-row-side" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' + tags.join(' ') + '</div></div>'
        + '<div class="pf-row" style="margin:2px 0 14px">' + acts.join(' ') + '</div>';
    };
    return '<div class="card pad st-sec" id="market"><h3>插件市场</h3>'
      + '<div class="sub">目录 <code class="mono">' + esc(d.catalog || 'plugins/') + '</code> · 共 ' + (sum.total || 0) + ' 个 · 已安装 ' + (sum.installed || 0)
      + ' · 已启用 ' + (sum.enabled || 0) + ' · 可升级 ' + (sum.updates || 0) + (sum.errors ? ' · 清单异常 ' + sum.errors : '')
      + (d.trust ? ' · ' + (d.trust.require ? '要求签名' : '未强制签名') + '（已信任 ' + (d.trust.keys || 0) + ' 个公钥）' : '') + '</div>'
      + '<div class="sub">外置包只声明页面与产品域，页面随包安装；安装 / 启用 / 停用后刷新页面，左侧导航即出现或消失。卸载移入回收目录，可人工还原；签名与信任库用 <code class="mono">npm run plugins -- keygen|sign|trust</code> 管理。</div>'
      + (packs.length ? packs.map(row).join('') : '<div class="rs">市场目录为空：在仓库 plugins/ 下新建插件包后重新打开本页。</div>')
      + '<div class="pf-row" style="margin-top:12px">' + msgHtml('market') + '</div></div>';
  }
  /* 技能与 MCP 引入：扫描来自桥 GET /skills（只读，不执行技能脚本）；
   * 勾选后 POST /skill/import 复用 skillpack 的幂等 / 改动保护 / 回收站语义；
   * 「扫描范围」写 config.skills.import；MCP key 明文只在签发响应里出现一次，页面不留存。 */
  const ROLE_T = { user: '个人技能', qoderwork: 'QoderWork', workbench: '工作台自带', project: '项目内', plugin: '插件缓存' };
  const CONFLICT_T = { 'multi-effective': '多来源同时生效', 'version-diff': '同名版本不一致', 'size-diff': '同名内容不一致' };
  const MK_READ = ['live', 'snapshot', 'kb', 'report', 'meta'];
  const MK_SCOPE_T = { live: '实时取数', snapshot: '快照', kb: '知识库', report: '报告', meta: '元数据', task: '任务面' };
  function skillMcpSec() {
    const d = ST.skills;
    if (!d) return '<div class="card pad st-sec" id="skillmcp"><h3>技能与 MCP</h3>'
      + '<div class="sub">读取失败：本地桥未运行或版本过旧。</div>' + msgHtml('skillmcp') + '</div>';
    const srcs = d.sources || [];
    const labelOf = function (r) {
      for (let i = 0; i < srcs.length; i++) if (srcs[i].role === r) return srcs[i].label || ROLE_T[r] || r;
      return ROLE_T[r] || r;
    };
    const summ = d.summary || {};
    const inst = {};
    (d.installed || []).forEach(function (x) { inst[x.name] = x; });
    const imp = ((ST.cfg || {}).skills || {}).import || {};
    const pickedRoles = Array.isArray(imp.roles) ? imp.roles : [];
    const roles = [];
    srcs.forEach(function (s) { if (s.role && roles.indexOf(s.role) < 0) roles.push(s.role); });

    const rangeHtml = roles.length
      ? '<div class="pf-row" style="gap:10px;flex-wrap:wrap">' + roles.map(function (r) {
        return '<label class="rs" style="display:flex;align-items:center;gap:5px"><input type="checkbox" data-skrng="' + esc(r) + '"'
          + (pickedRoles.indexOf(r) >= 0 ? ' checked' : '') + '> ' + esc(labelOf(r)) + '</label>';
      }).join('') + '</div>'
      : '<div class="rs">没有已登记的扫描目录；可在 config.skills.sources 里登记（以 ~/ 或 @repo/ 开头）。</div>';

    const cardOf = function (s) {
      const vs = s.variants && s.variants.length ? s.variants
        : [{ role: (s.sources || [])[0] || '', version: s.version, effective: s.effective }];
      const blocked = s.status === 'disabled' || s.status === 'broken-link';
      const ins = inst[s.name];
      const tags = [];
      if (ins) tags.push('<span class="tag ' + (ins.modified ? 'amber' : 'green') + '">已装 ' + esc(ins.version) + (ins.modified ? ' · 本地有改动' : '') + '</span>');
      if (s.conflict) {
        const why = (s.conflictReason || []).map(function (r) { return CONFLICT_T[r] || r; }).join('、');
        tags.push('<span class="tag red" title="' + esc(why) + '">多源冲突</span>');
      }
      tags.push(s.reusable ? '<span class="tag green">可复用</span>' : '<span class="tag b">' + esc(s.reusability === 'tool-using' ? '需工具' : '未加载') + '</span>');
      if (blocked) tags.push('<span class="tag tbd">' + esc(s.status === 'disabled' ? '已停用' : '软链断裂') + '</span>');
      const roleSel = vs.length > 1
        ? '<select data-skrole="' + esc(s.name) + '" class="fld-sel" style="max-width:240px">'
          + vs.map(function (v, i) {
            return '<option value="' + esc(v.role) + '"' + (i === 0 ? ' selected' : '') + '>' + esc(labelOf(v.role))
              + (v.version ? ' · v' + esc(v.version) : '') + (v.effective ? ' · 生效' : '') + (v.status !== 'ok' ? ' · ' + esc(v.status) : '') + '</option>';
          }).join('') + '</select>'
        : '';
      const varLine = vs.length > 1
        ? '<div class="rs">同名来源：' + vs.map(function (v) {
          return esc(labelOf(v.role)) + (v.version ? ' v' + esc(v.version) : '') + (v.effective ? '（生效）' : '');
        }).join(' · ') + '</div>'
        : '';
      return '<div class="pl-row"><div class="pl-row-main">'
        + '<label style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-skimp="' + esc(s.name) + '"'
        + (blocked ? ' disabled' : '') + '> <b>' + esc(s.name) + '</b> '
        + (s.version ? '<span class="mono pl-cid">v' + esc(s.version) + '</span>' : '')
        + (blocked ? '' : '<span class="tag b">' + esc(labelOf(vs[0].role)) + '</span>') + '</label>'
        + (s.description ? '<div class="rs">' + esc(String(s.description).slice(0, 200)) + '</div>' : '')
        + varLine
        + '</div><div class="pl-row-side" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">'
        + tags.join(' ') + roleSel + '</div></div>';
    };

    const resHtml = ST.skRes
      ? '<div class="rs" style="margin-top:8px">' + (ST.skRes.results || []).map(function (x) {
        const tone = x.action === 'created' || x.action === 'updated' || x.action === 'unchanged' ? 'green' : x.action === 'skipped' ? 'b' : 'red';
        return '<div><span class="tag ' + tone + '">' + esc(x.action) + '</span> <b>' + esc(x.name) + '</b>'
          + (x.reason ? ' · <span class="dim">' + esc(x.reason) + '</span>' : '') + '</div>';
      }).join('') + (ST.skRes.refresh === 'ok' ? '<div class="rs dim">已刷新健康快照中的技能段。</div>' : '') + '</div>'
      : '';

    const keys = ST.mkeys;
    const kNew = ST.mcpNew;
    const keyHtml = keys && Array.isArray(keys.keys)
      ? (keys.keys.length
        ? '<div style="margin-top:8px">' + keys.keys.map(function (k) {
          return '<div class="pf-row" style="justify-content:space-between;gap:8px;flex-wrap:wrap"><span>'
            + '<b>' + esc(k.name) + '</b> <span class="mono">' + esc(k.hint) + '…</span> '
            + (k.revokedAt ? '<span class="tag red">已吊销</span>' : '<span class="tag green">有效</span>')
            + ' <span class="rs">' + k.scopes.map(function (s) { return esc(MK_SCOPE_T[s] || s); }).join(' / ') + '</span></span>'
            + (k.revokedAt ? '' : '<button class="btn xs" type="button" data-mkrev="' + esc(k.id) + '"' + (ST.busy ? ' disabled' : '') + '>吊销</button>')
            + '</div>';
        }).join('') + '</div>'
        : '<div class="rs">还没有签发过 key。</div>')
      : '<div class="rs">读取 key 列表失败：本地桥版本过旧。</div>';

    return '<div class="card pad st-sec" id="skillmcp"><h3>技能与 MCP</h3>'
      + '<div class="sub">扫描本机已登记的技能目录（只读，不执行技能内脚本），同名技能自动去重并标出冲突；勾选后复制到 <code class="mono">'
      + esc(d.dest || '~/.qoder/skills') + '</code>。重复引入幂等，安装后被改过的技能需显式确认覆盖，卸载可从回收目录还原。</div>'
      + '<div class="pf-row" style="gap:10px;flex-wrap:wrap;margin-top:10px"><b>扫描范围</b>' + rangeHtml + '</div>'
      + '<div class="pf-row" style="gap:8px;margin-top:6px"><span class="rs">可复用性</span><select data-skru class="fld-sel" style="max-width:180px">'
      + ['any', 'prompt-only', 'tool-using'].map(function (v) {
        return '<option value="' + v + '"' + ((imp.reusability || 'any') === v ? ' selected' : '') + '>'
          + (v === 'any' ? '全部' : v === 'prompt-only' ? '仅纯提示词' : '仅带工具') + '</option>';
      }).join('') + '</select>'
      + '<button class="btn sm" type="button" data-sksave="1"' + (ST.busy ? ' disabled' : '') + '>保存范围</button>' + msgHtml('skscope')
      + '<span class="rs">范围只影响列表筛选；实际引入仍以勾选为准。</span></div>'
      + '<div class="sub" style="margin-top:14px">发现 <b>' + (summ.total || 0) + '</b> 个技能 · 生效 <b>' + (summ.effective || 0)
      + '</b> · 可复用 <b>' + (summ.reusable || 0) + '</b> · 冲突 <b>' + (d.skills || []).filter(function (s) { return s.conflict; }).length + '</b>'
      + (summ.broken ? ' · 软链断裂 ' + summ.broken : '') + ' · 已装 <b>' + ((d.installedSummary || {}).total || 0) + '</b></div>'
      + '<div class="pf-row" style="gap:8px;flex-wrap:wrap;margin:10px 0">'
      + '<label class="rs" style="display:flex;align-items:center;gap:5px"><input type="checkbox" data-skall> 全选可引入</label>'
      + '<button class="btn sm" type="button" data-skact="preview"' + (ST.busy ? ' disabled' : '') + '>预览</button>'
      + '<button class="btn primary sm" type="button" data-skact="run"' + (ST.busy ? ' disabled' : '') + '>引入所选</button>'
      + ((ST.skRes && (ST.skRes.results || []).some(function (x) { return x.action === 'blocked'; }))
        ? '<button class="btn danger sm" type="button" data-skact="force"' + (ST.busy ? ' disabled' : '') + '>确认覆盖被改动的项</button>' : '')
      + msgHtml('skillimport') + '</div>'
      + ((d.skills || []).length ? (d.skills || []).map(cardOf).join('') : '<div class="rs">未发现技能：检查扫描目录是否存在 SKILL.md。</div>')
      + resHtml
      + '<h3 style="margin-top:22px">MCP 服务密钥</h3>'
      + '<div class="sub">本地 MCP 服务（<code class="mono">/mcp/service</code>）默认只读五项；<b>task</b> 会放宽到任务面，需二次确认。'
      + '明文只在签发时返回一次，仓库、快照与日志都不保存；吊销后下一请求即生效。</div>'
      + '<div class="pf-row" style="gap:8px;flex-wrap:wrap;margin-top:8px">'
      + '<input data-mk="name" placeholder="key 名称（便于审计，如：笔记本 Cowork）" spellcheck="false" style="max-width:280px"/>'
      + MK_READ.concat(['task']).map(function (s) {
        return '<label class="rs" style="display:flex;align-items:center;gap:4px"><input type="checkbox" data-mks="' + s + '"'
          + (s === 'task' ? '' : ' checked') + '> ' + esc(MK_SCOPE_T[s]) + '</label>';
      }).join('')
      + '</div>'
      + '<div class="pf-row" style="gap:10px;flex-wrap:wrap;margin-top:6px">'
      + '<label class="rs" style="display:flex;align-items:center;gap:5px"><input type="checkbox" data-mk="taskack"> 我确认需要 task scope</label>'
      + '<button class="btn primary sm" type="button" data-mkact="create"' + (ST.busy ? ' disabled' : '') + '>签发 key</button>'
      + msgHtml('mcpkey') + '</div>'
      + (kNew
        ? '<div class="rs" style="margin-top:10px;color:var(--green)">新 key（只显示这一次）：<code class="mono">' + esc(kNew.key) + '</code> '
          + '<button class="btn xs" type="button" data-mkact="copy">复制配置片段</button></div>'
          + '<pre class="mono" style="white-space:pre-wrap;overflow:auto;max-height:220px;margin:6px 0 10px">' + esc(kNew.snippet) + '</pre>'
        : '')
      + keyHtml + '</div>';
  }
  /* 问题反馈：顶栏反馈弹窗与这里读写同一份 config.feedback。
   * token 输入永不回显：留空保持原值，显式勾选「清除」才清空。 */
  function feedbackSec() {
    const f = (ST.cfg && ST.cfg.feedback) || {};
    const g = f.github || {}, a = f.a1 || {};
    const st = ST.fb;
    const ch = f.channel || 'auto';
    const opt = function (v, t) { return '<option value="' + v + '"' + (ch === v ? ' selected' : '') + '>' + t + '</option>'; };
    const field = function (label, desc, html) {
      return '<div class="st-row"><div><b>' + label + '</b>' + (desc ? '<div class="rs">' + desc + '</div>' : '') + '</div><div>' + html + '</div><span></span></div>';
    };
    let status = '<span class="tag b">未检测</span> <span class="rs">本地桥未运行</span>';
    if (st) {
      const label = st.active === 'github' ? 'GitHub · ' + st.github.owner + '/' + st.github.repo
        : st.active === 'a1' ? '云效工作项 · 项目 ' + st.a1.projectId
          : '本地暂存';
      status = '<span class="tag ' + (st.ready ? 'green' : 'amber') + '">' + esc(label) + (st.ready ? '' : ' · 未就绪') + '</span>'
        + ' <span class="rs">' + esc(st.note || '') + '</span>';
      if (st.local && st.local.count) status += ' <span class="tag b">本地暂存 ' + st.local.count + ' 条</span>';
    }
    const a1Bin = st && st.a1 && st.a1.bin
      ? '<div class="rs">a1：<span class="mono">' + esc(st.a1.bin) + '</span> ' + (st.a1.exists ? '<span class="tag green">存在</span>' : '<span class="tag red">未找到</span>')
      + '（需在终端完成 <code>a1 auth</code> 登录）</div>'
      : '';
    return '<div class="card pad st-sec" id="feedback"><h3>问题反馈</h3>'
      + '<div class="sub">顶栏「问题反馈」、头像菜单与 ⌘K 提交都写到这里配置的通道：GitHub Issues 或云效项目空间工作项；'
      + '自动模式按 GitHub → 云效 → 本地暂存的顺序选择。远端写失败会落本地 <span class="mono">~/.open-workbench/feedback.jsonl</span>，反馈不会丢。</div>'
      + '<div class="st-row"><b>当前通道</b><div>' + status + '</div><span></span></div>'
      + field('写入通道', '自动 = GitHub 配齐优先；仅本地暂存不会写远端', '<select data-fbk="channel">'
        + opt('auto', '自动（GitHub 优先）') + opt('github', 'GitHub Issues') + opt('a1', '云效工作项（a1）') + opt('local', '仅本地暂存')
        + '</select>')
      + field('GitHub 仓库', 'owner/repo，如 <span class="mono">open-workbench/open-workbench</span>',
        '<div style="display:flex;gap:8px;flex-wrap:wrap">'
        + '<input data-fbk="owner" value="' + esc(g.owner || '') + '" placeholder="owner" spellcheck="false" style="max-width:200px"/>'
        + '<input data-fbk="repo" value="' + esc(g.repo || '') + '" placeholder="repo" spellcheck="false" style="max-width:220px"/>'
        + '</div>')
      + field('GitHub token', '需目标仓库 Issues 写权限（细粒度 token 勾选 Issues: Read and write）',
        '<input type="password" data-fbk="token" value="" autocomplete="new-password" spellcheck="false" style="max-width:420px" placeholder="'
        + (g.hasToken ? '已配置（留空保持不变）' : 'ghp_… / github_pat_…') + '"/>'
        + (g.hasToken ? '<label class="rs" style="display:flex;align-items:center;gap:5px;margin-top:6px"><input type="checkbox" data-fbk="clearToken"> 清除已保存令牌</label>' : ''))
      + field('云效项目空间', '项目 ID（数字或标识），工作项按「问题 → 缺陷 / 建议 → 需求」创建', a1Bin
        + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
        + '<input data-fbk="project" value="' + esc(a.projectId || '') + '" placeholder="项目空间 ID，如 2124174" spellcheck="false" style="max-width:220px"/>'
        + '<input data-fbk="assignee" value="' + esc(a.assignee || '') + '" placeholder="经办人（可选：花名 / 工号 / 邮箱）" spellcheck="false" style="max-width:260px"/>'
        + '</div>')
      + saveBtn('feedback') + '</div>';
  }
  function updateSec() {
    const u = ST.upd || {};
    const c = ST.updCheck;
    const st = u.state || null;
    const row = function (k, v) { return '<div class="st-row"><b>' + k + '</b><div>' + v + '</div><span></span></div>'; };
    const stateLine = st
      ? row('最近升级', '<span class="mono">' + esc(st.status || '') + '</span> · ' + esc((st.from || '') + ' → ' + (st.to || '')) + ' · ' + esc(fmtTime(st.at)))
      : '';
    const checkLine = c
      ? (c.ok
        ? (c.available
          ? '<div class="pf-note" style="margin-top:10px">可升级到 <b>' + esc(c.latest) + '</b>' + (c.entry && c.entry.notes ? '：' + esc(c.entry.notes) : '') + '</div>'
          : '<div class="pf-note" style="margin-top:10px">已是最新版本（' + esc(c.current) + '）</div>')
        : '<div class="pf-note" style="margin-top:10px;color:var(--danger,#b42318)">检查失败：' + esc((c.errors || []).join('；') || c.note || '未知错误') + '</div>')
      : '';
    const disabled = ST.busy ? ' disabled' : '';
    const dl = (c && c.ok && c.entry && Array.isArray(c.entry.desktop)) ? c.entry.desktop : [];
    const dlLine = dl.length
      ? row('桌面安装包', dl.map(function (d) {
        const label = d.platform + (d.arch ? ' ' + d.arch : '') + ' · ' + String(d.name || '').split('.').pop();
        return '<a href="' + esc(S.safeUrl(d.url)) + '" target="_blank" rel="noopener">' + esc(label) + '</a>';
      }).join(' · '))
      : '';
    return '<div class="card pad st-sec" id="update"><h3>版本与升级</h3>'
      + '<div class="sub">从 HTTPS 清单检查新版本；升级包按 sha256（可选 ed25519 签名）校验，升级前备份代码，失败自动回滚。data/ 与个人配置不参与覆盖。</div>'
      + row('当前版本', '<span class="mono">' + esc(u.version || VERSION) + '</span>')
      + row('运行平台', '<span class="mono">' + esc(u.platform || '—') + '</span>')
      + row('升级通道', '<span class="mono">' + esc(u.channel || 'stable') + '</span>' + (u.signed ? ' · 已启用签名校验' : ''))
      + row('常驻服务', !u.ok
        ? '<span class="rs">桥离线，暂无法检测</span>'
        : (u.serviceInstalled
          ? '已安装：升级后自动重启桥'
          : '<span class="rs">未检测到 launchd/schtasks/systemd 服务：升级完成后需手动重启桥</span>'))
      + row('清单地址', u.manifestUrl
        ? '<span class="mono" style="word-break:break-all">' + esc(u.manifestUrl) + '</span>'
        : '<span class="rs">未配置：在 ~/.open-workbench/update.json 写入 manifestUrl（或设置 OW_UPDATE_MANIFEST）</span>')
      + stateLine + checkLine + dlLine
      + '<div class="pf-row" style="margin-top:12px;flex-wrap:wrap;gap:8px">'
      + '<button class="btn sm" type="button" data-upd="check"' + disabled + '>检查更新</button>'
      + '<button class="btn primary sm" type="button" data-upd="apply"' + (disabled || !(c && c.available) ? ' disabled' : '') + '>升级到 ' + esc((c && c.available && c.latest) || '最新版') + '</button>'
      + '<button class="btn danger sm" type="button" data-upd="rollback"' + (disabled || !st || !st.backup ? ' disabled' : '') + '>回滚上次升级</button>'
      + '</div>' + msgHtml('update') + '</div>';
  }

  /* 外观：三态主题开关。偏好只存本机 localStorage('sa.theme')，不进仓库数据；
   * 演示模式强制深色，期间禁用切换（退出后恢复用户选择）。离线分支也渲染本卡。 */
  function appearanceSec() {
    const mode = S.theme ? S.theme.get() : 'light';
    const demo = document.documentElement.classList.contains('demo');
    const MODE_T = { auto: '自动', light: '浅色', dark: '深色' };
    const btn = function (v, d) {
      return '<button type="button"' + (mode === v ? ' class="on"' : '') + ' data-theme-mode="' + v + '"'
        + (demo ? ' disabled' : '') + ' aria-pressed="' + (mode === v) + '" title="' + esc(d) + '">' + MODE_T[v] + '</button>';
    };
    return '<div class="card pad st-sec" id="appearance"><h3>外观</h3><div class="sub">主题偏好只存本机浏览器（sa.theme），不写入仓库数据；默认浅色。</div>'
      + '<div class="st-row"><b>主题</b><div><div class="seg" role="group" aria-label="主题模式">'
      + btn('auto', '自动：跟随系统的深色 / 浅色设置')
      + btn('light', '浅色：始终使用浅色主题')
      + btn('dark', '深色：始终使用深色主题')
      + '</div><div class="rs" style="margin-top:6px">自动＝跟随系统；默认浅色。file:// 直开或浏览器禁用本地存储时，主题仅当前页生效。</div>'
      + (demo ? '<div class="rs" style="margin-top:4px">演示模式强制深色，退出后恢复你的选择。</div>' : '')
      + '</div><span></span></div>'
      + msgHtml('appearance')
      + '</div>';
  }

  function aboutSec() {
    const c = ST.cfg || {};
    const row = function (k, v) { return '<div class="st-row"><b>' + k + '</b><div>' + v + '</div><span></span></div>'; };
    return '<div class="card pad st-sec" id="about"><h3>关于</h3><div class="sub">个人本体工作台 · 零依赖多页站（file:// 直开，数据由本地服务自动维护）</div>'
      + row('版本', '<span class="mono">' + VERSION + '</span>')
      + row('数据目录', '<span class="mono">' + esc(c.root ? c.root + '/data' : 'data/') + '</span>')
      + row('配置文件', '<span class="mono">' + esc(c.file || '~/.open-workbench/config.json') + '</span>')
      + row('用户空间', '<span class="mono">' + esc(c.home ? c.home + '/users' : '~/.open-workbench/users') + '</span>')
      + row('文档', '<a href="README.md" target="_blank" rel="noopener">README.md</a> · <a href="docs/architecture.md" target="_blank" rel="noopener">docs/architecture.md</a>')
      + '</div>';
  }

  /* ---------------- 渲染 ----------------
   * 一屏壳：九分区改页级 Tab（.pt-root），分区在面板内滚动；离线/读配置失败保持堆叠。
   * hash 深链（#bins / #kb 等修复跳转）切到对应 Tab。 */
  let TABS = null;
  function render() {
    let body;
    if (!ST.on) body = offlineHtml() + appearanceSec() + bridgeSec() + aboutSec();
    else if (!ST.cfg) body = '<div class="card pad">读取配置失败。' + msgHtml('load') + '</div>';
    else {
      const secHtml = {
        caps: pluginsSec(),
        market: marketSec(),
        appearance: appearanceSec(),
        skillmcp: skillMcpSec(),
        bridge: bridgeSec(), bins: binsSec(), browser: browserSec(),
        refresh: refreshSec(), wlive: wliveSec(), prompts: promptsSec(),
        reply: replySec(),
        kb: '<div class="card pad st-sec" id="kb"></div>',
        users: usersSec(), security: securitySec(), wechat: wechatSec(), syslinks: syslinksSec(), feedback: feedbackSec(), update: updateSec(), about: aboutSec()
      };
      const bar = '<div class="ptabs">' + SECS.map(function (s) {
        return '<button type="button" class="tabbtn pt-tab" data-tab="' + s.id + '">' + esc(s.t) + '</button>';
      }).join('') + '</div>';
      const panels = SECS.map(function (s) {
        return '<div class="ppanel' + (s.id === SECS[0].id ? ' active' : '') + '" data-panel="' + s.id + '">' + secHtml[s.id] + '</div>';
      }).join('');
      body = '<div class="pt-root" id="stTabs">' + bar + panels + '</div>';
    }
    root.innerHTML = body;
    const kbEl = document.getElementById('kb');
    if (kbEl && window.OW_KB_SETTINGS) window.OW_KB_SETTINGS.mount(kbEl);
    if (ST.on && ST.cfg) {
      TABS = S.panelTabs('#stTabs', { persist: 'settings' });
      applyHash();
    } else TABS = null;
  }
  function applyHash() {
    const id = (location.hash || '').slice(1);
    const tab = HASH_ALIAS[id] || id;
    if (tab && TABS && SECS.some(function (s) { return s.id === tab; })) TABS.set(tab);
  }

  function load() {
    return S.bridge.ping(true).then(function (on) {
      ST.on = !!on; ST.health = ST.on ? S.bridge.state().health : null;
      if (!ST.on) { render(); return; }
      return Promise.all([S.bridge.get('/config'), S.bridge.get('/users'), S.bridge.get('/caps'), S.bridge.get('/wechat-qr'), S.bridge.get('/worklog-live'), S.bridge.get('/kb/config'), S.bridge.get('/custorg'), S.bridge.get('/update/status'), S.bridge.get('/plugins'), S.bridge.get('/feedback'), S.bridge.get('/skills'), S.bridge.get('/mcp/keys')]).then(function (r) {
        ST.cfg = r[0] && r[0].ok ? r[0] : null;
        if (!ST.cfg) ST.msg.load = { ok: false, t: (r[0] && r[0].note) || '未知错误' };
        ST.users = r[1] && r[1].ok ? r[1] : null;
        ST.caps = r[2] && r[2].ok ? r[2] : null;
        ST.wechat = r[3] && r[3].ok ? r[3] : null;
        ST.wlive = r[4] && r[4].ok ? r[4] : null;
        ST.wliveDirs = (((ST.wlive || {}).cfg || {}).watchDirs || []).slice();
        ST.kb = r[5] && r[5].ok ? r[5] : null;
        ST.custorg = r[6] && r[6].ok ? r[6] : null;
        ST.upd = r[7] && r[7].ok ? r[7] : null;
        ST.pk = r[8] && r[8].ok ? r[8] : null;
        ST.fb = r[9] && r[9].ok ? r[9] : null;
        ST.skills = r[10] && r[10].ok ? r[10] : null;
        ST.mkeys = r[11] && r[11].ok ? r[11] : null;
        render();
        applyHash();
      });
    });
  }

  function collect(k) {
    const q = function (sel) { return Array.from(root.querySelectorAll(sel)); };
    if (k === 'bins') {
      const bins = {};
      q('[data-bin]').forEach(function (i) { if (!i.disabled) bins[i.dataset.bin] = i.value.trim() || ST.cfg.bins[i.dataset.bin].def || ''; });
      return { bins: bins };
    }
    if (k === 'browser') {
      const b = {};
      q('[data-br]').forEach(function (i) { if (!i.disabled) b[i.dataset.br] = (i.value || '').trim() || ST.cfg.browser[i.dataset.br].def; });
      if (b.cdp && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(b.cdp)) return { err: 'CDP 地址只允许 http://127.0.0.1 或 localhost' };
      return { browser: b };
    }
    if (k === 'prompts') {
      const list = (ST.cfg && ST.cfg.prompts) || [];
      const max = (list[0] || {}).textMax || 8192;
      const out = {};
      for (const ta of q('[data-prompt]')) {
        const id = ta.dataset.prompt;
        const def = list.filter(function (x) { return x.id === id; })[0];
        if (!def) continue;                     /* 注册表里没有的 id 不提交（桥侧也会拒） */
        const v = ta.value;
        if (v.length > max) return { err: def.title + ' 超过 ' + max + ' 字上限（当前 ' + v.length + ' 字）' };
        if (!v.trim()) return { err: def.title + ' 不能为空；要用回代码内默认请点该条的「恢复默认」' };
        /* 与代码内默认逐字一致 = 不进覆盖表（桥侧整段替换语义，缺键即恢复默认） */
        if (v === def.defaultText) continue;
        out[id] = { text: v };
      }
      return { prompts: out, baseHash: (ST.cfg && ST.cfg.promptsHash) || null };
    }
    if (k === 'refresh') {
      const groups = {}, timeoutSec = {};
      q('[data-rg]').forEach(function (i) { groups[i.dataset.rg] = i.checked; });
      for (const i of q('[data-rt]')) {
        const v = i.value.trim();
        if (!v) continue;
        const n = +v;
        if (!isFinite(n) || n < 10 || n > 7200) return { err: (GROUP_T[i.dataset.rt] || i.dataset.rt) + ' 超时需在 10–7200 秒之间' };
        timeoutSec[i.dataset.rt] = Math.round(n);
      }
      return { refresh: { groups: groups, timeoutSec: timeoutSec } };
    }
    if (k === 'caps' || k === 'plugins') {
      /* 一次提交三层开关：数据能力 / 原子能力 / 页面；三者都是「非 auto 才落盘」的整段替换语义 */
      const features = {}, plugins = {}, atoms = {};
      q('[data-capsf]').forEach(function (s) { if (s.value && s.value !== 'auto') features[s.dataset.capsf] = s.value; });
      q('[data-pluginf]').forEach(function (s) { if (s.value && s.value !== 'auto') plugins[s.dataset.pluginf] = s.value; });
      q('[data-atomf]').forEach(function (s) { if (s.value && s.value !== 'auto') atoms[s.dataset.atomf] = s.value; });
      return { features: features, plugins: plugins, atoms: atoms };
    }
    if (k === 'security') {
      const el = root.querySelector('[data-sec="domains"]');
      const list = el.value.split(/[\s,，;]+/).map(function (s) { return s.trim().toLowerCase().replace(/^\./, ''); }).filter(Boolean);
      const bad = list.filter(function (s) { return !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s); });
      if (!list.length) return { err: '至少保留一个域后缀' };
      if (bad.length) return { err: '非法域名：' + bad.join(', ') };
      return { security: { cookieDomains: list.slice(0, 20) } };
    }
    if (k === 'wechat') {
      const el = root.querySelector('[data-wx="url"]');
      return { url: (el.value || '').trim() };
    }
    if (k === 'brand') {
      const g = function (n) { const el = root.querySelector('[data-brand="' + n + '"]'); return el ? (el.value || '').trim() : ''; };
      const logo = g('logo');
      if (logo && !/^(https?:\/\/|\/|data:image\/)/.test(logo) && logo.length > 8) return { err: 'Logo 只接受图片地址或 ≤8 字符文本 / emoji' };
      return { brand: { title: g('title'), subtitle: g('subtitle'), logo: logo } };
    }
    if (k === 'wlive') {
      const num = function (sel, min, max, label) {
        const el = root.querySelector(sel);
        const n = +(el.value || '').trim();
        if (!isFinite(n) || n < min || n > max) return { err: label + ' 需在 ' + min + '–' + max + ' 之间' };
        return Math.round(n);
      };
      const silenceMin = num('[data-wlive="silenceMin"]', 1, 120, '沉默阈值');
      if (silenceMin.err) return silenceMin;
      const pollSec = num('[data-wlive="pollSec"]', 15, 600, '轮询间隔');
      if (pollSec.err) return pollSec;
      const obsidianDays = num('[data-wlive="obsidianDays"]', 1, 90, 'Obsidian 窗口');
      if (obsidianDays.err) return obsidianDays;
      return { silenceMin, pollSec, obsidianDays, ai: !!root.querySelector('[data-wlive="ai"]').checked, watchDirs: (ST.wliveDirs || []).slice() };
    }
    if (k === 'reply') {
      const num = function (sel, min, max, label) {
        const el = root.querySelector(sel);
        const n = +(el.value || '').trim();
        if (!isFinite(n) || n < min || n > max) return { err: label + ' 需在 ' + min + '–' + max + ' 之间' };
        return Math.round(n);
      };
      const maxKbHits = num('[data-rkc="maxKbHits"]', 0, 8, '命中片段上限');
      if (maxKbHits.err) return maxKbHits;
      const maxChars = num('[data-rkc="maxChars"]', 400, 6000, '上下文总字数上限');
      if (maxChars.err) return maxChars;
      const sources = [];
      q('[data-rkbs]').forEach(function (i) { if (i.checked) sources.push(i.dataset.rkbs); });
      const maxPerTick = num('[data-rkd="maxPerTick"]', 0, 20, '每轮判定上限');
      if (maxPerTick.err) return maxPerTick;
      const modeEl = root.querySelector('[data-rkd="mode"]');
      const wsEl = root.querySelector('[data-rkd="workspaceId"]');
      const ws = wsEl ? (wsEl.value || '').trim() : '';
      if (ws && !/^[A-Za-z0-9_-]{4,80}$/.test(ws)) return { err: '业务空间 ID 只允许字母 / 数字 / 下划线 / 连字符（4–80 位）' };
      return { replyAi: {
        context: { kb: { enabled: !!root.querySelector('[data-rkc="kben"]').checked, sources: sources }, maxKbHits: maxKbHits, maxChars: maxChars },
        decision: { mode: modeEl ? modeEl.value : 'auto', workspaceId: ws, maxPerTick: maxPerTick }
      } };
    }
    if (k === 'feedback') {
      const v = function (name) {
        const el = root.querySelector('[data-fbk="' + name + '"]');
        return el ? String(el.value || '').trim() : '';
      };
      const out = {
        channel: v('channel') || 'auto',
        github: { owner: v('owner'), repo: v('repo'), token: v('token') },
        a1: { projectId: v('project'), assignee: v('assignee') }
      };
      const clear = root.querySelector('[data-fbk="clearToken"]');
      if (clear && clear.checked) out.github.clearToken = true;
      if (out.channel === 'github' && (!out.github.owner || !out.github.repo)) return { err: 'GitHub 通道需要填写 owner 与 repo' };
      if (out.channel === 'a1' && !out.a1.projectId) return { err: '云效通道需要填写项目空间 ID' };
      return { feedback: out };
    }
    return {};
  }
  function save(k) {
    const patch = collect(k);
    if (patch.err) { ST.msg[k] = { ok: false, t: patch.err }; render(); return; }
    ST.busy = k; ST.msg[k] = null; render();
    const put = k === 'wechat' ? S.bridge.put('/wechat-qr', patch) : k === 'wlive' ? S.bridge.put('/worklog-live', patch) : S.bridge.put('/config', patch);
    put.then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        if (k === 'wechat') { ST.wechat = j; ST.msg[k] = { ok: true, t: '已保存 · 刷新任意页面生效' }; render(); return; }
        if (k === 'wlive') {
          ST.wlive = j;
          ST.wliveDirs = ((j.cfg || {}).watchDirs || []).slice();
          ST.msg[k] = { ok: true, t: '已保存 · watcher 已重载（' + fmtTime(new Date().toISOString()) + '）' };
          render(); return;
        }
        ST.cfg = j; ST.msg[k] = { ok: true, t: '已保存 · ' + fmtTime(new Date().toISOString()) };
        if (k === 'brand') ST.msg.brandlogo = null;
        if (k === 'feedback') {
          render();
          S.bridge.get('/feedback').then(function (r) { ST.fb = r && r.ok ? r : ST.fb; render(); });
          return;
        }
        if (k === 'caps' || k === 'plugins') {
          render();
          S.bridge.get('/caps').then(function (r) { ST.caps = r && r.ok ? r : null; render(); });
          return;
        }
      }
      else if (j && j.code === 'conflict') {
        /* 别的 tab 先改了：不静默覆盖也不自动丢弃本地编辑，把对方内容暂存起来让用户自己选 */
        ST.promptsConflict = Array.isArray(j.prompts) ? j.prompts : null;
        ST.promptsConflictHash = j.baseHash || null;
        ST.msg[k] = { ok: false, t: (j.note || '提示词已被其他页面改过') + '　未保存你的修改。' };
        render();
        return;
      }
      else ST.msg[k] = { ok: false, t: j && j.offline ? '本地服务未运行' : '保存失败：' + ((j && j.note) || '未知错误') };
      render();
    });
  }
  function refreshMarket() {
    return Promise.all([S.bridge.get('/plugins'), S.bridge.get('/caps')]).then(function (r) {
      ST.pk = r[0] && r[0].ok ? r[0] : ST.pk;
      ST.caps = r[1] && r[1].ok ? r[1] : ST.caps;
      render();
    });
  }
  async function pkAction(act, id, opt) {
    const o = opt || {};
    if (act === 'uninstall') {
      const ok = await OWGlass.confirm({
        title: '卸载插件「' + id + '」？',
        message: '文件会移入 ~/.open-workbench/plugins/.trash，可人工还原。',
        okText: '卸载',
        tone: 'danger'
      });
      if (!ok) return;
    }
    if (o.force) {
      const ok = await OWGlass.confirm({
        title: '覆盖安装「' + id + '」？',
        message: '安装后被改动过，覆盖安装会丢弃这些本地修改。',
        okText: '覆盖安装',
        tone: 'danger'
      });
      if (!ok) return;
    }
    if (ST.busy) return;
    ST.busy = 'market:' + id;
    ST.msg.market = null;
    render();
    S.bridge.post('/plugins/' + act, { id: id, force: !!o.force, enabled: o.enabled === true }).then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        ST.msg.market = { ok: true, t: (j.reason || (act === 'toggle' ? (j.enabled ? '已启用' : '已停用') : '已完成')) + ' · 刷新页面后左侧导航生效' };
        return refreshMarket();
      }
      ST.msg.market = { ok: false, t: (j && (j.note || j.reason)) || '操作失败' };
      render();
    });
  }
  /* 技能引入：勾选项 → 桥 /skill/import；预览只算动作不落盘，覆盖需显式二次按钮 */
  function skImport(act) {
    if (ST.busy) return;
    const roles = {};
    Array.from(root.querySelectorAll('[data-skrole]')).forEach(function (s) { roles[s.dataset.skrole] = s.value; });
    const items = [];
    Array.from(root.querySelectorAll('[data-skimp]')).forEach(function (c) {
      if (c.checked && !c.disabled) items.push({ name: c.dataset.skimp, role: roles[c.dataset.skimp] || '' });
    });
    if (!items.length) { ST.msg.skillimport = { ok: false, t: '先勾选要引入的技能' }; render(); return; }
    const force = act === 'force';
    ST.busy = 'skillimport'; ST.msg.skillimport = null; render();
    S.bridge.post('/skill/import', { items: items, dryRun: act === 'preview', confirm: force ? 'overwrite' : '' }).then(function (j) {
      ST.busy = '';
      if (j && Array.isArray(j.results)) {
        ST.skRes = j;
        const n = j.results.filter(function (x) { return x.action === 'created' || x.action === 'updated'; }).length;
        ST.msg.skillimport = { ok: j.ok, t: act === 'preview'
          ? '预览：' + n + ' 项可写入（未落盘）'
          : (j.ok ? '已处理 ' + j.results.length + ' 项' : '部分未完成，见下方结果') };
        if (act !== 'preview' && j.refresh === 'ok') {
          S.bridge.get('/skills').then(function (r) { if (r && r.ok) ST.skills = r; render(); });
        } else render();
        return;
      }
      ST.msg.skillimport = { ok: false, t: (j && j.note) || '引入失败' };
      render();
    });
  }
  function skScopeSave() {
    const roles = [];
    Array.from(root.querySelectorAll('[data-skrng]')).forEach(function (c) { if (c.checked) roles.push(c.dataset.skrng); });
    const ru = root.querySelector('[data-skru]');
    ST.busy = 'skscope'; ST.msg.skscope = null; render();
    S.bridge.put('/config', { skills: { import: { roles: roles, reusability: ru ? ru.value : 'any' } } }).then(function (j) {
      ST.busy = '';
      if (j && j.ok) { ST.cfg = j; ST.msg.skscope = { ok: true, t: '已保存' }; }
      else ST.msg.skscope = { ok: false, t: '保存失败：' + ((j && j.note) || '未知错误') };
      render();
    });
  }
  /* MCP key：签发后明文只进内存用于一次性展示；刷新页面即消失，不写 config 也不进快照 */
  function mcpKeyCreate() {
    if (ST.busy) return;
    const nameEl = root.querySelector('[data-mk="name"]');
    const name = nameEl ? nameEl.value.trim() : '';
    if (!name) { ST.msg.mcpkey = { ok: false, t: '先填 key 名称（便于审计追溯）' }; render(); return; }
    const scopes = [];
    Array.from(root.querySelectorAll('[data-mks]')).forEach(function (c) { if (c.checked) scopes.push(c.dataset.mks); });
    const ack = root.querySelector('[data-mk="taskack"]');
    ST.busy = 'mcpkey'; ST.msg.mcpkey = null; render();
    S.bridge.post('/mcp/key', { name: name, scopes: scopes, taskAck: !!(ack && ack.checked) }).then(function (j) {
      ST.busy = '';
      if (j && j.ok && j.key) {
        ST.mcpNew = { key: j.key, snippet: j.snippet || '' };
        ST.msg.mcpkey = { ok: true, t: '已签发（' + (j.record.scopes || []).length + ' 个 scope）；明文只显示这一次' };
        S.bridge.get('/mcp/keys').then(function (r) { if (r && r.ok) ST.mkeys = r; render(); });
        return;
      }
      ST.msg.mcpkey = { ok: false, t: (j && j.note) || '签发失败' };
      render();
    });
  }
  function mcpCopy() {
    const text = ST.mcpNew && ST.mcpNew.snippet;
    if (!text) return;
    const done = function (ok) { ST.msg.mcpkey = { ok: !!ok, t: ok ? '已复制配置片段' : '复制失败，请手动选择文本' }; render(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    else done(false);
  }
  async function mcpRevoke(id) {
    if (ST.busy) return;
    const ok = await OWGlass.confirm({
      title: '吊销这个 MCP key？',
      message: '吊销后下一次请求即被拒绝，且无法恢复；需要请重新签发。',
      okText: '吊销',
      tone: 'danger'
    });
    if (!ok) return;
    ST.busy = 'mcpkey'; ST.msg.mcpkey = null; render();
    S.bridge.del('/mcp/key', { id: +id }).then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        ST.msg.mcpkey = { ok: true, t: '已吊销 ' + ((j.revoked && j.revoked.name) || id) };
        S.bridge.get('/mcp/keys').then(function (r) { if (r && r.ok) ST.mkeys = r; render(); });
        return;
      }
      ST.msg.mcpkey = { ok: false, t: (j && j.note) || '吊销失败' };
      render();
    });
  }
  async function delUser(id) {
    const u = ((ST.users && ST.users.users) || []).filter(function (x) { return x.empId === id; })[0];
    const typed = await OWGlass.prompt({
      title: '删除本地用户数据',
      message: '将删除 ' + ((u && u.nick) || id) + '（' + id + '）的本地 profile 与数据归档，不可恢复。请输入工号确认：',
      label: '工号',
      placeholder: id,
      okText: '删除',
      tone: 'danger'
    });
    if (typed == null) return;
    if (typed.trim() !== id) { ST.msg.users = { ok: false, t: '工号不一致，已取消' }; render(); return; }
    ST.busy = 'users'; render();
    S.bridge.del('/users/' + encodeURIComponent(id), { confirm: id }).then(function (j) {
      ST.busy = '';
      ST.msg.users = j && j.ok ? { ok: true, t: '已删除 ' + id } : { ok: false, t: '删除失败：' + ((j && j.note) || '未知错误') };
      return S.bridge.get('/users').then(function (r) { if (r && r.ok) ST.users = r; render(); });
    });
  }

  root.addEventListener('click', async function (e) {
    const t = e.target.closest('button,a');
    if (!t) return;
    if (t.dataset.a === 'reping') { load(); return; }
    if (t.dataset.themeMode) {
      /* 立即生效的前端偏好：落盘失败（隐私模式 / file:// 受限）仍对当前页生效 */
      const v = t.dataset.themeMode;
      const ok = S.theme ? S.theme.set(v) : false;
      ST.msg.appearance = ok
        ? { ok: true, t: '已切换到「' + ({ auto: '自动', light: '浅色', dark: '深色' }[v] || v) + '」' }
        : { ok: false, t: '浏览器禁用了本地存储，主题仅本页生效' };
      render();
      return;
    }
    if (t.dataset.a === 'wlive-pick') { pickWliveDir(); return; }
    if (t.dataset.brandUpload != null) {
      const f = root.querySelector('[data-brand-file]');
      if (f) f.click();
      return;
    }
    if (t.dataset.wliveDel != null) {
      ST.wliveDirs.splice(+t.dataset.wliveDel, 1);
      render(); return;
    }
    if (t.dataset.promptReset != null) {
      /* 纯前端：把该条 textarea 填回代码内默认文本，真正的「移除覆盖」发生在保存时（与默认一致即不进覆盖表） */
      const id = t.dataset.promptReset;
      const def = (((ST.cfg || {}).prompts) || []).filter(function (x) { return x.id === id; })[0];
      const ta = root.querySelector('[data-prompt="' + id + '"]');
      if (def && ta) { ta.value = def.defaultText; ta.focus(); }
      return;
    }
    if (t.dataset.promptsResetall != null) {
      const list = (((ST.cfg || {}).prompts) || []);
      list.forEach(function (x) { const ta = root.querySelector('[data-prompt="' + x.id + '"]'); if (ta) ta.value = x.defaultText; });
      return;
    }
    if (t.dataset.promptsTake != null) {
      /* 采纳其他 tab 的改动：覆盖本地清单并重渲，未保存的编辑随之丢弃（按钮文案已明示） */
      const ok = await OWGlass.confirm({
        title: '载入其他页面的改动？',
        message: '你当前未保存的提示词编辑会丢失。',
        okText: '载入',
        tone: 'danger'
      });
      if (!ok) return;
      if (ST.promptsConflict) ST.cfg.prompts = ST.promptsConflict;
      if (ST.promptsConflictHash) ST.cfg.promptsHash = ST.promptsConflictHash;
      ST.promptsConflict = null; ST.promptsConflictHash = null;
      ST.msg.prompts = { ok: true, t: '已载入当前生效内容' };
      render();
      return;
    }
    if (t.dataset.pk) {
      pkAction(t.dataset.pk, t.dataset.pkId, { force: t.dataset.pkForce === '1', enabled: t.dataset.pkOn === '1' });
      return;
    }
    if (t.dataset.skact) { skImport(t.dataset.skact); return; }
    if (t.dataset.sksave) { skScopeSave(); return; }
    if (t.dataset.mkact === 'create') { mcpKeyCreate(); return; }
    if (t.dataset.mkact === 'copy') { mcpCopy(); return; }
    if (t.dataset.mkrev) { mcpRevoke(t.dataset.mkrev); return; }
    if (t.dataset.upd) { updAction(t.dataset.upd); return; }
    if (t.dataset.co === 'import') { custorgImport(); return; }
    if (t.dataset.coclear) { custorgClear(); return; }
    if (t.dataset.save) { save(t.dataset.save); return; }
    if (t.dataset.deluser) { delUser(t.dataset.deluser); return; }
    if (t.dataset.login) { e.preventDefault(); S.gotoLogin(); return; }
  });
  /* 版本与升级：apply/rollback 是异步独立进程，先回 202，再轮询恢复 */
  async function updAction(action) {
    if (ST.busy) return;
    if (action === 'check') {
      ST.busy = 'update'; ST.msg.update = null; render();
      S.bridge.post('/update/check', {}).then(function (j) {
        ST.busy = ''; ST.updCheck = j || null;
        ST.msg.update = j && j.ok
          ? { ok: true, t: j.available ? '发现新版本 ' + j.latest : '已是最新版本' }
          : { ok: false, t: (j && (j.note || (j.errors || []).join('；'))) || '检查失败' };
        render();
      });
      return;
    }
    if (action === 'apply') {
      const v = ST.updCheck && ST.updCheck.available ? ST.updCheck.latest : '';
      if (!v) return;
      const auto = !!(ST.upd && ST.upd.serviceInstalled);
      const ok = await OWGlass.confirm({
        title: '升级到 ' + v + '？',
        message: auto ? '升级期间本地桥会重启，页面短暂不可用。' : '升级期间本地桥需手动重启，完成后按提示操作。',
        okText: '开始升级'
      });
      if (!ok) return;
      if (ST.busy) return;
      ST.busy = 'update'; ST.msg.update = null; render();
      S.bridge.post('/update/apply', { version: v }).then(function (j) {
        ST.busy = '';
        ST.msg.update = j && j.ok
          ? { ok: true, t: j.restart ? '升级已开始，约 20 秒后自动刷新' : '升级已开始；完成后请手动重启桥（npm run bridge 或服务命令）' }
          : { ok: false, t: (j && j.note) || '启动升级失败' };
        render();
        if (j && j.ok) setTimeout(function () { load(); }, 20000);
      });
      return;
    }
    if (action === 'rollback') {
      const ok = await OWGlass.confirm({
        title: '回滚到上一版本？',
        message: '会用上次升级的备份覆盖代码文件（data 与个人配置保留）。',
        okText: '回滚',
        tone: 'danger'
      });
      if (!ok) return;
      if (ST.busy) return;
      ST.busy = 'update'; ST.msg.update = null; render();
      S.bridge.post('/update/rollback', {}).then(function (j) {
        ST.busy = '';
        ST.msg.update = j && j.ok
          ? { ok: true, t: j.restart ? '回滚已开始，约 20 秒后自动刷新' : '回滚已开始；完成后请手动重启桥' }
          : { ok: false, t: (j && j.note) || '启动回滚失败' };
        render();
        if (j && j.ok) setTimeout(function () { load(); }, 20000);
      });
    }
  }
  function pickWliveDir() {
    ST.busy = 'wlive-pick'; ST.msg['wlive-pick'] = null; render();
    S.bridge.post('/pick-dir', {}).then(function (j) {
      ST.busy = '';
      if (j && j.ok && j.dir) {
        if ((ST.wliveDirs || []).indexOf(j.dir) >= 0) ST.msg['wlive-pick'] = { ok: false, t: '该目录已在监听清单' };
        else { ST.wliveDirs.push(j.dir); ST.msg['wlive-pick'] = { ok: true, t: '已加入（点保存生效）：' + j.dir }; }
      } else if (!(j && j.canceled)) {
        ST.msg['wlive-pick'] = { ok: false, t: (j && j.note) || '目录选择失败' };
      }
      render();
    });
  }
  root.addEventListener('change', function (e) {
    const i = e.target;
    if (i.dataset && i.dataset.brandFile != null) { uploadBrandLogo(i.files && i.files[0]); return; }
    /* 域级批量：把该域内页面 / 原子 / 数据能力的选择器统一设为同一模式（保存时仍逐项提交） */
    if (i.dataset && i.dataset.plgall) {
      const g = i.closest('.pl-grp');
      if (g) Array.from(g.querySelectorAll('[data-pluginf],[data-atomf],[data-capsf]')).forEach(function (s) { s.value = i.value; });
    }
    if (i.dataset && i.dataset.rg) { const l = i.closest('label'); if (l) l.lastChild.textContent = i.checked ? '启用' : '停用'; }
    if (i.dataset && i.dataset.skall != null) {
      Array.from(root.querySelectorAll('[data-skimp]')).forEach(function (c) { if (!c.disabled) c.checked = i.checked; });
    }
    if (i.dataset && i.dataset.wlive === 'ai') { const l = i.closest('label'); if (l) l.lastChild.textContent = i.checked ? '启用' : '停用'; }
    if (i.dataset && i.dataset.rkbs) { const l = i.closest('label'); if (l) l.lastChild.textContent = i.checked ? '已选' : '未选'; }
    if (i.dataset && i.dataset.rkc === 'kben') {
      const l = i.closest('label'); if (l) l.lastChild.textContent = i.checked ? '启用' : '停用';
      Array.from(root.querySelectorAll('[data-rkbs]')).forEach(function (x) { x.disabled = !i.checked; });
    }
  });
  window.addEventListener('hashchange', applyHash);

  S.boot(function () { render(); load(); });
})();
