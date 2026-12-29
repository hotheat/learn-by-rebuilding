# pi-durable-rebuild 讲解

[English](GUIDE.md) | 中文

先掌握 `@earendil-works/pi-durable` 的持久化执行模型（SQLite 表落盘、Entry vs Document、原子 Commit、`AgentDoc` 与 `Registry` 分离、Task 状态机、崩溃恢复与 `memo`、Tool replay/park 与 Signal），再用 Node 26 内置 `node:sqlite` 从零复刻一个最小 durable Agent 运行时。本文按路线顺序讲每一步的核心知识点，运行方式和路线表见 [README.zh.md](./README.zh.md)。

文中 `pi-durable/` 指 `@earendil-works/pi-durable`。

> 进度：当前已交付阶段一前 5 步（`01-1`、`01-2`、`01-3`、`02-1`、`02-2`），均已在干净环境中实际运行并通过 `pnpm run typecheck`（2026-12-29，Node v26.8.2，pnpm v11.7.0，`@earendil-works/pi-durable` 1.12.0）。确认风格后继续补齐 `03`～`12` 及各阶段小结。

## 阶段一：会用 pi-durable

### 01-1 解剖空会话的 SQLite 落盘 · `01-1-inspect-sqlite.ts`

**这一步看到什么**：只调用了一次 `harness.root(ctx, { agent: { thinkingLevel: "low" } })`，直接用 `node:sqlite` 查库就看到了 **9 张表**、`record_ids` 已被占掉 `1~6`，以及 5 份 `seq=1 (base)` 的内置文档（其中 `id=6` 的 `pi.agent` 内容正是 `{"thinkingLevel":"low"}`），而 `entries` 表还是空的。

**新增了什么**：起点。

**核心知识点**

1. **一个 `pi-durable` 会话在存储层由 9 张表组成，核心分成「不可变日志（`entries`）+ 可变文档（`documents` / `document_revisions`）+ 持久化任务（`tasks` / `submissions`）+ 全局发号（`record_ids` / `durable_metadata`）」。** 创建空会话时 `entries` 为 `0` 行，但 5 份内置文档已经在同一笔事务（`seq=1`）里建好（`01-1-inspect-sqlite.ts:54-72`，源码见 `pi-durable/src/harness/harness.ts:487-511`）：

   ```text
   id=2  kind=pi.live     scope=conversation  seq=1 (base)  content={}
   id=3  kind=pi.inbox    scope=conversation  seq=1 (base)  content={"items":[]}
   id=4  kind=pi.usage    scope=conversation  seq=1 (base)  content={"models":{},"tools":{}}
   id=5  kind=pi.provider scope=conversation  seq=1 (base)  content={"sessionId":"<uuid>"}
   id=6  kind=pi.agent    scope=conversation  seq=1 (base)  content={"thinkingLevel":"low"}
   ```

   API 里的 `AgentDoc` 并不是什么神秘对象，就是上面 `id=6`、`kind = "pi.agent"` 这份内置文档的强类型句柄。

2. **所有实体共享 `record_ids` 一张全局单调发号表。** `root` 会话拿走 `id=1`，5 份内置文档拿走 `id=2~6`（`01-1-inspect-sqlite.ts:45-52`）。这也是为什么后续任意新建第一条 `Entry`、自定义 `Document` 或 `Task`，拿到的 ID 都会从 `7` 起步。

---

### 01-2 Entry vs Document 与原子 commit · `01-2-entry-doc-commit.ts`

**这一步看到什么**：两次正常 `commit` 后，`entries` 表多了 `id=7` 和 `id=9` 两行，新建的 `demo.notes` 文档占了中间的 `id=8`、在 `document_revisions` 里记出一条 `base` 和一条 `delta`；第 3 次 `commit` 改完两边后 `throw`，查表确认两张表都没有新增行。

**新增了什么**：引入自定义文档 `defineDoc`（`01-2-entry-doc-commit.ts:26-34`）和 `root.commit(tx => ...)` 事务写入（`:44-70`）。

**核心知识点**

1. **`Entry` 是只追加的事件日志，`Document` 是按 `commit_seq` 演化版本流的可变状态。** 对照第 3、4 段查表输出：

   ```text
   3) entries (2 rows, append-only, zero rollback residue):
      id=7  commit_seq=2  kind=demo.note  data="first"
      id=9  commit_seq=3  kind=demo.note  data="second"

   4) demo.notes document_revisions (2 revisions, same doc_id=8):
      seq=2  kind=base   content={"text":"v1","edits":1}
      seq=3  kind=delta  content=[["s",["text"],"v2"],["s",["edits"],2]]
   ```

   消息、工具结果这类历史事实写进 `entries`（每写一次多一行，永不覆写）；像笔记、排队收件箱、模型配置这类「当前状态」放进 `documents` + `document_revisions`——`documents` 只保留 1 条身份记录（`doc_id=8`），每次改动只记增量 `delta`，避免每次都把整份大 JSON 重写一遍。

2. **单线原子 `commit` 保证 Entry 和 Document 同生共死。** 第 3 次 `commit` 先 `appendEntry("should-not-exist")`、再把 `notes.edits` 改成 `999`，最后抛错（`01-2-entry-doc-commit.ts:61-67`）。抛错后两边一起回滚，库里 `0` 条残留。`pi-durable` 的底线是「先整笔提交落盘，再对外可见」，06 复刻内核时会直接用 SQLite 的 `BEGIN IMMEDIATE` / `ROLLBACK` 做出这条边界。

**容易误解**：以为 `const notes = await tx.doc(Notes, root.id); notes.edits = 999` 是改了内存对象就会立刻生效 → 回调不正常返回，所有对 `tx` 的改动都会随 SQLite 事务整笔丢弃。

---

### 01-3 AgentDoc 与 Registry 分离 · `01-3-registry-and-agent-doc.ts`

**这一步看到什么**：进程 A 调用 `rootA.configure({ extensions: [Files], tools: [read] }, ctx)` 后，直查 SQLite 看到 `pi.agent` 里落盘的只有字符串数组 `["files"]` 和 `["read"]`；换成空 `Registry` 的进程 B 重开同一个 SQLite，`AgentDoc` 快照纹丝不动而 `rootB.agent().tools` 为 `[]`；进程 B 执行 `registryB.install(Files)`（不写库），`tools` 立刻恢复 `["read"]`。

**新增了什么**：引入 `defineTool`、`defineExtension`、`root.configure()`，并用两个独立的 `Harness` + `Registry` 实例模拟跨进程重开（`01-3-registry-and-agent-doc.ts:32-85`）。

**核心知识点**

1. **数据库只存名字，可执行代码永远只驻内存的 `Registry`。** 对比 SQLite 里的真实行和进程 B 重开后的结果：

   ```text
   2) pi.agent revisions in SQLite (names only, no functions):
      seq=1  kind=base   content={"thinkingLevel":"low"}
      seq=2  kind=base   content={"thinkingLevel":"low","extensions":["files"],"tools":["read"]}

   3) Process B (empty Registry) reopened the same SQLite:
      AgentDoc snapshot   = { thinkingLevel: 'low', extensions: [ 'files' ], tools: [ 'read' ] }
      rootB.agent().tools = []
   ```

   `rootA.configure({ extensions: [Files], tools: [read] }, ctx)`（`01-3-registry-and-agent-doc.ts:49`）传入对象是为了编译期防拼错，真正落盘进 `pi.agent` 的只有名字；每次调用 `rootB.agent()` 时，运行时拿数据库里的名字对着当前进程的 `Registry` 现场解析出函数。这样进程重启、升级工具实现或插件热重载时，旧 SQLite 文件天然兼容，不存在「函数无法序列化进数据库」的问题。

2. **缺少扩展不会破坏或改写历史会话。** 进程 B 没装 `Files` 时（`:71-80`），打开 SQLite 既不报错也不清空 `pi.agent`；只要后续装回同名扩展（`:83`），会话能力立刻原样恢复。

---

### 02-1 最小 Durable Task 生命周期 · `02-1-task-lifecycle.ts`

**这一步看到什么**：`createTask` 提交后，`tasks` 表里出现 `id=7 status=pending checkpoint={"phase":"tick","n":1}`；调用 `waitForTask` 后，表行按 `running(n=1) → sleeping(n=2) → running(n=2) → sleeping(n=3) → running(n=3) → terminal` 一步步推进并落盘 `outcome`。

**新增了什么**：引入第一个持久化状态机 `defineTask`（`02-1-task-lifecycle.ts:45-70`）与 `tx.createTask`（`:83-86`），全程不制造崩溃，先看正常状态流转。

**核心知识点**

1. **Durable Task 不是常驻调用栈的 `while` 循环，而是由 `tasks` 表驱动的分段状态机。** 每次 `sleepUntil(runtime.now() + 20, { phase: "tick", n: n + 1 }, taskCtx)`（`02-1-task-lifecycle.ts:63`）都不是进程里的 `setTimeout`，而是把「下一次唤醒时间 + 新 `checkpoint`」写进 SQLite 后把行状态改为 `sleeping`，随即结束本次函数执行：

   ```text
   [enter tick n=1] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":1}
   [after sleepUntil] tasks row: id=7 kind=demo.ticker status=sleeping checkpoint={"phase":"tick","n":2}
   [enter tick n=2] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":2}
   ```

   因为所有进度都在 `tasks.record` 的 `checkpoint` JSON 里，休眠期间完全不占内存调用栈；哪怕此时进程退出，重启后调度器照着表里的 `checkpoint` 就能接着跑。

2. **`createTask` 只落盘不执行，必须显式触发调度才会推进。** `:83-88` 提交完任务后，`tasks` 表停在 `status=pending`，直到 `:92` 调用 `harness.waitForTask(taskId, ctx)`（或 `harness.resume()`）才启动调度器把任务跑完。

---

### 02-2 崩溃恢复反例与 memo 防重放 · `02-2-crash-and-memo.ts`

**这一步看到什么**：在 `tick 2` 做完副作用、存下一 checkpoint 之前强行 `close()`——实验 A（不加 `memo`）重开 SQLite 续跑后 `sideEffects = ["tick-1","tick-2","tick-2","tick-3"]`，`tick-2` **真的执行了两次**；实验 B（加 `memo`）在同样崩溃点查表看到 `checkpoint` 停在 `n=2` 但 `memos` 已写入 `{"emitted-1":true,"emitted-2":true}`，重开后命中 `memo` 跳过重复动作，`sideEffects` 恰好为 `["tick-1","tick-2","tick-3"]`。

**新增了什么**：用 `close()` 制造确定性崩溃窗口（`02-2-crash-and-memo.ts:50-56, 85-91`），并对照引入 `runtime.memo()`（`:38-48`）。

**核心知识点**

1. **只靠 checkpoint 恢复天生是「至少一次（at-least-once）」语义。** 实验 A 里，进程死在副作用（`:44`）之后、`sleepUntil`（`:65`）之前，SQLite 里的 `checkpoint` 还没来得及推进到 `n=3`：

   ```text
   === Case A (anti-pattern: no memo -> restart replays tick-2 side effect) ===
      [SQLite crash state] status=pending checkpoint={"phase":"tick","n":2} memos={}
      [final]   sideEffects=["tick-1","tick-2","tick-2","tick-3"]
   ```

   重开后调度器只能从 `n=2` 头部重新进入，导致 `tick-2` 被执行两次。如果这个副作用是发消息、扣款或调外部写接口，就会直接出事故。

2. **`runtime.memo()` 用一笔独立落盘的「首次写入生效（first-writer-wins）」记录护住副作用窗口。** 实验 B 在执行副作用前先调 `await runtime.memo("emitted-2", true, taskCtx)`（`02-2-crash-and-memo.ts:43`，源码见 `pi-durable/src/harness/scheduler.ts:2903-2918`）：键不存在就立刻写进 `tasks.record.memos` 落盘，键已存在就原样返回先前赢下的值。于是崩溃重开后虽仍从 `n=2` 重入，但先读到 `memo=true` 直接跳过副作用。真实外部工具（见 04）会用 `memo` 固定一个随机 `idempotencyKey` 传给外部服务，让外部系统一起去重。

**容易误解**：以为 `close()` 后重开 `Harness.open()` 会静默把库里未完的任务自动跑完 → 不会，`:94-101` 直接查库能确认表里仍是 `status=pending`，直到 `:105` 调用 `waitForTask`（或 `resume()`）调度器才会把 `tick 2` 接起来。

---

> 阶段一剩余步骤（`03`、`04`、`05`）和「阶段一小结」将在确认风格后继续补齐。
