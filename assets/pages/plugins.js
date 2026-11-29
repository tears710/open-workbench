/* ============================================================
 * 插件中心 plugins.html
 * 三层：产品域插件（默认安装，可关闭 / 卸载 / 重装）→ 页面插件（auto/on/off）→ 外置插件包市场
 * 配置写 ~/.open-workbench/config.json 的 plugins 段；外置包走本地桥 /plugins* 接口。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('pkRoot');
  const ST = { on: false, cfg: null, caps: null, packs: null, dsh: null, dshErr: '', dshLoading: false, dshBusy: '', dshQ: {}, busy: '', msg: {} };

  function msgHtml(k) {
    const m = ST.msg[k];
    return m ? '<span class="pf-note" style="color:' + (m.ok ? 'var(--green)' : '#e11d48') + '">' + esc(m.t) + '</span>' : '';
  }
  function offlineHtml() {
    return '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：插件状态与安装动作需要本地桥。'
      + '<button class="btn sm" type="button" data-pk="reping" style="margin:0 6px">重新检测</button></div></div>';
  }
  function modeOf(key) { return (ST.cfg && ST.cfg.plugins && ST.cfg.plugins[key]) || 'auto'; }
  function modState(id) { return (ST.caps && ST.caps.modules && ST.caps.modules[id]) || null; }
  function pageState(id) { return (ST.caps && ST.caps.plugins && ST.caps.plugins[id]) || null; }

  function domainCard(m) {
    const st = modState(m.id);
    const mode = (st && st.mode) || modeOf('mod-' + m.id);
    const removed = mode === 'removed';
    const off = mode === 'off';
    const stateTag = removed ? '<span class="tag red">已卸载</span>'
      : off ? '<span class="tag amber">已关闭</span>' : '<span class="tag green">已启用</span>';
    let acts;
    if (removed) {
      acts = '<button class="btn sm primary" type="button" data-mod="' + esc(m.id) + '" data-mod-act="auto">安装</button>';
    } else if (off) {
      acts = '<button class="btn sm primary" type="button" data-mod="' + esc(m.id) + '" data-mod-act="on">启用</button>'
        + '<button class="btn sm" type="button" data-mod="' + esc(m.id) + '" data-mod-act="removed">卸载</button>';
    } else {
      acts = '<button class="btn sm" type="button" data-mod="' + esc(m.id) + '" data-mod-act="off">关闭</button>'
        + '<button class="btn sm" type="button" data-mod="' + esc(m.id) + '" data-mod-act="removed">卸载</button>';
    }
    return '<div class="card pad pk-card">'
      + '<div class="pk-h"><b>' + esc(m.t || m.id) + '</b><span class="mono">mod-' + esc(m.id) + '</span>' + stateTag + '</div>'
      + '<div class="rs" style="margin-top:6px">' + esc(m.d || '') + '</div>'
      + '<div class="pk-acts">' + acts + '</div></div>';
  }

  function domainsSec() {
    const list = (window.OW_PLUGINS && window.OW_PLUGINS.modules) || [];
    const alive = list.filter(function (m) { return modeOf('mod-' + m.id) !== 'removed'; }).length;
    return '<div class="sec-h"><h3>产品域</h3><span class="dim">' + alive + ' / ' + list.length + ' 已安装</span></div>'
      + '<p class="rs">驾驶舱、沟通协作、知识资产、案例库、本体管理均以插件包形式默认安装；关闭或卸载后整域从左侧导航与 ⌘K 退出。</p>'
      + '<div class="pk-grid">' + list.map(domainCard).join('') + '</div>'
      + msgHtml('mod');
  }

  function pageSec() {
    const reg = ((window.OW_PLUGINS && window.OW_PLUGINS.plugins) || []).filter(function (p) { return !p.core; });
    const pages = S.PAGES || [];
    const byId = {}; pages.forEach(function (p) { byId[p.id] = p; });
    const MODE = { auto: '自动', on: '开启', off: '关闭' };
    const rows = reg.map(function (p) {
      const pg = byId[p.id] || { t: p.id, ico: '⬡', grp: '' };
      const cur = modeOf(p.id);
      const st = pageState(p.id);
      const missing = st && st.depsOk === false ? '<span class="tag amber">依赖未就绪</span>' : '';
      return '<div class="st-row"><b>' + esc(pg.ico + ' ' + pg.t) + '</b>'
        + '<div class="rs">' + esc(p.d || '') + ' ' + missing + '</div>'
        + '<span><select class="fld-sel pl-sel" data-page-plug="' + esc(p.id) + '"' + (ST.busy ? ' disabled' : '') + '>'
        + Object.keys(MODE).map(function (m) {
          return '<option value="' + m + '"' + (cur === m ? ' selected' : '') + '>' + MODE[m] + '</option>';
        }).join('') + '</select></span></div>';
    }).join('');
    return '<div class="sec-h"><h3>页面插件</h3></div>'
      + '<p class="rs">按页面粒度控制。自动＝依赖就绪即显示；开/关为强制覆盖。</p>'
      + '<div class="card pad">' + rows
      + '<div class="pf-row" style="margin-top:12px"><button class="btn primary sm" type="button" data-pk="savePages"' + (ST.busy ? ' disabled' : '') + '>保存页面开关</button>' + msgHtml('pages') + '</div></div>';
  }

  function packsSec() {
    if (!ST.packs) return '<div class="sec-h"><h3>外置插件包</h3></div><div class="card pad rs">本地桥离线或插件目录不可读。</div>';
    const packs = ST.packs.packs || [];
    const trust = ST.packs.trust || { require: false, keys: 0 };
    const sig = function (p) {
      if (p.signed) return p.trusted ? '<span class="tag green">已签名·受信任</span>' : '<span class="tag amber">已签名·未受信任</span>';
      return '<span class="tag">未签名</span>';
    };
    const rows = packs.length ? packs.map(function (p) {
      const state = p.installed ? (p.enabled ? '<span class="tag green">已启用</span>' : '<span class="tag amber">已停用</span>') : '<span class="tag b">未安装</span>';
      const acts = p.installed
        ? (p.modified ? '<button class="btn sm" type="button" data-pack="force" data-id="' + esc(p.id) + '">覆盖升级</button>' : '')
          + '<button class="btn sm" type="button" data-pack="toggle" data-id="' + esc(p.id) + '" data-on="' + (p.enabled ? '0' : '1') + '">' + (p.enabled ? '停用' : '启用') + '</button>'
          + '<button class="btn sm" type="button" data-pack="uninstall" data-id="' + esc(p.id) + '">卸载</button>'
        : '<button class="btn sm primary" type="button" data-pack="install" data-id="' + esc(p.id) + '">安装</button>';
      return '<div class="st-row"><b>' + esc(p.name || p.id) + '</b>'
        + '<div class="rs"><span class="mono">' + esc(p.id) + '</span> · v' + esc(p.version || '—') + ' ' + state + ' ' + sig(p)
        + (p.upgradable ? ' <span class="tag amber">可升级</span>' : '') + (p.modified ? ' <span class="tag amber">本地已修改</span>' : '') + '</div>'
        + '<span class="pk-acts">' + acts + '</span></div>';
    }).join('') : '<div class="rs">市场目录为空：把插件包放到仓库 <code>plugins/&lt;id&gt;/</code> 后刷新。</div>';
    return '<div class="sec-h"><h3>外置插件包</h3></div>'
      + '<p class="rs">插件包可自带页面、产品域与数据面；安装态与启停状态存于本机用户目录。'
      + '信任策略：' + (trust.require ? '<b>要求签名</b>' : '不要求签名') + ' · ' + esc(String(trust.keys)) + ' 个公钥（<code>plugins keygen|sign|trust</code> 管理）。</p>'
      + '<div class="card pad">' + rows + msgHtml('pack') + '</div>';
  }

  function dshTag(r) {
    if (r.state === 'on') return '<span class="tag green">已启用</span>';
    if (r.state === 'off') return '<span class="tag amber">已停用</span>';
    if (r.state === 'conditional') return '<span class="tag">条件装配</span>';
    if (r.state === 'unmounted') return '<span class="tag red">未装配</span>';
    return '<span class="tag amber">装配未知</span>';
  }
  function dshSrc(r) {
    if (r.source === 'global') return '全局 patch';
    if (r.source === 'user') return '用户覆盖';
    if (r.source === 'dependency') return '依赖未装配';
    return '插件包';
  }
  function dshRow(r, profile) {
    const busy = ST.dshBusy ? ' disabled' : '';
    const toggle = r.canToggle
      ? '<button class="btn sm" type="button" data-dsh="toggle" data-profile="' + esc(profile) + '" data-id="' + esc(r.id) + '" data-on="' + (r.state === 'on' ? '0' : '1') + '"' + busy + '>' + (r.state === 'on' ? '停用' : '启用') + '</button>'
      : '';
    const meta = [r.name && r.name !== r.id ? r.name : '', r.enginesDsh ? 'DSH ' + r.enginesDsh : '', r.clientPlatform || '']
      .filter(Boolean).join(' · ');
    return '<div class="st-row"><b class="mono">' + esc(r.id || r.name) + '</b>'
      + '<div class="rs">' + dshTag(r) + ' · ' + esc(dshSrc(r)) + (meta ? '<br>' + esc(meta) : '') + '</div>'
      + '<span class="pk-acts">' + toggle + '</span></div>';
  }
  function dshProfile(p) {
    const rows = p.rows || [];
    const busy = ST.dshBusy ? ' disabled' : '';
    let body;
    if (p.dumpError) {
      body = '<div class="rs">' + (/managed exclusively/i.test(p.dumpError) ? '该 profile 由 DSH 桌面应用托管，管理面不读取装配。' : '读取装配失败：' + esc(p.dumpError)) + '</div>';
    } else if (!rows.length) {
      body = '<div class="rs">该 profile 未发现外部插件。可在上方安装 npm 包。</div>';
    } else {
      const groups = {}, order = [];
      rows.forEach(function (r) {
        const k = r.package || '__file__';
        if (!groups[k]) { groups[k] = []; order.push(k); }
        groups[k].push(r);
      });
      body = order.map(function (k) {
        const list = groups[k], lead = list[0];
        const canUninstall = !!lead.package && list.some(function (r) { return r.canUninstall; });
        const head = '<div class="sec-sub" style="margin:14px 0 2px"><h4><span>' + esc(lead.package || '文件 / 全局插件') + '</span>'
          + '<span class="mono">' + (lead.version ? 'v' + esc(lead.version) : '') + '</span>'
          + '<span class="dim">' + list.length + ' 项</span>'
          + (canUninstall ? '<button class="btn sm" type="button" data-dsh="uninstall" data-profile="' + esc(p.name) + '" data-package="' + esc(lead.package) + '" style="margin-left:auto"' + busy + '>卸载包</button>' : '')
          + '</h4></div>';
        return head + list.map(function (r) { return dshRow(r, p.name); }).join('');
      }).join('');
    }
    const install = p.dumpError ? '' : '<div class="pf-row" style="margin:10px 0 2px">'
      + '<label class="fld" style="flex:1;min-width:220px"><span>安装 npm 包到 ' + esc(p.name) + '</span>'
      + '<input data-dsh-spec="' + esc(p.name) + '" maxlength="200" placeholder="如 dsh-foo 或 @scope/dsh-foo@1.2.3" value="' + esc(ST.dshQ[p.name] || '') + '"' + busy + '/></label>'
      + '<button class="btn sm primary" type="button" data-dsh="install" data-profile="' + esc(p.name) + '"' + busy + '>安装</button></div>';
    const reload = p.patchReload ? '<span class="tag">' + esc(p.patchReload === 'live' ? '热载' : p.patchReload) + '</span>' : '';
    return '<div class="card pad" style="margin-top:12px">'
      + '<div class="pk-h"><b>profile · ' + esc(p.name) + '</b><span class="mono">' + esc(p.dir) + '</span>' + reload + '</div>'
      + install + body + '</div>';
  }
  function dshSec() {
    const hint = '<div class="sec-h"><h3>DSH 插件</h3><span class="pk-acts" style="margin-top:0">'
      + '<span class="dim">管理面 · 不执行插件代码</span>'
      + '<button class="btn sm" type="button" data-dsh="reload"' + (ST.dshBusy ? ' disabled' : '') + '>刷新</button>'
      + (ST.dsh && ST.dsh.ui && ST.dsh.ui.available ? '<button class="btn sm primary" type="button" data-dsh="open"' + (ST.dshBusy ? ' disabled' : '') + '>打开 DSH 界面</button>' : '')
      + '</span></div>';
    if (ST.dshLoading && !ST.dsh) return hint + '<div class="card pad rs">正在读取 DSH 装配…</div>';
    if (!ST.dsh) {
      return hint + '<div class="card pad"><div class="rs">' + esc(ST.dshErr || 'DSH 管理面不可用（本地桥可能版本过旧，请重启）') + '</div>'
        + '<div class="pk-acts"><button class="btn sm" type="button" data-dsh="reload">重试</button></div></div>';
    }
    const d = ST.dsh;
    const note = '<p class="rs">从 <code>' + esc(d.home) + '</code> 读取 profile 装配；启停只写 DSH patch，安装卸载委托 <code>dsh plugin</code>。'
      + 'DSH 是全量启动，核心内置装配不在此开放；停用后重启或热载生效。</p>';
    if (!d.homeExists) {
      return hint + note + '<div class="card pad rs">未发现 DSH 配置目录。安装 DSH 后重试，或在 <code>config.json</code> 设置 <code>dsh.home</code> / 环境变量 <code>DSH_HOME</code>。</div>';
    }
    const binNote = d.bin && d.bin.exists
      ? '<span class="tag green">CLI 就绪</span>'
      : '<span class="tag amber">未找到 dsh CLI</span>';
    const sum = d.summary || {};
    const head = '<div class="card pad"><div class="pk-h"><b>' + esc(String(sum.rows || 0)) + ' 个外部装配项</b>'
      + '<span class="dim">启用 ' + esc(String(sum.enabled || 0)) + ' · 停用 ' + esc(String(sum.disabled || 0)) + ' · 条件 ' + esc(String(sum.conditional || 0)) + '</span>'
      + '<span style="margin-left:auto">' + binNote + '</span></div>'
      + (d.note ? '<div class="rs">' + esc(d.note) + '</div>' : '')
      + '</div>';
    return hint + note + head + (d.profiles || []).map(dshProfile).join('') + msgHtml('dsh');
  }

  function render() {
    if (!ST.on) { root.innerHTML = offlineHtml() + domainsSec() + pageSec(); return; }
    if (!ST.cfg) { root.innerHTML = '<div class="card pad">读取配置失败。' + msgHtml('load') + '</div>'; return; }
    root.innerHTML = domainsSec() + pageSec() + packsSec() + dshSec();
  }

  function loadDsh() {
    ST.dshLoading = true;
    if (!ST.dsh) render();
    return S.bridge.get('/dsh', 45000).then(function (j) {
      ST.dshLoading = false;
      ST.dsh = j && j.ok ? j : null;
      ST.dshErr = j && j.note ? j.note : '';
      render();
    });
  }

  function load() {
    return S.bridge.ping(true).then(function (on) {
      ST.on = !!on;
      if (!on) { render(); return; }
      return Promise.all([S.bridge.get('/config'), S.bridge.get('/caps'), S.bridge.get('/plugins')]).then(function (r) {
        ST.cfg = r[0] && r[0].ok ? r[0] : null;
        ST.caps = r[1] && r[1].ok ? r[1] : null;
        ST.packs = r[2] && r[2].ok ? r[2] : null;
        render();
        return loadDsh();
      });
    });
  }

  function saveConfig(next, key) {
    ST.busy = key; render();
    return S.bridge.put('/config', { plugins: next }, 10000).then(function (j) {
      ST.busy = '';
      if (!j || !j.ok) {
        ST.msg[key] = { ok: false, t: (j && j.note) || '保存失败' };
        render(); return;
      }
      ST.msg[key] = { ok: true, t: '已保存，刷新后导航生效' };
      return load();
    });
  }

  function setDomain(id, act) {
    const next = Object.assign({}, (ST.cfg && ST.cfg.plugins) || {});
    const key = 'mod-' + id;
    if (act === 'auto') delete next[key]; else next[key] = act;
    const go = function () { saveConfig(next, 'mod'); };
    if (act !== 'removed') { go(); return; }
    const sure = window.OWGlass ? window.OWGlass.confirm({
      title: '卸载产品域',
      message: '卸载后该域从导航与 ⌘K 退出，可在本页重新安装。',
      okText: '卸载', tone: 'danger'
    }) : Promise.resolve(window.confirm('卸载该产品域？'));
    sure.then(function (ok) { if (ok) go(); });
  }

  function savePagePlugins() {
    const next = Object.assign({}, (ST.cfg && ST.cfg.plugins) || {});
    Array.prototype.forEach.call(root.querySelectorAll('[data-page-plug]'), function (sel) {
      const id = sel.dataset.pagePlug, v = sel.value;
      if (v === 'auto') delete next[id]; else next[id] = v;
    });
    saveConfig(next, 'pages');
  }

  function packAct(act, id, extra) {
    ST.busy = 'pack'; ST.msg.pack = null; render();
    const call = function () {
      if (act === 'install' || act === 'force') return S.bridge.post('/plugins/install', { id: id, force: act === 'force' }, 20000);
      if (act === 'toggle') return S.bridge.post('/plugins/toggle', { id: id, enabled: extra === '1' }, 10000);
      if (act === 'uninstall') return S.bridge.post('/plugins/uninstall', { id: id }, 10000);
      return Promise.resolve(null);
    };
    call().then(function (j) {
      ST.busy = '';
      ST.msg.pack = j && j.ok ? { ok: true, t: '操作完成' } : { ok: false, t: (j && j.note) || '操作失败' };
      return load();
    });
  }

  function dshInput(profile) {
    const list = root.querySelectorAll('[data-dsh-spec]');
    for (let i = 0; i < list.length; i++) if (list[i].getAttribute('data-dsh-spec') === profile) return list[i];
    return null;
  }
  function dshToggle(profile, id, next) {
    ST.dshBusy = 'toggle'; ST.msg.dsh = null; render();
    S.bridge.post('/dsh/toggle', { profile: profile, id: id, enabled: next === '1' }, 20000).then(function (j) {
      ST.dshBusy = '';
      ST.msg.dsh = j && j.ok ? { ok: true, t: j.note || '已写入 DSH patch' } : { ok: false, t: (j && j.note) || '切换失败' };
      return loadDsh();
    });
  }
  function dshInstall(profile) {
    const el = dshInput(profile);
    const spec = el ? String(el.value || '').trim() : '';
    if (!spec) { ST.msg.dsh = { ok: false, t: '先填写 npm 包名' }; render(); return; }
    ST.dshQ[profile] = spec;
    const sure = window.OWGlass ? window.OWGlass.confirm({
      title: '安装 DSH 插件',
      message: '将执行 dsh plugin add ' + spec + '（可能联网访问 npm；插件构建脚本由 DSH/pnpm 策略控制）。',
      okText: '安装'
    }) : Promise.resolve(window.confirm('安装 ' + spec + '？'));
    sure.then(function (ok) {
      if (!ok) return;
      ST.dshBusy = 'install'; ST.msg.dsh = null; render();
      S.bridge.post('/dsh/install', { profile: profile, spec: spec, confirm: true }, 260000).then(function (j) {
        ST.dshBusy = '';
        if (j && j.ok) ST.dshQ[profile] = '';
        ST.msg.dsh = j && j.ok ? { ok: true, t: j.note || '安装完成' } : { ok: false, t: (j && j.note) || '安装失败' };
        return loadDsh();
      });
    });
  }
  function dshUninstall(profile, pkg) {
    const d = ST.dsh, p = d && (d.profiles || []).filter(function (x) { return x.name === profile; })[0];
    const n = p ? (p.rows || []).filter(function (r) { return r.package === pkg; }).length : 0;
    const sure = window.OWGlass ? window.OWGlass.confirm({
      title: '卸载 DSH 插件包',
      message: '将执行 dsh plugin remove ' + pkg + (n ? '，同包的 ' + n + ' 个装配项会一起移除' : '') + '；DSH 重启或热载后生效。',
      okText: '卸载', tone: 'danger'
    }) : Promise.resolve(window.confirm('卸载 ' + pkg + '？'));
    sure.then(function (ok) {
      if (!ok) return;
      ST.dshBusy = 'uninstall'; ST.msg.dsh = null; render();
      S.bridge.post('/dsh/uninstall', { profile: profile, package: pkg, confirm: true }, 260000).then(function (j) {
        ST.dshBusy = '';
        ST.msg.dsh = j && j.ok ? { ok: true, t: j.note || '卸载完成' } : { ok: false, t: (j && j.note) || '卸载失败' };
        return loadDsh();
      });
    });
  }
  function dshOpen() {
    ST.dshBusy = 'open'; render();
    S.bridge.post('/dsh/open', {}, 15000).then(function (j) {
      ST.dshBusy = '';
      if (j && j.ok && j.action === 'url' && j.url) {
        const url = S.safeUrl(j.url);
        if (url === '#') { ST.msg.dsh = { ok: false, t: 'DSH 界面地址不安全，已拒绝打开' }; render(); return; }
        const w = window.open(S.safeUrl(url), '_blank', 'noopener');
        ST.msg.dsh = { ok: !!w, t: w ? '已打开 DSH 界面' : '浏览器拦截了新窗口，请允许弹窗后重试' };
      } else {
        ST.msg.dsh = j && j.ok ? { ok: true, t: j.note || '已请求打开 DSH' } : { ok: false, t: (j && j.note) || '打开失败' };
      }
      render();
    });
  }

  root.addEventListener('input', function (e) {
    const el = e.target && e.target.closest ? e.target.closest('[data-dsh-spec]') : null;
    if (el) ST.dshQ[el.getAttribute('data-dsh-spec')] = el.value;
  });
  root.addEventListener('click', function (e) {
    const b = e.target.closest ? e.target.closest('[data-mod],[data-pk],[data-pack],[data-dsh]') : null;
    if (!b) return;
    if (b.dataset.dsh) {
      const act = b.dataset.dsh;
      if (act === 'reload') { loadDsh(); return; }
      if (act === 'open') { dshOpen(); return; }
      if (act === 'toggle') { dshToggle(b.dataset.profile, b.dataset.id, b.dataset.on); return; }
      if (act === 'install') { dshInstall(b.dataset.profile); return; }
      if (act === 'uninstall') { dshUninstall(b.dataset.profile, b.dataset.package); return; }
      return;
    }
    if (b.dataset.mod) { setDomain(b.dataset.mod, b.dataset.modAct); return; }
    if (b.dataset.pack) {
      const act = b.dataset.pack;
      const run = function () { packAct(act, b.dataset.id, b.dataset.on); };
      if (act !== 'uninstall') { run(); return; }
      const sure = window.OWGlass ? window.OWGlass.confirm({ title: '卸载插件包', message: '卸载会移入回收目录，可在市场中重新安装。', okText: '卸载', tone: 'danger' }) : Promise.resolve(window.confirm('卸载插件包？'));
      sure.then(function (ok) { if (ok) run(); });
      return;
    }
    if (b.dataset.pk === 'reping') load();
    else if (b.dataset.pk === 'savePages') savePagePlugins();
  });

  S.boot(function () { render(); load(); });
})();