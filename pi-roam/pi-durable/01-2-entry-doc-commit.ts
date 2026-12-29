// Lab 01-2 (pi-durable basics: Entry vs Document and atomic commit)
// How append-only entries and mutable documents coexist, and whether a throwing commit rolls back cleanly.
//
// Background: Lab 01-1 showed separate tables for entries and documents/document_revisions.
//             How does each grow across two commits? If a commit mutates both and throws, does anything leak?
// Observe: 1) After two commits, entries has 2 appended rows (id=7, 9; id=8 went to demo.notes), while
//             Notes has 1 identity in documents and a base -> delta revision chain in document_revisions.
//          2) The 3rd commit writes an entry, mutates Notes, then throws; neither table gains a row.
// Verify: Run `node --import tsx 01-2-entry-doc-commit.ts` and compare with "Expected output" below.
// Reference: @earendil-works/pi-durable/README.md (Concepts)

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const ctx = BACKGROUND_CONTEXT;
const dir = await mkdtemp(join(tmpdir(), "pi-durable-01-2-"));
const dbPath = join(dir, "session.sqlite");

// Define a conversation-scoped custom document (scope sets ownership, initial sets defaults).
const Notes = defineDoc<{ text: string; edits: number }>({
  kind: "demo.notes",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  checkpointWhen: () => false,
  initial: () => ({ text: "", edits: 0 }),
});

const harness = await Harness.open(
  await openNodeSqliteStorage(dbPath),
  { models: createModels(), registry: createRegistry() },
  ctx,
);
const root = await harness.root(ctx);

// 1) Commit 1: append 1 entry and create/mutate the Notes document.
await root.commit(async (tx) => {
  await tx.appendEntry(root.id, { kind: "demo.note", data: "first" });
  const notes = await tx.doc(Notes, root.id);
  notes.text = "v1";
  notes.edits += 1;
}, ctx);

// 2) Commit 2: append another entry and update the same Notes document.
await root.commit(async (tx) => {
  await tx.appendEntry(root.id, { kind: "demo.note", data: "second" });
  const notes = await tx.doc(Notes, root.id);
  notes.text = "v2";
  notes.edits += 1;
}, ctx);

// 3) Commit 3: write both an entry and a document change, then throw to verify atomic rollback.
try {
  await root.commit(async (tx) => {
    await tx.appendEntry(root.id, { kind: "demo.note", data: "should-not-exist" });
    const notes = await tx.doc(Notes, root.id);
    notes.text = "corrupted";
    notes.edits = 999;
    throw new Error("boom before commit finishes");
  }, ctx);
} catch (err) {
  console.log("1) Caught error from failed commit:", (err as Error).message);
}

console.log("2) Notes snapshot via API =", await harness.snapshot(Notes, root.id, ctx));
await harness.close(ctx);

// 4) Query SQLite directly to inspect persisted entries and demo.notes revisions.
const db = new DatabaseSync(dbPath, { readOnly: true });

const entries = db.prepare("SELECT id, commit_seq, record FROM entries ORDER BY id").all() as {
  id: number;
  commit_seq: number;
  record: string;
}[];
console.log(`\n3) entries (${entries.length} rows, append-only, zero rollback residue):`);
for (const e of entries) {
  const rec = JSON.parse(e.record) as { kind: string; data: unknown };
  console.log(`   id=${e.id}  commit_seq=${e.commit_seq}  kind=${rec.kind}  data=${JSON.stringify(rec.data)}`);
}

const noteRevs = db
  .prepare(
    `SELECT d.id, r.seq, r.kind AS rev_kind, r.content
     FROM documents d
     JOIN document_revisions r ON r.document_id = d.id
     WHERE d.kind = 'demo.notes'
     ORDER BY r.seq`,
  )
  .all() as { id: number; seq: number; rev_kind: string; content: string }[];
console.log(`\n4) demo.notes document_revisions (${noteRevs.length} revisions, same doc_id=${noteRevs[0]?.id}):`);
for (const r of noteRevs) {
  console.log(`   seq=${r.seq}  kind=${r.rev_kind.padEnd(5)}  content=${r.content}`);
}

db.close();
await rm(dir, { recursive: true, force: true });

/* Expected output (2026-12-29, node v26.8.2, @earendil-works/pi-durable 1.12.0):
1) Caught error from failed commit: boom before commit finishes
2) Notes snapshot via API = { text: 'v2', edits: 2 }

3) entries (2 rows, append-only, zero rollback residue):
   id=7  commit_seq=2  kind=demo.note  data="first"
   id=9  commit_seq=3  kind=demo.note  data="second"

4) demo.notes document_revisions (2 revisions, same doc_id=8):
   seq=2  kind=base   content={"text":"v1","edits":1}
   seq=3  kind=delta  content=[["s",["text"],"v2"],["s",["edits"],2]]
*/
