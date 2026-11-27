# 微信密钥获取（macOS · wxkey 工具链）

微信 4.x 桌面端为 Hardened Runtime + 沙盒，SIP 开启下任何非 Apple 签名工具都无法附加读内存；
取 SQLCipher 密钥只能走「克隆副本 → ad-hoc 重签 → lldb 断点采集」的取证式流程。工具链在
`tools/wxkey/`（wxmac.js 编排 + capture.js 通用驱动 + sqlcipher4.js 纯 Node 加解密 + build.js 快照构建 + sync.js 增量）。

## 数据保护设计（先读再动手）

- `/Applications/WeChat.app` **永不修改**；被改签名的只跑在 APFS clonefile 克隆的副本上。
- 原微信容器整份 `mv` 到 `*.sabak` 后克隆一份回原位，原始聊天数据全程不被客户端篡改；
  `restore` 负责把原容器搬回。
- 密钥落 `~/.open-workbench/wx/keys.json`（0600），解密库在 `~/.open-workbench/wx/decrypted/`，均不入仓库。

## 六步流程（顺序执行，可随时 status 看进度）

```bash
node tools/wxkey/wxmac.js doctor                  # 1) 环境自检：SIP / codesign / lldb / 微信版本
node tools/wxkey/wxmac.js prepare --yes [--kill]  # 2) 退微信 → 容器备份+克隆 → 副本去 hardened runtime 并注入 get-task-allow
node tools/wxkey/wxmac.js capture [--seconds 180] [--mode launch|attach]
                                                  # 3) 启动副本并在 CCKeyDerivationPBKDF 处断点采集密钥候选
                                                  #    （auto-login 抓不到时需在此步扫码重登一次）
node tools/wxkey/wxmac.js verify                  # 4) 逐库校验密钥（头部自洽探针），落 keys.json
node tools/wxkey/wxmac.js decrypt [--only message,contact,session]
                                                  # 5) SQLCipher 4 逐页解密到 decrypted/
node tools/wxkey/wxmac.js restore [--relaunch]    # 6) 恢复原容器并（可选）重启微信 —— 收尾必做
```

## 产物消费

1. 构建快照：`decrypt` 后由 `tools/wxkey/build.js` 读解密库，产出 `data/wechat.js|json`
   （wechat.html 消费）与 `graph_data.json` + `export/*.csv`（wxdump 兼容目录）。
2. 本体图谱：`setup.js set ontology.wechatDir <graph_data.json 所在目录>`（新鲜度阈值
   `ontology.maxAgeDays` 默认 7 天），ontology.html 人物·群组实体随此 enriched。
3. 增量同步：`sync.js`（常驻桥内已挂）监听微信活库 mtime/size 变化，整库重解密后自动重建快照，
   状态写 `data/wechat.state.json`——日常无需手动重跑六步。

## 注意

- capture 期间微信副本可能要求重新登录（安全策略），属预期；**不要在副本上产生新消息再 restore**，
  新数据会随克隆容器被丢弃。
- macOS 大版本升级后 SIP / codesign 行为可能变化，先重跑 `doctor`。
- 解密产物含全部聊天记录，属高敏个人数据：只落 `~/.open-workbench/wx/`，绝不入仓库、不外发；
  对客演示时 wechat 页在演示模式下整组隐藏。
