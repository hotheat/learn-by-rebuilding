// Lab 05 (Mini Agent: dynamic SystemPrompt assembly)
// The system prompt is not one static string; plugins contribute ordered sections and tool providers
// that re-evaluate freshly on every step.
//
// Background: Before every LLM call, the agent needs to assemble "who I am" and "which tools exist".
//             SystemPrompt is a Cordis registry service with a 'system-prompt/assemble' waterfall.
// Observe: 1) Sections sort ascending by `order`, independent of plugin registration order.
//          2) Section text and tool providers can be functions evaluated fresh on every assemble().
//          3) Disposing a plugin automatically removes its contributed section via effect().
// Verify: Run `node --import tsx 05-system-prompt.ts` and compare with "Expected output" below.

import { Context, Service } from 'cordis'
import type { ToolSchema } from './01-llm-stream.ts'

export interface PromptSection {
  name: string
  order: number                 // Sorted ascending during assembly
  text: string | (() => string) // Functions re-evaluate on each render
}

export interface PromptAssembly {
  sections: PromptSection[]
  tools: ToolSchema[]
}

declare module 'cordis' {
  interface Context {
    systemPrompt: SystemPrompt
  }
  interface Events {
    'system-prompt/assemble'(assembly: PromptAssembly, next: () => Promise<PromptAssembly>): Promise<PromptAssembly>
  }
}

export function renderPrompt(assembly: PromptAssembly): string {
  return assembly.sections
    .map(section => typeof section.text === 'function' ? section.text() : section.text)
    .filter(text => text.length > 0)
    .join('\n\n')
}

export class SystemPrompt extends Service {
  private sections: PromptSection[] = []
  private toolProviders: (() => ToolSchema[])[] = []

  constructor(ctx: Context) {
    super(ctx, 'systemPrompt')
  }

  section(section: PromptSection) {
    return this.ctx.effect(() => {
      this.sections.push(section)
      return () => {
        this.sections.splice(this.sections.indexOf(section), 1)
      }
    }, 'systemPrompt.section()')
  }

  tools(provider: () => ToolSchema[]) {
    return this.ctx.effect(() => {
      this.toolProviders.push(provider)
      return () => {
        this.toolProviders.splice(this.toolProviders.indexOf(provider), 1)
      }
    }, 'systemPrompt.tools()')
  }

  assemble(): Promise<PromptAssembly> {
    const assembly: PromptAssembly = {
      sections: [...this.sections].sort((a, b) => a.order - b.order),
      tools: this.toolProviders.flatMap(provider => provider()),
    }
    return this.ctx.waterfall('system-prompt/assemble', assembly, () => Promise.resolve(assembly))
  }
}

export default SystemPrompt

// ---- Demo ----

if (import.meta.main) {
  const root = new Context()
  root.plugin(SystemPrompt)

  let step = 0
  // Register order 20 BEFORE order 10 to prove order controls final position.
  const style = root.plugin({
    name: 'style',
    inject: ['systemPrompt'],
    apply(ctx: Context) {
      ctx.systemPrompt.section({ name: 'style', order: 20, text: 'Answer in one sentence.' })
    },
  })
  root.plugin({
    name: 'identity',
    inject: ['systemPrompt'],
    apply(ctx: Context) {
      ctx.systemPrompt.section({ name: 'identity', order: 10, text: 'You are echo-agent.' })
      ctx.systemPrompt.section({ name: 'clock', order: 30, text: () => `(this is step ${step})` })
      ctx.systemPrompt.tools(() => [{ name: 'echo', description: 'Echo text back.', parameters: { type: 'object' } }])
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))

  const show = async (label: string) => {
    step += 1
    const assembly = await root.systemPrompt.assemble()
    console.log(label)
    console.log('   sections:', assembly.sections.map(section => `${section.name}(${section.order})`).join(' -> '))
    console.log('   tools   :', assembly.tools.map(tool => tool.name))
    console.log('   ' + renderPrompt(assembly).replaceAll('\n', '\n   '))
  }

  await show('1) First assembly')
  await show('2) Second assembly (clock section re-evaluates)')
  await style.dispose()
  await show('3) After disposing style plugin')
}

/* Expected output (2027-01-01, node v26.8.2, cordis 4.0.0-rc.6):
1) First assembly
   sections: identity(10) -> style(20) -> clock(30)
   tools   : [ 'echo' ]
   You are echo-agent.
   
   Answer in one sentence.
   
   (this is step 1)
2) Second assembly (clock section re-evaluates)
   sections: identity(10) -> style(20) -> clock(30)
   tools   : [ 'echo' ]
   You are echo-agent.
   
   Answer in one sentence.
   
   (this is step 2)
3) After disposing style plugin
   sections: identity(10) -> clock(30)
   tools   : [ 'echo' ]
   You are echo-agent.
   
   (this is step 3)
*/
