// Lab 01-1 (pi-durable basics: inspect an empty session in SQLite)
// Open a Harness, create an empty session, and inspect every table and row written to disk.
//
// Background: Before calling more APIs, inspect the real SQLite database: are Entries and
//             Documents stored in separate tables? What is AgentDoc? Why isn't the first entry id=1?
// Observe: 1) openNodeSqliteStorage creates 9 tables (record_ids, conversations, entries,
//             documents, document_revisions, tasks, submissions, durable_metadata, durable_schema).
//          2) Calling harness.root() allocates record_ids 1..6 (1 conversation + 5 built-in docs).
//          3) documents + document_revisions hold the 5 built-in docs (pi.agent is AgentDoc); entries is empty.
// Verify: Run `node --import tsx 01-1-inspect-sqlite.ts` and compare with "Expected output" below.
// Reference: @earendil-works/pi-durable/src/storage/sqlite/migrations.ts

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const ctx = BACKGROUND_CONTEXT;
const dir = await mkdtemp(join(tmpdir(), "pi-durable-01-1-"));
const dbPath = join(dir, "session.sqlite");

// 1) Open local SQLite and do only one thing: initialize an empty session with an agent config.
const harness = await Harness.open(
  await openNodeSqliteStorage(dbPath),
  { models: createModels(), registry: createRegistry() },
  ctx,
);
const root = await harness.root(ctx, { agent: { thinkingLevel: "low" } });
console.log("root.id =", root.id);
await harness.close(ctx);

// 2) Open the same file directly with Node's built-in node:sqlite to inspect persisted rows.
const db = new DatabaseSync(dbPath, { readOnly: true });

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all() as { name: string }[];
console.log("\n1) The 9 tables in SQLite:");
console.log("  ", tables.map((t) => t.name).join(", "));

const ids = db.prepare("SELECT id, record_type FROM record_ids ORDER BY id").all() as {
  id: number;
  record_type: string;
}[];
console.log("\n2) record_ids (global monotonic ID sequence):");
for (const row of ids) {
  console.log(`   id=${row.id}  type=${row.record_type}`);
}

const docs = db
  .prepare(
    `SELECT d.id, d.kind, d.scope_kind, r.seq, r.kind AS rev_kind, r.content
     FROM documents d
     JOIN document_revisions r ON r.document_id = d.id
     ORDER BY d.id, r.seq`,
  )
  .all() as {
  id: number;
  kind: string;
  scope_kind: string;
  seq: number;
  rev_kind: string;
  content: string;
}[];
console.log("\n3) documents + document_revisions (5 built-in docs created with an empty session):");
for (const d of docs) {
  console.log(`   id=${d.id}  kind=${d.kind.padEnd(11)} scope=${d.scope_kind}  seq=${d.seq} (${d.rev_kind})  content=${d.content}`);
}

const entryCount = (db.prepare("SELECT count(*) AS n FROM entries").get() as { n: number }).n;
console.log("\n4) entries row count =", entryCount);

db.close();
await rm(dir, { recursive: true, force: true });

/* Expected output (2026-12-29, node v26.8.2, @earendil-works/pi-durable 1.12.0; pi.provider.sessionId is random):
root.id = 1

1) The 9 tables in SQLite:
   conversations, document_revisions, documents, durable_metadata, durable_schema, entries, record_ids, submissions, tasks

2) record_ids (global monotonic ID sequence):
   id=1  type=conversation
   id=2  type=document
   id=3  type=document
   id=4  type=document
   id=5  type=document
   id=6  type=document

3) documents + document_revisions (5 built-in docs created with an empty session):
   id=2  kind=pi.live     scope=conversation  seq=1 (base)  content={}
   id=3  kind=pi.inbox    scope=conversation  seq=1 (base)  content={"items":[]}
   id=4  kind=pi.usage    scope=conversation  seq=1 (base)  content={"models":{},"tools":{}}
   id=5  kind=pi.provider scope=conversation  seq=1 (base)  content={"sessionId":"<uuid>"}
   id=6  kind=pi.agent    scope=conversation  seq=1 (base)  content={"thinkingLevel":"low"}

4) entries row count = 0
*/
