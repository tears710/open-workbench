# BUC 共享会话与凭据托管

## BUC 会话：一份 Cookie 覆盖全部内网平台

内网平台（`*.example.com` / `*.example.com`）**共用同一份 BUC 会话 Cookie**：凭据只存一份、
只校验一次——CRD 身份接口通过即视为全部平台有效，不逐平台存储 / 探测。
`config/platforms.json` 只登记该会话覆盖哪些平台（crd / devata / opportunity / codict / fbi）、
各自给谁取数、判活规格与浏览器续期入口。

### 登录（一次性）

```bash
npm run bridge     # 启动本地桥（127.0.0.1:8765，保持终端常驻）
```

打开 `profile.html#login`（或任意功能页被引导过去）：

1. 选 Cookie 来源：**Chrome profile**（默认）/ **手工粘贴** / **auto**（手工优先、缺失回落 Chrome）。
   - 手工粘贴格式：`Cookie:` 请求头原文、`a=b; c=d` 键值串、或 DevTools 复制的 JSON 数组均可；
     粘贴前先在浏览器访问一次任意内网站点保证会话新鲜。
2. 桥调 `tools/fetch/whoami.py` 请求 CRD `/sso/login/user/info`：跳 login.example.com 即会话失效；
   解析 `USER_INFO` 得工号（openId）/ 花名 / 部门 / 邮箱。
3. 凭据按用户落 `~/.open-workbench/users/<工号>/profile.json`（0600，值只写不回显）；
   页面 localStorage `sa.user` 只存身份不含凭据。
4. 回个人中心「校验」确认；头像菜单与 `health.html` 显示会话状态。

### 续期与失效

- 会话失效（页面数据陈旧 + health 页对应平台 bad）：**浏览器访问一次对应内网站点**（renew 入口见
  platforms.json）即续期，然后 `npm run refresh -- --only <组>` 重拉；连续被拦截 3 次脚本会保护旧快照不写。
- 首登认领当前数据；换人时旧数据归档到 `~/.open-workbench/users/<旧工号>/snapshots/`（`npm run init -- --reset`
  可重置）。

## credctl 加密托管（AES-256-GCM，值不入仓库不回显）

```bash
node tools/credctl.js init                                    # npm run init 已自动做
printf '%s' '{"password":"YOUR_API_KEY"}' | node tools/credctl.js set llm-api-key
node tools/credctl.js list                                    # 只列名称/URL/账号，绝不输出密码
node tools/credctl.js verify                                  # 加解密 roundtrip 自检
```

同岗位常托管的条目：

| 条目 | 用途 | 何时需要 |
|---|---|---|
| `llm-api-key` | 百炼 Key（AI 兜底） | 仅本机无 QoderCLI 时；优先级 `OW_LLM_API_KEY` env > 此条目 |
| `agentloop-sls` | AgentLoop 观测 AKSK | 用 agentloop.html 时，经页面「⚙ 凭据」或 credctl 写入 |
| `aliyun-ak` | 阿里云 AK | 案例库 OSS 通道（凭据链第二优先级） |

红线：让用户自己输入明文（stdin / 页面表单），**Agent 不经手、不回显、不写日志**。

## Chrome CDP（可选）

`browser.cdp` 默认 `http://127.0.0.1:9222/json/list`：campaign live 指标卡与 chrome 模式 Cookie 采集依赖。
Chrome 以 `--remote-debugging-port=9222` 启动即可；不开则相关 live 数据静默降级，不影响静态快照。

## 验证

- `health.html`：当前账号与共享 BUC 会话状态 ok，逐平台判活通过；
- `data/health.json` 的 `cookie.status === 'ok'` 且 `counts.cookieBad === 0`。
