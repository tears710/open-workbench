# custfiles — 客户文件清单

**requires**: `cap:cust` + `bin:dws` + `file:tools/aitable_custfiles.json`；展示于 `lifecycle.html#grow:board` 客户盘面与经营卡

## 开通步骤

1. 先开通 [cust](cust.md)。
2. DWS 登录（同 [leads.md](leads.md)）。
3. 在 `tools/aitable_custfiles.json` 配置客户文件登记表（`appToken/tableId`）。
4. 拉取：`npm run custfiles:pull`。

## 验证

- lifecycle 客户盘面 / 经营卡的触达时间轴出现「本地文件」分组与清单；
- `caps[custfiles].state === 'ok'`。
