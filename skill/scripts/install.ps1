# Open Workbench · Windows 安装脚本（Skill 分发用）
# 用法：powershell -ExecutionPolicy Bypass -File skill\scripts\install.ps1 -Dest <目标目录> [-Repo <仓库地址>] [-Tag <tag>]
#   Repo 缺省读环境变量 OW_WORKBENCH_REPO；Tag 缺省读 OW_WORKBENCH_TAG（空 = 默认分支）
# 输出：过程日志为人读；失败时输出一行 {"ok":false,"error":"..."}，成功末尾为 doctor --json 的 JSON（Agent 解析 caps 用）
param(
  [Parameter(Mandatory = $true)][string]$Dest,
  [string]$Repo = $env:OW_WORKBENCH_REPO,
  [string]$Tag = $env:OW_WORKBENCH_TAG
)

$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  Write-Output (@{ ok = $false; error = $Message } | ConvertTo-Json -Compress)
  exit 1
}

if (-not $Repo) { Fail '未指定仓库地址：传 -Repo 或设环境变量 OW_WORKBENCH_REPO' }

# ---- 依赖检测 ----
foreach ($bin in @('git', 'node', 'npm')) {
  if (-not (Get-Command $bin -ErrorAction SilentlyContinue)) {
    Fail "缺少依赖 ${bin}：请先安装后再运行本脚本"
  }
}
$nodeOk = (& node -p 'const v=process.versions.node.split(".").map(Number);(v[0]>22||(v[0]===22&&v[1]>=5))?"1":"0"').Trim()
if ($nodeOk -ne '1') { Fail "Node.js 需 >= 22.5（当前 $(& node -v)；分身/小橙/草稿库依赖 node:sqlite）" }

# ---- 目标目录 ----
if (Test-Path $Dest) {
  if (-not (Test-Path $Dest -PathType Container)) { Fail "目标路径已存在且不是目录：${Dest}" }
  if ((Get-ChildItem -Force $Dest | Measure-Object).Count -gt 0) { Fail "目标目录非空：${Dest}（请换目录或先清理）" }
}

# ---- clone ----
$cloneTag = if ($Tag) { " (tag: ${Tag})" } else { '' }
Write-Output "==> clone ${Repo}${cloneTag} → ${Dest}"
if ($Tag) {
  & git clone --depth 1 --branch $Tag $Repo $Dest
} else {
  & git clone --depth 1 $Repo $Dest
}
if ($LASTEXITCODE -ne 0) { Fail "git clone 失败（退出码 ${LASTEXITCODE}）" }

Push-Location $Dest
try {
  # ---- 初始化（铺 data/ 骨架，不写任何个人数据与凭据）----
  Write-Output '==> npm run init'
  & npm run init
  if ($LASTEXITCODE -ne 0) { Fail "npm run init 失败（退出码 ${LASTEXITCODE}）" }

  # ---- 能力体检（自动物化 _caps.js / _site.js，输出 caps JSON）----
  Write-Output '==> npm run doctor -- --json'
  Write-Output '---- caps JSON（以下为脚本解析依据）----'
  & npm run doctor -- --json
  Write-Output '==> 安装完成。下一步：按 doctor 输出的 missing[].fix 逐项开通能力（见 skill/references/）。'
} finally {
  Pop-Location
}
