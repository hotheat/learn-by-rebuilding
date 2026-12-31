// Lab 01 (Mini Agent: LlmService and stream protocol)
// A model call is a lazy async generator that yields StreamChunk items one by one.
//
// Background: LlmService never calls a model API directly; it is an adapter registry plus a
//             waterfall hook ('llm/stream'). A mock or real provider plugs in as an LlmAdapter.
// Observe: 1) Calling llm.stream() returns immediately; the adapter does not start until `for await` pulls.
//          2) The `echo hi` stream emits text block (index 0) -> tool-call block (index 1) -> usage -> finish.
//          3) Intercepting 'llm/stream' means wrapping next() in another async generator to observe chunks.
// Verify: Run `node --import tsx 01-llm-stream.ts` and compare with "Expected output" below.

import { Context, Service } from 'cordis'

// ---- Message and stream vocabulary ----

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; id: string; name: string; arguments: string } // Raw JSON string from the model
  | { type: 'tool-result'; toolCallId: string; content: ContentBlock[]; isError?: boolean }

export interface Message {
  role: 'user' | 'assistant'
  content: ContentBlock[]
}

export interface ToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown> // JSON Schema
}

export interface GenerateOptions {
  model: string
  messages: Message[]
  system?: string
  tools?: ToolSchema[]
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
}

// `index` ties each delta to its block; `block-end` carries the finalized block when available.
export type StreamChunk =
  | { type: 'block-start'; index: number; blockType: ContentBlock['type'] }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'tool-call-delta'; index: number; id: string; name?: string; argumentsDelta: string }
  | { type: 'block-end'; index: number; block: ContentBlock }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: { kind: 'stop' | 'tool-calls' } }

declare module 'cordis' {
  interface Context {
    llm: LlmService
  }
  interface Events {
    'llm/stream'(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>
  }
}

// ---- Service: adapter registry + interceptable stream() ----

export abstract class LlmAdapter {
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}

export class LlmService extends Service {
  private adapters = new Map<string, LlmAdapter>()

  constructor(ctx: Context) {
    super(ctx, 'llm')
  }

  // Record cleanup on the caller's fiber so disposing a provider unregisters its models automatically.
  registerAdapter(models: string[], adapter: LlmAdapter) {
    return this.ctx.effect(() => {
      for (const model of models) this.adapters.set(model, adapter)
      return () => {
        for (const model of models) this.adapters.delete(model)
      }
    }, 'llm.registerAdapter()')
  }

  // Inner core looks up the adapter; outer waterfall listeners can add retries, caching, or logging.
  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.ctx.waterfall('llm/stream', options, () => {
      const adapter = this.adapters.get(options.model)
      if (!adapter) throw new Error(`no adapter registered for model "${options.model}"`)
      return adapter.stream(options)
    })
  }
}

export default LlmService

// ---- Deterministic mock model adapter ----

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

class MockEchoAdapter extends LlmAdapter {
  // An `async *` generator is lazy: the body does not run until the first `for await` pull,
  // and each `yield` pauses until the consumer asks for the next chunk.
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (import.meta.main) console.log('   [mock] start generating')
    const lastUserText = [...options.messages].reverse()
      .filter(message => message.role === 'user')
      .flatMap(message => message.content)
      .flatMap(block => block.type === 'text' ? [block.text] : [])
      .find(text => !text.startsWith('<')) ?? ''
    const hasToolResult = options.messages.at(-1)?.content.some(block => block.type === 'tool-result')

    if (lastUserText.startsWith('echo ') && !hasToolResult) {
      const args = JSON.stringify({ text: lastUserText.slice(5) })
      const text = 'Let me echo that for you.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      for (const char of text) {
        yield { type: 'text-delta', index: 0, text: char }
        await sleep(2)
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 1, id: 'call-echo', name: 'echo', argumentsDelta: args }
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-echo', name: 'echo', arguments: args } }
      yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 10 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }

    const reply = hasToolResult
      ? 'The echo tool has spoken.'
      : `You said: "${lastUserText}". Try "echo <something>" to see a tool call.`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    for (const char of reply) {
      yield { type: 'text-delta', index: 0, text: char }
      await sleep(2)
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield { type: 'usage', usage: { inputTokens: 20, outputTokens: reply.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const mockLlm = {
  name: 'mock-llm',
  inject: ['llm'],
  apply(ctx: Context) {
    ctx.llm.registerAdapter(['mock-echo'], new MockEchoAdapter())
  },
}

// ---- Demo: runs only when executed directly; skipped when imported by later labs ----

if (import.meta.main) {
  const root = new Context()
  root.plugin(LlmService)
  root.plugin(mockLlm)
  root.plugin({
    name: 'chunk-counter',
    apply(ctx: Context) {
      ctx.on('llm/stream', (_options, next) => {
        // next() returns a not-yet-started stream; wrap it in an async generator to count chunks.
        async function * counted() {
          let count = 0
          for await (const chunk of next()) {
            count += 1
            yield chunk
          }
          console.log(`   [chunk-counter] stream ended, forwarded ${count} chunks`)
        }
        return counted()
      })
    },
  })
  await sleep(0)

  const stream = root.llm.stream({
    model: 'mock-echo',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'echo hi' }] }],
  })
  console.log('1) llm.stream() returned (notice [mock] has not logged yet)')
  console.log('2) Start pulling with for await:')
  let text = ''
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') {
      text += chunk.text
      continue
    }
    if (text) {
      console.log(`   text-delta x ${text.length}  ${JSON.stringify(text)}`)
      text = ''
    }
    console.log('  ', JSON.stringify(chunk))
  }
}

/* Expected output (2026-12-31, node v26.8.2, cordis 4.0.0-rc.6):
1) llm.stream() returned (notice [mock] has not logged yet)
2) Start pulling with for await:
   [mock] start generating
   {"type":"block-start","index":0,"blockType":"text"}
   text-delta x 25  "Let me echo that for you."
   {"type":"block-end","index":0,"block":{"type":"text","text":"Let me echo that for you."}}
   {"type":"block-start","index":1,"blockType":"tool-call"}
   {"type":"tool-call-delta","index":1,"id":"call-echo","name":"echo","argumentsDelta":"{\"text\":\"hi\"}"}
   {"type":"block-end","index":1,"block":{"type":"tool-call","id":"call-echo","name":"echo","arguments":"{\"text\":\"hi\"}"}}
   {"type":"usage","usage":{"inputTokens":20,"outputTokens":10}}
   {"type":"finish","reason":{"kind":"tool-calls"}}
   [chunk-counter] stream ended, forwarded 32 chunks
*/
