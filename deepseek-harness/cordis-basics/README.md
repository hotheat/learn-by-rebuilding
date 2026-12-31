# cordis-basics

English | [中文](README.zh.md)

> Runnable companion labs for Ep 1–5 of the 10-episode "Learn by Rebuilding: DeepSeek Harness" video series (Cordis fundamentals).

Goal: through 5 minimal TypeScript labs, master the four core mechanisms of [Cordis](https://github.com/cordiverse/cordis)—**plugin tree & Fiber, event dispatch (`emit` / `parallel` / `waterfall`), services & dependency injection (`Service` + `inject`), and effects & automatic cleanup (`effect` + `dispose`)**.

See [GUIDE.md](./GUIDE.md) for the full walkthrough notes.

## Quick Start

Requires Node.js >= 22 (verified on Node v26.8.2, Cordis `4.0.0-rc.6`, TypeScript `6.0.3`).

```bash
npm install
npm run typecheck                       # Verify module augmentation and type inference

node --import tsx 01-plugin-tree.ts     # Ep 1: plugin tree and Fiber
node --import tsx 02-1-emit-parallel.ts # Ep 2: emit vs parallel
node --import tsx 02-2-waterfall.ts     # Ep 3: waterfall onion middleware
node --import tsx 03-service-inject.ts  # Ep 4: Service and inject
node --import tsx 04-effect-dispose.ts  # Ep 5: effect and dispose
```

> Why `node --import tsx` instead of plain `node 03-service-inject.ts`? Lab `03` uses TypeScript constructor parameter properties (`public config`), which Node's strip-only TypeScript mode rejects; `tsx` transpiles it cleanly (see [GUIDE.md](./GUIDE.md#ts-syntax-notes)).

## Video Series and Lab Map

| Episode | Core Question | Lab File | YouTube |
| --- | --- | --- | --- |
| **Ep 1** | What actually happens when you install a plugin? (Plugin tree, Context, Fiber) | [01-plugin-tree.ts](./01-plugin-tree.ts) | [Watch on YouTube](https://youtu.be/FCfiI62qBeA) |
| **Ep 2** | Why did nobody receive the event, or why did later listeners skip? (`emit` vs `parallel`) | [02-1-emit-parallel.ts](./02-1-emit-parallel.ts) | [Watch on YouTube](https://youtu.be/92Doipvs_gM) |
| **Ep 3** | How can middleware transform or veto a call mid-flight? (`waterfall` onion model) | [02-2-waterfall.ts](./02-2-waterfall.ts) | [Watch on YouTube](https://youtu.be/c190GI3CW4A) |
| **Ep 4** | Why does a plugin wait until its required service loads? (`Service` + `inject`) | [03-service-inject.ts](./03-service-inject.ts) | [Watch on YouTube](https://youtu.be/W6xFwbiTlm4) |
| **Ep 5** | Why did reinstalling a service revive only one tool? (`effect` + `dispose`) | [04-effect-dispose.ts](./04-effect-dispose.ts) | [Watch on YouTube](https://youtu.be/cqyjtIGWl58) |
| **TS Notes** | Reading "unusual" TS syntax and runtime errors (module augmentation, string method names, `node` vs `tsx`) | `02-1` / `02-2` / `03` | [Written Guide](./GUIDE.md#ts-syntax-notes) |
