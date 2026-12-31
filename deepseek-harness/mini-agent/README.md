# mini-agent

English | [中文](README.zh.md)

> Runnable companion labs for Ep 6–10 of the 10-episode "Learn by Rebuilding: DeepSeek Harness" video series (rebuilding the minimal AI agent runtime on Cordis).

Goal: build DeepSeek Harness's minimal agent kernel piece by piece—**streaming LLM protocol & chunk assembly, event-sourced sessions & JSONL persistence, dynamic system prompts & tool guardrails, multi-step agent loop & inbox, and declarative `cordis.yml` wiring**.

See [GUIDE.md](./GUIDE.md) for the full walkthrough notes.

## Quick Start

Requires Node.js >= 22 (verified on Node v26.8.2, Cordis `4.0.0-rc.6`, TypeScript `6.0.3`).

```bash
npm install
npm run typecheck                  # Verify module augmentation and discriminated unions

node --import tsx 01-llm-stream.ts # Ep 6 (Part A): LlmService, lazy stream, waterfall wrapper
node --import tsx 02-assembler.ts  # Ep 6 (Part B): BlockAssembler (interleaved chunks -> Message)
```

> Each lab file serves two roles: running it directly (`if (import.meta.main)`) executes its standalone demo, while importing it from later labs reuses its Cordis plugins and types cleanly.

## Video Series and Lab Map

| Episode | Core Question | Lab Files | YouTube |
| --- | --- | --- | --- |
| **Ep 6** | How does an agent stream LLM responses and assemble interleaved tool calls from scratch? (`LlmService` + `BlockAssembler`) | [01-llm-stream.ts](./01-llm-stream.ts), [02-assembler.ts](./02-assembler.ts) | [Watch on YouTube](https://youtu.be/SivVkJ70Mls) |
| **Ep 7** | Coming next: Session event sourcing & append-only JSONL persistence | Planned | Planned |
| **Ep 8** | Coming next: Dynamic system prompt assembly & ToolRegistry guardrails | Planned | Planned |
| **Ep 9** | Coming next: Multi-step Agent Loop & message inbox orchestration | Planned | Planned |
| **Ep 10** | Coming next: Stdio chat UI & declarative `cordis.yml` wiring | Planned | Planned |
