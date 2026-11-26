# cust — 客户池与画像

**requires**: `bin:python3` + `module:kunpeng_ecid` + `session:oa` + `config:devata.*` + `file:tools/cust_map.json`；页面 `lifecycle.html#grow:board`（D 持续经营 · 客户盘面）；刷新组 `cust`

## 开通步骤

1. 鲲鹏工具链（kunpeng_ecid Python 模块，可选集成）：安装 kunpeng-ecid MCP/skill 包后确认模块可导入；本机多处候选自动探测（`OW_KUNPENG_TOOLS` 可显式指定目录）。核心登录 / Cookie / 系统健康不依赖它；缺失时仅 cust / ppl / 画像能力置灰。
2. OA 登录态：同 [okr.md](okr.md) 第 2 步。
3. devata 报表定位（我的客户视图三件套）：从 devata「我的客户」页面 URL 取 `groupId` / `poolId` / `viewId`，然后：
   ```
   node scripts/setup.js set devata.groupId <id>
   node scripts/setup.js set devata.poolId <id>
   node scripts/setup.js set devata.viewId <id>
   ```
4. 客户名映射表 `tools/cust_map.json`：`客户池名称 → 简称/战役口径`（个人维护，含客户数据，勿提交仓库）；无此文件能力视为未配置。
5. 拉取：`npm run refresh -- --only cust`。
   - 连续被拦截（会话失效/风控）3 次或结果为空时**不写文件**保护旧快照；浏览器访问一次 devata 续期后重跑。

## 验证

- `caps[cust].state === 'ok'`；`lifecycle.html#grow:board` 客户明细表与画像抽屉（点客户名）渲染，含价值分层/组织招聘等鲲鹏数据。

## 说明

- 画像抽屉底部口径注脚固定提示 GAAP 口径差异。
- `tools/fetch/ecid_fetch.py` / `profiles_fetch.py` 输出为个人中间产物（pool_records.json / profiles.json），保持本机不入库。
