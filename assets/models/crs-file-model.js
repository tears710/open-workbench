/* Open Workbench · CRS 资源报备草稿与任务模型（lifecycle.html / msgcenter.html / scripts/lib/crs 共用；UMD，浏览器挂 window.OW_CRS_FILE）
 * 职责：从群消息 / AI 建议里抽结构化字段 → 草稿必填校验 → 宿主任务状态与去重键。
 * 本模型不调用任何 CRS 接口；写操作只由 Qoder 宿主任务（tools/prompts/qoderwake_crs_autofile_prompt.txt）
 * 在人工确认后执行。sfm 一单一模型，多模型诉求要拆成多张草稿。
 * 隐私：草稿只存结构化字段（客户/模型/额度/上量时间/场景摘要），不存消息正文或对话记录。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_CRS_FILE = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* 任务状态：queued 之后只能由宿主 claim / 回写推进；没有 confirmedAt 不得入队 */
  const JOB_STATES = {
    queued: { t: '排队待执行', cls: 'blue' },
    claimed: { t: '宿主执行中', cls: 'amber' },
    submitted: { t: '已提交 CRS', cls: 'green' },
    failed: { t: '执行失败', cls: 'red' },
    cancelled: { t: '已取消', cls: 'tbd' }
  };
  const ACTIVE = ['queued', 'claimed'];
  const TERMINAL = ['submitted', 'failed', 'cancelled'];
  const DRAFT_STATE = { t: '待确认', cls: 'amber' };

  /* 与 tools/dingtalk_realtime_todo.js 同源的模型名口径（报备必须点名到具体模型） */
  const MODEL_RE = /\b(?:qwen[\w.-]*|glm-[\d.]+|deepseek[\w.-]*|wan\d[\w.-]*|kimi[\w.-]*|fun-[\w-]+|text-embedding-v\d[\w.-]*|paraformer[\w.-]*|qvq-?[\w.-]*|llama[\w.-]*|minimax[\w.-]*|doubao[\w.-]*|hunyuan[\w.-]*|ernie[\w.-]*)/gi;
  const UNIT = { '万': 1e4, w: 1e4, k: 1e3, m: 1e6, '亿': 1e8 };
  const REASONS = [
    ['限流', /限流|被限|429|rate.?limit/i],
    ['提额', /提额|扩容|升配|加额度|增配额|扩配额|提高配额/i],
    ['新业务', /新业务|新场景|上线|试点|poc|投产/i],
    ['压测', /压测|压力测试|大促|活动保障|峰值/i]
  ];
  const DATE_RE = /(20\d{2})[-/年.](\d{1,2})[-/月.](\d{1,2})/;
  /* 必须带日：只写「11月」不算上量时间，也避免把「近 3 个月」误判成 3 月 1 日 */
  const MD_RE = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/;

  function clip(s, n) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }
  function num(v, lo, hi) {
    /* 空值必须留 null：Number('') === 0 会让「没填额度」被当成 0 额度，必填校验直接失效 */
    const s = String(v == null ? '' : v).replace(/,/g, '').trim();
    if (!s) return null;
    const n = Number(s);
    if (!isFinite(n) || n < 0) return null;
    return Math.round(Math.min(n, hi == null ? 1e12 : hi));
  }
  function scaled(raw, unit) {
    const n = Number(String(raw == null ? '' : raw).replace(/,/g, ''));
    if (!isFinite(n)) return null;
    return Math.round(n * (UNIT[String(unit || '').toLowerCase()] || UNIT[unit] || 1));
  }
  function p2(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }

  /* 模型名：去重、保留原大小写（qwen3-max / glm-5.2 这类大小写有意义） */
  function models(text) {
    const re = new RegExp(MODEL_RE.source, 'gi');
    const out = [];
    let m;
    while ((m = re.exec(String(text || '')))) {
      const v = String(m[0]).replace(/[.,;:，。；：]+$/, '');
      if (out.indexOf(v) < 0) out.push(v);
    }
    return out;
  }

  /* 额度：每个键就近认领数字——先认「数在键前」（2000 RPM），键前的数已被别的键认领时再取「键后」
   * （rpm 500 tpm 200000 里 tpm 取 200000）。数字与键之间只允许空白或冒号，跨词的不猜。 */
  function grabSet(text, spec) {
    const s = String(text || ''), nums = [], keys = [];
    const re = /([\d,]+(?:\.\d+)?)\s*(万|亿|[wkm])?/gi;
    let m;
    while ((m = re.exec(s))) nums.push({ start: m.index, end: m.index + m[0].length, val: scaled(m[1], m[2]) });
    spec.forEach(function (x) {
      const kr = new RegExp('(?:' + x[1] + ')', 'gi');
      let k;
      while ((k = kr.exec(s))) keys.push({ f: x[0], start: k.index, end: k.index + k[0].length });
    });
    keys.sort(function (a, b) { return a.start - b.start; });
    const out = {}, used = [];
    const gap = function (a, b) { return /^[\s:：]*$/.test(s.slice(a, b)); };
    keys.forEach(function (k) {
      let hit = null;
      for (let i = nums.length - 1; i >= 0 && !hit; i--) {
        const n = nums[i];
        if (n.end <= k.start && gap(n.end, k.start) && used.indexOf(i) < 0) hit = { n: n, i: i };
      }
      for (let i = 0; i < nums.length && !hit; i++) {
        const n = nums[i];
        if (n.start >= k.end && gap(k.end, n.start) && used.indexOf(i) < 0) hit = { n: n, i: i };
      }
      if (!hit) return;
      used.push(hit.i);
      out[k.f] = hit.n.val;
    });
    return out;
  }

  /* 时间：绝对日期优先；「11月1日 / 下月 / 月底」按今天推断，只到日粒度 */
  function dateOf(text, nowMs) {
    const s = String(text || '');
    const abs = DATE_RE.exec(s);
    if (abs) {
      const d = new Date(Number(abs[1]), Number(abs[2]) - 1, Number(abs[3]));
      if (!isNaN(d.getTime())) return ymd(d);
    }
    const today = new Date(nowMs || Date.now());
    const md = MD_RE.exec(s);
    if (md) {
      const m = Number(md[1]), day = Number(md[2] || 1);
      if (m >= 1 && m <= 12 && day >= 1 && day <= 31) {
        let y = today.getFullYear();
        if (m < today.getMonth() + 1 - 6) y += 1;
        return ymd(new Date(y, m - 1, day));
      }
    }
    if (/下月|下个月/.test(s)) return ymd(new Date(today.getFullYear(), today.getMonth() + 2, 1));
    if (/月底|本月末/.test(s)) return ymd(new Date(today.getFullYear(), today.getMonth() + 1, 0));
    if (/下周/.test(s)) {
      const d = new Date(today);
      d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
      return ymd(d);
    }
    return '';
  }

  function reasonOf(text) {
    const s = String(text || '');
    const hits = REASONS.filter(function (r) { return r[1].test(s); }).map(function (r) { return r[0]; });
    return hits.slice(0, 2).join('·');
  }
  function kindOf(model) {
    const m = String(model || '').toLowerCase();
    if (/embedding|向量/.test(m)) return 'embedding';
    if (/^wan|视频|t2v|i2v/.test(m)) return 'video';
    if (/audio|paraformer|tts|asr|语音/.test(m)) return 'audio';
    if (/image|文生图/.test(m)) return 'image';
    return 'llm';
  }

  /* 规则层抽取：只给能确定的结构化事实；拿不准的留空，由本机 AI 块或人工补。
   * 时间只在「上量/预计/计划/上线/月底/下月」这类上量语境里取，避免把「近 3 个月」误当上量时间；
   * 中文常把时间写在关键词前面（「11月1日上量」），所以取关键词两侧各 24 字。 */
  function extract(text, nowMs) {
    const s = String(text || '');
    const ms = models(s);
    const kw = /(?:上量|预计|计划|期望|启动|上线|月底|下月|下个月)/.exec(s);
    const rampCtx = kw ? s.slice(Math.max(0, kw.index - 24), kw.index + kw[0].length + 24) : '';
    const expCtx = (/(?:到期|有效期至|截止)[^。；;\n]{0,20}/.exec(s) || [])[0] || '';
    const q = grabSet(s, [
      ['rpm', 'rpm'],
      ['tpm', 'tpm'],
      ['concurrency', '并发(?:数|量)?'],
      ['queueTask', '队列(?:任务)?|排队(?:数)?'],
      ['dailyTokens', '(?:日\\s*)?(?:tokens?|token|令牌)']
    ]);
    const out = {
      model: ms[0] || '',
      models: ms,
      rpm: q.rpm != null ? q.rpm : null,
      tpm: q.tpm != null ? q.tpm : null,
      concurrency: q.concurrency != null ? q.concurrency : null,
      queueTask: q.queueTask != null ? q.queueTask : null,
      dailyTokens: q.dailyTokens != null ? q.dailyTokens : null,
      expectedRampUpTime: rampCtx ? dateOf(rampCtx, nowMs) : '',
      quotaExpireTime: expCtx ? dateOf(expCtx, nowMs) : '',
      reasonCategory: reasonOf(s),
      resourceType: kindOf(ms[0]),
      /* 规则层不抄群消息原文：场景由 composeForm 用结构化字段合成，或由 AI 块给 */
      scenario: ''
    };
    const core = [!!out.model, out.rpm != null || out.tpm != null || out.concurrency != null || out.queueTask != null || out.dailyTokens != null,
      !!out.expectedRampUpTime, !!out.reasonCategory].filter(Boolean).length;
    out.confidence = Math.round((core / 4) * 100) / 100;
    return out;
  }

  /* 合并：AI 结构化块只覆盖它确有值的字段，规则层结果兜底；数字与日期统一清洗 */
  function mergeCrs(rule, ai) {
    const a = ai && typeof ai === 'object' ? ai : {};
    const r = rule && typeof rule === 'object' ? rule : {};
    const first = function (k) {
      const v = a[k] != null && a[k] !== '' ? a[k] : r[k];
      return v == null || v === '' ? null : v;
    };
    const m = String(first('model') || '');
    return {
      model: clip(m, 60),
      rpm: num(first('rpm')),
      tpm: num(first('tpm')),
      concurrency: num(first('concurrency')),
      queueTask: num(first('queueTask')),
      dailyTokens: num(first('dailyTokens')),
      expectedRampUpTime: clip(first('expectedRampUpTime') || first('rampUpAt') || '', 10),
      quotaExpireTime: clip(first('quotaExpireTime') || '', 10),
      reasonCategory: clip(first('reasonCategory') || '', 60),
      resourceType: clip(first('resourceType') || kindOf(m), 20),
      scenario: clip(first('scenario') || '', 160),
      confidence: (function () {
        const c = Number(a.confidence != null ? a.confidence : r.confidence);
        return isFinite(c) ? Math.max(0, Math.min(1, Math.round(c * 100) / 100)) : 0;
      })()
    };
  }

  /* 表单规范化：白名单 + 上限；绝不接收消息正文/对话字段 */
  function normalizeForm(input) {
    const f = input && typeof input === 'object' ? input : {};
    return {
      customerName: clip(f.customerName || '', 80),
      customerKey: clip(f.customerKey || '', 40),
      bpid: clip(f.bpid == null ? '' : f.bpid, 40),
      cid: clip(f.cid == null ? '' : f.cid, 40),
      uid: clip(f.uid == null ? '' : f.uid, 40),
      demandType: clip(f.demandType || 'CRS', 20),
      model: clip(f.model || '', 60),
      resourceType: clip(f.resourceType || '', 20),
      region: clip(f.region || '', 20),
      site: clip(f.site || '', 20),
      rateLimitType: clip(f.rateLimitType || '', 40),
      rpm: num(f.rpm),
      tpm: num(f.tpm),
      concurrency: num(f.concurrency),
      queueTask: num(f.queueTask),
      dailyTokens: num(f.dailyTokens),
      reasonCategory: clip(f.reasonCategory || '', 60),
      scenario: clip(f.scenario || '', 160),
      expectedRampUpTime: clip(f.expectedRampUpTime || '', 10),
      quotaExpireTime: clip(f.quotaExpireTime || '', 10)
    };
  }

  function hasQuota(f) {
    return f.rpm != null || f.tpm != null || f.concurrency != null || f.queueTask != null || f.dailyTokens != null;
  }
  /* 必填 = 没有它就无法建单；uid/rateLimitType/scenario 只是警告（宿主可现查或按 enum 映射） */
  function missingOf(form) {
    const f = normalizeForm(form), miss = [];
    if (!f.customerName) miss.push('customerName');
    if (!f.bpid) miss.push('bpid');
    if (!f.model) miss.push('model');
    if (!hasQuota(f)) miss.push('quota');
    return miss;
  }
  function warningsOf(form) {
    const f = normalizeForm(form), out = [];
    if (!f.uid) out.push('客户 UID 未知，宿主需按 bpid/cid 现查');
    if (!f.rateLimitType) out.push('限流类型未定，宿主按 enum 配置映射');
    if (!f.scenario) out.push('缺少场景描述');
    if (!f.expectedRampUpTime) out.push('期望上量时间未填');
    return out;
  }
  function gate(form) {
    const missing = missingOf(form);
    return { ok: missing.length === 0, missing: missing, warnings: warningsOf(form) };
  }
  /* 去重键：客户 + 模型（sfm 一单一模型；同客户不同模型可并存） */
  function fpOf(form) {
    const f = normalizeForm(form);
    return (f.customerKey || f.customerName || '?').toLowerCase() + '|' + (f.model || '?').toLowerCase();
  }
  function quotaText(f) {
    const bits = [];
    if (f.rpm != null) bits.push('RPM ' + Number(f.rpm).toLocaleString('zh-CN'));
    if (f.tpm != null) bits.push('TPM ' + Number(f.tpm).toLocaleString('zh-CN'));
    if (f.concurrency != null) bits.push('并发 ' + Number(f.concurrency).toLocaleString('zh-CN'));
    if (f.queueTask != null) bits.push('队列 ' + Number(f.queueTask).toLocaleString('zh-CN'));
    if (!bits.length && f.dailyTokens != null) bits.push('日 Token ' + Number(f.dailyTokens).toLocaleString('zh-CN'));
    return bits.join(' · ');
  }
  function jobState(job) {
    const s = job && JOB_STATES[job.status] ? job.status : 'queued';
    return Object.assign({ id: s }, JOB_STATES[s]);
  }
  /* 入队闸门：必填齐 + 人工确认过；确认只由页面显式 confirm=true 写入 */
  function queueReady(draft) {
    const d = draft || {};
    if (!d.form) return { ok: false, code: 'no_form', note: '草稿缺少表单字段' };
    const g = gate(d.form);
    if (!g.ok) return { ok: false, code: 'incomplete', note: '还缺：' + g.missing.join('、'), missing: g.missing };
    if (!d.confirmedAt) return { ok: false, code: 'need_confirm', note: '需人工确认后才能进入报备队列' };
    return { ok: true };
  }
  function summaryOf(d) {
    const f = normalizeForm((d && d.form) || d);
    return [f.customerName || f.customerKey || '未命名客户', f.model || '未定模型', quotaText(f) || '额度未填'].join(' · ');
  }

  return {
    JOB_STATES, ACTIVE, TERMINAL, DRAFT_STATE,
    clip, num, models, extract, mergeCrs, normalizeForm, hasQuota,
    missingOf, warningsOf, gate, fpOf, quotaText, jobState, queueReady, summaryOf,
    dateOf, kindOf, reasonOf
  };
});
