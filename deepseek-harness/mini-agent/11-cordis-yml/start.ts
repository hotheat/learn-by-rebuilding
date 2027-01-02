// Lab 11 (Mini Agent: declarative startup — cordis.yml)
// Zero business imports in start.ts: @cordisjs/plugin-loader + plugin-include read the plugin tree from YAML.
//
// Background: Lab 10 assembled plugins imperatively in installEchoAgent(). Production Cordis apps
//             keep start.ts completely generic: boot Loader, point plugin-include at cordis.yml,
//             and let each YAML entry supply the module path and plugin config.
// Observe: 1) This file imports zero lab modules (01-10), yet boots the entire echo-agent stack.
//          2) agent-loop's config (agent id, model, systemPrompt) flows straight from cordis.yml
//             into AgentLoop's constructor.
//          3) Loader extracts one plugin per module (default export), so secondary plugins in a
//             shared file get 1-line re-export shims (agents.ts, mock-llm.ts, echo-tool.ts).
// Verify: Run `bash 11-cordis-yml/run.sh` to verify both terminal output and 146 JSONL event lines.

import { pathToFileURL } from 'node:url'
import { Context } from 'cordis'
import Loader from '@cordisjs/plugin-loader'

const ctx = new Context()
// Relative module paths inside cordis.yml resolve against ctx.baseUrl.
ctx.baseUrl = pathToFileURL(import.meta.dirname).href + '/'

await ctx.plugin(Loader)
await ctx.loader.create({
  name: '@cordisjs/plugin-include',
  config: {
    path: './cordis.yml',
  },
})
