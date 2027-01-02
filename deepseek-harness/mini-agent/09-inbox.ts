// Lab 09 (Mini Agent: Inbox, resident runLoop, AgentRegistry & AgentLoop)
// A real agent is a long-lived async loop that sleeps on an Inbox; send() simply enqueues work.
//
// Background: Lab 08 called runTurn() manually. In a real runtime, an agent sleeps while idle,
//             wakes up when a message arrives, drains its Inbox into a turn, and checks whether
//             more messages arrived before returning to idle.
// Observe: 1) Two synchronous send() calls coalesce into 1 turn (both user/message events enter
//             the session together before step 1 runs).
//          2) A message arriving mid-turn waits in the Inbox and triggers the next turn directly
//             without transitioning through idle in between.
//          3) Disposing AgentLoop sets status='disposed', wakes waitForQueued() via the cancel
//             promise so runLoop exits cleanly, and removes the agent from AgentRegistry.
// Verify: Run `node --import tsx 09-inbox.ts` and compare with "Expected output" below.

import { Context, Service } from 'cordis'
import type { ContentBlock } from './01-llm-stream.ts'
import type { Session } from './03-session.ts'
import type { Agent, AgentOptions } from './07-loop-one-step.ts'
import { type QueuedMessage, runTurn } from './08-loop-tool-calls.ts'

export type AgentStatus = 'idle' | 'running' | 'disposed'

declare module 'cordis' {
  interface Context {
    agents: AgentRegistry
    agentLoop: AgentLoop
  }
  interface Events {
    'agent/status'(agent: LoopAgent, status: AgentStatus): void
  }
}

// ---- Inbox: FIFO queue + single wakeup callback ----

export class Inbox {
  private queued: QueuedMessage[] = []
  private wakeup: (() => void) | undefined

  get hasQueued() {
    return this.queued.length > 0
  }

  enqueue(message: QueuedMessage) {
    this.queued.push(message)
    this.wakeup?.()   // Wake up runLoop if it is currently sleeping on waitForQueued()
  }

  drainQueued(): QueuedMessage[] {
    return this.queued.splice(0)
  }

  // Resolves immediately if messages exist; otherwise parks until enqueue() or cancel resolves.
  waitForQueued(cancel: Promise<void>): Promise<void> {
    if (this.hasQueued) return Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    this.wakeup = resolve
    void cancel.then(resolve)
    return promise.finally(() => { if (this.wakeup === resolve) this.wakeup = undefined })
  }
}

// ---- LoopAgent: owns inbox + session; start() launches runLoop and returns its disposer ----

export class LoopAgent implements Agent {
  readonly inbox = new Inbox()
  done: Promise<void> = Promise.resolve()   // Resolves once runLoop exits
  private _status: AgentStatus = 'idle'
  private disposed = Promise.withResolvers<void>()

  constructor(
    private ctx: Context,
    public readonly id: string,
    public readonly options: AgentOptions,
    public readonly session: Session,
  ) {}

  get status() {
    return this._status
  }

  setStatus(status: AgentStatus) {
    if (this._status === status || this._status === 'disposed') return
    this._status = status
    this.ctx.emit('agent/status', this, status)
  }

  send(content: ContentBlock[]) {
    if (this._status === 'disposed') throw new Error(`agent "${this.id}" is disposed`)
    this.inbox.enqueue({ content, source: { kind: 'user' } })
  }

  start(): () => void {
    this.done = runLoop(this.ctx, this, this.disposed.promise)
    return () => {
      this.setStatus('disposed')
      this.disposed.resolve()   // Wake waitForQueued() so runLoop observes disposed and exits
    }
  }
}

async function runLoop(ctx: Context, agent: LoopAgent, disposed: Promise<void>) {
  let turn = 0
  const isDisposed = () => agent.status === 'disposed'
  while (!isDisposed()) {
    await agent.inbox.waitForQueued(disposed)
    if (isDisposed()) break
    agent.setStatus('running')
    turn += 1
    try {
      await runTurn(ctx, agent, turn, agent.inbox.drainQueued())
    } catch (error) {
      // A failing plugin ends only the current turn without crashing the resident loop.
      const message = error instanceof Error ? error.message : String(error)
      agent.session.append('turn/end', { turn, reason: { kind: 'error', message } })
    }
    if (!agent.inbox.hasQueued) agent.setStatus('idle')
  }
}

// ---- AgentRegistry: decouples UI plugins from AgentLoop ----

export class AgentRegistry extends Service {
  private store = new Map<string, LoopAgent>()

  constructor(ctx: Context) {
    super(ctx, 'agents')
  }

  register(agent: LoopAgent) {
    return this.ctx.effect(() => {
      if (this.store.has(agent.id)) throw new Error(`agent "${agent.id}" is already registered`)
      this.store.set(agent.id, agent)
      return () => { this.store.delete(agent.id) }
    }, 'agents.register()')
  }

  get(id: string) {
    return this.store.get(id)
  }

  list() {
    return [...this.store.values()]
  }
}

// ---- AgentLoop: creates configured agents and ties their lifecycle to its Fiber ----

export interface AgentLoopConfig {
  agents?: (AgentOptions & { id: string })[]
}

export class AgentLoop extends Service {
  static inject = ['agents', 'sessions', 'llm', 'tools', 'systemPrompt']

  constructor(ctx: Context, public config: AgentLoopConfig = {}) {
    super(ctx, 'agentLoop')
    for (const { id, ...options } of config.agents ?? []) this.create(id, options)
  }

  create(id: string, options: AgentOptions = {}): LoopAgent {
    const session = this.ctx.sessions.create(`${id}-session`)
    const agent = new LoopAgent(this.ctx, id, options, session)
    // Generator effect unwinds in LIFO order on dispose: stop loop first, then unregister agent.
    const { ctx } = this
    this.ctx.effect(function* () {
      yield ctx.agents.register(agent)
      yield agent.start()
    }, 'agentLoop.create()')
    return agent
  }
}

export default AgentLoop

// ---- Demo: observe coalescing, queued mid-turn delivery, and clean disposal ----

if (import.meta.main) {
  const { LlmService, mockLlm } = await import('./01-llm-stream.ts')
  const { SessionStore } = await import('./03-session.ts')
  const { SystemPrompt } = await import('./05-system-prompt.ts')
  const { ToolRegistry, echoTool } = await import('./06-tools.ts')
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  const root = new Context()
  for (const plugin of [LlmService, mockLlm, SessionStore, SystemPrompt, ToolRegistry, echoTool, AgentRegistry]) root.plugin(plugin)
  root.plugin({
    name: 'observer',
    apply(ctx: Context) {
      ctx.on('agent/status', (agent, status) => console.log(`   [status] ${agent.id} -> ${status}`))
      ctx.on('agent/turn-start', (agent, turn) => {
        const events = agent.session.events
        let i = events.length - 2
        while (events[i]?.type === 'user/message') i -= 1
        const texts = events.slice(i + 1, -1).flatMap(event =>
          event.type === 'user/message' ? event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []) : [])
        console.log(`   [turn ${turn} start] trigger=${JSON.stringify(texts)}`)
      })
      ctx.on('agent/turn-end', (_agent, turn) => console.log(`   [turn ${turn} end]`))
    },
  })
  const loopFiber = root.plugin(AgentLoop, {
    agents: [{ id: 'main', model: 'mock-echo', systemPrompt: 'You are echo-agent, a demo agent.' }],
  })
  await sleep(0)

  const turnEnded = (n: number) => new Promise<void>(resolve => {
    const dispose = root.on('agent/turn-end', (_agent, turn) => { if (turn === n) { dispose(); resolve() } })
  })
  const agent = root.agents.get('main')!
  console.log(`0) Registered agents=${JSON.stringify(root.agents.list().map(a => a.id))}, status=${agent.status}, session=${agent.session.id}`)

  console.log('1) Sync burst: send("hello"); send("echo hi")')
  agent.send([{ type: 'text', text: 'hello' }])
  agent.send([{ type: 'text', text: 'echo hi' }])
  await turnEnded(1)
  await sleep(0)

  console.log('2) Mid-turn arrival: send("a"), then 10ms later send("b")')
  agent.send([{ type: 'text', text: 'a' }])
  await sleep(10)
  agent.send([{ type: 'text', text: 'b' }])
  await turnEnded(3)
  await sleep(0)

  console.log('3) Dispose AgentLoop plugin')
  await loopFiber.dispose()
  await agent.done
  console.log(`   agent.done resolved; status=${agent.status}; registry=${JSON.stringify(root.agents.list().map(a => a.id))}`)
}

/* Expected output (2027-01-02, node v26.8.2, cordis 4.0.0-rc.6):
0) Registered agents=["main"], status=idle, session=main-session
1) Sync burst: send("hello"); send("echo hi")
   [status] main -> running
   [turn 1 start] trigger=["hello","echo hi"]
   [turn 1 end]
   [status] main -> idle
2) Mid-turn arrival: send("a"), then 10ms later send("b")
   [status] main -> running
   [turn 2 start] trigger=["a"]
   [turn 2 end]
   [turn 3 start] trigger=["b"]
   [turn 3 end]
   [status] main -> idle
3) Dispose AgentLoop plugin
   [status] main -> disposed
   agent.done resolved; status=disposed; registry=[]
*/
