# CSV / JSON 连接器

把本机 CSV / TSV / JSON 文件转成工作台可用的只读快照。零依赖、单机执行，不联网。

## 用法

```bash
npm run connect -- add --name leads --file ~/Downloads/leads.csv --redact 手机号,邮箱
npm run connect -- list
npm run connect -- run            # 源文件更新后重新物化（可加 --dry-run）
npm run connect -- remove --name leads --confirm leads
```

- `--name`：`^[a-z][a-z0-9_-]{0,31}$`，不能与内置数据集重名；产物固定为 `data/conn_<name>.json` / `.js`。
- `--file`：`.csv` / `.tsv`（默认制表符）/ `.json`；也可用 `--format csv|json` 与 `--delimiter ,|;|tab` 覆盖。
- `--redact`：按字段名把值替换为 `[redacted]`；`--drop`：直接不输出该字段。字段名支持中文，但不能含逗号。
- `--replace`：源或字段配置变化后覆盖同名连接器；不加时重名会失败。
- `--dry-run`：只解析与校验，不写任何文件。

## 产物

| 文件 | 内容 |
| --- | --- |
| `data/conn_<name>.json` | `{ generator, name, generatedAt, source(basename), count, fields, rows }` |
| `data/conn_<name>.js` | `window.__CONNECTOR__['<name>'] = <同上对象>` |
| `data/connectors.json` / `.js` | 已登记连接器索引（名称、字段、行数、脱敏字段、更新时间） |

页面按需加载 `.js` 即可消费；`source` 只保留文件名，绝对路径只写在本机
`~/.open-workbench/connectors.json`（0600）。

## 边界

- 源文件 ≤ 5MB；≤ 20000 行；≤ 64 列；单元格 ≤ 10000 字符，超限直接拒绝，不做静默截断。
- CSV 按 RFC4180 子集解析：BOM、CRLF、引号包裹、双引号转义、字段内换行；表头重复或行列不齐会报错。
- JSON 接受顶层数组，或 `{ rows: [] }` / `{ items: [] }` / `{ data: [] }`；每条必须是对象。
- 目标文件已存在且不是连接器生成（无 marker）时拒绝覆盖，避免误伤真实快照。
- 删除必须 `--confirm <name>` 与名称一致；只删 `conn_<name>.*`，不触碰源文件。

## 隐私

连接器不做自动 PII 识别，脱敏需要显式声明字段。`data/` 已被 `.gitignore` 排除，
提交前仍建议 `git status` 复核；不要把含客户信息的快照带进示例或截图。

## 飞书待办快照（只读）

飞书暂不做在线授权，只消费本机 `data/feishu.json`（格式见 `data/feishu.json.example`）。
把开放平台 Task v2 的响应原样存进去也可以，两种形态都认：

```json
{ "fetchedAt": "2026-11-26T09:00:00+08:00",
  "me": { "openId": "ou_xxx" },
  "items": [
    { "id": "task_1", "title": "确认客户方案", "due": "2026-12-01 18:00",
      "priority": "high", "atMe": true, "link": "https://example.feishu.cn/task/1" }
  ] }
```

或 `{ "data": { "items": [{ "guid", "summary", "due": { "timestamp" }, "completed_at", "members" }] } }`。
`members` 里 role 为 assignee 且命中 `me.openId` 的条目标为 @我；`completed_at` 非 `"0"` 的自动跳过。

- 入口：`npm run refresh -- --only todo`，之后 `todo.html` 会多出「飞书待办」来源与筛选。
- 每份快照最多取 200 条未完成条目，标题 / 详情超长截断，`link` 只放行 http(s)。
- 适配器契约在 `scripts/lib/im/index.js`：新增 IM 只需注册 `{ id, label, collect }`，
  快照放 `data/<id>.json`，待办汇总按 `im.ids()` 自动并入。
- 本模块只读快照，不联网、不接触 token / Cookie；`data/` 不入库，提交前自行复核。
