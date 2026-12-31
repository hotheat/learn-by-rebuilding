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
