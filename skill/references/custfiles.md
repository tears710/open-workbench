# custfiles — 客户文件清单

**requires**: `cap:cust` + `bin:dws` + `file:tools/aitable_custfiles.json`（无页面，快照消费）

## 开通步骤

1. 先开通 [cust](cust.md)。
2. DWS 登录（同 [leads.md](leads.md)）。
3. 在 `tools/aitable_custfiles.json` 配置客户文件登记表（`appToken/tableId`）。
4. 拉取：`npm run custfiles:pull`。

## 验证

- `data/cust_files.js` 快照就位，按客户归档的文件清单与触达时间可读；
- `caps[custfiles].state === 'ok'`。
