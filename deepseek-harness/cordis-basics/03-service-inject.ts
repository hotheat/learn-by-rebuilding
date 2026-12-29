// Lab 03 (Cordis basics: Service + inject)
// Services attach capabilities to ctx; plugins declaring inject wait until those services appear.
//
// Background: A plugin with `inject: ['greeter']` can safely read ctx.greeter inside apply().
//             Where does ctx.greeter come from, and what happens before the service loads?
// Observe: 1) consumer registers before Greeter and stays PENDING until Greeter registers.
//          2) Reading ctx.greeter without declaring inject throws immediately.
//          3) `declare module 'cordis' { interface Context { greeter: Greeter } }` provides static types.
// Verify: Run `node --import tsx 03-service-inject.ts`; removing `greeter: Greeter` from
//         declare module makes `npm run typecheck` fail with TS2339.

import { Context, Service } from 'cordis'

const STATE = ['PENDING', 'LOADING', 'ACTIVE', 'FAILED', 'DISPOSED', 'UNLOADING']
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Module augmentation adds ctx.greeter to Cordis's Context type.
declare module 'cordis' {
  interface Context {
    greeter: Greeter
  }
}

// A Service is a class plugin; super(ctx, 'greeter') mounts this instance on ctx.greeter.
class Greeter extends Service {
  constructor(ctx: Context, public config: { prefix: string }) {
    super(ctx, 'greeter')
    console.log('   [greeter] service constructed')
  }

  hello(name: string) {
    return `${this.config.prefix}, ${name}!`
  }
}

const root = new Context()

// 1) Register consumer first: it requires greeter, which is not loaded yet.
console.log('1) Register consumer requiring greeter')
const consumer = root.plugin({
  name: 'consumer',
  inject: ['greeter'],
  apply(ctx: Context) {
    // Static type comes from declare module; runtime presence is guaranteed by inject.
    console.log(`   [consumer] apply ran: ${ctx.greeter.hello('cordis')}`)
  },
})
await sleep(0)
console.log('   consumer.state =', STATE[consumer.state], '-- dependency missing, apply skipped')

// 2) Access a service without declaring inject
console.log('2) Plugin without inject reads ctx.greeter')
root.plugin({
  name: 'careless',
  apply(ctx: Context) {
    try {
      console.log('   [careless] read', typeof ctx.greeter)
    } catch (error) {
      console.log('   [careless] threw:', (error as Error).message)
    }
  },
})
await sleep(0)

// 3) Register the service
console.log('3) Register Greeter service')
const service = root.plugin(Greeter, { prefix: 'Hello' })
await sleep(0)
console.log('   consumer.state =', STATE[consumer.state], '| service.state =', STATE[service.state])
console.log('   root can use it directly:', root.greeter.hello('root'))

/* Expected output (2026-12-29, node v26.8.2, cordis 4.0.0-rc.6):
1) Register consumer requiring greeter
   consumer.state = PENDING -- dependency missing, apply skipped
2) Plugin without inject reads ctx.greeter
   [careless] threw: cannot get property "greeter" without inject
3) Register Greeter service
   [greeter] service constructed
   [consumer] apply ran: Hello, cordis!
   consumer.state = ACTIVE | service.state = ACTIVE
   root can use it directly: Hello, root!
*/
