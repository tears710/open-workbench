/* ============================================================
 * 回复工作流配置页 reply-workflow.html —— 消息中心「待回复」的分类驱动回复流程配置面
 *
 * 数据面（全部走本地桥，仅在线）：
 *   GET  /reply/workflows           分类清单 + 提案 + 命中统计 + 引擎就绪度
 *   POST /reply/workflow            {wf}          新建/修改分类（upsert；内置类只改白名单字段）
 *   POST /reply/workflow/reset      {id}          恢复内置默认
 *   POST /reply/workflow/proposal   {id,state}    提案 accept / reject / pending
 *   POST /reply/workflows/discover                历史归纳（异步 started，完成走 SSE reply-workflows）
 *   POST /reply/workflows/test      {text,withModel}  试跑：规则命中 +（可选）本机模型前向，不落库
 *   POST /reply/classify            {fp,wf}       手动指定某候选分类（消息中心卡片下拉也走它）
 *
 * 红线与页面行为：分类清单里没有任何会话正文；每类「云端引擎」勾选需二次确认才提交
 * （cloudAck 落 reply-workflows.json 留痕），默认全部本机。SSE 'reply-workflows' 事件
 * （discover 完成 / 提案流转）触发防抖重拉。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const q = id => document.getElementById(id);
  const TONES = ['正式', '平实', '简短'];

  const ST = {
    loaded: false, busy: '', msg: '',
    state: null,           /* GET /reply/workflows 的回包 */
    editing: null,         /* 正在编辑的分类（null=不在编辑态） */
    cloudAckDraft: false,  /* 编辑器里的云端确认位（每次打开编辑器重置，防继承旧确认） */
    discoverRunning: false
  };

  function flash(text, bad) {
    ST.msg = text ? { t: String(text), bad: !!bad } : '';
    const el = q('rwFlash');
    if (!el) return;
    el.hidden = !text;
    if (text) { el.textContent = text; el.className = 'note ' + (bad ? 'bad' : 'good'); }
  }
  function errNote(e) { return (e && (e.message || e.note || String(e))) || '未知错误'; }
  function fmtTime(v) {
    const t = Date.parse(String(v || ''));
    if (!isFinite(t)) return '';
    const d = new Date(t), p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function rel(v) { const t = Date.parse(String(v || '')); if (!isFinite(t)) return ''; const r = S.relAgeMs ? S.relAgeMs(t) : null; return r && r.text !== '—' ? r.text : ''; }

  function load(silent) {
    return S.bridge.get('/reply/workflows').then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '读取失败');
      ST.state = j; ST.loaded = true;
      if (!silent) flash('');
      render();
    }).catch(function (e) {
      ST.loaded = true;
      const off = S.bridge.state ? !S.bridge.state().on : true;
      if (off) {
        const offEl = q('rwOffline'), body = q('rwBody');
        if (offEl) { offEl.hidden = false; offEl.innerHTML = '<div class="mc-empty">本地桥未运行。回复工作流配置需要本地服务（<code>npm run bridge</code>），页面本身不依赖它渲染。</div>'; }
        if (body) body.hidden = true;
      } else { flash('读取失败：' + errNote(e), true); }
      render();
    });
  }

  /* ---------------- 渲染 ---------------- */
  function statChips() {
    const s = ST.state || {};
    const wfs = s.wfs || [];
    const on = wfs.filter(w => w.enabled).length;
    const prop = (s.proposals || []).filter(p => p.state === 'pending').length;
    const parts = [on + ' / ' + wfs.length + ' 类启用'];
    if (s.classified != null) parts.push('当前候选已分类 ' + s.classified + (s.total != null ? ' / ' + s.total : ''));
    if (prop) parts.push('<b>' + prop + '</b> 条提案待批');
    const eng = s.engine || {};
    parts.push(eng.qodercli ? '<span class="tag green">本机引擎就绪</span>' : '<span class="tag amber">本机引擎缺失</span>');
    return parts.join(' · ');
  }

  function actSummary(w) {
    const a = w.act || {};
    const bits = [];
    bits.push(a.engine === 'cloud' ? '<span class="tag red">云端 ' + esc(a.model || '默认模型') + '</span>' : '<span class="tag green">本机</span>');
    if (a.kb === true) bits.push('知识库');
    if (a.who === false) bits.push('不找人');
    if (w.tone) bits.push('语气 ' + esc(w.tone));
    if (w.maxChars && w.maxChars !== 200) bits.push(w.maxChars + ' 字');
    return bits.map(b => '<span class="tag b">' + b + '</span>').join(' ');
  }

  function wfCard(w) {
    const isEditing = ST.editing && ST.editing.id === w.id;
    const hits = w.hits || 0;
    const a = w.act || {};
    const badges = [
      w.fallback ? '<span class="tag b" title="归不进其他启用分类时落这里">兜底</span>' : '',
      w.builtin ? '<span class="tag b" title="内置分类：不可删，可停用/恢复默认">内置</span>' : '',
      w.enabled ? '' : '<span class="tag amber">已停用</span>'
    ].filter(Boolean).join('');
    const cloudTag = a.engine === 'cloud'
      ? '<span class="tag red" title="该类建议正文将出机到百炼 DashScope（已确认）">云端出机</span>' : '';
    return '<div class="rw-item' + (w.enabled ? '' : ' off') + '" data-wf="' + esc(w.id) + '">'
      + '<div class="mc-h">'
      + '<b class="mc-ti">' + esc(w.name) + '</b>'
      + '<span class="mono" style="color:var(--ink-4);font-size:var(--fs-meta)">' + esc(w.id) + '</span>'
      + badges + cloudTag
      + '<span class="mc-at">' + (hits ? '近期命中 ' + hits + ' 次' : '暂无命中') + '</span>'
      + '<span class="rp-acts">'
      + '<button class="btn xs" type="button" data-a="edit">编辑</button>'
      + (w.builtin ? '<button class="btn xs" type="button" data-a="reset" title="关键字/判据/要求/引擎配置回到出厂">恢复默认</button>' : '')
      + (w.builtin || w.fallback ? '' : '<button class="btn xs" type="button" data-a="del">删除</button>')
      + '<button class="btn xs" type="button" data-a="toggle">' + (w.enabled ? '停用' : '启用') + '</button>'
      + '</span></div>'
      + '<div class="mc-su">' + esc(w.desc || '') + '</div>'
      + (w.keywords && w.keywords.length ? '<div class="rp-f"><span class="tag b" title="规则预筛关键词，命中即零成本分类">关键词</span>' + w.keywords.slice(0, 10).map(k => '<span class="tag b">' + esc(k) + '</span>').join('') + '</div>' : '')
      + '<div class="rp-f">' + actSummary(w) + '</div>'
      + (w.rules ? '<div class="rs" style="margin-top:4px;color:var(--ink-3)">专属要求：' + esc(String(w.rules).slice(0, 120)) + (w.rules.length > 120 ? '…' : '') + '</div>' : '')
      + (isEditing ? editorHtml() : '')
      + '</div>';
  }

  /* 编辑器：新建（editing.id 为空）与改既有共用 */
  function editorHtml() {
    const e = ST.editing || {};
    const a = e.act || {};
    const isNew = !e.id;
    const tri = v => v === true ? 'checked' : '';   /* null=跟随全局，用未勾选+「跟随全局」第三个态表达 */
    const triState = v => v === true ? 'on' : v === false ? 'off' : 'auto';
    const cloud = a.engine === 'cloud';
    return '<div class="rw-editor" style="margin-top:10px;border-top:1px dashed var(--line);padding-top:10px">'
      + '<div class="pf-row" style="gap:8px;flex-wrap:wrap">'
      + (isNew ? '<input data-f="id" value="' + esc(e.id || '') + '" placeholder="id（小写英文+下划线，如 bid_pricing）" style="width:230px" spellcheck="false" aria-label="分类 id"/>'
        : '<span class="mono hint">' + esc(e.id) + '</span>')
      + '<input data-f="name" value="' + esc(e.name || '') + '" placeholder="类名（≤8 字）" style="width:140px" aria-label="类名"/>'
      + '<select data-f="tone" aria-label="默认语气"><option value="">语气跟随上下文</option>'
      + TONES.map(t => '<option value="' + t + '"' + (e.tone === t ? ' selected' : '') + '>' + t + '</option>').join('')
      + '</select>'
      + '<label style="font-size:var(--fs-meta)">字数上限 <input data-f="maxChars" type="number" min="50" max="600" value="' + esc(String(e.maxChars || 200)) + '" style="width:80px"/></label>'
      + '</div>'
      + '<input data-f="desc" value="' + esc(e.desc || '') + '" placeholder="一句话描述这类会话长什么样" style="width:100%;margin-top:6px" aria-label="描述"/>'
      + '<textarea data-f="criteria" rows="2" style="width:100%;margin-top:6px;font:inherit;font-size:var(--fs-meta)" placeholder="判据（给分类模型看：什么算、什么不算，≤80 字）" aria-label="判据">' + esc(e.criteria || '') + '</textarea>'
      + '<input data-f="keywords" value="' + esc((e.keywords || []).join('、')) + '" placeholder="关键词（顿号分隔，命中即零成本规则分类）" style="width:100%;margin-top:6px" aria-label="关键词"/>'
      + '<textarea data-f="rules" rows="3" style="width:100%;margin-top:6px;font:inherit;font-size:var(--fs-meta)" placeholder="专属回复要求（追加进生成提示词，≤200 字：该给什么、不该承诺什么）" aria-label="专属回复要求">' + esc(e.rules || '') + '</textarea>'
      + '<div class="pf-row" style="margin-top:8px;gap:14px;flex-wrap:wrap;font-size:var(--fs-meta)">'
      + '上下文覆盖：'
      + '<label title="该类回复检索产品知识库（须设置页先启用 KB 源）">知识库 <select data-f="kb"><option value="auto"' + (a.kb == null ? ' selected' : '') + '>跟随全局</option><option value="on"' + (a.kb === true ? ' selected' : '') + '>强制开</option><option value="off"' + (a.kb === false ? ' selected' : '') + '>强制关</option></select></label>'
      + '<label title="该类回复不注入本体可求助人员、不@人">找人 <select data-f="who"><option value="auto"' + (a.who == null ? ' selected' : '') + '>跟随全局</option><option value="on"' + (a.who === true ? ' selected' : '') + '>强制开</option><option value="off"' + (a.who === false ? ' selected' : '') + '>强制关</option></select></label>'
      + '</div>'
      + '<div class="pf-row" style="margin-top:8px;gap:14px;flex-wrap:wrap;font-size:var(--fs-meta)">'
      + '生成引擎：'
      + '<label><select data-f="engine"><option value="local"' + (a.engine !== 'cloud' ? ' selected' : '') + '>本机 QoderCLI（默认，正文不出本机）</option><option value="cloud"' + (a.engine === 'cloud' ? ' selected' : '') + '>云端 DashScope（出机例外）</option></select></label>'
      + '<label class="rw-cloud-only"' + (cloud ? '' : ' hidden') + '>云端模型 <input data-f="model" value="' + esc(a.model || '') + '" placeholder="qwen-plus" style="width:130px" spellcheck="false"/></label>'
      + '<label class="rw-cloud-only"' + (cloud ? '' : ' hidden') + '>温度 <input data-f="temperature" type="number" min="0" max="2" step="0.1" value="' + esc(a.temperature == null ? '' : String(a.temperature)) + '" style="width:70px"/></label>'
      + '<label class="rw-cloud-only"' + (cloud ? '' : ' hidden') + ' style="color:#b91c1c;align-items:flex-start;max-width:420px"><input type="checkbox" data-f="cloudAck"' + (ST.cloudAckDraft ? ' checked' : '') + '/>'
      + '我确认：该类建议正文（含对话上下文）将出机到百炼 DashScope，经 TLS 不落盘不进日志，分类判定仍在本地</label>'
      + '</div>'
      + '<div class="pf-row" style="margin-top:10px;gap:8px">'
      + '<button class="btn sm primary" type="button" data-a="save">' + (ST.busy === 'wfsave' ? '保存中…' : '保存') + '</button>'
      + '<button class="btn sm" type="button" data-a="cancel">取消</button>'
      + '<span class="hint">保存即生效（下一轮分类按新清单跑）；已分类的会话不重判，除非对话推进</span>'
      + '</div></div>';
  }

  function renderList() {
    const el = q('rwList');
    const s = ST.state;
    if (!s) { el.innerHTML = '<div class="mc-empty">加载中…</div>'; return; }
    const wfs = s.wfs || [];
    el.innerHTML = wfs.map(wfCard).join('')
      + (ST.editing && !ST.editing.id ? '<div class="rw-item" data-wf="__new__">' + editorHtml() + '</div>' : '');
  }
  function renderProposals() {
    const el = q('rwProposals');
    const s = ST.state || {};
    const ps = (s.proposals || []).slice().sort((a, b) => (a.state === 'pending' ? -1 : 1) - (b.state === 'pending' ? -1 : 1));
    if (!ps.length) { el.innerHTML = '<div class="hint">暂无提案。点「从历史总结新分类」扫一轮近期待回复会话（只走本机模型）。</div>'; return; }
    el.innerHTML = ps.map(function (p) {
      const stTag = p.state === 'pending' ? '<span class="tag amber">待批</span>'
        : p.state === 'accepted' ? '<span class="tag green">已采纳</span>' : '<span class="tag b">已驳回</span>';
      return '<div class="rw-item' + (p.state === 'pending' ? '' : ' off') + '" data-prop="' + esc(p.id) + '">'
        + '<div class="mc-h"><b class="mc-ti">' + esc(p.name) + '</b>'
        + '<span class="mono" style="color:var(--ink-4);font-size:var(--fs-meta)">' + esc(p.id) + '</span>' + stTag
        + '<span class="mc-at">' + (rel(p.at) || '') + (p.support && p.support.length ? ' · ' + p.support.length + ' 条会话支撑' : '') + '</span></div>'
        + '<div class="mc-su">' + esc(p.desc || '') + '</div>'
        + (p.keywords && p.keywords.length ? '<div class="rp-f">' + p.keywords.slice(0, 10).map(k => '<span class="tag b">' + esc(k) + '</span>').join('') + '</div>' : '')
        + (p.criteria ? '<div class="rs" style="margin-top:4px;color:var(--ink-3)">判据：' + esc(p.criteria) + '</div>' : '')
        + (p.rules ? '<div class="rs" style="margin-top:2px;color:var(--ink-3)">建议要求：' + esc(String(p.rules).slice(0, 140)) + (p.rules.length > 140 ? '…' : '') + '</div>' : '')
        + (p.state === 'pending'
          ? '<div class="pf-row" style="margin-top:8px;gap:8px"><button class="btn sm primary" type="button" data-a="accept">采纳并生效</button>'
            + '<button class="btn sm" type="button" data-a="reject">驳回</button>'
            + '<span class="hint">采纳后进生效清单，可继续编辑；驳回不删除记录</span></div>' : '')
        + '</div>';
    }).join('');
  }
  function renderStats() {
    const el = q('rwStats');
    if (el) el.innerHTML = ST.state ? statChips() : '';
    const dEl = q('rwDiscover');
    if (dEl) { dEl.disabled = ST.discoverRunning || !(ST.state && ST.state.engine && ST.state.engine.qodercli); dEl.textContent = ST.discoverRunning ? '归纳中…' : '从历史总结新分类'; }
    const dn = q('rwDiscoverNote');
    if (dn && ST.state && ST.state.engine && !ST.state.engine.qodercli) dn.textContent = '（本机引擎未就绪，暂不能归纳）';
    else if (dn) dn.textContent = '';
  }
  function render() {
    renderStats(); renderList(); renderProposals();
    const s = ST.state;
    const card = q('rwProposalCard');
    if (card) card.hidden = !ST.loaded;
    const tCard = q('rwTestCard');
    if (tCard) tCard.hidden = !ST.loaded;
  }

  /* ---------------- 编辑器取值 ---------------- */
  function editorVals(rootEl) {
    const f = k => rootEl.querySelector('[data-f="' + k + '"]');
    const v = k => { const el = f(k); return el ? el.value : ''; };
    const tri = k => { const x = v(k); return x === 'on' ? true : x === 'off' ? false : null; };
    const id = (ST.editing && ST.editing.id) || '';
    const engine = v('engine') === 'cloud' ? 'cloud' : 'local';
    const cloudAck = engine === 'cloud' && !!(f('cloudAck') && f('cloudAck').checked);
    ST.cloudAckDraft = !!(f('cloudAck') && f('cloudAck').checked);
    return {
      id: id || String(v('id') || '').trim(),
      name: String(v('name') || '').trim(),
      desc: String(v('desc') || '').trim(),
      criteria: String(v('criteria') || '').trim(),
      keywords: String(v('keywords') || '').split(/[、,，;；\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 16),
      rules: String(v('rules') || '').trim(),
      tone: TONES.indexOf(v('tone')) >= 0 ? v('tone') : '',
      maxChars: Math.min(Math.max(Number(v('maxChars')) || 200, 50), 600),
      act: {
        kb: tri('kb'), who: tri('who'),
        engine: engine, model: String(v('model') || '').trim(),
        temperature: v('temperature') === '' ? null : Number(v('temperature')),
        cloudAck: cloudAck
      }
    };
  }

  /* ---------------- 动作 ---------------- */
  function saveWf(rootEl) {
    const wf = editorVals(rootEl);
    if (!wf.id) { flash('id 必填：2–32 位小写字母/数字/下划线', true); return Promise.resolve(); }
    if (!wf.name) { flash('类名必填', true); return Promise.resolve(); }
    if (wf.act.engine === 'cloud' && !wf.act.cloudAck) {
      flash('选了云端引擎必须勾选确认：该类建议正文将出机到百炼', true);
      return Promise.resolve();
    }
    ST.busy = 'wfsave'; render();
    return S.bridge.post('/reply/workflow', { wf: wf }).then(function (j) {
      ST.busy = ''; ST.editing = null; ST.cloudAckDraft = false;
      if (!j || !j.ok) throw new Error((j && j.note) || '保存失败');
      ST.state = j.state;
      flash('已保存：' + j.wf.name + '（下一轮分类按新清单跑）');
      render();
    }).catch(function (e) { ST.busy = ''; flash('保存失败：' + errNote(e), true); render(); });
  }
  async function delWf(id) {
    const ok = await OWGlass.confirm({
      title: '删除分类「' + id + '」？',
      message: '已按它分类的会话会在下一轮重判。',
      okText: '删除',
      tone: 'danger'
    });
    if (!ok) return;
    S.bridge.post('/reply/workflow/del', { id: id }).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '删除失败');
      ST.state = j.state;
      flash('已删除：' + id);
      render();
    }).catch(function (e) { flash('删除失败：' + errNote(e), true); });
  }
  async function resetWf(id) {
    const ok = await OWGlass.confirm({
      title: '恢复「' + id + '」为内置默认？',
      message: '关键词 / 判据 / 要求 / 引擎配置全部回到出厂（含停用云端出机）。',
      okText: '恢复默认',
      tone: 'danger'
    });
    if (!ok) return;
    S.bridge.post('/reply/workflow/reset', { id: id }).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '恢复失败');
      ST.state = j.state;
      flash('已恢复内置默认');
      render();
    }).catch(function (e) { flash('恢复失败：' + errNote(e), true); });
  }
  function toggleWf(w) {
    S.bridge.post('/reply/workflow', { wf: Object.assign({}, w, { enabled: !w.enabled }) }).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '操作失败');
      ST.state = j.state;
      flash(j.wf.enabled ? '已启用：' + j.wf.name : '已停用：' + j.wf.name + '（归它的会话下一轮重判）');
      render();
    }).catch(function (e) { flash('操作失败：' + errNote(e), true); });
  }
  function proposalAct(id, state) {
    S.bridge.post('/reply/workflow/proposal', { id: id, state: state }).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '操作失败');
      ST.state = j.stateView;
      flash(state === 'accepted' ? '已采纳：' + id + ' 进生效清单' : '已驳回：' + id);
      render();
    }).catch(function (e) { flash('操作失败：' + errNote(e), true); });
  }
  function runDiscover() {
    ST.discoverRunning = true; render();
    S.bridge.post('/reply/workflows/discover', {}).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '启动失败');
      flash('归纳已启动：扫近期候选线程（本机模型），完成后自动刷新提案区');
    }).catch(function (e) { flash('归纳启动失败：' + errNote(e), true); ST.discoverRunning = false; render(); });
  }
  function runTest(withModel) {
    const text = (q('rwTestText').value || '').trim();
    if (!text) { flash('先粘贴一句对方消息', true); return; }
    const note = q('rwTestNote'); const out = q('rwTestOut');
    if (withModel) note.textContent = '本机模型判定中…（约 15–60 秒）';
    else note.textContent = '';
    out.innerHTML = '';
    S.bridge.post('/reply/workflows/test', { text: text, withModel: withModel === true }, withModel ? 150000 : undefined).then(function (j) {
      note.textContent = '';
      if (!j || !j.ok) throw new Error((j && j.note) || '试跑失败');
      const rows = [];
      const r = j.rule;
      rows.push('<div class="rs">规则层：' + (r
        ? '<span class="tag green">' + esc(r.wfName || r.wf) + '</span>（命中关键词，零成本）'
        : '<span class="tag b">未命中</span>（进模型队列）') + '</div>');
      if (j.model) {
        const m = j.model;
        rows.push('<div class="rs" style="margin-top:4px">本机模型：' + (m.ok
          ? '<span class="tag green">' + esc(m.wfName || m.wf) + '</span>' + (m.confidence ? ' · 置信 ' + esc(m.confidence) : '') + (m.reason ? ' · ' + esc(m.reason) : '') + (m.ms ? ' · ' + Math.round(m.ms / 1000) + 's' : '')
          : '<span class="tag red">' + esc(m.code || 'fail') + '</span> ' + esc(m.note || '')) + '</div>');
      }
      out.innerHTML = rows.join('');
    }).catch(function (e) {
      note.textContent = '';
      out.innerHTML = '<div class="rs"><span class="tag red">失败</span> ' + esc(errNote(e)) + '</div>';
    });
  }

  /* ---------------- 事件 ---------------- */
  /* ---------------- AI 上下文与判定（原系统设置「待回复与上下文」分区） ---------------- */
  const CTX = { cfg: null, kb: null, org: null, busy: '', msg: null };
  const CO_SAMPLE = '{"customers":{"示例客户":{"items":[{"dept":"交付部","name":"张三","title":"交付经理","contact":"钉钉：张三"}]}}}';

  function ctxMsg() {
    return CTX.msg ? '<span class="pf-note" style="color:' + (CTX.msg.ok ? 'var(--green)' : '#e11d48') + '">' + esc(CTX.msg.t) + '</span>' : '';
  }
  function loadCtx() {
    return Promise.all([S.bridge.get('/config'), S.bridge.get('/kb/config'), S.bridge.get('/custorg')]).then(function (r) {
      CTX.cfg = r[0] && r[0].ok ? r[0] : null;
      CTX.kb = r[1] && r[1].ok ? r[1] : null;
      CTX.org = r[2] && r[2].ok ? r[2] : null;
      renderCtx();
    }).catch(function () { renderCtx(); });
  }
  function renderCtx() {
    const root = q('rwCtxBody');
    if (!root) return;
    if (!CTX.cfg) { root.innerHTML = '<div class="pf-note">本地桥离线，上下文配置不可用。</div>'; return; }
    const ra = CTX.cfg.replyAi || {};
    const c = ra.context || {}, d = ra.decision || {}, de = ra.decisionEngine || {};
    const kb = c.kb || {};
    const modeVal = ['auto', 'on', 'off'].indexOf(d.mode) >= 0 ? d.mode : 'auto';
    const picked = kb.sources || [];
    const enabledSources = (((CTX.kb || {}).kb || {}).sources || []).filter(function (s) { return s.enabled; });
    const srcRows = enabledSources.length ? enabledSources.map(function (s) {
      const on = picked.indexOf(s.id) >= 0;
      return '<tr><td><div><b>' + esc(s.name) + '</b><div class="rs mono">' + esc(s.type) + ' · ' + esc(s.id) + '</div></div></td>'
        + '<td style="text-align:right"><label class="st-sw"><input type="checkbox" data-rkbs="' + esc(s.id) + '"' + (on ? ' checked' : '') + (kb.enabled ? '' : ' disabled') + '/></label></td></tr>';
    }).join('') : '<tr><td class="pf-note">暂无已启用的知识库源。先到 <a href="kb.html">知识库</a> 启用并测试源，再回来勾选。</td><td></td></tr>';
    const org = CTX.org || { customers: [] };
    const orgRows = (org.customers || []).map(function (cu) {
      return '<tr><td><b>' + esc(cu.name || cu.key) + '</b> <span class="mono" style="color:var(--ink-4);font-size:var(--fs-meta)">' + esc(cu.key) + '</span>'
        + '<div class="rs">' + (cu.items || []).map(function (r) { return esc([r.dept, r.name, r.title].filter(Boolean).join(' · ')); }).filter(Boolean).join('；') + '</div></td>'
        + '<td class="mono" style="text-align:right">' + esc(String(cu.rows || 0)) + ' 行</td></tr>';
    }).join('');
    const num = function (k, v, min, max) {
      return '<input data-rkc="' + k + '" type="number" min="' + min + '" max="' + max + '" value="' + esc(String(v != null ? v : '')) + '" style="width:110px;font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px"/>';
    };
    root.innerHTML =
      '<div class="st-row"><div><b>知识库产品资料检索</b><div class="rs">开启后按会话名查已勾选的知识库源，命中片段注入建议生成</div></div>'
      + '<div><label class="st-sw"><input type="checkbox" data-rkc="kben"' + (kb.enabled ? ' checked' : '') + '/>' + (kb.enabled ? '启用' : '停用') + '</label></div><span></span></div>'
      + '<div class="st-row"><div><b>参与检索的源</b><div class="rs">只列「知识库」里已启用的源；全部不勾＝不做 KB 检索</div></div>'
      + '<div><table class="st-users" style="max-width:520px"><tbody>' + srcRows + '</tbody></table></div><span></span></div>'
      + '<div class="st-row"><div><b>命中片段上限</b><div class="rs">每次生成注入的 KB 片段数（0–8）</div></div><div>' + num('maxKbHits', c.maxKbHits != null ? c.maxKbHits : 3, 0, 8) + '</div><span></span></div>'
      + '<div class="st-row"><div><b>上下文总字数上限</b><div class="rs">画像＋组织＋找人＋KB 合计截断长度（400–6000 字符）</div></div><div>' + num('maxChars', c.maxChars != null ? c.maxChars : 1600, 400, 6000) + '</div><span></span></div>'
      + '<h3 style="margin-top:18px;font-size:var(--fs-body)">待回复判定（百炼决策模型）</h3>'
      + '<div class="sub">按会话指纹缓存；判定层只发对方最后一条（≤' + esc(String(d.maxMsgChars != null ? d.maxMsgChars : 400)) + ' 字）与会话元数据，不落盘、不进日志；建议正文仍由本机引擎生成。</div>'
      + '<div class="st-row"><div><b>判定引擎</b><div class="rs">' + esc(modeVal === 'off' ? '已关停，按规则层判定'
        : (de.ready ? 'bl + API Key + 业务空间齐备' : (de.note || '未就绪，当前按规则层判定')))
      + (de.workspaceId ? ' · 空间 <span class="mono">' + esc(de.workspaceId) + '</span>' : '') + '</div></div>'
      + '<div>' + (modeVal === 'off' ? '<span class="tag b">已关停</span>'
        : (de.ready ? '<span class="tag green">就绪</span>' : '<span class="tag amber">规则层兜底</span>')) + '</div><span></span></div>'
      + '<div class="st-row"><div><b>启用方式</b><div class="rs">自动＝bl / Key / 空间齐备即启用；强制开启在缺件时会失败并按退避重试</div></div>'
      + '<div><select data-rkd="mode" class="fld-sel" style="font:inherit;font-size:var(--fs-body);border:1px solid var(--line);border-radius:8px;padding:5px 8px;width:110px">'
      + ['auto', 'on', 'off'].map(function (v) { return '<option value="' + v + '"' + (modeVal === v ? ' selected' : '') + '>' + ({ auto: '自动', on: '强制开启', off: '关停' })[v] + '</option>'; }).join('')
      + '</select></div><span></span></div>'
      + '<div class="st-row"><div><b>百炼业务空间 ID</b><div class="rs">端点按空间隔离，API Key 须属于同一空间。密钥用 <code>bl auth login --api-key</code> 录入，本页面不收密钥</div></div>'
      + '<div><input data-rkd="workspaceId" value="' + esc(d.workspaceId || '') + '" placeholder="llm-xxxxxxxxxxxxxxxx" spellcheck="false"/></div><span></span></div>'
      + '<div class="st-row"><div><b>每轮判定上限</b><div class="rs">新候选最多判定几条（0–20）；指纹命中缓存后稳态不再调用</div></div>'
      + '<div>' + num('maxPerTick', d.maxPerTick != null ? d.maxPerTick : 6, 0, 20) + '</div><span></span></div>'
      + '<div class="pf-row" style="margin-top:8px"><button class="btn sm primary" type="button" data-rwctx="save"' + (CTX.busy ? ' disabled' : '') + '>' + (CTX.busy === 'save' ? '保存中…' : '保存上下文与判定') + '</button>' + ctxMsg() + '</div>'
      + '<h3 style="margin-top:18px;font-size:var(--fs-body)">客户组织架构</h3>'
      + '<div class="sub">粘贴 JSON 或 CSV / TSV 文本导入（CSV 表头须含「客户」列）。存 <code>data/cust_org.json</code>（仓库外 · 0600），生成建议时按客户键注入「该客户该找谁」。同名客户重复导入＝替换该客户。含真人姓名，只经本机回环桥读写。</div>'
      + ((org.customers || []).length
        ? '<table class="st-users" style="max-width:640px"><thead><tr><th>客户</th><th style="text-align:right">条目数</th></tr></thead><tbody>' + orgRows + '</tbody></table>'
        : '<div class="pf-note">尚未导入任何组织架构。</div>')
      + '<textarea data-co="text" rows="5" spellcheck="false" placeholder="' + esc(CO_SAMPLE) + '" style="width:100%;margin-top:8px;font:inherit;font-size:var(--fs-meta)" aria-label="组织架构导入内容"></textarea>'
      + '<div class="pf-row" style="margin-top:6px;gap:8px">'
      + '<button class="btn sm primary" type="button" data-co="import"' + (CTX.busy ? ' disabled' : '') + '>' + (CTX.busy === 'custorg' ? '导入中…' : '导入') + '</button>'
      + '<button class="btn sm danger" type="button" data-coclear="1"' + (CTX.busy ? ' disabled' : '') + '>清空全部</button>'
      + ctxMsg() + '</div>';
  }
  function readCtx() {
    const root = q('rwCtxBody');
    const put = function (v, min, max) { const n = Number(v); return isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : undefined; };
    const kben = root.querySelector('[data-rkc="kben"]');
    const sources = [];
    root.querySelectorAll('[data-rkbs]').forEach(function (i) { if (i.checked) sources.push(i.dataset.rkbs); });
    const val = function (k) { const el = root.querySelector('[data-rkc="' + k + '"]'); return el ? el.value : ''; };
    const dval = function (k) { const el = root.querySelector('[data-rkd="' + k + '"]'); return el ? el.value : ''; };
    return {
      context: {
        kb: { enabled: !!(kben && kben.checked), sources: sources },
        maxKbHits: put(val('maxKbHits'), 0, 8),
        maxChars: put(val('maxChars'), 400, 6000)
      },
      decision: { mode: dval('mode') || 'auto', workspaceId: dval('workspaceId').trim(), maxPerTick: put(val('maxPerTick'), 0, 20) }
    };
  }
  function saveCtx() {
    CTX.busy = 'save'; CTX.msg = null; renderCtx();
    S.bridge.put('/config', { replyAi: readCtx() }, 10000).then(function (j) {
      CTX.busy = '';
      CTX.msg = j && j.ok ? { ok: true, t: '已保存，下次聚合生效' } : { ok: false, t: (j && j.note) || '保存失败' };
      if (j && j.ok) return loadCtx();
      renderCtx();
    });
  }
  function custorgImport() {
    const ta = q('rwCtxBody').querySelector('[data-co="text"]');
    const text = ta ? ta.value : '';
    if (!text.trim()) { CTX.msg = { ok: false, t: '先粘贴 JSON 或 CSV 文本' }; renderCtx(); return; }
    CTX.busy = 'custorg'; CTX.msg = null; renderCtx();
    S.bridge.post('/custorg/import', { text: text }).then(function (j) {
      CTX.busy = '';
      if (j && j.ok) {
        CTX.msg = { ok: true, t: '已导入 ' + j.added + ' 行 · 覆盖 ' + j.convs + ' 个客户 · 共 ' + j.total + ' 行' };
        return loadCtx();
      }
      CTX.msg = { ok: false, t: (j && j.note) || '导入失败' };
      renderCtx();
    });
  }
  function custorgClear() {
    const sure = window.OWGlass ? window.OWGlass.confirm({
      title: '清空客户组织架构数据？', message: '全部客户组织架构数据将被清除，该操作不可恢复。', okText: '清空', tone: 'danger'
    }) : Promise.resolve(window.confirm('清空客户组织架构数据？'));
    sure.then(function (ok) {
      if (!ok) return;
      CTX.busy = 'custorg'; CTX.msg = null; renderCtx();
      S.bridge.post('/custorg/clear', {}).then(function (j) {
        CTX.busy = '';
        CTX.msg = j && j.ok ? { ok: true, t: '已清空' } : { ok: false, t: (j && j.note) || '清除失败' };
        if (j && j.ok) return loadCtx();
        renderCtx();
      });
    });
  }

  function onRootClick(e) {
    const btn = e.target.closest('button[data-a], a[data-a]');
    if (!btn) return;
    const a = btn.getAttribute('data-a');
    const itemEl = btn.closest('[data-wf]');
    const propEl = btn.closest('[data-prop]');
    if (a === 'edit' && itemEl) {
      const id = itemEl.getAttribute('data-wf');
      const w = ((ST.state && ST.state.wfs) || []).filter(x => x.id === id)[0];
      if (!w) return;
      ST.editing = JSON.parse(JSON.stringify(w));
      ST.cloudAckDraft = !!(w.act && w.act.cloudAck);
      render();
    } else if (a === 'cancel') {
      ST.editing = null; ST.cloudAckDraft = false; render();
    } else if (a === 'save' && itemEl) {
      saveWf(itemEl);
    } else if (a === 'del' && itemEl) {
      delWf(itemEl.getAttribute('data-wf'));
    } else if (a === 'reset' && itemEl) {
      resetWf(itemEl.getAttribute('data-wf'));
    } else if (a === 'toggle' && itemEl) {
      const id = itemEl.getAttribute('data-wf');
      const w = ((ST.state && ST.state.wfs) || []).filter(x => x.id === id)[0];
      if (w) toggleWf(w);
    } else if (a === 'accept' && propEl) {
      proposalAct(propEl.getAttribute('data-prop'), 'accepted');
    } else if (a === 'reject' && propEl) {
      proposalAct(propEl.getAttribute('data-prop'), 'rejected');
    }
  }
  function onRootChange(e) {
    const el = e.target;
    if (!el || !el.getAttribute) return;
    if (el.getAttribute('data-f') === 'engine') {
      /* 引擎切换时显隐云端专属行（模型/温度/确认勾选） */
      const wrap = el.closest('.rw-editor') || document;
      wrap.querySelectorAll('.rw-cloud-only').forEach(function (x) { x.hidden = el.value !== 'cloud'; });
    }
  }
  function bind() {
    const root = document.querySelector('.wrap') || document;
    root.addEventListener('click', onRootClick);
    root.addEventListener('change', onRootChange);
    root.addEventListener('click', function (e) {
      const c = e.target.closest ? e.target.closest('[data-rwctx],[data-co],[data-coclear]') : null;
      if (!c) return;
      if (c.dataset.rwctx === 'save') { saveCtx(); return; }
      if (c.dataset.co === 'import') { custorgImport(); return; }
      if (c.dataset.coclear) custorgClear();
    });
    root.addEventListener('change', function (e) {
      const el = e.target;
      if (!el || !el.getAttribute || el.getAttribute('data-rkc') !== 'kben') return;
      const wrap = q('rwCtxBody');
      if (wrap) wrap.querySelectorAll('[data-rkbs]').forEach(function (x) { x.disabled = !el.checked; });
      const l = el.closest('label');
      if (l && l.lastChild) l.lastChild.textContent = el.checked ? '启用' : '停用';
    });
    const refresh = q('rwRefresh');
    if (refresh) refresh.addEventListener('click', function () { load(); });
    const nw = q('rwNew');
    if (nw) nw.addEventListener('click', function () {
      ST.editing = { id: '', name: '', enabled: true, keywords: [], act: { engine: 'local', cloudAck: false } };
      ST.cloudAckDraft = false;
      render();
      const el = q('rwList').querySelector('[data-wf="__new__"] [data-f="id"]');
      if (el) el.focus();
    });
    const dsc = q('rwDiscover');
    if (dsc) dsc.addEventListener('click', runDiscover);
    const tr = q('rwTestRule');
    if (tr) tr.addEventListener('click', function () { runTest(false); });
    const tm = q('rwTestModel');
    if (tm) tm.addEventListener('click', function () { runTest(true); });
    /* SSE：归纳完成 / 提案流转 → 防抖重拉 */
    if (S.bridgeEvents) {
      S.bridgeEvents('reply-workflows', debounce(function () {
        ST.discoverRunning = false;
        load(true);
      }, 600));
    }
  }
  let debT = null;
  function debounce(fn, ms) {
    return function () {
      clearTimeout(debT);
      debT = setTimeout(fn, ms);
    };
  }

  function init() {
    bind();
    load();
    loadCtx();
  }
  /* 走公共壳 boot（侧栏/顶栏/⌘K/登录门禁）：直接 DOMContentLoaded 起页会漏掉整站骨架 */
  S.boot(init);
})();
