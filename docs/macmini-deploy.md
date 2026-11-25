# MacMini 主节点部署（两机分工 · 快照互通）

> 状态：P1 代码已落地（2026-10-31）· MacMini 侧登录态初始化待执行
> 相关：`scripts/serve.js`、`tools/sync/snapshot_sync.js`、`tools/sync/role.js`、`skill/scripts/install-remote.sh`

## 1. 目标与边界

办公室 MacMini 常开、能直连内网系统，因此承担**主节点**：供页面 + 跑联网取数 + 完整桥。
MacBook 仍保留完整本地可用性，但只生产「离不开本机文件」的快照，并同步给 MacMini；MacMini 把联网快照反向同步回 MacBook。

```
MacBook（本地件生产 + 完整本地使用）            MacMini（主节点）
  refresh: 本地组                               refresh: 联网组
  bridge: wechatLive / crs / 本地 AI            bridge: todayScan / taskAi / dttask / triage / reply
  serve: 不开（本机直接 file:// 或桥 http）      serve.js: 登录页 + 设备权限 + 静态 + /bridge 反代
        │                                                   │
        └──── 快照按归属互推：LAN rsync 优先 / OSS 兜底 ────┘
```

**不做的事**：不把微信解密库、Qoder 会话库、CRS inbox、本地视频/素材树复制到 MacMini；远端这些能力只读同步来的快照。

## 2. 数据归属

### 2.1 刷新组

| 角色 | 启用组 |
|---|---|
| MacBook | `data`（自身环境）、`wechat`、`ontology`、`crs`、`cases`、`industry`、`qwc`、`presales` |
| MacMini | `data`（自身环境）、`cust`、`custfiles`、`leads`、`ainews`、`relations`、`ppl`、`okr`、`ops`、`dingtalk`、`todo`、`team`、`aitable`、`campaign`、`worklog` |

`data` 两机各自跑：探针反映各自主机环境，`data.js / health.js / sysstatus.js` 永不跨机。

### 2.2 快照清单

- **MacBook → MacMini**（`LOCAL_FILES`）：微信、本体、CRS 报备、案例库、工业软件、千问办公、售前、本地工作 LIVE、`strategy.js`、`cust_org.json`。
- **MacMini → MacBook**（`NETWORK_FILES`）：客户池/画像、客户文件、拓新、AI 资讯、关系台账、PPL、OKR、钉钉、待办、团队、日报、战役、历史工作。
- **永不跨机**（`HOST_ONLY`）：`_site.js`、`_caps.js`、`data/health/sysstatus`、`demo_alias.js`、`logaudit.js`、所有 `*.state.json`、通知/收件箱、今日活跃/钉钉待办等桥实时产物、`reply-candidates`、本地缓存索引。

归属清单是唯一口径，在 `tools/sync/snapshot_sync.js` 顶部；新增快照时必须在对应清单登记，否则不会同步。

## 3. 代码组件

| 文件 | 作用 |
|---|---|
| `scripts/serve.js` | MacMini 对外服务：本地账号登录页、设备台账/免密/写权限、静态托管（只出 `pages/` `assets/` `data/`，`.json` 不出）、`/bridge/*` 与 `/media/video/*` 反代到 `127.0.0.1:8765`；HTML 注入 `OW_REMOTE=1`、`OW_BRIDGE_BASE=/bridge` 与当前设备权限 |
| `scripts/lib/access.js` | 设备/会话模型：设备令牌只存 sha256；会话内存 12h；可信设备免密；设备写权限与同步状态脱敏 |
| `pages/access.html` + `assets/pages/access.js` | 「访问与设备」系统页：本地打开时填写 MacMini 地址并跳转；远端打开时展示台账、重命名、授权/收回写、可信设备、踢下线、口令轮换与两机同步状态 |
| `assets/components/core.js` | 有 `OW_BRIDGE_BASE` 时只探同源桥；远端账号菜单与远程徽标直达设备页；隐藏依赖访问者本机 daemon 的「数字员工」页 |
| `tools/sync/snapshot_sync.js` | 双机快照互推：manifest + sha256、LAN rsync、OSS 兜底、接收端暂存校验后原子替换 |
| `tools/sync/role.js` | 写两机的 `config.refresh.groups` 与 `~/.open-workbench/sync.json` |
| `skill/scripts/install-remote.sh` | 安装 `com.open-workbench.serve` 与 `com.open-workbench.sync` 两个 launchd 常驻 |

安全边界未变：`bridge.js` 仍只 bind `127.0.0.1`，对外只有先经登录页的 `serve.js`。

## 4. MacMini 初始化

> 前置：仓库未克隆、`~/.open-workbench` 不存在；已有 Node 24.18、Chrome、Qoder、a1、qodercli；缺 `dws` shim、`ossutil`、`kunpeng_ecid`。

### 4.1 准备代码与运行时

```bash
# 仓库：优先 git clone；内网不可达时从 MacBook rsync（排除数据与 .git 可选）
rsync -a --exclude data --exclude .git --exclude shots \
  ~/Project/my/open-workbench/ <MacMini-SSH别名>:~/open-workbench/

# MacMini 上确认 node
export PATH="$HOME/.local/node-v24.18.0-darwin-arm64/bin:$HOME/.local/bin:$PATH"
node -v   # 期望 v24.18.x
```

### 4.2 补齐内网工具（逐项验证）

1. **dws**：已有 `~/.qoder/bin/dws`，缺 QoderWork shim。先在 MacMini 手动验证：
   `~/.qoder/bin/dws auth status`；随后确认**桥进程里**能否调用（本机经验：新 dws 被 esa 企业策略按祖先链拒）。
   若桥内被拒，把 QoderWork 的 shim 装到 `~/.qoderwork/bin/dws`（脚本优先用它），或改用其他已授权通道。
2. **ossutil**：从 MacBook 复制同架构二进制到 `~/.local/bin/ossutil`，配置只读同步用的 RAM 子账号
   （仅 `open-workbench/snapshots/` 前缀的 Get/Put/List）。凭据只进 `~/.ossutilconfig`（0600），不进工作台配置、不入 git。
3. **Python / 鲲鹏**：用 `~/.local/bin/python3.12`，安装/复制 `kunpeng_ecid` 模块；在 `config.json` 的 `bins.python3` 指向它。
4. **a1**：`a1 auth whoami -f json` 确认登录态。

### 4.3 BUC 会话（关键排雷）

MacMini 的 SSH 会话读不了 Chrome 目录（TCC：`Operation not permitted`）。两条路：

- **推荐**：给 launchd 里的 node 授予「完全磁盘访问权限」（系统设置 → 隐私与安全性 → 完全磁盘访问），
  然后在 MacMini 上启动常驻 Chrome 并登录 BUC/FBI，`browser.cdp` 指 `http://127.0.0.1:9222/json/list`。
- **兜底**：`profile.source.mode=manual`，在页面「个人中心 → BUC 会话」粘一次共享 Cookie；
  会话失效后需要重新粘（没有 Chrome 自动续期）。

验证：打开 `http://127.0.0.1:8765/health.html` 或 `curl -H 'X-Open-Workbench: 1' 127.0.0.1:8765/auth/status`，
`sessionState=ok` 且 `whoami` 工号正确。

### 4.4 初始化工作台

```bash
cd ~/open-workbench
node scripts/init.js                            # 铺快照模板、物化 _site/_caps、初始化凭据库
node tools/sync/role.js --role macmini --bucket <私有桶>   # 只开联网组；bucket 仅在用 OSS 兜底时需要
node scripts/serve.js --init                    # 生成登录凭据，记下一次性口令
npm run agent:install                           # 桥常驻
npm run remote:install                          # serve + sync 常驻
```

业务配置（`tools/aitable_*.json`、`cust_map.json`、`dingtalk_watch.json`、`lifecycle.json`、`campaign.json` 等）
从 MacBook 安全拷贝；它们不是快照，**不走 OSS**，复制后核对权限。

### 4.5 首次验证

```bash
npm run refresh -- --only data                  # 先验证探针/登录态
npm run refresh -- --only cust,okr,ppl          # 逐组验证内网取数
curl http://127.0.0.1:8780/health                # serve 自身探活（不含桥信息）
open http://127.0.0.1:8780/login                # 本机登录后进入「访问与设备」
node scripts/serve.js --devices                 # 设备台账（含权限/免密/最近活动）
npm run sync:status                             # 归属清单 / digest / 通道
```

从另一台办公网设备打开 `http://<MacMini 主机名>.local:8780/login`（或 `http://<MacMini-IP>:8780/login`）验收。
首次登录的**本机回环设备**自动获得写权限；其他设备默认只读，在「访问与设备」逐台授予。
MacBook 本地工作台的**头像菜单 → 访问与设备**同样保留入口：本地页填写 MacMini 地址后跳转远端管理页，不复制设备 API。

## 5. MacBook 切换

```bash
node tools/sync/role.js --role macbook --peer-root "$(ssh macmini 'echo $HOME')/open-workbench" --bucket <私有桶>
npm run sync:status
npm run remote:install -- --sync-only           # MacBook 只装同步；serve 不需要
```

保留本机桥与 `agent:install` 不变。切换后：

- MacBook 不再跑联网组，页面上的客户/PPL/OKR/钉钉等数据来自 MacMini 反向同步（10 分钟级）；
- 微信、CRS、案例、工业软件、千问案例、售前仍由本机产出；
- 两台桥都会跑钉钉类 live worker（`todayScan` 等），属已知重复调用；如需压成本，在 MacBook 设置页把
  `dingtalkToday / dingtalkTaskAi / dingtalkDttask` 调到更长周期或关闭，远端实时以 MacMini 为准。

## 6. 同步与运维

```bash
npm run sync:status        # 本机清单、缺失文件、digest、对端已应用版本、LAN 可达性
npm run sync:push          # 只推本机归属
npm run sync:pull          # 只拉对端归属
npm run sync:push -- --dry-run

node scripts/serve.js --reset-pass             # 保留部署配置，重置口令并清空设备
node scripts/serve.js --devices                # 查看访问设备与权限
node scripts/serve.js --grant-write <device-id>  # 服务端兜底授予写权限（运行中的 serve 需重启生效）
node scripts/serve.js --kick <device-id>       # 注销设备（清会话与免密；运行中的 serve 需重启生效）
```

- **通道**：`sync.json.channel=auto` 时先 `ssh <peer.host> true`，通即走 LAN rsync；不通走 OSS。
- **双写**：LAN 成功后仍会把同一份内容镜像到 OSS；内容未变但镜像缺失时下轮补推。这样可以随时离开办公网。
- **本机 manifest**：每次 push 都写 `~/.open-workbench/sync/<role>.json`，对端在办公网内可直接 `ssh cat` 走 LAN，
  不必等 OSS；MacMini 若想反向走 LAN，需在 `sync.json.peer.host` 填 MacBook 的主机名。
- **防旧盖新**：manifest 的 `digest` 未变则跳过；接收端先下载到 `data/.sync-tmp-*`，逐个 sha256 校验后 rename。
- **日志**：`~/.open-workbench/logs/sync.log`、`serve.log`、`serve.err.log`；桥日志仍在 `bridge.log`。
- **重启**：
  `launchctl kickstart -k gui/$(id -u)/com.open-workbench.serve`
  `launchctl kickstart -k gui/$(id -u)/com.open-workbench.sync`
- **桥代码变更后**：必须重启 `com.open-workbench.bridge` 才生效（无热加载）。

## 7. 已知降级

| 能力 | 远端表现 |
|---|---|
| 数字员工 Console | 页面隐藏（内嵌的是桥主机本地 daemon） |
| 案例视频 / 千问素材 / 工业软件产物 | 元数据可见；文件在 MacBook 上，MacMini 的 `/media/video`、`/artifact` 无对应文件，播放/预览失败 |
| 微信、CRS、本体 | 只读同步快照；MacMini 的桥没有微信解密库与 CRS inbox |
| 待回复候选（微信侧） | MacMini 桥只聚合钉钉候选；微信候选仍只在 MacBook 本地 |
| 远端写操作 | 默认只读；设备获写权限后经 `/bridge` 落到 MacMini 的配置与数据，不反向写 MacBook |

## 8. 安全与隐私

- 快照含客户名、GAAP、PPL、钉钉/微信摘要。serve 默认**只接受私网 + 回环**；可在 `serve.json.allow` 收窄到办公网段。
- 登录页面向私网开放，账号口令走 HTTP；仅建议在办公网使用，敏感操作回 MacMini 本机。
- 登录成功后下发 HttpOnly + SameSite=Lax 会话 Cookie（默认 12h，绑定来源 IP）；`fetch` / SSE / `<video>` Range 统一靠它放行。
- 设备台账 `~/.open-workbench/access.json`（0600）只存设备令牌 sha256 与元数据；可信设备可免密换会话，kick/注销立即清除。
  会话仅存内存：serve 重启后非可信设备需重新登录，可信设备会自动续会话。
- 口令只存 scrypt 摘要（`~/.open-workbench/serve.json`，0600），失败 10 次/分钟封禁 5 分钟；「访问与设备」可改口令并使其他设备下线。
- 本机回环设备默认可写；其他设备默认只读，写权限逐台授予。反代前 Cookie 与 Origin 会被剥掉，不进入桥进程。
- 反代剥离 `Origin / Cookie / Authorization / Referer`，不返回 CORS 头；静态快照拒绝跨站脚本加载（CORP + Sec-Fetch 检查）。
- OSS 用私有前缀 + 最小权限子账号；AK 只在 `~/.ossutilconfig`。
- `data/` 仍未入 git；分发副本不含任何快照。

## 9. 回滚

1. `launchctl bootout gui/$(id -u)/com.open-workbench.serve` 与 `.../com.open-workbench.sync`（或 `npm run remote:install -- --dry-run` 先核对）。
2. MacBook 执行 `node tools/sync/role.js --role macbook` 后手动把全部组开回：删除 `config.json` 的 `refresh.groups` 段即可恢复默认全开。
3. MacMini 上的快照与 MacBook 数据互不覆盖，回滚不丢数据；OSS 前缀可保留 30 天后清理。

## 10. 里程碑

| 阶段 | 出口标准 |
|---|---|
| M0 MacMini 环境 | 内网四件套登录态 + Chrome/BUC 可用；`refresh --only data` 通过 |
| M1 代码验证 | `npm test` 全绿；serve 认证 / 静态 / 反代 / 跨站拒绝测试通过 |
| M2 双跑观察 3 个工作日 | 两机 sync 每轮成功；远端页面 `_fetchedAt` 10 分钟内推进；无双写异常 |
| M3 切分收口 | MacBook 关闭联网组后页面数据仍新鲜；实时块以 MacMini 为准 |
