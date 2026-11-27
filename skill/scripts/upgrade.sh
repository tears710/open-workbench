#!/usr/bin/env bash
# Open Workbench · 升级脚本：git pull --ff-only → doctor 重物化
# 用户配置（~/.open-workbench）与凭据不受升级影响
# 注意：变量一律写 ${VAR}——macOS 自带 bash 3.2 会把 $VAR 后的中文字节并进变量名
set -euo pipefail

DIR="${1:?用法: upgrade.sh <安装目录>}"
[ -d "${DIR}/.git" ] || { echo "{\"ok\":false,\"error\":\"${DIR} 不是 git 仓库（需为 install.sh 的安装目录）\"}"; exit 1; }

cd "${DIR}"
echo "==> git pull --ff-only"
git pull --ff-only

echo "==> npm run doctor -- --json"
echo "---- caps JSON（以下为脚本解析依据）----"
npm run doctor -- --json || true
echo "==> 升级完成。新增能力按 references/<id>.md 开通。"
