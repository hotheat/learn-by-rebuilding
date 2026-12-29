# pi-durable-rebuild Guide

English | [中文](GUIDE.zh.md)

First master `@earendil-works/pi-durable`'s durable execution model (SQLite persistence schema, Entry vs Document, atomic commits, `AgentDoc` vs `Registry` separation, Task state machine, crash recovery & `memo`, tool replay/park & Signals), then rebuild a minimal durable agent runtime from scratch on Node's built-in `node:sqlite`. This guide walks through the core ideas in roadmap order; see [README.md](./README.md) for run commands and the full roadmap.

Here `pi-durable/` refers to `@earendil-works/pi-durable`.

> Progress: Phase 1 steps 1–5 (`01-1`, `01-2`, `01-3`, `02-1`, `02-2`) have been run in a clean environment and pass `pnpm run typecheck` (2026-12-29, Node v26.8.2, pnpm v11.7.0, `@earendil-works/pi-durable` 1.12.0). Steps `03`–`12` and phase summaries will follow.

## Phase 1: Using pi-durable

### 01-1 Inspect an Empty Session in SQLite · `01-1-inspect-sqlite.ts`

**What you see**: After a single `harness.root(ctx, { agent: { thinkingLevel: "low" } })` call, querying SQLite directly with `node:sqlite` reveals **9 tables**, `record_ids` `1..6` already allocated, and 5 `seq=1 (base)` built-in documents (where `id=6`, `pi.agent`, holds `{"thinkingLevel":"low"}`), while `entries` is still empty.

**What's new**: Starting point.

**Key takeaways**

1. **A `pi-durable` session persists across 9 tables grouped into immutable logs (`entries`), mutable documents (`documents` / `document_revisions`), durable tasks (`tasks` / `submissions`), and global ID allocation (`record_ids` / `durable_metadata`).** Creating an empty session leaves `entries` at `0` rows while creating all 5 built-in documents in the same initial transaction (`seq=1`) (`01-1-inspect-sqlite.ts:54-72`; upstream: `pi-durable/src/harness/harness.ts:487-511`):

   ```text
   id=2  kind=pi.live     scope=conversation  seq=1 (base)  content={}
   id=3  kind=pi.inbox    scope=conversation  seq=1 (base)  content={"items":[]}
   id=4  kind=pi.usage    scope=conversation  seq=1 (base)  content={"models":{},"tools":{}}
   id=5  kind=pi.provider scope=conversation  seq=1 (base)  content={"sessionId":"<uuid>"}
   id=6  kind=pi.agent    scope=conversation  seq=1 (base)  content={"thinkingLevel":"low"}
   ```

   `AgentDoc` in the API is not a special runtime construct—it is simply a typed handle over built-in document `id=6` (`kind = "pi.agent"`).

2. **All entities share one global monotonic sequence in `record_ids`.** The `root` conversation takes `id=1`, and the 5 built-in documents take `id=2..6` (`01-1-inspect-sqlite.ts:45-52`). That is why the first user `Entry`, custom `Document`, or `Task` you create next always starts at `id=7`.

---

### 01-2 Entry vs Document and Atomic Commit · `01-2-entry-doc-commit.ts`

**What you see**: After two normal commits, `entries` gains `id=7` and `id=9`, while the new `demo.notes` document takes `id=8` and records a `base` plus a `delta` row in `document_revisions`; the 3rd commit mutates both sides and throws, leaving zero rows added to either table.

**What's new**: Custom document `defineDoc` (`01-2-entry-doc-commit.ts:26-34`) and transactional writes via `root.commit(tx => ...)` (`:44-70`).

**Key takeaways**

1. **`Entry` is an append-only event log; `Document` is mutable state versioned by `commit_seq`.** Compare sections 3 and 4 of the SQLite inspection:

   ```text
   3) entries (2 rows, append-only, zero rollback residue):
      id=7  commit_seq=2  kind=demo.note  data="first"
      id=9  commit_seq=3  kind=demo.note  data="second"

   4) demo.notes document_revisions (2 revisions, same doc_id=8):
      seq=2  kind=base   content={"text":"v1","edits":1}
      seq=3  kind=delta  content=[["s",["text"],"v2"],["s",["edits"],2]]
   ```

   Historical facts such as messages and tool results go into `entries` (one new row per append, never overwritten). Evolving current state such as notes, inbox queues, or model settings lives in `documents` + `document_revisions`—`documents` keeps a single identity row (`doc_id=8`), and updates store compact `delta` patches instead of rewriting the full JSON every time.

2. **A single atomic `commit` binds Entry and Document writes together.** The 3rd commit calls `appendEntry("should-not-exist")`, sets `notes.edits = 999`, and then throws (`01-2-entry-doc-commit.ts:61-67`). Both mutations roll back together with zero residue. `pi-durable`'s invariant is "commit durably first, then expose"; Step 06 implements this boundary directly with SQLite `BEGIN IMMEDIATE` / `ROLLBACK`.

**Common misconception**: Assuming `const notes = await tx.doc(Notes, root.id); notes.edits = 999` mutates durable state immediately—if the callback throws, every `tx` mutation is discarded with the SQLite transaction.

---

### 01-3 AgentDoc vs Registry Separation · `01-3-registry-and-agent-doc.ts`

**What you see**: After Process A calls `rootA.configure({ extensions: [Files], tools: [read] }, ctx)`, SQLite's `pi.agent` stores only string arrays `["files"]` and `["read"]`; reopening the same SQLite file in Process B with an empty `Registry` leaves `AgentDoc` untouched while `rootB.agent().tools` is `[]`; calling `registryB.install(Files)` (with no DB write) restores `["read"]` immediately.

**What's new**: `defineTool`, `defineExtension`, `root.configure()`, and two independent `Harness` + `Registry` instances simulating cross-process restarts (`01-3-registry-and-agent-doc.ts:32-85`).

**Key takeaways**

1. **SQLite stores only names; executable code lives exclusively in process memory (`Registry`).** Compare the persisted revision with Process B's reopen output:

   ```text
   2) pi.agent revisions in SQLite (names only, no functions):
      seq=1  kind=base   content={"thinkingLevel":"low"}
      seq=2  kind=base   content={"thinkingLevel":"low","extensions":["files"],"tools":["read"]}

   3) Process B (empty Registry) reopened the same SQLite:
      AgentDoc snapshot   = { thinkingLevel: 'low', extensions: [ 'files' ], tools: [ 'read' ] }
      rootB.agent().tools = []
   ```

   Passing object references to `rootA.configure({ extensions: [Files], tools: [read] }, ctx)` (`01-3-registry-and-agent-doc.ts:49`) prevents typos at compile time, yet only their string names are written to `pi.agent`. Each `rootB.agent()` call resolves those names against the current process's `Registry`. That keeps old SQLite files compatible across restarts, code upgrades, and hot reloads—no function serialization needed.

2. **Missing extensions never corrupt or overwrite historical sessions.** Opening SQLite in Process B without `Files` (`:71-80`) neither throws nor clears `pi.agent`; installing the matching extension later (`:83`) restores full capability immediately.

---

### 02-1 Minimal Durable Task Lifecycle · `02-1-task-lifecycle.ts`

**What you see**: Right after `createTask`, the `tasks` row holds `id=7 status=pending checkpoint={"phase":"tick","n":1}`; calling `waitForTask` drives the row through `running(n=1) -> sleeping(n=2) -> running(n=2) -> sleeping(n=3) -> running(n=3) -> terminal` and persists `outcome`.

**What's new**: First persistent state machine `defineTask` (`02-1-task-lifecycle.ts:45-70`) and `tx.createTask` (`:83-86`), running end-to-end without crashes.

**Key takeaways**

1. **A Durable Task is a `tasks`-table-driven state machine, not a long-lived `while` loop on the call stack.** Each `sleepUntil(runtime.now() + 20, { phase: "tick", n: n + 1 }, taskCtx)` (`02-1-task-lifecycle.ts:63`) is not an in-memory `setTimeout`: it persists the wake timestamp and next `checkpoint` to SQLite, marks the row `sleeping`, and exits the handler:

   ```text
   [enter tick n=1] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":1}
   [after sleepUntil] tasks row: id=7 kind=demo.ticker status=sleeping checkpoint={"phase":"tick","n":2}
   [enter tick n=2] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":2}
   ```

   Because all progress lives in `tasks.record`'s `checkpoint` JSON, sleeping tasks consume zero stack frames and survive process restarts seamlessly.

2. **`createTask` persists the row without starting execution.** After committing the task (`:83-88`), the row stays `status=pending` until `:92` calls `harness.waitForTask(taskId, ctx)` (or `harness.resume()`) to start the scheduler.

---

### 02-2 Crash Recovery Anti-Pattern and `memo` · `02-2-crash-and-memo.ts`

**What you see**: Closing forcefully during `tick 2` after the side effect fires and before the next checkpoint saves—in Case A (no `memo`), reopening replays `tick 2` so `sideEffects = ["tick-1","tick-2","tick-2","tick-3"]`, executing `tick-2` **twice**; in Case B (with `memo`), inspecting SQLite at the exact same crash point shows `checkpoint` still at `n=2` while `memos` already holds `{"emitted-1":true,"emitted-2":true}`, so reopening hits `memo` and keeps `sideEffects = ["tick-1","tick-2","tick-3"]`.

**What's new**: Deterministic crash window using `close()` (`02-2-crash-and-memo.ts:50-56, 85-91`) contrasted with `runtime.memo()` (`:38-48`).

**Key takeaways**

1. **Checkpoint-only recovery is inherently at-least-once.** In Case A, the process dies after the side effect (`:44`) and before `sleepUntil` (`:65`), so SQLite's `checkpoint` never advances to `n=3`:

   ```text
   === Case A (anti-pattern: no memo -> restart replays tick-2 side effect) ===
      [SQLite crash state] status=pending checkpoint={"phase":"tick","n":2} memos={}
      [final]   sideEffects=["tick-1","tick-2","tick-2","tick-3"]
   ```

   On restart, the scheduler re-enters `n=2` from the top, running `tick-2` a second time. If that side effect sends a message, charges a card, or mutates an external API, it triggers a duplicate action.

2. **`runtime.memo()` guards the side-effect window with an independently persisted first-writer-wins record.** Case B calls `await runtime.memo("emitted-2", true, taskCtx)` before running the side effect (`02-2-crash-and-memo.ts:43`; upstream: `pi-durable/src/harness/scheduler.ts:2903-2918`): if the key is absent, it persists immediately into `tasks.record.memos`; if present, it returns the winning value. On replay, `n=2` sees `memo=true` and skips the duplicate. Real external tools (Lab 04) use `memo` to pin a random `idempotencyKey` passed to the downstream service so both sides deduplicate together.

**Common misconception**: Assuming `Harness.open()` automatically resumes unfinished tasks in the background—it does not. Inspecting SQLite (`:94-101`) confirms the row remains `status=pending` until `:105` calls `waitForTask` (or `resume()`).

---

> Remaining Phase 1 steps (`03`, `04`, `05`) and the Phase 1 summary will be added next.
