// Lab 02-1 (pi-durable basics: minimal Durable Task lifecycle)
// Watch how the SQLite tasks row transitions across a 3-step durable task with no crash.
//
// Background: A normal JS async loop keeps progress on the call stack, so process exit loses it.
//             A Durable Task splits work into phases, persisting the next checkpoint before yielding.
// Observe: 1) After createTask() (before scheduling), tasks row stays status="pending" at n=1.
//          2) Under waitForTask(), each tick enters as status="running", then sleepUntil() persists n+1 as "sleeping".
//          3) On tick 3, commit(terminal) sets status="terminal" and persists outcome="completed".
// Verify: Run `node --import tsx 02-1-task-lifecycle.ts` and compare with "Expected output" below.
// Reference: @earendil-works/pi-durable/README.md (Tasks)

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const ctx = BACKGROUND_CONTEXT;
const dir = await mkdtemp(join(tmpdir(), "pi-durable-02-1-"));
const dbPath = join(dir, "session.sqlite");

// Read-only helper that prints the current SQLite tasks row status and checkpoint/outcome.
function inspectTaskRow(label: string, taskId: number) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const row = db.prepare("SELECT id, kind, status, record FROM tasks WHERE id = ?").get(taskId) as {
    id: number;
    kind: string;
    status: string;
    record: string;
  };
  db.close();
  const rec = JSON.parse(row.record) as { state: { status: string; checkpoint?: unknown; outcome?: unknown } };
  const detail = rec.state.checkpoint
    ? `checkpoint=${JSON.stringify(rec.state.checkpoint)}`
    : `outcome=${JSON.stringify(rec.state.outcome)}`;
  console.log(`   [${label}] tasks row: id=${row.id} kind=${row.kind} status=${row.status} ${detail}`);
}

type TickerCheckpoint = { phase: "tick"; n: number };

// Minimal 3-step state machine: no crash, just clean checkpoint progression.
const Ticker = defineTask<{ to: number }, TickerCheckpoint, string>({
  name: "demo.ticker",
  version: 1,
  initial: () => ({ phase: "tick", n: 1 }),
  phases: {
    tick: async (task, runtime, taskCtx) => {
      const n = task.state.checkpoint.n;
      inspectTaskRow(`enter tick n=${n}`, task.id);

      if (n === task.input.to) {
        await runtime.commit(
          () => ({ status: "terminal", outcome: { status: "completed", result: `counted to ${n}` } }),
          taskCtx,
        );
        return;
      }

      // Persist wake time and next checkpoint to SQLite, then exit this phase invocation.
      await runtime.sleepUntil(runtime.now() + 20, { phase: "tick", n: n + 1 }, taskCtx);
      inspectTaskRow("after sleepUntil", task.id);
    },
  },
  abort: async (_task, runtime, taskCtx) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskCtx);
  },
});

const registry = createRegistry();
registry.install(defineExtension({ name: "ticker", tasks: [Ticker] }));

const harness = await Harness.open(
  await openNodeSqliteStorage(dbPath),
  { models: createModels(), registry },
  ctx,
);
const root = await harness.root(ctx);

// 1) Create the task inside a commit: persisted only, scheduler not started yet.
const taskId = await root.commit(
  (tx) => tx.createTask(Ticker, { to: 3 }, { ownership: { kind: "conversation" } }),
  ctx,
);
console.log("1) Immediately after createTask() (scheduler not started):");
inspectTaskRow("created", taskId);

// 2) waitForTask() starts the scheduler and drives the state machine to terminal.
console.log("\n2) waitForTask() driving the 3-step state machine:");
const finished = await harness.waitForTask(taskId, ctx);

console.log("\n3) Task finished:");
inspectTaskRow("finished", taskId);
console.log("   returned outcome =", JSON.stringify(finished.state.outcome));

await harness.close(ctx);
await rm(dir, { recursive: true, force: true });

/* Expected output (2026-12-29, node v26.8.2, @earendil-works/pi-durable 1.12.0):
1) Immediately after createTask() (scheduler not started):
   [created] tasks row: id=7 kind=demo.ticker status=pending checkpoint={"phase":"tick","n":1}

2) waitForTask() driving the 3-step state machine:
   [enter tick n=1] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":1}
   [after sleepUntil] tasks row: id=7 kind=demo.ticker status=sleeping checkpoint={"phase":"tick","n":2}
   [enter tick n=2] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":2}
   [after sleepUntil] tasks row: id=7 kind=demo.ticker status=sleeping checkpoint={"phase":"tick","n":3}
   [enter tick n=3] tasks row: id=7 kind=demo.ticker status=running checkpoint={"phase":"tick","n":3}

3) Task finished:
   [finished] tasks row: id=7 kind=demo.ticker status=terminal outcome={"status":"completed","result":"counted to 3"}
   returned outcome = {"status":"completed","result":"counted to 3"}
*/
