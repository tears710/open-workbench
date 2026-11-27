# skills-scan — 本地技能扫描（health.html「本地技能」Tab）

**位置**：`scripts/lib/skills.js`（扫描器）· 来源注册表 `assets/models/datasource-model.js` 的 `SKILL_SOURCES` ·
健康组登记 `HEALTH_GROUPS` 的 `{id:'skills'}` · 页面 `health.html` 第 6 个 Tab + `assets/pages/health.js` 的 `renderSkills`

## 四维分类（与 MCP 连接器同款口径，见 `scripts/lib/mcp.js`）

| 维 | 取值 | 判定依据 |
|---|---|---|
| ① 来源 role | `user` `~/.qoder/skills` · `plugin` `~/.qoder/plugins/cache/*/…/skills` · `qoderwork` `~/.qoderwork/skills` · `project` `<repo>/.qoder/skills` · `workbench` 本仓 `skill/SKILL.md` | 目录归属；多源同名合并、生效来源优先 |
| ② 生效性 | `effective: true/false` | 在启用目录且（plugin 时）`~/.qoder/settings.json` 的 `enabledPlugins` 含该 bundle；`skills-disabled/` 下 = false → 「未加载」徽章 |
| ③ 状态 | `ok` `degraded` `error` `disabled` `broken-link` `unknown` | frontmatter 完整 = ok；缺 `description` = degraded；解析失败/空文件 = error；**软链目标不存在 = broken-link**（本机实测 6 个） |
| ④ 可复用性 | `prompt-only` `tool-using` `slash-only` | 无 `scripts/` 且无 `references/` = prompt-only（**当前护栏下唯一可被工作台复用的类**）；有则 tool-using 标「不可复用」；description 含 `Invoke only via slash command` = slash-only |

`reusable`（页面汇总口径）= `effective && status==='ok' && 可复用性==='prompt-only'`。
断链的技能 `effective` 必须为 false、`reusable` 记 `unknown` 而不是 `tool-using`（后者会给错原因）。

## frontmatter 解析

- 只读前 64KB；`name` 与 `description` 都缺即判 error。
- 支持 YAML 块标量：`description: >` 折行用空格拼、`description: |` 保留换行（真实技能大量这么写，
  不处理会把整段描述渲染成一个 `>`）。
- `description` 截到 260 字符：health.js 被 22 个页面加载，快照体积要控。

## 用法与对账

```bash
curl -s -H 'X-Open-Workbench: 1' 127.0.0.1:8765/health/skills | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(JSON.stringify(j.skills.summary))})"
# 页面：health.html → 本地技能 Tab；「重新检测」= POST /health/check {group:'skills'}
```

- 默认只列 `status==='ok'`，「展开未连接」看全部；来源卡与搜索是筛选，与折叠叠加。
- 附 `usage:{usageCount,lastUsedAt}`（读 `~/.qoder/skill-usage.json`）与 frontmatter 的 `model/tools/version`。
- 可选用 `qodercli skills list --all` 做只读对账（超时 8s，失败降级为纯目录扫描）——目前未启用，目录扫描已够。

## 红线（照抄 `scripts/lib/scan.js` 口径）

- **只读**：只列目录 + 解析 frontmatter，**绝不调用 `qodercli skills enable/disable`**、不写任何宿主配置、不碰凭据。
- 未安装的来源整项隐藏（`SKILL_SOURCES` 里路径不存在就不出来源卡）。
- 技能复用通道（把 QoderCLI 的 `--tools ''` 放宽为 `--tools Skill`）**默认关**：
  需 `config.ai.skillReuse === true` 且技能名在 `config.ai.skills` 白名单内（`ai.skillAllowed`）；
  放宽面只多 Skill 一个工具，Bash/Read/Write 仍全禁，绝不加 `--dangerously-skip-permissions`。
  因此只有 prompt-only 类技能真正可复用——`Skill(...)` 只返回 SKILL.md 正文，没有 Read/Bash 可读其 `scripts/`。
