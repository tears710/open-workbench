'use strict';
const crypto = require('crypto');
const { run, bin, trunc } = require('./util');

/* 召回切片只在检索时拿得到全文：缓存最近 500 条供预览 */
const CHUNKS = new Map();
function remember(id, v) {
  CHUNKS.set(id, v);
  if (CHUNKS.size > 500) CHUNKS.delete(CHUNKS.keys().next().value);
}

function base(src) {
  const a = [];
  if (src.profile) a.push('--profile', src.profile);
  if (src.region) a.push('--region', src.region);
  return a;
}
async function call(cmd, args, timeout) {
  const b = bin('aliyun');
  if (!b) throw new Error('未找到 aliyun CLI');
  const r = await run(b, ['bailian', cmd].concat(args), { timeout: timeout || 30000 });
  const d = r.data || {};
  if (!r.ok || d.Success === false || (d.Code && d.Code !== 'Success' && !d.Data)) throw new Error(d.Message || r.note || 'aliyun 调用失败');
  return d.Data || {};
}

async function discover(src) {
  if (!src.workspaceId) throw new Error('请先填写 WorkspaceId');
  const d = await call('list-indices', ['--workspace-id', src.workspaceId, '--page-size', '100'].concat(base(src)));
  return (d.Indices || []).map(x => ({ id: x.Id, name: x.Name || x.Id, desc: x.Description || '' }));
}

async function test(src) {
  const s = await discover(src);
  return { ok: true, note: '业务空间下 ' + s.length + ' 个知识库' };
}

async function spaces(src) {
  return (src.indices || []).map(x => ({ id: x.id, name: x.name || x.id, leaf: true }));
}

async function list(src, space) {
  const ix = (src.indices || []).find(x => x.id === space);
  if (!ix) throw new Error('未选择该知识库');
  const d = await call('list-index-documents', ['--workspace-id', src.workspaceId, '--index-id', ix.id, '--page-size', '200'].concat(base(src)), 45000);
  return (d.Documents || []).map(doc => ({
    sourceId: src.id, type: 'bailian', id: '', key: 'bl:' + doc.Id, title: doc.Name || doc.Id, space: ix.name,
    ext: doc.DocumentType || '', status: doc.Status || '', mtime: doc.GmtModified ? new Date(doc.GmtModified).toISOString() : '', noPreview: true
  }));
}

async function searchIndex(src, ix, q, k) {
  const d = await call('retrieve', ['--workspace-id', src.workspaceId, '--index-id', ix.id, '--query', q,
    '--dense-similarity-topk', String(Math.min(k * 2, 100))].concat(base(src)), 45000);
  return (d.Nodes || []).slice(0, k).map((n, i) => {
    const m = n.Metadata || {};
    const text = String(n.Text || '');
    const id = ix.id + ':' + crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
    const title = m.doc_name || m.title || m.file_path || '切片';
    remember(id, { title, body: text, hier: m.hier_title || m.title || '' });
    return { sourceId: src.id, type: 'bailian', id, key: 'bl:' + id, title, space: ix.name, snippet: trunc(text, 240), score: n.Score, rank: i + 1 };
  });
}

async function search(src, q, k) {
  const rs = await Promise.allSettled((src.indices || []).map(ix => searchIndex(src, ix, q, k)));
  const ok = rs.filter(r => r.status === 'fulfilled');
  if (!ok.length && rs.length) throw rs[0].reason;
  return [].concat.apply([], ok.map(r => r.value));
}

async function read(src, id) {
  const c = CHUNKS.get(String(id));
  if (!c) throw new Error('切片已过期，请重新检索');
  return { title: c.title, format: 'text', body: (c.hier ? c.hier + '\n\n' : '') + c.body, url: '' };
}

module.exports = { type: 'bailian', label: '百炼知识库', discover, test, spaces, list, search, read };
