# 微信密钥获取（macOS · wxkey 工具链）

微信 4.x 桌面端为 Hardened Runtime + 沙盒，SIP 开启下任何非 Apple 签名工具都无法附加读内存；
取 SQLCipher 密钥只能走「克隆副本 → ad-hoc 重签 → lldb 断点采集」的取证式流程。工具链在
`tools/wxkey/`（wxmac.js 编排 + capture.js 通用驱动 + sqlcipher4.js 纯 Node 加解密 + build.js 快照构建 + sync.js 增量）。

## 数据保护设计（先读再动手）

- `/Applications/WeChat.app` **永不修改**；被改签名的只跑在 APFS clonefile 克隆的副本上。
- 原微信容器整份 `mv` 到 `*.sabak` 后克隆一份回原位，原始聊天数据全程不被客户端篡改；
  `restore` 负责把原容器搬回。
- 密钥落 `~/.open-workbench/wx/keys.json`（0600），解密库在 `~/.open-workbench/wx/decrypted/`，均不入仓库。
- 兼容模式（沙盒初始化死锁时）会在 `~/Documents` 建 `xwechat_files` / `app_data` 两个软链指向克隆容器；
  仅本工具创建，`restore`（或下次 `prepare`）自动拆除，克隆容器内的实体不动。

## 六步流程（顺序执行，可随时 status 看进度）

```bash
node tools/wxkey/wxmac.js doctor                  # 1) 环境自检：SIP / codesign / lldb / 微信版本
node tools/wxkey/wxmac.js prepare --yes [--kill] [--no-sandbox]  # 2) 退微信 → 容器备份+克隆 → 副本去 hardened runtime 并注入 get-task-allow
node tools/wxkey/wxmac.js capture [--seconds 180] [--mode launch|attach] [--no-fallback]
                                                  # 3) 启动副本并在 CCKeyDerivationPBKDF 处断点采集密钥候选
                                                  #    （auto-login 抓不到时需在此步扫码重登一次）
node tools/wxkey/wxmac.js verify                  # 4) 逐库校验密钥（头部自洽探针），落 keys.json
node tools/wxkey/wxmac.js decrypt [--only message,contact,session]
                                                  # 5) SQLCipher 4 逐页解密到 decrypted/
node tools/wxkey/wxmac.js restore [--no-relaunch] # 6) 恢复原容器并重启微信 —— 收尾必做
```

## 后台会话 / 新版 macOS 兼容（自动，无需手改）

- **GUI 会话**：agent 或后台 shell 常缺 `SECURITYSESSIONID`，直接拉起 App 会 `!cgsConnection`
  （无窗口、截图一片空白）。`prepare / capture / restore` 自动从 `launchctl print gui/<uid>`
  取 GUI 会话号注入子进程（`open`、`lldb`、`spawn` 都带上），无需手动 export。
- **沙盒初始化死锁**：新版 macOS 对 ad-hoc 重签的沙盒副本会卡在 `_libsecinit_appsandbox`
  （容器元数据绑定原始 team，副本无 team）。`capture` 首次启动前先试启动 3 秒采样探测，
  命中即自动切「去沙盒重签（`--deep`，仅保留 get-task-allow / JIT / 库验证放宽）+
  `~/Documents/{xwechat_files,app_data}` 软链桥接回克隆容器」，并把 `signMode/sandboxHang`
  记进 state；`restore` 会自动拆除桥接。也可提前显式 `prepare --yes --kill --no-sandbox`。
- `doctor` 新增「GUI 会话 / 容器签名归属 / 副本签名模式 / 数据桥接」四行，一眼确认当前模式。
- 页面向导走同一套逻辑（「③ 采集密钥候选」内部自动回退），页面无需改动。

## 页面驱动（推荐路径）

`pages/wechat.html → 接入微信`（页内三步：找到微信 → 获取钥匙 → 装上 AI 帮手） 已把上面六步做成向导，不用手敲命令：

1. **定位**：自动扫描微信客户端 / 数据容器 / 账号目录（只读，变化自动刷新），可用 `config.wechat.appPath|containerPath` 覆盖。
2. **取密钥**：页面内逐步执行 doctor → prepare → capture → verify → decrypt → restore；
   prepare / restore 会二次确认，执行中可看脱敏日志尾；桥接口为 `/wechat/locate`、`/wechat/keys/job`（POST 起步骤、GET 看进度、`/cancel` 中断）。
3. **装 QoderWake**：`config.qoderwake.downloadUrl`（仅 https）配置官方下载入口，装好后到「AI 分身」。

## 发送通道与接管（Waker）

- **发送通道**：macOS UI 自动化（AppleScript + System Events 驱动本机微信窗口），`config.wechat.send.enabled` 默认 **false**，
  `disclosure` 默认 **true**（自动补 AI 披露）。需要微信在跑、终端授予「辅助功能」；页面「AI 分身」上方可开关，`GET /waker/status` 的 `send` 报就绪原因。
- **输入与输入法**：会话名与正文都经剪贴板粘贴（`keystroke` 敲中文会被输入法/键盘布局改字，
  导致搜索不到或搜到别的会话）；发送后恢复原剪贴板。
- **前台定位**：每次按键前都确认微信有主窗口且 `frontmost` 是 WeChat（最多尝试把微信抬到前台 5 秒，
  并 `AXRaise` 主窗口）；激活不了就中止并报 `wechat_not_frontmost` / `wechat_no_window` / `wechat_offline`，
  **一个键都不敲**——否则群名和正文会被打进当时的前台应用（例如别的应用的搜索框）。
- **发送前会话校验**：微信搜索框只认第一条结果，名字打错/重名会发错群。`sender` 先用 `data/wechat.json`
  裁决目标：有 `convId` 时以 id 取快照里的最新会话名（顺带修正改名后的过期绑定名）；只有名字时要求**精确且唯一**。
  未匹配（`conv_not_found`，附相近会话）、重名（`ambiguous_conv`）、会话数据不可读（`conv_unverified`）一律拒发，
  不会再把名字交给微信搜索去猜。发错群只能本人在 2 分钟内于微信里撤回。
- **会话级接管**：绑定 Waker 后对单个群/单聊打开「接管」（`POST /waker/bindings/auto`）；真发送还要求全局发送通道开启。
- **自动回复 worker**（`scripts/lib/waker/auto.js`）：`config.wakerAuto.mode` 默认 `off`，微信同步事件驱动 + `intervalMs` 兜底；
  只回 `maxAgeSec` 内的消息，单会话 `cooldownSec`/`maxPerHour` 与全局 `maxPerDay` 限频，命中报价/承诺/POC/合同一律拦截转人工（写 `alert` 表，页面可处理）。
- **校验通过就直发，只在微信里打字时让路**：只有当前台应用是微信、且 HID 空闲时长小于 `config.wakerAuto.idleMinSec`
  （默认 30 秒，0 = 关闭）时才只拟稿不发送——草稿留内存、游标不推进、不发告警，审计行标「等待空闲」，
  `idleRetryMs`（默认 15 秒）后再看；停手后命中草稿缓存直接发，不重复烧模型。在别的应用里忙也照发
  （HID 空闲分不清在哪儿打字，否则永远等不到 30 秒空闲、草稿拖到 `maxAgeSec` 过期只能人工放行）；
  微信里连续打字超过 `idleMaxWaitSec`（默认 120 秒）也兜底直接发。页面「立即检查」（`by=page`）不受此限。
- **游标跟着发送走**：自动回复拟稿时不动游标，只有在发送成功（或命中拦截转人工）后才推进；
  这样「拟了没发」（等空闲、发送通道未就绪、发送失败）的消息下一轮还会补，不会静默丢失。
  发送顺序固定为：激活并抬起微信主窗口 → 校验 frontmost → 搜索框粘贴群名 → 回车 → 粘贴正文 → 回车。
- **草稿优先**：拟稿在内存，发送前凭 `fp` 取回；正文不落盘、不进日志（只记会话哈希与长度）。
- **快模型 + 短超时**：`config.waker` 默认 `{ model: 'fast', reasoningEffort: 'low', timeoutSeconds: 90 }`，
  自动拟稿走快模型、低推理，超时按「未产出答复」处理、下一轮再试；想换回深思模型就把 `model` 改成 `auto`/`ultimate`。
- **审计即时可见**：新消息一到（`wechat-sync` 事件）先落一条 `received`（已收到）记录 + `received` 事件，
  不烧模型；排队拟稿时同一条记录推进到 `drafting`（拟稿中），模型返回后覆盖成 `draft`/`intercepted`/`error`，
  发送后再落到 `sent`/`send_failed`。被限频/冷却挡住的消息也会先留下「已收到」，不会静默消失。
  页面「AI 分身」每 3 秒拉一次执行记录；微信快照同步由 fs.watch 盯 `db_storage` 驱动（库文件一变就补一轮，
  防抖 1 秒、最小间隔 5 秒，无变化轮约 0.3 秒），`intervalMs`（默认 20 秒）只做兜底——新消息真正落盘后
  1～2 秒内就能看到「已收到」；真正的上限是微信自身把消息 checkpoint 进主库的时机。执行记录挂在每个会话行下方，点「执行记录」展开。
- **人工决定也推游标**：明细页「放行发送」「拦截」「人工处理」成功后同样推进游标，
  自动接管不会再把同一条消息拟一遍、发重复。

## 产物消费

1. 构建快照：`decrypt` 后由 `tools/wxkey/build.js` 读解密库，产出 `data/wechat.js|json`
   （wechat.html 消费）与 `graph_data.json` + `export/*.csv`（wxdump 兼容目录）。
2. 本体图谱：`setup.js set ontology.wechatDir <graph_data.json 所在目录>`（新鲜度阈值
   `ontology.maxAgeDays` 默认 7 天），ontology.html 人物·群组实体随此 enriched。
3. 增量同步：`sync.js`（常驻桥内已挂）监听微信活库 mtime/size 变化，整库重解密后自动重建快照，
   状态写 `data/wechat.state.json`——日常无需手动重跑六步。

## 注意

- capture 期间微信副本可能要求重新登录（安全策略），属预期；**不要在副本上产生新消息再 restore**，
  新数据会随克隆容器被丢弃。
- macOS 大版本升级后 SIP / codesign 行为可能变化，先重跑 `doctor`。
- 解密产物含全部聊天记录，属高敏个人数据：只落 `~/.open-workbench/wx/`，绝不入仓库、不外发；
  对客演示时 wechat 页在演示模式下整组隐藏。
