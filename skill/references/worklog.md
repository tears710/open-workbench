# worklog — 历史工作

**requires**: `bin:dws` + AI 表格配置 `tools/aitable_worklog.json` **或** 本地周报 `tools/inbox/worklog.md`；页面 workflow 视图

## 开通步骤

二选一（或并用）：

1. **AI 表格同步**：DWS 登录后，在 `tools/aitable_worklog.json` 配置工作日志表的 `appToken/tableId`，然后：
   - `npm run worklog:pull` 拉取；
   - `npm run worklog:seed` 首次建表/回填；
   - `npm run worklog:push` 本地分类结果回写。
2. **本地周报**：把历史周报整理为 `tools/inbox/worklog.md`（个人数据，勿提交仓库），`npm run worklog` 做语义分类。

## 验证

- workflow 视图按项目/客户聚类渲染历史工作条目；
- `caps[worklog].state === 'ok'`。
