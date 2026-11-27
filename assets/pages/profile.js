/* ============================================================
 * 个人中心 profile.html
 * 分区：登录（#login，未登录占满页面）/ 个人信息头图卡 / Cookie 来源 / OA 会话凭据（#cookies）/ 偏好
 *       逐组刷新动作收敛在数据源页「刷新组」；本机 CLI 登录态收敛在系统健康页。
 * 数据：本地桥 /auth/* /profile* /refresh；离线时只读展示缓存身份与快照。
 * 红线：页面只拿掩码视图；粘贴的 Cookie 只在提交时经 bridge 落盘，提交后立即清空输入框。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('pfRoot');
  const ST = { on: false, status: null, prof: null, chrome: null, owner: null, busy: '', out: '', outTag: '', ps: null, psEdit: null, psPrev: null, busyDetect: false, cdp: null, busyCdp: false, lg: { mode: 'chrome', oaUrl: '', oaName: '', domains: '', provider: 'auto', identityUrl: '', avatarTemplate: '', empId: '', nick: '', realName: '', browser: '', chromeProfile: '', err: '', ok: null, detected: [], detectNote: '', detectPerms: false } };
  let TABS = null;

  /* 多分区折入页级 Tab；hash 深链（#cookies 等）由 afterRender 映射到对应 Tab */
  function tabbedHtml(sections) {
    return '<div class="pt-root" id="pfTabs"><div class="ptabs">'
      + sections.map(function (s, i) { return '<button type="button" class="tabbtn pt-tab' + (i === 0 ? ' active' : '') + '" data-tab="' + s.id + '">' + esc(s.t) + '</button>'; }).join('')
      + '</div>'
      + sections.map(function (s, i) { return '<div class="ppanel' + (i === 0 ? ' active' : '') + '" data-panel="' + s.id + '">' + s.html + '</div>'; }).join('')
      + '</div>';
  }
  const HASH_TAB = { info: 'account', source: 'account', cookies: 'cookies', persona: 'persona', prefs: 'prefs' };

  /* 刷新组 ↔ 快照全局 / 时间戳（与 scripts/refresh.js 组名一致；表由 core.js 单点维护） */
  const GROUPS = S.FRESH_GROUPS;
  const MODES = [
    { m: 'cdp', t: '工作台浏览器', d: '由工作台拉起独立 Chrome（专属数据目录 + 调试端口）：在里面登录一次 OA 即可自动读取登录态，无需系统权限、不动你日常的浏览器配置' },
    { m: 'chrome', t: '浏览器登录态', d: '读取所选浏览器 / profile 的 Cookies 库（macOS 需给运行桥的终端及其 Python「完全磁盘访问权限」；新版 Chrome 有系统数据保护时可能读不到）' },
    { m: 'manual', t: '手工 Cookie', d: '只用粘贴的 OA 会话 Cookie；按 OA 链接推导（或手填）的域名后缀生效' },
    { m: 'auto', t: '自动', d: '粘贴的会话 Cookie 优先，同名缺失项回落到所选浏览器 profile' }
  ];
  const BNAME = { chrome: 'Chrome', chromium: 'Chromium', edge: 'Microsoft Edge', brave: 'Brave', vivaldi: 'Vivaldi' };
  const OA_FALLBACK = 'https://crd.example.com';  /* 阿里默认；其它公司改成自己的 OA 链接 */

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(String(ts).replace(' ', 'T'));
    if (isNaN(d.getTime())) return String(ts).slice(0, 16);
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function ago(ts) { const r = S.relAge(ts); return r.text; }
  function noteOf(j) { return (j && (j.note || (j.code ? '错误码 ' + j.code : ''))) || '未知错误'; }
  function offlineNote(extra) {
    return '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：服务恢复后'
      + '<button class="btn sm" type="button" data-a="reping" style="margin:0 6px">重新检测</button>。' + (extra || '') + '</div></div>';
  }

  /* ---------------- Cookie 粘贴解析（只取名称做预览，值不进 DOM 以外的任何地方） ---------------- */
  function parseNames(text) {
    const s = String(text || '').trim();
    if (!s) return { names: [], err: '' };
    if (s.length > 16384) return { names: [], err: '超过 16KB 上限' };
    let names = [];
    if (s[0] === '[' || s[0] === '{') {
      try {
        let a = JSON.parse(s);
        if (!Array.isArray(a)) a = Array.isArray(a.cookies) ? a.cookies : [a];
        names = a.filter(function (c) { return c && typeof c.name === 'string' && c.value != null; }).map(function (c) { return c.name.trim(); });
      } catch (e) { return { names: [], err: 'JSON 解析失败（DevTools 导出应为 cookie 对象数组）' }; }
    } else {
      s.replace(/^cookie:\s*/i, '').split(/[;\r\n]+/).forEach(function (p) {
        p = p.trim();
        const i = p.indexOf('=');
        if (i > 0) names.push(p.slice(0, i).trim());
      });
    }
    names = Array.from(new Set(names.filter(Boolean)));
    return { names: names, err: names.length ? '' : '未解析出任何 cookie（支持 Cookie: 头 / a=b; c=d / DevTools JSON）' };
  }
  function namesHtml(r) {
    if (r.err) return '<small style="color:#e11d48">' + esc(r.err) + '</small>';
    if (!r.names.length) return '<small>支持三种格式：<b>Cookie: a=b; c=d</b> 请求头、<b>a=b; c=d</b>、DevTools 导出的 JSON 数组</small>';
    return '<small>解析出 <b>' + r.names.length + '</b> 个 cookie（仅显示名称）</small><div class="ck-names">'
      + r.names.slice(0, 60).map(function (n) { return '<span>' + esc(n) + '</span>'; }).join('') + (r.names.length > 60 ? '<span>…</span>' : '') + '</div>';
  }

  /* ---------------- 登录（#login） ---------------- */
  function browserOpts(sel) {
    const list = (ST.chrome && ST.chrome.browsers) || [];
    const cur = sel || (ST.chrome && ST.chrome.browser) || 'chrome';
    return list.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (b.id === cur ? ' selected' : '') + (b.installed ? '' : ' disabled') + '>' + esc(BNAME[b.id] || b.name) + (b.installed ? '' : ' · 未安装') + '</option>';
    }).join('') || '<option value="chrome">Chrome</option>';
  }
  const PROVIDERS = [
    { k: 'auto', t: '自动（按入口域名判断）' },
    { k: 'oa', t: 'OA 模式（USER_INFO / 身份接口）' },
    { k: 'generic', t: '通用 SSO / 身份接口' }
  ];
  function providerOpts(sel) {
    const cur = sel || 'auto';
    return PROVIDERS.map(function (p) {
      return '<option value="' + p.k + '"' + (p.k === cur ? ' selected' : '') + '>' + esc(p.t) + '</option>';
    }).join('');
  }
  function chromeOpts(sel) {
    const list = (ST.chrome && ST.chrome.profiles) || [];
    if (!list.length) return '<option value="Default">Default</option>';
    return list.map(function (p) {
      return '<option value="' + esc(p.dir) + '"' + (p.dir === sel ? ' selected' : '') + '>' + esc(p.name + (p.email ? ' · ' + p.email : '') + '（' + p.dir + '）' + (p.hasCookies ? '' : ' · 无 Cookies 库')) + '</option>';
    }).join('');
  }
  function loginHtml() {
    const L = ST.lg, cur = S.user();
    const modeD = MODES.filter(function (x) { return x.m === L.mode; })[0];
    let h = '<div class="card login-card pf-sec" id="login">'
      + '<h3>使用登录态登录（OA / SSO）</h3>'
      + '<p class="lead" style="font-size:var(--fs-body);color:var(--ink-3)">工作台不收集密码：填写你所在公司的登录入口，用浏览器登录态或粘贴 Cookie 校验身份。'
      + '部分内网页面可自动解析工号；通用 SSO 可填身份接口，解析不到时用下方工号兜底。</p>';
    /* 从功能页提示 / 头像菜单进入：说明来因，并预告登录后跳回 */
    let backFile = '';
    try { backFile = sessionStorage.getItem('sa.loginFrom') || ''; } catch (e) { /* 隐私模式忽略 */ }
    const backPage = S.PAGES.filter(function (p) { return p.file === backFile; })[0];
    if (backPage) h += '<div class="pf-note" style="margin-top:8px">未登录：登录成功后自动返回「' + esc(backPage.t) + '」。</div>';
    if (cur && ST.status && ST.status.user) h += '<div class="own-bar">当前已登录 ' + esc(cur.nick || cur.empId) + '（' + esc(cur.empId) + '）；用另一来源登录将切换账号并切换数据归属。</div>';
    h += '<div style="display:grid;gap:12px;margin-bottom:14px">'
      + '<div class="pf-row" style="gap:10px;align-items:flex-end"><label class="fld" style="flex:1;min-width:240px"><span>OA 系统链接</span>'
      + '<input id="lgOa" type="url" spellcheck="false" autocomplete="off" list="lgOaList" value="' + esc(L.oaUrl || '') + '" placeholder="https://sso.your-company.com（留空用默认）"></label>'
      + '<button class="btn sm" type="button" data-a="detectOa"' + (ST.busyDetect ? ' disabled' : '') + '>' + (ST.busyDetect ? '识别中…' : '从浏览器识别') + '</button></div>'
      + ((L.detected || []).length ? '<datalist id="lgOaList">' + L.detected.map(function (c) {
        return '<option value="' + esc(c.url) + '">' + esc(c.host + (c.cookies ? ' · ' + c.cookies + ' 个 cookie' : '') + (c.visits ? ' · 访问 ' + c.visits + ' 次' : '')) + '</option>';
      }).join('') + '</datalist>' : '')
      + '<div class="pf-note" style="margin-top:-6px">' + esc(L.detectNote || '点「从浏览器识别」：按本机历史与 Cookie 域名自动填入，不用手抄链接。')
      + (L.detectPerms ? '<br/><a class="btn sm" style="margin-top:6px;display:inline-block" href="x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" target="_blank" rel="noopener">打开「完全磁盘访问权限」设置</a> 打开 python3.12 后回来点「从浏览器识别」' : '')
      + '</div>'
      + '<div class="pf-row" style="gap:10px"><label class="fld" style="min-width:200px"><span>身份类型</span><select id="lgProvider">' + providerOpts(L.provider) + '</select>'
      + '<small>通用客户选「通用 SSO」，不再依赖阿里预设</small></label>'
      + '<label class="fld" style="flex:1;min-width:220px"><span>身份接口 · 可选</span><input id="lgIdentityUrl" type="url" spellcheck="false" autocomplete="off" value="' + esc(L.identityUrl || '') + '" placeholder="https://sso.example.com/api/me">'
      + '<small>返回含工号 / 姓名的 JSON；留空直接请求登录入口本身</small></label></div>'
      + '<label class="fld"><span>头像模板 · 可选</span><input id="lgAvatar" type="url" spellcheck="false" autocomplete="off" value="' + esc(L.avatarTemplate || '') + '" placeholder="https://portal.example.com/avatar/{id}">'
      + '<small>必须含 {id}；留空按身份来源使用内置预设</small></label>'
      + '<div class="pf-row" style="gap:10px"><label class="fld" style="flex:1;min-width:200px"><span>OA 名称 · 可选</span><input id="lgOaName" type="text" maxlength="60" value="' + esc(L.oaName || '') + '" placeholder="如：公司门户 / 目标系统"></label>'
      + '<label class="fld" style="flex:1;min-width:200px"><span>Cookie 域名后缀 · 可选</span><input id="lgDomains" type="text" spellcheck="false" value="' + esc(L.domains || '') + '" placeholder="留空按 OA 链接推导，逗号分隔"></label></div>'
      + '<div class="pf-row" style="gap:10px"><label class="fld" style="flex:1;min-width:160px"><span>工号 / 标识 · 自动识别失败时必填</span><input id="lgEmp" type="text" maxlength="32" value="' + esc(L.empId || '') + '" placeholder="如 123456"></label>'
      + '<label class="fld" style="flex:1;min-width:140px"><span>显示名 · 可选</span><input id="lgNick" type="text" maxlength="40" value="' + esc(L.nick || '') + '" placeholder="花名 / 姓名"></label></div>'
      + '</div>';
    h += '<div class="seg" role="tablist" aria-label="Cookie 来源">' + MODES.map(function (x) {
      return '<button type="button" role="tab" aria-selected="' + (x.m === L.mode) + '" class="' + (x.m === L.mode ? 'on' : '') + '" data-lm="' + x.m + '">' + esc(x.t) + '</button>';
    }).join('') + '</div><p class="pf-note" style="margin:8px 0 14px">' + esc(modeD.d) + '</p><div style="display:grid;gap:12px">';
    if (L.mode === 'cdp') {
      const cd = ST.cdp || {};
      h += '<div class="pf-row" style="gap:10px;align-items:center">'
        + '<button class="btn sm" type="button" data-a="openCdp"' + (ST.busyCdp ? ' disabled' : '') + '>' + (ST.busyCdp ? '启动中…' : '打开工作台浏览器') + '</button>'
        + '<span class="pf-note" style="margin:0">' + (cd.on
          ? '已在运行（调试端口 ' + esc(String(cd.port || '')) + '）：在窗口里登录 OA 后点「登录」'
          : '尚未运行：打开后在新窗口登录 OA，Cookie 只在内存里读取') + '</span></div>';
    }
    if (L.mode !== 'manual' && L.mode !== 'cdp') {
      h += '<div class="pf-row" style="gap:10px"><label class="fld" style="min-width:180px"><span>浏览器</span><select id="lgBrowser">' + browserOpts(L.browser) + '</select></label>'
        + '<label class="fld" style="flex:1;min-width:220px"><span>浏览器 profile</span><select id="lgProfile">' + chromeOpts(L.chromeProfile) + '</select>'
        + '<small>该 profile 需已登录过上方 OA 链接</small></label></div>';
    }
    if (L.mode === 'manual' || L.mode === 'auto') {
      h += '<label class="fld"><span>OA 会话 Cookie' + (L.mode === 'auto' ? ' · 可选' : '') + '</span>'
        + '<textarea id="lgCookie" spellcheck="false" autocomplete="off" placeholder="DevTools → Network → 任一 OA 请求 → 复制 Request Headers 里的 Cookie（同一 OA 只需一份）"></textarea>'
        + '<div id="lgNames">' + namesHtml({ names: [], err: '' }) + '</div></label>';
    }
    h += '<div class="pf-row"><button class="btn primary" type="button" data-a="login"' + (ST.busy ? ' disabled' : '') + '>' + (ST.busy === 'login' ? '校验中…' : '登录') + '</button>'
      + (cur && ST.status && ST.status.user ? '<a class="btn" href="profile.html">返回个人中心</a>' : '') + '</div></div>';
    if (L.ok) {
      h += '<div class="login-ok">' + S.avatarHtml(L.ok, 48) + '<div><b style="font-size:var(--fs-h)">' + esc(L.ok.nick || L.ok.empId) + '</b> <span class="pf-badge">' + esc(L.ok.empId) + '</span>'
        + '<div class="pf-note">登录成功' + (L.okSwap ? ' · ' + esc(L.okSwap) : '') + ' · 1 秒后返回</div></div></div>';
    }
    if (L.err) {
      h += '<div class="login-err">' + esc(L.err) + (L.renew ? '<br/><a href="' + esc(S.safeUrl(L.renew)) + '" target="_blank" rel="noopener" style="color:#b91c1c;font-weight:700;text-decoration:underline">打开 OA 续期 ↗</a>（在所选浏览器 profile 打开后重试）' : '') + '</div>';
    }
    return h + '</div>';
  }
  function swapText(sw) {
    if (!sw) return '';
    if (sw.action === 'claim') return '认领当前工作区';
    if (sw.action === 'same') return '工作区已属于你';
    if (sw.action === 'swap') return '工作区已切换（' + (sw.hasArchive ? '恢复归档 ' + sw.restored + ' 个文件' : '无归档，铺占位 ' + sw.placeholder + ' 个') + '）';
    if (sw.action === 'error') return '工作区切换失败：' + (sw.note || '');
    return '';
  }
  /* 从浏览器识别 OA 链接（桥 /auth/detect）：识别结果只含 host / 计数，不含 Cookie 值 */
  function detectOa() {
    if (ST.busyDetect) return Promise.resolve(null);
    ST.busyDetect = true;
    ST.lg.detectNote = '正在从本机浏览器历史与 Cookie 域名识别…';
    render();
    return S.bridge.get('/auth/detect', 30000).then(function (j) {
      ST.busyDetect = false;
      if (j && j.offline) {
        ST.lg.detected = [];
        ST.lg.detectPerms = false;
        ST.lg.detectNote = '本地服务未运行，暂时无法从浏览器识别；可手动填写 OA 链接或粘贴 Cookie';
        render();
        return null;
      }
      const list = (j && j.candidates) || [];
      ST.lg.detected = list;
      ST.lg.detectPerms = !list.length && !!(j && j.perms);
      if (!list.length) {
        ST.lg.detectNote = (j && j.note) || '未从浏览器找到 OA 候选，请手动填写或粘贴 Cookie';
        render();
        return null;
      }
      const top = list[0];
      const cur = ((document.getElementById('lgOa') || {}).value || '').trim();
      const filled = !cur && top.score >= 55;
      const viaCdp = top.via === 'cdp';
      if (viaCdp) ST.lg.mode = 'cdp';
      if (filled) {
        ST.lg.oaUrl = top.url;
        ST.lg.oaName = ST.lg.oaName || top.host;
        if (top.browser) ST.lg.browser = top.browser;
        if (top.profile) ST.lg.chromeProfile = top.profile;
        ST.lg.detectNote = '已识别 ' + list.length + ' 个候选，填入最可能的：' + top.host
          + (viaCdp ? '（来自工作台浏览器，已切到该来源）' : '（可下拉更换）');
      } else {
        ST.lg.detectNote = '已识别 ' + list.length + ' 个候选，可从输入框下拉选择：' + top.host + (viaCdp ? '（来自工作台浏览器）' : '');
      }
      const need = top.browser && top.browser !== ((ST.chrome && ST.chrome.browser) || '');
      return (need ? loadChrome(top.browser) : Promise.resolve()).then(function () { render(); return top; });
    }).catch(function () {
      ST.busyDetect = false;
      ST.lg.detectNote = '浏览器识别失败：本地服务未运行或读取被系统权限拦截，可手动填写';
      render();
      return null;
    });
  }
  /* 拉起工作台专用浏览器（桥 /browser/open）：独立数据目录 + 调试端口，登录一次即可自动取会话 */
  function openCdp() {
    if (ST.busyCdp) return;
    const cur = ((document.getElementById('lgOa') || {}).value || '').trim();
    ST.busyCdp = true; ST.lg.err = '';
    render();
    S.bridge.post('/browser/open', { url: cur || ST.lg.oaUrl || '' }, 25000).then(function (j) {
      ST.busyCdp = false;
      if (j && j.offline) { ST.lg.err = '本地服务未运行，请稍后重试'; render(); return; }
      if (!j || !j.ok) { ST.lg.err = '打开工作台浏览器失败：' + noteOf(j); render(); return; }
      ST.cdp = { on: true, port: j.port };
      ST.lg.mode = 'cdp';
      ST.lg.detectNote = j.note || '已打开工作台浏览器';
      render();
    }).catch(function () {
      ST.busyCdp = false;
      ST.lg.err = '打开工作台浏览器失败：本地服务未运行';
      render();
    });
  }
  /* 未登录且未配置 OA 时自动试一次：识别 + 用浏览器登录态直接登录（每个标签会话只试一次） */
  function autoDetectLogin() {
    if (!ST.on || (ST.status && ST.status.user) || ST.lg.oaUrl || ST.lg.mode === 'manual') return Promise.resolve();
    try { if (sessionStorage.getItem('sa.oaAutoTried')) return Promise.resolve(); sessionStorage.setItem('sa.oaAutoTried', '1'); } catch (e) { /* 隐私模式忽略 */ }
    return detectOa().then(function (top) {
      if (!top || top.score < 55 || top.cookies < 3) return;
      render();
      doLogin();
    });
  }
  function doLogin() {
    const L = ST.lg;
    const val = function (id) { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
    const sel = document.getElementById('lgProfile'), bs = document.getElementById('lgBrowser'), ta = document.getElementById('lgCookie');
    const body = {
      mode: L.mode, oaUrl: val('lgOa'), oaName: val('lgOaName'), domains: val('lgDomains'),
      provider: val('lgProvider') || 'auto', identityUrl: val('lgIdentityUrl'), avatarTemplate: val('lgAvatar'),
      empId: val('lgEmp'), nick: val('lgNick')
    };
    L.oaUrl = body.oaUrl; L.oaName = body.oaName; L.domains = body.domains;
    L.provider = body.provider; L.identityUrl = body.identityUrl; L.avatarTemplate = body.avatarTemplate;
    L.empId = body.empId; L.nick = body.nick;
    if (bs) body.browser = L.browser = bs.value;
    if (sel) body.chromeProfile = L.chromeProfile = sel.value;
    if (ta && ta.value.trim()) {
      const r = parseNames(ta.value);
      if (r.err) { L.err = r.err; render(); return; }
      body.cookie = ta.value;
    } else if (L.mode === 'manual') { L.err = '手工模式需粘贴 OA 登录后的会话 Cookie'; render(); return; }
    L.err = ''; L.renew = ''; L.ok = null;
    ST.busy = 'login'; render();
    S.bridge.post('/auth/login', body, 120000).then(function (j) {
      ST.busy = '';
      if (!j || !j.ok || !j.user) {
        const why = noteOf(j);
        L.err = j && j.offline
          ? '本地服务未运行，请稍后重试' + (/^(本地服务未运行|本地桥未运行)/.test(why) ? '' : '（' + why + '）')
          : '登录失败：' + why;
        L.renew = j && j.renew; render(); return;
      }
      S.setUser(Object.assign({}, j.user, { source: j.source }));
      S.setSessionState(j.sessionState);
      L.ok = j.user; L.okSwap = swapText(j.swap);
      render();
      let back = '';
      try { back = sessionStorage.getItem('sa.loginFrom') || ''; sessionStorage.removeItem('sa.loginFrom'); } catch (e) { /* 忽略 */ }
      setTimeout(function () {
        if (back && /^[a-z]+\.html$/.test(back) && back !== 'profile.html') location.href = S.safeUrl(back);
        else { L.ok = null; history.replaceState(null, '', 'profile.html'); load(); }
      }, 1000);
    });
  }

  /* ---------------- 已登录：各分区 ---------------- */
  function heroHtml(u, editable) {
    const src = (ST.prof && ST.prof.source) || u.source;
    const o = ST.owner || S.snapOwner();
    const mis = o && String(o.empId) !== String(u.empId);
    const row = function (k, v) { return v ? '<div><i>' + k + '</i><span>' + v + '</span></div>' : ''; };
    return '<div class="card pf-hero pf-sec" id="info"><div class="pf-l">' + S.avatarHtml(u, 80, editable ? '' : 'off')
      + '<div style="min-width:0"><div class="pf-name"><b>' + esc(u.nick || u.realName || u.empId) + '</b>'
      + (u.realName && u.realName !== u.nick ? '<span>' + esc(u.realName) + '</span>' : '') + '<span class="pf-badge">' + esc(u.empId) + '</span>'
      + (u.isManager ? '<span class="tag purple">主管</span>' : '') + '</div>'
      + '<div class="pf-meta">'
      + row('部门', esc(u.dept || u.deptShort || '') || '<span style="color:var(--ink-4)">— 刷新目标后由人员信息补全</span>')
      + row('职位', esc(u.job || ''))
      + row('邮箱', u.email ? '<a href="mailto:' + esc(u.email) + '">' + esc(u.email) + '</a>' : '')
      + row('BU', esc(u.bu || ''))
      + '</div></div></div>'
      + '<div class="pf-r">'
      + '<div class="kv"><span>登录来源</span><b>' + esc(S.srcLabel(src)) + '</b></div>'
      + '<div class="kv"><span>登录时间</span><b>' + esc(fmtTime(u.loginAt)) + '</b></div>'
      + '<div class="kv"><span>最近校验</span><b>' + esc(u.verifiedAt ? fmtTime(u.verifiedAt) + '（' + ago(u.verifiedAt) + '）' : '—') + '</b></div>'
      + '<div class="kv"><span>数据归属</span><b' + (mis ? ' style="color:#b45309"' : '') + '>' + esc(o ? (o.nick || o.empId) + (mis ? '（非本人）' : '') : '未标记') + '</b></div>'
      + '<div class="pf-acts">' + (editable
        ? '<button class="btn sm" type="button" data-a="verify"' + (ST.busy ? ' disabled' : '') + '>' + (ST.busy === 'verify' ? '校验中…' : '重新校验身份') + '</button>'
          + '<button class="btn sm" type="button" data-a="switch">切换账号</button>'
          + '<button class="btn sm danger" type="button" data-a="logout">退出登录</button>'
        : '<span class="pf-note">本地桥离线：显示缓存身份，操作不可用</span>') + '</div>'
      + '</div></div>';
  }
  function sourceHtml() {
    const src = ST.prof.source;
    return '<div class="sec-h pf-sec" id="source"><h3>Cookie 来源' + S.tipIcon('8 个取数脚本统一经 tools/fetch/sa_cookies.py 按此来源取 Cookie；bridge 以 profile 注入当前用户', 'Cookie 来源说明') + '</h3></div>'
      + '<div class="card pad"><div class="pf-row"><div class="seg" role="tablist" aria-label="Cookie 来源">' + MODES.map(function (x) {
        return '<button type="button" role="tab" aria-selected="' + (x.m === src.mode) + '" class="' + (x.m === src.mode ? 'on' : '') + '" data-sm="' + x.m + '">' + esc(x.t) + '</button>';
      }).join('') + '</div>'
      + '<label class="fld" style="min-width:160px"><span>浏览器</span><select id="srcBrowser"' + (src.mode === 'manual' || src.mode === 'cdp' ? ' disabled' : '') + '>' + browserOpts(src.browser) + '</select></label>'
      + '<label class="fld" style="min-width:280px;flex:1;max-width:460px"><select id="srcProfile"' + (src.mode === 'manual' || src.mode === 'cdp' ? ' disabled' : '') + '>' + chromeOpts(src.chromeProfile) + '</select></label>'
      + '<button class="btn sm primary" type="button" data-a="saveSource">保存来源</button></div>'
      + '<div class="pf-note">' + esc(MODES.filter(function (x) { return x.m === src.mode; })[0].d) + '</div></div>';
  }
  function stateTag(st, lc) {
    if (st === 'ok') return '<span class="tag green">有效</span>';
    if (st === 'bad') return '<span class="tag red">失效</span>';
    if (st === 'set') return '<span class="tag blue">已配置 · 未校验</span>';
    if (st === 'unset') return '<span class="tag tbd">未配置</span>';
    return '<span class="tag">取自浏览器' + (st === 'chrome-ok' || (lc && lc.ok) ? ' · 有效' : ' · 未校验') + '</span>';
  }
  function sessionHtml() {
    const P = ST.prof, s = P.session || {}, lc = s.lastCheck, b = !!ST.busy;
    const chrome = !s.set && P.source.mode !== 'manual';
    const kv = function (k, v, note, title) { return '<div><span>' + k + '</span><b' + (title ? ' title="' + esc(title) + '"' : '') + '>' + v + '</b>' + (note ? '<span class="pf-note"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + note + '</span>' : '') + '</div>'; };
    const oa = (P.platforms || []).filter(function (p) { return p.renew; })[0];
    const srcText = s.set ? (P.source.mode === 'cdp' ? '工作台浏览器（CDP）' : '手工粘贴') : chrome ? (BNAME[P.source.browser] || P.source.browser || '浏览器') + ' · ' + esc(P.source.chromeProfile || 'Default') : '未配置';
    return '<div class="sec-h pf-sec" id="cookies"><h3>OA 会话凭据' + S.tipIcon('一个 OA 的登录态只存一份、只校验一次；域名后缀由登录时填写的 OA 链接推导。值只写不回显，页面只看到前 4 位掩码与条数', 'OA 会话凭据说明') + ' ' + stateTag(s.state, lc) + '</h3>'
      + '<div class="pf-row">'
      + '<button class="btn sm" type="button" data-a="sessTest"' + (b ? ' disabled' : '') + '>' + (ST.busy === 'test' ? '校验中…' : '校验会话') + '</button>'
      + '<button class="btn sm danger" type="button" data-a="sessDel"' + (s.set && !b ? '' : ' disabled') + '>清除</button>'
      + (oa ? '<a class="btn sm" href="' + esc(S.safeUrl(oa.renew || 'https://' + oa.domain + '/')) + '" target="_blank" rel="noopener" title="在浏览器打开 OA 续期登录态">续期 ↗</a>' : '')
      + '<button class="btn sm primary" type="button" data-a="sessEdit">' + (s.set ? '更新 Cookie' : '粘贴 Cookie') + '</button></div></div>'
      + '<div class="card sess-card"><div class="sess-kv">'
      + kv('来源', srcText, s.set ? '' : chrome ? '实时读取浏览器登录态' : '手工模式需粘贴')
      + kv('掩码', s.set ? '<span class="mono">' + esc(s.masked) + '</span>' : '—', s.set ? s.count + ' 个 cookie' : '')
      + kv('生效范围', esc((s.domains || []).map(function (d) { return '*.' + d; }).join(' / ') || '—'), '该 OA 及其子域')
      + kv('更新时间', esc(s.updatedAt ? fmtTime(s.updatedAt) : '—'), s.updatedAt ? esc(ago(s.updatedAt)) : '')
      + kv('最近校验', lc ? '<span style="color:' + (lc.ok ? 'var(--green)' : '#e11d48') + '">●</span> ' + esc(ago(lc.at)) : '<span style="color:var(--ink-4)">未校验</span>', esc(lc && lc.note || ''), lc && lc.note)
      + '</div><div class="sess-plats"><span>覆盖平台：</span>' + (P.platforms || []).map(function (p) {
        return '<a href="' + esc(S.safeUrl(p.renew || 'https://' + p.domain + '/')) + '" target="_blank" rel="noopener" title="' + esc(p.domain + (p.usedBy && p.usedBy.length ? ' · 用于 ' + p.usedBy.join(' / ') : '') + ' · 点击在浏览器打开') + '">' + esc(p.name) + '<i>' + esc(p.domain) + '</i></a>';
      }).join('') + '</div></div>';
  }
  function groupInfo(G) {
    const o = window[G.glob];
    const at = G.ms ? null : (o && G.at(o));
    const ms = G.ms ? G.ms() : null;
    const owner = (o && o._owner) || (G.glob === '__CUST_OWNER__' ? window.__CUST_OWNER__ : null);
    return { at: at, ms: ms, owner: owner, has: !!(at || ms) };
  }
  /* 「我的数据」「本机授权」两个 tab 已收敛：逐组刷新动作在数据源页「刷新组」，本机 CLI 登录态明细在系统健康页；
   * groupInfo 仅供顶栏新鲜度徽标（setFresh）取各快照时间与归属 */
  function prefsHtml() {
    const pf = ST.prof.prefs || {};
    /* 落地页只列业务域 Tab；系统域（含本页）不进落地页选项 */
    const pages = S.PAGES.filter(function (p) { return p.tab !== false && p.grp !== 'system' && S.pageVisible(p.id); });
    return '<div class="sec-h pf-sec" id="prefs"><h3>偏好' + S.tipIcon('只放非敏感项，存在 profile.json 的 prefs 字段', '偏好说明') + '</h3></div>'
      + '<div class="card pad"><div class="pf-row" style="align-items:flex-end">'
      + '<label class="fld" style="min-width:200px"><span>默认落地页</span><select id="pfLanding"><option value="">驾驶舱（默认）</option>' + pages.filter(function (p) { return p.id !== 'index'; }).map(function (p) {
        return '<option value="' + p.id + '"' + (pf.landing === p.id ? ' selected' : '') + '>' + esc(p.t) + '</option>';
      }).join('') + '</select></label>'
      + '<label class="fld" style="min-width:220px"><span>目标周期名</span><input id="pfPeriod" maxlength="40" placeholder="如 FY27 S2" value="' + esc(pf.okrPeriod || '') + '"/></label>'
      + '<button class="btn sm primary" type="button" data-a="savePrefs">保存偏好</button></div>'
      + '<div class="pf-note">默认落地页：每个浏览器会话首次打开驾驶舱时跳转到所选页面。</div>'
      + cockpitPrefsHtml(pf.cockpit || {}) + '</div>';
  }
  /* 驾驶舱阈值：留空 = 默认值；范围由 cockpit-model LIMITS 约束，桥侧同一份 sanitize 再校验 */
  function cockpitPrefsHtml(cur) {
    const M = window.OW_COCKPIT;
    return '<div class="pf-note" style="margin-top:14px;font-weight:700;color:var(--ink-2)">驾驶舱阈值（留空用默认值）</div>'
      + '<div class="pf-row" style="align-items:flex-end;margin-top:6px">' + Object.keys(M.DEFAULTS).map(function (k) {
        const lim = M.LIMITS[k];
        return '<label class="fld" style="width:150px"><span>' + esc(M.LABELS[k]) + '</span><input type="number" data-ck-th="' + k + '" min="' + lim[0] + '" max="' + lim[1]
          + '" placeholder="' + M.DEFAULTS[k] + '" value="' + (cur[k] != null ? esc(String(cur[k])) : '') + '"/></label>';
      }).join('') + '</div>';
  }
  function cockpitPrefsValue() {
    const o = {};
    document.querySelectorAll('[data-ck-th]').forEach(function (n) { if (n.value !== '') o[n.dataset.ckTh] = n.value; });
    return window.OW_COCKPIT.sanitize(o);
  }

  /* ---------------- 人设与上下文（#persona Tab：QoderWake 人设能力 + AI 个人上下文源） ---------------- */
  function psItemHtml(f) {
    return '<div class="ps-item' + (ST.psEdit && ST.psEdit.id === f.id ? ' on' : '') + '"><div class="ps-l"><b>' + esc(f.file) + '</b>'
      + '<div class="pf-note">' + esc(f.d) + '</div></div><div class="ps-r">'
      + (f.exists ? '<span class="tag green">已配置</span><span class="pf-note">' + f.chars + ' 字</span>' : '<span class="tag tbd">未配置</span>')
      + '<button class="btn sm" type="button" data-ps="view" data-id="' + f.id + '">查看</button>'
      + '<button class="btn sm primary" type="button" data-ps="edit" data-id="' + f.id + '">编辑</button></div></div>';
  }
  function psEditorHtml() {
    const E = ST.psEdit;
    if (!E) return '';
    const ro = E.mode === 'view';
    return '<div class="ps-ed"><div class="pf-row"><b>' + esc(E.file) + '</b><span class="pf-note">' + (ro ? '查看' : '编辑') + '</span><span style="flex:1"></span>'
      + (ro ? '<button class="btn sm" type="button" data-ps="toedit">转编辑</button>' : '')
      + '<button class="btn sm" type="button" data-ps="close">关闭</button></div>'
      + (ro ? '<pre class="ps-pre">' + esc(E.text || '（空文件，点右上「转编辑」开始写）') + '</pre>'
        : '<textarea id="psText" spellcheck="false" style="min-height:260px">' + esc(E.text) + '</textarea>'
        + '<div class="pf-row"><button class="btn sm primary" type="button" data-ps="save"' + (ST.busy ? ' disabled' : '') + '>' + (ST.busy === 'psave' ? '保存中…' : '保存') + '</button>'
        + (E.err ? '<small style="color:#e11d48">' + esc(E.err) + '</small>' : '')
        + '<span style="flex:1"></span><span class="pf-note">' + (E.text || '').length + ' / 20000</span></div>')
      + '</div>';
  }
  function ctxRowHtml(key, title, detail, on) {
    return '<label class="ps-ctx-row"><input type="checkbox" data-ctx="' + key + '"' + (on ? ' checked' : '') + '/><div><b>' + esc(title) + '</b><div class="pf-note">' + esc(detail) + '</div></div></label>';
  }
  function personaHtml() {
    const P = ST.ps;
    let h = '<div class="sec-h pf-sec" id="persona"><h3>人设（QoderWake 人设能力）' + S.tipIcon('三文件与 QoderWake Console 人设能力同源：identity=职责与边界、persona=人格与沟通、bible=执行与审批规则。存 ~/.open-workbench/persona/（0600），永不入仓库；AI 调用时按开关作为可信背景注入。', '人设说明') + '</h3></div>';
    if (!P) return h + '<div class="card pad"><div class="pf-note">本地桥离线：人设与上下文源需本地服务，当前不可读写。</div></div>';
    const c = P.cfg || {}, mem = P.memory || { dirs: [], total: 0 }, kb = P.kb || { sources: [], note: '' };
    h += '<div class="card pad"><div class="ps-list">' + (P.persona || []).map(psItemHtml).join('') + '</div>' + psEditorHtml()
      + '<div class="pf-note" style="margin-top:10px">未配置即显示「未配置」，AI 侧自动跳过该层；建议与 QoderWake Console 的人设保持同一口径。</div></div>';
    h += '<div class="sec-h"><h3>AI 个人上下文源' + S.tipIcon('AI 能力（建议回复 / 知识库总结 / 目标建议 / 群概要 / 周期总结 / 待办标题）调用时动态叠以下层为可信背景，让输出不脱离个人语境；开关与上限保存即生效。', '个人上下文说明') + '</h3></div>'
      + '<div class="card pad"><div class="ps-ctx">'
      + ctxRowHtml('persona', '人设三文件', (P.persona || []).filter(function (f) { return f.exists; }).length + ' / ' + (P.persona || []).length + ' 已配置', c.persona !== false)
      + ctxRowHtml('memory', 'Qoder 记忆', mem.dirs.map(function (d) { return d.scope + ' ' + d.files + ' 条'; }).join(' · ') || '目录不存在', c.memory !== false)
      + ctxRowHtml('kb', '知识库联邦检索', kb.sources.length ? kb.sources.map(function (s) { return s.name; }).join(' / ') : '无启用源（知识库接入页配置）', c.kb === true)
      + '</div><div class="pf-row" style="align-items:flex-end;margin-top:10px">'
      + '<label class="fld" style="width:120px"><span>记忆命中</span><input type="number" data-ctx-n="maxMemory" min="0" max="10" value="' + (c.maxMemory == null ? 4 : c.maxMemory) + '"/></label>'
      + '<label class="fld" style="width:120px"><span>知识库命中</span><input type="number" data-ctx-n="maxKb" min="0" max="10" value="' + (c.maxKb == null ? 5 : c.maxKb) + '"/></label>'
      + '<label class="fld" style="width:150px"><span>总字符上限</span><input type="number" data-ctx-n="maxChars" min="1000" max="20000" step="500" value="' + (c.maxChars == null ? 6000 : c.maxChars) + '"/></label>'
      + '<button class="btn sm primary" type="button" data-ps="savectx"' + (ST.busy ? ' disabled' : '') + '>保存开关与上限</button></div>'
      + '<div class="pf-note" style="margin-top:6px">' + esc(kb.note || '') + '</div></div>';
    const V = ST.psPrev;
    h += '<div class="sec-h"><h3>上下文预览</h3></div><div class="card pad">'
      + '<div class="pf-row"><input id="psQ" maxlength="200" placeholder="输入示例查询（如客户名 / 近期事项），预览将叠进 AI 的个人上下文" value="' + esc(V ? V.q : '') + '" style="flex:1;min-width:220px"/>'
      + '<button class="btn sm" type="button" data-ps="prev"' + (ST.busy ? ' disabled' : '') + '>' + (ST.busy === 'pprev' ? '生成中…' : '生成预览') + '</button></div>'
      + (V ? '<div class="pf-note" style="margin-top:8px">' + V.chars + ' 字 · ' + V.ms + 'ms · 命中：' + (V.sources.length ? esc(V.sources.map(function (s) { return s.layer + ' · ' + s.title; }).join(' / ')) : '无（层全关或无关键词命中）') + '</div>'
        + '<pre class="ps-pre">' + esc(V.text || '（空上下文）') + '</pre>'
        : '<div class="pf-note" style="margin-top:6px">预览与 AI 实际注入走同一套组装逻辑（scripts/lib/persona.js）。</div>')
      + '</div>';
    return h;
  }
  function reloadPersona(keepEdit) {
    return S.bridge.get('/persona', 8000).then(function (j) {
      ST.ps = j && j.ok ? j : null;
      if (!keepEdit) ST.psEdit = null;
      render();
    });
  }
  function psAct(d) {
    if (d.ps === 'view' || d.ps === 'edit') {
      S.bridge.get('/persona/doc?id=' + encodeURIComponent(d.id), 8000).then(function (j) {
        if (!j || !j.ok) { alert('读取失败：' + noteOf(j)); return; }
        ST.psEdit = { id: j.id, file: j.file, mode: d.ps === 'view' ? 'view' : 'edit', text: j.text, err: '' };
        render();
      });
      return;
    }
    if (d.ps === 'toedit') { if (ST.psEdit) ST.psEdit.mode = 'edit'; render(); return; }
    if (d.ps === 'close') { ST.psEdit = null; render(); return; }
    if (d.ps === 'save') {
      const ta = document.getElementById('psText');
      if (!ta || !ST.psEdit) return;
      const id = ST.psEdit.id, text = ta.value;
      ST.busy = 'psave'; render();
      S.bridge.put('/persona/doc', { id: id, text: text }, 10000).then(function (j) {
        ST.busy = '';
        if (!j || !j.ok) {
          /* 保留用户已输入正文，只回显错误 */
          if (ST.psEdit) { ST.psEdit.err = '保存失败：' + noteOf(j); ST.psEdit.text = text; }
          render(); return;
        }
        reloadPersona(false);
      });
      return;
    }
    if (d.ps === 'savectx') {
      const ctx = {};
      document.querySelectorAll('[data-ctx]').forEach(function (n) { ctx[n.dataset.ctx] = n.checked; });
      document.querySelectorAll('[data-ctx-n]').forEach(function (n) { ctx[n.dataset.ctxN] = n.value; });
      ST.busy = 'psave'; render();
      S.bridge.put('/config', { context: ctx }, 10000).then(function (j) {
        ST.busy = '';
        if (!j || !j.ok) { alert('保存失败：' + noteOf(j)); render(); return; }
        reloadPersona(true);
      });
      return;
    }
    if (d.ps === 'prev') {
      const q = document.getElementById('psQ');
      const qs = encodeURIComponent(q ? q.value : '');
      ST.busy = 'pprev'; render();
      S.bridge.get('/persona/preview?q=' + qs, 30000).then(function (j) {
        ST.busy = '';
        ST.psPrev = j && j.ok ? j : null;
        render();
      });
    }
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    const u = S.user();
    const wantLogin = location.hash === '#login';
    let h = '';
    if (!ST.on) {
      h += offlineNote(u ? '下面是上次登录的缓存身份与本机数据（只读）。' : '登录、凭据管理和数据更新都需要本地服务。');
      if (u) h += tabbedHtml([
        { id: 'account', t: '账号', html: heroHtml(u, false) }
      ]);
      root.innerHTML = h; afterRender(); return;
    }
    const logged = !!(ST.status && ST.status.user && ST.prof);
    if (!logged || wantLogin) {
      root.innerHTML = loginHtml(); afterRender(); return;
    }
    const owner = ST.owner;
    if (owner && String(owner.empId) !== String(u.empId)) {
      const rfrOn = !S.atom || S.atom.enabled('refresh-group');
      h += '<div class="own-bar">工作区数据属于 ' + esc(owner.nick || owner.empId) + '（' + esc(owner.empId) + '），不是你的数据。'
        + '<button class="btn sm" type="button" data-refresh=""' + (rfrOn ? '' : ' disabled title="刷新组动作能力已关闭（系统设置 · 能力与页面）"') + '>用我的身份全部更新</button></div>';
    }
    h += tabbedHtml([
      { id: 'account', t: '账号', html: heroHtml(u, true) + sourceHtml() },
      { id: 'persona', t: '人设与上下文', html: personaHtml() },
      { id: 'cookies', t: 'OA 会话凭据', html: sessionHtml() },
      { id: 'prefs', t: '偏好', html: prefsHtml() }
    ]);
    /* 归属不符一键全部刷新后的执行输出（动作本体收敛在数据源页，此处仅保留结果回显） */
    if (ST.out) h += '<div style="margin-top:12px"><div class="pf-note">' + esc(ST.outTag) + '</div><pre class="pf-out">' + esc(ST.out) + '</pre></div>';
    root.innerHTML = h; afterRender();
  }
  function afterRender() {
    /* 顶栏新鲜度徽标：按刷新组给出各快照时间（触发动作在数据源页「刷新组」） */
    S.setFresh(GROUPS.map(function (G) {
      const inf = groupInfo(G);
      return { group: G.g, label: G.t, fetchedMs: inf.ms, fetchedAt: inf.at, hint: G.d + ' · ' + S.fresh.note(G.g) };
    }));
    const ta = document.getElementById('lgCookie');
    if (ta) ta.addEventListener('input', function () { document.getElementById('lgNames').innerHTML = namesHtml(parseNames(ta.value)); });
    const sel = document.getElementById('lgProfile');
    if (sel) sel.addEventListener('change', function () { ST.lg.chromeProfile = sel.value; });
    const bs = document.getElementById('lgBrowser');
    if (bs) bs.addEventListener('change', function () {
      ST.lg.browser = bs.value;
      loadChrome(bs.value).then(function () {
        const list = (ST.chrome && ST.chrome.profiles) || [];
        ST.lg.chromeProfile = (list[0] && list[0].dir) || 'Default';
        render();
      });
    });
    const sm = document.getElementById('srcProfile');
    if (sm) sm.addEventListener('change', function () { ST.prof.source.chromeProfile = sm.value; });
    const sb = document.getElementById('srcBrowser');
    if (sb) sb.addEventListener('change', function () {
      ST.prof.source.browser = sb.value;
      loadChrome(sb.value).then(function () {
        const list = (ST.chrome && ST.chrome.profiles) || [];
        ST.prof.source.chromeProfile = (list[0] && list[0].dir) || 'Default';
        render();
      });
    });
    const t = S.panelTabs('#pfTabs', { persist: 'profile' });
    if (t) TABS = t;
    const hid = location.hash && location.hash !== '#login' ? location.hash.slice(1) : '';
    if (hid && TABS && !afterRender.done) {
      afterRender.done = true;
      if (HASH_TAB[hid]) {
        TABS.set(HASH_TAB[hid]);
        const target = document.getElementById(hid);
        if (target) setTimeout(function () { target.scrollIntoView({ block: 'start' }); }, 30);
      }
    }
  }

  /* ---------------- 加载 ---------------- */
  function loadChrome(browser) {
    const q = browser ? '?browser=' + encodeURIComponent(browser) : '';
    return S.bridge.get('/chrome/profiles' + q, 6000).then(function (ch) {
      if (ch && ch.ok) ST.chrome = ch;
    });
  }
  function load() {
    return S.bridge.ping(true).then(function (on) {
      ST.on = on;
      if (!on) { render(); return; }
      return Promise.all([S.bridge.get('/auth/status', 5000), S.bridge.get('/persona', 8000), S.bridge.get('/browser/status', 4000)]).then(function (rs) {
        const st = rs[0];
        ST.status = st && st.ok ? st : null;
        ST.ps = rs[1] && rs[1].ok ? rs[1] : null;
        ST.cdp = rs[2] && rs[2].ok ? rs[2] : null;
        ST.owner = st && st.owner || null;
        if (ST.status && ST.status.login && !ST.lg.oaUrl) {
          ST.lg.oaUrl = ST.status.login.oaUrl || '';
          ST.lg.oaName = ST.status.login.oaName || '';
          ST.lg.domains = (ST.status.login.domains || []).join(', ');
          ST.lg.provider = ST.status.login.provider || 'auto';
          ST.lg.identityUrl = ST.status.login.identityUrl || '';
          ST.lg.avatarTemplate = ST.status.login.avatarTemplate || '';
        }
        const src = (ST.status && ST.status.source) || {};
        if (!ST.lg.browser) ST.lg.browser = src.browser || '';
        if (!ST.lg.chromeProfile) ST.lg.chromeProfile = src.chromeProfile || '';
        return loadChrome(src.browser || '').then(function () {
          const ch = ST.chrome || {};
          if (!ST.lg.browser) ST.lg.browser = ch.browser || 'chrome';
          if (!ST.lg.chromeProfile) ST.lg.chromeProfile = ch.def || 'Default';
          if (ST.status) {
            S.setUser(ST.status.user ? Object.assign({}, ST.status.user, { source: ST.status.source }) : null);
            S.setSessionState(ST.status.sessionState);
          }
          if (!ST.status || !ST.status.user) { ST.prof = null; render(); autoDetectLogin(); return; }
          return loadProfile();
        });
      });
    });
  }
  function loadProfile() {
    return S.bridge.get('/profile', 8000).then(function (p) {
      if (p && p.ok) { ST.prof = p; ST.owner = p.owner || ST.owner; mirrorPrefs(p.prefs); S.setSessionState(p.session && p.session.state); }
      else if (p && p.code === 'no_user') { ST.status = null; ST.prof = null; S.setUser(null); }
      render();
    });
  }
  function mirrorPrefs(prefs) {
    try { localStorage.setItem(S.userKey('sa.prefs'), JSON.stringify(prefs || {})); } catch (e) { /* 忽略 */ }
  }
  function applyView(j) {
    if (j && j.ok && j.session) {
      ST.prof = Object.assign({}, ST.prof, j);
      S.setSessionState(j.session.state);
      if (j.user) S.setUser(Object.assign({}, j.user, { source: j.source }));
    }
  }
  function busyRun(tag, promise, done) {
    ST.busy = tag; render();
    return promise.then(function (j) {
      ST.busy = '';
      if (j && j.offline) { ST.on = false; render(); return; }
      if (done) done(j);
      render();
    });
  }

  /* ---------------- 会话 Cookie 抽屉 ---------------- */
  const DR = { open: false };
  function drawerOpen() {
    const s = ST.prof.session || {};
    const oa = (ST.prof.login && ST.prof.login.oaUrl) || OA_FALLBACK;
    DR.open = true;
    document.getElementById('ckTitle').textContent = s.set ? '更新 OA 会话 Cookie' : '粘贴 OA 会话 Cookie';
    document.getElementById('ckBody').innerHTML =
      '<div class="fld"><span>生效范围</span><div class="mono">' + esc((s.domains || []).map(function (d) { return '*.' + d; }).join(' / ')) + '</div>'
        + (s.set ? '<small>当前：' + esc(s.masked) + '（' + s.count + ' 个 cookie）· 保存即整体覆盖</small>' : '<small>尚未配置手工值' + (ST.prof.source.mode === 'manual' ? '' : '，当前取自浏览器') + '</small>') + '</div>'
      + '<label class="fld"><span>Cookie</span><textarea id="ckValue" spellcheck="false" autocomplete="off" style="min-height:180px" placeholder="DevTools → Network → 任一 ' + esc(oa) + ' 请求 → 复制 Request Headers 里的 Cookie"></textarea><div id="ckNames">' + namesHtml({ names: [], err: '' }) + '</div></label>'
      + '<div class="pf-note">同一 OA 的登录态只存一份，按登录时配置的域名后缀生效。保存后经本地桥写入 ~/.open-workbench/users/&lt;工号&gt;/profile.json（0600），页面不回显明文，并自动校验一次。</div>'
      + '<div id="ckErr"></div>';
    const ta = document.getElementById('ckValue');
    ta.addEventListener('input', function () { document.getElementById('ckNames').innerHTML = namesHtml(parseNames(ta.value)); });
    document.getElementById('ckMask').classList.add('on');
    const dr = document.getElementById('ckDrawer');
    dr.classList.add('on'); dr.setAttribute('aria-hidden', 'false');
    setTimeout(function () { ta.focus(); }, 60);
  }
  function drawerClose() {
    const ta = document.getElementById('ckValue');
    if (ta) ta.value = '';
    document.getElementById('ckBody').innerHTML = '';
    document.getElementById('ckMask').classList.remove('on');
    const dr = document.getElementById('ckDrawer');
    dr.classList.remove('on'); dr.setAttribute('aria-hidden', 'true');
    DR.open = false;
  }
  function drawerSave() {
    const ta = document.getElementById('ckValue');
    const err = function (t) { document.getElementById('ckErr').innerHTML = '<div class="login-err" style="margin:0">' + esc(t) + '</div>'; };
    const r = parseNames(ta.value);
    if (r.err || !r.names.length) return err(r.err || 'Cookie 为空');
    S.bridge.put('/profile/session', { value: ta.value }, 10000).then(function (j) {
      if (!j || !j.ok) return err('保存失败：' + noteOf(j));
      drawerClose();
      loadProfile().then(function () { testSession(); });
    });
  }
  /* 校验 = bridge 用当前来源跑一次 whoami；结果写回 session.lastCheck */
  function testSession(tag) {
    return busyRun(tag || 'test', S.bridge.post('/profile/test', {}, 120000), function (j) {
      if (!j || !j.ok) { alert('校验失败：' + noteOf(j)); return; }
      applyView(j);
      const r = j.result;
      if (r && !r.ok) alert('OA 登录态失效：' + (r.note || '') + '\n在所选浏览器打开 OA 续期，或重新粘贴会话 Cookie。');
    });
  }

  /* ---------------- 事件 ---------------- */
  root.addEventListener('click', async function (e) {
    const t = e.target.closest('button, a');
    if (!t || t.disabled) return;
    const d = t.dataset;
    if (d.lm) { ST.lg.mode = d.lm; ST.lg.err = ''; render(); return; }
    if (d.sm && ST.prof) { ST.prof.source = Object.assign({}, ST.prof.source, { mode: d.sm }); render(); return; }
    if (d.ps) { psAct(d); return; }
    if (d.refresh != null) {
      if (S.atom && !S.atom.enabled('refresh-group')) return;
      const g = d.refresh;
      const G = GROUPS.filter(function (x) { return x.g === g; })[0];
      if (!g) {
        const ok = await OWGlass.confirm({
          title: '重新拉取全部数据？',
          message: '会用你的身份重新拉取全部数据，耗时数分钟，期间其他动作需等待。',
          okText: '开始刷新'
        });
        if (!ok) return;
      }
      busyRun('refresh:' + g, S.atom.refreshGroup(g), function (j) {
        ST.outTag = (g ? (G ? G.t : g) : '全部') + ' · ' + (j && j.ok ? '刷新完成，2 秒后重新加载页面' : '刷新失败：' + noteOf(j));
        ST.out = (j && j.output) || '';
        if (j && j.ok) setTimeout(function () { location.reload(); }, 2000);
      });
      return;
    }
    switch (d.a) {
      case 'reping': load(); break;
      case 'login': doLogin(); break;
      case 'detectOa': detectOa(); break;
      case 'openCdp': openCdp(); break;
      case 'verify': testSession('verify'); break;
      case 'sessTest': testSession(); break;
      case 'sessEdit': drawerOpen(); break;
      case 'sessDel': {
        const ok = await OWGlass.confirm({
          title: '清除 OA 会话 Cookie？',
          message: '清除本机保存的 OA 会话 Cookie。' + (ST.prof.source.mode === 'manual' ? '手工模式下清除后将无法取数。' : '清除后回落到浏览器登录态。'),
          okText: '清除',
          tone: 'danger'
        });
        if (!ok) return;
        S.bridge.del('/profile/session', {}, 10000).then(function (j) { if (!j || !j.ok) alert('清除失败：' + noteOf(j)); else applyView(j); render(); });
        break;
      }
      case 'switch':
      case 'logout': {
        const u = S.user();
        const isSwitch = d.a === 'switch';
        const ok = await OWGlass.confirm({
          title: isSwitch ? '切换账号' : '退出登录',
          message: isSwitch
            ? '先退出 ' + (u.nick || u.empId) + '，再用另一个浏览器 profile / OA 链接或另一组 Cookie 登录。'
            : '退出登录 ' + (u.nick || u.empId) + '（' + u.empId + '）？本地 profile 默认保留，再次登录可复用。',
          okText: isSwitch ? '退出并切换' : '退出登录',
          tone: 'danger'
        });
        if (!ok) return;
        const hasManual = !!(ST.prof && ST.prof.session && ST.prof.session.set);
        const purge = !isSwitch && hasManual && await OWGlass.confirm({
          title: '同时清除 OA 会话 Cookie？',
          message: '身份与数据归档保留，仅清除本机保存的 OA 登录态。',
          okText: '清除会话',
          cancelText: '保留',
          tone: 'danger'
        });
        S.bridge.post('/auth/logout', { purge: purge }, 10000).then(function (j) {
          if (!j || !j.ok) { alert('退出失败：' + noteOf(j)); return; }
          S.setUser(null); S.setSessionState('');
          ST.status = null; ST.prof = null; ST.lg.ok = null;
          history.replaceState(null, '', 'profile.html#login');
          render();
        });
        break;
      }
      case 'saveSource': {
        const src = ST.prof.source;
        const sel = document.getElementById('srcProfile');
        const bs = document.getElementById('srcBrowser');
        S.bridge.put('/profile/source', { mode: src.mode, browser: bs ? bs.value : src.browser, chromeProfile: sel ? sel.value : src.chromeProfile }, 10000).then(function (j) {
          if (!j || !j.ok) { alert('保存失败：' + noteOf(j)); return; }
          applyView(j); render();
        });
        break;
      }
      case 'savePrefs':
        S.bridge.put('/profile/prefs', { landing: document.getElementById('pfLanding').value, okrPeriod: document.getElementById('pfPeriod').value, cockpit: cockpitPrefsValue() }, 10000).then(function (j) {
          if (!j || !j.ok) { alert('保存失败：' + noteOf(j)); return; }
          ST.prof.prefs = j.prefs; mirrorPrefs(j.prefs); render();
        });
        break;
      default: break;
    }
  });
  document.getElementById('ckDrawer').addEventListener('click', function (e) {
    const b = e.target.closest('[data-ck]');
    if (!b) return;
    if (b.dataset.ck === 'close') drawerClose(); else if (b.dataset.ck === 'save') drawerSave();
  });
  document.getElementById('ckMask').addEventListener('click', drawerClose);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && DR.open) drawerClose(); });
  window.addEventListener('hashchange', function () { afterRender.done = false; render(); });

  S.boot(load);
})();
