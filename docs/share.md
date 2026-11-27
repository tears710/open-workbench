# 只读分享

> 把当前工作台物化成**只读快照**，用令牌交给同事或外部评审；不启动本地桥、不提供写入口。

## 快速使用

```bash
# 1) 导出（默认合成数据，不含任何真实客户/同事信息）
npm run share -- export --out /tmp/ow-share

# 2) 起一个只监听 127.0.0.1 的只读服务（令牌至少 16 位；不传则生成一次性令牌）
npm run share -- serve --dir /tmp/ow-share --token <至少16位>

# 浏览器打开打印出的 http://127.0.0.1:<port>/?t=<token>
```

统一 CLI 等价命令：`open-workbench share export|serve ...`。

## 两种数据模式

| 模式 | 命令 | 数据来源 | 适用 |
| --- | --- | --- | --- |
| demo（默认） | `export --out <dir>` | 内置合成快照 + `data/*.example` 模板，**不读取**仓库里的真实 `data/*` | 产品演示、对外评审 |
| local | `export --out <dir> --with-data --yes` | 原样复制本机 `data/`（含个人数据） | 本人设备间搬运；**不要公开托管** |

清单 `share.json` 记录 `mode`、`containsPersonalData`、每个文件的 sha256，便于核对是否夹带真实数据。
输出目录非空时默认拒绝，覆盖需显式 `--force`。

## 访问控制与边界

- 服务只接受 `GET` / `HEAD`；其余方法 405。没有上传、删除、代理或桥接口。
- 令牌可放在 `?t=`、`Authorization: Bearer` 或 `ow_share` Cookie。首次带 `?t=` 访问会种下
  `HttpOnly; SameSite=Strict` Cookie，页面后续静态资源自动携带。
- 路径按根目录白名单解析：拒绝 `..`、点文件、软链接与目录；没有目录列表。
- 默认只监听 `127.0.0.1`。跨机访问请用 SSH 隧道或前置 HTTPS 反向代理，并把令牌当作密码保管。
  团队模式同理：不要直接暴露到公网（无 TLS、无锁定账户、无审计日志）。
- 令牌泄露等同快照泄露：换令牌 = 重启 serve 并换 `--token`；如需立即失效，停掉进程即可。
- 默认令牌模式是**单用户只读视图**；需要多人分权时用下面的团队模式（仍只读，不含协作编辑）。

## 团队空间 v1（只读）

在同一份快照上启用账号登录与按文件 ACL，适合把不同章节交给不同同事评审：

```bash
# 1) 建用户（口令从 stdin 读，避免进入 shell 历史；至少 12 位）
printf %s "team-password-123" | npm run share -- passwd --users /tmp/ow-users.json --name alice --role admin

# 2) 限制目录/文件（目录以 / 结尾；未命中的路径默认对已登录用户开放）
npm run share -- acl --users /tmp/ow-users.json --path data/ --roles admin
npm run share -- acl --users /tmp/ow-users.json --path pages/cases.html --roles admin,reviewer

# 3) 以团队模式启动（可不给令牌；给了令牌仍可作管理员应急入口）
npm run share -- serve --dir /tmp/ow-share --users /tmp/ow-users.json
# 浏览器打开 http://127.0.0.1:<port>/__login
```

- 配置文件 `users.json` 必须放在分享目录之外（CLI 会拒绝目录内路径，避免哈希随快照分发）：`{ schema, users:[{ name, role, salt, hash }], acl:[{ path, roles }] }`，
  口令用 scrypt 加盐哈希，文件写入为 0600；服务端只保存内存会话（默认 12 小时）。
- 登录：`GET /__login` 表单 → `POST /__login`；口令错误统一提示，按来源 IP 限制 5 分钟内 8 次失败（429）。
  会话 Cookie 为 `HttpOnly; SameSite=Strict`；登出为 `POST /__logout`，并校验同源 Origin。
- 授权：未命中 ACL 的路径允许所有已登录用户；命中后角色不在列表即 403（最长路径优先）。
- 令牌（`?t=` / Bearer）在团队模式下等同管理员，可绕过 ACL，用于应急与自动化。
- 边界：仍是只读（GET/HEAD），没有上传、协作编辑、用户自助注册或找回口令；会话不落盘，重启需重新登录。

## 安全提示

- `--with-data` 会把本机真实客户、同事与经营数据写进目录；分享前确认接收方与传输通道，
  不要把该目录上传到公共静态托管或代码仓库。
- 快照内的页面仍是完整前端壳，只读仅由服务端方法与静态文件约束保证；不要给该目录再加写接口。
