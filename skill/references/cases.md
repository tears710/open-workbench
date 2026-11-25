# cases — 解决方案案例库（HTML-PPT ＋ 本地视频）

**requires**: `file:tools/cases.json`，且以下任一源成立：
`bin:a1 + code.repos` / `bin:ossutil + oss.bucket` / `videos.dirs`（本地视频挂载）

## 开通步骤

1. 编写源声明 `tools/cases.json`（个人配置，勿提交仓库）：
   - **Code 平台源**：`{ "code": { "repos": [{ "repo": "<org/repo>", "mode": "collection" }] } }` + 本机 `a1` CLI 可用；
   - **OSS 源**：`{ "oss": { "bucket": "<bucket>", "publicBase": "<对外域名>", "altBase": "<原生端点>" } }` + 本机 `ossutil` 可用（`OW_OSSUTIL` 或 setup.js `set bins.ossutil <路径>`）；
   - **本地视频源**：`{ "videos": { "dirs": ["~/Documents/video_case"], "exclude": ["_*"], "ossPrefix": "video_case" } }`
     —— `dirs` 只读扫描（`~` 展开），一级目录即「案例集」、文件名即标题；`exclude` 按 `*` 通配匹配案例集名或文件名；
     `ossPrefix` 与桶内同名前缀交叉匹配出对外分享链接（仅公共读对象带，探活只发一次 HEAD）。
2. 拉取：`npm run refresh -- --only cases`（只记元数据：标题 / 大小 / 时长 / mtime，不复制视频本体）。
3. 播放走本地桥：`GET /media/video/<token>`（token = sha1(挂载名/相对路径) 前 12 位，URL 不出现真实路径与客户名；
   支持 HTTP Range/206 与 HEAD，越界软链与跨站媒体加载均拒绝）。桥没起时页面回落到 `ossPrefix` 的 OSS 直连（公开只读）。

## 验证

- 案例库页出现「视频案例」tab（未配置 `videos.dirs` 时整条 tab 隐藏）；
- 卡片可播放（进度条可拖＝Range 正常），时长徽标来自 ISO-BMFF `mvhd` 解析（webm 无时长）；
- 有 `ossPrefix` 交叉命中的卡片带 OSS 外链（复制给客户），本机 pf 域名被拦时播放仍走桥或 `altBase`；
- `caps[cases].state === 'ok'`。

## 说明

- 已知坑：OSS 混合 ACL 与 pf 域名在本机可能被云壳拦截（fallback 走内网域名）；Codeup 缺令牌时明确报缺失而不是空结果。
- 视频源按源 last-good，与 code / oss 同一套 `settle()` 缩水护栏；三源都无数据才保留旧快照。
- 演示模式（`html.demo`）不发起任何视频请求：播放器隐藏、显示「真实客户素材不外放」占位；案例集名与标题按项目词进脱敏词典。
