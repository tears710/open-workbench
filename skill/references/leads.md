# leads — 拓新雷达

**requires** `bin:dws` + `session:dws` + `file:tools/aitable_leads.json`（无页面，快照 / MCP 消费）

## 开通步骤

1. 安装 DWS CLI（钉钉技能市场）并登录：`dws auth login`；确认 `command -v dws`。
2. 在钉钉创建/复制「拓新企业清单」AI 表格（多维表），从表格链接 `/i/nodes/<baseId>?sheetId=<tableId>&viewId=<viewId>` 取三个 ID，写入 `tools/aitable_leads.json`（个人配置，勿提交仓库）：
   ```json
   {
     "baseId": "<baseId>", "tableId": "<tableId>", "viewId": "<viewId>",
     "tableName": "拓新企业清单",
     "priorityProvinces": ["北京", "山东", "河南", "山西", "河北"],
     "radarCmd": ""
   }
   ```
   字段按**名称**映射（无需字段 ID），必需字段：企业名称 / 企业全称 / 官网 / 省份 / 城市 / 赛道 / 一句话 / 合作要点 / 最新信号时间 / ECID / 优先级 / 销售关联状态 / 关联详情 / 建联方式建议 / MaaS等级 / Qoder等级 / 千问办公等级 / Agent席位等级。缺任一即判 schema 漂移、拒绝覆盖旧快照。
3. 首次拉取：`npm run leads:pull`（或 `npm run refresh -- --only leads`）。
4. 销售关联状态以鲲鹏实时关联为准——拉取摘要会提示「申请前请在鲲鹏复核」。

## 数据口径

- **重点行动**（默认 Tab）：归属可动性漏斗 → 本周该动（可以关联 / 待核验）→ 产品线进攻名单（MaaS / Qoder / 千问办公 / Agent 席位 分段切换，按可动性分组）。
- 档位：`可以关联`（三查无人占用，可自己发起关联）/ `可以关联 · 区域外`（不交付 BTE）/ `待核验`（未匹配工商主体）/ `本团队已跟`（内部协同）/ `已被销售占用`（方案协同）/ `其他`（已是 KA、重复线索、无独立主体、未判定）。
- 产品切入只给等级（高 > 中高 > 中 > 低中 > 低 > 不适用），中高及以上算「这条线能打」。**工作台不合成综合分**，避免造出雷达之外的第二套口径。
- 电话 / 邮箱不入快照，只保留 `hasPhone` / `hasEmail`，用于判断冷建联可行性；要看具体联系方式去 AI 表格。

## 验证

- `data/leads.js` 快照存在且行数 / 档位分布符合本次拉取；
- 页脚「在 AI 表格中打开」链接可跳转。

## 说明

- 同步只在本机执行（dws 凭据不入仓库）；拉取失败保留旧快照，`leads-status.js` 标 degraded。
- 新线索要先跑 lead-radar（抓信源 + LLM 抽取 + 鲲鹏判定，花 LLM 调用费），跑完再点页内「同步 AI 表格」。
