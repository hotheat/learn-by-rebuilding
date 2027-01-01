// Lab 03 (Mini Agent: event-sourced Session)
// A session is an append-only event log; message history sent to the LLM is derived on demand.
//
// Background: Real agent logs contain far more events (chunks, turns, steps, usage, tool calls)
//             than messages sent to the model. Keeping the log as the single source of truth lets
//             UI streaming, replay, debugging, and persistence all subscribe to one event stream.
// Observe: 1) Every append() synchronously emits 'session/event', so observer logs interleave with append.
//          2) 13 session events derive 4 LLM messages: 'tool/result' becomes a role="user" message.
//          3) 'assistant/chunk', 'turn/*', 'step/*', and 'tool/call' stay in trace history only.
// Verify: Run `node --import tsx 03-session.ts` and compare with "Expected output" below.

import { Context, Service } from 'cordis'
import type { ContentBlock, Message, StreamChunk, TokenUsage } from './01-llm-stream.ts'

// ---- Event vocabulary: event type -> data payload shape ----

type Source = { kind: 'user' }

export interface SessionEventMap {
  'user/message': { content: ContentBlock[]; source: Source }
  'turn/start': { turn: number; trigger: { kind: 'message'; source: Source } }
  'turn/end': { turn: number; reason: { kind: 'completed' } | { kind: 'error'; message: string } }
  'step/start': { turn: number; step: number }
  'step/end': { turn: number; step: number }
  'assistant/chunk': { turn: number; step: number; chunk: StreamChunk }
  'assistant/message': { turn: number; step: number; content: ContentBlock[] }
  'usage': { turn: number; step: number; usage: TokenUsage }
  'tool/call': { turn: number; step: number; callId: string; name: string; arguments: string }
  'tool/result': { turn: number; step: number; callId: string; content: ContentBlock[]; isError: boolean }
}

// Mapped type producing a discriminated union: switching on `event.type` narrows `event.data`.
export type SessionEvent<T extends keyof SessionEventMap = keyof SessionEventMap> = {
  [K in keyof SessionEventMap]: { type: K; seq: number; time: number; data: SessionEventMap[K] }
}[T]

declare module 'cordis' {
  interface Context {
    sessions: SessionStore
  }
  interface Events {
    'session/event'(session: Session, event: SessionEvent): void // Hot path: emitted synchronously on every append
    'session/flush'(session: Session): Promise<void> | void      // Checkpoint: awaited via parallel() at turn end
  }
}

export class Session {
  private log: SessionEvent[] = []
  onAppend: ((event: SessionEvent) => void) | undefined

  constructor(public readonly id: string) {}

  get events(): readonly SessionEvent[] {
    return this.log
  }

  append<T extends keyof SessionEventMap>(type: T, data: SessionEventMap[T]) {
    const event = { type, seq: this.log.length, time: Date.now(), data } as SessionEvent<T>
    this.log.push(event)
    this.onAppend?.(event)
    return event
  }

  // Only message-producing events contribute to model history; the rest remain trace/replay events.
  deriveMessages(): Message[] {
    const messages: Message[] = []
    for (const event of this.log) {
      switch (event.type) {
        case 'user/message':
          messages.push({ role: 'user', content: event.data.content })
          break
        case 'assistant/message':
          messages.push({ role: 'assistant', content: event.data.content })
          break
        case 'tool/result': {
          const { callId, content, isError } = event.data
          messages.push({ role: 'user', content: [{ type: 'tool-result', toolCallId: callId, content, isError }] })
          break
        }
      }
    }
    return messages
  }
}

export class SessionStore extends Service {
  private store = new Map<string, Session>()

  constructor(ctx: Context) {
    super(ctx, 'sessions')
  }

  create(id: string): Session {
    const session = new Session(id)
    this.ctx.effect(() => {
      session.onAppend = (event) => {
        this.ctx.emit('session/event', session, event)
      }
      this.store.set(id, session)
      return () => {
        session.onAppend = undefined
        this.store.delete(id)
      }
    }, 'sessions.create()')
    return session
  }
}

export default SessionStore

// ---- Demo: replay the events of an `echo hi` turn ----

if (import.meta.main) {
  const root = new Context()
  root.plugin(SessionStore)
  root.plugin({
    name: 'observer',
    apply(ctx: Context) {
      ctx.on('session/event', (_session, event) => {
        console.log(`     [observer] received #${event.seq} ${event.type}`)
      })
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))

  const session = root.sessions.create('demo-session')
  const user = { kind: 'user' } as const
  const callArgs = '{"text":"hi"}'
  console.log('1) Append events one by one:')
  const append: Session['append'] = (type, data) => {
    console.log(`   append ${type}`)
    return session.append(type, data)
  }
  append('user/message', { content: [{ type: 'text', text: 'echo hi' }], source: user })
  append('turn/start', { turn: 1, trigger: { kind: 'message', source: user } })
  append('step/start', { turn: 1, step: 1 })
  append('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'L' } })
  append('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'e' } })
  append('assistant/message', {
    turn: 1,
    step: 1,
    content: [
      { type: 'text', text: 'Let me echo that for you.' },
      { type: 'tool-call', id: 'call-echo', name: 'echo', arguments: callArgs },
    ],
  })
  append('tool/call', { turn: 1, step: 1, callId: 'call-echo', name: 'echo', arguments: callArgs })
  append('tool/result', { turn: 1, step: 1, callId: 'call-echo', content: [{ type: 'text', text: 'ECHO: HI' }], isError: false })
  append('step/end', { turn: 1, step: 1 })
  append('step/start', { turn: 1, step: 2 })
  append('assistant/message', { turn: 1, step: 2, content: [{ type: 'text', text: 'The echo tool has spoken.' }] })
  append('step/end', { turn: 1, step: 2 })
  append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const messages = session.deriveMessages()
  console.log(`2) ${session.events.length} events derived ${messages.length} messages:`)
  for (const message of messages) {
    const blocks = message.content.map(block => block.type === 'text' ? `text ${JSON.stringify(block.text)}` : block.type)
    console.log(`   ${message.role.padEnd(9)} [${blocks.join(', ')}]`)
  }
}

/* Expected output (2027-01-01, node v26.8.2, cordis 4.0.0-rc.6):
1) Append events one by one:
   append user/message
     [observer] received #0 user/message
   append turn/start
     [observer] received #1 turn/start
   append step/start
     [observer] received #2 step/start
   append assistant/chunk
     [observer] received #3 assistant/chunk
   append assistant/chunk
     [observer] received #4 assistant/chunk
   append assistant/message
     [observer] received #5 assistant/message
   append tool/call
     [observer] received #6 tool/call
   append tool/result
     [observer] received #7 tool/result
   append step/end
     [observer] received #8 step/end
   append step/start
     [observer] received #9 step/start
   append assistant/message
     [observer] received #10 assistant/message
   append step/end
     [observer] received #11 step/end
   append turn/end
     [observer] received #12 turn/end
2) 13 events derived 4 messages:
   user      [text "echo hi"]
   assistant [text "Let me echo that for you.", tool-call]
   user      [tool-result]
   assistant [text "The echo tool has spoken."]
*/
