# pi-durable-rebuild

[English](README.md) | 中文

一句话目标：先掌握 `@earendil-works/pi-durable` 的持久化执行模型（SQLite 表落盘、Entry vs Document、原子 Commit、`AgentDoc` 与 `Registry` 分离、Task 状态机、崩溃恢复与 `memo`、Tool replay/park 与 Signal），再用 Node 26 内置 `node:sqlite` 从零复刻一个最小 durable Agent 运行时，跑出和官方库一致的恢复与状态落盘行为。

真实对象：`@earendil-works/pi-durable`（v1.12.0）
- 官方库：本 lab 直接安装同版本 `@earendil-works/pi-durable@1.12.0`、`@earendil-works/pi-ai@1.12.0`、`@earendil-works/chord@1.12.0`、`@earendil-works/pi-schema@1.12.0`。
- 目标行为：`05-reference-scenario.ts` 用官方 `Harness` + `openNodeSqliteStorage` + `fauxProvider` 跑完一套包含「幂等 `requestId` + 读工具崩溃重放 + 写工具崩溃 `interrupted` + webhook 工具 `park`/重开/`signal` 唤醒 + 忙碌 `follow-up`」的综合剧本，将基准结果固化在 `expected/05-reference.json`，最终步骤 `12-parity-verify.ts` 用自己复刻的 `MiniHarness` 跑同款剧本并逐项对账。

讲解：见 [GUIDE.zh.md](./GUIDE.zh.md)。

进度：已交付阶段一前 5 步（`01-1`、`01-2`、`01-3`、`02-1`、`02-2`）与对应 `GUIDE.zh.md` 章节，待确认风格后继续生成 `03`～`12`。

## 运行

```bash
pnpm install                                 # Install @earendil-works/pi-durable, tsx, and typescript
node --import tsx 01-1-inspect-sqlite.ts     # Run any step directly by replacing the filename
pnpm run typecheck                           # tsc --noEmit to verify types
```

环境：Node v26.8.2，pnpm v11.7.0，`@earendil-works/pi-durable` 1.12.0，TypeScript 6.0.3。

## 路线

| 阶段 | 编号 | 文件 | 新概念 | 观察或验证什么 |
| --- | --- | --- | --- | --- |
| 一 会用 pi-durable | 01-1 | `01-1-inspect-sqlite.ts` | 解剖空会话的真实 SQLite 落盘（9 张表、`record_ids` 全局发号、5 份内置 Document） | 用 `node:sqlite` 直接查出 9 张表、`record_ids` 1~6、5 份内置文档初始 JSON（其中 `pi.agent` 即 `AgentDoc`）且 `entries` 为空 |
| | 01-2 | `01-2-entry-doc-commit.ts` | `Entry`（只追加日志）vs `Document`（`base`/`delta` 版本流）+ 单线原子 `commit` 回滚 | 两次正常 commit 后查表：`entries` 追加 2 行（`id=7, 9`），`demo.notes` 占 `id=8` 并记出 `base` → `delta`；第 3 次抛错整笔回滚 0 残留 |
| | 01-3 | `01-3-registry-and-agent-doc.ts` | 数据落盘（`AgentDoc` 只存名字）vs 代码驻内存（`Registry` 现场解析） | 进程 A `configure` 后查表看到 `pi.agent` 只存字符串数组；空 `Registry` 进程 B 重开看到落盘未变但 `tools=[]`，安装扩展后不写库即恢复 |
| | 02-1 | `02-1-task-lifecycle.ts` | 最小 Durable Task 状态机（不崩溃）：`phases` + `checkpoint` + `sleepUntil` | 逐阶段直查 SQLite `tasks` 表，看到状态机按 `pending` → `running(n=1)` → `sleeping(n=2)` → … → `terminal` 推进 |
| | 02-2 | `02-2-crash-and-memo.ts` | 崩溃恢复反例（无 `memo` 重复触发副作用）+ `runtime.memo()` 首次写入生效兜底 | 实验 A 不加 `memo` 强关库重开，`sideEffects` 出现两次 `tick-2`；实验 B 加 `memo` 后查表见 `memos` 已落盘，重开跳过重复副作用 |
| | 03 | `03-tool-replay-vs-interrupt.ts` | 工具崩溃语义：`replay: "safe"` vs 默认 `interrupted` | 同一点中断并重开 SQLite：读工具自动重放成功；非安全写工具直接给模型回 `interrupted`，绝不二次执行 |
| | 04 | `04-signal-and-park.ts` | 工具 `park`（`sleep` + `signals` + `until`）、早到/重复信号、挂起中 `abort` 触发 `cancel` | 挂起时 `wake().active === false`；重复投递返回 `duplicate`；结束后返回 `closed`；中途停止调用 `cancel` |
| | 05 | `05-reference-scenario.ts` | 综合参考剧本（官方 `pi-durable` + SQLite + `fauxProvider`） | 生成 `expected/05-reference.json`，固化 transcript、任务终态、副作用计数与 signal 返回值作为复刻基准 |
| 二 复刻存储与事务内核 | 06 | `06-sqlite-tx.ts` | `node:sqlite` 核心表 + 串行 `commit()` 队列 + `BEGIN IMMEDIATE` 原子回滚 + 单调 `seq` | 并发发起多个 `commit()` 按单线排队不互踩；回调抛错后库里 0 条残留 |
| | 07 | `07-docs-and-transcript.ts` | Typed `Document` 快照读写 + `deriveMessages()`（从最新 `pi.reset` 推导上下文） | 同一 commit 同时写 Entry 与 Document；`pi.reset` 之后旧历史对模型不可见 |
| | 08 | `08-idempotent-submit.ts` | `Submission` 状态机与 `requestId` 幂等去重 | 相同 `requestId` 提交两次（含关库重开后重试）返回同一个 `submissionId`，只写一条 `pi.user` |
| 三 复刻 Task 调度器 | 09-1 | `09-1-task-machine.ts` | Task 状态机（`running` → `checkpoint` → `terminal`）+ `memo` + 重开续跑 | 复刻 `02-2` 的「副作用后崩溃」场景，关库重开后原地续跑且副作用计数不翻倍 |
| | 09-2 | `09-2-crash-loop-guard.ts` | 异常中断 vs 正常 `close`、恢复时递增 `restarts`、到达 `restartLimit` 熔断 | 毒任务反复崩溃达上限后自动转 `faulted` 并上报；推进 checkpoint 后计数清零 |
| | 09-3 | `09-3-sleep-signal-wait.ts` | `sleeping`（定时 + `signals`）+ `waiting`（父等子 `all`/`any`）+ `wake()` 判定 | 早到 signal 立刻唤醒；重试返回 `duplicate`；父任务等 2 个子任务完成后恢复；纯挂起时 `wake().active === false` |
| 四 复刻 Durable Agent Loop | 10-1 | `10-1-generation-and-tool-tasks.ts` | 把 Agent Loop 拆成 `pi.generation` 与 `pi.tool` 父子任务图 | 一轮带工具调用的对话在 `tasks` 表留下 `gen#1 → tool×N → gen#2` 父子链，中途断电重开不断链 |
| | 10-2 | `10-2-tool-replay-policy.ts` | 工具执行前先落盘 `intent`；重开按 `replay: "safe"` 与默认 `interrupted` 分流 | 复刻 `03`：同点崩溃重开，读工具重放成功，写工具写回 `interrupted`，副作用计数为 1 |
| | 10-3 | `10-3-parkable-tool.ts` | 可挂起工具（返回 `sleep` 释放执行 + 唤醒读 `wake`/`checkpoint`/`readSignal` + `cancel`） | 复刻 `04`：工具触发外部任务后挂起，关库重开仍可被 webhook signal 唤醒完成；挂起中 `abort()` 触发 `cancel()` |
| 五 拼回 Harness 与对标验收 | 11 | `11-inbox-and-steer.ts` | 忙碌会话的 `pi.inbox` 持久化队列（`followUp` / `steer` / `reject` / `abort` 撤回） | 会话忙碌时排队与撤回状态，上一轮结束边界自动落盘并拉起下一轮 |
| | 12 | `12-parity-verify.ts` | 装配完整 `MiniHarness`，运行 `05` 同款综合剧本并自动对账 | 最终 transcript、任务终态、副作用计数与 signal 返回值与 `expected/05-reference.json` 逐项一致 |

阶段二以后每个编号文件都有两种用法：直接运行时演示本步的现象，被后续步骤 `import` 时就是一个可复用的内核模块。到 `12`，拼成完整 `MiniHarness` 与 `05` 对照。

### 决策 / 依据

| 决策 | 依据 |
| --- | --- |
| 阶段一从第 1 步就直接落盘到 SQLite 并用 `node:sqlite` 查表，不用 `MemoryStorage` | 规则 3「先观察真实对象」：直接看到 9 张表、`record_ids`、`document_revisions` 与 `tasks` 真实表行，避免把 `Entry`/`Document`/`AgentDoc` 藏在内存黑盒里 |
| 把数据模型拆成 `01-1` / `01-2` / `01-3` 三步 | 规则 1：空会话表结构、`Entry` vs `Document` + 原子事务回滚、`AgentDoc` 与 `Registry` 跨进程分离是三个正交概念，每步只引入一个 |
| 把 Task 拆成 `02-1`（正常生命周期）与 `02-2`（无 `memo` 反例 + `memo` 正解）两步 | 规则 1：先看懂 `tasks` 表如何从 `pending → running → sleeping → terminal` 推进，再亲眼看到崩溃重入导致副作用执行 2 次的反例，最后引入 `memo` |
| `05` 用 `fauxProvider` + 本地 SQLite，不连真实 LLM API | 规则 2「每步可独立运行且可验证」：消除网络、费用和非确定性干扰，与官方 `test/examples/19`、`40` 一致 |
| 复刻存储层直接用 Node 26 内置 `node:sqlite`，不做多存储后端 | 规则 5「减少无关样板」+ 真实对象同构：官方 Node 版也是单库 SQLite，Node 26 零原生编译开销 |
| `07-docs-and-transcript` 排在 `08-idempotent-submit` 前面 | `Document` 是 `AgentDoc`/`LiveDoc`/`InboxDoc` 的基础，先建文档读写再做提交入队，没有前向依赖 |
| Task 调度器拆成 `09-1` / `09-2` / `09-3` 三步 | 规则 1：基本 checkpoint+memo、崩溃死循环熔断（`restartLimit`）、挂起原语（`sleep`/`signal`/`wait`）是三个独立的坑 |
| Agent Loop 拆成 `10-1` / `10-2` / `10-3` 三步 | 规则 1：任务图编排（对比 `while` 循环）、工具崩溃分流（`replay` vs `interrupted`）、长等待挂起（`park` + `cancel`）逐层加复杂度 |
| 不复刻：Chord `Watch`/delta 订阅、`group-commit`、JSONL/IndexedDB/Cloudflare DO 后端、Code Mode、tool-search、图片 WASM 缩放、Compaction、Fork、Telemetry | 不在一句话目标里，删掉不影响核心 Durable 执行语义；`GUIDE.zh.md` 末尾标出它们在源码中的位置 |
| 19 步分 5 个阶段 | 规则 4：超过 12 步必须分阶段 |
