# probes — 自定义服务探活

**requires**: `config:probes`；页面 `health.html`

## 开通步骤

逐条添加探针（k 不可与内置健康键重名：kunpeng/devata/chrome/a1/crd/qoderwake/opportunity/dws/cases）：

```
node scripts/setup.js probes add '{"k":"wiki","name":"团队Wiki","url":"https://wiki.example.com","ms":2000,"okCodes":[200],"fix":"检查内网连通"}'
node scripts/setup.js probes remove wiki
```

字段：`k`（唯一键）、`url`（http/https）、`ms`（超时 100–30000，默认值见 config）、`okCodes`（视为健康的状态码）、`fix`（失败时的修复提示）。

## 验证

- health.html 出现自定义探针行（正常/不可达着色）；
- `caps[probes].state === 'ok'`。
