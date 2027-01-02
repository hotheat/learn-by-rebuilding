# mini-agent

English | [中文](README.zh.md)

> Runnable companion labs for Ep 6–10 of the 10-episode "Learn by Rebuilding: DeepSeek Harness" video series (rebuilding the minimal AI agent runtime on Cordis).

Goal: build DeepSeek Harness's minimal agent kernel piece by piece—**streaming LLM protocol & chunk assembly, event-sourced sessions & JSONL persistence, dynamic system prompts & tool guardrails, multi-step agent loop & inbox, and declarative `cordis.yml` wiring**.

See [GUIDE.md](./GUIDE.md) for the full walkthrough notes.

## Quick Start

Requires Node.js >= 22 (verified on Node v26.8.2, Cordis `4.0.0-rc.6`, TypeScript `6.0.3`).

```bash
npm install
npm run typecheck                   # Verify module augmentation and discriminated unions

node --import tsx 01-llm-stream.ts    # Ep 6 (Part A): LlmService, lazy stream, waterfall wrapper
node --import tsx 02-assembler.ts     # Ep 6 (Part B): BlockAssembler (interleaved chunks -> Message)
node --import tsx 03-session.ts       # Ep 7 (Part A): Event-sourced Session & deriveMessages()
node --import tsx 04-session-jsonl.ts # Ep 7 (Part B): Write-behind JSONL persistence & session/flush
node --import tsx 05-system-prompt.ts # Ep 8 (Part A): Ordered, lazy SystemPrompt assembly
node --import tsx 06-tools.ts         # Ep 8 (Part B): ToolRegistry, isError data, tools/execute veto
node --import tsx 07-loop-one-step.ts # Ep 9 (Part A): Single-step execution (runStep)
node --import tsx 08-loop-tool-calls.ts # Ep 9 (Part B): Multi-step turn loop (runTurn) & 146 events
node --import tsx 09-inbox.ts         # Ep 9 (Part C): Inbox wakeup, resident runLoop & AgentRegistry
{ echo hello; sleep 1; echo 'echo hi'; sleep 1; } | node --import tsx 10-stdio-chat.ts # Ep 10 (Part A): Stdio UI plugin
bash 11-cordis-yml/run.sh             # Ep 10 (Part B): Declarative cordis.yml startup & JSONL check
```

> Each lab file serves two roles: running it directly (`if (import.meta.main)`) executes its standalone demo, while importing it from later labs reuses its Cordis plugins and types cleanly.

## Video Series and Lab Map

| Episode | Core Question | Lab Files | YouTube |
| --- | --- | --- | --- |
| **Ep 6** | How does an agent stream LLM responses and assemble interleaved tool calls from scratch? (`LlmService` + `BlockAssembler`) | [01-llm-stream.ts](./01-llm-stream.ts), [02-assembler.ts](./02-assembler.ts) | [Watch on YouTube](https://youtu.be/SivVkJ70Mls) |
| **Ep 7** | Why is an append-only event log the single source of truth for agent sessions? (`Session` + `sessionJsonl`) | [03-session.ts](./03-session.ts), [04-session-jsonl.ts](./04-session-jsonl.ts) | [Watch on YouTube](https://youtu.be/hqUUzRabpCc) |
| **Ep 8** | How do plugins assemble dynamic system prompts and enforce tool execution guardrails? (`SystemPrompt` + `ToolRegistry`) | [05-system-prompt.ts](./05-system-prompt.ts), [06-tools.ts](./06-tools.ts) | [Watch on YouTube](https://youtu.be/UvUUEqwyLU8) |
| **Ep 9** | How do `runStep`, `runTurn`, `runLoop`, and `Inbox` turn four services into a resident multi-step agent? (`AgentLoop` + `Inbox`) | [07-loop-one-step.ts](./07-loop-one-step.ts), [08-loop-tool-calls.ts](./08-loop-tool-calls.ts), [09-inbox.ts](./09-inbox.ts) | [Watch on YouTube](https://youtu.be/4hikeP2iDkc) |
| **Ep 10** | How do we plug in a terminal chat UI and boot the entire agent declaratively from `cordis.yml`? (`stdioChat` + `cordis.yml`) | [10-stdio-chat.ts](./10-stdio-chat.ts), [11-cordis-yml/](./11-cordis-yml/cordis.yml) | [Watch on YouTube](https://youtu.be/sz8cJEvi16w) |
