// Lab 02 (Mini Agent: chunk -> message assembly)
// Reassemble a stream of StreamChunk items back into an assistant Message keyed by block `index`.
//
// Background: Streaming chunks drive token-by-token UI rendering, while the agent loop needs
//             complete ContentBlock objects to persist history and execute tool calls.
// Observe: 1) The 32 chunks from Lab 01 fold into 2 blocks: text (index 0) and tool-call (index 1).
//          2) Interleaved deltas without block-start/block-end still assemble cleanly by `index`.
//          3) Tool-call `arguments` stays a raw string; JSON.parse happens later when invoking the tool.
// Verify: Run `node --import tsx 02-assembler.ts` and compare with "Expected output" below.

import { Context } from 'cordis'
import type { ContentBlock, Message, StreamChunk, TokenUsage } from './01-llm-stream.ts'

interface PartialBlock {
  blockType: ContentBlock['type']
  text: string
  toolCallId?: string
  toolCallName?: string
  toolCallArguments: string
  block?: ContentBlock // Authoritative finalized block when block-end arrives
}

export class BlockAssembler {
  private partials = new Map<number, PartialBlock>()
  private order: number[] = [] // Preserve block order by first appearance
  usage: TokenUsage | undefined
  finish: { kind: 'stop' | 'tool-calls' } = { kind: 'stop' }

  push(chunk: StreamChunk) {
    switch (chunk.type) {
      case 'block-start':
        this.ensure(chunk.index, chunk.blockType)
        break
      case 'text-delta':
        this.ensure(chunk.index, 'text').text += chunk.text
        break
      case 'tool-call-delta': {
        const partial = this.ensure(chunk.index, 'tool-call')
        partial.toolCallId = chunk.id
        if (chunk.name) partial.toolCallName = chunk.name
        // Intermediate fragments like `{"te` are not valid JSON, so concatenate as text.
        partial.toolCallArguments += chunk.argumentsDelta
        break
      }
      case 'block-end':
        this.ensure(chunk.index, chunk.block.type).block = chunk.block
        break
      case 'usage':
        this.usage = chunk.usage
        break
      case 'finish':
        this.finish = chunk.reason
        break
    }
  }

  private ensure(index: number, blockType: ContentBlock['type']): PartialBlock {
    let partial = this.partials.get(index)
    if (!partial) {
      partial = { blockType, text: '', toolCallArguments: '' }
      this.partials.set(index, partial)
      this.order.push(index)
    }
    return partial
  }

  private assemble(partial: PartialBlock, index: number): ContentBlock {
    if (partial.block) return partial.block
    if (partial.blockType === 'tool-call') {
      return {
        type: 'tool-call',
        id: partial.toolCallId ?? `call-${index}`,
        name: partial.toolCallName ?? '',
        arguments: partial.toolCallArguments,
      }
    }
    return { type: 'text', text: partial.text }
  }

  message(): Message {
    return {
      role: 'assistant',
      content: this.order.map(index => this.assemble(this.partials.get(index)!, index)),
    }
  }
}

// ---- Demo ----

if (import.meta.main) {
  const { LlmService, mockLlm } = await import('./01-llm-stream.ts')
  const root = new Context()
  root.plugin(LlmService)
  root.plugin(mockLlm)
  await new Promise(resolve => setTimeout(resolve, 0))

  console.log('1) Feed Lab 01 stream into BlockAssembler')
  const assembler = new BlockAssembler()
  let count = 0
  for await (const chunk of root.llm.stream({
    model: 'mock-echo',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'echo hi' }] }],
  })) {
    assembler.push(chunk)
    count += 1
  }
  console.log(`   ${count} chunks ->`, JSON.stringify(assembler.message(), null, 2).replaceAll('\n', '\n   '))
  console.log('   usage =', JSON.stringify(assembler.usage), '| finish =', JSON.stringify(assembler.finish))

  console.log('2) Interleaved deltas from two blocks without block-start / block-end')
  const interleaved: StreamChunk[] = [
    { type: 'text-delta', index: 0, text: 'Calling ' },
    { type: 'tool-call-delta', index: 1, id: 'call-1', name: 'echo', argumentsDelta: '{"te' },
    { type: 'text-delta', index: 0, text: 'echo...' },
    { type: 'tool-call-delta', index: 1, id: 'call-1', argumentsDelta: 'xt":"yo"}' },
  ]
  const second = new BlockAssembler()
  for (const chunk of interleaved) second.push(chunk)
  const blocks = second.message().content
  for (const block of blocks) console.log('  ', JSON.stringify(block))

  console.log('3) Type of arguments')
  const call = blocks[1]
  if (call?.type === 'tool-call') {
    console.log(`   typeof arguments = ${typeof call.arguments} | parsed text = ${JSON.stringify(JSON.parse(call.arguments).text)}`)
  }
}

/* Expected output (2026-12-31, node v26.8.2, cordis 4.0.0-rc.6):
1) Feed Lab 01 stream into BlockAssembler
   32 chunks -> {
     "role": "assistant",
     "content": [
       {
         "type": "text",
         "text": "Let me echo that for you."
       },
       {
         "type": "tool-call",
         "id": "call-echo",
         "name": "echo",
         "arguments": "{\"text\":\"hi\"}"
       }
     ]
   }
   usage = {"inputTokens":20,"outputTokens":10} | finish = {"kind":"tool-calls"}
2) Interleaved deltas from two blocks without block-start / block-end
   {"type":"text","text":"Calling echo..."}
   {"type":"tool-call","id":"call-1","name":"echo","arguments":"{\"text\":\"yo\"}"}
3) Type of arguments
   typeof arguments = string | parsed text = "yo"
*/
