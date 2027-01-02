// Lab 04 (Mini Agent: append-only JSONL persistence)
// Persistence is just another plugin: buffer events on the hot path, flush to disk at checkpoints.
//
// Background: 'session/event' fires on every streamed token, so doing disk I/O there would stall
//             streaming. Instead, sessionJsonl buffers events in memory and writes append-only JSONL
//             lines only when 'session/flush' runs via parallel() at the end of a turn (or on dispose).
// Observe: 1) After Turn 1 flushes, memory and disk both have 5 events.
//          2) Mid-way through Turn 2 (before flush), memory has 9 events while disk stays at 5 lines.
//          3) After parallel('session/flush'), disk catches up to 11 lines and replays identically.
// Verify: Run `node --import tsx 04-session-jsonl.ts` and compare with "Expected output" below.

import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from 'cordis'
import { SessionStore, type Session, type SessionEvent } from './03-session.ts'

export interface SessionJsonlConfig {
  dir?: string
}

export const sessionJsonl = {
  name: 'session-jsonl',
  inject: ['sessions'],
  apply(ctx: Context, config: SessionJsonlConfig = {}) {
    const buffers = new Map<Session, SessionEvent[]>()
    const baseDir = config.dir ?? process.env.SESSION_LOG_DIR ?? import.meta.dirname
    const filePath = (session: Session) => join(baseDir, `${session.id}.jsonl`)

    // Hot path: push to memory buffer only — zero disk I/O per token.
    ctx.on('session/event', (session, event) => {
      let buffer = buffers.get(session)
      if (!buffer) buffers.set(session, (buffer = []))
      buffer.push(event)
    })

    // Checkpoint path: drain buffered events and append one JSON object per line.
    const flush = async (session: Session) => {
      const buffer = buffers.get(session)
      if (!buffer?.length) return
      const lines = buffer.splice(0).map(event => JSON.stringify(event) + '\n').join('')
      await appendFile(filePath(session), lines)
    }
    ctx.on('session/flush', flush)

    // Best-effort flush of any remaining buffered events on plugin unload.
    ctx.effect(() => () => {
      for (const session of buffers.keys()) void flush(session)
    }, 'session-jsonl')
  },
}

export default sessionJsonl

// ---- Demo: observe write-behind buffering vs checkpoint flush ----

if (import.meta.main) {
  const workDir = await mkdtemp(join(tmpdir(), 'mini-agent-jsonl-'))
  const file = join(workDir, 'main-session.jsonl')
  const lineCount = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).length

  try {
    const root = new Context()
    root.plugin(SessionStore)
    root.plugin(sessionJsonl, { dir: workDir })
    await new Promise(resolve => setTimeout(resolve, 0))

    const session = root.sessions.create('main-session')
    const user = { kind: 'user' } as const

    // Turn 1: user says "hello" -> assistant replies -> checkpoint flush.
    session.append('user/message', { content: [{ type: 'text', text: 'hello' }], source: user })
    session.append('turn/start', { turn: 1, trigger: { kind: 'message', source: user } })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', { turn: 1, step: 1, content: [{ type: 'text', text: 'Hi there!' }] })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    console.log(`1) Turn 1 ended BEFORE flush: memory = ${session.events.length} events | disk = ${await lineCount()} lines`)
    await root.parallel('session/flush', session)
    console.log(`2) After parallel('session/flush'): memory = ${session.events.length} events | disk = ${await lineCount()} lines`)

    // Turn 2 (mid-turn): 4 more events appended, no flush yet.
    session.append('user/message', { content: [{ type: 'text', text: 'echo hi' }], source: user })
    session.append('turn/start', { turn: 2, trigger: { kind: 'message', source: user } })
    session.append('tool/call', { turn: 2, step: 1, callId: 'call-echo', name: 'echo', arguments: '{"text":"hi"}' })
    session.append('tool/result', { turn: 2, step: 1, callId: 'call-echo', content: [{ type: 'text', text: 'ECHO: HI' }], isError: false })
    console.log(`3) Mid-Turn 2 (before flush): memory = ${session.events.length} events | disk = ${await lineCount()} lines`)

    // Turn 2 completes and flushes.
    session.append('assistant/message', { turn: 2, step: 2, content: [{ type: 'text', text: 'The echo tool has spoken.' }] })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await root.parallel('session/flush', session)
    console.log(`4) After Turn 2 flush:        memory = ${session.events.length} events | disk = ${await lineCount()} lines`)

    const rawLines = (await readFile(file, 'utf8')).trim().split('\n')
    const parsed = rawLines.map(line => JSON.parse(line) as SessionEvent)
    const { time: _time, ...firstWithoutTime } = parsed[0]
    console.log('5) First JSONL line (without time):', JSON.stringify(firstWithoutTime))
    console.log(`6) Replay check: parsed ${parsed.length} lines, last seq = #${parsed.at(-1)?.seq} (${parsed.at(-1)?.type})`)
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

/* Expected output (2027-01-01, node v26.8.2, cordis 4.0.0-rc.6):
1) Turn 1 ended BEFORE flush: memory = 5 events | disk = 0 lines
2) After parallel('session/flush'): memory = 5 events | disk = 5 lines
3) Mid-Turn 2 (before flush): memory = 9 events | disk = 5 lines
4) After Turn 2 flush:        memory = 11 events | disk = 11 lines
5) First JSONL line (without time): {"type":"user/message","seq":0,"data":{"content":[{"type":"text","text":"hello"}],"source":{"kind":"user"}}}
6) Replay check: parsed 11 lines, last seq = #10 (turn/end)
*/
