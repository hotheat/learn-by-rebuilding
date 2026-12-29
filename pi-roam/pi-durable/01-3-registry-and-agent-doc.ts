// Lab 01-3 (pi-durable basics: AgentDoc vs Registry separation)
// Are configured tools and extensions stored in SQLite, or kept only in process memory?
//
// Background: Lab 01-1 showed the built-in pi.agent document (typed handle: AgentDoc).
//             After calling root.configure(), what survives reopening the same SQLite file in a new process?
// Observe: 1) configure() persists only string names in pi.agent (extensions: ["files"], tools: ["read"]).
//          2) Reopening with an empty Registry keeps AgentDoc intact, while root.agent().tools resolves to [].
//          3) Installing the extension into the new Registry restores ["read"] without modifying SQLite.
// Verify: Run `node --import tsx 01-3-registry-and-agent-doc.ts` and compare with "Expected output" below.
// Reference: @earendil-works/pi-durable/README.md (Extensions)

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { obj, str } from "@earendil-works/pi-schema";
import {
  AgentDoc,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const ctx = BACKGROUND_CONTEXT;
const dir = await mkdtemp(join(tmpdir(), "pi-durable-01-3-"));
const dbPath = join(dir, "session.sqlite");

const read = defineTool({
  name: "read",
  description: "Read a file",
  parameters: obj({ path: str() }),
  execute: async (args) => ({ output: [{ type: "text", text: `contents of ${args.path}` }] }),
});
const Files = defineExtension({ name: "files", tools: [read] });

// 1) Process A: install Files extension, persist config into the session, and close SQLite.
const registryA = createRegistry();
registryA.install(Files);
const harnessA = await Harness.open(
  await openNodeSqliteStorage(dbPath),
  { models: createModels(), registry: registryA },
  ctx,
);
const rootA = await harnessA.root(ctx, { agent: { thinkingLevel: "low" } });
await rootA.configure({ extensions: [Files], tools: [read] }, ctx);
console.log("1) Process A after configure -> rootA.agent().tools =", (await rootA.agent(ctx)).tools.map((t) => t.name));
await harnessA.close(ctx);

// 2) Query SQLite directly to see what pi.agent actually persisted.
const db = new DatabaseSync(dbPath, { readOnly: true });
const agentRevs = db
  .prepare(
    `SELECT r.seq, r.kind, r.content
     FROM documents d
     JOIN document_revisions r ON r.document_id = d.id
     WHERE d.kind = 'pi.agent'
     ORDER BY r.seq`,
  )
  .all() as { seq: number; kind: string; content: string }[];
console.log("\n2) pi.agent revisions in SQLite (names only, no functions):");
for (const r of agentRevs) {
  console.log(`   seq=${r.seq}  kind=${r.kind.padEnd(5)}  content=${r.content}`);
}
db.close();

// 3) Process B: reopen the same SQLite file with an empty Registry (extension not installed).
const registryB = createRegistry();
const harnessB = await Harness.open(
  await openNodeSqliteStorage(dbPath),
  { models: createModels(), registry: registryB },
  ctx,
);
const rootB = await harnessB.root(ctx);
console.log("\n3) Process B (empty Registry) reopened the same SQLite:");
console.log("   AgentDoc snapshot   =", await harnessB.snapshot(AgentDoc, rootB.id, ctx));
console.log("   rootB.agent().tools =", (await rootB.agent(ctx)).tools.map((t) => t.name));

// 4) Process B installs Files into memory (no DB write) and resolves names on demand.
registryB.install(Files);
console.log("\n4) Process B after registryB.install(Files) (no DB write):");
console.log("   rootB.agent().tools =", (await rootB.agent(ctx)).tools.map((t) => t.name));

await harnessB.close(ctx);
await rm(dir, { recursive: true, force: true });

/* Expected output (2026-12-29, node v26.8.2, @earendil-works/pi-durable 1.12.0):
1) Process A after configure -> rootA.agent().tools = [ 'read' ]

2) pi.agent revisions in SQLite (names only, no functions):
   seq=1  kind=base   content={"thinkingLevel":"low"}
   seq=2  kind=base   content={"thinkingLevel":"low","extensions":["files"],"tools":["read"]}

3) Process B (empty Registry) reopened the same SQLite:
   AgentDoc snapshot   = { thinkingLevel: 'low', extensions: [ 'files' ], tools: [ 'read' ] }
   rootB.agent().tools = []

4) Process B after registryB.install(Files) (no DB write):
   rootB.agent().tools = [ 'read' ]
*/
