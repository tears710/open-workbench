/* ============================================================
 * 日周报 report.html —— 日报 Tab：当日草稿查看 / 修改保存 / 定时任务状态 / 提前触发
 *                     周报 Tab：钉钉文档空间「双周报」目录 + 正文预览 / 整篇编辑写回 +
 *                              PPL 核对面板（CRM 商务项目 × 本期日报）+ 云资源环比快照
 * 数据：本地桥 GET /report/state · /report/automations · /report/weeklies · /report/weekly
 *      · /report/ppl-review · /report/cloud-metrics
 *      POST /report/save|draft|send|weekly-save|weekly-send|ppl-ai|ppl-refresh
 * 仅在线：桥离线时只给启动提示（不读快照）。写只改白名单 5 字段，日期恒北京今日；
 * 提交链路不在这里实现——「提前发送」「立即生成双周报」只触发 ECS 定时任务（同一 RunNow 通道）。
 * PPL AI：显式点击才调模型（QoderCLI 优先 / DashScope 兜底），只产建议；客户名须命中核对清单，
 * 结果绑定正文 contentHash，保存写回 / 重新匹配后失效。右侧卡片收起状态存 localStorage。
 * 周报写回：baseHash 冲突检查 → 服务端本地备份 → dws 覆盖 → 回读校验；周五 17:00 自动生成会覆盖。
 * 轮询：触发后每 18s 对账 state / 周报目录（最多 10 次），用户正在编辑时不重建表单（防丢焦点）。
 * 双周报正文由服务端原样下发 markdown，这里 esc 先行渲染（白名单去壳 span/br，链接仅放行 http(s)）。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('rpRoot');
  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const MAX_TEXT = 4000;
  const ROWS = [
    { k: 'topic', t: '日报主题', line: true, ph: '一句话概括今天的重点' },
    { k: 'followup', t: '关键阶段目标跟进', ph: '进展 / 结论 / 下一步' },
    { k: 'opportunity', t: '新方案 · 新商机拓展', ph: '客户 / 方案 / 阶段 / 规模量级（不报价）' },
    { k: 'risk', t: '重大问题 · 风险', ph: '问题、影响面、需要的支持' },
    { k: 'other', t: '其他（思考 / 竞对等）', ph: '可选' }
  ];
  const JOBS = {
    draft: { t: '日报初稿', d: '每日 19:00 · 汇总当日工作痕迹生成 AI 表格草稿' },
    submit: { t: '日报提交', d: '每日 23:15 · 把当日最终内容提交为 OA 日志并同步群卡片' },
    weekly: { t: '双周报', d: '每周五 17:00 · 由已提交日报自动汇总生成；页面可编辑写回，下次自动生成会覆盖；可点「立即生成双周报」提前触发' }
  };
  const ST = {
    state: null, stErr: '', autos: null, autosErr: '', autosAt: '',
    busy: '', flash: null, dirty: {}, cool: {}, poll: null, coolPaint: false,
    tab: 'daily', weeklies: null, wErr: '', wAt: '', wBusy: '',
    doc: null, docErr: '', docBusy: '',
    ed: null, ppl: null, pplErr: '', pplAt: '', pplBusy: '', pplPost: false,
    pplAi: null, pplAiBusy: false, pplAiErr: '', pplSel: {}, pplAiSeq: 0,
    cloud: null, cloudErr: '', cloudBusy: false,
    rwSend: false, rwPoll: null, rwCoolPaint: false
  };
  /* 右侧卡片收起态（localStorage 记住；重绘后由 syncCols 补回按钮） */
  const COL_KEY = 'sa.report.col';
  const COL_CARDS = { rpSub: 'sub', rpJobs: 'dailyJobs', rwList: 'list', rwPpl: 'ppl', rwCloud: 'cloud', rwJobs: 'rwJobs' };
  let COL = {};
  try { COL = JSON.parse(localStorage.getItem(COL_KEY) || '{}') || {}; } catch (e) { COL = {}; }
  function colOn(k) { return !!COL[k]; }
  function syncCols() {
    Object.keys(COL_CARDS).forEach(function (id) {
      const card = document.getElementById(id);
      if (!card) return;
      const k = COL_CARDS[id];
      card.classList.toggle('is-col', colOn(k));
      const head = Array.prototype.find.call(card.children, function (c) { return c && c.classList && c.classList.contains('rp-h'); });
      if (!head) return;
      let b = head.querySelector('[data-a="col"]');
      if (!b) {
        b = document.createElement('button');
        b.type = 'button'; b.dataset.a = 'col';
        head.appendChild(b);
      }
      b.className = 'card-col' + (colOn(k) ? ' on' : '');
      b.dataset.col = k;
      b.setAttribute('aria-expanded', colOn(k) ? 'false' : 'true');
      b.title = colOn(k) ? '展开' : '收起';
      b.textContent = colOn(k) ? '▸' : '▾';
    });
  }
  function toggleCol(k) {
    COL[k] = !COL[k];
    try { localStorage.setItem(COL_KEY, JSON.stringify(COL)); } catch (e) { /* 隐私模式忽略 */ }
    syncCols();
  }

  /* ---------------- 通用 ---------------- */
  function bjFmt(iso) {
    const t = Date.parse(String(iso || ''));
    if (!isFinite(t)) return '';
    const d = new Date(t + 8 * 3600 * 1000), p = n => String(n).padStart(2, '0');
    return p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  function rel(iso) { const r = S.relAge(iso); return r.text === '—' ? '' : r.text; }
  function flash(kind, text) { ST.flash = kind ? { kind: kind, text: text } : null; }
  function coolLeft(op) { const left = (ST.cool[op] || 0) - Date.now(); return left > 0 ? left : 0; }
  function coolText() {
    const a = coolLeft('draft'), b = coolLeft('send');
    if (!a && !b) return '';
    const fmt = ms => Math.ceil(ms / 1000) + 's';
    return '刚触发过，' + (a ? '初稿 ' + fmt(a) : '') + (a && b ? ' · ' : '') + (b ? '提交 ' + fmt(b) : '') + ' 后可再试';
  }
  function rwCoolText() {
    const w = coolLeft('weekly-send');
    return w ? '刚触发过，' + Math.ceil(w / 1000) + 's 后可再试' : '';
  }
  function dirtyCount() { return Object.keys(ST.dirty).length; }
  function btn(a, t, cls, dis) {
    return '<button class="btn' + (cls ? ' ' + cls : '') + '" type="button" data-a="' + a + '"' + (dis ? ' disabled' : '') + '>' + t + '</button>';
  }

  /* ---------------- 双周报正文：极简 markdown 渲染 ----------------
   * esc 先行（正文来自钉钉文档，历史篇里混着手写 HTML）。白名单去壳只处理实测出现的
   * <span style="color:#xxx"> / <br>（esc 前精确匹配），其余 HTML 一律以转义文本显示；
   * 链接 / 图片仅放行 http(s)，其余退化为纯文本。支持：标题 #~#### / 粗体 / 无序列表（含
   * - [ ] 复选框、4 空格一级嵌套）/ 引用 / 分隔线 / 管道表格 / 普通段落。 */
  function preClean(s) {
    return String(s || '')
      .replace(/<span\s+style="color:\s*(?:#[0-9a-fA-F]{3,6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\));?\s*">/gi, '')
      .replace(/<\/span>/gi, '')
      .replace(/<br\s*\/?>/gi, ' ');
  }
  function mdInline(raw) {
    let t = esc(preClean(raw));
    t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_, alt, u) {
      return /^https?:\/\//i.test(u) ? '<a href="' + u + '" target="_blank" rel="noopener">［图］' + (alt || '查看原图') + '</a>' : (alt || '');
    });
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_, txt, u) {
      return /^https?:\/\//i.test(u) ? '<a href="' + u + '" target="_blank" rel="noopener">' + txt + '</a>' : txt;
    });
    return t;
  }
  function mdCells(row) { return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
  function mdLite(md) {
    const lines = String(md || '').split('\n');
    const isBlank = function (l) { return /^\s*$/.test(l); };
    const isSpecial = function (l) {
      return /^#{1,4}\s/.test(l) || /^\s*(?:-{3,}|\*{3,})\s*$/.test(l) || /^\s*>/.test(l) || /^\s*\|/.test(l) || /^(\s*)[-*]\s+/.test(l);
    };
    const out = [];
    for (let i = 0; i < lines.length;) {
      const l = lines[i];
      if (isBlank(l)) { i++; continue; }
      let m;
      if ((m = /^(#{1,4})\s+(.+)$/.exec(l))) { const n = m[1].length + 2; out.push('<h' + n + '>' + mdInline(m[2]) + '</h' + n + '>'); i++; continue; }
      if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr/>'); i++; continue; }
      if (/^\s*>\s?/.test(l)) {
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out.push('<blockquote>' + buf.map(mdInline).join('<br/>') + '</blockquote>'); continue;
      }
      if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
        const head = mdCells(rows[0]), body = rows.slice(2).map(mdCells);
        out.push('<table class="rw-tb"><thead><tr>' + head.map(function (c) { return '<th>' + mdInline(c) + '</th>'; }).join('') + '</tr></thead><tbody>'
          + body.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + mdInline(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>');
        continue;
      }
      if ((m = /^(\s*)[-*]\s+(.+)$/.exec(l))) {
        const lv = Math.min(Math.ceil(m[1].length / 4), 3);
        let txt = m[2], glyph = '·';
        const cb = /^\[([ xX])\]\s*(.*)$/.exec(txt);
        if (cb) { glyph = cb[1] === ' ' ? '☐' : '☑'; txt = cb[2]; }
        out.push('<div class="rw-li lv' + lv + '"><span class="rw-b">' + glyph + '</span><span>' + mdInline(txt) + '</span></div>');
        i++; continue;
      }
      const buf = [];
      while (i < lines.length && !isBlank(lines[i]) && !isSpecial(lines[i])) { buf.push(lines[i]); i++; }
      out.push('<p>' + buf.map(mdInline).join('<br/>') + '</p>');
    }
    return out.join('');
  }

  /* ---------------- 渲染 ---------------- */
  function paintFlash() {
    const el = document.getElementById('rpFlash');
    if (!el) return;
    const f = ST.flash;
    el.innerHTML = f ? '<div class="rp-flash ' + f.kind + '">' + S.svgIcon(f.kind === 'ok' ? 'shield' : 'plug') + '<div>' + f.text + '</div></div>' : '';
  }
  function dwsBanner() {
    const d = (ST.state || {}).dws;
    if (!d || d.ok) return '';
    return '<div class="rp-flash warn">' + S.svgIcon('plug') + '<div><b>本机 dws 未就绪</b>：' + esc(d.note || '读取失败')
      + (d.fix ? '<br/>修复：<code>' + esc(d.fix) + '</code> 后刷新本页' : '') + '</div></div>';
  }
  function formHtml() {
    const st = ST.state, rec = st.record;
    const dis = ST.busy ? ' disabled' : '';
    return ROWS.map(function (r) {
      const v = ST.dirty[r.k] != null ? ST.dirty[r.k] : String(rec[r.k] || '');
      return '<label class="fld"><span>' + esc(r.t) + '<i class="pf-note" style="font-style:normal"> · ≤' + MAX_TEXT + ' 字</i></span>'
        + (r.line
          ? '<input data-k="' + r.k + '" maxlength="' + MAX_TEXT + '" placeholder="' + esc(r.ph) + '" value="' + esc(v) + '"' + dis + '/>'
          : '<textarea data-k="' + r.k + '" maxlength="' + MAX_TEXT + '" placeholder="' + esc(r.ph) + '" rows="4"' + dis + '>' + esc(v) + '</textarea>')
        + '</label>';
    }).join('');
  }
  function paintDay() {
    const el = document.getElementById('rpDay');
    if (!el) return;
    const st = ST.state;
    if (ST.stErr && !st) { el.innerHTML = errCard('读取今日状态失败', esc(ST.stErr)) + '<div class="rp-acts" style="margin-top:10px">' + btn('refresh', '重试', '', ST.busy) + '</div>'; return; }
    if (!st) { el.innerHTML = '<div class="pf-note">读取中（AI 表格 + outbox，首次可能 10–30s）…</div>'; return; }
    if (!st.ok) {
      el.innerHTML = '<div class="rp-h"><h3>日周报</h3></div>' + errCard('尚未配置', esc(st.note || '')
        + '<br/>步骤：复制 <code>tools/daily_report.json.example</code> → <code>tools/daily_report.json</code>，填入 AI 表格 baseId / tableId / 字段映射与 ECS 任务信息，刷新本页。')
        + '<div class="rp-acts" style="margin-top:10px">' + btn('refresh', '刷新', '', ST.busy) + '</div>';
      return;
    }
    const rec = st.record, dwsOk = !!(st.dws && st.dws.ok);
    const acting = ST.busy === 'draft' || ST.busy === 'send';
    const h = '<div class="rp-h"><h3>今日日报 · ' + esc(st.today) + ' ' + (WD[st.weekday] || '') + '</h3>'
      + '<span class="rp-stat">' + (rec ? (rel(rec.modifiedAt) ? '表格草稿更新于 ' + esc(rel(rec.modifiedAt)) : '表格草稿已读取') : (dwsOk ? '今日尚无表格记录' : '表格记录不可读（dws 未就绪）')) + (dirtyCount() ? ' · 有 ' + dirtyCount() + ' 处未保存' : '') + '</span>'
      + '<span class="grow"></span><span class="rp-stat" id="rpCool">' + esc(coolText()) + '</span>'
      + '<div class="rp-acts">'
      + btn('draft', '立即生成初稿', '', ST.busy || coolLeft('draft'))
      + btn('send', '提前发送', 'primary', ST.busy || coolLeft('send'))
      + btn('refresh', '刷新', '', ST.busy)
      + '</div></div>'
      + dwsBanner()
      + (ST.poll ? '<div class="rp-poll"><span class="spin"></span><span>' + esc(ST.poll.note) + '（第 ' + ST.poll.n + ' / ' + ST.poll.max + ' 次对账，约 18s 一轮）</span></div>' : '');
    let body;
    if (!dwsOk) {
      body = '<div class="pf-note">dws 未就绪：当日草稿的查看与保存暂不可用（上面有修复指引，dws auth login 后刷新）。右侧定时任务与「提前触发」不受影响。</div>';
    } else if (!rec) {
      body = '<div class="rp-empty"><div class="pf-note">' + esc(st.recordNote || '今日尚无记录。') + '</div>'
        + (acting ? '' : '<div class="rp-acts">' + btn('draft', '立即生成初稿', 'primary', ST.busy) + btn('send', '直接提前发送', '', ST.busy || coolLeft('send')) + '</div>')
        + '<div class="pf-note">提交以 AI 表格当日记录的最新内容为准；表格里没有记录时提交会按远端任务自身的兜底逻辑处理。</div></div>';
    } else {
      const metas = [];
      if (rec.dept) metas.push('<span class="tag b">' + esc(rec.dept) + '</span>');
      if (rec.workStatus) metas.push('<span class="tag tbd">' + esc(rec.workStatus) + '</span>');
      body = (metas.length ? '<div class="rp-meta">' + metas.join('') + '<span class="pf-note">由定时任务维护，本页不可改</span></div>' : '')
        + '<div class="rp-flds">' + formHtml() + '</div>'
        + '<div class="rp-acts">' + btn('save', '保存修改到 AI 表格', 'primary', ST.busy)
        + btn('reload', '放弃修改', '', ST.busy || !dirtyCount())
        + '<span class="pf-note">保存即写回当日记录（先做 recordId 冲突检查，再回读校验）；「提前发送」以表格里的最终内容为准。</span></div>';
    }
    el.innerHTML = h + body;
  }
  function errCard(t, note) {
    return '<div class="rp-jd" style="margin-bottom:8px"><b style="color:#b91c1c">' + esc(t) + '</b></div><div class="pf-note">' + note + '</div>';
  }
  function statusTag(st) {
    const s = String(st || '');
    if (!s) return '<span class="tag tbd">未运行</span>';
    if (s === 'success' || s === 'ok' || s === 'succeeded') return '<span class="tag green">success</span>';
    if (/fail|error/.test(s)) return '<span class="tag red">' + esc(s) + '</span>';
    return '<span class="tag amber">' + esc(s) + '</span>';
  }
  function paintSub() {
    const el = document.getElementById('rpSub');
    if (!el) return;
    const st = ST.state;
    let body;
    if (!st) body = '<div class="pf-note">读取中…</div>';
    else if (!st.ok) body = '<div class="pf-note">未配置。</div>';
    else if (st.submittedNote) body = errCard('outbox 读取失败', esc(st.submittedNote) + '<br/><span class="pf-note">只影响这里的显示，不影响提交链路。</span>');
    else if (st.submitted && st.submitted.n) {
      const it = st.submitted.items[0];
      body = '<div class="rp-sub-ok">' + S.svgIcon('shield') + '<div><b>今日已提交</b><div class="pf-note">'
        + esc(bjFmt(it.time)) + (it.title ? ' · ' + esc(it.title) : '') + '</div></div></div>'
        + '<div class="pf-note">23:15 的提交任务与「提前发送」都有 outbox 去重，不会重复发送。</div>';
    } else body = '<div><b>今日尚未提交</b></div><div class="pf-note">23:15 自动提交（当日为工作日时）；也可以现在就用「提前发送」。</div>';
    el.innerHTML = '<div class="rp-h"><h3>提交状态</h3><span class="rp-stat">日志 outbox</span></div>' + body;
    syncCols();
  }
  function paintJobs() {
    const el = document.getElementById('rpJobs');
    if (!el) return;
    let body;
    if (ST.autosErr) body = errCard('读取定时任务失败（SSH）', esc(ST.autosErr)) + '<div class="rp-acts" style="margin-top:8px">' + btn('refreshJobs', '重试', '', ST.busy) + '</div>';
    else if (!ST.autos) body = '<div class="pf-note">读取中（SSH → ECS）…</div>';
    else body = ST.autos.jobs.map(function (j) {
      const info = JOBS[j.key] || {};
      return '<div class="rp-jrow"><div class="rp-j1"><b>' + esc(j.name || info.t || j.key) + '</b>'
        + (j.key === 'weekly' ? '<span class="tag tbd">自动生成</span>' : (j.enabled ? '<span class="tag green">启用</span>' : '<span class="tag red">停用</span>'))
        + '</div>'
        + '<div class="rp-jm">' + statusTag(j.lastStatus)
        + (j.lastAt ? '<span>最近 ' + esc(rel(j.lastAt) || '') + '</span>' : '')
        + (j.nextAt ? '<span>下次 ' + esc(bjFmt(j.nextAt)) + '</span>' : '')
        + (j.cond ? '<span>' + esc(j.cond) + '</span>' : '') + '</div>'
        + '<div class="rp-jd">' + esc((info.d || '') + (j.key === 'draft' ? '；可点「立即生成初稿」提前触发' : j.key === 'submit' ? '；可点「提前发送」提前触发' : '')) + '</div></div>';
    }).join('');
    el.innerHTML = '<div class="rp-h"><h3>定时任务</h3><span class="rp-stat">' + (ST.autosAt ? '读取于 ' + esc(rel(ST.autosAt)) : '') + '</span>'
      + '<span class="grow"></span><button class="btn sm" type="button" data-a="refreshJobs"' + (ST.busy ? ' disabled' : '') + '>刷新</button></div>' + body;
    syncCols();
  }
  /* ---------------- 周报 Tab 渲染 ---------------- */
  function paintTabs() {
    const el = document.getElementById('rpTabs');
    if (!el) return;
    el.innerHTML = [['daily', '日报 · 今日'], ['weekly', '周报 · 双周']].map(function (p) {
      return '<button class="rp-tab' + (ST.tab === p[0] ? ' on' : '') + '" type="button" data-a="tab" data-tab="' + p[0] + '">' + p[1] + '</button>';
    }).join('');
    const d = root.querySelector('[data-pane="daily"]'), w = root.querySelector('[data-pane="weekly"]');
    if (d) d.hidden = ST.tab !== 'daily';
    if (w) w.hidden = ST.tab !== 'weekly';
  }
  function paintList() {
    const el = document.getElementById('rwList');
    if (!el) return;
    const h = '<div class="rp-h"><h3>历史双周报</h3><span class="rp-stat">' + (ST.wAt ? '读取于 ' + esc(rel(ST.wAt)) : '钉钉文档空间') + '</span><span class="grow"></span>'
      + (ST.weeklies && ST.weeklies.folder ? '<a class="btn sm" href="' + S.safeUrl(ST.weeklies.folder.url) + '" target="_blank" rel="noopener">打开文件夹</a>' : '')
      + '<button class="btn sm" type="button" data-a="rwList"' + (ST.wBusy ? ' disabled' : '') + '>刷新</button></div>';
    let body;
    if (ST.wErr) {
      body = errCard('读取双周报目录失败', esc(ST.wErr))
        + (/weekly|daily_report|未配置/.test(ST.wErr) ? '<div class="pf-note">在 <code>tools/daily_report.json</code> 增加 <code>weekly.folderId / weekly.workspaceId</code>（见 .example 的 weekly 段）。</div>' : '');
    } else if (!ST.weeklies) body = '<div class="pf-note">读取中（钉钉文档空间目录）…</div>';
    else if (!ST.weeklies.items.length) body = '<div class="pf-note">目录为空。</div>';
    else body = '<div class="rw-list">' + ST.weeklies.items.map(function (it) {
      return '<button class="rw-item' + (ST.doc && ST.doc.nodeId === it.nodeId ? ' on' : '') + '" type="button" data-a="openDoc" data-node="' + esc(it.nodeId) + '">'
        + '<b>' + esc(it.name || it.nodeId) + '</b>'
        + '<span class="pf-note">' + (it.updated ? '更新 ' + esc(bjFmt(it.updated)) : (it.created ? '创建 ' + esc(bjFmt(it.created)) : ' ')) + '</span>'
        + '</button>';
    }).join('') + '</div>'
      + (ST.wBusy ? '<div class="pf-note">刷新中…</div>' : '')
      + (ST.weeklies.hasMore ? '<div class="pf-note">目录项较多：仅显示最近 50 篇。</div>' : '');
    el.innerHTML = h + body;
    syncCols();
  }
  /* ---------------- 周报正文：编辑 / 写回 ---------------- */
  function rwDirty() { return !!(ST.ed && ST.ed.on && ST.ed.ta && ST.ed.ta.value !== ST.ed.original); }
  function edVal() { return ST.ed && ST.ed.ta ? ST.ed.ta.value : (ST.ed ? ST.ed.text : ''); }
  function edStatText() {
    if (!ST.ed || !ST.ed.on) return '';
    return ST.docBusy === 'save' ? '写回中（overwrite → 回读校验）…'
      : '编辑中 · ' + edVal().length + ' 字' + (rwDirty() ? ' · 有未保存修改' : ' · 与文档一致');
  }
  function paintDocHead() {
    const el = document.getElementById('rwDocH');
    if (!el) return;
    const d = ST.doc;
    if (!d) { el.innerHTML = ''; return; }
    const ed = !!(ST.ed && ST.ed.on), dis = ST.docBusy ? ' disabled' : '';
    const acts = ed
      ? btn('rwSave', '保存到钉钉文档', 'primary', ST.docBusy || !rwDirty())
        + btn('rwDiscard', '放弃修改', '', ST.docBusy)
        + btn('rwDoc', '载入最新', '', ST.docBusy)
      : btn('rwEdit', '编辑', 'primary', ST.docBusy || !d.editable)
        + '<a class="btn sm" href="' + S.safeUrl(d.url) + '" target="_blank" rel="noopener">在钉钉中打开</a>'
        + '<button class="btn sm" type="button" data-a="rwDoc"' + dis + '>刷新正文</button>';
    el.innerHTML = '<div class="rp-h"><h3>' + esc(d.name || '双周报') + '</h3>'
      + '<span class="rp-stat" id="rwEdStat">' + esc(ed ? edStatText() : (d.at ? '读取于 ' + rel(d.at) : '')) + '</span><span class="grow"></span>'
      + '<span class="rp-acts">' + acts + '</span></div>'
      + (ed ? '<div class="pf-note">整篇覆盖写回钉钉文档：保存前自动本地备份（tools/weekly_backups/），保存后回读校验；下方 PPL / 云资源面板可「插入」到光标处。周五 17:00 自动生成会覆盖本文档。</div>' : '');
  }
  function paintDoc() {
    paintDocHead();
    const el = document.getElementById('rwDocB');
    if (!el) return;
    const d = ST.doc;
    if (ST.docErr && !d) { el.innerHTML = errCard('正文读取失败', esc(ST.docErr)) + '<div class="rp-acts" style="margin-top:8px">' + btn('rwDoc', '重试', '', ST.docBusy) + '</div>'; return; }
    if (!d) {
      el.innerHTML = (ST.docBusy ? '<div class="rp-poll"><span class="spin"></span><span>读取正文中（钉钉文档，约几秒）…</span></div>'
        : '<div class="rp-empty"><div class="pf-note">从右侧「历史双周报」选一篇打开：正文可整篇编辑并写回钉钉文档（保存前自动备份、保存后回读校验）；表格与历史手写格式以降级形式预览。</div>'
        + '<div class="pf-note">双周报由 ECS 定时任务（周五 17:00）自动汇总生成，编辑写回会被下一次自动生成覆盖，请留意时机。</div></div>');
      return;
    }
    if (ST.ed && ST.ed.on) {
      if (!ST.ed.ta) {
        el.innerHTML = '<textarea id="rwTa" class="rw-edit" spellcheck="false" aria-label="双周报正文 markdown">' + esc(ST.ed.text) + '</textarea>'
          + '<div class="pf-note">markdown 原样编辑（标题 / 列表 / 表格 / 引用行内标记与文档双向一致）；右侧面板的「插入」会加到光标处。</div>';
        ST.ed.ta = document.getElementById('rwTa');
      }
      return;
    }
    el.innerHTML = '<div class="rw-md">' + mdLite(d.markdown) + '</div>'
      + (d.truncated ? '<div class="pf-note">正文超长已截断，页面不支持编辑写回，完整内容请「在钉钉中打开」。</div>' : '');
  }

  /* ---------------- 正文插入（面板 → 编辑区） ---------------- */
  function sectionEdit(md, headingRe, block, replaceRe) {
    const lines = String(md).split('\n');
    let h = -1;
    for (let i = 0; i < lines.length; i++) if (/^#{1,6}\s/.test(lines[i]) && headingRe.test(lines[i])) { h = i; break; }
    if (h < 0) return null;
    let end = lines.length;
    for (let i = h + 1; i < lines.length; i++) if (/^#{1,6}\s/.test(lines[i])) { end = i; break; }
    if (replaceRe) {
      for (let i = h + 1; i < end; i++) {
        if (replaceRe.test(lines[i])) return lines.slice(0, i).concat(block.split('\n')).concat(lines.slice(i + 1)).join('\n');
      }
    }
    return lines.slice(0, end).concat([''].concat(block.split('\n'))).concat(lines.slice(end)).join('\n');
  }
  function insertAtCursor(ta, text) {
    const v = ta.value, s = ta.selectionStart == null ? v.length : ta.selectionStart, e2 = ta.selectionEnd == null ? s : ta.selectionEnd;
    const before = v.slice(0, s), after = v.slice(e2);
    let ins = text;
    if (before && !/\n$/.test(before)) ins = '\n' + ins;
    if (after && !/^\n/.test(after)) ins = ins + '\n';
    ta.value = before + ins + after;
    ta.selectionStart = ta.selectionEnd = (before + ins).length;
    ta.focus();
  }
  /* 插入目标小节：AI 建议 / PPL 手动 / 云资源共用（标题不命中时退光标处） */
  const INS_SECS = {
    ppl: { re: /重要市场\s*PPL|PPL\s*新增及转化/, label: 'PPL 小节' },
    key: { re: /重点客户项目进展|客户项目进展/, label: '重点客户小节' },
    api: { re: /大模型\s*API|GPU\s*训推/, label: '大模型 API 小节' }
  };
  /* mode: 'cloud' 优先替换「云资源用量环比」小节内的待补充更新；ppl/key/api 追加到对应小节末尾；否则光标处 */
  function insertText(text, mode) {
    const d = ST.doc;
    if (!d || !d.editable) { flash('err', '当前没有可编辑的正文（先打开一篇双周报；超长文档不支持编辑）。'); paint(); paintFlash(); return; }
    if (!ST.ed || !ST.ed.on) { ST.ed = { on: true, original: d.markdown, text: d.markdown, ta: null }; paintDoc(); }
    const ta = ST.ed.ta;
    if (!ta) return;
    let done = false, where = '';
    if (mode === 'cloud') {
      const rep = sectionEdit(ta.value, /云资源用量环比/, text, /^\s*待补充更新[。.]?\s*$/);
      if (rep != null) { ta.value = rep; done = true; where = '（替换「待补充更新」）'; }
    } else if (INS_SECS[mode]) {
      const rep = sectionEdit(ta.value, INS_SECS[mode].re, text, null);
      if (rep != null) { ta.value = rep; done = true; where = '（' + INS_SECS[mode].label + '末尾）'; }
    }
    if (!done) { insertAtCursor(ta, text); where = '（光标处）'; }
    ST.ed.text = ta.value;
    paintDocHead();
    flash('ok', '已插入到编辑区' + where + '——确认后点「保存到钉钉文档」写回。');
    paintFlash();
  }
  /* 批量插入：按目标小节分组（同节合并），标题缺失的退光标处 */
  function insertMany(blocks) {
    const d = ST.doc;
    if (!d || !d.editable) { flash('err', '当前没有可编辑的正文（先打开一篇双周报；超长文档不支持编辑）。'); paint(); paintFlash(); return; }
    if (!blocks.length) return;
    if (!ST.ed || !ST.ed.on) { ST.ed = { on: true, original: d.markdown, text: d.markdown, ta: null }; paintDoc(); }
    const ta = ST.ed.ta;
    if (!ta) return;
    const groups = {}, rest = [], where = [];
    blocks.forEach(function (b) {
      if (INS_SECS[b.mode]) (groups[b.mode] = groups[b.mode] || []).push(b.text);
      else rest.push(b.text);
    });
    Object.keys(groups).forEach(function (mode) {
      const text = groups[mode].join('\n');
      const rep = sectionEdit(ta.value, INS_SECS[mode].re, text, null);
      if (rep != null) { ta.value = rep; where.push(INS_SECS[mode].label); }
      else rest.push(text);
    });
    if (rest.length) insertAtCursor(ta, rest.join('\n'));
    ST.ed.text = ta.value;
    paintDocHead();
    flash('ok', '已插入 ' + blocks.length + ' 条到编辑区' + (where.length ? '（' + where.join('、') + '）' : '（光标处）') + '——确认后点「保存到钉钉文档」写回。');
    paintFlash();
  }
  function enterEdit() {
    const d = ST.doc;
    if (!d || !d.editable) return;
    ST.ed = { on: true, original: d.markdown, text: d.markdown, ta: null };
    flash(null, ''); paintDoc();
  }
  function discardEdit() {
    if (!ST.ed || !ST.ed.on) return;
    if (rwDirty() && !window.confirm('放弃当前编辑内容（尚未写回钉钉文档）？')) return;
    ST.ed = null; flash(null, ''); paintDoc();
  }
  function doRwSave() {
    const d = ST.doc;
    if (!d || !ST.ed || !ST.ed.on) return;
    const md = edVal();
    if (!md.trim()) { flash('warn', '正文为空，已拒绝写回（如需清空文档请直接在钉钉文档操作）。'); paintFlash(); paintDocHead(); return; }
    if (md === ST.ed.original) { flash('warn', '没有需要保存的改动。'); paintFlash(); return; }
    if (!window.confirm('用当前编辑内容整篇覆盖钉钉文档「' + d.name + '」？\n\n· 保存前自动备份现文档（本地 tools/weekly_backups/，留最近 20 份）\n· 保存后回读校验；文档若被外部更新会先提示冲突\n· 周五 17:00 自动生成任务会覆盖本文档，临近周五请谨慎')) return;
    ST.ed.text = md; ST.docBusy = 'save'; paintDocHead();
    S.bridge.post('/report/weekly-save', { node: d.nodeId, markdown: md, baseHash: d.contentHash }, 180000).then(function (j) {
      ST.docBusy = '';
      if (!j || !j.ok) {
        if (j && j.code === 'conflict' && j.doc) {
          ST.doc = j.doc; ST.ed.ta = null; ST.ed.text = md; /* 保留编辑内容；载入新 baseHash 后可再次保存 */
          flash('warn', esc(j.note));
        } else flash('err', '写回失败：' + esc((j && j.note) || '本地桥不可达'));
        paintFlash(); paintDoc(); return;
      }
      ST.doc = j.doc || d;
      ST.ed = null;
      resetPplAi();
      flash(j.verified || j.normalized ? 'ok' : 'warn', esc(j.note || '已写回') + (j.backup ? '（备份 ' + esc(j.backup) + '）' : ''));
      paintFlash(); paintDoc();
      loadWeeklies(true);
    });
  }

  /* ---------------- 双周报提前生成（同日报「提前发送」：确认 → 触发 → 冷却 → 对账） ---------------- */
  function rwItemMap(list) {
    const m = {};
    ((list && list.ok && list.items) || []).forEach(function (it) {
      m[it.nodeId] = { name: it.name, updated: String(it.updated || '') };
    });
    return m;
  }
  function rwHit(before, list) {
    const items = (list && list.items) || [];
    for (let i = 0; i < items.length; i++) {
      const b = before[items[i].nodeId];
      if (!b || String(items[i].updated || '') !== b.updated) return items[i];
    }
    return null;
  }
  function doRwSend() {
    if (ST.rwSend) return;
    const dirty = !!(ST.ed && ST.ed.on && rwDirty());
    if (!window.confirm('确认现在提前生成双周报？\n\n与周五 17:00 定时任务同一链路：远端汇总本期已提交日报，生成 / 更新钉钉文档空间「双周报」里的文档，约 1–3 分钟。\n'
      + '若本期文档已存在，会被新内容覆盖（手动编辑写回的内容也会被覆盖）。\n'
      + (dirty ? '\n注意：你还有未保存的正文修改，本次生成不会包含它们；生成后不要把旧编辑内容保存回去。' : ''))) return;
    flash(null, '');
    ST.rwSend = true; paintRwJobs();
    const ready = ST.weeklies && ST.weeklies.ok ? Promise.resolve(ST.weeklies) : loadWeeklies(false);
    ready.then(function (base) {
      if (!base || !base.ok) {
        ST.rwSend = false;
        flash('err', '读取双周报目录失败，未触发（无法对账生成结果）：' + esc((base && base.note) || '本地桥不可达'));
        paint(); return;
      }
      const before = rwItemMap(base);
      S.bridge.post('/report/weekly-send', {}, 120000).then(function (j) {
        ST.rwSend = false;
        if (j && j.ok) {
          applyCool('weekly-send', 5 * 60 * 1000);
          flash('ok', esc(j.note || '已触发双周报生成'));
          startRwPoll(before);
        } else if (!handleCool(j, 'weekly-send')) flash('err', '触发失败：' + esc((j && j.note) || '本地桥不可达'));
        paint();
      });
    });
  }
  function startRwPoll(before) {
    stopRwPoll();
    ST.rwPoll = { n: 0, max: 10, note: '远端正在生成双周报（约 1–3 分钟）' };
    ST.rwPoll.timer = setInterval(function () {
      const p = ST.rwPoll;
      if (!p) return;
      p.n++;
      S.bridge.get('/report/weeklies?fresh=1', 120000).then(function (j) {
        if (ST.rwPoll !== p) return;
        if (j && j.ok) {
          const hit = rwHit(before, j);
          if (hit) {
            ST.weeklies = j; ST.wAt = j.at; ST.wErr = '';
            stopRwPoll();
            const isNew = !before[hit.nodeId];
            const editing = !!(ST.ed && ST.ed.on);
            flash('ok', '双周报已' + (isNew ? '生成' : '更新') + '：' + esc(hit.name)
              + (editing ? '（当前处于编辑态，正文未自动刷新；点「载入最新」查看，勿把旧内容保存回去）' : ''));
            paintList(); paintRwJobs();
            if (!editing && ST.doc && ST.doc.nodeId === hit.nodeId) openDoc(hit.nodeId, true);
            loadJobs(true);
            return;
          }
        }
        if (p.n >= p.max) {
          flash('warn', '触发已发出，但 ' + p.max + ' 次对账内目录未出现更新。可在钉钉文档空间确认，或稍后点「刷新」。');
          stopRwPoll(); paint();
        } else paintRwJobs();
      });
    }, 18000);
    paintRwJobs();
  }
  function stopRwPoll() {
    if (ST.rwPoll && ST.rwPoll.timer) clearInterval(ST.rwPoll.timer);
    ST.rwPoll = null;
  }

  /* ---------------- PPL 核对面板 ---------------- */
  function fmtMoney(n) { return n == null ? '' : (n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + '万' : String(n)); }
  function hitByName(n) {
    const rv = ST.ppl && ST.ppl.review;
    return rv ? (rv.hits || []).filter(function (h) { return h.name === n; })[0] : null;
  }
  function pplBlock(h) {
    const items = h.items.slice(0, 3).map(function (x) { return x.date.slice(5) + ' ' + x.text; }).join('；');
    let out = '- ' + h.name + (h.full && h.full !== h.name ? '（' + h.full + '）' : '') + '：' + items;
    if (h.projects.length) {
      out += '\n    - CRM PPL：' + h.projects.slice(0, 4).map(function (p) {
        return p.name + '｜' + (p.stage || '—') + (p.price != null ? '｜' + fmtMoney(p.price) : '') + (p.created ? '｜' + p.created + ' 建档' : '');
      }).join('；');
    }
    return out;
  }
  /* ---------------- PPL AI 插入建议（只改编辑区，不直接写文档） ---------------- */
  function resetPplAi() { ST.pplAi = null; ST.pplAiErr = ''; ST.pplSel = {}; ST.pplAiSeq++; }
  function pplAiUsable() {
    return !!(ST.pplAi && ST.pplAi.ok && ST.doc && ST.pplAi.nodeId === ST.doc.nodeId && ST.pplAi.contentHash === ST.doc.contentHash);
  }
  function pplAiFor(name) {
    if (!pplAiUsable()) return null;
    return (ST.pplAi.items || []).filter(function (x) { return x.name === name; })[0] || null;
  }
  function pplSelCount() { return Object.keys(ST.pplSel).filter(function (k) { return ST.pplSel[k]; }).length; }
  function pplAiInsList() {
    if (!pplAiUsable()) return [];
    const rv = ST.ppl && ST.ppl.review, order = {};
    ((rv && rv.hits) || []).forEach(function (h, i) { order[h.name] = i; });
    return (ST.pplAi.items || []).filter(function (x) { return x.action === 'insert' && x.text; })
      .sort(function (a, b) { return (order[a.name] == null ? 999 : order[a.name]) - (order[b.name] == null ? 999 : order[b.name]); });
  }
  function pplSecLabel(s) {
    return s === 'ppl' ? '重要市场 PPL' : s === 'key' ? '重点客户项目进展' : s === 'api' ? '大模型 API / GPU' : '光标处';
  }
  function pplAiBlock(ai) {
    const ins = ai.action === 'insert';
    return '<div class="rw-ai ' + (ins ? 'ins' : 'skip') + '">'
      + '<div class="rw-ai-h">' + (ins ? '<span class="tag green">建议插入</span><span class="tag b">P' + ai.priority + '</span>'
        : '<span class="tag tbd">建议跳过</span>')
      + (ins ? '<span class="rw-ai-sec">→ ' + esc(pplSecLabel(ai.section)) + '</span>' : '')
      + '</div>'
      + (ai.reason ? '<div class="rw-ai-reason">' + esc(ai.reason) + '</div>' : '')
      + (ins && ai.text ? '<pre class="rw-ai-text">' + esc(ai.text) + '</pre>' : '')
      + '</div>';
  }
  function pplHitHtml(h) {
    const ai = pplAiFor(h.name);
    const picked = !!ST.pplSel[h.name];
    const aiTag = ai
      ? (ai.action === 'insert' ? '<span class="tag green">AI 推荐 P' + ai.priority + '</span>' : '<span class="tag tbd">AI 建议跳过</span>')
      : (pplAiUsable() ? '<span class="tag tbd">AI 未给结论</span>' : '');
    const aiLabel = ai && ai.action === 'insert' ? '按 AI 插入' : (ST.pplAiBusy ? '分析中…' : 'AI 建议插入');
    return '<div class="rw-hit' + (picked ? ' pick' : '') + '">'
      + '<div class="rp-j1"><label class="rw-pick" title="勾选后可批量插入"><input type="checkbox" data-a="pplPick" data-name="' + esc(h.name) + '"' + (picked ? ' checked' : '') + '/><span>选择</span></label>'
      + '<b>' + esc(h.name) + '</b><span class="tag tbd">' + h.items.length + ' 条日报</span>' + aiTag + '<span class="grow"></span>'
      + '<button class="btn sm' + (ai && ai.action === 'insert' ? ' primary' : '') + '" type="button" data-a="pplAiIns" data-name="' + esc(h.name) + '"'
      + (ST.pplAiBusy || ST.pplBusy ? ' disabled' : '') + '>' + aiLabel + '</button>'
      + '<button class="btn sm" type="button" data-a="pplIns" data-name="' + esc(h.name) + '">手动插入</button></div>'
      + h.items.slice(0, 3).map(function (x) { return '<div class="rw-snip">' + esc(x.date.slice(5)) + ' · ' + esc(x.text.slice(0, 120)) + '</div>'; }).join('')
      + h.projects.slice(0, 4).map(function (p) {
        return '<div class="rw-snip proj">PPL · ' + esc(p.name) + '｜' + esc(p.stage || '—') + (p.price != null ? '｜' + fmtMoney(p.price) : '') + (p.created ? '｜' + esc(p.created) : '') + '</div>';
      }).join('')
      + (ai ? pplAiBlock(ai) : '')
      + '</div>';
  }
  function paintPpl() {
    const el = document.getElementById('rwPpl');
    if (!el) return;
    const d = ST.doc, okAi = pplAiUsable();
    const canAi = !!(d && ST.ppl && ST.ppl.ok && ST.ppl.review && ST.ppl.review.hits.length);
    const aiLabel = ST.pplAiBusy ? 'AI 分析中…' : (okAi ? '重新分析' : 'AI 分析本期');
    const h = '<div class="rp-h"><h3>PPL 核对</h3><span class="rp-stat">CRM 商务项目 × 本期日报</span><span class="grow"></span>'
      + btn('pplAi', aiLabel, 'sm', !canAi || ST.pplAiBusy || ST.pplBusy || ST.pplPost)
      + btn('pplReload', '重新匹配', 'sm', ST.pplBusy || !d)
      + btn('pplRefresh', ST.pplPost ? '刷新中…' : '刷新 CRM PPL', 'sm', ST.pplPost)
      + '</div>';
    let body;
    if (!d) body = '<div class="pf-note">先在右侧「历史双周报」打开一篇，按该篇周期核对。</div>';
    else if (ST.pplBusy) body = '<div class="rp-poll"><span class="spin"></span><span>核对中（本期日报 outbox + PPL 匹配，约 10–30s）…</span></div>';
    else if (ST.pplPost) body = '<div class="rp-poll"><span class="spin"></span><span>本机拉取鲲鹏 CRM PPL（约 1–3 分钟，与自动更新同通道）…</span></div>';
    else if (ST.pplErr) body = errCard('核对失败', esc(ST.pplErr));
    else if (!ST.ppl) body = '<div class="pf-note">准备中…</div>';
    else if (!ST.ppl.ok) body = errCard('无法核对', esc(ST.ppl.note || ''));
    else {
      const rv = ST.ppl.review, c = rv.counts, pj = ST.ppl.ppl || {};
      const dates = rv.reports.dates || [];
      const selN = pplSelCount(), aiIns = pplAiInsList();
      body = '<div class="pf-note">周期 ' + esc(rv.period.start) + ' → ' + esc(rv.period.end)
        + ' · 日报 ' + rv.reports.n + ' 份' + (dates.length ? '（' + esc(dates[dates.length - 1]) + ' ~ ' + esc(dates[0]) + '）' : '')
        + ' · PPL ' + (pj.total || 0) + ' 条' + (pj.fetchedAt ? '（数据 ' + esc(String(pj.fetchedAt).slice(0, 16)) + '）' : '——暂无数据，先点「刷新 CRM PPL」')
        + '</div>'
        + '<div class="rp-meta" style="margin:8px 0"><span class="tag green">命中 ' + c.hits + '</span>'
        + '<span class="tag amber">本期无 PPL ' + c.gaps + '</span><span class="tag b">新建档 ' + c.newProjects + '</span>'
        + '<span class="grow"></span>'
        + (selN ? btn('pplInsSel', '插入选中 ' + selN, 'sm') : '')
        + (aiIns.length ? btn('pplAiInsAll', '插入 AI 推荐 ' + aiIns.length, 'sm primary') : '')
        + (rv.hits.length ? btn('pplInsAll', '全部插入', 'sm') : '') + '</div>'
        + (ST.pplAiBusy ? '<div class="rp-poll"><span class="spin"></span><span>AI 分析中（优先 QoderCLI，约 10–60s）…</span></div>' : '')
        + (ST.pplAiErr ? '<div class="rw-ai err">AI 分析失败：' + esc(ST.pplAiErr) + '</div>' : '')
        + (okAi ? '<div class="rw-ai-sum">AI ' + esc(ST.pplAi.model || '') + ' · 建议插入 ' + (ST.pplAi.counts.insert || 0)
          + ' · 跳过 ' + (ST.pplAi.counts.skip || 0) + (ST.pplAi.counts.missing ? ' · 未结论 ' + ST.pplAi.counts.missing : '')
          + (ST.pplAi.at ? ' · ' + esc(rel(ST.pplAi.at) || '') : '') + (ST.pplAi.note ? ' · ' + esc(ST.pplAi.note) : '') + '</div>' : '')
        + (rv.hits.length ? rv.hits.map(pplHitHtml).join('') : '<div class="pf-note">本期日报按客户词典未命中任何客户（词典 = 客户池 + 简称映射 + 别名表）。</div>')
        + (rv.gaps.length ? '<div class="rw-snip">日报提及但 CRM 无在管项目：' + rv.gaps.map(function (g) { return esc(g.name); }).join('、') + '</div>' : '')
        + (rv.newProjects.length ? '<div class="rw-snip">周期内 CRM 新建档：' + rv.newProjects.slice(0, 8).map(function (p) { return esc(p.customer + '·' + p.name); }).join('、') + (rv.newProjects.length > 8 ? ' 等 ' + rv.newProjects.length + ' 条' : '') + '</div>' : '')
        + '<div class="pf-note">匹配口径：日报按段归属到段内最早出现的客户关键词，歧义名不猜；摘要为节选，以原文为准。AI 建议需人工确认后再插入正文。</div>';
    }
    el.innerHTML = h + body;
    syncCols();
  }
  function doPplAi(fresh, cb) {
    if (ST.pplAiBusy) return;
    const d = ST.doc;
    if (!d) return;
    if (!fresh && pplAiUsable()) { if (cb) cb(ST.pplAi); return; }
    if (!window.confirm((ST.pplAi ? '重新分析会再次调用 AI。\n\n' : '调用 AI 分析本期 PPL？\n\n')
      + 'AI 读取本期双周报正文与本页核对结果（客户名 / 日报节选 / 项目阶段金额），优先走本机 QoderCLI（免 Key），否则走 DashScope。\n'
      + '只产插入建议，不会自动改文档。')) return;
    const seq = ST.pplAiSeq;
    ST.pplAiBusy = true; ST.pplAiErr = ''; paintPpl();
    S.bridge.post('/report/ppl-ai', { node: d.nodeId, fresh: !!fresh }, 240000).then(function (j) {
      ST.pplAiBusy = false;
      if (ST.pplAiSeq !== seq || !ST.doc || ST.doc.nodeId !== d.nodeId) { paintPpl(); return; }
      if (j && j.ok) { ST.pplAi = j; ST.pplAiErr = ''; }
      else { ST.pplAi = null; ST.pplAiErr = (j && j.note) || '本地桥不可达'; }
      paintPpl();
      if (cb) cb(j && j.ok ? j : null);
    });
  }
  function applyPplAi(h, ai) {
    if (!ai) { flash('warn', 'AI 未给「' + esc(h.name) + '」结论，可手动插入。'); paintFlash(); return; }
    if (ai.action !== 'insert') {
      flash('warn', 'AI 建议不插入「' + esc(h.name) + '」：' + esc(ai.reason || '无理由'));
      paintFlash(); return;
    }
    insertText(ai.text, ai.section || 'ppl');
  }
  function doPplAiIns(name) {
    const h = hitByName(name);
    if (!h) return;
    const ai = pplAiFor(name);
    if (ai) { applyPplAi(h, ai); return; }
    doPplAi(false, function (data) {
      const got = data && (data.items || []).filter(function (x) { return x.name === name; })[0];
      if (!got) { flash('warn', data ? 'AI 未给「' + esc(name) + '」结论，可手动插入。' : 'AI 分析失败，可手动插入或稍后重试。'); paintFlash(); return; }
      applyPplAi(h, got);
    });
  }
  function doPplAiAll() {
    const list = pplAiInsList();
    if (!list.length) { flash('warn', 'AI 暂无推荐插入项（先做「AI 分析本期」）。'); paintFlash(); return; }
    insertMany(list.map(function (x) { return { text: x.text, mode: x.section }; }));
  }
  function doPplInsSel() {
    const rv = ST.ppl && ST.ppl.review;
    const sel = ((rv && rv.hits) || []).filter(function (h) { return ST.pplSel[h.name]; });
    if (!sel.length) { flash('warn', '先勾选要插入的 PPL。'); paintFlash(); return; }
    insertMany(sel.map(function (h) { return { text: pplBlock(h), mode: 'ppl' }; }));
  }
  function togglePick(name, checked) {
    if (!name) return;
    if (checked) ST.pplSel[name] = true; else delete ST.pplSel[name];
    paintPpl();
  }
  function doPplRefresh() {
    if (ST.pplPost) return;
    ST.pplPost = true; flash(null, ''); paintPpl();
    S.bridge.post('/report/ppl-refresh', {}, 400000).then(function (j) {
      ST.pplPost = false;
      if (!j || !j.ok) flash('err', 'PPL 刷新失败：' + esc((j && j.note) || '本地桥不可达'));
      else flash('ok', esc(j.note || 'PPL 已刷新'));
      paintFlash();
      if (ST.doc) loadPpl(true); else paintPpl();
    });
  }

  /* ---------------- 云资源环比面板 ---------------- */
  function cloudBlock() {
    const c = ST.cloud;
    if (!c || !c.ok) return '';
    const lines = c.metrics.map(function (m) {
      const pct = m.pct == null ? '' : '，环比 ' + (m.pct >= 0 ? '+' : '') + m.pct.toFixed(1) + '%';
      return '- ' + m.label + '：' + m.latest + (m.unit || '')
        + (m.baseDay ? '，较 ' + m.baseDay.slice(5) + '（' + m.base + (m.unit || '') + '）' + pct : '')
        + (m.note ? '（' + m.note + '）' : '');
    });
    lines.push('', '> 数据来源：公共云产品资源管理看板（FBI），数据日期 ' + (c.dataDate || '—') + '，取数校验 ' + (c.verify || '—') + '。');
    return lines.join('\n');
  }
  function paintCloud() {
    const el = document.getElementById('rwCloud');
    if (!el) return;
    const c = ST.cloud;
    const h = '<div class="rp-h"><h3>云资源环比</h3><span class="rp-stat">' + (c && c.ok && c.dataDate ? '数据 ' + esc(c.dataDate) : 'FBI 看板数据') + '</span><span class="grow"></span>'
      + btn('cloud', '刷新', 'sm', ST.cloudBusy) + '</div>';
    let body;
    if (ST.cloudBusy) body = '<div class="rp-poll"><span class="spin"></span><span>读取数据…</span></div>';
    else if (ST.cloudErr) body = errCard('读取失败', esc(ST.cloudErr));
    else if (!c || !c.ok) body = '<div class="pf-note">' + esc((c && c.note) || '暂无数据：在 Qoder 会话用 fbi-dashboard-extract 取数落盘 tools/inbox/fbi_metrics.json 后点「刷新」。') + '</div>';
    else {
      body = '<div class="rw-cloud">' + c.metrics.map(function (m) {
        return '<div class="rw-cm"><b>' + esc(m.label) + '</b>'
          + '<span class="v">' + esc(m.latest) + esc(m.unit) + '</span>'
          + '<span class="' + (m.pct == null ? 'pf-note' : m.pct > 0 ? 'up' : m.pct < 0 ? 'down' : 'pf-note') + '">'
          + (m.pct == null ? '—' : (m.pct >= 0 ? '+' : '') + m.pct.toFixed(1) + '%') + '</span>'
          + '<span class="pf-note">' + esc((m.baseDay ? 'vs ' + m.baseDay.slice(5) + ' ' + m.base + (m.unit || '') : '') + (m.note ? ' · ' + m.note : '')) + '</span></div>';
      }).join('') + '</div>'
        + '<div class="rp-acts" style="margin-top:8px">' + btn('cloudIns', '插入到正文', 'sm primary')
        + '<span class="pf-note">' + esc('取数 ' + (c.fetchedAt || '—').slice(0, 16) + (c.verify ? ' · 校验 ' + c.verify : '') + (c.by ? ' · ' + c.by : '')) + '</span></div>';
    }
    el.innerHTML = h + body;
    syncCols();
  }
  function paintRwJobs() {
    const el = document.getElementById('rwJobs');
    if (!el) return;
    const h = '<div class="rp-h"><h3>双周报定时任务</h3><span class="rp-stat">ECS QoderWake</span><span class="grow"></span>'
      + '<span class="rp-stat" id="rwCool">' + esc(rwCoolText()) + '</span>'
      + btn('rwSend', ST.rwSend ? '触发中…' : '立即生成双周报', 'sm primary', ST.rwSend || coolLeft('weekly-send'))
      + '<button class="btn sm" type="button" data-a="refreshJobs"' + (ST.busy || ST.rwSend ? ' disabled' : '') + '>刷新</button></div>';
    let body;
    if (ST.autosErr) body = errCard('读取定时任务失败（SSH）', esc(ST.autosErr));
    else if (!ST.autos) body = '<div class="pf-note">读取中（SSH → ECS）…</div>';
    else {
      const j = (ST.autos.jobs || []).filter(function (x) { return x.key === 'weekly'; })[0];
      if (!j) body = '<div class="pf-note">远端未配置双周报触发器（daily_report.json remote.jobs.weekly）。</div>';
      else body = '<div class="rp-jrow"><div class="rp-j1"><b>' + esc(j.name || '双周报') + '</b>'
        + (j.enabled ? '<span class="tag green">启用</span>' : '<span class="tag red">停用</span>') + '<span class="tag tbd">自动生成</span></div>'
        + '<div class="rp-jm">' + statusTag(j.lastStatus)
        + (j.lastAt ? '<span>最近 ' + esc(rel(j.lastAt) || '') + '</span>' : '')
        + (j.nextAt ? '<span>下次 ' + esc(bjFmt(j.nextAt)) + '</span>' : '')
        + (j.cond ? '<span>' + esc(j.cond) + '</span>' : '') + '</div>'
        + '<div class="rp-jd">' + esc((JOBS.weekly && JOBS.weekly.d) || '') + '；生成的历史文档同步进右侧目录（远端任务写入钉钉文档空间）。</div></div>';
    }
    el.innerHTML = h + body
      + (ST.rwPoll ? '<div class="rp-poll"><span class="spin"></span><span>' + esc(ST.rwPoll.note)
        + '（第 ' + ST.rwPoll.n + ' / ' + ST.rwPoll.max + ' 次对账，约 18s 一轮）</span></div>' : '');
    syncCols();
  }
  function paint() { paintTabs(); paintFlash(); paintDay(); paintSub(); paintJobs(); paintList(); paintDoc(); paintPpl(); paintCloud(); paintRwJobs(); syncCols(); }

  /* ---------------- 数据加载 ---------------- */
  function loadState() {
    ST.busy = 'state'; paint();
    return S.bridge.get('/report/state', 120000).then(function (j) {
      ST.busy = '';
      if (j && j.ok) { ST.state = j; ST.stErr = ''; }
      else if (!j || !j.ok) { ST.stErr = (j && j.note) || '本地桥不可达'; }
      paint();
      return j;
    });
  }
  function loadJobs(fresh) {
    ST.busy = 'jobs'; paint();
    return S.bridge.get('/report/automations' + (fresh ? '?fresh=1' : ''), 150000).then(function (j) {
      ST.busy = '';
      if (j && j.ok) { ST.autos = j; ST.autosAt = j.at; ST.autosErr = ''; }
      else ST.autosErr = (j && j.note) || '失败';
      paint();
      return j;
    });
  }
  function loadWeeklies(fresh) {
    ST.wBusy = 'list'; paintList();
    return S.bridge.get('/report/weeklies' + (fresh ? '?fresh=1' : ''), 120000).then(function (j) {
      ST.wBusy = '';
      if (j && j.ok) { ST.weeklies = j; ST.wAt = j.at; ST.wErr = ''; }
      else ST.wErr = (j && j.note) || '本地桥不可达';
      paintList();
      return j;
    });
  }
  function openDoc(nodeId, fresh) {
    if (!nodeId || ST.docBusy) return;
    if (!ST.doc || ST.doc.nodeId !== nodeId) { ST.doc = null; ST.ppl = null; }
    resetPplAi();
    ST.docBusy = nodeId; ST.docErr = '';
    paintList(); paintDoc(); paintPpl();
    S.bridge.get('/report/weekly?node=' + encodeURIComponent(nodeId) + (fresh ? '&fresh=1' : ''), 120000).then(function (j) {
      ST.docBusy = '';
      if (j && j.ok) { ST.doc = j; ST.docErr = ''; }
      else ST.docErr = (j && j.note) || '读取失败';
      paintList(); paintDoc(); paintPpl();
      if (j && j.ok) loadPpl(false);
    });
  }
  function loadPpl(fresh) {
    const d = ST.doc;
    if (!d) { paintPpl(); return; }
    ST.pplBusy = 'load'; ST.pplErr = ''; paintPpl();
    S.bridge.get('/report/ppl-review?node=' + encodeURIComponent(d.nodeId) + (fresh ? '&fresh=1' : ''), 150000).then(function (j) {
      ST.pplBusy = '';
      if (j && j.ok) { ST.ppl = j; ST.pplAt = j.at; ST.pplErr = ''; resetPplAi(); }
      else { ST.ppl = null; ST.pplErr = (j && j.note) || '本地桥不可达'; }
      paintPpl();
    });
  }
  function loadCloud() {
    ST.cloudBusy = true; paintCloud();
    S.bridge.get('/report/cloud-metrics', 60000).then(function (j) {
      ST.cloudBusy = false;
      ST.cloud = j || { ok: false, note: '本地桥不可达' };
      paintCloud();
    });
  }

  /* ---------------- 动作 ---------------- */
  function collectCells() {
    const rec = (ST.state || {}).record || {};
    const cells = {}, changed = {};
    ROWS.forEach(function (r) {
      const el = root.querySelector('[data-k="' + r.k + '"]');
      if (!el) return;
      const v = el.value;
      if (v !== String(rec[r.k] || '')) { cells[r.k] = v; changed[r.k] = v; }
    });
    return { cells: cells, changed: changed };
  }
  function applyCool(op, ms) { ST.cool[op] = Date.now() + ms; }
  function handleCool(j, op) {
    if (j && !j.ok && j.code === 'cooldown' && j.remainMs) { applyCool(op, j.remainMs); paint(); return true; }
    return false;
  }
  function doSave() {
    const rec = ST.state && ST.state.record;
    if (!rec) { flash('err', '今日记录不存在，无法保存。'); paint(); return; }
    const got = collectCells();
    if (!Object.keys(got.cells).length) { flash('warn', '没有需要保存的改动。'); paint(); return; }
    ST.busy = 'save'; paint();
    S.bridge.post('/report/save', { recordId: rec.recordId, cells: got.cells }, 120000).then(function (j) {
      ST.busy = '';
      if (!j || !j.ok) {
        if (j && j.code === 'conflict' && j.record) {
          ST.state.record = j.record; /* 保留 dirty：用户可确认后再次保存 */
          flash('warn', esc(j.note));
        } else if (j && j.code === 'no_record') {
          ST.dirty = {}; flash('err', esc(j.note));
          loadState();
        } else {
          flash('err', '保存失败：' + esc((j && j.note) || '本地桥不可达'));
        }
        paint(); return;
      }
      ST.state.record = j.record || ST.state.record;
      ST.dirty = {};
      flash(j.verified ? 'ok' : 'warn', j.verified
        ? '已保存并回读校验一致 ✓'
        : '已提交保存，但回读校验不一致（表格字段可能有格式转换），请到 AI 表格核对。');
      paint();
    });
  }
  function doDraft() {
    const rec = ST.state && ST.state.record;
    if (rec || dirtyCount()) {
      if (!window.confirm('今日已有草稿内容' + (dirtyCount() ? '（且你还有未保存的修改）' : '')
        + '。重新生成初稿可能覆盖 AI 表格里的当日内容。\n\n继续触发初稿生成？')) return;
    }
    flash(null, '');
    ST.busy = 'draft'; paint();
    S.bridge.post('/report/draft', {}, 120000).then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        applyCool('draft', 5 * 60 * 1000);
        flash('ok', esc(j.note || '已触发初稿生成'));
        startPoll('draft');
      } else if (!handleCool(j, 'draft')) flash('err', '触发失败：' + esc((j && j.note) || '本地桥不可达'));
      paint();
    });
  }
  function doSend() {
    const warn = dirtyCount() ? '\n\n注意：你还有未保存的修改，本次提交以 AI 表格里的内容为准。' : '';
    if (!window.confirm('确认现在提前提交今日日报？\n\n提交链路与 23:15 定时任务完全一致：以 AI 表格当日记录最新内容为准，提交为 OA 日志并通知接收人 / 推送群卡片。\n提交后不可撤回；若今日已提交过，系统会自动拦截防重复。' + warn)) return;
    flash(null, '');
    ST.busy = 'send'; paint();
    S.bridge.post('/report/send', {}, 120000).then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        applyCool('send', 5 * 60 * 1000);
        flash('ok', esc(j.note || '已触发提交'));
        startPoll('send');
      } else if (j && j.code === 'already') {
        if (j.submitted) ST.state.submitted = j.submitted;
        flash('warn', esc(j.note));
      } else if (!handleCool(j, 'send')) flash('err', '触发失败：' + esc((j && j.note) || '本地桥不可达'));
      paint();
    });
  }
  function startPoll(kind) {
    stopPoll();
    ST.poll = { kind: kind, n: 0, max: 10, note: kind === 'draft' ? '远端正在生成初稿（约 1–3 分钟）' : '远端正在提交日报（约 1–3 分钟）' };
    ST.poll.timer = setInterval(function () {
      const p = ST.poll;
      if (!p) return;
      p.n++;
      S.bridge.get('/report/state', 120000).then(function (j) {
        if (ST.poll !== p) return;
        if (j && j.ok) {
          ST.state = j; ST.stErr = '';
          const done = p.kind === 'draft' ? !!j.record : !!(j.submitted && j.submitted.n);
          if (done) {
            flash('ok', p.kind === 'draft' ? '初稿已写入 AI 表格，可以直接修改了。' : '日报已提交，钉钉「日志」里可查看。');
            stopPoll(); loadJobs(true);
            return;
          }
        }
        if (p.n >= p.max) {
          flash('warn', '触发已发出，但 ' + p.max + ' 次对账内未看到结果。可在钉钉里确认，或稍后点「刷新」。');
          stopPoll();
        }
        paint();
      });
    }, 18000);
    paint();
  }
  function stopPoll() {
    if (ST.poll && ST.poll.timer) clearInterval(ST.poll.timer);
    ST.poll = null;
  }

  /* ---------------- Tab 切换（#weekly 与 hash 同步，可后退/直链） ---------------- */
  function setTab(t, viaHash) {
    ST.tab = t === 'weekly' ? 'weekly' : 'daily';
    if (!viaHash) {
      if (ST.tab === 'weekly') history.replaceState(null, '', '#weekly');
      else history.replaceState(null, '', location.pathname + location.search);
    }
    paintTabs();
    if (ST.tab === 'weekly') {
      if (!ST.weeklies && !ST.wBusy && !ST.wErr) loadWeeklies(false);
      if (!ST.cloud && !ST.cloudBusy) loadCloud();
      paintList(); paintDoc(); paintPpl(); paintCloud(); paintRwJobs();
    }
  }

  /* ---------------- 事件 ---------------- */
  function onClick(e) {
    const t = e.target.closest('[data-a]');
    if (!t || t.disabled) return;
    const a = t.dataset.a;
    if (a === 'col') toggleCol(t.dataset.col);
    else if (a === 'save') doSave();
    else if (a === 'draft') doDraft();
    else if (a === 'send') doSend();
    else if (a === 'tab') setTab(t.dataset.tab, false);
    else if (a === 'refresh') { flash(null, ''); loadState(); }
    else if (a === 'refreshJobs') { flash(null, ''); loadJobs(true); }
    else if (a === 'reload') { ST.dirty = {}; flash(null, ''); paint(); }
    else if (a === 'rwList') loadWeeklies(true);
    else if (a === 'rwEdit') enterEdit();
    else if (a === 'rwSave') doRwSave();
    else if (a === 'rwSend') doRwSend();
    else if (a === 'rwDiscard') discardEdit();
    else if (a === 'rwDoc') {
      if (ST.ed && ST.ed.on && rwDirty() && !window.confirm('重新载入最新正文会丢弃当前编辑内容，继续？')) return;
      ST.ed = null;
      if (ST.doc) openDoc(ST.doc.nodeId, true);
    }
    else if (a === 'pplRefresh') doPplRefresh();
    else if (a === 'pplReload') loadPpl(true);
    else if (a === 'pplAi') doPplAi(pplAiUsable());
    else if (a === 'pplAiIns') doPplAiIns(t.dataset.name);
    else if (a === 'pplAiInsAll') doPplAiAll();
    else if (a === 'pplPick') togglePick(t.dataset.name, t.checked);
    else if (a === 'pplInsSel') doPplInsSel();
    else if (a === 'pplIns') { const h = hitByName(t.dataset.name); if (h) insertText(pplBlock(h), 'ppl'); }
    else if (a === 'pplInsAll') {
      const rv = ST.ppl && ST.ppl.review;
      if (rv && rv.hits.length) insertText(rv.hits.map(pplBlock).join('\n'), 'ppl');
    }
    else if (a === 'cloud') loadCloud();
    else if (a === 'cloudIns') { if (ST.cloud && ST.cloud.ok) insertText(cloudBlock(), 'cloud'); }
    else if (a === 'openDoc') openDoc(t.dataset.node, false);
    else if (a === 'reping') start();
  }

  function mount() {
    root.innerHTML = '<div id="rpFlash"></div>'
      + '<div id="rpTabs" class="rp-tabs"></div>'
      + '<div data-pane="daily"><div class="rp-grid">'
      + '<section class="card pad rp-day" id="rpDay"></section>'
      + '<aside class="rp-side"><section class="card pad" id="rpSub"></section><section class="card pad" id="rpJobs"></section></aside></div></div>'
      + '<div data-pane="weekly" hidden><div class="rp-grid">'
      + '<section class="card pad" id="rwDoc"><div id="rwDocH"></div><div id="rwDocB"></div></section>'
      + '<aside class="rp-side"><section class="card pad" id="rwList"></section><section class="card pad" id="rwPpl"></section>'
      + '<section class="card pad" id="rwCloud"></section><section class="card pad" id="rwJobs"></section></aside></div></div>';
    root.addEventListener('click', onClick);
    root.addEventListener('input', function (e) {
      const k = e.target && e.target.dataset && e.target.dataset.k;
      if (k) { ST.dirty[k] = e.target.value; return; }
      if (e.target && e.target.id === 'rwTa' && ST.ed && ST.ed.on) {
        ST.ed.text = e.target.value;
        const st = document.getElementById('rwEdStat');
        if (st) st.textContent = edStatText();
      }
    });
    window.addEventListener('hashchange', function () { setTab(location.hash === '#weekly' ? 'weekly' : 'daily', true); });
    setTab(location.hash === '#weekly' ? 'weekly' : 'daily', true);
    paint();
    loadState();
    loadJobs(false);
    /* 冷却倒计时：仅更新文字；归零后重绘一次以恢复按钮可用态 */
    setInterval(function () {
      const el = document.getElementById('rpCool');
      const txt = coolText();
      if (el && el.textContent !== txt) el.textContent = txt;
      const left = coolLeft('draft') || coolLeft('send');
      if (!left && ST.coolPaint) { ST.coolPaint = false; paintDay(); }
      else if (left && !ST.coolPaint) ST.coolPaint = true;
      const el2 = document.getElementById('rwCool');
      const txt2 = rwCoolText();
      if (el2 && el2.textContent !== txt2) el2.textContent = txt2;
      const wLeft = coolLeft('weekly-send');
      if (!wLeft && ST.rwCoolPaint) { ST.rwCoolPaint = false; paintRwJobs(); }
      else if (wLeft && !ST.rwCoolPaint) ST.rwCoolPaint = true;
    }, 1000);
  }

  function start() {
    if (!S.cap('report')) return; /* 能力未开通：capGate 会跳回驾驶舱，此处兜底防渲染 */
    S.bridge.ping(true).then(function (on) {
      if (on) { mount(); return; }
      root.innerHTML = '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：日周报读写与触发都需要本地服务。服务恢复后'
        + '<button class="btn sm" type="button" data-a="reping" style="margin:0 6px">重新检测</button>。</div></div>';
      const b = root.querySelector('[data-a="reping"]');
      if (b) b.addEventListener('click', start);
    });
  }

  S.boot(start);
})();
