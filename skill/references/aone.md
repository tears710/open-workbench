# aone — Aone 仓库

**requires**: `bin:a1`；展示于 ⌘K 仓库搜索与数据新鲜度

## 开通步骤

1. 安装 a1 CLI 并按集团引导完成登录（`command -v a1` 确认可用；`setup.js set bins.a1 <路径>` 可显式指定）。
2. 刷新：`npm run refresh -- --only data`。

## 验证

- ⌘K 搜仓库名可命中并跳转 webUrl；
- `caps[aone].state === 'ok'`。
