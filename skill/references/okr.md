# okr — OKR（CRD）

**requires**: `bin:python3` + `session:oa`；刷新组 `okr`（无页面，快照 / MCP `okr.mine` 消费）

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
- `data/okr.js` 快照存在且 `generatedAt` 为本次刷新时间（或 MCP `okr.mine` 能读到周期与目标）。

## 说明

- 财年周期动态定位（阿里财年 4 月起算）；跨周期回看用 `OW_OKR_PERIOD=FY26 npm run refresh -- --only okr` 覆盖。
- 本机编辑产物落 `data/okr_edits.json`（`from` 记导出时快照原值）；`npm run okr-sync` 先 dry-run 展示差异，逐项人工确认后才写 CRD。
