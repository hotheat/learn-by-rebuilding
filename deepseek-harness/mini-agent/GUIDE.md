# mini-agent Walkthrough Guide

English | [中文](GUIDE.zh.md)

Step-by-step labs that rebuild DeepSeek Harness's minimal AI agent runtime on top of [Cordis](https://github.com/cordiverse/cordis). See [README.md](./README.md) for setup commands and episode links.

> Verified on Node v26.8.2, `cordis@4.0.0-rc.6`, `typescript@6.0.3`.

---

## 01 `LlmService` and the Stream Protocol · `01-llm-stream.ts`

**What you see**: `1) llm.stream() returned` prints *before* `[mock] start generating`, which only appears once `for await` begins pulling; the `echo hi` stream emits a text block (`index: 0`), a tool-call block (`index: 1`), `usage`, and `finish`, and `chunk-counter` reports forwarding 32 chunks.

**What is new**: `StreamChunk` discriminated union (`01-llm-stream.ts:44-50`), `LlmService` (`:67-92`), and `MockEchoAdapter` (`:100-141`).

**Key takeaways**

1. **`LlmService` never calls a model API directly—it is an adapter registry plus a `waterfall` hook.**
   - `registerAdapter()` uses the `effect` pattern from `cordis-basics` (`:75-82`), so disposing a provider plugin automatically unregisters its models.
   - `stream()` wraps adapter lookup inside `ctx.waterfall('llm/stream', ...)` (`:85-91`). Swapping a mock model for a real provider requires only registering another `LlmAdapter` plugin; the agent loop stays untouched.

2. **`async *` defines a lazy async generator.**
   - Calling `stream()` (`:103`) executes zero lines of the adapter body and immediately returns an iterator.
   - Each `for await` pull advances execution to the next `yield` and pauses until the consumer asks for another chunk. That is why `1) llm.stream() returned` always logs before `[mock] start generating`.

3. **Intercepting a stream requires wrapping `next()` in another async generator.**
   - Inside `chunk-counter`'s `llm/stream` listener (`:160-171`), calling `next()` returns a not-yet-started stream.
   - Wrapping it in `async function * counted()` lets the middleware inspect, count, or transform every chunk as it flows through—the exact same shape used for retries, caching, and rate limiting.

**Common pitfall**: Assuming `llm.stream()` has already sent a network request upon return. Check the first three lines of output: work starts only when the consumer begins iterating.

---

## 02 `chunk -> message` Assembly · `02-assembler.ts`

**What you see**: The 32 chunks from `01-llm-stream.ts` fold into two `ContentBlock` entries (`text` + `tool-call`); even when two blocks arrive interleaved without `block-start` or `block-end`, they still assemble cleanly into `"Calling echo..."` and `{"text":"yo"}`; and `typeof arguments` remains `string`.

**What is new**: `BlockAssembler` (`02-assembler.ts:23-86`).

**Key takeaways**

1. **`index` is the identity key of each block.**
   - `BlockAssembler` keeps in-progress blocks in `Map<number, PartialBlock>` (`:24`) and records first-seen order in `order: number[]` (`:25`, `:57-65`).
   - Demo 2 (`:111-116`) interleaves text deltas (`index: 0`) and tool-call argument fragments (`index: 1`), mimicking real providers emitting parallel tool calls, and still reassembles each block without corruption.

2. **Prefer `block-end` when present; fall back to accumulated deltas otherwise.**
   - `push()` stores the finalized block from `block-end` (`:45-47`), and `assemble()` returns `partial.block` first (`:68`) before falling back to delta fields (`:69-77`).
   - Supporting both paths keeps the assembler compatible with providers that emit explicit end-of-block snapshots as well as providers that send deltas only.

3. **Tool-call `arguments` stays a raw string during assembly.**
   - Intermediate fragments such as `'{"te'` are not valid JSON, so `push()` concatenates `argumentsDelta` as plain text (`:42`).
   - Parsing with `JSON.parse()`—and turning malformed JSON into a recoverable `isError` tool result—belongs to the agent loop rather than the stream assembler.

**TypeScript note**: `ContentBlock['type']` (`:15`) is an **indexed access type** extracting `'text' | 'tool-call' | 'tool-result'`. Inside `switch (chunk.type)` (`:30`), TypeScript narrows `chunk` automatically to the matching union member, so `chunk.argumentsDelta` is type-checked strictly inside `'tool-call-delta'`.

---

## 03 Event-Sourced `Session` · `03-session.ts`

**What you see**: Every `append()` immediately triggers `[observer] received #N <type>` synchronously; 13 recorded events derive 4 LLM messages, where `'tool/result'` maps to a `role: 'user'` message containing a `tool-result` block.

**What is new**: `SessionEventMap` (`03-session.ts:19-30`), `SessionEvent` mapped type (`:33-35`), `Session` (`:47-84`), and `SessionStore` (`:86-107`).

**Key takeaways**

1. **The append-only log is the single source of truth; LLM message history is derived on demand.**
   - `deriveMessages()` (`:65-83`) reads only `'user/message'`, `'assistant/message'`, and `'tool/result'`.
   - Trace events (`assistant/chunk`, `turn/*`, `step/*`, `tool/call`, `usage`) stay in the log for UI streaming, replay, and debugging without polluting the model's prompt history.

2. **`SessionEvent` uses a mapped type to build a discriminated union.**
   - `[K in keyof SessionEventMap]: { type: K; seq: number; time: number; data: SessionEventMap[K] }` indexed by `[T]` (`:33-35`) pairs every event name with its exact payload type.
   - Generic `append<T extends keyof SessionEventMap>(type: T, data: SessionEventMap[T])` (`:57-62`) catches payload mismatches at compile time, and `switch (event.type)` narrows `event.data` automatically.

3. **Hot path vs checkpoint: `emit` on every append, `parallel` at flush.**
   - `SessionStore.create()` (`:93-106`) hooks `session.onAppend` into `ctx.emit('session/event', ...)` inside an `effect`, so disposing the creating plugin unregisters the session automatically.
   - Emitting synchronously keeps the hot path non-blocking, while `session/flush` is reserved for awaited checkpoints.

---

## 04 Append-Only JSONL Persistence · `04-session-jsonl.ts`

**What you see**: Before flushing Turn 1, memory holds 5 events while disk has 0 lines; after `await root.parallel('session/flush', session)`, disk catches up to 5 lines; mid-way through Turn 2, memory reaches 9 events while disk remains at 5 lines until the Turn 2 checkpoint flush brings disk to 11 lines.

**What is new**: `sessionJsonl` write-behind persistence plugin (`04-session-jsonl.ts:22-50`).

**Key takeaways**

1. **Write-behind buffering separates streaming throughput from disk durability.**
   - The `'session/event'` listener (`:31-35`) pushes into an in-memory array without touching disk, avoiding per-token file I/O.
   - The `'session/flush'` listener (`:38-44`) drains the buffer with `buffer.splice(0)` and writes one JSON object per line via `appendFile()`.

2. **`await parallel('session/flush', session)` is the durability barrier.**
   - Because `parallel()` awaits every flush listener, the agent loop knows disk persistence has completed before returning the agent to `idle`.
   - On plugin unload, the registered `effect` disposer (`:47-49`) flushes any remaining buffered events.

3. **Persistence and UI stay completely decoupled.**
   - `sessionJsonl` injects only `['sessions']` and subscribes to session events—it never imports the LLM service, tool registry, or chat UI.

---

## 05 Dynamic `SystemPrompt` Assembly · `05-system-prompt.ts`

**What you see**: Although `style` (`order: 20`) registers before `identity` (`order: 10`), `assemble()` always orders sections as `identity(10) -> style(20) -> clock(30)`; on the second assembly, `clock` re-evaluates from `step 1` to `step 2`; after `style.dispose()`, `style(20)` disappears automatically.

**What is new**: `renderPrompt()` (`05-system-prompt.ts:35-40`) and `SystemPrompt` service (`:42-75`).

**Key takeaways**

1. **A system prompt is structured data, not a single concatenated string.**
   - Plugins contribute ordered text fragments via `section()` (`:50-57`) and tool schema providers via `tools()` (`:59-66`).
   - `assemble()` (`:68-74`) sorts sections by `order`, flattens tool schemas, and passes the assembly through the `'system-prompt/assemble'` waterfall before `renderPrompt()` renders final text.

2. **Lazy functions keep prompt state fresh on every step.**
   - `text: string | (() => string)` (`:18`) and `provider: () => ToolSchema[]` (`:59`) re-evaluate on every step, so dynamic counters or newly registered tools appear immediately without manual cache invalidation.

3. **Sections and tool providers clean up automatically via `effect`.**
   - Disposing the `style` plugin removes its section from `SystemPrompt` with zero manual teardown code.

---

## 06 `ToolRegistry` and Execution Guardrails · `06-tools.ts`

**What you see**: `systemPrompt.assemble()` automatically sees `['echo', 'flaky']`; five invocations cover normal execution (`ECHO: HI`), unknown tool (`isError=true`), thrown exception (`disk on fire` -> `isError=true`), waterfall permission veto (`denied by guard`), and post-`dispose` removal (`unknown tool "echo"`).

**What is new**: `ToolRegistry` (`06-tools.ts:42-83`) and `echoTool` (`:89-103`).

**Key takeaways**

1. **Class plugins declare service dependencies with `static inject`.**
   - `static inject = ['systemPrompt']` (`:44`) guarantees `SystemPrompt` is active before `ToolRegistry`'s constructor registers its lazy provider `ctx.systemPrompt.tools(() => this.schemas())` (`:51`).
   - `schemas()` (`:64-67`) strips `execute` using rest destructuring so only JSON Schema metadata is sent to the model.

2. **Errors are data, never unhandled crashes.**
   - Inside `execute()` (`:69-82`), unknown tools and thrown exceptions both return `{ isError: true, content: [...] }` instead of throwing—allowing the model to read the failure and recover on the next step.

3. **Permission guardrails are just `'tools/execute'` waterfall listeners.**
   - The `guard` plugin (`:129-135`) inspects `exec.arguments` and returns `denied by guard` without calling `next()`, short-circuiting execution cleanly.

---

## 07 Single-Step Execution (`runStep`) · `07-loop-one-step.ts`

**What you see**: For `"hello"`, one step logs 65 chunks, `assistant/message`, and `usage`, returning `{"hadToolCalls":false}`; for `"echo hi"`, one step logs 32 chunks plus `tool/call` and `tool/result`, returning `{"hadToolCalls":true}`—leaving `user [tool-result]` as the last derived message waiting for a follow-up step.

**What is new**: `Agent` / `AgentOptions` (`07-loop-one-step.ts:21-31`) and `runStep()` (`:42-87`).

**Key takeaways**

1. **Every step assembles a fresh LLM request from live services.**
   - `runStep()` reads `ctx.systemPrompt.assemble()` and `session.deriveMessages()`, then passes the payload through the `'agent/request'` waterfall (`:56`) so middleware plugins can inspect or rewrite outgoing requests.

2. **Streaming chunks fan out to three consumers in one loop.**
   - Inside `for await (const chunk of ctx.llm.stream(request))` (`:60-64`), each chunk enters the append-only session log, broadcasts on `'agent/stream-chunk'` for live UI rendering, and feeds `BlockAssembler`.

3. **Malformed tool arguments become recoverable tool errors.**
   - When `JSON.parse(call.arguments)` fails (`:75-81`), `runStep()` forwards the raw string to `ctx.tools.execute()` instead of crashing, letting the tool return an `isError` result the model can fix on the next step.

---

## 08 Multi-Step Turn Loop (`runTurn`) · `08-loop-tool-calls.ts`

**What you see**: `"hello"` finishes in 1 step; `"echo hi"` runs 2 steps—step `2.2` receives 5 derived messages ending in `assistant[text,tool-call]` and `user[tool-result]`, and both turns end with `[parallel] session/flush main-session` totaling 146 logged events (126 chunks).

**What is new**: `TurnEndReason`, `QueuedMessage` (`08-loop-tool-calls.ts:19-25`), and `runTurn()` (`:34-62`).

**Key takeaways**

1. **A turn loops `runStep()` until the model stops requesting tools.**
   - `while (true)` (`:47-55`) increments `step`, emits `'agent/step-start'` / `'agent/step-end'`, and breaks as soon as `hadToolCalls` is `false` (`:54`).

2. **Each turn ends at a single durability barrier.**
   - After appending `'turn/end'`, `runTurn()` calls `await ctx.parallel('session/flush', session)` (`:61`), waiting until every persistence plugin (such as `sessionJsonl`) has flushed to disk.

---

## 09 Message `Inbox` and Resident `runLoop` · `09-inbox.ts`

**What you see**: Two synchronous `send()` calls coalesce into 1 turn (`trigger=["hello","echo hi"]`); a message arriving 10 ms into Turn 2 waits in the inbox and starts Turn 3 directly without returning to `idle`; disposing `AgentLoop` flips status to `disposed`, resolves `agent.done`, and clears `AgentRegistry`.

**What is new**: `Inbox` (`09-inbox.ts:35-60`), `LoopAgent` (`:64-99`), `runLoop()` (`:101-118`), `AgentRegistry` (`:122-144`), and `AgentLoop` (`:152-171`).

**Key takeaways**

1. **`Inbox` combines a FIFO queue with a `Promise.withResolvers()` wakeup.**
   - When the queue is empty, `waitForQueued(cancel)` (`:53-59`) parks the async loop with zero polling; either `enqueue()` (`:45`) or the `disposed` cancel promise wakes it immediately.

2. **Coalescing and back-to-back turns fall out naturally.**
   - Synchronous bursts queue up before `drainQueued()` runs, so they merge into one turn; messages arriving mid-turn stay queued so `runLoop()` skips `setStatus('idle')` and starts the next turn immediately.

3. **Generator `effect` unwinds registration and loop teardown in LIFO order.**
   - Inside `AgentLoop.create()` (`:165-168`), yielding `ctx.agents.register(agent)` before `agent.start()` guarantees that disposing `AgentLoop` stops the loop first (`agent.start()` disposer resolves `disposed`) and unregisters the agent second.

---

## 10 Terminal Chat UI Plugin (`stdioChat`) · `10-stdio-chat.ts`

**What you see**: Piping `hello` and `echo hi` prints streamed assistant replies (`[main turn 1]`, `[main turn 2]`), inline `[tool call]` / `[tool result]` lines, and exits cleanly when `stdin` closes.

**What is new**: `stdioChat` (`10-stdio-chat.ts:22-59`) and `installEchoAgent()` (`:64-75`).

**Key takeaways**

1. **The UI is just another plugin—zero coupling to loop internals.**
   - `stdioChat` declares `inject: ['agents']` (`:24`), renders streaming tokens from `'agent/stream-chunk'`, prints tool invocations from `'session/event'`, and sends user lines via `ctx.agents.get('main').send(...)`.

2. **Interactive I/O belongs inside `ctx.effect()`.**
   - Opening `readline.createInterface()` inside `ctx.effect()` (`:45-57`) ensures unloading the UI plugin closes `stdin` cleanly without leaking listeners.

---

## 11 Declarative Startup (`cordis.yml`) · `11-cordis-yml/`

**What you see**: Running `bash 11-cordis-yml/run.sh` boots all 10 plugins from `cordis.yml` with zero business imports in `start.ts`, reproduces the exact two-turn terminal dialogue, and verifies all 146 events flushed to `main-session.jsonl`.

**What is new**: `11-cordis-yml/start.ts` (`:16-28`), `11-cordis-yml/cordis.yml`, and 1-line loader shims (`agents.ts`, `mock-llm.ts`, `echo-tool.ts`).

**Key takeaways**

1. **`start.ts` contains zero application logic.**
   - Setting `ctx.baseUrl` (`start.ts:20`), installing `@cordisjs/plugin-loader` (`:22`), and mounting `@cordisjs/plugin-include` on `./cordis.yml` (`:23-28`) turns the entire agent topology into declarative configuration.

2. **One module = one default-exported plugin for the loader.**
   - Because `@cordisjs/plugin-loader` loads each module's default export, secondary plugins exported from multi-export lab files use 1-line re-export shims (`agents.ts`, `mock-llm.ts`, `echo-tool.ts`) while `cordis.yml` passes `config` directly into `AgentLoop`'s constructor.
