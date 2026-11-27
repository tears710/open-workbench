'use strict';
/* Open Workbench · 本体约束跑批（声明式：规则是数据，算子在这里）
 *
 * 算子（作用于 when 命中的对象）：
 *   require:[prop]      必备属性非空
 *   requireAny:[prop]   至少一个非空
 *   enum:{prop:[...]}   取值在枚举内（属性存在才判）
 *   typeOf:{prop:js}    属性类型（string/number/boolean）
 *   max:n               命中对象总数上限
 * 链接级：forbidSelf（禁自环）· forbidLink:[{type,from,to}]（禁端点类型组合）
 * 端点类型匹配 linkTypes 定义为内置硬规则（schema 数据错配也报）。
 * 输出 violations：[{rule, scope:'object'|'link', id, note}]——只报告不修改，处置在人（UI/动作层）。
 */
function matchWhen(o, when) {
  if (!when) return true;
  return Object.keys(when).every(k => String(o[k]) === String(when[k]));
}
function empty(v) { return v == null || v === ''; }

function check(graph, schema) {
  const out = [];
  const objects = (graph && graph.objects) || {};
  const links = (graph && graph.links) || [];
  const rules = (schema && schema.constraints) || [];
  const linkTypes = (schema && schema.linkTypes) || {};
  const objectTypes = (schema && schema.objectTypes) || {};
  const list = Object.keys(objects).map(k => objects[k]);

  for (const r of rules) {
    if (r.forbidSelf) {
      for (const l of links) if (l.from === l.to) out.push({ rule: r.id || 'forbidSelf', scope: 'link', id: l.from + '→' + l.type, note: '自环链接：' + l.type });
      continue;
    }
    if (Array.isArray(r.forbidLink)) {
      for (const f of r.forbidLink) {
        for (const l of links) {
          const a = objects[l.from], b = objects[l.to];
          if (!a || !b) continue;
          if ((!f.type || l.type === f.type) && a.type === f.from && b.type === f.to)
            out.push({ rule: r.id || 'forbidLink', scope: 'link', id: l.from + '→' + l.to, note: '禁止的链接组合：' + a.type + ' -' + l.type + '→ ' + b.type });
        }
      }
      continue;
    }
    const hit = r.when ? list.filter(o => matchWhen(o, r.when)) : list;
    for (const o of hit) {
      for (const p of r.require || []) if (empty(o[p])) out.push({ rule: r.id, scope: 'object', id: o.id, note: '缺必备属性 ' + p });
      if ((r.requireAny || []).length && (r.requireAny || []).every(p => empty(o[p])))
        out.push({ rule: r.id, scope: 'object', id: o.id, note: 'requireAny 全空：' + r.requireAny.join('/') });
      for (const [p, allowed] of Object.entries(r.enum || {}))
        if (!empty(o[p]) && allowed.indexOf(o[p]) < 0) out.push({ rule: r.id, scope: 'object', id: o.id, note: p + '=' + o[p] + ' 不在枚举 ' + allowed.join('/') });
      for (const [p, js] of Object.entries(r.typeOf || {}))
        if (!empty(o[p]) && typeof o[p] !== js) out.push({ rule: r.id, scope: 'object', id: o.id, note: p + ' 类型应为 ' + js });
    }
    if (typeof r.max === 'number' && hit.length > r.max)
      out.push({ rule: r.id, scope: 'object', id: '(count)', note: '命中 ' + hit.length + ' 个对象，超过上限 ' + r.max });
  }

  /* 内置硬规则：链接端点类型须与 linkTypes 定义一致；未知类型/未知端点对象也报 */
  for (const l of links) {
    const def = linkTypes[l.type];
    if (!def) { out.push({ rule: 'builtin:link-type', scope: 'link', id: l.type, note: '未注册的链接类型' }); continue; }
    const a = objects[l.from], b = objects[l.to];
    if (!a || !b) { out.push({ rule: 'builtin:link-endpoint', scope: 'link', id: l.from + '→' + l.to, note: '链接端点对象缺失' }); continue; }
    if (a.type !== def.from || b.type !== def.to)
      out.push({ rule: 'builtin:link-endpoint-type', scope: 'link', id: l.from + '→' + l.to, note: l.type + ' 端点类型应为 ' + def.from + '→' + def.to + '，实为 ' + a.type + '→' + b.type });
  }
  /* 对象类型须已注册（个人扩展经 mergePersonal 进注册表后即合法） */
  for (const o of list) if (!objectTypes[o.type]) out.push({ rule: 'builtin:object-type', scope: 'object', id: o.id, note: '未注册的对象类型 ' + o.type });

  return out;
}

module.exports = { check };
