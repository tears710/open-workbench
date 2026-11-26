# agentloop — AgentLoop 观测

**requires**: `~/.loongsuite-pilot/config.json` 或 `config:agentloop.views` + `cred:agentloop-sls` + `bridge`（无页面，走桥 `/agentloop*` 接口）

## 开通步骤

1. 本机装有 loongsuite-pilot（AgentLoop 运行时，`~/.loongsuite-pilot/config.json` 存在），或在 `tools/lifecycle.json` 配置视图：
   ```json
   { "agentloop": { "views": [{ "id": "sls", "t": "SLS 日志", "project": "<project>", "logstore": "<store>", "region": "<region>" }] } }
   ```
   （也可用 `node scripts/setup.js set agentloop.views '[{"id":"sls","t":"SLS","project":"…","logstore":"…","region":"…"}]'`）
2. SLS 免登凭据：`node tools/credctl set agentloop-sls`（或环境变量 `OW_AGENTLOOP_SLS`）。
3. 启动本地桥 `npm run bridge`（ticket 仅本机回环下发）。

## 验证

- `GET /agentloop` 返回 ok，`GET /agentloop/ticket` 能出票且到期前自动续期；
- `caps[agentloop].state === 'ok'`。

## 说明

- 凭据只写不回显；ticket 刷新失败按 400/401/502 分别提示（no-creds / auth / 上游错误）。
- 免手动：票据到期前 6 分钟页面自动出票换新并重挂视图（active tab 保持），出票失败每 5 分钟自动重试；
  桥离线时页面每 15s 自动重连，起桥即自动接续（无需刷新页面）。「⟳ 刷新票据」保留为手动兜底。
