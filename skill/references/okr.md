# okr — OKR（CRD）

**requires**: `bin:python3` + `session:oa`；页面 `okr.html`；刷新组 `okr`

## 开通步骤

1. 确认 python3 可用：`node scripts/setup.js get bins.python3`（非默认路径时 `node scripts/setup.js set bins.python3 /path/to/python3`）。
2. OA 登录态（同一 OA 域下平台共享，登录一次即可）：
   - 终端 `npm run bridge` 保持常驻；
   - 浏览器打开 `profile.html#login` → 填写 OA 系统链接（默认阿里 `https://login.example.com`，可改）→ 选浏览器登录态（Chrome / Chromium / Edge / Brave / Vivaldi）并选 profile，或粘贴 OA 会话 Cookie；
   - 回个人中心点「校验」（bridge 会验证一次会话有效性）。
3. 拉取数据：`npm run refresh -- --only okr`。
   - CRD 会话失效时刷新会失败且**不覆盖旧快照**；提示「浏览器访问一次 CRD 即续期后重跑」。

## 验证

- `npm run doctor -- --json` → `caps[okr].state === 'ok'`；
- `okr.html` 出现导航且周期数据渲染。

## 说明

- 财年周期动态定位（阿里财年 4 月起算）；跨周期回看用 `OW_OKR_PERIOD=FY26 npm run refresh -- --only okr` 覆盖。
- KR 进度在线编辑走页面「编辑层」→ bridge `sync-dry` / `sync-confirm`（写 CRD 前逐项人工确认）。
