# pi-durable-rebuild

English | [中文](README.zh.md)

Goal: first master `@earendil-works/pi-durable`'s durable execution model (SQLite persistence schema, Entry vs Document, atomic commits, `AgentDoc` vs `Registry` separation, Task state machine, crash recovery & `memo`, tool replay/park & Signals), then rebuild a minimal durable agent runtime from scratch on Node's built-in `node:sqlite` with matching recovery and persistence behavior.

Real target: `@earendil-works/pi-durable` (v1.12.0)
- Official packages: this lab installs matching `@earendil-works/pi-durable@1.12.0`, `@earendil-works/pi-ai@1.12.0`, `@earendil-works/chord@1.12.0`, and `@earendil-works/pi-schema@1.12.0`.
- Target behavior: `05-reference-scenario.ts` runs an end-to-end scenario on the official `Harness` + `openNodeSqliteStorage` + `fauxProvider` (idempotent `requestId` + read-tool crash replay + write-tool crash `interrupted` + webhook tool `park`/reopen/`signal` wake + busy `follow-up`), saves the baseline to `expected/05-reference.json`, and the final step `12-parity-verify.ts` runs the same scenario on our rebuilt `MiniHarness` and checks parity field by field.

Walkthrough: see [GUIDE.md](./GUIDE.md).

Progress: Phase 1 steps 1–5 (`01-1`, `01-2`, `01-3`, `02-1`, `02-2`) and their corresponding `GUIDE.md` sections are delivered; steps `03`–`12` will follow once style is confirmed.

## Run

```bash
pnpm install                                 # Install @earendil-works/pi-durable, tsx, and typescript
node --import tsx 01-1-inspect-sqlite.ts     # Run any step directly by replacing the filename
pnpm run typecheck                           # tsc --noEmit to verify types
```

Environment: Node v26.8.2, pnpm v11.7.0, `@earendil-works/pi-durable` 1.12.0, TypeScript 6.0.3.

## Roadmap

| Phase | Step | File | New Concept | What to Observe / Verify |
| --- | --- | --- | --- | --- |
| 1. Using pi-durable | 01-1 | `01-1-inspect-sqlite.ts` | Empty-session SQLite layout (9 tables, global `record_ids`, 5 built-in Documents) | Query SQLite directly with `node:sqlite`: 9 tables, `record_ids` 1..6, 5 built-in docs (`pi.agent` = `AgentDoc`), and empty `entries` |
| | 01-2 | `01-2-entry-doc-commit.ts` | `Entry` (append-only log) vs `Document` (`base`/`delta` revisions) + atomic `commit` rollback | Two commits append 2 `entries` (`id=7, 9`) and `demo.notes` (`id=8`, `base` -> `delta`); 3rd commit throws and leaves 0 residue |
| | 01-3 | `01-3-registry-and-agent-doc.ts` | Persisted data (`AgentDoc` stores names only) vs in-memory code (`Registry` resolves live) | Process A `configure` persists string arrays in `pi.agent`; Process B with empty `Registry` sees `tools=[]` without losing DB state, then restores on install |
| | 02-1 | `02-1-task-lifecycle.ts` | Minimal Durable Task state machine (no crash): `phases` + `checkpoint` + `sleepUntil` | Query `tasks` row per tick: `pending` -> `running(n=1)` -> `sleeping(n=2)` -> ... -> `terminal` |
| | 02-2 | `02-2-crash-and-memo.ts` | Crash-recovery anti-pattern (duplicate side effect without `memo`) + first-writer-wins `runtime.memo()` | Case A without `memo` replays `tick-2` twice after forced close/reopen; Case B persists `memos` and skips the duplicate |
| | 03 | `03-tool-replay-vs-interrupt.ts` | Tool crash policy: `replay: "safe"` vs default `interrupted` | Interrupt and reopen at the same point: safe read tool replays; unsafe write tool returns `interrupted` without re-executing |
| | 04 | `04-signal-and-park.ts` | Tool `park` (`sleep` + `signals` + `until`), early/duplicate signals, `abort` triggering `cancel` | Parked task reports `wake().active === false`; duplicate signal returns `duplicate`; post-completion returns `closed`; abort calls `cancel` |
| | 05 | `05-reference-scenario.ts` | Full reference scenario (official `pi-durable` + SQLite + `fauxProvider`) | Generates `expected/05-reference.json` capturing transcript, terminal task states, side-effect counts, and signal results |
| 2. Rebuild Storage & Tx Core | 06 | `06-sqlite-tx.ts` | Core `node:sqlite` tables + serialized `commit()` queue + `BEGIN IMMEDIATE` rollback + monotonic `seq` | Concurrent `commit()` calls serialize cleanly; throwing callback rolls back with 0 residue |
| | 07 | `07-docs-and-transcript.ts` | Typed `Document` snapshots + `deriveMessages()` (reconstruct context from latest `pi.reset`) | Single commit writes Entry and Document together; history before `pi.reset` is hidden from the model |
| | 08 | `08-idempotent-submit.ts` | `Submission` state machine and `requestId` idempotency | Submitting the same `requestId` twice (even across close/reopen) returns the same `submissionId` and writes one `pi.user` |
| 3. Rebuild Task Scheduler | 09-1 | `09-1-task-machine.ts` | Task state machine (`running` -> `checkpoint` -> `terminal`) + `memo` + resume | Reproduces `02-2` crash-after-side-effect scenario: resumes in place without duplicating side effects |
| | 09-2 | `09-2-crash-loop-guard.ts` | Abnormal crash vs clean `close`, incrementing `restarts`, circuit breaking at `restartLimit` | Poison task faults after hitting `restartLimit`; advancing a checkpoint resets the counter |
| | 09-3 | `09-3-sleep-signal-wait.ts` | `sleeping` (timer + `signals`) + `waiting` (parent awaiting children `all`/`any`) + `wake()` | Early signal wakes immediately; retry returns `duplicate`; parent resumes after 2 children finish; parked `wake().active === false` |
| 4. Rebuild Durable Agent Loop | 10-1 | `10-1-generation-and-tool-tasks.ts` | Decompose the agent loop into a `pi.generation` and `pi.tool` parent/child task graph | A tool-calling turn persists `gen#1 -> tool*N -> gen#2` in `tasks` and survives mid-turn power loss |
| | 10-2 | `10-2-tool-replay-policy.ts` | Persist tool `intent` before execution; branch on `replay: "safe"` vs default `interrupted` | Reproduces `03`: read tool replays safely, write tool reports `interrupted`, side-effect count stays 1 |
| | 10-3 | `10-3-parkable-tool.ts` | Parkable tools (return `sleep`, resume via `wake`/`checkpoint`/`readSignal`, handle `cancel`) | Reproduces `04`: external webhook signal wakes parked tool across restarts; `abort()` invokes `cancel()` |
| 5. Assemble Harness & Verify Parity | 11 | `11-inbox-and-steer.ts` | Persistent `pi.inbox` queue for busy sessions (`followUp` / `steer` / `reject` / `abort` withdraw) | Queuing and withdrawal while busy; automatically commits and starts the next turn at turn boundary |
| | 12 | `12-parity-verify.ts` | Wire the full `MiniHarness`, run the `05` reference scenario, and diff against baseline | Final transcript, terminal task states, side-effect counts, and signal returns match `expected/05-reference.json` |

From Phase 2 onward, every numbered file works both ways: run directly it demonstrates that step, and imported by later steps it acts as a reusable core module—culminating in `MiniHarness` at step `12`.

### Decisions / Rationale

| Decision | Rationale |
| --- | --- |
| Persist directly to SQLite from step 1 and inspect with `node:sqlite` instead of `MemoryStorage` | Rule 3 (observe the real artifact first): inspect all 9 tables, `record_ids`, `document_revisions`, and `tasks` rows directly instead of hiding them in memory |
| Split the data model into `01-1` / `01-2` / `01-3` | Rule 1: empty-session schema, `Entry` vs `Document` + atomic rollback, and `AgentDoc` vs `Registry` separation are three orthogonal concepts |
| Split Tasks into `02-1` (happy path) and `02-2` (anti-pattern without `memo` + fix) | Rule 1: first observe `pending -> running -> sleeping -> terminal`, then witness duplicate side effects on crash before introducing `memo` |
| Use `fauxProvider` + local SQLite in `05` instead of live LLM APIs | Rule 2 (every step runnable and verifiable): removes network, cost, and nondeterminism, matching upstream `test/examples/19` and `40` |
| Rebuild storage on Node's built-in `node:sqlite` with no multi-backend abstraction | Rule 5 (minimize boilerplate) + structural parity with the official Node SQLite backend with zero native build step |
| Place `07-docs-and-transcript` before `08-idempotent-submit` | `Document` underpins `AgentDoc`/`LiveDoc`/`InboxDoc`; building documents first avoids forward dependencies |
| Split Task scheduler into `09-1` / `09-2` / `09-3` | Rule 1: checkpoint + memo, crash-loop circuit breaker (`restartLimit`), and suspension primitives (`sleep`/`signal`/`wait`) are three distinct failure modes |
| Split Agent Loop into `10-1` / `10-2` / `10-3` | Rule 1: task-graph orchestration, tool crash policy (`replay` vs `interrupted`), and long-running `park` + `cancel` layer cleanly |
| Out of scope: Chord `Watch`/delta subscriptions, `group-commit`, JSONL/IndexedDB/Cloudflare DO backends, Code Mode, tool-search, WASM image resize, Compaction, Fork, Telemetry | Outside the core durable execution goal; omitting them keeps the rebuild focused while pointing to their upstream locations at the end of `GUIDE.md` |
| 19 steps grouped into 5 phases | Rule 4: roadmaps exceeding 12 steps must be phased |
