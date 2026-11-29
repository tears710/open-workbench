# 三线改造设计决策（2026-11-01 · ADR）

借鉴 DeepSeek Harness 的 [Super-agent](https://www.deepseek.com/zh/harness/) 设计探索，明确**不重构为多智能体拓扑**，
只抄三条纪律：①把「工作」变成可审计对象（Trigger→决策→结果）；②把人的注意力当预算（沉默默认、只报必须行动）；
③监督放在主循环之外（不信自报、看是否推进）。三期全部落地于 2026-11-01，测试全绿（除既有 .archify 隐私扫描失败）。

## 1. 命名与边界

| 决策 | 结论 | 理由 |
|---|---|---|
| 准入闸命名 | `scripts/lib/admit.js`（否决 gate2） | `live/gate.js` 已占「并发闸」语义（singleflight+令牌桶），混名会持续混淆 |
| 三套 job 系统 | crs_jobs（外部宿主）/ magpie（进程内）/ jobs（本模块）互不合并 | 执行主体不同：宿主 / 短调度 / 桥内持久化队列 |
| jobs kind | 命名空间化：`reply.triage.run` / `crs.scan` / `report.weekly` | 从命名上杜绝与 crsj_/magpie job 混淆 |
| ledger vs actions.jsonl | 账本记「为什么做/不做这个决定」，actions 记「命令成没成」 | 读方不同：watchdog、observe 回放与排查 vs 日志归因 |
| ledger 落点 | `data/ledger/YYYY-MM-DD.jsonl`（0600/0700，HOST_ONLY） | 运行态跟仓库走、永不同步（含判定结论与指纹） |
| jobs 落点 | `OW_HOME/jobs.json`（0600） | 先例 crs-jobs.json；个人运行态数据不入快照生态 |
| observe 白名单 | 首批只挂 `reply.notify` / `report.reminder` | 只对「通知类」动作干跑，绝不挂写/发送（避免「以为发了其实没发」） |

## 2. 各期决策

### P0 统一账本 + 公共准入闸
- **admit 双档**：权威档 = 规则层本来就在 worker 里的简单闸（reply.notify 的 urgency 白名单+幂等，与旧逻辑等价，
  `OW_ADMIT=off` 逃生舱）；咨询档 = 有独立持久化机制的复杂闸（decide 的 decidedFp/retryMs、stale 配额熔断），
  暂只记账不改判定，防收敛引入行为漂移。
- **账本隐私**：append 整行过 `logaudit.redact`；ref ≤512 字符；生产者字段约定只放 fp/id/计数/urgency；
  测试用「40+ hex 落盘后不含原文」兜底。写失败静默，绝不打断业务。
- **快照同步**：`data/ledger/` 进 HOST_ONLY（永不同步），snapshot_sync 测试断言互斥。

### P1 observe 干跑（/attention 聚合面已撤）
- **observe 语义**：act=现行行为；notify=执行并记账；observe=不通知不写不发送，只记 would_act 摘要（≤160 字过 redact）。
- **撤除记录**：「必须你行动」聚合面（GET /attention + SSE attention-changed + 消息中心主块）落地后经用户评估撤除
  （2026-11-01）：注意力收口由消息中心既有「待回复 / 消息明细」与铃铛承载；scripts/lib/attention.js 与对应测试已删除。
  当时的聚合口径（有人等你 / 需你决策 / 故障三源、同 fp 压制、只推计数）留档于此，供日后重新收口时参考。

### P2 长任务 Job 化 + 进度看门狗
- **与 BUSY 的关系**：BUSY 继续管 refresh/login 等共享写路径；jobs 队列与 BUSY 零交集（busyFn 让路、
  executor 二次检查），只收 AI 长任务。**绝不把 refresh/login 类动作塞进 jobs**。
- **资源租约**：qodercli / dws / browser / refresh 四类，同资源串行、异资源并行（上限 maxConcurrent=2）；
  租约 10min 过期 attempts+1 重派、3 次耗尽进 stalled（看门狗接手，不再自动重试）。
- **result 隐私**：字符串 ≤120 字、对象序列化 ≤4KB，超限拒收——模型生成正文永不落 jobs.json。
- **看门狗**：四条确定性信号（stalled job / 同源连续失败≥5 次/小时 / 刷新锁卡死 / worker 持续 error），
  不调模型；同结论去重记账、升级/解除才记；默认不进消息中心（notify:false 可开）。
- **util.lockStuckInfo 抽取**：logaudit 与 watchdog 共用同一口径（age>2h + pidAlive），logaudit 行为等价重构。

## 3. 刻意不迁移（留档）

| 目标 | 理由 |
|---|---|
| `reply.suggest` 自管队列（maxParallel=3/maxQueue=9） | 与请求生命周期强耦合（点开展开要正文），转队列劣化交互且无资源争抢痛点 |
| `/ask/stream` 流式问答 | SSE 长响应语义与 job 模型不兼容 |
| `crs_jobs` 外部宿主队列 | 执行主体是 Qoder 宿主（写 CRS 只发生在宿主），不是桥 |
| `magpie` 进程内调度 | 无持久化需求，短任务 |

## 4. 防漂移与维护仪式

- ACTIONS 白名单插入必须保 `'guide','ontology'` 相邻、`'live',...,'pick-dir'` 收尾（四份测试断言），
  新动作插在 `'ontology'` 与 `'live'` 之间。
- `test/core/schedule.test.js` 的 poller ids 硬计数（现 9 个）随新增 poller 同 commit 更新。
- 新增账本生产者必须遵守字段约定（见 P0 隐私决策），test/core/ledger.test.js 的 redact 兜底不动。
