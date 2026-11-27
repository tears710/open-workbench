# kb — 知识库检索

**requires**: `config:kb.sources` + `bridge`；页面 `kb.html`（设置页 `kb-settings`）

## 开通步骤

架构：联邦检索（钉钉文档/Wiki、Obsidian、本地文件夹、百炼索引、阿里云官方文档并行查）+ LLM 总结（用 [llm.md](llm.md) 的 key）。

1. 打开 `kb-settings.html`（或经 bridge `PUT /kb/config`）添加知识源：
   - **钉钉**：走 DWS 会话，选择空间/知识库；
   - **Obsidian**：指定 vault 目录路径；
   - **本地文件夹**：指定任意目录（`~/docs` 或绝对路径），只读索引 `*.md` / `*.markdown` / `*.txt`，可设子目录过滤；不依赖 Obsidian；
   - **阿里云官方文档**：零凭据、开箱可用，勾选要检索的产品（默认预置 10 个，可从 400+ 产品里加）；
   - **百炼**：配置索引与 API Key。
2. 检测连通：设置页「测试」或 bridge `POST /kb/test`。
3. 检索实时进行（不依赖 refresh 快照），需本地桥在线。

## 验证

- kb.html 搜索命中各源结果并附「打开原文」链接；
- `caps[kb].state === 'ok'`。

## 说明

- 仅在线模式（离线时页面隐藏）；钉钉文档写入相关坑见仓库 docs（引用块内列表、版本回读）。
- 阿里云官方文档走官方 `llms.txt` 两级索引（根索引 → 产品索引 → `.md` 正文），只读、无需授权，
  命中链接去掉 `.md` 即 HTML 页面，可直接贴给客户当出处。索引解析结果缓存
  `~/.open-workbench/cache/kb-aliyundoc/`（TTL 24h，取新失败回落上次结果），不占 `data/` 快照登记。
  单次检索最多新拉 6 个产品索引以压住冷启耗时；只覆盖公开产品文档，报价/商务政策/未发布产品不在内。
