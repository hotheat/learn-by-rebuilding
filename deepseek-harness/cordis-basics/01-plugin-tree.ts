// Lab 01 (Cordis basics: everything is a plugin)
// A Cordis app is a plugin tree where every plugin receives its own child ctx.
//
// Background: Cordis follows "everything is a plugin". What shapes can a plugin take,
//             when does it run, and how do nested plugins form a tree?
// Observe: 1) Three plugin forms (function / { name, apply } object / class) work identically.
//          2) Does apply run before or after "root.plugin() returned", and how does fiber.state change?
//          3) Every plugin receives a child ctx !== root; walking fiber.parent leads back to root.
// Verify: Run `node --import tsx 01-plugin-tree.ts` and compare with "Expected output" below.
// Reference: https://github.com/cordiverse/cordis

import { Context } from 'cordis'
import type { Fiber } from 'cordis'

const root = new Context()
const STATE = ['PENDING', 'LOADING', 'ACTIVE', 'FAILED', 'DISPOSED', 'UNLOADING']

// Walk from a plugin's ctx up to root to build a path like "root > parent > child".
function pathOf(ctx: Context): string {
  const names: string[] = []
  let fiber: Fiber = ctx.fiber
  while (fiber.parent.fiber !== fiber) {
    names.unshift(fiber.name)
    fiber = fiber.parent.fiber
  }
  return ['root', ...names].join(' > ')
}

// Form 1: plain function with signature (ctx, config)
function child(ctx: Context, config: { greeting: string }) {
  console.log(`   [child] apply   config.greeting = ${config.greeting}   path: ${pathOf(ctx)}`)
}

// Form 2: object with name and apply(ctx)
const parent = {
  name: 'parent',
  apply(ctx: Context) {
    console.log(`   [parent] apply start   ctx === root ? ${ctx === root}   path: ${pathOf(ctx)}`)
    // Plugins can register child plugins under their own fiber.
    ctx.plugin(child, { greeting: 'hello from parent' })
    ctx.plugin(Counter, { start: 10 })
    console.log('   [parent] apply end (both child plugins registered)')
  },
}

// Form 3: class whose constructor acts as apply and lives with its fiber
class Counter {
  static name = 'counter'
  value: number
  constructor(ctx: Context, config: { start: number }) {
    this.value = config.start
    console.log(`   [counter] constructor   value = ${this.value}   path: ${pathOf(ctx)}`)
  }
}

console.log('1) Calling root.plugin(parent)')
const fiber = root.plugin(parent)
console.log('2) root.plugin() returned; fiber.state =', STATE[fiber.state])

await new Promise(resolve => setTimeout(resolve, 0))
console.log('3) After one macrotask; fiber.state =', STATE[fiber.state])
console.log('   root.fiber.name =', JSON.stringify(root.fiber.name), '| fiber.name =', JSON.stringify(fiber.name))

/* Expected output (2026-12-29, node v26.8.2, cordis 4.0.0-rc.6):
1) Calling root.plugin(parent)
2) root.plugin() returned; fiber.state = LOADING
   [parent] apply start   ctx === root ? false   path: root > parent
   [parent] apply end (both child plugins registered)
   [child] apply   config.greeting = hello from parent   path: root > parent > child
   [counter] constructor   value = 10   path: root > parent > counter
3) After one macrotask; fiber.state = ACTIVE
   root.fiber.name = "root" | fiber.name = "parent"
*/
