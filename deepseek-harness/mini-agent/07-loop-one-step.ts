// Lab 07 (Mini Agent: single-step execution — runStep)
// Wire the four kernel services together for one LLM round-trip: assemble -> stream -> log -> tools.
//
// Background: Labs 01-06 demonstrated each service in isolation. The smallest unit of an agent loop
//             is one step: query the model once and execute any tool calls it requested.
// Observe: 1) Every model request is assembled fresh: messages from session.deriveMessages(),
//             prompt & tools from systemPrompt.assemble(), intercepted via 'agent/request'.
//          2) One step logs events in order: assistant/chunk x N -> assistant/message -> usage ->
//             (tool/call -> tool/result).
//          3) After "echo hi", hadToolCalls is true and the last derived message is a user-role
//             tool-result — the model has not seen it yet; Lab 08 adds the multi-step turn loop.
// Verify: Run `node --import tsx 07-loop-one-step.ts` and compare with "Expected output" below.

import { Context } from 'cordis'
import type { GenerateOptions, StreamChunk } from './01-llm-stream.ts'
import { BlockAssembler } from './02-assembler.ts'
import type { Session } from './03-session.ts'
import { renderPrompt } from './05-system-prompt.ts'
import type {} from './06-tools.ts'   // Pulls ctx.tools module augmentation into scope

export interface AgentOptions {
  model?: string
  systemPrompt?: string   // Appended after assembled plugin sections
}

// Minimum agent shape required by runStep; LoopAgent in Lab 09 adds send() and status.
export interface Agent {
  readonly id: string
  readonly options: AgentOptions
  readonly session: Session
}

declare module 'cordis' {
  interface Events {
    'agent/step-start'(agent: Agent, turn: number, step: number): void
    'agent/step-end'(agent: Agent, turn: number, step: number): void
    'agent/stream-chunk'(agent: Agent, turn: number, step: number, chunk: StreamChunk): void
    'agent/request'(agent: Agent, turn: number, step: number, options: GenerateOptions, next: () => Promise<GenerateOptions>): Promise<GenerateOptions>
  }
}

export async function runStep(ctx: Context, agent: Agent, turn: number, step: number): Promise<{ hadToolCalls: boolean }> {
  const { session, options } = agent

  // 1. Assemble fresh request from SystemPrompt sections + Session history.
  const assembly = await ctx.systemPrompt.assemble()
  const system = [renderPrompt(assembly), options.systemPrompt ?? '']
    .filter(text => text.length > 0)
    .join('\n\n')
  let request: GenerateOptions = {
    model: options.model ?? '',
    messages: session.deriveMessages(),
    ...system ? { system } : {},
    ...assembly.tools.length > 0 ? { tools: assembly.tools } : {},
  }
  request = await ctx.waterfall('agent/request', agent, turn, step, request, () => Promise.resolve(request))

  // 2. Stream LLM chunks: record in session log, broadcast to UI, and feed BlockAssembler.
  const assembler = new BlockAssembler()
  for await (const chunk of ctx.llm.stream(request)) {
    session.append('assistant/chunk', { turn, step, chunk })
    ctx.emit('agent/stream-chunk', agent, turn, step, chunk)
    assembler.push(chunk)
  }

  // 3. Persist the assembled assistant message (visible to the next deriveMessages()).
  const message = assembler.message()
  session.append('assistant/message', { turn, step, content: message.content })
  if (assembler.usage) session.append('usage', { turn, step, usage: assembler.usage })

  // 4. Execute requested tools sequentially; results enter the log for the next step.
  const toolCalls = message.content.filter(block => block.type === 'tool-call')
  for (const call of toolCalls) {
    session.append('tool/call', { turn, step, callId: call.id, name: call.name, arguments: call.arguments })
    let parsedArguments: unknown
    try {
      parsedArguments = call.arguments ? JSON.parse(call.arguments) : {}
    } catch {
      // Forward malformed JSON as a raw string so the tool returns a recoverable isError result.
      parsedArguments = call.arguments
    }
    const result = await ctx.tools.execute({ callId: call.id, name: call.name, arguments: parsedArguments, agent })
    session.append('tool/result', { turn, step, callId: result.callId, content: result.content, isError: result.isError })
  }

  return { hadToolCalls: toolCalls.length > 0 }
}

// ---- Demo: run one step for a plain reply and one step that triggers a tool call ----

if (import.meta.main) {
  const { LlmService, mockLlm } = await import('./01-llm-stream.ts')
  const { SessionStore } = await import('./03-session.ts')
  const { SystemPrompt } = await import('./05-system-prompt.ts')
  const { ToolRegistry, echoTool } = await import('./06-tools.ts')

  const root = new Context()
  for (const plugin of [LlmService, mockLlm, SessionStore, SystemPrompt, ToolRegistry, echoTool]) root.plugin(plugin)

  let chunks = 0
  const flushChunks = () => { if (chunks) console.log(`     log: assistant/chunk x ${chunks}`); chunks = 0 }
  root.plugin({
    name: 'observer',
    apply(ctx: Context) {
      ctx.on('agent/request', async (_agent, turn, step, options, next) => {
        console.log(`   [request] turn ${turn} step ${step}: model=${options.model} tools=${JSON.stringify(options.tools?.map(tool => tool.name))}`)
        console.log(`             system=${JSON.stringify(options.system)}`)
        for (const message of options.messages) {
          const blocks = message.content.map(block => block.type === 'text' ? JSON.stringify(block.text) : block.type)
          console.log(`             ${message.role}: ${blocks.join(', ')}`)
        }
        return next()
      })
      ctx.on('session/event', (_session, event) => {
        if (event.type === 'assistant/chunk') { chunks += 1; return }
        flushChunks()
        console.log(`     log: ${event.type}`)
      })
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))

  const agent: Agent = {
    id: 'main',
    options: { model: 'mock-echo', systemPrompt: 'You are echo-agent, a demo agent.' },
    session: root.sessions.create('main-session'),
  }
  const user = { kind: 'user' } as const

  for (const [turn, text] of [[1, 'hello'], [2, 'echo hi']] as const) {
    console.log(`${turn}) User says ${JSON.stringify(text)} — running 1 step:`)
    agent.session.append('user/message', { content: [{ type: 'text', text }], source: user })
    const outcome = await runStep(root, agent, turn, 1)
    flushChunks()
    console.log(`   -> ${JSON.stringify(outcome)}`)
  }
  const last = agent.session.deriveMessages().at(-1)
  console.log(`3) Last derived message is ${last?.role} [${last?.content.map(block => block.type)}] — model has not replied yet`)
}

/* Expected output (2027-01-02, node v26.8.2, cordis 4.0.0-rc.6):
1) User says "hello" — running 1 step:
     log: user/message
   [request] turn 1 step 1: model=mock-echo tools=["echo"]
             system="You are echo-agent, a demo agent."
             user: "hello"
     log: assistant/chunk x 65
     log: assistant/message
     log: usage
   -> {"hadToolCalls":false}
2) User says "echo hi" — running 1 step:
     log: user/message
   [request] turn 2 step 1: model=mock-echo tools=["echo"]
             system="You are echo-agent, a demo agent."
             user: "hello"
             assistant: "You said: \"hello\". Try \"echo <something>\" to see a tool call."
             user: "echo hi"
     log: assistant/chunk x 32
     log: assistant/message
     log: usage
     log: tool/call
     log: tool/result
   -> {"hadToolCalls":true}
3) Last derived message is user [tool-result] — model has not replied yet
*/
