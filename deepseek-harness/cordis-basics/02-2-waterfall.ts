// Lab 02-2 (Cordis basics: waterfall)
// waterfall runs listeners as onion middleware: each listener controls whether and when to call next().
//
// Background: Permission checks, logging, retries, and caching all wrap a core operation as
//             middleware layers passed in front of the innermost callback.
// Observe: 1) before/after logs nest outside-in and unwind inside-out (first registered = outermost).
//          2) Skipping next() vetoes the call: inner listeners and core never run.
//          3) next() takes no arguments: mutate the shared object for input, transform its return value for output.
// Verify: Run `node --import tsx 02-2-waterfall.ts` and compare with "Expected output" below.

import { Context } from 'cordis'

interface Job { cmd: string }

declare module 'cordis' {
  interface Events {
    // The trailing next callback invokes the next inner layer and returns the same type.
    'demo/execute'(job: Job, next: () => Promise<string>): Promise<string>
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const root = new Context()

// Layer 1: logging
root.plugin({
  name: 'logger',
  apply(ctx: Context) {
    ctx.on('demo/execute', async (job, next) => {
      console.log(`  [logger] before  cmd=${JSON.stringify(job.cmd)}`)
      const result = await next()
      console.log(`  [logger] after   result=${JSON.stringify(result)}`)
      return result
    })
  },
})

// Layer 2: permission guard (vetoes commands starting with "rm" by skipping next())
root.plugin({
  name: 'guard',
  apply(ctx: Context) {
    ctx.on('demo/execute', async (job, next) => {
      if (job.cmd.startsWith('rm')) {
        console.log('  [guard]  veto! skipping next()')
        return 'denied by guard'
      }
      console.log('  [guard]  allow')
      return next()
    })
  },
})

// Layer 3: input normalization and output transformation
root.plugin({
  name: 'normalize',
  apply(ctx: Context) {
    ctx.on('demo/execute', async (job, next) => {
      job.cmd = job.cmd.trim() // Mutate input in place because next() takes no arguments.
      console.log(`  [normalize] before  trimmed cmd to ${JSON.stringify(job.cmd)}`)
      const result = await next()
      console.log('  [normalize] after   uppercasing result')
      return result.toUpperCase()
    })
  },
})
await sleep(0)

// The core implementation is passed as the final argument (the innermost layer).
async function run(cmd: string) {
  const job: Job = { cmd }
  const result = await root.waterfall('demo/execute', job, async () => {
    console.log(`  [core]   executing ${JSON.stringify(job.cmd)}`)
    await sleep(10)
    return `ran ${job.cmd}`
  })
  console.log(`  => caller received ${JSON.stringify(result)}\n`)
}

console.log('1) Normal call: enters outside-in, unwinds inside-out')
await run('  ls -la ')
console.log('2) Vetoed call: guard skips next()')
await run('rm -rf /')

/* Expected output (2026-12-29, node v26.8.2, cordis 4.0.0-rc.6):
1) Normal call: enters outside-in, unwinds inside-out
  [logger] before  cmd="  ls -la "
  [guard]  allow
  [normalize] before  trimmed cmd to "ls -la"
  [core]   executing "ls -la"
  [normalize] after   uppercasing result
  [logger] after   result="RAN LS -LA"
  => caller received "RAN LS -LA"

2) Vetoed call: guard skips next()
  [logger] before  cmd="rm -rf /"
  [guard]  veto! skipping next()
  [logger] after   result="denied by guard"
  => caller received "denied by guard"
*/
