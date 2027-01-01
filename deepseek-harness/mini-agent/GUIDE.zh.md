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
