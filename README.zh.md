# learn-by-rebuilding

[English](README.md) | 中文

通过**动手重造最小核心**来吃透工程框架与 AI Agent 运行时底层原理的配套代码仓。

每个主题目录下包含若干独立可运行的专题实验室（每个子目录对应一套系列教学视频与文字讲义），各子目录依赖独立，进入目录即可单独安装运行。

## 主题索引

| 主题目录 | 子项目 | 配套视频 / 状态 | 一句话简介 |
| --- | --- | --- | --- |
| `deepseek-harness/` | [cordis-basics](./deepseek-harness/cordis-basics/README.zh.md) | P1–P5 已发布（10 P 系列，P1–P5 为 Cordis 基础） | 从零掌握 Cordis 插件树、Fiber、`emit`/`parallel`/`waterfall`、`Service`/`inject` 与 `effect`/`dispose` |
| `deepseek-harness/` | [mini-agent](./deepseek-harness/mini-agent/README.zh.md) | P6–P8 已发布（10 P 系列，P6–P10 为最小 Agent 内核） | 基于 Cordis 复刻 DeepSeek Harness 最小 AI Agent：LLM 流与分块组装、Session、Prompt/工具闸门、Agent Loop 与 `cordis.yml` |
| `pi-roam/` | [pi-durable](./pi-roam/pi-durable/README.zh.md) | 阶段一 5 个实验已交付 | 拆解 `@earendil-works/pi-durable` 持久化执行模型并用 `node:sqlite` 复刻最小 durable Agent 运行时 |

## 使用方式

各子项目相互独立（可能使用不同包管理器或运行时版本），请直接进入目标子目录按其 `README.zh.md` 运行：

```bash
# Example: run a Cordis basics lab
cd deepseek-harness/cordis-basics
npm install
node --import tsx 01-plugin-tree.ts
```

## 许可证

[MIT](./LICENSE)
