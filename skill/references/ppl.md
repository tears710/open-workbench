# ppl — 商务项目 PPL

**requires**: `cap:cust` + `config:lifecycle.ppl.viewId`；展示于客户画像抽屉

## 开通步骤

1. 先开通 [cust](cust.md)（PPL 随客户拉取链路取数）。
2. 在商务项目（PPL）系统复制目标视图的 `viewId`，写入 `tools/lifecycle.json`：
   ```json
   { "ppl": { "viewId": "<视图ID>" } }
   ```
3. 刷新：`npm run refresh -- --only cust`（PPL 随客户组一起拉）。

## 验证

- 画像抽屉内出现「商务项目」区块；
- `caps[ppl].state === 'ok'`。
