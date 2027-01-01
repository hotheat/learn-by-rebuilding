# learn-by-rebuilding

English | [中文](README.zh.md)

Companion code repository for mastering engineering frameworks and AI agent runtimes by **rebuilding their minimal core from scratch**.

Each topic directory contains self-contained, runnable lab series paired with walkthrough guides and companion videos. Every lab directory manages its own dependencies independently—enter a lab directory to install and run it directly.

## Topics

| Topic | Lab | Videos / Status | One-Line Summary |
| --- | --- | --- | --- |
| `deepseek-harness/` | [cordis-basics](./deepseek-harness/cordis-basics/README.md) | Ep 1–5 published (10-episode series, Ep 1–5 Cordis basics) | Master Cordis plugin trees, Fibers, `emit`/`parallel`/`waterfall`, `Service`/`inject`, and `effect`/`dispose` from scratch |
| `deepseek-harness/` | [mini-agent](./deepseek-harness/mini-agent/README.md) | Ep 6–8 published (10-episode series, Ep 6–10 minimal agent runtime) | Rebuild DeepSeek Harness's minimal AI agent on Cordis: streaming LLM & chunk assembly, sessions, prompts/tools, loop, and `cordis.yml` |
| `pi-roam/` | [pi-durable](./pi-roam/pi-durable/README.md) | Phase 1: 5 labs delivered | Dissect `@earendil-works/pi-durable`'s durable execution model and rebuild a minimal durable agent runtime on `node:sqlite` |

## Usage

Each lab is self-contained and may use a different package manager or runtime version. Enter the target lab directory and follow its `README.md`:

```bash
# Example: run a Cordis basics lab
cd deepseek-harness/cordis-basics
npm install
node --import tsx 01-plugin-tree.ts
```

## License

[MIT](./LICENSE)
