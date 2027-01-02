# mini-agent 讲义

[English](GUIDE.md) | 中文

基于 [Cordis](https://github.com/cordiverse/cordis) 逐块复刻 DeepSeek Harness 最小 AI Agent 运行时的分步讲义。运行方式与视频对照表见 [README.zh.md](./README.zh.md)。

> 环境验证：Node v26.8.2，`cordis@4.0.0-rc.6`，`typescript@6.0.3`。

---

## 01 `LlmService` 与流协议 · `01-llm-stream.ts`

**这一步看到什么**：`1) llm.stream() returned` 打印在 `[mock] start generating` 之前，直到 `for await` 开始拉取时模拟模型才真正启动；`echo hi` 的流依次吐出文本块（`index: 0`）、工具调用块（`index: 1`）、`usage` 与 `finish`，`chunk-counter` 统计出共转发 32 个 chunk。

**新增了什么**：`StreamChunk` 可辨识联合协议（`01-llm-stream.ts:44-50`）、`LlmService`（`:67-92`）与 `MockEchoAdapter`（`:100-141`）。

**核心知识点**

1. **`LlmService` 自己不调用模型 API，它只是「适配器注册表 + 一个 `waterfall` 拦截点」。**
   - `registerAdapter()` 沿用了 `cordis-basics` 的 `effect` 写法（`:75-82`），provider 插件一旦卸载，它注册的模型就会自动注销。
   - `stream()` 把查找适配器包在 `ctx.waterfall('llm/stream', ...)` 最内层（`:85-91`）。把 mock 模型换成真实厂商只需要再装一个 `LlmAdapter` 插件，Agent Loop 一行都不用改。

2. **`async *` 声明的是惰性异步生成器（async generator）。**
   - 调用 `stream()`（`:103`）时函数体一行都不会执行，只立刻返回一个迭代器对象。
   - `for await` 每拉取一次，函数体才运行到下一个 `yield` 并暂停等待。这就是为什么 `1) llm.stream() returned` 一定排在 `[mock] start generating` 前面。

3. **要拦截一个流，必须再套一层 async generator。**
   - `chunk-counter` 在 `llm/stream` 上的 listener（`:160-171`）拿到的 `next()` 返回的同样是尚未启动的流。
   - 通过包一层 `async function * counted()` 边转发边计数，就能无侵入地观察或改写流——重试、缓存、限速等中间件都是同一套骨架。

**容易误解**：以为调用 `llm.stream()` 返回时网络请求已经发出。回头看输出前三行就能验证：消费方开始迭代之前，生成器一行都没跑。

---

## 02 `chunk -> message` 组装 · `02-assembler.ts`

**这一步看到什么**：`01-llm-stream.ts` 吐出的 32 个 chunk 被折合成 2 个 `ContentBlock`（`text` + `tool-call`）；即使两个块的 delta 交错到达且缺少 `block-start` / `block-end`，依然准确拼出 `"Calling echo..."` 与 `{"text":"yo"}`；且工具调用的 `arguments` 类型始终保持为 `string`。

**新增了什么**：`BlockAssembler`（`02-assembler.ts:23-86`）。

**核心知识点**

1. **`index` 是每个内容块的身份标识。**
   - `BlockAssembler` 用 `Map<number, PartialBlock>` 存放正在拼装的块（`:24`），并用 `order: number[]` 记录每个块首次出现的顺序（`:25`、`:57-65`）。
   - 演示 2（`:111-116`）模拟真实模型并行调用工具时文本片段（`index: 0`）与工具参数片段（`index: 1`）交替到达的场景，靠 `index` 依然各自独立拼对、互不串台。

2. **收到 `block-end` 就以它为准，没有则用 delta 兜底。**
   - `push()` 在收到 `block-end` 时保存完整块快照（`:45-47`），`assemble()` 优先返回 `partial.block`（`:68`），不存在时才从累加的 delta 字段拼出块（`:69-77`）。
   - 两条路径同时保留，既兼容会发完整终结块的模型接口，也兼容只发纯 delta 的接口。

3. **拼装阶段工具参数 `arguments` 保持原始字符串。**
   - 中间收到的片段（如 `'{"te'`）并不是合法 JSON，因此 `push()` 只能把 `argumentsDelta` 按字符串直接拼接（`:42`）。
   - 何时 `JSON.parse()`、解析失败如何转成 `isError` 结果反馈给模型，交给后续的 Agent Loop 决定，而不放在流拼装器里提前抛错。

**TypeScript 补充**：`ContentBlock['type']`（`:15`）是**索引访问类型**，从联合类型中提取出 `'text' | 'tool-call' | 'tool-result'`。在 `switch (chunk.type)`（`:30`）分支里，TypeScript 会自动收窄 `chunk` 类型，因此 `chunk.argumentsDelta` 只在 `'tool-call-delta'` 分支内合法访问。

---

## 03 事件溯源 `Session` · `03-session.ts`

**这一步看到什么**：每次 `append()` 都会立刻同步打印 `[observer] received #N <type>`；13 条会话事件推导出 4 条发给模型的消息，其中 `'tool/result'` 会转换成一条 `role: 'user'`、内含 `tool-result` 块的消息。

**新增了什么**：`SessionEventMap`（`03-session.ts:19-30`）、`SessionEvent` 映射类型（`:33-35`）、`Session`（`:47-84`）与 `SessionStore`（`:86-107`）。

**核心知识点**

1. **只追加日志是唯一真相来源，发给模型的消息历史按需推导。**
   - `deriveMessages()`（`:65-83`）只提取 `'user/message'`、`'assistant/message'` 与 `'tool/result'` 三类事件。
   - 其余轨迹事件（`assistant/chunk`、`turn/*`、`step/*`、`tool/call`、`usage`）保留在日志中服务于 UI 流式渲染、回放与排障，而不会污染模型上下文。

2. **`SessionEvent` 用映射类型生成可辨识联合。**
   - `[K in keyof SessionEventMap]: { type: K; seq: number; time: number; data: SessionEventMap[K] }` 再按 `[T]` 索引（`:33-35`），将每个事件名与其精确载荷一一绑定。
   - 泛型 `append<T extends keyof SessionEventMap>(type: T, data: SessionEventMap[T])`（`:57-62`）可在编译期拦住数据结构错配，且 `switch (event.type)` 会自动收窄 `event.data` 类型。

3. **热路径与检查点分离：每次追加走 `emit`，落盘检查点走 `parallel`。**
   - `SessionStore.create()`（`:93-106`）在 `effect` 中把 `session.onAppend` 接到 `ctx.emit('session/event', ...)`，创建插件卸载时自动清理会话。
   - 同步 `emit` 保证流式热路径零阻塞，`session/flush` 则留给需要等待落盘的检查点。

---

## 04 只追加 JSONL 持久化 · `04-session-jsonl.ts`

**这一步看到什么**：Turn 1 结束但尚未 flush 时，内存有 5 条事件、磁盘 0 行；执行 `await root.parallel('session/flush', session)` 后磁盘同步为 5 行；Turn 2 中途内存涨到 9 条、磁盘仍停在 5 行，直到 Turn 2 检查点 flush 后磁盘追平至 11 行且可完整回放。

**新增了什么**：`sessionJsonl` 写后缓冲持久化插件（`04-session-jsonl.ts:22-50`）。

**核心知识点**

1. **写后缓冲（Write-Behind）把流式吞吐和磁盘 I/O 解耦。**
   - `'session/event'` 监听器（`:31-35`）只把事件 push 进内存数组，绝不在每个 token 到达时触发磁盘写操作。
   - `'session/flush'` 监听器（`:38-44`）用 `buffer.splice(0)` 一次性取出缓冲事件，按每行一个 JSON 对象调用 `appendFile()` 追加落盘。

2. **`await parallel('session/flush', session)` 充当持久化屏障。**
   - 因为 `parallel()` 会等待所有持久化监听者完成，Agent Loop 在把状态切回 `idle` 前可以确保本轮日志已安全写盘。
   - 插件卸载时，已登记的 `effect` 清理函数（`:47-49`）还会兜底把未落盘缓冲刷出。

3. **持久化与 UI 彻底解耦。**
   - `sessionJsonl` 仅声明 `inject: ['sessions']` 并订阅会话事件，完全不需要引入模型服务、工具注册表或终端 UI。

---

## 05 动态 `SystemPrompt` 组装 · `05-system-prompt.ts`

**这一步看到什么**：即使 `style`（`order: 20`）比 `identity`（`order: 10`）先注册，`assemble()` 依然按 `identity(10) -> style(20) -> clock(30)` 排序；第二次组装时 `clock` 从 `step 1` 动态更新为 `step 2`；卸载 `style` 后，`style(20)` 自动消失。

**新增了什么**：`renderPrompt()`（`05-system-prompt.ts:35-40`）与 `SystemPrompt` 服务（`:42-75`）。

**核心知识点**

1. **System Prompt 是结构化数据，而不是写死的一整段字符串。**
   - 插件通过 `section()`（`:50-57`）贡献带 `order` 的片段，通过 `tools()`（`:59-66`）贡献工具 schema 提供函数。
   - `assemble()`（`:68-74`）按 `order` 排序、汇总所有工具，再经过 `'system-prompt/assemble'` waterfall 允许插件改写，最后由 `renderPrompt()` 渲染为文本。

2. **惰性函数让每一步都拿到最新状态。**
   - `text: string | (() => string)`（`:18`）与 `provider: () => ToolSchema[]`（`:59`）每次组装都会现场求值，动态步数或后注册的工具无需手动失效缓存就能立刻生效。

3. **片段与工具提供方通过 `effect` 自动退场。**
   - `style` 插件一旦 `dispose()`，它贡献的 section 自动从 `SystemPrompt` 移除，零残留。

---

## 06 `ToolRegistry` 与执行权限闸门 · `06-tools.ts`

**这一步看到什么**：`systemPrompt.assemble()` 自动看到 `['echo', 'flaky']`；五次调用完整覆盖正常执行（`ECHO: HI`）、未知工具（`isError=true`）、工具抛异常（`disk on fire` 转为 `isError=true`）、权限插件否决（`denied by guard`）以及卸载 `echo-tool` 后工具与 schema 同步消失。

**新增了什么**：`ToolRegistry`（`06-tools.ts:42-83`）与 `echoTool`（`:89-103`）。

**核心知识点**

1. **class 插件用 `static inject` 声明服务依赖。**
   - `static inject = ['systemPrompt']`（`:44`）保证 `SystemPrompt` 就绪后才运行构造函数，安全注册惰性工具提供方 `ctx.systemPrompt.tools(() => this.schemas())`（`:51`）。
   - `schemas()`（`:64-67`）用剩余解构剔除 `execute`，只把 JSON Schema 元数据暴露给模型。

2. **工具错误也是数据，绝不炸毁主循环。**
   - 在 `execute()`（`:69-82`）中，未知工具与执行抛错都会被包装为 `{ isError: true, content: [...] }` 返回，让模型看到报错信息并在下一步自行修正。

3. **权限闸门只是 `'tools/execute'` 上的一个 waterfall 监听者。**
   - `guard` 插件（`:129-135`）发现参数包含敏感词 `password` 时直接返回 `denied by guard` 而不调用 `next()`，实现零侵入短路拦截。

---

## 07 单步执行（`runStep`） · `07-loop-one-step.ts`

**这一步看到什么**：输入 `"hello"` 时，单步记录 65 个 chunk、`assistant/message` 与 `usage`，返回 `{"hadToolCalls":false}`；输入 `"echo hi"` 时，单步记录 32 个 chunk 及 `tool/call`、`tool/result`，返回 `{"hadToolCalls":true}`——此时最后一条推导消息是 `user [tool-result]`，模型尚未看到它。

**新增了什么**：`Agent` / `AgentOptions`（`07-loop-one-step.ts:21-31`）与 `runStep()`（`:42-87`）。

**核心知识点**

1. **每一步都从实时服务现场拼装 LLM 请求。**
   - `runStep()` 读取 `ctx.systemPrompt.assemble()` 与 `session.deriveMessages()`，并经过 `'agent/request'` waterfall（`:56`），让中间件插件按需审计或改写发往模型的请求。

2. **一次流式拉取同时喂给三个下游。**
   - 在 `for await (const chunk of ctx.llm.stream(request))`（`:60-64`）里，每个分片同时写入只追加会话日志、广播 `'agent/stream-chunk'` 驱动实时界面，并送入 `BlockAssembler` 组装完整消息。

3. **坏 JSON 工具参数不会炸毁主循环。**
   - `JSON.parse(call.arguments)` 失败时（`:75-81`），`runStep()` 把原始字符串照样交给 `ctx.tools.execute()`，由工具层返回可恢复的 `isError` 结果供模型下一步自愈。

---

## 08 多步轮次循环（`runTurn`） · `08-loop-tool-calls.ts`

**这一步看到什么**：`"hello"` 只跑 1 步结束；`"echo hi"` 自动跑 2 步——第 `2.2` 步收到的 5 条推导消息末尾正好包含 `assistant[text,tool-call]` 与 `user[tool-result]`，两轮结束后均触发 `[parallel] session/flush main-session`，日志共 146 条事件（含 126 条 chunk）。

**新增了什么**：`TurnEndReason`、`QueuedMessage`（`08-loop-tool-calls.ts:19-25`）与 `runTurn()`（`:34-62`）。

**核心知识点**

1. **一个 turn 用 `while` 循环反复执行 `runStep()`，直到模型不再调工具。**
   - `while (true)`（`:47-55`）逐次递增 `step`，广播 `'agent/step-start'` / `'agent/step-end'`，一旦 `hadToolCalls` 为 `false` 立即跳出（`:54`）。

2. **每轮结束只过一次持久化检查点。**
   - 写入 `'turn/end'` 后，`runTurn()` 调用 `await ctx.parallel('session/flush', session)`（`:61`），确保所有持久化插件（如 `sessionJsonl`）落盘完毕再结束本轮。

---

## 09 消息收件箱 `Inbox` 与常驻循环 `runLoop` · `09-inbox.ts`

**这一步看到什么**：同步连发两条 `send()` 自动合并进同一个 turn（`trigger=["hello","echo hi"]`）；第 2 轮运行 10 ms 后到达的消息在收件箱排队并直接无缝接续第 3 轮，中途不切回 `idle`；卸载 `AgentLoop` 后状态变为 `disposed`、`agent.done` 结束、注册表清空。

**新增了什么**：`Inbox`（`09-inbox.ts:35-60`）、`LoopAgent`（`:64-99`）、`runLoop()`（`:101-118`）、`AgentRegistry`（`:122-144`）与 `AgentLoop`（`:152-171`）。

**核心知识点**

1. **`Inbox` 用 FIFO 队列加 `Promise.withResolvers()` 实现零轮询唤醒。**
   - 队列为空时，`waitForQueued(cancel)`（`:53-59`）让异步循环挂起休眠；无论是 `enqueue()`（`:45`）还是卸载触发的 `disposed` Promise 都能瞬间唤醒它。

2. **消息合并与背靠背连续 turn 自然涌现。**
   - 同一微任务内连续入队的消息会在 `drainQueued()` 时一并取出合成单轮；执行期间到达的新消息留待下一轮消费，因此 `runLoop()` 跳过 `setStatus('idle')` 直接开启下一轮。

3. **生成器 `effect` 按 LIFO 倒序完成优雅退场。**
   - 在 `AgentLoop.create()`（`:165-168`）中先 `yield ctx.agents.register(agent)` 再 `yield agent.start()`，卸载时就会先停循环（resolve `disposed` 唤醒并退出 `runLoop`），再从 `AgentRegistry` 移除登记。

---

## 10 终端聊天 UI 插件（`stdioChat`） · `10-stdio-chat.ts`

**这一步看到什么**：往标准输入喂入 `hello` 与 `echo hi`，终端流式打印两轮回复（`[main turn 1]`、`[main turn 2]`）与 `[tool call]` / `[tool result]` 详情，并在 `stdin` 关闭后干净退出。

**新增了什么**：`stdioChat`（`10-stdio-chat.ts:22-59`）与 `installEchoAgent()`（`:64-75`）。

**核心知识点**

1. **界面层也只是一个普通插件，与循环内核零耦合。**
   - `stdioChat` 只声明 `inject: ['agents']`（`:24`），监听 `'agent/stream-chunk'` 逐字输出、监听 `'session/event'` 打印工具轨迹，并通过 `ctx.agents.get('main').send(...)` 投递用户输入。

2. **交互式 I/O 同样纳入 `ctx.effect()` 管理。**
   - 在 `ctx.effect()` 中创建 `readline.createInterface()`（`:45-57`），卸载 UI 插件时自动关闭 `stdin` 监听，避免句柄泄漏。

---

## 11 声明式装配（`cordis.yml`） · `11-cordis-yml/`

**这一步看到什么**：运行 `bash 11-cordis-yml/run.sh`，`start.ts` 在零业务 `import` 的前提下通过 `cordis.yml` 完整拉起全部 10 个插件，复现两轮终端对话并校验落盘的 146 行 `main-session.jsonl`。

**新增了什么**：`11-cordis-yml/start.ts`（`:16-28`）、`11-cordis-yml/cordis.yml` 与 3 个一行重导出入口（`agents.ts`、`mock-llm.ts`、`echo-tool.ts`）。

**核心知识点**

1. **`start.ts` 不含任何业务逻辑。**
   - 设置 `ctx.baseUrl`（`start.ts:20`）、挂载 `@cordisjs/plugin-loader`（`:22`）并用 `@cordisjs/plugin-include` 指向 `./cordis.yml`（`:23-28`），整棵 Agent 插件树完全由声明式配置文件驱动。

2. **加载器按「一个模块一个默认导出插件」装配。**
   - 因为 `@cordisjs/plugin-loader` 默认读取模块的 `default` 导出，同文件里的次级插件只需 1 行重导出垫片（`agents.ts`、`mock-llm.ts`、`echo-tool.ts`），`cordis.yml` 里的 `config` 会自动注入 `AgentLoop` 构造函数。
