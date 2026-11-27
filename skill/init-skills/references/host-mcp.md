# 宿主 MCP 接入 — kunpeng-ecid / crs_demand / sa-ontology

同岗位 SA 在 Qoder 宿主侧需要的三类 MCP。接入动作发生在 Qoder / QoderWork 宿主配置层，
工作台经 `scripts/lib/mcp.js` 从四处配置发现它们（`~/.qoder/settings.json` 生效宿主 / `~/.qoder/mcp.json` /
`~/.qoderwork/mcp.json` / config.json `mcpServers`），`health.html` 的「MCP 连接器」卡可看握手与工具数。

## 1. kunpeng-ecid-mcp（鲲鹏 CRM）

**一装两用**：既是宿主 MCP（agent 直接查企业数据 / 我的客户 / 商务项目），又被工作台 Python 拉取脚本当模块复用。

1. 安装 kunpeng-ecid skill（随 a1 skill 自动升级）：安装器自动在本机 Qoder / QoderWork 注册 `kunpeng-ecid`
   连接器，凭据读本机 Chrome 登录态（devata 页面登录过即可），**无需粘贴 Cookie**。
2. 确认模块目录存在（工作台按此序探测，`OW_KUNPENG_TOOLS` 可显式指定）：
   - `~/.qoder/skills/kunpeng-ecid-mcp/kunpeng_ecid.py`
   - `~/.qoderwork/tools/kunpeng-ecid/kunpeng_ecid.py`
3. 验证：`npm run doctor` 末尾「kunpeng_ecid（可选）：模块完整」；版本漂移会列出缺失方法名
   （必需面：`KunpengEcidClient.project_search` 等，与 cust / ppl 拉取脚本导入面一致）。
4. 前置：本机 Chrome 已登录 `devata.example.com`。

## 2. crs_demand_mcp（CRS MaaS 资源报备）

**宿主托管 OAuth：本机自持 token 直连被 CRS 拒 `[403/1008]`，刷新进程一律不直连**——数据只能由
Qoder 宿主调 MCP 产出，再落回工作台 inbox。

1. 在 Qoder 宿主完成 crs-demand 连接器授权（首次调用时宿主弹授权；授权失效重跑时同样在此续）。
2. 数据链路（宿主侧执行，工作台只读消化）：
   1. 宿主（QoderWake 定时任务或会话内）跑同步提示词 `tools/prompts/qoderwake_crs_sync_prompt.txt`：
      调只读工具 `crs-sfm-demand-my-tracked` 拉「本人作为 SA / BTE 跟进客户的报备单」（近 60 天，分页取满），
      大返回体落临时文件。
   2. 白名单裁剪写 inbox 并归一快照：
      ```bash
      node tools/fetch/crs_report_fetch.js --ingest <MCP 返回文件...> --days 60
      ```
      产出 `tools/inbox/crs_reports.json` + `data/crs_reports.js`（`window.__CRS_REPORTS__`）。
   3. 日常刷新：`npm run refresh -- --only crs`（只做 inbox 归一；inbox 缺失 / 超 3 天即 degraded）。
3. 验证：`data/crs_reports.js` 的 `ok=true / count>0`；lifecycle 页「D 持续经营 → MaaS 资源报备」Tab 渲染。
4. **只读红线**：绝不调用 crs-demand-save-with-item / crs-demand-submit / crs-demand-plan-revert /
   crs-demand-plan-cancel / crs-demand-approval-execute 等任何写工具；报备单的提交 / 撤回只由人在 CRS 前端操作。

## 3. sa-ontology（本体 MCP，本仓库自带）

把工作台个人本体图谱以 stdio MCP 暴露给宿主 agent（图谱查询 + 受限写工具）：

```bash
node scripts/setup.js mcp-register ontology   # 需 config.json mcp.hostWrite=true（默认 false，防误写宿主）
```

验证：Qoder 宿主连接器列表出现 `sa-ontology`；`health.html` MCP 卡握手 ok。

## 常见坑

- MCP 定义只登记在非生效宿主来源 → 页面标「未加载」（`effective:false`）；把配置挪进生效宿主
  `~/.qoder/settings.json` 或在设置页「接入生效宿主」。
- `npx` / `uvx` 形态的连接器需联网拉包，健康检测默认不自动握手，属预期。
- 宿主 OAuth 类连接器（crs_demand 等）命令行拿不到令牌，`health.html` 显示 `unauthorized` 属正常口径，
  以「宿主能否成功调通」为准。
