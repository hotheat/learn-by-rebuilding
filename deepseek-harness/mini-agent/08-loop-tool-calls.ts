// Lab 08 (Mini Agent: multi-step turn loop — runTurn)
// One user input = one turn: keep running steps in a while loop as long as tools were called.
//
// Background: At the end of Lab 07, echo executed and wrote its tool/result to the session log,
//             but the model never saw it. runTurn wraps runStep in a while loop that stops only
//             when hadToolCalls is false, then flushes the session at the turn checkpoint.
// Observe: 1) "hello" finishes in 1 step; "echo hi" takes 2 steps where step 2.2 receives both
//             assistant[text,tool-call] and user[tool-result] in its derived message list.
//          2) Event order: user/message -> turn/start -> [step/start ... step/end] x N ->
//             turn/end -> parallel('session/flush').
//          3) Two turns total 146 session events (including 126 assistant/chunk events).
// Verify: Run `node --import tsx 08-loop-tool-calls.ts` and compare with "Expected output" below.

import { Context } from 'cordis'
import type { ContentBlock } from './01-llm-stream.ts'
import type { SessionEventMap } from './03-session.ts'
import { type Agent, runStep } from './07-loop-one-step.ts'

export type TurnEndReason = SessionEventMap['turn/end']['reason']

// Pending user message waiting in the inbox (used by Lab 09).
export interface QueuedMessage {
  content: ContentBlock[]
  source: { kind: 'user' }
}

declare module 'cordis' {
  interface Events {
    'agent/turn-start'(agent: Agent, turn: number): void
    'agent/turn-end'(agent: Agent, turn: number, reason: TurnEndReason): void
  }
}

export async function runTurn(ctx: Context, agent: Agent, turn: number, queued: QueuedMessage[]): Promise<void> {
  const { session } = agent
  const first = queued[0]
  if (!first) throw new Error('runTurn needs at least one queued message')

  // Append all coalesced messages that triggered this turn before starting step 1.
  for (const message of queued) {
    session.append('user/message', { content: message.content, source: message.source })
  }
  session.append('turn/start', { turn, trigger: { kind: 'message', source: first.source } })
  ctx.emit('agent/turn-start', agent, turn)

  let step = 0
  while (true) {
    step += 1
    ctx.emit('agent/step-start', agent, turn, step)
    session.append('step/start', { turn, step })
    const { hadToolCalls } = await runStep(ctx, agent, turn, step)
    session.append('step/end', { turn, step })
    ctx.emit('agent/step-end', agent, turn, step)
    if (!hadToolCalls) break
  }

  const reason: TurnEndReason = { kind: 'completed' }
  session.append('turn/end', { turn, reason })
  ctx.emit('agent/turn-end', agent, turn, reason)
  // Durability checkpoint: await all persistence plugins (e.g. sessionJsonl) before going idle.
  await ctx.parallel('session/flush', session)
}

// ---- Demo: watch 1-step vs 2-step turns and the final 146-event summary ----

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
      ctx.on('agent/turn-start', (_agent, turn) => console.log(`   [emit] agent/turn-start ${turn}`))
      ctx.on('agent/step-start', (_agent, turn, step) => console.log(`   [emit] agent/step-start ${turn}.${step}`))
      ctx.on('agent/step-end', (_agent, turn, step) => console.log(`   [emit] agent/step-end ${turn}.${step}`))
      ctx.on('agent/turn-end', (_agent, turn, reason) => console.log(`   [emit] agent/turn-end ${turn} ${JSON.stringify(reason)}`))
      ctx.on('session/flush', (session) => { flushChunks(); console.log(`   [parallel] session/flush ${session.id}`) })
      ctx.on('agent/request', async (_agent, turn, step, options, next) => {
        flushChunks()
        const tail = options.messages.slice(-2).map(message => `${message.role}[${message.content.map(block => block.type)}]`)
        console.log(`   [request] ${turn}.${step} total=${options.messages.length}, tail=${tail.join(' ')}`)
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
  for (const [turn, text] of [[1, 'hello'], [2, 'echo hi']] as const) {
    console.log(`${turn}) runTurn(${JSON.stringify(text)})`)
    await runTurn(root, agent, turn, [{ content: [{ type: 'text', text }], source: { kind: 'user' } }])
  }

  const count: Record<string, number> = {}
  for (const event of agent.session.events) count[event.type] = (count[event.type] ?? 0) + 1
  console.log(`3) Total logged events = ${agent.session.events.length}:`, count)
}

/* Expected output (2027-01-02, node v26.8.2, cordis 4.0.0-rc.6):
1) runTurn("hello")
     log: user/message
     log: turn/start
   [emit] agent/turn-start 1
   [emit] agent/step-start 1.1
     log: step/start
   [request] 1.1 total=1, tail=user[text]
     log: assistant/chunk x 65
     log: assistant/message
     log: usage
     log: step/end
   [emit] agent/step-end 1.1
     log: turn/end
   [emit] agent/turn-end 1 {"kind":"completed"}
   [parallel] session/flush main-session
2) runTurn("echo hi")
     log: user/message
     log: turn/start
   [emit] agent/turn-start 2
   [emit] agent/step-start 2.1
     log: step/start
   [request] 2.1 total=3, tail=assistant[text] user[text]
     log: assistant/chunk x 32
     log: assistant/message
     log: usage
     log: tool/call
     log: tool/result
     log: step/end
   [emit] agent/step-end 2.1
   [emit] agent/step-start 2.2
     log: step/start
   [request] 2.2 total=5, tail=assistant[text,tool-call] user[tool-result]
     log: assistant/chunk x 29
     log: assistant/message
     log: usage
     log: step/end
   [emit] agent/step-end 2.2
     log: turn/end
   [emit] agent/turn-end 2 {"kind":"completed"}
   [parallel] session/flush main-session
3) Total logged events = 146: {
  'user/message': 2,
  'turn/start': 2,
  'step/start': 3,
  'assistant/chunk': 126,
  'assistant/message': 3,
  usage: 3,
  'step/end': 3,
  'turn/end': 2,
  'tool/call': 1,
  'tool/result': 1
}
*/
