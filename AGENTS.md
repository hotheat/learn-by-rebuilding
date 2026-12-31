# AGENTS.md

`learn-by-rebuilding` is a bilingual (English + Simplified Chinese) collection of self-contained, runnable labs for mastering engineering frameworks and AI agent runtimes by rebuilding their minimal core.

## Repository layout

- Each lab directory (e.g., `deepseek-harness/cordis-basics/`, `pi-roam/pi-durable/`) manages its own dependencies independently (`package.json`, lockfile, `tsconfig.json`). Do not add a root `package.json` or shared `node_modules`.
- Local video rendering workspaces and rendered `.mp4` outputs (e.g., `/canvas-explainer-video` bilingual builds) live under `<lab>/videos/` (gitignored and skipped by `scripts/verify-i18n.mjs`); publish only the final YouTube / Bilibili URLs in each lab's `README.md` / `README.zh.md`.
- `scripts/verify-i18n.mjs` is a zero-dependency Node ESM script that enforces bilingual doc pairing and code internationalization.
- `CLAUDE.md` symlinks `AGENTS.md`; edit `AGENTS.md` directly. Agent instruction files stay English-only and are excluded from bilingual pairing.

## Code, comments, and console output (`*.ts`)

- **All code, identifiers, comments, `console.log` labels, and `/* Expected output ... */` blocks are written in English.**
- Keep each `.ts` lab self-contained with the top teaching header (`// Lab ... / Background / Observe / Verify / Reference`), concise inline signpost comments, and a verified `/* Expected output ... */` block at the bottom.
- **Screen-recording friendly:** keep console output lines concise (~80–90 chars where practical) so both English YouTube and Chinese Bilibili recordings stay readable.
- **Style boundary:** keep code comments direct and concrete (explain intent, behavior, and non-obvious mechanics without filler). Teaching analogies are welcome in `GUIDE.md` / `GUIDE.zh.md`, not banned by this rule.
- **CJK guard:** `scripts/verify-i18n.mjs` rejects Han characters in `*.ts` files. If a lab intentionally uses Chinese text as test data or encoding input (e.g., UTF-8/FAT32/CHM labs), annotate that line with `// i18n-allow`.
- **Verify outputs and line numbers:** after editing any `.ts` file, run `typecheck` and execute the script to confirm its `/* Expected output ... */` block matches reality, then re-verify every `file:line` and `:line` reference in both `GUIDE.md` and `GUIDE.zh.md`.

## Bilingual documentation (`foo.md` + `foo.zh.md`)

- **Sibling pairs with equal authority:** every human-facing Markdown file is maintained as `foo.md` (English, default on GitHub) and `foo.zh.md` (Simplified Chinese) in the same directory. Author in either language first, then update the counterpart in the same commit/PR.
- **Language switcher:** place the switcher on the first non-empty line after H1:
  - English (`foo.md`): `English | [中文](foo.zh.md)`
  - Chinese (`foo.zh.md`): `[English](foo.md) | 中文`
- **Symmetrical, same-locale relative links:** English docs link explicitly to `.md` targets (e.g., `./deepseek-harness/cordis-basics/README.md`, `./GUIDE.md`); Chinese docs link explicitly to `.zh.md` targets (`./deepseek-harness/cordis-basics/README.zh.md`, `./GUIDE.zh.md`). Links to code files (`./01-plugin-tree.ts`) stay identical on both sides.
- **Cross-file anchors:** place an explicit ASCII `<a id="..."></a>` above any heading linked across files so fragments stay identical across languages.
- **External platform links may localize:** `README.md` may link YouTube videos while `README.zh.md` links Bilibili videos, keeping the same table structure.
- **Byte-identical fenced code blocks:** every fenced code block (info string and body, including comments inside shell/code fences and captured terminal outputs) must match byte-for-byte across `foo.md` and `foo.zh.md`.
- **Structure parity:** keep heading depths, heading counts, list structures, and table columns/rows aligned across pairs.
- **Chinese typography:** insert one half-width space between CJK text and Latin words/numerals (`每个 Fiber 注册 3 个 effect`), use full-width Chinese punctuation (`，。：；？！（）「」`), and address the reader as `你`.

## Terminology

Code identifiers (`Fiber`, `Service`, `Context`, `Entry`, `Document`, `AgentDoc`, `Registry`, `memo`, `park`, `waterfall`, `dispose`, `checkpoint`) stay in English in both languages. Keep recurring non-identifier terms consistent:

| English | Simplified Chinese | Notes |
| --- | --- | --- |
| agent runtime | Agent 运行时 | |
| append-only | 只追加 / 仅追加 | |
| atomic commit | 原子 commit / 原子提交 | |
| crash recovery | 崩溃恢复 | |
| durable execution | 持久化执行 | |
| idempotent | 幂等 | |
| module augmentation | 模块声明合并 | |
| plugin tree | 插件树 | |
| side effect | 副作用 | |
| walkthrough / guide | 讲义 / 讲解 | |

## Git and pull request workflow

- **Never commit to or push directly to `main`.** `main` is protected by a GitHub branch ruleset that blocks direct pushes, force pushes, and deletions, and requires passing CI checks before merge.
- For every change, branch from an up-to-date `origin/main` using a descriptive branch name (e.g. `docs/<topic>`, `feat/<topic>`, `fix/<topic>`), push the branch, and open a pull request into `main`.
- Merge only after all required GitHub Actions checks pass (`Verify i18n and bilingual docs` and lab typecheck/smoke runs). Merged head branches are deleted automatically.

## Verification

Before committing:

```sh
node scripts/verify-i18n.mjs
```

And inside each touched lab directory, run its `typecheck` (`npm run typecheck` or `pnpm run typecheck`) and execute every modified `.ts` lab script (`node --import tsx <file>.ts`).
