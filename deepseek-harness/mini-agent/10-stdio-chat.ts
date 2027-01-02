// Lab 10 (Mini Agent: terminal UI plugin — stdioChat)
// Even the chat UI is just a Cordis plugin: it only listens to events and calls agent.send().
//
// Background: Labs 01-09 built the full echo-agent kernel. stdioChat shows how a UI layer attaches
//             with zero direct imports of the loop internals: streaming text comes from
//             'agent/stream-chunk', tool lines from 'session/event', and user input via readline.
// Observe: 1) stdioChat injects only ['agents'] and never touches LlmService or ToolRegistry.
//          2) readline is registered inside ctx.effect() so disposing stdioChat closes stdin cleanly.
//          3) Piping `{ echo hello; sleep 1; echo 'echo hi'; sleep 1; }` prints two full turns
//             including live tool-call and tool-result output.
// Verify: Run `{ echo hello; sleep 1; echo 'echo hi'; sleep 1; } | node --import tsx 10-stdio-chat.ts`
//         and compare with "Expected output" below (empty stdin exits cleanly after 200ms).

import { createInterface } from 'node:readline'
import { Context } from 'cordis'
import { LlmService, mockLlm } from './01-llm-stream.ts'
import { SessionStore } from './03-session.ts'
import { SystemPrompt } from './05-system-prompt.ts'
import { echoTool, ToolRegistry } from './06-tools.ts'
import { AgentLoop, AgentRegistry } from './09-inbox.ts'

export const stdioChat = {
  name: 'stdio-chat',
  inject: ['agents'],
  apply(ctx: Context) {
    ctx.on('agent/stream-chunk', (_agent, _turn, _step, chunk) => {
      if (chunk.type === 'text-delta') process.stdout.write(chunk.text)
    })
    ctx.on('agent/turn-start', (agent, turn) => {
      process.stdout.write(`\n[${agent.id} turn ${turn}] `)
    })
    ctx.on('agent/turn-end', () => {
      process.stdout.write('\n> ')
    })
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'tool/call') {
        process.stdout.write(`\n  [tool call] ${event.data.name}(${event.data.arguments})`)
      } else if (event.type === 'tool/result') {
        const text = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        process.stdout.write(`\n  [tool result] ${text}\n  `)
      }
    })

    // readline is a side effect: register cleanup in ctx.effect() so plugin unload closes it.
    ctx.effect(() => {
      const reader = createInterface({ input: process.stdin })
      reader.on('line', (line) => {
        const text = line.trim()
        if (!text) return
        const agent = ctx.agents.get('main')
        if (!agent) return console.error('agent "main" is not running')
        agent.send([{ type: 'text', text }])
      })
      reader.on('close', () => { setTimeout(() => process.exit(0), 200) })
      process.stdout.write('echo-agent ready. Type a message ("echo <text>" triggers the tool).\n> ')
      return () => { reader.close() }
    }, 'stdio-chat')
  },
}

export default stdioChat

// Imperative assembly of all echo-agent kernel plugins (Lab 11 replaces this with cordis.yml).
export function installEchoAgent(root: Context) {
  root.plugin(LlmService)
  root.plugin(SessionStore)
  root.plugin(SystemPrompt)
  root.plugin(ToolRegistry)
  root.plugin(AgentRegistry)
  root.plugin(AgentLoop, {
    agents: [{ id: 'main', model: 'mock-echo', systemPrompt: 'You are echo-agent, a demo agent.' }],
  })
  root.plugin(mockLlm)
  root.plugin(echoTool)
}

// ---- Demo: pipe messages on stdin (see Verify above) ----

if (import.meta.main) {
  const root = new Context()
  installEchoAgent(root)
  root.plugin(stdioChat)
}

/* Expected output (2027-01-02, node v26.8.2, cordis 4.0.0-rc.6; input "hello", 1s later "echo hi"):
echo-agent ready. Type a message ("echo <text>" triggers the tool).
> 
[main turn 1] You said: "hello". Try "echo <something>" to see a tool call.
> 
[main turn 2] Let me echo that for you.
  [tool call] echo({"text":"hi"})
  [tool result] ECHO: HI
  The echo tool has spoken.
> 
*/
