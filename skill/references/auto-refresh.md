# auto-refresh — 数据自动维护（launchd 常驻桥 + 桥内过期监督器）

**位置**：`skill/scripts/com.open-workbench.bridge.plist`（模板）· `skill/scripts/install-agent.sh` / `uninstall-agent.sh` ·
监督器 `scripts/lib/live/stale.js` · TTL 表 `assets/models/datasource-model.js` 的 `FRESH_TTL`

这是「用户不需要感知数据是怎么来的」的执行端：页面不再提示手动刷新，过期由桥自己补。

## 安装 / 卸载

```bash
npm run agent:install      # = skill/scripts/install-agent.sh：解析稳定 node 路径 → plutil -lint → bootstrap + enable
npm run agent:uninstall    # bootout；--purge-plist 连模板落点一起删
launchctl print gui/$(id -u)/com.open-workbench.bridge          # 常驻状态
launchctl kickstart -k gui/$(id -u)/com.open-workbench.bridge   # 手动重启
tail -f ~/.open-workbench/logs/bridge.log                        # 日志（launchd 不轮转，桥 >5MB 自截断留 1MB）
```

安装脚本要点：
- **node 路径取稳定软链**（`/opt/homebrew/bin/node`）而非 Cellar 实路径，升级 node 不炸 LaunchAgent；拒绝 Qoder Electron 二进制。
- **按端口探活桥**（`lsof` 8765-8769 + argv 含 bridge.js）而不是信 pid 文件——pid 文件会被临时测试桥覆盖后删除。
- plist 显式带 `PATH`（launchd 不加载 shell profile，`config.resolveBin` 依赖它）与 `LANG`（Python 子进程要输出中文）。
- `KeepAlive={SuccessfulExit:false,Crashed:true}` + `ThrottleInterval=30`：崩了 30s 内自愈；`kill -9` 实测 6s 拉起。

## 监督器（scripts/lib/live/stale.js）

- 每 `intervalMs`（默认 300s）巡检：过期输入 = `data/_caps.js` 的 `lastRun[g].at`（主）+ 快照 mtime（辅），取较新者。
- **只信 `lastRun[g].state ∈ {ok, degraded}` 的时间戳**：refresh.js 内部能力探测失败时会写 `state:'unconfigured'`
  但 `at` 仍前进——若信它，空刷会被当成成功，该组永久静默过期（实测踩过：dingtalk 17s「刷完」，真扫要 206s）。
  因此每轮补刷后还有 `postCheck()` 回读 `_caps.js` 确认真的落了数据，**空刷计为失败**。
- 每 tick 最多入队 1 组、串行、组间 `minGapMs` 120s；每组每小时 ≤2、全局每日 ≤40；
  同组连续失败 3 次熔断（30min→2h→6h，翻倍封顶 24h，写 `data/.stale-circuit.json`）；全局失败 10 次停自动刷新。
- 抖动抑制 `hysteresisMs = ttlMs*0.2`；刷新失败不推进 `lastRun` 但推进 `nextEligibleAt`。
- `cap !== 'ok'` 的组直接跳过（不发注定失败的请求）；活动时段默认 8-22 点。
- runner 走桥内 `actRefresh(group)`（与手动刷新同一条路）⇒ 天然共用 BUSY 与 refresh.js 的 `.refresh.lock`，不另起子进程。

## TTL 表（FRESH_TTL）

`assets/models/datasource-model.js` 集中声明，浏览器与 Node 共用同一张表（core.js 的文案层与监督器都吃它）：
`GROUP_TTL[g] = {label, ttlMs, warnMs, hardMs, auto, cost, cap, note}`，覆盖 `config.GROUPS` 全部 17 组。
`auto:false` 的组（wechat 有自己的 60s worker、custfiles/cases/ontology 成本高走日级、crs 由宿主产 inbox）监督器不碰。
live 面的 ttl 不进这张表（`scripts/lib/live/registry.js` 已有，避免双写）。

## 体检 / 开关

```bash
curl -s -H 'X-Open-Workbench: 1' 127.0.0.1:8765/stale/report   # 逐组 TTL / 距今 / 熔断 / 活动窗 / 今日已补
curl -s -XPOST -H 'X-Open-Workbench: 1' 127.0.0.1:8765/stale/run   # 立即巡检一轮
```

开关：`OW_STALE=off`（env）· `config.stale.mode:'off'` · 单组 `config.refresh.groups[g]===false`。
health 页 host tab 显示「自动刷新：桥内监督器 · launchd 常驻 · 上次 X 分钟前」。

## 废弃项

旧的 Qoder schedule 定时任务（工作日 9-20 点过 5 分跑 `npm run refresh`）**已废弃**：它曾在 2026-10-15 因连续失败
被熔断停用且无人恢复，链路是断的；现由 launchd 常驻 + 桥内监督器取代（带熔断退避与额度护栏，不会再静默断链）。
