# llm — AI 通道（okrAi / ops 共用）

**requires**: `bin:qodercli|cred:llm-api-key`（二选一）；服务：okr.html AI 建议、钉钉群运营概要

## 通道选择（scripts/lib/ai.js 统一）

1. **QoderCLI（默认，推荐）**：随 Qoder 应用安装（`~/.qoder/bin/qodercli/` 下取版本号最新），复用本机登录态，**无需任何 Key**。`resolveBin` 支持该目录形态，`--version` 可自检。
2. **百炼（DashScope）兜底**：仅当无 QoderCLI 时启用。准备 DashScope API Key，二选一写入：
   - `node tools/credctl set llm-api-key`（加密存储，推荐）；
   - 或环境变量 `OW_LLM_API_KEY`（仅当次进程生效）。
   - 模型与地址若需定制，见 `tools/lifecycle.json` 的 `ops.llm` 段（baseUrl / model / cred 名）。

## 验证

- `npm run doctor` → `okrAi` / `ops` 就绪（QoderCLI 存在即可，不依赖 Key）；
- OKR 页点「AI 建议」→ `npm run okr-ai` 产出建议（**花钱动作，仅人工点击触发**）；
- `llm-api-key` 凭据同时供 dashscope 健康检测使用（有 Key 才检测）。

## 说明

- Key 只写不回显：响应与日志均脱敏；文件权限 0600。
- QoderCLI 子进程会剥掉继承的 `QODER_*` 环境变量（否则报 `sdk_invalid_args`）。
