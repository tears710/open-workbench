/* ============================================================
 * 系统设置 settings.html
 * 只保留通用能力：外观 / 技能与 MCP / 本地桥 / 可执行文件路径 / 浏览器 / 公众号与品牌 /
 *                问题反馈 / 版本与升级 / 关于
 * 插件与数据源相关设置已迁出：产品域与页面开关在「插件中心」，取数依赖与刷新归各业务页面。
 * 布局：左侧分区导航 + 右侧内容（AutoWonder 式），窄屏折叠为顶部横向分区。
 * 数据：本地桥 GET|PUT /config · GET|PUT /wechat-qr · GET /feedback · GET /skills · GET /mcp/keys · GET /update/status
 *      品牌 Logo 图片经 POST /brand/logo 上传到用户配置的 OSS 桶（未配置时禁用并提示），返回 URL 回填 brand.logo 后显式保存
 * 配置写 ~/.open-workbench/config.json（env > config.json > 默认值）；env 覆盖项只读提示。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('stRoot');
  const ST = { on: false, cfg: null, health: null, wechat: null, upd: null, updCheck: null, busy: '', msg: {}, fb: null, skills: null, mkeys: null, mcpNew: null, skRes: null };
  const VERSION = '2.0.0';

  const SECS = [
    { id: 'appearance', t: '外观' },
    { id: 'skillmcp', t: '技能与 MCP' },
    { id: 'bridge', t: '本地桥' },
    { id: 'bins', t: '可执行文件路径' },
    { id: 'browser', t: '浏览器' },
    { id: 'wechat', t: '公众号与品牌' },
    { id: 'feedback', t: '问题反馈' },
    { id: 'update', t: '版本与升级' },
    { id: 'about', t: '关于' }
  ];
  /* 旧锚点兼容：插件/能力/刷新等已迁出设置（插件中心与各页面自理），深链一律落回通用分区 */
  const HASH_ALIAS = { plugins: 'appearance', caps: 'appearance', market: 'appearance', refresh: 'appearance', wlive: 'appearance', prompts: 'appearance', reply: 'appearance', kb: 'appearance', users: 'appearance', security: 'appearance', syslinks: 'about', bins: 'bins' };
  const BIN_META = {
    a1: { t: 'a1 CLI', d: 'Aone / NCS 登录态探活与代码库清单（data 组）' },
    dws: { t: '钉钉 DWS CLI', d: '日程 / 待办 / 知识库 / 钉群（dingtalk · presales · ops 组）' },
    qoderwake: { t: 'qoderwake CLI', d: '本地 daemon 探活与端点（data · presales 组）' },
    python3: { t: 'python3', d: 'tools/*.py 取数脚本解释器' },
    bl: { t: '百炼 CLI（bl）', d: '待回复判定层：decision-model-preview（npm i -g bailian-cli）' },
    kunpengTools: { t: 'kunpengTools 目录', d: 'kunpeng_ecid.py 所在目录；留空按 ~/.qoder/skills/kunpeng-ecid-mcp → ~/.qoderwork/tools/kunpeng-ecid 自动查找' }
  };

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
        appearance: appearanceSec(),
        skillmcp: skillMcpSec(),
        bridge: bridgeSec(), bins: binsSec(), browser: browserSec(),
        wechat: wechatSec(), feedback: feedbackSec(), update: updateSec(), about: aboutSec()
      };
      const bar = '<div class="ptabs st-nav" role="tablist" aria-label="设置分区">' + SECS.map(function (s) {
        return '<button type="button" class="tabbtn pt-tab" data-tab="' + s.id + '">' + esc(s.t) + '</button>';
      }).join('') + '</div>';
      const panels = '<div class="st-body">' + SECS.map(function (s) {
        return '<div class="ppanel' + (s.id === SECS[0].id ? ' active' : '') + '" data-panel="' + s.id + '">' + secHtml[s.id] + '</div>';
      }).join('') + '</div>';
      body = '<div class="pt-root st-shell" id="stTabs">' + bar + panels + '</div>';
    }
    root.innerHTML = body;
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
      return Promise.all([S.bridge.get('/config'), S.bridge.get('/wechat-qr'), S.bridge.get('/update/status'), S.bridge.get('/feedback'), S.bridge.get('/skills'), S.bridge.get('/mcp/keys')]).then(function (r) {
        ST.cfg = r[0] && r[0].ok ? r[0] : null;
        if (!ST.cfg) ST.msg.load = { ok: false, t: (r[0] && r[0].note) || '未知错误' };
        ST.wechat = r[1] && r[1].ok ? r[1] : null;
        ST.upd = r[2] && r[2].ok ? r[2] : null;
        ST.fb = r[3] && r[3].ok ? r[3] : null;
        ST.skills = r[4] && r[4].ok ? r[4] : null;
        ST.mkeys = r[5] && r[5].ok ? r[5] : null;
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
    const put = k === 'wechat' ? S.bridge.put('/wechat-qr', patch) : S.bridge.put('/config', patch);
    put.then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        if (k === 'wechat') { ST.wechat = j; ST.msg[k] = { ok: true, t: '已保存 · 刷新任意页面生效' }; render(); return; }
        ST.cfg = j; ST.msg[k] = { ok: true, t: '已保存 · ' + fmtTime(new Date().toISOString()) };
        if (k === 'brand') ST.msg.brandlogo = null;
        if (k === 'feedback') {
          render();
          S.bridge.get('/feedback').then(function (r) { ST.fb = r && r.ok ? r : ST.fb; render(); });
          return;
        }
      }
      else ST.msg[k] = { ok: false, t: j && j.offline ? '本地服务未运行' : '保存失败：' + ((j && j.note) || '未知错误') };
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
    if (t.dataset.brandUpload != null) {
      const f = root.querySelector('[data-brand-file]');
      if (f) f.click();
      return;
    }
    if (t.dataset.skact) { skImport(t.dataset.skact); return; }
    if (t.dataset.sksave) { skScopeSave(); return; }
    if (t.dataset.mkact === 'create') { mcpKeyCreate(); return; }
    if (t.dataset.mkact === 'copy') { mcpCopy(); return; }
    if (t.dataset.mkrev) { mcpRevoke(t.dataset.mkrev); return; }
    if (t.dataset.upd) { updAction(t.dataset.upd); return; }
    if (t.dataset.save) { save(t.dataset.save); return; }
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
  root.addEventListener('change', function (e) {
    const i = e.target;
    if (i.dataset && i.dataset.brandFile != null) { uploadBrandLogo(i.files && i.files[0]); return; }
    if (i.dataset && i.dataset.skall != null) {
      Array.from(root.querySelectorAll('[data-skimp]')).forEach(function (c) { if (!c.disabled) c.checked = i.checked; });
    }
  });
  window.addEventListener('hashchange', applyHash);

  S.boot(function () { render(); load(); });
})();
