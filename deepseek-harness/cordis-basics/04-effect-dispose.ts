// Lab 04 (Cordis basics: effect + dispose)
// Every plugin action registers a cleanup effect; disposing the plugin runs cleanups in reverse order.
//
// Background: A registry service's register() takes no caller parameter, yet automatically removes
//             the caller's entry on unload via this.ctx.effect(...), because this.ctx is bound to the caller.
// Observe: 1) Inside register(), this.ctx.fiber.name is the caller ("tool-a"), not "toolbox".
//          2) Disposing tool-a cleans up its listener, registered tool, and custom effect in reverse order.
//          3) Disposing Toolbox moves tool-b back to PENDING; re-registering Toolbox restarts tool-b, not tool-a.
// Verify: Run `node --import tsx 04-effect-dispose.ts` and compare with "Expected output" below.

import { Context, Service } from 'cordis'

const STATE = ['PENDING', 'LOADING', 'ACTIVE', 'FAILED', 'DISPOSED', 'UNLOADING']
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

declare module 'cordis' {
  interface Context {
    toolbox: Toolbox
  }
  interface Events {
    'demo/ping'(): void
  }
}

// Standard service registration pattern: attach cleanup to the caller's fiber via this.ctx.effect.
class Toolbox extends Service {
  names: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'toolbox')
  }

  register(name: string) {
    console.log(`   [toolbox] register("${name}")  this.ctx belongs to fiber "${this.ctx.fiber.name}"`)
    // effect(fn) runs fn immediately and records its returned disposer on the caller's fiber.
    return this.ctx.effect(() => {
      this.names.push(name)
      return () => {
        this.names.splice(this.names.indexOf(name), 1)
        console.log(`   [toolbox] cleanup: removed "${name}"`)
      }
    }, `toolbox.register(${name})`)
  }
}

const root = new Context()
const toolboxFiber = root.plugin(Toolbox) // Keep the fiber handle to dispose the service in step 3.

const toolA = root.plugin({
  name: 'tool-a',
  inject: ['toolbox'],
  apply(ctx: Context) {
    ctx.effect(() => {
      console.log('   [tool-a] effect start')
      return () => console.log('   [tool-a] cleanup: effect end')
    })
    ctx.toolbox.register('echo')
    ctx.on('demo/ping', () => console.log('   [tool-a] pong'))
  },
})

const toolB = root.plugin({
  name: 'tool-b',
  inject: ['toolbox'],
  apply(ctx: Context) {
    console.log('   [tool-b] apply')
    ctx.toolbox.register('search')
  },
})
await sleep(0)

console.log('1) Both plugins active')
console.log('   toolbox.names =', root.toolbox.names)
root.emit('demo/ping')

console.log('2) Dispose tool-a')
await toolA.dispose()
console.log('   tool-a.state =', STATE[toolA.state], '| toolbox.names =', root.toolbox.names)
console.log('   emit demo/ping again (no pong means listener was removed):')
root.emit('demo/ping')

console.log('3) Dispose Toolbox service itself')
await toolboxFiber.dispose()
await sleep(0)
console.log('   tool-b.state =', STATE[toolB.state], '-- dependency gone, waiting')

console.log('4) Re-register Toolbox service')
root.plugin(Toolbox)
await sleep(0)
console.log('   tool-b.state =', STATE[toolB.state], '| toolbox.names =', root.toolbox.names)
// tool-a was permanently disposed and removed from the registry in step 2.
console.log('   tool-a.state =', STATE[toolA.state], '| toolbox.names =', root.toolbox.names)

/* Expected output (2026-12-29, node v26.8.2, cordis 4.0.0-rc.6):
   [tool-a] effect start
   [toolbox] register("echo")  this.ctx belongs to fiber "tool-a"
   [tool-b] apply
   [toolbox] register("search")  this.ctx belongs to fiber "tool-b"
1) Both plugins active
   toolbox.names = [ 'echo', 'search' ]
   [tool-a] pong
2) Dispose tool-a
   [toolbox] cleanup: removed "echo"
   [tool-a] cleanup: effect end
   tool-a.state = DISPOSED | toolbox.names = [ 'search' ]
   emit demo/ping again (no pong means listener was removed):
3) Dispose Toolbox service itself
   [toolbox] cleanup: removed "search"
   tool-b.state = PENDING -- dependency gone, waiting
4) Re-register Toolbox service
   [tool-b] apply
   [toolbox] register("search")  this.ctx belongs to fiber "tool-b"
   tool-b.state = ACTIVE | toolbox.names = [ 'search' ]
   tool-a.state = DISPOSED | toolbox.names = [ 'search' ]
*/
