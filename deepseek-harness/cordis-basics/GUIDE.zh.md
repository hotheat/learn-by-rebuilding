# cordis-basics 讲义

[English](GUIDE.md) | 中文

通过 5 个循序渐进的小实验，掌握 [Cordis](https://github.com/cordiverse/cordis) 的插件树、事件、服务依赖注入与副作用自动清理机制。运行方式和视频对照表见 [README.zh.md](./README.zh.md)。

> 环境验证：Node v26.8.2，`cordis@4.0.0-rc.6`，`typescript@6.0.3`。

---

## 01 一切皆插件 · `01-plugin-tree.ts`

**这一步看到什么**：`root.plugin()` 返回时插件还没执行，状态是 `LOADING`；`apply` 打印出现在 `2) root.plugin() returned` 之后。

**核心知识点**

1. **插件就是「拿到 `(ctx, config)` 的一段代码」，有三种写法，Cordis 一视同仁。**
   - 普通函数（`child`）
   - 带 `apply` 方法的对象（`parent`）
   - `class`（`Counter`，构造函数就是 `apply`）
   - 定义本身是静态代码；每次调用 `ctx.plugin(plugin, config)` 才是一次真正的安装。

2. **什么是 `Fiber`？**
   - `pathOf` 是函数，`fiber` 是对象。
   - 打个比方：插件代码是「岗位说明书」，每次调用 `root.plugin()` 安装时，Cordis 会为**本次任职**新建一份独立编号的「任职档案袋」，这就是 `Fiber`（记录本次安装的状态、配置、依赖与清理账单）。哪怕同一份插件安装两次，也会得到两份不同的 `Fiber`。
   - 同时，Cordis 会给它派生一张专属「工作台」——子 `Context`（即 `ctx`）。

3. **每个插件拿到的都是自己的子 `ctx`，所有节点连成一棵插件树。**
   - `parent` 中 `ctx === root` 为 `false`。
   - `fiber.parent` 指向父级 `Context`，`fiber.parent.fiber` 才是父级 `Fiber`；顺着它一路往上走，就能拼出 `root > parent > child`。这棵树的威力在实验 04 卸载清理时完整体现。

4. **`ctx.plugin()` 只登记，不立即执行；`apply` 被推迟到一个微任务之后。**
   - Cordis 内部 `_reload()` 在执行插件前会先 `await Promise.resolve()`。
   - 所以返回瞬间 `fiber.state` 为 `LOADING`，不能在 `ctx.plugin(x)` 下一行就假设它已生效。

---

## 02-1 `emit` 与 `parallel` · `02-1-emit-parallel.ts`

**这一步看到什么**：`emit` 之后调用方立刻往下走，慢 listener 在 `+54ms` 才完成；`await parallel` 耗时约 `80ms`，等于最慢那个 listener（不是 `50 + 80`）；同步 listener 抛错时，错误直接抛给调用方，排在它后面的 `[late]` 被跳过。

**核心知识点**

1. **`emit` 与 `parallel` 底层都是按顺序 `.map()` 依次派发。**
   - `emit(...args)`：调用每个 listener 就立刻返回，不等待 Promise。
   - `parallel(...args)`：同样依次调用，再用 `await Promise.all(...)` 等待所有 Promise 完成。
   - 热路径通知（不能卡 I/O）适合 `emit`；需要等全部监听者落盘或收尾的检查点适合 `parallel`。

2. **同步抛错会中断后续 listener。**
   - 因为 `emit` 底层是一个普通 `.map()` 循环，当 `buggy` 同步 `throw new Error('boom')` 时，异常直接冒给调用方，排在它后面的 `late` 不会执行；但排在它前面已经启动的异步慢 listener 仍会继续跑完。
   - 如果是**异步** listener 抛错，`emit` 本身不会感知，未捕获的 rejection 可能导致进程退出，因此异步 listener 应自行 `try/catch`。

3. **为什么必须在 `emit` 前等插件启动完成？**
   - 呼应实验 01：如果刚写完 `root.plugin(...)` 就立刻同步 `root.emit(...)`，此时插件还在 `LOADING`、listener 还没挂上去，事件会直接落空。

---

## 02-2 `waterfall` · `02-2-waterfall.ts`

**这一步看到什么**：正常调用时 `before` 日志从外往里打印，`after` 日志从里往外打印，最终拿到 `"RAN LS -LA"`；`guard` 否决那次，`[normalize]` 和 `[core]` 都没有执行，调用方拿到 `"denied by guard"`。

**核心知识点**

1. **`waterfall` 是带回程路线的多层关卡（洋葱模型）。**
   - 底层逻辑极其简洁：取出 listener 队列，把最后一个参数弹出来作为最内层 `inner`，每次调用 `next()` 就从队首取出下一个 listener，队列空了就执行 `inner`。
   - 先注册的 listener 在最外层，进门从外往里、出门从里往外。

2. **不调用 `next()` 就是短路。**
   - `guard` 发现 `rm` 开头直接 `return 'denied by guard'`，更内层的 `normalize` 和 `core` 都不会执行，外层的 `logger` 仍能拿到这个返回值。
   - 否决权限只是短路的一种用法，缓存命中直接返回也是同样机制。

3. **`next()` 不接收参数。**
   - 想修改输入，只能改共享对象（例如修改 `job.cmd`）；想修改输出，就对 `await next()` 的返回值做转换后再返回。
   - `waterfall` 也不局限于 `async` 函数，同步返回值或返回流对象同样适用。

---

## 03 `Service` 与 `inject` · `03-service-inject.ts`

**这一步看到什么**：`consumer` 先注册，状态一直停在 `PENDING`；没声明 `inject` 的 `careless` 读取 `ctx.greeter` 直接抛错；`Greeter` 注册后，`consumer` 立刻自动启动并打印问候语。

**核心知识点**

1. **四个角色各司其职**：
   - `declare module 'cordis' { interface Context { greeter: Greeter } }`：**编译期**告诉 TypeScript，`ctx.greeter` 的类型是 `Greeter`。
   - `super(ctx, 'greeter')`：**运行时**把当前服务实例以 `'greeter'` 为键挂载到 Cordis 上。
   - `inject: ['greeter']`：**运行时**声明依赖条件与访问许可——依赖没到时插件停在 `PENDING`，不执行 `apply`。
   - `ctx.greeter`：通过当前工作台读取服务。

2. **`Service` 本质上仍然是一个 class 插件。**
   - `root.plugin(Greeter, { prefix: 'Hello' })` 和 `root.plugin({ name, apply })` 一样，都是向插件体系安装一个插件，构造函数的第二个参数就是插件 `config`。

3. **依赖关系自动驱动启动顺序。**
   - 即使 `consumer` 先注册、`Greeter` 后注册，Cordis 也会在服务就绪瞬间把 `consumer` 从 `PENDING` 推进到 `LOADING → ACTIVE`。
   - 没声明 `inject` 就硬读 `ctx.greeter`，Cordis 会直接抛出 `cannot get property "greeter" without inject`。

---

## 04 `effect` 与 `dispose` · `04-effect-dispose.ts`

**这一步看到什么**：`register('echo')` 打印的 `this.ctx.fiber.name` 是调用方 `tool-a` 而不是 `toolbox`；`toolA.dispose()` 按注册逆序自动清理了 listener、工具项与自定义 effect；卸载 `Toolbox` 后 `tool-b` 退回 `PENDING`，重新 `root.plugin(Toolbox)` 后 `tool-b` 自动复活，而 `tool-a` 保持 `DISPOSED` 不恢复。

**核心知识点**

1. **`effect` 就是「立即执行 + 往当前 Fiber 记一笔退场清理账」。**
   - 插件卸载（`dispose`）时，记在它 Fiber 上的所有清理函数会按**注册逆序**自动执行。
   - `ctx.on(...)` 内部也是一个 `effect`，所以卸载时事件监听器会自动移除，不需要手动 `off`。

2. **服务方法里的 `this.ctx` 就像「领服务时附带的记账卡」。**
   - 插件通过 `ctx.toolbox` 拿到的是 Cordis 包装的代理对象，调用 `register()` 时，方法里的 `this.ctx` 绑定的是取得该服务代理的 `Context` 所属 Fiber。
   - 因此 `Toolbox.register('echo')` 不需要传「谁注册的」参数，副作用自动记在 `tool-a` 账上。

3. **看清两层关系，就懂为什么重装 `Toolbox` 后只恢复了 `tool-b`**：
   - **插件树关系**：`Toolbox`、`tool-a`、`tool-b` 都是挂在 `root` 下的**兄弟节点**（不是父子关系）。
   - **服务依赖关系**：`tool-a` 和 `tool-b` 通过 `inject` 依赖 `Toolbox`。
   - `toolA.dispose()` 把 `tool-a` 的安装档案彻底销毁并移出了注册表，它已经不在树上了；而卸载 `Toolbox` 只是让 `tool-b` 的依赖暂时消失、退回 `PENDING`，所以重装 `Toolbox` 后 `tool-b` 会重新触发 `apply`，`tool-a` 则不会复活。

4. **两个常见坑**：
   - 不要把自定义服务命名为 `registry`（会和 Cordis 内置 `ctx.registry` 冲突）。
   - 卸载服务要调用 `const fiber = root.plugin(Toolbox)` 返回的 `fiber.dispose()`，不要用 `root.toolbox.ctx.fiber.dispose()`（那会拿到 `root` 自己的 Fiber，把整棵树卸掉）。

---

<a id="ts-syntax-notes"></a>

## 番外：读懂源码里的 TypeScript 写法与运行报错

1. **为什么 `declare module 'cordis'` 不会覆盖原库类型？**
   - 这是 TypeScript 的**模块声明合并（Module Augmentation）**：往已有模块里的同名 `interface Events` / `interface Context` 追加字段，运行时完全被擦除，不会产生任何 JS 代码。
2. **为什么 `'demo/execute'(job: Job, next: () => Promise<string>): Promise<string>` 合法？**
   - 在 TypeScript 的 `interface` 中，方法名可以是带引号的字符串字面量（常用于包含 `/`、`-` 等不能直接当标识符的事件名）。
3. **为什么直接执行 `node 03-service-inject.ts` 会报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`，而 `node --import tsx` 正常？**
   - `03-service-inject.ts` 写了 `constructor(ctx: Context, public config: { prefix: string })`。
   - `public config` 是 TypeScript 的**参数属性**语法，编译后需要生成 `this.config = config` 这句额外的运行时赋值代码。
   - Node.js 原生执行 `.ts` 默认采用 **strip-only（仅剥离类型）** 模式，只删除类型注解、不做语法转译，因此会拒绝参数属性；`tsx` 会做完整转译，所以能够运行；`tsc --noEmit` 则只负责静态类型检查。
