'use strict';
const { run, bin, trunc } = require('./util');

const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;

function dws() {
  const b = bin('dws');
  if (!b) throw new Error('未找到 DWS CLI');
  return b;
}
/* esa 企业安全策略只放行白名单祖先进程里的 dws；桥（launchd 常驻 node）内调用恒被拒
 * （ENTERPRISE_NOT_AUTHORIZED），同命令在终端里正常——note 补这层区别，避免误判为登录态或 Skill 迁移问题 */
function noteOf(note) {
  const s = String(note || '');
  return /ENTERPRISE_NOT_AUTHORIZED/.test(s)
    ? s + '（企业安全策略不信任桥进程内的 dws 调用，终端内 dws 正常；持续恢复需向 DWS 信任通道申请加白）'
    : s;
}
const payload = j => (j && j.data) || j || {};
/* 桥内 bins.dws 指向 QoderWork shim（esa 恒拒新版二进制），其 wiki 只有旧版 space/node 原子命令，
 * 新版 +space-list 等在 shim 上直接 unknown flag；旧版返回原始 API 结构（wikiSpaces/documents），
 * 新版归一化为 spaces/nodes——字段名两套兼容。 */
const rowsOf = (d, keys) => { for (let i = 0; i < keys.length; i++) if (Array.isArray(d[keys[i]])) return d[keys[i]]; return []; };
const nextOf = d => (d && d.hasMore && d.nextPageToken) ? String(d.nextPageToken) : '';

async function call(args, timeout) {
  const full = args.concat(['-f', 'json']);
  if (call.runner) return call.runner(full, timeout);
  const r = await run(dws(), full, { timeout: timeout || 30000 });
  if (!r.ok) throw new Error(noteOf(r.note) || 'dws 调用失败');
  return r.data;
}

/* 旧版 --limit 上限 50/页，逐游标取完；条数与页数双上限防游标异常打满 */
async function paged(args, keys, cap) {
  const out = [];
  for (let i = 0, cursor = ''; i < 12 && out.length < cap; i++) {
    const d = payload(await call(cursor ? args.concat(['--cursor', cursor]) : args.slice(), 60000));
    out.push(...rowsOf(d, keys));
    const next = nextOf(d);
    if (!next || next === cursor) break;
    cursor = next;
  }
  return out.slice(0, cap);
}

async function discover() {
  const rows = await paged(['wiki', 'space', 'list', '--type', 'orgWikiSpace', '--limit', '50'], ['spaces', 'wikiSpaces'], 200);
  return rows.map(s => ({ id: s.workspaceId, name: s.name, desc: s.description || '', url: s.spaceUrl || s.url || '' }));
}

async function test() {
  const s = await discover();
  return { ok: true, note: '可见 ' + s.length + ' 个知识库' };
}

async function spaces(src) {
  return (src.spaces || []).map(s => ({ id: s.id, name: s.name || s.id, leaf: false }));
}

function node(src, n, spaceName) {
  return {
    sourceId: src.id, type: 'dingtalk', id: n.nodeId, key: 'dt:' + n.nodeId, title: n.name || n.title || '未命名',
    space: spaceName || '', folder: n.nodeType === 'folder' || n.type === 'folder', hasChildren: !!n.hasChildren,
    ext: n.extension || '', url: n.url || n.docUrl || '',
    mtime: n.updateTime || n.createTime ? new Date(n.updateTime || n.createTime).toISOString() : ''
  };
}

async function list(src, space, parent) {
  const sp = (src.spaces || []).find(s => s.id === space);
  if (!sp) throw new Error('未选择该知识库');
  const args = ['wiki', 'node', 'list', '--workspace', sp.id, '--limit', '50'];
  if (parent) { if (!ID_RE.test(parent)) throw new Error('非法节点 ID'); args.push('--folder', parent); }
  const rows = await paged(args, ['nodes', 'items'], 300);
  return rows.map(n => node(src, n, sp.name)).sort((a, b) => (b.folder - a.folder));
}

async function searchSpace(src, sp, q, k) {
  const d = payload(await call(['wiki', 'node', 'search', '--workspace', sp.id, '--query', q, '--limit', String(Math.min(k, 30))]));
  return rowsOf(d, ['documents', 'nodes']).filter(n => n.nodeType !== 'folder').map((n, i) => Object.assign(node(src, n, sp.name), {
    rank: i + 1, snippet: sp.name + (n.extension ? ' · ' + n.extension : '')
  }));
}

async function searchEnterprise(src, q, k) {
  const j = await call(['aisearch', 'enterprise', '--queries', q, '--types', 'document'], 45000);
  return (j.result || []).slice(0, k).map((r, i) => ({
    sourceId: src.id, type: 'dingtalk', id: r.nodeId || (r.meta && r.meta.nodeId) || '', key: 'dt:' + (r.nodeId || r.url),
    title: r.title || '未命名', space: '全企业', url: r.url || '', snippet: trunc(r.snippet, 240), rank: i + 1
  }));
}

/* 各空间与全企业搜索各自成一路排名，交给上层 RRF；单路失败不影响其余 */
async function search(src, q, k) {
  const jobs = (src.spaces || []).map(sp => searchSpace(src, sp, q, k));
  if (src.enterprise) jobs.push(searchEnterprise(src, q, k));
  const rs = await Promise.allSettled(jobs);
  const ok = rs.filter(r => r.status === 'fulfilled');
  if (!ok.length && rs.length) throw rs[0].reason;
  return [].concat.apply([], ok.map(r => r.value));
}

async function read(src, id) {
  if (!ID_RE.test(String(id || ''))) throw new Error('非法节点 ID');
  const j = await call(['doc', 'read', '--node', id], 60000);
  const md = j.markdown || (j.data && j.data.markdown);
  if (md == null) throw new Error('非在线文字文档，请打开原文查看');
  return { title: '', format: 'md', body: String(md).slice(0, 200 * 1024), url: j.docUrl || '' };
}

module.exports = { type: 'dingtalk', label: '钉钉知识库', discover, test, spaces, list, search, read, _useRunner: fn => { call.runner = fn || null; } };
