# test/ 目录约定（分域）

- `core/`：核心用例，必须只依赖本仓核心能力与公开契约；`npm test` 只跑这一层。
- `packs/<packId>/`：某个插件包的用例，目录名即 `plugin.json` 的包 id；`npm run test:packs` 递归跑全部。
  `packs/host/` 承载「包宿主 / 消费面 / 市场安装链路」基础设施用例（无业务包时可先行落位；业务包迁入后按 id 新增目录）。
- `helpers/`：跨域共用的测试助手（`_net.js` 取空闲端口、`_pages.js` 定位核心页或包页）。
- `fixtures/`：跨域夹具；单文件夹具与其用例同目录存放。
- python 用例（`test_python_correctness.py` / `test_whoami_parse.py`）由 `core/` 内的包装用例以 `cwd=仓库根` 调起，故留在 `test/` 根。

## 命令

| 命令 | 范围 |
| --- | --- |
| `npm test` | `test/core/*.test.js` |
| `npm run test:packs` | `test/packs/**/*.test.js` |
| `npm run test:coverage` | 以上两者（行覆盖 ≥70%） |

CI 在 Node 24/26 双版本下同时跑 `npm test` 与 `npm run test:packs`（分域过渡期不删任一层）。

## 拆分核对（2026-11-29 · ow/60667-test-split-domains）

- 拆分前：`node --test "test/*.test.js"` → 1590 用例 / 1584 通过 / 6 跳过 / 0 失败。
- 拆分后：core 1559（1553 通过 + 6 跳过）+ packs 31（31 通过）= 1590，通过数与跳过数不变，断言未删改。
- 逐文件对应：`core/` 下 178 个 `*.test.js` 与拆分前 `test/*.test.js` 同名同内容（仅路径前缀与相对引用调整）；
  以下 5 个文件移入 `packs/host/`：`pack_host`、`pack_consumers`、`plugins`、`plugins_cli`、`plugins_sign`。
- 助手/夹具：`_net.js`、`_pages.js` → `helpers/`；`fixtures/` 原位；dws 单文件夹具随 `fetch_dingtalk` 用例。