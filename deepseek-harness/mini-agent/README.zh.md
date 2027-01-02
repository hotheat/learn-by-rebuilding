# mini-agent

[English](README.md) | 中文

> 「从零重造 DeepSeek Harness」10 P 系列视频后半程（P6–P10，基于 Cordis 复刻最小 AI Agent 内核）配套可运行实验代码。

一句话目标：逐块拼出 DeepSeek Harness 的最小 Agent 内核——**LLM 流式协议与分块组装、事件溯源 Session 与 JSONL 持久化、动态 System Prompt 与工具闸门、多步 Agent Loop 与收件箱编排，以及声明式 `cordis.yml` 装配**。

详细文字讲义见 [GUIDE.zh.md](./GUIDE.zh.md)。

## 快速运行

环境要求：Node.js >= 22（本实验在 Node v26.8.2、Cordis `4.0.0-rc.6`、TypeScript `6.0.3` 下验证通过）。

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

> 每个实验文件都兼具双重用途：直接运行（`if (import.meta.main)`）会执行独立演示；被后续实验 `import` 时，则会作为可复用的 Cordis 插件与类型模块被引入。

## 系列视频与实验对照表

| 分 P | 主题与核心问题 | 对应实验文件 | B 站视频 |
| --- | --- | --- | --- |
| **P6** | Agent 如何流式拉取 LLM 响应，并把交错到达的工具调用拼回完整消息？（`LlmService` + `BlockAssembler`） | [01-llm-stream.ts](./01-llm-stream.ts)、[02-assembler.ts](./02-assembler.ts) | [B 站观看（P6）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=6) |
| **P7** | 为什么只追加事件日志才是 Agent 会话的唯一真相？（`Session` + `sessionJsonl`） | [03-session.ts](./03-session.ts)、[04-session-jsonl.ts](./04-session-jsonl.ts) | [B 站观看（P7）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=7) |
| **P8** | 插件如何动态组装 System Prompt，并在工具执行前加一道权限闸门？（`SystemPrompt` + `ToolRegistry`） | [05-system-prompt.ts](./05-system-prompt.ts)、[06-tools.ts](./06-tools.ts) | [B 站观看（P8）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=8) |
| **P9** | 如何用 `runStep`、`runTurn`、`runLoop` 与 `Inbox` 把四大服务拧成常驻多步 Agent？（`AgentLoop` + `Inbox`） | [07-loop-one-step.ts](./07-loop-one-step.ts)、[08-loop-tool-calls.ts](./08-loop-tool-calls.ts)、[09-inbox.ts](./09-inbox.ts) | [B 站观看（P9）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=9) |
| **P10** | 如何把终端聊天 UI 做成零耦合插件，并用声明式 `cordis.yml` 启动整套 Agent？（`stdioChat` + `cordis.yml`） | [10-stdio-chat.ts](./10-stdio-chat.ts)、[11-cordis-yml/](./11-cordis-yml/cordis.yml) | [B 站观看（P10）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=10) |
