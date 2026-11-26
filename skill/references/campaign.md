# campaign — 战役 / 述职口径

**requires**: `session:oa` **或** 本地口径文件 `tools/campaign.json`；展示于首页驾驶舱与画像抽屉

## 开通步骤

实时接口优先：配置 OA 登录态后刷新即从内网接口取战役口径。

本地口径文件（可选覆盖）：`tools/campaign.json` 定义当期战役目标、分段（MaaS/Agent/AICoding…）、述职挂载文档。字段以仓库 `migrate_personal.js` 迁移出的结构为准（个人数据，勿提交仓库）。

## 验证

- 首页驾驶舱「战役进度」区块出现且数字渲染；
- `caps[campaign].state === 'ok'`。

## 说明

- OA 登录态与本地文件都不满足时该区块整体隐藏（不显示空态）。
- 述职文档挂载：OKR 页脚与述职视图会读取口径文件中的文档标题与路径。
