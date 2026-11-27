#!/usr/bin/env bash
# Open Workbench · 安装脚本（Skill 分发用）
# 用法: install.sh <目标目录> [repo] [tag]
#   repo 缺省读环境变量 OW_WORKBENCH_REPO；tag 缺省读 OW_WORKBENCH_TAG（空 = 默认分支）
# 输出：过程日志为人读，最后一段为 doctor --json 的 JSON（Agent 解析 caps 用）
# 注意：变量一律写 ${VAR}——macOS 自带 bash 3.2 会把 $VAR 后的中文字节并进变量名
set -euo pipefail

DEST="${1:?用法: install.sh <目标目录> [repo] [tag]}"
REPO="${2:-${OW_WORKBENCH_REPO:-}}"
TAG="${3:-${OW_WORKBENCH_TAG:-}}"

json_err() { echo "{\"ok\":false,\"error\":\"$1\"}"; exit 1; }

[ -n "${REPO}" ] || json_err "未指定仓库地址：传第 2 参数或设环境变量 OW_WORKBENCH_REPO"

# ---- 依赖检测 ----
for bin in git node npm; do
  command -v "${bin}" >/dev/null 2>&1 || json_err "缺少依赖 ${bin}：请先安装后再运行本脚本"
done
NODE_OK=$(node -p 'const v=process.versions.node.split(".").map(Number);(v[0]>22||(v[0]===22&&v[1]>=5))?"1":"0"')
[ "${NODE_OK}" = "1" ] || json_err "Node.js 需 >= 22.5（当前 $(node -v)；分身/小橙/草稿库依赖 node:sqlite）"

# ---- clone ----
if [ -e "${DEST}" ]; then
  [ -d "${DEST}" ] || json_err "目标路径已存在且不是目录：${DEST}"
  if [ -n "$(ls -A "${DEST}" 2>/dev/null)" ]; then
    json_err "目标目录非空：${DEST}（请换目录或先清理）"
  fi
fi
echo "==> clone ${REPO}${TAG:+ (tag: ${TAG})} → ${DEST}"
if [ -n "${TAG}" ]; then
  git clone --depth 1 --branch "${TAG}" "${REPO}" "${DEST}"
else
  git clone --depth 1 "${REPO}" "${DEST}"
fi

cd "${DEST}"

# ---- 初始化（铺 data/ 骨架，不写任何个人数据与凭据）----
echo "==> npm run init"
npm run init

# ---- 能力体检（自动物化 _caps.js / _site.js，输出 caps JSON）----
echo "==> npm run doctor -- --json"
echo "---- caps JSON（以下为脚本解析依据）----"
npm run doctor -- --json || true
echo "==> 安装完成。下一步：按 doctor 输出的 missing[].fix 逐项开通能力（见 skill/references/）。"
