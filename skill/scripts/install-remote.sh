#!/usr/bin/env bash
# Open Workbench · 远端部署（serve + 快照同步）安装器
#
# 用法:
#   install-remote.sh [--serve-only|--sync-only] [--dry-run]
#
# 两台机器都可装 sync；serve 只在对外供页面的那台（MacMini）装。
# 安装前先准备：
#   MacMini  node scripts/serve.js --init        # 生成登录凭据
#   两台      node tools/sync/role.js --role macbook|macmini
#
# 变量一律写 ${VAR}：macOS bash 3.2 会把 $VAR 后的中文字节并进变量名。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${HERE}/../.." && pwd)"
HOME_DIR="${HOME}"
OW_HOME_DIR="${OW_HOME:-${HOME}/.open-workbench}"
LOG_DIR="${OW_HOME_DIR}/logs"
UID_NUM="$(id -u)"

MODE="all"
DRY=0
for a in "$@"; do
  case "${a}" in
    --serve-only) MODE="serve" ;;
    --sync-only) MODE="sync" ;;
    --dry-run) DRY=1 ;;
    *) echo "✗ 未知参数：${a}（支持 --serve-only / --sync-only / --dry-run）" >&2; exit 2 ;;
  esac
done

die() { echo "✗ $1" >&2; exit 1; }
[ -f "${ROOT}/scripts/serve.js" ] || die "${ROOT} 不是 Open Workbench 仓库（缺 scripts/serve.js）"

resolve_node() {
  if [ -n "${OW_NODE:-}" ]; then [ -x "${OW_NODE}" ] || die "OW_NODE 不可执行：${OW_NODE}"; echo "${OW_NODE}"; return 0; fi
  local c
  for c in /opt/homebrew/bin/node /usr/local/bin/node "${HOME}/.local/bin/node"; do
    [ -x "${c}" ] && { echo "${c}"; return 0; }
  done
  # MacMini 的 node 在 ~/.local/node-<版本>-darwin-<arch>/bin，随版本升级路径会变，安装时固定写入
  for c in "${HOME}"/.local/node-*/bin/node; do
    [ -x "${c}" ] && { echo "${c}"; return 0; }
  done
  c="$(command -v node 2>/dev/null || true)"
  [ -n "${c}" ] || return 1
  case "${c}" in *Qoder*|*.app/*) return 1 ;; esac
  echo "${c}"
}
NODE_BIN="$(resolve_node)" || die "找不到 node（可用 OW_NODE=/path/to/node 指定）"
NODE_OK="$("${NODE_BIN}" -p 'const v=process.versions.node.split(".").map(Number);(v[0]>22||(v[0]===22&&v[1]>=5))?"1":"0"' 2>/dev/null || echo 0)"
[ "${NODE_OK}" = "1" ] || die "Node.js 需 >= 22.5（当前 ${NODE_BIN}；分身/小橙/草稿库依赖 node:sqlite）"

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

[ "${MODE}" = "sync" ] || [ -f "${OW_HOME_DIR}/serve.json" ] || die "缺少 ${OW_HOME_DIR}/serve.json：先运行 node scripts/serve.js --init"
[ "${MODE}" = "serve" ] || [ -f "${OW_HOME_DIR}/sync.json" ] || die "缺少 ${OW_HOME_DIR}/sync.json：先运行 node tools/sync/role.js --role macbook|macmini"

render() {
  local tpl="$1"
  sed -e "s|__NODE__|${NODE_BIN}|g" \
      -e "s|__ROOT__|${ROOT}|g" \
      -e "s|__HOME__|${HOME_DIR}|g" \
      -e "s|__OWHOME__|${OW_HOME_DIR}|g" \
      -e "s|__PATH__|${AGENT_PATH}|g" \
      -e "s|__LOGDIR__|${LOG_DIR}|g" \
      "${tpl}"
}
install_one() {
  local label="$1" tpl="$2"
  local dest="${HOME}/Library/LaunchAgents/${label}.plist"
  [ -f "${tpl}" ] || die "找不到模板：${tpl}"
  if [ "${DRY}" = "1" ]; then
    echo "==> [dry-run] ${label}"
    render "${tpl}" | plutil -lint - >/dev/null || die "${label} plist 校验失败"
    render "${tpl}"
    return 0
  fi
  mkdir -p "${HOME}/Library/LaunchAgents" "${LOG_DIR}"
  local tmp="${dest}.tmp"
  render "${tpl}" > "${tmp}"
  plutil -lint "${tmp}" >/dev/null || { cat "${tmp}"; rm -f "${tmp}"; die "${label} plist 校验失败"; }
  mv "${tmp}" "${dest}"
  launchctl bootout "gui/${UID_NUM}/${label}" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/${UID_NUM}" "${dest}"
  launchctl enable "gui/${UID_NUM}/${label}" >/dev/null 2>&1 || true
  launchctl kickstart -k "gui/${UID_NUM}/${label}"
  echo "==> 已安装并启动 ${label}"
}

if [ "${DRY}" = "1" ]; then
  echo "==> --dry-run：node=${NODE_BIN} root=${ROOT} mode=${MODE}"
fi
[ "${MODE}" = "sync" ] || install_one "com.open-workbench.serve" "${HERE}/com.open-workbench.serve.plist"
[ "${MODE}" = "serve" ] || install_one "com.open-workbench.sync" "${HERE}/com.open-workbench.sync.plist"

echo "── 完成 ──────────────────────────────"
[ "${MODE}" = "sync" ] || echo "  登录页：http://<本机主机名或局域网 IP>:8780/login"
[ "${MODE}" = "serve" ] || echo "  同步日志：${LOG_DIR}/sync.log · 手动：npm run sync:status"
