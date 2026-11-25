# CLI 工具链 — dws / a1 / qodercli / bl / aliyun / ossutil / python3

同岗位 SA 本机需要的命令行工具。工作台按 `assets/models/datasource-model.js` 的 `CLI_CHECKS` 逐个跑
各 CLI 自己的登录态子命令（不读不存令牌），`health.html`「CLI 登录态」卡与 `npm run doctor` 共用该结果。
路径覆盖一律走配置：`node scripts/setup.js set bins.<name> <路径>`（env 同名变量优先，如 `DWS_BIN`）。

## dws（钉钉 CLI）— 第一优先

钉钉系 5 个能力（dingtalk / leads / worklog / custfiles / ops）全压在它上面。

1. 安装：随 Qoder 安装（`~/.qoder/bin/dws`，工作台默认探测位）；QoderWork 自管一份（`~/.qoderwork/bin/dws`）。
   装在别处时显式指定：`node scripts/setup.js set bins.dws <绝对路径>`。
2. 登录：`dws auth login`（钉钉扫码授权）；确认 `dws auth status` 正常。
3. 版本能力边界：钉钉事件实时待办（`dingtalk.html` 待办区）需 **dws ≥ 1.0.62** 的 `event +listen-im`
   命令面，低版本宿主标 fatal 停机、区块为空（其余能力不受影响）。

### 三个已知坑

- **双二进制**：`~/.qoderwork/bin/ext/dws-core-darwin-arm64` 可能是下载失败的 HTML 错误页，shim 调它报
  `exec format error`；改用 `~/.qoderwork/bin/dws-core`（可执行版本）或重建 shim。
- **ENTERPRISE_NOT_AUTHORIZED**：不是代码问题——企业安全（ESA）按进程链拦截非 QoderWork shim 的企业凭证；
  换受信路径下的 dws 或联系安全开通。
- **错误信封在 stderr**：dws 出错时非零退出、错误 JSON 写在 stderr（stdout 为空）。写脚本 / 诊断时
  先看 stderr 的 `code` 字段，不要拿空 stdout 当数据为空。

## a1（内网平台 CLI）

- 内网安装（集团工具市场）；登录态：`a1 auth whoami -f json`。
- 消费点：⌘K 仓库搜索（Aone 近活跃仓库）、案例库 Code 平台元数据（`npm run cases`，与 OSS 二选一即可）。
- 路径覆盖：`setup.js set bins.a1 <路径>`。

## qodercli（AI 通道默认复用）

- 随 Qoder 安装，版本化目录形态（`~/.qoder/bin/qodercli/qodercli-<版本>`），工作台自动取版本号最大者，
  无需配置。
- 用途：OKR AI 建议（`npm run okr-ai`）、钉群 AI 概要、待回复建议——**免 API Key**。
- 没有 QoderCLI 的机器才需要百炼 Key 兜底：见 [buc-session.md](buc-session.md) 的 credctl 托管段。

## bl（百炼 CLI）— 待回复判定层

待回复的「是否需回复 / 寒暄 / 问句 / 紧急度」由百炼 `decision-model-preview` 判定（`scripts/lib/reply/decide.js`），
一次前向只出概率、不生成文本；建议正文仍由本机 qodercli 生成。

1. 安装：`npm i -g bailian-cli`（命令 `bl`，实测 2.5.0）。装在别处：`node scripts/setup.js set bins.bl <路径>`（env `BAILIAN_BIN`）。
2. 凭据（二选一）：`bl auth login --api-key`（存进 bl 自有配置，工作台只查存在性、永不读明文）；
   或 `node tools/credctl.js set llm-api-key`（与 DashScope 兜底同一条）。key 均不写 shell、不落仓库、不进日志。
3. 业务空间：设置页 → 待回复 → 「待回复判定（百炼决策模型）」填业务空间 ID（`config replyAi.decision.workspaceId`），
   默认 region `cn-beijing`；key 与空间必须配套——错配空间的端点报 403 `Workspace endpoint access denied`，
   key 自属空间过认证后未开模型才报 400。工作台显式拼 `https://{空间}.{region}.maas.aliyuncs.com` 端点，
   bl 配置里的出厂 `base_url`（dashscope 主站）不参与。
4. 边界：请求 JSON 走 stdin（`--request-file -`），key 只经子进程 env；判定层可出机（仅对方最后一条 ≤400 字 + 会话元数据），
   不落盘、不进日志。失败即旁路、规则层兜底，不挡候选聚合。

## aliyun CLI / ossutil（可选，案例库）

- 仅 `cases` 能力需要（Code 平台 + OSS 发布桶二选一或并用）：`aliyun sts GetCallerIdentity` /
  `ossutil ls` 验登录态。
- 阿里云凭据链：环境变量 `ALIBABA_CLOUD_ACCESS_KEY_ID/SECRET` > credctl `aliyun-ak` 条目 > 本机
  aliyun profile；AK 建议走 credctl 托管，不写进 shell 配置。

## python3

- OKR / 客户 / 系统状态等 Python 拉取脚本的运行时：`python3 -V`（≥3.8 实测可用）。
- 非系统解释器时：`setup.js set bins.python3 <路径>`；kunpeng 模块路径由 `bins.kunpengTools` /
  `OW_KUNPENG_TOOLS` 指定（缺省按 kunpeng-ecid skill 安装目录自动探测）。

## 验证

```bash
npm run doctor -- --json     # 相关 caps 的 missing[].fix 清空；health.html CLI 登录态逐行 ok
```
