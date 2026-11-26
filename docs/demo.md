# 只读演示（内置合成数据）

```bash
npm run demo            # 打开 http://127.0.0.1:8899/pages/index.html
npm run demo -- --port 9000 --no-open
open-workbench demo     # 统一 CLI 同款入口
```

演示只读取仓库里的页面与资产：`/data/*` 先取 `scripts/lib/demo-snapshot.js` 的内置快照，
未覆盖的数据集回落到 `data/*.example` 模板，再缺就返回空脚本。**不写 `data/`、不连接本地桥、
不读取 `~/.open-workbench/`**；所有客户、同事与经营数字均为合成数据，`example.com` 链接不可打开。

## 5 分钟路径

1. 驾驶舱：核心三指标、Agent & MaaS 日报、双战役客户、客户群 @我
2. 待办：待回复 / @我 / 聊天任务 / 审批 / 任务的统一清单
3. 客户全生命周期：漏斗阶段、客户盘面与在谈项目
4. 案例库：统一检索与解决方案案例
5. 团队周报：成员进展与 AI 判断

页面右上角出现「演示数据」徽标；因为 `__SA_SITE__.demo = true`，页面跳过登录门禁与本地桥探测，
直接按只读快照渲染。演示模式（`Shift+D`，数值模糊 + 客户名别名）仍可叠加使用。

## 换成自己的数据

```bash
npm run init            # 从 *.example 生成缺失的数据占位
npm run refresh         # 按 tools/*.json 配置抓取真实快照（或 npm start 让本地桥自动维护）
```

真实数据只落在本机 `data/` 与 `~/.open-workbench/`，不入 git。演示服务不提供 `/bridge/*` 与 `/health`
（返回 `{"ok":false,"demo":true}`），所以写入、刷新与登录都必须回到 `npm start` / 双击页面。
