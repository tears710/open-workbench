#!/usr/bin/env bash
# Open Workbench · 卸载桥的 launchd 常驻服务（不删仓库、不删数据、不动 ~/.open-workbench 配置）
#
# 用法: uninstall-agent.sh [--purge-plist]
#   --purge-plist  连 ~/Library/LaunchAgents 下的 plist 与 .bak 一起删（默认只卸载并保留文件）
#
# 卸载后桥不再自动拉起：数据过期自动补刷随之停止，页面会显示「本地服务未运行」灰条。
# 需要时手动 npm run bridge 即可，纯静态页面行为不受影响。
set -euo pipefail

LABEL="com.open-workbench.bridge"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
PURGE=0
[ "${1:-}" = "--purge-plist" ] && PURGE=1

if launchctl print "gui/$(id -u)/${LABEL}" >/dev/null 2>&1; then
  echo "==> bootout ${LABEL}"
  launchctl bootout "gui/$(id -u)/${LABEL}" || true
else
  echo "==> ${LABEL} 未在运行"
fi
# 老版本 macOS / 非 gui 域兜底
launchctl remove "${LABEL}" 2>/dev/null || true

if [ "${PURGE}" = "1" ]; then
  rm -f "${PLIST}" "${PLIST}.bak"
  echo "==> 已删除 ${PLIST}"
else
  [ -f "${PLIST}" ] && echo "==> 保留 ${PLIST}（下次 install-agent.sh 可直接重装；加 --purge-plist 删除）"
fi

echo "── 卸载完成 ──────────────────────────────"
echo "  桥已不再自动拉起。手动启动：npm run bridge"
echo "  自动补刷随之停止；页面顶部会出现「本地服务未运行」提示条。"
