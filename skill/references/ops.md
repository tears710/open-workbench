# ops — 钉群 AI 运营概要

**requires**: `bin:dws` + `session:dws` + `config:lifecycle.ops.groups` + `bin:qodercli|cred:llm-api-key`；展示于 `dingtalk.html` 运营分区

## 开通步骤

1. DWS CLI 登录（同 [dingtalk.md](dingtalk.md)）。
2. `tools/lifecycle.json` 配置钉群清单（`group` 为群名精确匹配、`cust` 为客户短名）：
   ```json
   { "ops": { "groups": [{ "group": "<钉钉群名>", "cust": "<客户短名>" }] } }
   ```
3. AI 通道：走 [llm.md](llm.md)，默认 QoderCLI 免 Key；无 QoderCLI 时配 `llm-api-key`。
4. 刷新钉钉数据后概要自动生成（原始消息不落盘，仅保留 AI 概要/机会/风险/待办/计数）。

## 验证

- `caps[ops].state === 'ok'`；
- dingtalk.html 运营概要卡片渲染；`data/ops.js` 逐群 status（ok / degraded）。
