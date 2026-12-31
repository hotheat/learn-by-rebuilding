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
