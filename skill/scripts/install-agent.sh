#!/usr/bin/env bash
# Open Workbench · 把本地桥装成 launchd 常驻服务（数据过期自动补刷的前提）
#
# 用法: install-agent.sh [--dry-run] [--keep-existing]
#   --dry-run        只生成并校验 plist，打印到 stdout，不写 ~/Library 也不加载
#   --keep-existing  已有桥实例在跑时不接管（默认会 SIGTERM 优雅停掉它再交给 launchd）
#
# 为什么：scripts/lib/live/stale.js 的自动补刷挂在桥进程里。桥靠手动 npm run bridge 起，
#   关掉终端就没了；原先的工作日定时任务又依赖 Qoder 会话在线。两者都不满足「不需要人工干预」。
#
# 注意：变量一律写 ${VAR}——macOS 自带 bash 3.2 会把 $VAR 后的中文字节并进变量名
set -euo pipefail

LABEL="com.open-workbench.bridge"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${HERE}/../.." && pwd)"
TEMPLATE="${HERE}/${LABEL}.plist"
HOME_DIR="${HOME}"
OW_HOME_DIR="${OW_HOME:-${HOME}/.open-workbench}"
LOG_DIR="${OW_HOME_DIR}/logs"
PLIST_DEST="${HOME}/Library/LaunchAgents/${LABEL}.plist"

DRY=0
KEEP_EXISTING=0
for a in "$@"; do
  case "${a}" in
    --dry-run) DRY=1 ;;
    --keep-existing) KEEP_EXISTING=1 ;;
    *) echo "✗ 未知参数：${a}（支持 --dry-run / --keep-existing）" >&2; exit 2 ;;
  esac
done

die() { echo "✗ $1" >&2; exit 1; }
[ -f "${TEMPLATE}" ] || die "找不到 plist 模板：${TEMPLATE}"
[ -f "${ROOT}/scripts/bridge.js" ] || die "${ROOT} 看起来不是 Open Workbench 仓库（缺 scripts/bridge.js）"

# ---- 解析 node：要写进常驻配置，必须是版本升级后仍然存在的路径 ----
resolve_node() {
  if [ -n "${OW_NODE:-}" ]; then
    [ -x "${OW_NODE}" ] || die "OW_NODE 指向的文件不可执行：${OW_NODE}"
    echo "${OW_NODE}"; return 0
  fi
  local c
  # Homebrew 的 bin 软链跨版本稳定；Cellar 路径（…/Cellar/node/24.4.1/…）升级即失效，不用
  for c in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "${c}" ]; then echo "${c}"; return 0; fi
  done
  c="$(command -v node 2>/dev/null || true)"
  [ -n "${c}" ] || return 1
  # Qoder 桌面端注入的是 Electron 二进制，随应用版本漂移，不能写进 launchd
  case "${c}" in
    *Qoder*|*.app/*) return 1 ;;
  esac
  echo "${c}"
}
NODE_BIN="$(resolve_node)" || die "找不到可用的 node：装 Node.js >= 22.5，或用 OW_NODE=/path/to/node 指定"
NODE_OK="$("${NODE_BIN}" -p 'const v=process.versions.node.split(".").map(Number);(v[0]>22||(v[0]===22&&v[1]>=5))?"1":"0"' 2>/dev/null || echo 0)"
[ "${NODE_OK}" = "1" ] || die "Node.js 需 >= 22.5（${NODE_BIN} 是 $("${NODE_BIN}" -v 2>/dev/null || echo '未知版本')；分身/小橙/草稿库依赖 node:sqlite）"

# ---- PATH：launchd 不加载 shell profile，桥的 config.resolveBin 全靠它找 a1/dws/qodercli/python3 ----
NODE_DIR="$(dirname "${NODE_BIN}")"
dedupe_path() {
  local seen=":" out="" p
  local IFS=':'
  for p in "$@"; do
    [ -n "${p}" ] || continue
    case "${seen}" in *":${p}:"*) continue ;; esac
    seen="${seen}${p}:"
    out="${out:+${out}:}${p}"
  done
  echo "${out}"
}
AGENT_PATH="$(dedupe_path \
  "${HOME}/.qoder/bin" "${HOME}/.qoderwork/bin" "${HOME}/.local/bin" "${NODE_DIR}" \
  /opt/homebrew/bin /usr/local/bin /usr/bin /bin /usr/sbin /sbin)"

# ---- 生成 plist ----
mkdir -p "${LOG_DIR}"
render() {
  sed -e "s|__NODE__|${NODE_BIN}|g" \
      -e "s|__ROOT__|${ROOT}|g" \
      -e "s|__HOME__|${HOME_DIR}|g" \
      -e "s|__OWHOME__|${OW_HOME_DIR}|g" \
      -e "s|__PATH__|${AGENT_PATH}|g" \
      -e "s|__LOGDIR__|${LOG_DIR}|g" \
      "${TEMPLATE}"
}
if [ "${DRY}" = "1" ]; then
  echo "==> --dry-run：只渲染与校验，不写 ${PLIST_DEST} 也不加载"
  TMP_PLIST="$(mktemp -t open-workbench-bridge-plist).plist"
  render > "${TMP_PLIST}"
  plutil -lint "${TMP_PLIST}" >/dev/null || { cat "${TMP_PLIST}"; rm -f "${TMP_PLIST}"; die "plist 校验未通过"; }
  cat "${TMP_PLIST}"
  rm -f "${TMP_PLIST}"
  echo "==> 校验通过：node=${NODE_BIN} root=${ROOT}"
  exit 0
fi

# ---- 已有实例处置：两个桥会重复跑 worker（重复 AI 调用 + 抢 refresh 锁）----
# 以「端口探活」为准而不是 pid 文件：bridge.pid 是全局单文件、后写者覆盖，
# 且进程退出时只删自己那条——手动桥与临时桥交错起停后，文件可能已被删掉或指向别的实例。
find_live_bridge() {
  local p pid
  for p in 8765 8766 8767 8768 8769; do
    pid="$(lsof -nP -iTCP:"${p}" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
    [ -n "${pid}" ] || continue
    # 确认是 bridge.js，别误杀恰好占着端口的其他进程
    if ps -p "${pid}" -o args= 2>/dev/null | grep -q 'bridge\.js'; then
      echo "${pid}"; return 0
    fi
  done
  return 1
}
launchd_pid() {
  launchctl print "gui/$(id -u)/${LABEL}" 2>/dev/null | awk '/^[[:space:]]*pid =/{print $3; exit}'
}
stop_gracefully() {
  local pid="$1"
  echo "==> 停掉已有桥（pid ${pid}，SIGTERM 优雅退出：先停全部常驻 worker 再清 pid 文件）"
  kill -TERM "${pid}" 2>/dev/null || true
  for _ in $(seq 1 30); do kill -0 "${pid}" 2>/dev/null || return 0; sleep 0.3; done
  die "pid ${pid} 未在 9s 内退出；请手工确认后重跑"
}

LPID="$(launchd_pid || true)"
if [ -n "${LPID}" ]; then
  echo "==> 已有 launchd 实例（pid ${LPID}），先 bootout 再重装"
  launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
  for _ in $(seq 1 20); do kill -0 "${LPID}" 2>/dev/null || break; sleep 0.3; done
fi
LIVE="$(find_live_bridge || true)"
if [ -n "${LIVE}" ]; then
  if [ "${KEEP_EXISTING}" = "1" ]; then
    die "检测到手动启动的桥（pid ${LIVE}）且指定了 --keep-existing；请先停掉它再安装，否则会有两个桥重复跑常驻任务"
  fi
  stop_gracefully "${LIVE}"
fi

# ---- 写入并加载 ----
mkdir -p "$(dirname "${PLIST_DEST}")"
if [ -f "${PLIST_DEST}" ]; then
  cp "${PLIST_DEST}" "${PLIST_DEST}.bak"
  echo "==> 已备份旧 plist → ${PLIST_DEST}.bak"
  launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
fi
render > "${PLIST_DEST}.tmp"
plutil -lint "${PLIST_DEST}.tmp" >/dev/null || { cat "${PLIST_DEST}.tmp"; rm -f "${PLIST_DEST}.tmp"; die "plist 校验未通过（未覆盖现有文件）"; }
mv "${PLIST_DEST}.tmp" "${PLIST_DEST}"
chmod 0644 "${PLIST_DEST}"

launchctl bootstrap "gui/$(id -u)" "${PLIST_DEST}" || die "launchctl bootstrap 失败"
launchctl enable "gui/$(id -u)/${LABEL}" 2>/dev/null || true
# RunAtLoad 已经会拉起一次，不再 kickstart —— 否则同一轮装机会启动两次（runs=2），
# 第一次占掉的端口还会让第二次退到 8766，页面连到的就不是默认端口了
if [ -z "$(launchd_pid || true)" ]; then
  launchctl kickstart "gui/$(id -u)/${LABEL}" 2>/dev/null || true
fi

# ---- 起来没有：探活最多等 20s ----
echo "==> 等待桥就绪 …"
OK=""
for _ in $(seq 1 40); do
  for p in 8765 8766 8767 8768 8769; do
    if curl -s -m 2 -H 'X-Open-Workbench: 1' "http://127.0.0.1:${p}/health" 2>/dev/null | grep -q '"service":"open-workbench-bridge"'; then
      OK="${p}"; break
    fi
  done
  [ -n "${OK}" ] && break
  sleep 0.5
done

echo "── 安装结果 ──────────────────────────────"
echo "  LaunchAgent : ${PLIST_DEST}"
echo "  node        : ${NODE_BIN}（v${NODE_MAJOR}）"
echo "  仓库        : ${ROOT}"
echo "  日志        : ${LOG_DIR}/bridge.log · bridge.err.log"
if [ -n "${OK}" ]; then
  echo "  ✓ 桥已常驻：http://127.0.0.1:${OK}"
  echo "  自查：launchctl print gui/$(id -u)/${LABEL}"
  echo "  重启：launchctl kickstart -k gui/$(id -u)/${LABEL}"
  echo "  卸载：bash ${HERE}/uninstall-agent.sh"
else
  echo "  ✗ 20s 内未探活成功，看日志：tail -50 ${LOG_DIR}/bridge.err.log"
  exit 1
fi
