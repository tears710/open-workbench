#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 能力体检（npm run doctor）
 *
 * 评估 caps 注册表全部能力 → 物化 data/_caps.js（window.__SA_CAPS__）＋ 刷新 data/_site.js，
 * 终端打印能力矩阵：✓ 就绪 / ○ 未配置 / △ 强制开启但依赖未就绪 / ✗ 已在设置中关闭。
 * 额外做 kunpeng_ecid 可选集成自检（客户池 / 画像 / PPL 依赖它；核心能力不依赖）。
 *
 * --json：stdout 输出 {version, generatedAt, caps:[{id,t,state,enabled,missing,forced?}], pages:[{id,visible}]}
 *         （docs/distribution-plan.md 附录 C 契约，供 Skill / Agent 解析）。
 * 退出码：0 = 至少一项能力就绪；1 = 全部未就绪或体检本身异常。
 */
const { execFileSync } = require('child_process');
const path = require('path');
const config = require('./lib/config');
const caps = require('./lib/caps');
const capsdoc = require('./lib/capsdoc');
const site = require('./lib/site');
const userspace = require('./lib/userspace');
const MODEL = require('../assets/models/datasource-model');

/* 可选集成自检：kunpeng_adapter.check() 是唯一判定口径（不在这里重复维护必需属性表） */
function kunpengCheck(cfg) {
  const dir = config.resolveKunpeng((cfg.bins && cfg.bins.kunpengTools) || '');
  if (!dir.exists) return { note: '未安装（客户池 / 画像 / PPL 可选集成未启用）' };
  const py = config.resolveBin((cfg.bins && cfg.bins.python3) || config.defaults().bins.python3);
  if (!py.exists) return { note: 'python3 不可用，跳过' };
  const fetchDir = path.join(config.ROOT, 'tools', 'fetch');
  try {
    const out = execFileSync(py.resolved,
      ['-c', 'import json, kunpeng_adapter as a; print(json.dumps(a.check(), ensure_ascii=False))'],
      { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'],
        env: config.childEnv({ PYTHONPATH: fetchDir + path.delimiter + dir.resolved }) });
    const j = JSON.parse(String(out).trim().split('\n').pop());
    return j.ok ? { ok: true, note: '模块完整' } : { ok: false, note: j.note || '模块不完整' };
  } catch (e) {
    return { ok: false, note: 'import 失败：' + String(e.message || e).split('\n')[0] };
  }
}

function main() {
  const asJson = process.argv.slice(2).includes('--json');
  const cfg = config.load();
  const profile = userspace.activeProfile();
  let cred = [];
  try { cred = require('../tools/credctl').names(); } catch (e) { /* 无凭据库按空处理 */ }

  const results = caps.evaluate({ cfg, profile, cred });
  const pagesArr = caps.pagesVisible(results);
  const drift = kunpengCheck(cfg);

  /* 工作区卫生：未跟踪文件体检（收口护栏——漏入库的新文件在此可见，非 git 环境静默跳过） */
  let untracked = [];
  try {
    untracked = execFileSync('git', ['status', '--porcelain'],
      { cwd: config.ROOT, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter(Boolean).filter(l => l.startsWith('??')).map(l => l.slice(3).trim());
  } catch (e) { /* 非 git 工作区 */ }

  /* 物化：_caps.js + _site.js（file:// 页面的两个配置注入源） */
  const capsFp = capsdoc.materialize(results, pagesArr);
  const siteFp = site.materialize();

  if (asJson) {
    const doc = {
      version: require('../package.json').version,
      generatedAt: new Date().toISOString(),
      setup: { done: !!(cfg.setup && cfg.setup.done === true), steps: (cfg.setup && cfg.setup.steps) || {} },
      caps: MODEL.caps.map(c => {
        const r = results[c.id] || {};
        const o = { id: c.id, t: c.t, state: r.state, enabled: r.enabled !== false, missing: r.missing || [] };
        if (r.forced) o.forced = true;
        return o;
      }),
      pages: pagesArr,
      untracked
    };
    console.log(JSON.stringify(doc, null, 2));
  } else {
    const SYM = { ok: '✓', unconfigured: '○', disabled: '✗' };
    console.log('Open Workbench · 能力体检  v' + require('../package.json').version);
    console.log('');
    for (const c of MODEL.caps) {
      const r = results[c.id] || {};
      let sym = SYM[r.state] || '○', suffix = '';
      if (r.state === 'unconfigured' && r.forced) { sym = '△'; suffix = ' — 已强制开启，依赖未就绪'; }
      if (r.state === 'disabled') suffix = ' — 已在设置中关闭';
      console.log('  ' + sym + ' ' + c.id.padEnd(10) + ' ' + c.t + suffix);
      for (const m of r.missing || []) console.log('      · [' + m.kind + '] ' + m.fix);
    }
    const n = s => Object.values(results).filter(r => r.state === s).length;
    console.log('');
    console.log('  就绪 ' + n('ok') + ' · 未配置 ' + n('unconfigured') + ' · 关闭 ' + n('disabled')
      + '    kunpeng_ecid（可选）：' + (drift.ok ? '模块完整' : drift.note));
    const vis = pagesArr.filter(p => p.visible).map(p => p.id);
    console.log('  受控页可见 ' + vis.length + '/' + pagesArr.length + (vis.length ? '：' + vis.join(' ') : '') + '（常驻页不受能力控制）');
    console.log('  快照：' + path.relative(config.ROOT, capsFp) + ' · ' + path.relative(config.ROOT, siteFp));
    if (untracked.length) {
      console.log('  ⚠ 未跟踪文件 ' + untracked.length + ' 个（疑似漏入库，收口前 git add 或补 ignore）：');
      for (const f of untracked.slice(0, 10)) console.log('      · ' + f);
      if (untracked.length > 10) console.log('      · … 其余 ' + (untracked.length - 10) + ' 个略');
    }
  }

  const anyOk = Object.values(results).some(r => r.state === 'ok');
  process.exit(anyOk ? 0 : 1);
}

try {
  main();
} catch (e) {
  console.error('doctor 失败：' + String(e.message || e));
  process.exit(1);
}
