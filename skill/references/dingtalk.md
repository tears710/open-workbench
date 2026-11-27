# dingtalk — 钉钉办公

**requires**: `bin:dws` + `session:dws` + `file:tools/dingtalk_watch.json`；页面 `dingtalk.html`

## 开通步骤

1. DWS CLI 安装并登录（同 [leads.md](leads.md) 第 1 步）。
2. 配置监控对象 `tools/dingtalk_watch.json`：待办表格、目标群 chatId、审批模板等（个人配置，勿提交仓库）。
3. 处理一次实时快照：`npm run dingtalk:todo:process`（常驻监听用 `npm run dingtalk:todo:watch`）。
4. 也可从钉钉导出离线快照导入：`npm run refresh:dingtalk:import -- <快照文件>`。

## 验证

- `dingtalk.html` 出现导航，待办/群消息/审批分区渲染；
- `caps[dingtalk].state === 'ok'`。

## 说明

- 处理失败保留旧 state 与快照（空数据不当作可用结果）。
