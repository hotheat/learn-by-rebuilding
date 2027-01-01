// Lab 06 (Mini Agent: ToolRegistry & execution guardrails)
// A tool = schema + execute; every invocation passes through the 'tools/execute' waterfall.
//
// Background: Models only see tool schemas; ToolRegistry executes the actual functions and injects
//             into SystemPrompt so newly registered tools automatically appear in prompt assembly.
// Observe: 1) Registering echo automatically exposes its schema in systemPrompt.assemble().
//          2) Unknown tools and thrown errors never crash the caller; they return isError: true data.
//          3) A guard plugin on 'tools/execute' can veto dangerous calls by skipping next().
//          4) Disposing echo-tool automatically removes both its schema and execution handler.
// Verify: Run `node --import tsx 06-tools.ts` and compare with "Expected output" below.

import { Context, Service } from 'cordis'
import type { ContentBlock, ToolSchema } from './01-llm-stream.ts'
import { SystemPrompt } from './05-system-prompt.ts'

export interface ToolDefinition extends ToolSchema {
  execute(args: unknown, exec: ToolExecution): Promise<ContentBlock[]>
}

export interface ToolExecution {
  callId: string
  name: string
  arguments: unknown              // Already JSON.parsed by the loop; tools validate their own shape
  agent?: { readonly id: string } // Populated by the agent loop
}

export interface ToolExecutionResult {
  callId: string
  content: ContentBlock[]
  isError: boolean
}

declare module 'cordis' {
  interface Context {
    tools: ToolRegistry
  }
  interface Events {
    'tools/execute'(exec: ToolExecution, next: () => Promise<ToolExecutionResult>): Promise<ToolExecutionResult>
  }
}

export class ToolRegistry extends Service {
  // Class plugins declare service dependencies via static inject: waits until systemPrompt is ready.
  static inject = ['systemPrompt']

  private store = new Map<string, ToolDefinition>()

  constructor(ctx: Context) {
    super(ctx, 'tools')
    // Register a lazy provider so tools added later show up automatically on next assemble().
    ctx.systemPrompt.tools(() => this.schemas())
  }

  register(definition: ToolDefinition) {
    return this.ctx.effect(() => {
      if (this.store.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered`)
      this.store.set(definition.name, definition)
      return () => {
        this.store.delete(definition.name)
      }
    }, 'tools.register()')
  }

  schemas(): ToolSchema[] {
    // Strip `execute` via rest destructuring so only name/description/parameters go to the model.
    return [...this.store.values()].map(({ execute: _execute, ...schema }) => schema)
  }

  execute(exec: ToolExecution): Promise<ToolExecutionResult> {
    return this.ctx.waterfall('tools/execute', exec, async () => {
      const tool = this.store.get(exec.name)
      if (!tool) {
        return { callId: exec.callId, content: [{ type: 'text', text: `Error: unknown tool "${exec.name}"` }], isError: true }
      }
      try {
        return { callId: exec.callId, content: await tool.execute(exec.arguments, exec), isError: false }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { callId: exec.callId, content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
      }
    })
  }
}

export default ToolRegistry

// ---- Reusable echo tool plugin ----

export const echoTool = {
  name: 'echo-tool',
  inject: ['tools'],
  apply(ctx: Context) {
    ctx.tools.register({
      name: 'echo',
      description: 'Echo the given text back, uppercased.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      async execute(args) {
        const { text } = args as { text: string }
        return [{ type: 'text', text: `ECHO: ${text.toUpperCase()}` }]
      },
    })
  },
}

// ---- Demo ----

if (import.meta.main) {
  const root = new Context()
  root.plugin(SystemPrompt)
  root.plugin(ToolRegistry)
  const echoFiber = root.plugin(echoTool)
  root.plugin({
    name: 'flaky-tool',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register({
        name: 'flaky',
        description: 'Always fails.',
        parameters: { type: 'object' },
        async execute() {
          throw new Error('disk on fire')
        },
      })
    },
  })
  root.plugin({
    name: 'guard',
    apply(ctx: Context) {
      ctx.on('tools/execute', async (exec, next) => {
        if (JSON.stringify(exec.arguments).includes('password')) {
          console.log(`   [guard] vetoed ${exec.name} (skipping next())`)
          return { callId: exec.callId, content: [{ type: 'text', text: 'denied by guard' }], isError: true }
        }
        return next()
      })
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))

  const call = async (label: string, name: string, args: unknown) => {
    const result = await root.tools.execute({ callId: 'call-1', name, arguments: args })
    console.log(`${label}\n   -> isError=${result.isError} ${JSON.stringify(result.content)}`)
  }
  const toolNames = async () => (await root.systemPrompt.assemble()).tools.map(tool => tool.name)

  console.log('1) Tools visible to systemPrompt:', await toolNames())
  console.log('   echo schema:', JSON.stringify(root.tools.schemas()[0]))
  await call('2) echo({"text":"hi"})', 'echo', { text: 'hi' })
  await call('3) Unknown tool nope', 'nope', {})
  await call('4) Tool throws error', 'flaky', {})
  await call('5) echo({"text":"my password"})', 'echo', { text: 'my password' })
  await echoFiber.dispose()
  console.log('6) After disposing echo-tool:', await toolNames())
  await call('   Call echo again', 'echo', { text: 'hi' })
}

/* Expected output (2027-01-01, node v26.8.2, cordis 4.0.0-rc.6):
1) Tools visible to systemPrompt: [ 'echo', 'flaky' ]
   echo schema: {"name":"echo","description":"Echo the given text back, uppercased.","parameters":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}}
2) echo({"text":"hi"})
   -> isError=false [{"type":"text","text":"ECHO: HI"}]
3) Unknown tool nope
   -> isError=true [{"type":"text","text":"Error: unknown tool \"nope\""}]
4) Tool throws error
   -> isError=true [{"type":"text","text":"Error: disk on fire"}]
   [guard] vetoed echo (skipping next())
5) echo({"text":"my password"})
   -> isError=true [{"type":"text","text":"denied by guard"}]
6) After disposing echo-tool: [ 'flaky' ]
   Call echo again
   -> isError=true [{"type":"text","text":"Error: unknown tool \"echo\""}]
*/
