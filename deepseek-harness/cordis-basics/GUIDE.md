# cordis-basics Guide

English | [中文](GUIDE.zh.md)

Master [Cordis](https://github.com/cordiverse/cordis)'s plugin tree, event dispatch, service dependency injection, and automatic effect cleanup through 5 progressive labs. See [README.md](./README.md) for run commands and the video map.

> Verified environment: Node v26.8.2, `cordis@4.0.0-rc.6`, `typescript@6.0.3`.

---

## 01 Everything Is a Plugin · `01-plugin-tree.ts`

**What you see**: When `root.plugin()` returns, the plugin has not run yet and its state is `LOADING`; the `apply` logs print after `2) root.plugin() returned`.

**Key takeaways**

1. **A plugin is just a unit of code that receives `(ctx, config)`—Cordis treats all three forms identically.**
   - Plain function (`child`)
   - Object with an `apply` method (`parent`)
   - `class` (`Counter`, where the constructor acts as `apply`)
   - The definition itself is static code; each `ctx.plugin(plugin, config)` call performs a distinct installation.

2. **What is a `Fiber`?**
   - `pathOf` is a function; `fiber` is a runtime object.
   - Analogy: plugin code is a **job description**. Each time you call `root.plugin()`, Cordis opens a uniquely numbered **personnel dossier** for that specific appointment—that is the `Fiber` (recording state, config, dependencies, and cleanup tasks). Installing the same plugin twice creates two independent `Fiber` instances.
   - Alongside it, Cordis forks a dedicated **workbench** for that plugin—its child `Context` (`ctx`).

3. **Every plugin gets its own child `ctx`, forming a plugin tree.**
   - Inside `parent`, `ctx === root` is `false`.
   - `fiber.parent` points to the parent `Context`, so `fiber.parent.fiber` is the parent `Fiber`. Walking up that chain builds `root > parent > child`. This tree powers cascading cleanup in Lab 04.

4. **`ctx.plugin()` registers immediately, but defers `apply` by a microtask.**
   - Internally, Cordis's `_reload()` awaits `Promise.resolve()` before running a plugin.
   - Immediately after `root.plugin(parent)`, `fiber.state` is still `LOADING`—never assume on the very next line that a plugin has already mounted.

---

## 02-1 `emit` vs `parallel` · `02-1-emit-parallel.ts`

**What you see**: After `emit`, the caller continues immediately while the slow listener finishes at `+54ms`; `await parallel` finishes in ~`80ms` (matching the slowest listener, not `50 + 80`); when a sync listener throws, the error propagates to the caller and `[late]` is skipped.

**Key takeaways**

1. **Both `emit` and `parallel` iterate listeners in order via `.map()`.**
   - `emit(...args)` calls every listener and returns right away without awaiting Promises.
   - `parallel(...args)` calls every listener in order and awaits all returned Promises with `Promise.all(...)`.
   - Use `emit` for hot-path notifications that must not block on I/O; use `parallel` for checkpoints where all listeners must finish flushing or cleaning up.

2. **A synchronous throw aborts remaining listeners.**
   - Because `emit` runs a plain `.map()` loop, `buggy`'s synchronous `throw new Error('boom')` bubbles directly to the caller and skips `late` after it—while the already-started async slow listener before it still finishes.
   - If an **async** listener rejects, `emit` does not observe it and an unhandled rejection can crash the process; async listeners should handle their own errors with `try/catch`.

3. **Why you must wait for plugins to load before calling `emit`.**
   - Connecting back to Lab 01: calling `root.emit(...)` synchronously right after `root.plugin(...)` fires while the plugin is still `LOADING` and its listeners are not attached yet, so the event is silently missed.

---

## 02-2 `waterfall` · `02-2-waterfall.ts`

**What you see**: On a normal call, `before` logs print outside-in and `after` logs unwind inside-out, returning `"RAN LS -LA"`; when `guard` vetoes, `[normalize]` and `[core]` never run and the caller gets `"denied by guard"`.

**Key takeaways**

1. **`waterfall` is an onion middleware pipeline with a return path.**
   - Under the hood, Cordis pops the final argument as the innermost `inner` callback and shifts listeners off the queue on each `next()` call until the queue is empty and `inner` runs.
   - Earlier listeners sit on the outside: execution enters outside-in and unwinds inside-out.

2. **Not calling `next()` short-circuits the pipeline.**
   - When `guard` sees a command starting with `rm`, it immediately returns `'denied by guard'`. Neither `normalize` nor `core` runs, while the outer `logger` still receives that return value.
   - Permission vetoes are one use case; cache hits work the exact same way.

3. **`next()` takes no arguments.**
   - To modify input, mutate a shared object (such as `job.cmd`); to modify output, transform the result returned by `await next()`.
   - `waterfall` is not limited to `async` functions—synchronous values and stream objects work the same way.

---

## 03 `Service` and `inject` · `03-service-inject.ts`

**What you see**: `consumer` registers first and stays `PENDING`; `careless` omits `inject` and throws when reading `ctx.greeter`; once `Greeter` registers, `consumer` starts automatically and prints the greeting.

**Key takeaways**

1. **Four pieces with distinct responsibilities:**
   - `declare module 'cordis' { interface Context { greeter: Greeter } }`: tells TypeScript **at compile time** that `ctx.greeter` has type `Greeter`.
   - `super(ctx, 'greeter')`: mounts the service instance onto Cordis **at runtime** under key `'greeter'`.
   - `inject: ['greeter']`: declares **at runtime** both the startup dependency and access permission—until the service exists, the plugin stays `PENDING` and `apply` does not run.
   - `ctx.greeter`: reads the service from the plugin's workbench.

2. **A `Service` is still a class plugin.**
   - `root.plugin(Greeter, { prefix: 'Hello' })` installs a plugin just like `root.plugin({ name, apply })`; the constructor's second parameter is the plugin `config`.

3. **Dependencies drive startup order automatically.**
   - Even when `consumer` registers before `Greeter`, Cordis transitions `consumer` from `PENDING` to `LOADING -> ACTIVE` the moment `Greeter` becomes available.
   - Reading `ctx.greeter` without declaring `inject` throws `cannot get property "greeter" without inject`.

---

## 04 `effect` and `dispose` · `04-effect-dispose.ts`

**What you see**: Inside `register('echo')`, `this.ctx.fiber.name` is the caller `tool-a`, not `toolbox`; `toolA.dispose()` cleans up its listener, registered tool, and custom effect in reverse order; disposing `Toolbox` drops `tool-b` back to `PENDING`, and re-registering `Toolbox` revives `tool-b` while `tool-a` stays `DISPOSED`.

**Key takeaways**

1. **`effect` means "run now and record a cleanup entry on the current Fiber."**
   - When a plugin is disposed, every cleanup function recorded on its Fiber runs automatically in **reverse registration order**.
   - `ctx.on(...)` is itself an `effect`, so event listeners detach automatically on dispose without manual `off` calls.

2. **`this.ctx` inside a service method works like a "charge card" attached to the caller.**
   - Accessing `ctx.toolbox` returns a Cordis proxy bound to the caller's `Context` and Fiber.
   - That is why `Toolbox.register('echo')` needs no caller argument—the effect is billed directly to `tool-a`'s Fiber.

3. **Separating two graphs explains why reinstalling `Toolbox` revives only `tool-b`:**
   - **Plugin tree**: `Toolbox`, `tool-a`, and `tool-b` are all **siblings** under `root` (not parent/child).
   - **Service dependency**: `tool-a` and `tool-b` depend on `Toolbox` via `inject`.
   - `toolA.dispose()` permanently destroys `tool-a`'s dossier and removes it from the registry, whereas disposing `Toolbox` only removes `tool-b`'s dependency so `tool-b` falls back to `PENDING` and re-runs `apply` once `Toolbox` returns.

4. **Two common pitfalls:**
   - Do not name a custom service `registry` (it collides with Cordis's built-in `ctx.registry`).
   - Dispose a service via the handle returned by `const fiber = root.plugin(Toolbox)` (`fiber.dispose()`), not `root.toolbox.ctx.fiber.dispose()`—the latter points to `root`'s own Fiber and tears down the entire tree.

---

<a id="ts-syntax-notes"></a>

## Bonus: Reading TypeScript Syntax and Runtime Errors in These Labs

1. **Why doesn't `declare module 'cordis'` overwrite the library's original types?**
   - It uses TypeScript **Module Augmentation**: merging new members into the existing `interface Events` / `interface Context` at compile time, completely erased at runtime with zero emitted JS.
2. **Why is `'demo/execute'(job: Job, next: () => Promise<string>): Promise<string>` valid?**
   - TypeScript allows quoted string literals as method names in an `interface` (useful for event names containing `/` or `-`).
3. **Why does `node 03-service-inject.ts` throw `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` while `node --import tsx` succeeds?**
   - `03-service-inject.ts` writes `constructor(ctx: Context, public config: { prefix: string })`.
   - `public config` is a TypeScript **parameter property**, which requires emitting a runtime assignment (`this.config = config`).
   - Node's built-in TypeScript execution defaults to **strip-only** mode (erasing types without code generation), so it rejects parameter properties; `tsx` performs full transpilation, while `tsc --noEmit` only performs static typechecking.
