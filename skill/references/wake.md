# wake / presales — 数字员工（QoderWake）与售前知识

**wake requires**: 本地 daemon 端口文件 `~/.qoderwake/run/daemon.port` **或** `tools/lifecycle.json` 的 `wake.endpoints`；页面 `agents.html`
**presales requires**: 售前快照组（Obsidian 库 / 钉钉 Wiki 经 daemon 探测）；agents.html 售前分区

## 开通步骤

1. **本地 daemon**：本机跑 QoderWake daemon（写 `~/.qoderwake/run/daemon.port`，默认端口 19820）；工作台刷新时自动探测 `daemons.qoderwake` 状态。
2. **远端节点（ECS 等）**：`tools/lifecycle.json`：
   ```json
   { "wake": { "endpoints": [{ "id": "ecs", "t": "ECS 云端", "url": "https://<host>:<port>", "cred": "<credctl 条目名>" }] } }
   ```
   探测会检查可达性与 Basic Auth 通过与否（条目缺失或 401/403 记 `degraded`）。
   `cred` 可选，指向 credctl 加密条目（`printf '%s' '{"url":"...","user":"...","password":"..."}' | node tools/credctl.js set <name>`）；
   配了就在探测时带 `Authorization: Basic`，从而区分「网关可达」与「凭据通过」。
   凭据值不入快照，快照只落条目名。免手动 Basic Auth 的桥侧反代机制见下文「说明」。
3. **MacMini 第三节点**：预留位，未配置不渲染。
4. 售前知识（Obsidian / 钉钉 Wiki）：按 daemon 侧 presales 探测配置；`npm run refresh -- --only presales`。

## 验证

- agents.html 顶部 daemon chip「在线 :19820」（或对应端口）；
- 三端 Tab 切换正常，Console/Wakers/Knowledge/Conversations 内嵌加载正常；不可达时显示「无法加载」提示条（fetch 探测，8s 超时）；
- 桥在线时 file:// 双击打开会自动跳到 `http://127.0.0.1:8765/agents.html`（同站，登录态持久，不再每次重新授权）；
- `caps[wake].state === 'ok'`。

## 说明

- **为什么桥在线要改经 http 打开**：QoderWake 会话 Cookie 为 HttpOnly + SameSite=Lax，file:// 页面里的 iframe 属跨站上下文，Cookie 既带不上也存不住，内嵌必然每次打开重新走外部登录；整页经桥 http 打开后与 Console 同站（127.0.0.1），Cookie 正常持久。桥离线时停留 file://，工具条状态区 ⓘ 悬浮说明该限制。
- **免手动 Basic Auth**：本地桥在线时 ECS Tab 内嵌走桥侧根挂载反代（`scripts/lib/wakeproxy.js`：每个带凭据端点一个
  127.0.0.1:8770–8779 专属监听，端口表经桥 `/health.proxies` 下发；同源同口径取 lifecycle.json 端点与 credctl 条目、
  桥侧注入 Basic Auth、WebSocket 透传。远端 Console SPA 按根路径路由与取数，故必须根挂载、不做子路径改写），
  切到 Tab 即内嵌可用；桥离线回退直连，提示条「↗」新窗口手动认证一次。
- 端点 URL 在前端经 `safeUrl` 白名单过滤（仅 http/https/相对路径）。
