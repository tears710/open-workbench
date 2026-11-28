/* ============================================================
 * 知识库 · 接入配置面板（kb.html 内就地展开，由 kb.js 挂载；见 window.OW_KB_SETTINGS）
 * 数据：本地桥 GET|PUT /kb/config · GET /kb/discover · POST /kb/test · GET /kb/models
 * 配置写 ~/.open-workbench/config.json 的 kb 段（全局共用）；百炼复用 aliyun CLI profile，不存 AK。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const K = { loaded: false, loading: null, kb: null, vaults: [], dtSpaces: null, dtQ: '', blIdx: {}, adProds: null, adQ: '', adErr: '', models: ['Auto'], tests: {}, msg: null, busy: '', el: null };

  /* 阿里云官方文档：官方 llms.txt 索引按站点/语言分套，产品 code 形如 ecs 或 document_detail/95798.html */
  const AD_SITES = [['cn', '中国站 help.aliyun.com'], ['intl', '国际站 alibabacloud.com']];
  const AD_LANGS = {
    cn: [['zh', '中文'], ['en', 'English']],
    intl: [['zh', '中文'], ['en', 'English'], ['ja', '日本語'], ['id', 'Bahasa Indonesia'], ['tc', '繁體中文'], ['pt-br', 'Português']]
  };

  function srcs(type) { return K.kb.sources.filter(function (s) { return s.type === type; }); }
  function byId(id) { return K.kb.sources.find(function (s) { return s.id === id; }); }
  function newId(p) { return p + '-' + Math.random().toString(36).slice(2, 8); }
  function tmsg(id) {
    const t = K.tests[id];
    if (!t) return '';
    return '<span class="pf-note" style="color:' + (t.busy ? 'var(--ink-4)' : t.ok ? 'var(--green)' : '#e11d48') + '">' + esc(t.busy ? '测试中…' : t.note) + '</span>';
  }
  function sw(attr, on, label) {
    return '<label class="st-sw"><input type="checkbox" ' + attr + (on ? ' checked' : '') + '/>' + esc(label) + '</label>';
  }

  /* Obsidian：注册表 vault 与已配置来源按路径合并；同时开启的嵌套 vault 提示去重 */
  function obsRows() {
    const conf = srcs('obsidian');
    const paths = K.vaults.map(function (v) { return v.path; });
    conf.forEach(function (s) { if (paths.indexOf(s.vault) < 0) paths.push(s.vault); });
    const on = conf.filter(function (s) { return s.enabled; }).map(function (s) { return s.vault; });
    return paths.map(function (p) {
      const s = conf.find(function (x) { return x.vault === p; });
      const v = K.vaults.find(function (x) { return x.path === p; }) || { name: p.split('/').pop(), exists: true };
      const nest = s && s.enabled ? on.filter(function (o) { return o !== p && (o.indexOf(p + '/') === 0 || p.indexOf(o + '/') === 0); }) : [];
      return '<div class="st-row"><div>' + sw('data-obs="' + esc(p) + '"', s && s.enabled, v.name) + (v.open ? ' <span class="tag blue">当前打开</span>' : '')
        + (v.exists === false ? ' <span class="tag red">路径不存在</span>' : '') + '<div class="rs">' + esc(p) + '</div>'
        + (nest.length ? '<div class="rs" style="color:var(--amber)">与 ' + esc(nest.map(function (n) { return n.split('/').pop(); }).join('、')) + ' 嵌套：重复笔记按真实路径去重</div>' : '') + '</div>'
        + '<div>' + (s ? '<input data-dirs="' + esc(s.id) + '" value="' + esc((s.dirs || []).join(', ')) + '" placeholder="子目录过滤（逗号分隔，留空=整个 vault）" spellcheck="false"/>' : '<span class="pf-note">开启后可设置子目录过滤</span>') + '</div>'
        + '<div style="display:flex;gap:8px;align-items:center;justify-content:flex-end">' + (s ? tmsg(s.id) + '<button class="btn sm" type="button" data-test="' + esc(s.id) + '">测试</button>' : '') + '</div></div>';
    }).join('') || '<div class="pf-note">未发现 Obsidian 注册的 vault（~/Library/Application Support/obsidian/obsidian.json）。</div>';
  }

  /* 本地文件夹：任意目录的 Markdown / 纯文本，只读索引；无目录的暂存项保存时由服务端丢弃 */
  function foBlock() {
    const rows = srcs('folder').map(function (s) {
      return '<div class="kbs-bl"><div class="st-row"><div>' + sw('data-en="' + esc(s.id) + '"', s.enabled, '启用') + '<div class="rs">只读索引目录内的 Markdown / 纯文本，不依赖 Obsidian</div>'
        + (s.dir ? '' : '<div class="rs" style="color:var(--amber)">填写目录后保存生效</div>') + '</div>'
        + '<div class="kbs-grid">'
        + '<label>名称<input data-f="name" data-id="' + esc(s.id) + '" value="' + esc(s.name) + '" maxlength="40"/></label>'
        + '<label>目录<input data-f="dir" data-id="' + esc(s.id) + '" value="' + esc(s.dir || '') + '" placeholder="~/notes 或绝对路径" spellcheck="false"/></label></div>'
        + '<div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap">' + tmsg(s.id)
        + '<button class="btn sm" type="button" data-test="' + esc(s.id) + '">测试</button>'
        + '<button class="btn sm danger" type="button" data-form="' + esc(s.id) + '">删除</button></div></div>'
        + '<div class="st-row" style="grid-template-columns:150px 1fr"><div><b>子目录过滤</b><div class="rs">逗号分隔，留空=整个目录</div></div>'
        + '<div><input data-dirs="' + esc(s.id) + '" value="' + esc((s.dirs || []).join(', ')) + '" placeholder="如：客户, 方案" spellcheck="false"/></div><span></span></div></div>';
    }).join('');
    return rows + '<button class="btn sm" type="button" data-a="foadd">＋ 添加本地文件夹</button>';
  }

  function dtBlock() {
    let s = srcs('dingtalk')[0];
    if (!s) { s = { id: 'dingtalk', type: 'dingtalk', name: '钉钉知识库', enabled: false, spaces: [], enterprise: false }; K.kb.sources.push(s); }
    const sel = s.spaces.map(function (x) { return x.id; });
    let list = '';
    if (K.dtSpaces) {
      const q = K.dtQ.trim().toLowerCase();
      const arr = K.dtSpaces.filter(function (x) { return !q || (x.name + ' ' + x.desc).toLowerCase().indexOf(q) >= 0; });
      list = '<div class="kbs-pick"><input data-dtq value="' + esc(K.dtQ) + '" placeholder="筛选知识库名称（共 ' + K.dtSpaces.length + ' 个）" spellcheck="false"/>'
        + '<div class="kbs-opts">' + arr.map(function (x) {
          return sw('data-dtsp="' + esc(x.id) + '" data-n="' + esc(x.name) + '"', sel.indexOf(x.id) >= 0, x.name) + (x.desc ? '<span class="rs">' + esc(x.desc) + '</span>' : '');
        }).join('<br/>') + '</div></div>';
    }
    return '<div class="st-row"><div>' + sw('data-en="' + esc(s.id) + '"', s.enabled, '启用钉钉知识库') + '<div class="rs">经 DWS CLI（dws wiki），复用其钉钉登录态</div></div>'
      + '<div>' + sw('data-ent="' + esc(s.id) + '"', s.enterprise, '同时检索全企业文档（dws aisearch enterprise）') + '<div class="rs">范围大、噪声多，默认关闭</div></div>'
      + '<div style="display:flex;gap:8px;align-items:center;justify-content:flex-end">' + tmsg(s.id) + '<button class="btn sm" type="button" data-test="' + esc(s.id) + '">测试</button></div></div>'
      + '<div class="st-row" style="grid-template-columns:150px 1fr"><div><b>检索空间</b><div class="rs">已选 ' + sel.length + ' 个</div></div><div>'
      + (s.spaces.length ? '<div class="kbs-sel">' + s.spaces.map(function (x) { return '<span class="tag blue">' + esc(x.name) + '<button type="button" data-dtrm="' + esc(x.id) + '" aria-label="移除">×</button></span>'; }).join('') + '</div>' : '<div class="pf-note">尚未选择；只检索勾选的空间。</div>')
      + (K.dtSpaces ? list : '<button class="btn sm" type="button" data-a="dtload"' + (K.busy === 'dt' ? ' disabled' : '') + '>' + (K.busy === 'dt' ? '加载中…' : '加载可见知识库列表') + '</button>')
      + (K.dtErr ? '<div class="rs" style="color:#e11d48">' + esc(K.dtErr) + '</div>' : '') + '</div></div>';
  }

  /* 阿里云官方文档：站点/语言决定索引套；产品从根索引（400+ 条）勾选，只检索勾选产品 */
  function adBlock() {
    let s = srcs('aliyundoc')[0];
    if (!s) { s = { id: 'aliyundoc', type: 'aliyundoc', name: '阿里云官方文档', enabled: false, site: 'cn', lang: 'zh', products: [] }; K.kb.sources.push(s); }
    const site = s.site === 'intl' ? 'intl' : 'cn';
    const langs = AD_LANGS[site];
    const lang = langs.map(function (x) { return x[0]; }).indexOf(s.lang) >= 0 ? s.lang : langs[0][0];
    const sel = s.products.map(function (p) { return p.id; });
    const opt = function (arr, cur) {
      return arr.map(function (x) { return '<option value="' + esc(x[0]) + '"' + (cur === x[0] ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join('');
    };
    let picker = '';
    if (K.adProds) {
      const q = K.adQ.trim().toLowerCase();
      const arr = K.adProds.filter(function (x) { return !q || (x.name + ' ' + x.id + ' ' + x.cat + ' ' + x.desc).toLowerCase().indexOf(q) >= 0; });
      picker = '<div class="kbs-pick"><input data-adq value="' + esc(K.adQ) + '" placeholder="筛选产品名 / 分类 / code（共 ' + K.adProds.length + ' 个，匹配 ' + arr.length + '）" spellcheck="false"/>'
        + '<div class="kbs-opts kbs-ad-opts">' + (arr.length ? arr.map(function (x) {
          return sw('data-adp="' + esc(x.id) + '" data-n="' + esc(x.name) + '"', sel.indexOf(x.id) >= 0, x.name)
            + '<span class="rs"><span class="mono">' + esc(x.id) + '</span>' + (x.cat ? ' · ' + esc(x.cat) : '') + '</span>';
        }).join('<br/>') : '<div class="pf-note">没有匹配的产品。</div>') + '</div></div>';
    }
    return '<div class="st-row"><div>' + sw('data-en="' + esc(s.id) + '"', s.enabled, '启用阿里云官方文档')
      + '<div class="rs">官方 llms.txt 索引 · 零凭据只读 · 命中附可直接给客户的原文链接</div></div>'
      + '<div class="kbs-grid">'
      + '<label>站点<select data-adf="site" data-id="' + esc(s.id) + '">' + opt(AD_SITES, site) + '</select></label>'
      + '<label>语言<select data-adf="lang" data-id="' + esc(s.id) + '">' + opt(langs, lang) + '</select></label></div>'
      + '<div style="display:flex;gap:8px;align-items:center;justify-content:flex-end">' + tmsg(s.id)
      + '<button class="btn sm" type="button" data-test="' + esc(s.id) + '">测试</button></div></div>'
      + '<div class="st-row" style="grid-template-columns:150px 1fr"><div><b>检索产品</b><div class="rs">已选 ' + sel.length + ' 个</div></div><div>'
      + (s.products.length
        ? '<div class="kbs-sel">' + s.products.map(function (p) {
          return '<span class="tag green">' + esc(p.name) + '<button type="button" data-adrm="' + esc(p.id) + '" aria-label="移除 ' + esc(p.name) + '">×</button></span>';
        }).join('') + '</div>'
        : '<div class="pf-note">尚未选择；只检索勾选的产品。首轮检索拉取索引，之后本地缓存 24 小时。</div>')
      + (K.adProds ? picker : '<button class="btn sm" type="button" data-a="adload"' + (K.busy === 'ad' ? ' disabled' : '') + '>' + (K.busy === 'ad' ? '加载中…' : '加载产品列表') + '</button>')
      + (K.adErr ? '<div class="rs" style="color:#e11d48">' + esc(K.adErr) + '</div>' : '') + '</div></div>';
  }

  function blBlock() {    return srcs('bailian').map(function (s) {
      const idx = K.blIdx[s.id], sel = s.indices.map(function (x) { return x.id; });
      return '<div class="kbs-bl"><div class="st-row"><div>' + sw('data-en="' + esc(s.id) + '"', s.enabled, '启用') + '<div class="rs">aliyun bailian（插件）· 复用 CLI profile</div></div>'
        + '<div class="kbs-grid">'
        + '<label>名称<input data-f="name" data-id="' + esc(s.id) + '" value="' + esc(s.name) + '" maxlength="40"/></label>'
        + '<label>WorkspaceId<input data-f="workspaceId" data-id="' + esc(s.id) + '" value="' + esc(s.workspaceId) + '" placeholder="llm-xxxx" spellcheck="false"/></label>'
        + '<label>CLI profile<input data-f="profile" data-id="' + esc(s.id) + '" value="' + esc(s.profile) + '" placeholder="default" spellcheck="false"/></label>'
        + '<label>地域<input data-f="region" data-id="' + esc(s.id) + '" value="' + esc(s.region) + '" placeholder="cn-beijing" spellcheck="false"/></label></div>'
        + '<div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap">' + tmsg(s.id)
        + '<button class="btn sm" type="button" data-blload="' + esc(s.id) + '">' + (K.busy === 'bl:' + s.id ? '加载中…' : '加载知识库') + '</button>'
        + '<button class="btn sm danger" type="button" data-blrm="' + esc(s.id) + '">删除</button></div></div>'
        + '<div class="st-row" style="grid-template-columns:150px 1fr"><div><b>检索知识库</b><div class="rs">已选 ' + sel.length + ' 个</div></div><div>'
        + (idx ? (idx.err ? '<div class="rs" style="color:#e11d48">' + esc(idx.err) + '</div>' : idx.items.length ? '<div class="kbs-opts">' + idx.items.map(function (x) {
          return sw('data-blix="' + esc(x.id) + '" data-src="' + esc(s.id) + '" data-n="' + esc(x.name) + '"', sel.indexOf(x.id) >= 0, x.name) + '<span class="rs mono">' + esc(x.id) + '</span>';
        }).join('<br/>') + '</div>' : '<div class="pf-note">该业务空间下没有知识库。</div>')
          : (s.indices.length ? '<div class="kbs-sel">' + s.indices.map(function (x) { return '<span class="tag b">' + esc(x.name) + '</span>'; }).join('') + '</div>' : '<div class="pf-note">填写 WorkspaceId 后点「加载知识库」勾选。</div>'))
        + '</div></div></div>';
    }).join('') + '<button class="btn sm" type="button" data-a="bladd">＋ 添加百炼业务空间</button>';
  }

  function sumBlock() {
    const sm = K.kb.summary;
    const opts = K.models.indexOf(sm.model) < 0 ? [sm.model].concat(K.models) : K.models;
    return '<div class="st-row"><div><b>总结模型</b><div class="rs">qodercli -m；Auto 由 Qoder 自动选择</div></div><div><select data-sm="model" class="fld-sel" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:6px 10px;width:100%">'
      + opts.map(function (m) { return '<option' + (m === sm.model ? ' selected' : '') + '>' + esc(m) + '</option>'; }).join('') + '</select></div><span></span></div>'
      + '<div class="st-row"><div><b>引用片段数</b><div class="rs">取融合排序前 N 条（3–12），总结前读取正文补全片段</div></div><div><input data-sm="topN" type="number" min="3" max="12" value="' + sm.topN + '" style="width:110px"/></div><span></span></div>';
  }

  function render() {
    const el = K.el;
    if (!el) return;
    let h = '<div class="sub">开启的来源出现在左侧「来源」树并参与统一检索；配置写 <span class="mono">~/.open-workbench/config.json</span> 的 kb 段（全局共用）。只读接入，不写回任何知识库。</div>';
    if (!K.kb) { el.innerHTML = h + '<div class="pf-note">' + (K.err ? esc(K.err) : '读取中…') + '</div>'; return; }
    h += '<h4 class="kbs-h">' + S.svgIcon('book') + '本地 Obsidian</h4>' + obsRows()
      + '<h4 class="kbs-h">' + S.svgIcon('file') + '本地文件夹</h4>' + foBlock()
      + '<h4 class="kbs-h">' + S.svgIcon('message') + '钉钉知识库</h4>' + dtBlock()
      + '<h4 class="kbs-h">' + S.svgIcon('globe') + '阿里云官方文档</h4>' + adBlock()
      + '<h4 class="kbs-h">' + S.svgIcon('cloud') + '百炼知识库</h4>' + blBlock()
      + '<h4 class="kbs-h">' + S.svgIcon('zap') + 'AI 总结</h4>' + sumBlock()
      + '<div class="pf-row" style="margin-top:14px;display:flex;gap:10px;align-items:center"><button class="btn primary sm" type="button" data-a="save"' + (K.busy === 'save' ? ' disabled' : '') + '>' + (K.busy === 'save' ? '保存中…' : '保存知识库配置') + '</button>'
      + (K.msg ? '<span class="pf-note" style="color:' + (K.msg.ok ? 'var(--green)' : '#e11d48') + '">' + esc(K.msg.t) + '</span>' : '')
      + '<button class="btn sm" type="button" data-kbsetup-close style="margin-left:auto">收起配置</button></div>';
    el.innerHTML = h;
  }

  /* 产品清单随站点/语言变；服务端已缓存 24h，进设置页即预取，勾选无需等待 */
  function loadAd() {
    const s = srcs('aliyundoc')[0];
    const site = s && s.site === 'intl' ? 'intl' : 'cn';
    const lang = s && s.lang ? s.lang : 'zh';
    K.busy = 'ad'; render();
    return S.bridge.get('/kb/discover?type=aliyundoc&site=' + site + '&lang=' + encodeURIComponent(lang), 70000).then(function (j) {
      K.busy = '';
      if (j && j.ok) { K.adProds = j.items; K.adErr = ''; } else K.adErr = (j && j.note) || '产品列表加载失败';
      render();
    });
  }

  function load() {
    if (K.loading) return K.loading;
    K.loading = Promise.all([S.bridge.get('/kb/config'), S.bridge.get('/kb/discover?type=obsidian', 10000), S.bridge.get('/kb/models', 40000)]).then(function (r) {
      if (r[0] && r[0].ok) { K.kb = r[0].kb; K.loaded = true; } else K.err = '读取失败：' + ((r[0] && r[0].note) || '未知错误');
      K.vaults = r[1] && r[1].ok ? r[1].items : [];
      if (r[2] && r[2].ok && r[2].models.length) K.models = r[2].models;
      render();
      if (K.kb && !K.adProds && !K.adErr) loadAd();
    });
    return K.loading;
  }

  function test(id) {
    const s = byId(id);
    if (!s) return;
    K.tests[id] = { busy: true }; render();
    S.bridge.post('/kb/test', { source: s }, 70000).then(function (j) {
      K.tests[id] = { ok: !!(j && j.ok), note: (j && j.note) || '失败' }; render();
    });
  }
  function save() {
    K.busy = 'save'; K.msg = null; render();
    S.bridge.put('/kb/config', { kb: K.kb }).then(function (j) {
      K.busy = '';
      if (j && j.ok) { K.kb = j.kb; K.msg = { ok: true, t: '已保存 · 开启 ' + j.kb.sources.filter(function (s) { return s.enabled; }).length + ' 个来源' }; window.dispatchEvent(new CustomEvent('ow:kb-config')); }
      else K.msg = { ok: false, t: j && j.offline ? '本地桥离线' : '保存失败：' + ((j && j.note) || '未知错误') };
      render();
    });
  }

  function onClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.test) { test(d.test); return; }
    if (d.form) { K.kb.sources = K.kb.sources.filter(function (x) { return x.id !== d.form; }); render(); return; }
    if (d.dtrm) { const s = srcs('dingtalk')[0]; s.spaces = s.spaces.filter(function (x) { return x.id !== d.dtrm; }); render(); return; }
    if (d.adrm) {
      const s = srcs('aliyundoc')[0];
      if (s) { s.products = s.products.filter(function (x) { return x.id !== d.adrm; }); render(); }
      return;
    }
    if (d.blrm) { K.kb.sources = K.kb.sources.filter(function (x) { return x.id !== d.blrm; }); render(); return; }
    if (d.blload) {
      const s = byId(d.blload);
      K.busy = 'bl:' + s.id; render();
      S.bridge.get('/kb/discover?type=bailian&workspaceId=' + encodeURIComponent(s.workspaceId) + '&profile=' + encodeURIComponent(s.profile) + '&region=' + encodeURIComponent(s.region), 70000).then(function (j) {
        K.busy = '';
        K.blIdx[s.id] = j && j.ok ? { items: j.items } : { err: (j && j.note) || '加载失败', items: [] };
        render();
      });
      return;
    }
    if (d.a === 'save') save();
    else if (d.a === 'dtload') {
      K.busy = 'dt'; K.dtErr = ''; render();
      S.bridge.get('/kb/discover?type=dingtalk', 90000).then(function (j) {
        K.busy = '';
        if (j && j.ok) K.dtSpaces = j.items; else K.dtErr = (j && j.note) || '加载失败';
        render();
      });
    } else if (d.a === 'bladd') {
      K.kb.sources.push({ id: newId('bl'), type: 'bailian', name: '百炼知识库', enabled: true, profile: 'default', region: 'cn-beijing', workspaceId: '', indices: [] });
      render();
    } else if (d.a === 'foadd') {
      K.kb.sources.push({ id: newId('dir'), type: 'folder', name: '本地文件夹', enabled: false, dir: '', dirs: [] });
      render();
    } else if (d.a === 'adload') { K.adErr = ''; loadAd(); }
  }
  function onChange(e) {
    const i = e.target, d = i.dataset;
    if (d.obs != null) {
      let s = srcs('obsidian').find(function (x) { return x.vault === d.obs; });
      if (!s) { s = { id: newId('obs'), type: 'obsidian', name: d.obs.split('/').pop(), enabled: false, vault: d.obs, dirs: [] }; K.kb.sources.push(s); }
      s.enabled = i.checked; render(); return;
    }
    if (d.en) { byId(d.en).enabled = i.checked; return; }
    if (d.ent) { byId(d.ent).enterprise = i.checked; return; }
    if (d.dtsp) {
      const s = srcs('dingtalk')[0];
      s.spaces = s.spaces.filter(function (x) { return x.id !== d.dtsp; });
      if (i.checked) s.spaces.push({ id: d.dtsp, name: d.n });
      render(); return;
    }
    if (d.blix) {
      const s = byId(d.src);
      s.indices = s.indices.filter(function (x) { return x.id !== d.blix; });
      if (i.checked) s.indices.push({ id: d.blix, name: d.n });
      render(); return;
    }
    if (d.adp) {
      const s = srcs('aliyundoc')[0];
      if (!s) return;
      s.products = s.products.filter(function (x) { return x.id !== d.adp; });
      if (i.checked) s.products.push({ id: d.adp, name: d.n || d.adp });
      render(); return;
    }
    if (d.adf) {
      const s = byId(d.id);
      if (!s) return;
      s[d.adf] = i.value;
      /* 换站点后原语言可能不在该站支持列表内；索引套变了，已加载的产品清单一并作废 */
      if (d.adf === 'site') {
        const ok = AD_LANGS[s.site === 'intl' ? 'intl' : 'cn'].map(function (x) { return x[0]; });
        if (ok.indexOf(s.lang) < 0) s.lang = ok[0];
      }
      K.adProds = null; K.adQ = ''; K.adErr = '';
      render(); return;
    }
    if (d.sm === 'model') K.kb.summary.model = i.value;
  }
  function onInput(e) {
    const i = e.target, d = i.dataset;
    if (d.dirs) { byId(d.dirs).dirs = i.value.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean); return; }
    if (d.f && d.id) { byId(d.id)[d.f] = i.value.trim(); return; }
    if (d.sm === 'topN') { K.kb.summary.topN = Math.round(+i.value) || 8; return; }
    if (d.dtq != null) {
      K.dtQ = i.value;
      const pos = i.selectionStart;
      render();
      const n = K.el.querySelector('[data-dtq]'); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
      return;
    }
    if (d.adq != null) {
      K.adQ = i.value;
      const pos = i.selectionStart;
      render();
      const n = K.el.querySelector('[data-adq]'); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
    }
  }

  /* settings.js 每次整页重绘都会换掉容器：重新挂载并按缓存状态渲染 */
  function mount(el) {
    K.el = el;
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    el.addEventListener('input', onInput);
    render();
    load();
  }

  window.OW_KB_SETTINGS = { mount: mount };
})();
