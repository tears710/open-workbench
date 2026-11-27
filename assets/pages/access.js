/* ============================================================
 * 访问与设备 access.html
 * 数据：serve.js 的 GET /access/me · /access/devices · /access/sync
 *       POST /access/devices/:id/{write,trust,kick,name} · /access/password · /logout
 * 权限：所有修改接口要求 X-SA-Access 头；设备修改还需当前设备已获写权限。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  const esc = S.esc;
  const root = document.getElementById('accRoot');
  const ST = { me: null, devices: null, sync: null, busy: '', msg: null };
  const REMOTE_KEY = 'sa.access.remote';

  function savedRemote() {
    try { return localStorage.getItem(REMOTE_KEY) || ''; } catch (e) { return ''; }
  }
  function remoteTarget(raw) {
    const s = String(raw || '').trim();
    if (!s) throw new Error('请填写 MacMini 访问地址');
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http / https 地址');
    return new URL('/access.html', u.origin).toString();
  }
  function localHtml() {
    const saved = savedRemote();
    return '<div class="card pad st-sec"><h3>连接 MacMini</h3>'
      + '<div class="sub">本机页面不复制设备 API。填写 MacMini 的 serve 地址后，会跳转到远端「访问与设备」页完成登录和设备管理。</div>'
      + '<div class="st-row"><div><b>远端服务地址</b><div class="rs">示例：<span class="mono">http://macmini.local:8780</span></div></div>'
      + '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'
      + '<input id="accRemote" type="url" value="' + esc(saved) + '" placeholder="http://macmini:8780" aria-label="MacMini 服务地址" style="min-width:280px;flex:1"/>'
      + '<button class="btn primary sm" type="button" data-acc="remote-open">打开设备管理</button>'
      + '</div><span></span></div>'
      + '<div class="pf-note" style="margin-top:10px">地址只保存在本机浏览器。局域网直接访问默认只读；需要写权限时先在 MacMini 本机或 SSH 隧道中登录。</div>'
      + '<div class="pf-row" style="margin-top:8px">' + (ST.msg ? '<span class="pf-note" style="color:#e11d48">' + esc(ST.msg.t) + '</span>' : '') + '</div>'
      + '</div>';
  }
  function openRemote() {
    const input = document.getElementById('accRemote');
    let target;
    try { target = remoteTarget(input ? input.value : ''); } catch (e) {
      ST.msg = { ok: false, t: e.message };
      renderLocal();
      return;
    }
    try { localStorage.setItem(REMOTE_KEY, input.value.trim()); } catch (e) { /* 忽略 */ }
    location.href = S.safeUrl(target);
  }
  function renderLocal() {
    root.innerHTML = localHtml();
    const input = document.getElementById('accRemote');
    if (input) input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); openRemote(); } });
  }

  function fmt(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts).slice(0, 16).replace('T', ' ');
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function tag(text, cls) { return '<span class="tag' + (cls ? ' ' + cls : '') + '">' + esc(text) + '</span>'; }
  function msgHtml() {
    if (!ST.msg) return '';
    return '<span class="pf-note" style="color:' + (ST.msg.ok ? 'var(--green)' : '#e11d48') + '">' + esc(ST.msg.t) + '</span>';
  }
  function api(path, body) {
    const opt = { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: {} };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.headers['X-SA-Access'] = '1';
      opt.body = JSON.stringify(body);
    }
    return fetch('/access' + path, opt)
      .then(function (r) {
        return r.json().catch(function () { return { ok: false, note: 'HTTP ' + r.status }; })
          .then(function (j) { j._status = r.status; return j; });
      })
      .catch(function (e) { return { ok: false, note: '访问服务不可达：' + (e && e.message || e) }; });
  }
  function goLogin() {
    location.replace('/login?next=' + encodeURIComponent('/access.html'));
  }
  function request(path, body) {
    return api(path, body).then(function (j) {
      if (j && j._status === 401) { goLogin(); return null; }
      return j;
    });
  }
  function reload(keepMsg) {
    const old = keepMsg ? ST.msg : null;
    return load().then(function () { if (old) { ST.msg = old; render(); } });
  }

  function load() {
    return Promise.all([request('/me'), request('/devices'), request('/sync')]).then(function (r) {
      if (!r[0] || !r[1]) return;
      ST.me = r[0] && r[0].ok ? r[0] : null;
      ST.devices = r[1] && r[1].ok ? r[1] : null;
      ST.sync = r[2] && r[2].ok ? r[2] : null;
      if (!ST.me || !ST.devices) {
        ST.msg = { ok: false, t: (r[0] && r[0].note) || (r[1] && r[1].note) || '读取访问状态失败' };
      }
      render();
    });
  }

  function summaryHtml() {
    const d = (ST.me && ST.me.device) || {};
    const msgs = ST.me && ST.me.user ? '访问账号 ' + ST.me.user : '访问状态未知';
    const ua = String(d.userAgent || '—');
    return '<div class="card pad st-sec"><h3>当前访问</h3>'
      + '<div class="sub">' + esc(msgs) + ' · 会话 ' + esc(ST.me && ST.me.user ? '已登录' : '未识别') + '</div>'
      + '<div class="st-row"><div title="' + esc(ua) + '"><b>' + esc(d.name || '本设备') + '</b><div class="rs mono">' + esc(d.id || '') + ' · ' + esc(d.lastIp || '') + '</div></div>'
      + '<div>' + (d.write ? tag('可写', 'green') : tag('只读', 'amber')) + (d.trusted ? ' ' + tag('可信设备', 'blue') : '') + '</div><span></span></div>'
      + '<div class="st-row"><div><b>最近活动</b><div class="rs">' + esc(fmt(d.lastSeenAt)) + '</div></div><span></span><span></span></div>'
      + (d.write ? '' : '<div class="pf-note" style="margin-top:10px">当前设备只读：可以正常浏览和读取数据，写操作与本页的设备管理需在 MacMini 本机或已有写权限的设备完成。</div>')
      + '</div>';
  }

  function deviceRows() {
    const list = (ST.devices && ST.devices.devices) || [];
    const can = !!(ST.devices && ST.devices.canManage);
    return list.map(function (d) {
      const ops = [];
      if (can) {
        ops.push('<button class="btn sm" type="button" data-acc="name" data-id="' + esc(d.id) + '">重命名</button>');
        ops.push('<button class="btn sm" type="button" data-acc="write" data-id="' + esc(d.id) + '">' + (d.write ? '收回写权限' : '授予写权限') + '</button>');
        ops.push('<button class="btn sm" type="button" data-acc="trust" data-id="' + esc(d.id) + '">' + (d.trusted ? '取消免密' : '信任 ' + (ST.me.trustDays || 30) + ' 天') + '</button>');
        ops.push('<button class="btn sm danger" type="button" data-acc="kick" data-id="' + esc(d.id) + '">' + (d.current ? '注销本机' : '注销设备') + '</button>');
      }
      return '<tr><td><b>' + esc(d.name) + '</b>'
        + '<div class="mono" style="font-size:var(--fs-meta);color:var(--ink-4);word-break:break-all">' + esc(d.id) + '</div></td>'
        + '<td>' + (d.current ? tag('当前设备', 'blue') : d.active ? tag('在线 ' + d.active, 'green') : tag('离线')) + '</td>'
        + '<td>' + (d.write ? tag('可写', 'green') : tag('只读')) + ' ' + (d.trusted ? tag('免密至 ' + fmt(d.trustedUntil), 'blue') : tag('需口令')) + '</td>'
        + '<td>' + esc(fmt(d.lastSeenAt)) + '<div class="rs mono">' + esc(d.lastIp || '—') + '</div></td>'
        + '<td style="text-align:right;white-space:nowrap">' + (ops.length ? ops.join(' ') : '<span class="rs">只读设备不可管理</span>') + '</td></tr>';
    }).join('');
  }

  function devicesHtml() {
    const can = !!(ST.devices && ST.devices.canManage);
    const rows = deviceRows();
    return '<div class="card pad st-sec"><h3>受信设备 ' + (can ? '' : tag('只读设备')) + '</h3>'
      + '<div class="sub">同一浏览器保持设备身份；踢下线会清理该设备全部会话与免密信任。设备令牌只以摘要形式落盘。</div>'
      + (rows
        ? '<div class="ctbl-wrap" style="max-height:none"><table class="st-users"><thead><tr><th>设备</th><th>状态</th><th>权限</th><th>最近活动</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<div class="pf-note">尚无设备记录。</div>')
      + '<div class="pf-row" style="margin-top:10px">' + msgHtml() + '</div></div>';
  }

  function syncHtml() {
    const s = ST.sync || {};
    if (!s.configured) {
      return '<div class="card pad st-sec"><h3>两机同步</h3><div class="pf-note">当前主机尚未配置 <span class="mono">~/.open-workbench/sync.json</span>，没有可展示的同步节点。</div></div>';
    }
    const role = s.role === 'macbook' ? 'MacBook' : 'MacMini';
    const peer = s.peerRole === 'macbook' ? 'MacBook' : 'MacMini';
    function man(label, m) {
      if (!m) return '<div class="st-row"><div><b>' + esc(label) + '</b><div class="rs">尚无 manifest</div></div><span></span><span></span></div>';
      return '<div class="st-row"><div><b>' + esc(label) + '</b><div class="rs mono">' + esc(m.digest || '—') + ' · ' + esc(m.files) + ' 个文件</div></div><div class="rs">' + esc(fmt(m.at)) + '</div><span></span></div>';
    }
    return '<div class="card pad st-sec"><h3>两机同步</h3>'
      + '<div class="sub">状态取自最近一次 sync 的 manifest / state，不会在打开本页时触发 SSH 或 OSS。</div>'
      + '<div class="st-row"><div><b>本机角色</b><div class="rs">' + esc(role) + ' · 通道 ' + esc(s.channel || 'auto') + (s.peerHost ? ' · 对端 ' + esc(s.peerHost) : '') + '</div></div><div>' + tag(role, 'blue') + '</div><span></span></div>'
      + man('本机 manifest', s.own)
      + man('对端 manifest', s.peer)
      + '<div class="st-row"><div><b>最近推送</b><div class="rs">' + esc(s.pushed ? fmt(s.pushed.at) + ' · ' + (s.pushed.via || '') + ' · ' + (s.pushed.digest || '') : '尚无记录') + '</div></div>'
      + '<div><b>最近拉取</b><div class="rs">' + esc(s.applied ? fmt(s.applied.pulledAt) + ' · ' + (s.applied.via || '') + ' · ' + (s.applied.digest || '') : '尚无记录') + '</div></div><span></span></div>'
      + '<div class="pf-note" style="margin-top:10px">对端 ' + esc(peer) + ' · 同步结果只反映上次成功写入的 manifest；失败时以 <span class="mono">sync:status</span> 与日志为准。</div>'
      + '</div>';
  }

  function passwordHtml() {
    return '<div class="card pad st-sec"><h3>访问口令</h3>'
      + '<div class="sub">修改后其他设备立即下线；当前设备保留会话，但下次登录需使用新口令。至少 10 位。</div>'
      + '<div class="pf-row" style="flex-wrap:wrap;gap:8px">'
      + '<input id="accCur" type="password" autocomplete="current-password" placeholder="当前口令" aria-label="当前口令" style="min-width:180px;flex:1"/>'
      + '<input id="accNext" type="password" autocomplete="new-password" placeholder="新口令" aria-label="新口令" style="min-width:180px;flex:1"/>'
      + '<input id="accNext2" type="password" autocomplete="new-password" placeholder="再次输入新口令" aria-label="再次输入新口令" style="min-width:180px;flex:1"/>'
      + '<button class="btn primary sm" type="button" data-acc="password"' + (ST.busy ? ' disabled' : '') + '>更新口令</button>'
      + '</div></div>';
  }

  function render() {
    if (!ST.devices) {
      root.innerHTML = '<div class="card pad">' + (ST.msg ? esc(ST.msg.t) : '加载中…') + '</div>';
      return;
    }
    root.innerHTML = summaryHtml() + devicesHtml() + syncHtml() + passwordHtml()
      + '<div class="card pad st-sec"><h3>会话</h3><div class="sub">退出会结束本设备的全部会话并取消免密信任。</div>'
      + '<div class="pf-row"><button class="btn danger sm" type="button" data-acc="logout">退出当前设备</button><span class="rs">退出后返回登录页</span></div></div>';
  }

  async function deviceAction(id, action, payload, question) {
    if (ST.busy) return;
    if (question) {
      const ok = await OWGlass.confirm({
        title: action === 'kick' ? '注销设备' : action === 'name' ? '重命名设备' : '权限变更',
        message: question,
        okText: '继续',
        tone: action === 'kick' ? 'danger' : 'default'
      });
      if (!ok) return;
    }
    ST.busy = action; ST.msg = null; render();
    request('/devices/' + encodeURIComponent(id) + '/' + action, payload).then(function (j) {
      ST.busy = '';
      if (!j) return;
      if (j.ok) {
        if (j.redirect) { location.replace(j.redirect); return; }
        ST.msg = { ok: true, t: j.note || '已更新' };
        reload(true);
      } else {
        ST.msg = { ok: false, t: j.note || '操作失败' };
        render();
      }
    });
  }

  function changePassword() {
    if (ST.busy) return;
    const cur = document.getElementById('accCur');
    const next = document.getElementById('accNext');
    const again = document.getElementById('accNext2');
    const a = cur ? cur.value : '', b = next ? next.value : '', c = again ? again.value : '';
    if (!a || !b) { ST.msg = { ok: false, t: '请填写当前口令与新口令' }; render(); return; }
    if (b !== c) { ST.msg = { ok: false, t: '两次输入的新口令不一致' }; render(); return; }
    ST.busy = 'password'; ST.msg = null; render();
    request('/password', { current: a, next: b }).then(function (j) {
      ST.busy = '';
      if (!j) return;
      ST.msg = { ok: !!j.ok, t: j.ok ? (j.note || '口令已更新') : (j.note || '口令更新失败') };
      if (j.ok) setTimeout(function () { reload(true); }, 300);
      else render();
    });
  }

  async function logout() {
    const ok = await OWGlass.confirm({
      title: '退出当前设备？',
      message: '本设备的会话与免密信任会立即失效。',
      okText: '退出设备',
      tone: 'danger'
    });
    if (!ok) return;
    fetch('/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-SA-Access': '1' } })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (j) {
        if (j && j.ok === false) { ST.msg = { ok: false, t: j.note || '退出失败' }; render(); return; }
        location.replace('/login');
      })
      .catch(function () { ST.msg = { ok: false, t: '访问服务不可达，未退出' }; render(); });
  }

  root.addEventListener('click', async function (e) {
    const b = e.target.closest('[data-acc]');
    if (!b) return;
    const act = b.dataset.acc;
    if (act === 'remote-open') { openRemote(); return; }
    if (act === 'logout') { logout(); return; }
    if (act === 'password') { changePassword(); return; }
    const id = b.dataset.id;
    const dev = ((ST.devices && ST.devices.devices) || []).filter(function (d) { return d.id === id; })[0];
    if (!dev) return;
    if (act === 'write') {
      const grant = !dev.write;
      deviceAction(id, 'write', { write: grant }, grant
        ? '授予「' + dev.name + '」写权限？该设备将可经 /bridge 执行远端写操作。'
        : '收回「' + dev.name + '」写权限？');
    } else if (act === 'trust') {
      const trust = !dev.trusted;
      deviceAction(id, 'trust', { trust: trust }, trust
        ? '允许「' + dev.name + '」在 ' + (ST.me.trustDays || 30) + ' 天内免密登录？'
        : '取消「' + dev.name + '」的免密登录？');
    } else if (act === 'kick') {
      deviceAction(id, 'kick', {}, '注销「' + dev.name + '」？该设备全部会话与免密信任会立即失效。');
    } else if (act === 'name') {
      const name = await OWGlass.prompt({ title: '设备名称', label: '显示名称', value: dev.name, okText: '保存' });
      if (name == null) return;
      deviceAction(id, 'name', { name: name }, '');
    }
  });

  S.boot(function () {
    if (!S.bridgeRemote) { renderLocal(); return; }
    load();
  });
})();
