'use strict';
/*
 * Open Workbench · 用户空间（快照按用户隔离）
 *
 * 仓库内 data/ 与 tools/ 下的个人快照同一时刻只属于一个用户（data/.owner.json 记录归属）。
 * 切换登录用户时 swapTo(empId)：
 *   1) 当前快照 → ~/.open-workbench/users/<旧 owner>/snapshots/ 归档（先归档成功才动工作区）
 *   2) 目标用户有归档则恢复；无归档则铺 .example 占位；无模板的个人产物直接移除（已归档，不丢）
 *   3) 写 data/.owner.json
 * 首次启用（无 .owner.json）：okr.json 的 user.openId 等于目标用户即直接认领，不搬数据。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');

/* 有模板的 data/ 快照占位（init.js 铺缺失占位防 <script> 404；--reset / 切换占位共用） */
const SNAPSHOT_FILES = [
  [path.join('data', 'data.js'), path.join('data', 'data.js.example')],
  [path.join('data', 'data.json'), path.join('data', 'data.json.example')],
  [path.join('data', 'sysstatus.js'), path.join('data', 'sysstatus.js.example')],
  [path.join('data', 'health.js'), path.join('data', 'health.js.example')],
  [path.join('data', 'okr.js'), path.join('data', 'okr.js.example')],
  [path.join('data', 'okr.json'), path.join('data', 'okr.json.example')],
  [path.join('data', 'okr_suggest.js'), path.join('data', 'okr_suggest.js.example')],
  [path.join('data', 'cust_profiles.js'), path.join('data', 'cust_profiles.js.example')],
  [path.join('data', 'cust_usage.js'), path.join('data', 'cust_usage.js.example')],
  [path.join('data', 'cust_org.json'), path.join('data', 'cust_org.json.example')],
  [path.join('data', 'cust_files.js'), path.join('data', 'cust_files.js.example')],
  [path.join('data', 'cust_files_status.js'), path.join('data', 'cust_files_status.js.example')],
  [path.join('data', 'leads.js'), path.join('data', 'leads.js.example')],
  [path.join('data', 'leads-status.js'), path.join('data', 'leads-status.js.example')],
  [path.join('data', 'ppl.js'), path.join('data', 'ppl.js.example')],
  [path.join('data', 'presales.js'), path.join('data', 'presales.js.example')],
  [path.join('data', 'ops.js'), path.join('data', 'ops.js.example')],
  [path.join('data', 'dingtalk.js'), path.join('data', 'dingtalk.js.example')],
  [path.join('data', 'dingtalk.json'), path.join('data', 'dingtalk.json.example')],
  [path.join('data', 'todo.js'), path.join('data', 'todo.js.example')],
  [path.join('data', 'todo.json'), path.join('data', 'todo.json.example')],
  [path.join('data', 'worklog.js'), path.join('data', 'worklog.js.example')],
  [path.join('data', 'worklog.json'), path.join('data', 'worklog.json.example')],
  [path.join('data', 'worklog-status.js'), path.join('data', 'worklog-status.js.example')],
  [path.join('data', 'worklog-live.js'), path.join('data', 'worklog-live.js.example')],
  [path.join('data', 'worklog-live.json'), path.join('data', 'worklog-live.json.example')],
  [path.join('data', 'business-status.js'), path.join('data', 'business-status.js.example')],
  [path.join('data', 'cases.js'), path.join('data', 'cases.js.example')],
  [path.join('data', 'aitable_daily.js'), path.join('data', 'aitable_daily.js.example')],
  [path.join('data', 'crs_reports.js'), path.join('data', 'crs_reports.js.example')],
  [path.join('data', 'team.js'), path.join('data', 'team.js.example')],
  [path.join('data', 'team.json'), path.join('data', 'team.json.example')],
  [path.join('data', 'wechat_qr.js'), path.join('data', 'wechat_qr.js.example')],
  [path.join('data', 'wechat.js'), path.join('data', 'wechat.js.example')],
  [path.join('data', 'wechat.json'), path.join('data', 'wechat.json.example')],
  [path.join('data', 'strategy.js'), path.join('data', 'strategy.js.example')],
  [path.join('data', 'entity_alias.js'), path.join('data', 'entity_alias.js.example')],
  [path.join('data', 'demo_alias.js'), path.join('data', 'demo_alias.js.example')],
  [path.join('data', 'ontology.js'), path.join('data', 'ontology.js.example')],
  [path.join('data', 'ontology_graph.json'), path.join('data', 'ontology_graph.json.example')],
  [path.join('data', 'ontology_effective.json'), path.join('data', 'ontology_effective.json.example')],
  [path.join('data', 'ontology_effective.js'), path.join('data', 'ontology_effective.js.example')],
  [path.join('data', 'ontology_edits.json'), path.join('data', 'ontology_edits.json.example')],
  [path.join('data', 'ontology_audit.jsonl'), path.join('data', 'ontology_audit.jsonl.example')],
  [path.join('data', 'ontology.state.json'), path.join('data', 'ontology.state.json.example')],
  /* 数字分身脱敏元数据快照（桥内每次变更后生成；不含问答正文/挂载明细/群名/凭据） */
  [path.join('data', 'twins.js'), path.join('data', 'twins.js.example')]
];
/* 个人配置 / 导入型数据模板：init 不铺（缺失 = 未配置 = 对应页面隐藏，doctor/init 只提示复制 .example 填写）；
 * 切换用户时归档 / 恢复，无归档则移除（上一用户的配置与导入数据不得泄漏） */
const CONFIG_TEMPLATES = [
  [path.join('tools', 'cust_map.json'), path.join('tools', 'cust_map.json.example')],
  [path.join('tools', 'okr_mount.json'), path.join('tools', 'okr_mount.json.example')],
  [path.join('tools', 'lifecycle.json'), path.join('tools', 'lifecycle.json.example')],
  [path.join('tools', 'dingtalk_watch.json'), path.join('tools', 'dingtalk_watch.json.example')],
  [path.join('tools', 'aitable_worklog.json'), path.join('tools', 'aitable_worklog.json.example')],
  [path.join('tools', 'aitable_business.json'), path.join('tools', 'aitable_business.json.example')],
  [path.join('tools', 'aitable_custfiles.json'), path.join('tools', 'aitable_custfiles.json.example')],
  [path.join('tools', 'aitable_leads.json'), path.join('tools', 'aitable_leads.json.example')],
  [path.join('tools', 'aitable_daily.json'), path.join('tools', 'aitable_daily.json.example')],
  [path.join('tools', 'aitable_dttask.json'), path.join('tools', 'aitable_dttask.json.example')],
  [path.join('tools', 'campaign.json'), path.join('tools', 'campaign.json.example')],
  [path.join('tools', 'cases.json'), path.join('tools', 'cases.json.example')],
  [path.join('tools', 'daily_report.json'), path.join('tools', 'daily_report.json.example')],
  [path.join('tools', 'inbox', 'crs_reports.json'), path.join('tools', 'crs_reports.json.example')],
  [path.join('tools', 'worklog_live.json'), path.join('tools', 'worklog_live.json.example')],
  [path.join('tools', 'wechat_groups.json'), path.join('tools', 'wechat_groups.json.example')],
  /* 导入型 IM 快照：用户自行导出 / 粘贴，不自动铺设示例（否则待办页会显示示例任务） */
  [path.join('data', 'feishu.json'), path.join('data', 'feishu.json.example')]
];
/* 无模板的个人产物（切换时归档 / 恢复 / 移除，不铺占位）
 * campaign 快照与 tools 拉取中间产物（pool_records / profiles / ppl_records，refresh 重新生成）：
 * 缺失 = 未配置 = 页面隐藏（铺占位会渲染出示例假数据或把空数据误判成降级） */
const EXTRA_FILES = [
  path.join('data', 'okr_suggest.json'),
  path.join('data', 'okr_edits.json'),
  path.join('data', 'okr_edits.confirm.json'),
  path.join('data', 'cust_files.json'),
  path.join('data', 'leads.json'),
  path.join('data', 'worklog.sync-state.json'),
  path.join('data', 'business.sync-state.json'),
  path.join('data', 'cases.json'),
  path.join('data', 'cases.state.json'),
  path.join('data', 'campaign.js'),
  /* 钉钉当日活跃会话（桥内轮询产出，只含元数据）：切换用户时归档/移除，不铺占位 */
  path.join('data', 'dingtalk-today.js'),
  path.join('data', 'dingtalk-today.json'),
  path.join('data', 'dingtalk-today.state.json'),
  path.join('data', 'dingtalk-tasks.ai.json'),
  /* 客户群明细（成员展示名 / 深链 / 内外部类型）：随用户切换隔离 */
  path.join('data', 'dingtalk-group-details.js'),
  path.join('data', 'dingtalk-group-details.json'),
  path.join('data', 'dingtalk-group-details.state.json'),
  path.join('data', 'dttask.sync-state.json'),
  path.join('data', 'worklog-live-state.json'),
  path.join('data', 'worklog-live-status.json'),
  /* 方案工坊：听记明细与分类/运行快照（摘要与客户归属属个人数据） */
  path.join('data', 'minutes.js'),
  path.join('data', 'minutes.json'),
  path.join('data', 'presales-classify.js'),
  path.join('data', 'presales-runs.js'),
  /* 微信办公：LIVE 采集水位与去重 ID（含消息标识，属个人数据） */
  path.join('data', 'wechat.state.json'),
  path.join('data', 'wechat-status.json'),
  path.join('tools', 'inbox', 'okr_raw_cache.json'),
  path.join('tools', 'inbox', 'pool_records.json'),
  path.join('tools', 'inbox', 'profiles.json'),
  path.join('tools', 'inbox', 'ppl_records.json'),
  /* 客户云资源用量：中间产物与跨运行取样缓存（含客户级用量，属个人数据） */
  path.join('tools', 'inbox', 'cust_usage.json'),
  path.join('tools', 'inbox', 'cust_usage_cache.json'),
  /* 团队周报正文缓存（按 reportId，含正文摘录，属个人数据） */
  path.join('tools', 'inbox', 'team_cache.json')
];
const OWNER_FILE = path.join('data', '.owner.json');
const UNOWNED = '_unowned';

function personalFiles() {
  return SNAPSHOT_FILES.map(x => x[0])
    .concat(CONFIG_TEMPLATES.map(x => x[0]))
    .concat(EXTRA_FILES);
}
function readJson(fp) { return config.readJson(fp); }
function snapDir(empId) { return path.join(config.paths().users, empId, 'snapshots'); }

/* 当前激活用户的 profile（无激活用户或读失败返回 null；caps 判定 session:buc 用） */
function activeProfile() {
  const act = config.readJson(config.paths().active) || {};
  const id = act.empId || act.id;
  if (!id || !/^[A-Za-z0-9_-]{1,32}$/.test(String(id))) return null;
  return config.readJson(path.join(config.paths().users, String(id), 'profile.json'));
}

function readOwner(root) {
  const o = readJson(path.join(root || config.ROOT, OWNER_FILE));
  return o && typeof o.empId === 'string' && o.empId ? o : null;
}
function writeOwner(root, user) {
  const o = { empId: user.empId, nick: user.nick || '', at: new Date().toISOString() };
  const fp = path.join(root || config.ROOT, OWNER_FILE);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp + '.tmp', JSON.stringify(o, null, 2), 'utf8');
  fs.renameSync(fp + '.tmp', fp);
  return o;
}
/* 无 .owner.json 时由 okr.json 的 OA 身份推断旧快照归属 */
function inferOwner(root) {
  const okr = readJson(path.join(root, 'data', 'okr.json'));
  const id = okr && okr.user && (okr.user.openId || okr.user.empId);
  return id && /^[A-Za-z0-9_-]{1,32}$/.test(String(id)) ? String(id) : null;
}
function copySecure(src, dst) {
  config.ensureDir(path.dirname(dst));
  fs.copyFileSync(src, dst);
  try { fs.chmodSync(dst, 0o600); } catch (e) { /* 忽略 */ }
}

function archive(root, empId) {
  const dir = snapDir(empId);
  let n = 0;
  config.ensureDir(path.join(config.paths().users, empId));
  for (const rel of personalFiles()) {
    const src = path.join(root, rel), dst = path.join(dir, rel);
    if (fs.existsSync(src)) { copySecure(src, dst); n++; }
    else { try { fs.unlinkSync(dst); } catch (e) { /* 归档里本就没有 */ } }
  }
  return n;
}
function restore(root, empId) {
  const dir = snapDir(empId), hasArchive = fs.existsSync(dir);
  let restored = 0, placeholder = 0, removed = 0;
  for (const [rel, ex] of SNAPSHOT_FILES.map(x => x)
    .concat(CONFIG_TEMPLATES.map(x => [x[0], null]))
    .concat(EXTRA_FILES.map(r => [r, null]))) {
    const dst = path.join(root, rel), arc = path.join(dir, rel);
    if (hasArchive && fs.existsSync(arc)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(arc, dst); restored++;
    } else if (ex && fs.existsSync(path.join(root, ex))) {
      fs.copyFileSync(path.join(root, ex), dst); placeholder++;
    } else if (fs.existsSync(dst)) {
      fs.unlinkSync(dst); removed++;
    }
  }
  return { hasArchive, restored, placeholder, removed };
}

/* 切换工作区快照到 user.empId；返回动作摘要（供 /auth/login 回显） */
function swapTo(user, opts) {
  const root = (opts && opts.root) || config.ROOT;
  const empId = user && user.empId;
  if (!empId || !/^[A-Za-z0-9_-]{1,32}$/.test(empId)) throw new Error('工号不合法');
  const owner = readOwner(root);
  let from = owner ? owner.empId : null;
  if (!owner) {
    const inferred = inferOwner(root);
    if (inferred === empId || !personalFiles().some(rel => fs.existsSync(path.join(root, rel)))) {
      writeOwner(root, user);
      return { action: 'claim', from: inferred, to: empId };
    }
    from = inferred || UNOWNED;
  }
  if (from === empId) {
    writeOwner(root, user);
    return { action: 'same', from, to: empId };
  }
  const archived = archive(root, from);
  const r = restore(root, empId);
  writeOwner(root, user);
  return { action: 'swap', from, to: empId, archived, ...r };
}

function dirSize(dir) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, e.name);
      n += e.isDirectory() ? dirSize(fp) : fs.statSync(fp).size;
    }
  } catch (e) { /* 不存在 */ }
  return n;
}
function listUsers(activeId, root) {
  const base = config.paths().users, owner = readOwner(root || config.ROOT);
  let ids = [];
  try { ids = fs.readdirSync(base).filter(id => /^[A-Za-z0-9_-]{1,32}$/.test(id)); } catch (e) { return []; }
  return ids.map(id => {
    const p = readJson(path.join(base, id, 'profile.json')) || {};
    const u = p.user || {};
    return {
      empId: id, nick: u.nick || '', realName: u.realName || '', avatar: u.avatar || '', avatarAlt: u.avatarAlt || '',
      loginAt: u.loginAt || null, source: (p.source || {}).mode || null,
      snapshotBytes: dirSize(snapDir(id)), hasProfile: !!p.user,
      active: id === activeId, ownsWorkspace: !!(owner && owner.empId === id)
    };
  }).sort((a, b) => String(b.loginAt || '').localeCompare(String(a.loginAt || '')));
}
function removeUser(empId, activeId) {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(String(empId || ''))) throw new Error('工号不合法');
  if (empId === activeId) throw new Error('不能删除当前登录用户');
  const dir = path.join(config.paths().users, empId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

module.exports = {
  SNAPSHOT_FILES, CONFIG_TEMPLATES, EXTRA_FILES, OWNER_FILE, personalFiles, readOwner, writeOwner, inferOwner,
  swapTo, archive, restore, listUsers, removeUser, dirSize, snapDir, activeProfile
};
