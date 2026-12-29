// Lab 02-2 (pi-durable basics: crash recovery and memo deduplication)
// First see the failure mode: crashing after a side effect without memo runs that side effect twice!
//
// Background: Lab 02-1 advanced a task via SQLite checkpoints. If a process dies after a side effect
//             fires but before the next checkpoint is saved, what happens on restart with vs without memo?
// Observe: 1) Case A (no memo): closing mid-tick-2 and reopening replays tick 2 -> sideEffects has two "tick-2".
//          2) Case B (with memo): at the same crash point, checkpoint is still n=2, but memos has emitted-2=true.
//          3) Reopening in Case B hits memo and skips the duplicate -> sideEffects is ["tick-1","tick-2","tick-3"].
// Verify: Run `node --import tsx 02-2-crash-and-memo.ts` and compare with "Expected output" below.
// Reference: @earendil-works/pi-durable/test/examples/12-recovery.ts

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const ctx = BACKGROUND_CONTEXT;

async function runCrashScenario(useMemo: boolean) {
  const dir = await mkdtemp(join(tmpdir(), `pi-durable-02-2-${useMemo ? "memo" : "raw"}-`));
  const dbPath = join(dir, "session.sqlite");
  const sideEffects: string[] = [];
  let crashAtTick: number | undefined = 2;
  let onCrashPoint: () => void = () => {};

  type TickerCheckpoint = { phase: "tick"; n: number };
  const Ticker = defineTask<{ to: number }, TickerCheckpoint, string>({
    name: "demo.ticker",
    version: 1,
    initial: () => ({ phase: "tick", n: 1 }),
    phases: {
      tick: async (task, runtime, taskCtx) => {
        const n = task.state.checkpoint.n;
        const alreadyDone = useMemo ? await runtime.memo<boolean>(`emitted-${n}`, taskCtx) : undefined;
        console.log(`   [tick n=${n}] memo=${alreadyDone}`);

        if (alreadyDone === undefined) {
          // Persist first-writer-wins memo before executing the external side effect.
          if (useMemo) await runtime.memo(`emitted-${n}`, true, taskCtx);
          sideEffects.push(`tick-${n}`);
          console.log(`   [side-effect] executed external action: tick-${n}`);
        } else {
          console.log(`   [side-effect] memo hit, skipped duplicate: tick-${n}`);
        }

        if (crashAtTick === n) {
          // Simulate process death after side effect fires but before next checkpoint commits.
          onCrashPoint();
          await new Promise<never>((_, reject) => {
            taskCtx.abortSignal?.addEventListener("abort", () => reject(new Error("process died")), { once: true });
          });
        }

        if (n === task.input.to) {
          await runtime.commit(
            () => ({ status: "terminal", outcome: { status: "completed", result: `counted to ${n}` } }),
            taskCtx,
          );
          return;
        }
        await runtime.sleepUntil(runtime.now() + 20, { phase: "tick", n: n + 1 }, taskCtx);
      },
    },
    abort: async (_task, runtime, taskCtx) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskCtx);
    },
  });

  const registry = createRegistry();
  registry.install(defineExtension({ name: "ticker", tasks: [Ticker] }));
  const open = async () =>
    Harness.open(await openNodeSqliteStorage(dbPath), { models: createModels(), registry }, ctx);

  // 1) First run: force close() after tick 2's side effect fires and before checkpoint saves.
  const run1 = await open();
  const root1 = await run1.root(ctx);
  const taskId = await root1.commit(
    (tx) => tx.createTask(Ticker, { to: 3 }, { ownership: { kind: "conversation" } }),
    ctx,
  );
  const reachedCrash = new Promise<void>((resolve) => {
    onCrashPoint = resolve;
  });
  run1.resume();
  await reachedCrash;
  await run1.close(ctx);
  crashAtTick = undefined;

  // 2) Inspect the SQLite tasks row right after crash to see persisted checkpoint and memos.
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const row = db.prepare("SELECT status, record FROM tasks WHERE id = ?").get(taskId) as {
    status: string;
    record: string;
  };
  db.close();
  const saved = JSON.parse(row.record) as { state: { checkpoint: unknown }; memos?: unknown };
  console.log(`   [SQLite crash state] status=${row.status} checkpoint=${JSON.stringify(saved.state.checkpoint)} memos=${JSON.stringify(saved.memos ?? {})}`);

  // 3) Reopen the same SQLite DB to resume and inspect the final side-effect list.
  const run2 = await open();
  const finished = await run2.waitForTask(taskId, ctx);
  console.log(`   [resumed] outcome=${JSON.stringify(finished.state.outcome)}`);
  console.log(`   [final]   sideEffects=${JSON.stringify(sideEffects)}`);

  await run2.close(ctx);
  await rm(dir, { recursive: true, force: true });
}

console.log("=== Case A (anti-pattern: no memo -> restart replays tick-2 side effect) ===");
await runCrashScenario(false);

console.log("\n=== Case B (with memo: persist memo first -> restart skips duplicate) ===");
await runCrashScenario(true);

/* Expected output (2026-12-29, node v26.8.2, @earendil-works/pi-durable 1.12.0):
=== Case A (anti-pattern: no memo -> restart replays tick-2 side effect) ===
   [tick n=1] memo=undefined
   [side-effect] executed external action: tick-1
   [tick n=2] memo=undefined
   [side-effect] executed external action: tick-2
   [SQLite crash state] status=pending checkpoint={"phase":"tick","n":2} memos={}
   [tick n=2] memo=undefined
   [side-effect] executed external action: tick-2
   [tick n=3] memo=undefined
   [side-effect] executed external action: tick-3
   [resumed] outcome={"status":"completed","result":"counted to 3"}
   [final]   sideEffects=["tick-1","tick-2","tick-2","tick-3"]

=== Case B (with memo: persist memo first -> restart skips duplicate) ===
   [tick n=1] memo=undefined
   [side-effect] executed external action: tick-1
   [tick n=2] memo=undefined
   [side-effect] executed external action: tick-2
   [SQLite crash state] status=pending checkpoint={"phase":"tick","n":2} memos={"emitted-1":true,"emitted-2":true}
   [tick n=2] memo=true
   [side-effect] memo hit, skipped duplicate: tick-2
   [tick n=3] memo=undefined
   [side-effect] executed external action: tick-3
   [resumed] outcome={"status":"completed","result":"counted to 3"}
   [final]   sideEffects=["tick-1","tick-2","tick-3"]
*/
