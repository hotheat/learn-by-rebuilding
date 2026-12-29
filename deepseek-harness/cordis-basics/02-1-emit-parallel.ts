// Lab 02-1 (Cordis basics: emit vs parallel)
// For the same event system, emit returns immediately while parallel awaits all listeners.
//
// Background: Plugins in Lab 01 never talked to each other. Cordis connects plugins via events:
//             ctx.on subscribes, and ctx.emit / ctx.parallel dispatch. Why are there two modes?
// Observe: 1) emit returns immediately; the slow listener finishes after "emit returned".
//          2) parallel awaits both listeners in ~80ms (slowest one), not 130ms (50 + 80).
//          3) A synchronous throw inside emit propagates to the caller and skips later listeners.
// Verify: Run `node --import tsx 02-1-emit-parallel.ts` (timings may vary by a few ms).

import { Context } from 'cordis'

// Module augmentation tells TypeScript these events and their signatures exist.
// Without it, ctx.on('demo/saved', ...) fails typechecking.
declare module 'cordis' {
  interface Events {
    'demo/saved'(id: number): void
    'demo/flush'(label: string): Promise<void>
  }
}

const start = Date.now()
const t = () => `+${String(Date.now() - start).padStart(3)}ms`
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const root = new Context()

// A mock persistence plugin subscribing to both events
root.plugin({
  name: 'store',
  apply(ctx: Context) {
    ctx.on('demo/saved', (id) => {
      console.log(t(), `  [store] sync listener received saved #${id}`)
    })
    ctx.on('demo/saved', async (id) => {
      await sleep(50)
      console.log(t(), `  [store] slow listener finished saved #${id}`)
    })
    ctx.on('demo/flush', async (label) => {
      await sleep(50)
      console.log(t(), `  [store] flush A done (${label})`)
    })
    ctx.on('demo/flush', async (label) => {
      await sleep(80)
      console.log(t(), `  [store] flush B done (${label})`)
    })
  },
})

// Plugins start asynchronously; wait for store.apply so its listeners are attached.
// Without this await, the synchronous emit below would fire into an empty listener list.
await sleep(0)

console.log(t(), '1) ctx.emit("demo/saved", 1)')
root.emit('demo/saved', 1)
console.log(t(), '   emit returned -- slow listener still running')

await sleep(100)

console.log(t(), '2) await ctx.parallel("demo/flush", "turn-end")')
const before = Date.now()
await root.parallel('demo/flush', 'turn-end')
console.log(t(), `   parallel returned in ${Date.now() - before}ms -- both flushes done`)

console.log(t(), '3) sync listener throws during emit')
root.plugin({
  name: 'buggy',
  apply(ctx: Context) {
    ctx.on('demo/saved', () => { throw new Error('boom') })
  },
})
root.plugin({
  name: 'late',
  apply(ctx: Context) {
    ctx.on('demo/saved', (id) => {
      console.log(t(), `  [late] listener after buggy received saved #${id}`)
    })
  },
})
await sleep(0)
try {
  root.emit('demo/saved', 2)
  console.log(t(), '   emit returned normally without throwing')
} catch (error) {
  console.log(t(), '   error propagated to caller:', (error as Error).message)
}
await sleep(60)

/* Expected output (2026-12-29, node v26.8.2, cordis 4.0.0-rc.6):
+  3ms 1) ctx.emit("demo/saved", 1)
+  3ms   [store] sync listener received saved #1
+  3ms    emit returned -- slow listener still running
+ 54ms   [store] slow listener finished saved #1
+104ms 2) await ctx.parallel("demo/flush", "turn-end")
+155ms   [store] flush A done (turn-end)
+184ms   [store] flush B done (turn-end)
+184ms    parallel returned in 80ms -- both flushes done
+184ms 3) sync listener throws during emit
+185ms   [store] sync listener received saved #2
+185ms    error propagated to caller: boom
+236ms   [store] slow listener finished saved #2
*/
