# OA 登录态与凭据托管

## OA 登录态：一份 Cookie 覆盖同一 OA 下的全部平台

各公司 OA 不同：**OA 系统链接由用户自己在个人中心填写**（`profile.login.oaUrl`，默认阿里
`https://login.example.com`），生效域名由链接自动推导（如 `example.com` / `example.com`），
可手工增删后缀。同一 OA 域下平台**共用同一份会话 Cookie**：凭据只存一份、只校验一次——OA 身份接口
通过即视为全部平台有效，不逐平台存储 / 探测。`config/platforms.json` 只登记该会话覆盖哪些平台
（crd / devata / opportunity / codict / fbi）、各自给谁取数、判活规格与浏览器续期入口。

### 登录（一次性）

```bash
npm run bridge     # 启动本地桥（127.0.0.1:8765，保持终端常驻）
```

打开 `profile.html#login`（或从任意功能页右下角的未登录提示进入；**未登录不阻塞浏览**，功能页按快照只读可用）：

1. 填 **OA 系统链接**（默认阿里 `https://crd.example.com`，公司不同就换成本司 SSO 入口；填 `login.example.com`
   这类 SSO 跳板亦可——校验身份时会自动改用 CRD 的身份接口；`OW_OA_URL` 可覆盖默认）。
   点 **「从浏览器识别」**：桥 `GET /auth/detect` 按本机浏览历史与 Cookie 库域名（只读 host，不读值）给出候选并自动填入最可能的一个；
   首次打开登录页也会自动试一次，识别不出再手填。
   > macOS 提示 `Operation not permitted`：先给运行桥的终端 / launchd 的 node **以及 `bins.python3` 指向的解释器**
   > 授予「完全磁盘访问权限」（系统设置 → 隐私与安全性 → 完全磁盘访问，常显示为 `python3.12`，路径在
   > `~/.local/share/uv/python/.../bin/python3.12`）；识别失败时登录页会直接给出该设置入口。
   > 新版 Chrome（158+）会用 `com.apple.macl` 锁住自身数据目录，此时即便权限已开、任何非 Chrome 进程（含 cat / node）
   > 也会被拒——这种情况改用下一条的「工作台浏览器」，或「手工粘贴」会话 Cookie。
2. 选 Cookie 来源：**工作台浏览器** / **浏览器登录态** / **手工粘贴** / **auto**（手工优先、缺失回落浏览器）。
   - **工作台浏览器**（新版 Chrome 锁目录时的首选）：点「打开工作台浏览器」→ 桥拉起一个独立数据目录
     （`~/.open-workbench/chrome-profile`）+ 调试端口的 Chrome → 在窗口里登录一次 OA → 回到登录页点「登录」。
     桥经 DevTools 读会话，**不需要完全磁盘访问权限**，也不动你日常的 Chrome 配置；「从浏览器识别」读不到时
     会自动改扫这个窗口的 Cookie 域名与历史（结果标注来自工作台浏览器并自动切到该来源）。
   - 浏览器登录态支持 **Chrome / Chromium / Edge / Brave / Vivaldi**（`source.browser` 或 `OW_BROWSER`；只读本机 cookie 库）；
   - 手工粘贴格式：`Cookie:` 请求头原文、`a=b; c=d` 键值串、或 DevTools 复制的 JSON 数组均可；
     粘贴前先在浏览器访问一次任意 OA 站点保证会话新鲜。
3. 桥调 `tools/fetch/whoami.py` 请求该 OA：跳登录页 / 401 / 403 / 登录壳页即会话失效；能解析
   `USER_INFO` 或 JSON（`user` / `data` / `result` 包裹）就自动取工号 / 花名 / 部门 / 邮箱，
   解析不了则用手填的工号与显示名兜底。身份解析先于「登录壳」判断（应用页里出现 `login.*` 字样不算失效）。
4. 凭据按用户落 `~/.open-workbench/users/<工号>/profile.json`（0600，值只写不回显）；
   页面 localStorage `sa.user` 只存身份不含凭据。
5. 回个人中心「校验」确认；头像菜单与 `health.html` 显示会话状态。

### 续期与失效

- 会话失效（页面数据陈旧 + health 页对应平台 bad）：**浏览器访问一次对应 OA 站点**（renew 入口见
  platforms.json）即续期，然后 `npm run refresh -- --only <组>` 重拉；连续被拦截 3 次脚本会保护旧快照不写。
- 「工作台浏览器」登录的会话以快照存进 `profile.json`（取数脚本按手工同口径使用）：失效时在该窗口重新登录一次，
  回个人中心点「校验」即可把新会话同步进来（校验前会先经 CDP 取一次当前会话）。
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
| `agentloop-sls` | AgentLoop 观测 AKSK | 经 credctl 写入：`node tools/credctl set agentloop-sls` |
| `aliyun-ak` | 阿里云 AK | 案例库 OSS 通道（凭据链第二优先级） |

红线：让用户自己输入明文（stdin / 页面表单），**Agent 不经手、不回显、不写日志**。

## Chrome CDP（可选）

`browser.cdp` 默认 `http://127.0.0.1:9222/json/list`：campaign live 指标卡与 chrome 模式 Cookie 采集依赖。
Chrome 以 `--remote-debugging-port=9222` 启动即可；不开则相关 live 数据静默降级，不影响静态快照。

## 验证

- `health.html`：当前账号与共享 OA 登录态状态 ok，逐平台判活通过；
- `data/health.json` 的 `cookie.status === 'ok'` 且 `counts.cookieBad === 0`。

### 非阿里 OA 的逐平台判活

`config/platforms.json` 是 Cookie 类判活登记表（无凭据，可入仓库）。非阿里公司默认只保留
落在自己 OA 域内的平台行，阿里专属平台（CRD / 鲲鹏 / devata）自动跳过、不误报红色。
要按平台判活，复制一条 `{key, name, domain, renew, check}` 到 `platforms.json` 即可
（`check.kind` 支持 `api` / `redirect`；缺 `check` 只统计 Cookie 条数）。
