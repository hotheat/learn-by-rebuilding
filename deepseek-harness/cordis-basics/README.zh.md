# cordis-basics

[English](README.md) | 中文

> 「从零重造 DeepSeek Harness」10 P 系列视频前半程（P1–P5，Cordis 基础）配套可运行实验代码。

一句话目标：通过 5 个最小、零额外业务依赖的 TypeScript 实验，逐层吃透 [Cordis](https://github.com/cordiverse/cordis) 的四大核心机制——**插件树与 Fiber、事件派发（`emit` / `parallel` / `waterfall`）、服务与依赖注入（`Service` + `inject`）、副作用与自动清理（`effect` + `dispose`）**。

详细文字讲义见 [GUIDE.zh.md](./GUIDE.zh.md)。

## 快速运行

环境要求：Node.js >= 22（本实验在 Node v26.8.2、Cordis `4.0.0-rc.6`、TypeScript `6.0.3` 下验证通过）。

```bash
npm install
npm run typecheck                       # Verify module augmentation and type inference

node --import tsx 01-plugin-tree.ts     # Ep 1: plugin tree and Fiber
node --import tsx 02-1-emit-parallel.ts # Ep 2: emit vs parallel
node --import tsx 02-2-waterfall.ts     # Ep 3: waterfall onion middleware
node --import tsx 03-service-inject.ts  # Ep 4: Service and inject
node --import tsx 04-effect-dispose.ts  # Ep 5: effect and dispose
```

> 为什么要用 `node --import tsx` 而不是直接 `node 03-service-inject.ts`？因为 `03` 使用了 TypeScript 的构造函数参数属性（`public config`），Node 原生 TypeScript strip-only 模式不支持该语法，需要 `tsx` 转译（详见 [GUIDE.zh.md](./GUIDE.zh.md#ts-syntax-notes)）。

## 系列视频与实验对照表

| 分 P | 主题与核心问题 | 对应实验文件 | B 站视频 |
| --- | --- | --- | --- |
| **P1** | 装一个插件，到底发生了什么？（插件树、Context 与 Fiber） | [01-plugin-tree.ts](./01-plugin-tree.ts) | [B 站观看（P1）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=1) |
| **P2** | 为什么发出去的事件没人收到 / 后面的没跑？（`emit` vs `parallel`） | [02-1-emit-parallel.ts](./02-1-emit-parallel.ts) | [B 站观看（P2）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=2) |
| **P3** | 谁能中途改掉或拦住一次调用？（`waterfall` 洋葱模型） | [02-2-waterfall.ts](./02-2-waterfall.ts) | [B 站观看（P3）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=3) |
| **P4** | 为什么服务没来，插件就不启动？（`Service` + `inject`） | [03-service-inject.ts](./03-service-inject.ts) | [B 站观看（P4）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=4) |
| **P5** | 为什么重装服务，只恢复了一个工具？（`effect` + `dispose`） | [04-effect-dispose.ts](./04-effect-dispose.ts) | [B 站观看（P5）](https://www.bilibili.com/video/BV1xg2yzTEhY?p=5) |
| **TS 附录** | 读懂源码里「怪怪的」TS 写法与运行报错（声明合并、字符串方法名、`node` vs `tsx`） | `02-1` / `02-2` / `03` | [文字讲义](./GUIDE.zh.md#ts-syntax-notes) |
