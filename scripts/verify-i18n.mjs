#!/usr/bin/env node
/**
 * Zero-dependency internationalization and bilingual-doc gate for learn-by-rebuilding.
 *
 * Enforces:
 * 1. Every in-scope Markdown file has a sibling `.md` / `.zh.md` pair.
 * 2. Language switcher line immediately follows H1 on both sides.
 * 3. Heading depth sequences and fenced code blocks match across each pair.
 * 4. Relative links resolve on disk, use explicit file paths (not directories),
 *    and stay within the same locale for paired Markdown targets.
 * 5. TypeScript lab files contain no Han characters unless exempted with `// i18n-allow`.
 * 6. Local `file.ts:line` and section-relative `:line` references in GUIDE docs
 *    point to valid line ranges inside their owning lab `.ts` file.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['.git', '.github', 'node_modules', 'videos'])
const EXCLUDED_MD_BASENAMES = new Set(['AGENTS.md', 'CLAUDE.md', 'LICENSE.md'])
const HAN_RE = /\p{Script=Han}/u

/** Walk repository files while skipping ignored directories and symlinks. */
function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      walkFiles(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

/**
 * Parse a Markdown file with an explicit fenced-code-block state machine.
 * Handles indented fences inside list items and ignores `#` comments inside fences.
 */
function parseMarkdown(content) {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const headings = []
  const fences = []
  const proseLines = []
  const htmlIds = new Set()

  let openFence = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNo = i + 1

    if (openFence) {
      const closeRe = new RegExp(`^\\s*${openFence.char}{${openFence.length},}\\s*$`)
      if (closeRe.test(line)) {
        const normalizedBody = openFence.lines
          .map((l) => (openFence.indent && l.startsWith(openFence.indent) ? l.slice(openFence.indent.length) : l))
          .join('\n')
        fences.push({
          info: openFence.info,
          body: normalizedBody,
          lineNo: openFence.lineNo,
        })
        openFence = null
      } else {
        openFence.lines.push(line)
      }
      continue
    }

    const fenceMatch = /^(\s*)(`{3,}|~{3,})([^\n]*)$/.exec(line)
    if (fenceMatch) {
      const [, indent, marker, rawInfo] = fenceMatch
      const char = marker[0]
      if (char === '~' || !rawInfo.includes('`')) {
        openFence = {
          indent,
          char,
          length: marker.length,
          info: rawInfo.trim(),
          lines: [],
          lineNo,
        }
        continue
      }
    }

    proseLines.push({ lineNo, text: line })

    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (headingMatch) {
      headings.push({
        depth: headingMatch[1].length,
        text: headingMatch[2],
        lineNo,
      })
    }

    for (const idMatch of line.matchAll(/<a\s+id="([^"]+)"\s*><\/a>/g)) {
      htmlIds.add(idMatch[1])
    }
  }

  return { headings, fences, proseLines, htmlIds, unclosedFence: openFence !== null }
}

/** Strip inline code spans so link/reference scanners ignore literal backtick examples where needed. */
function stripInlineCode(line) {
  return line.replace(/`[^`]*`/g, '')
}

/** Find the first non-empty prose line immediately following the first H1 heading. */
function findSwitcherLine(parsed) {
  const h1 = parsed.headings.find((h) => h.depth === 1)
  if (!h1) return null
  for (const entry of parsed.proseLines) {
    if (entry.lineNo <= h1.lineNo) continue
    if (entry.text.trim() === '') continue
    return entry
  }
  return null
}

/** Extract Markdown links [text](target) from a prose line outside inline code spans. */
function extractMarkdownLinks(line) {
  const cleaned = stripInlineCode(line)
  const links = []
  // Match standard links while ignoring image links prefixed with `!`.
  const re = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  for (const match of cleaned.matchAll(re)) {
    links.push(match[1])
  }
  return links
}

function isExternalUrl(target) {
  return /^(?:https?:|mailto:|tel:)/i.test(target)
}

function relPath(absPath) {
  return relative(REPO_ROOT, absPath).split('\\').join('/')
}

const errors = []
const allFiles = walkFiles(REPO_ROOT).sort()

// 1. Discover in-scope Markdown files and verify `.md` <-> `.zh.md` pairing.
const mdFiles = allFiles.filter((f) => f.endsWith('.md') && !EXCLUDED_MD_BASENAMES.has(basename(f)))
const mdSet = new Set(mdFiles)
const enFiles = []

for (const file of mdFiles) {
  if (file.endsWith('.zh.md')) {
    const enCounterpart = file.slice(0, -'.zh.md'.length) + '.md'
    if (!mdSet.has(enCounterpart)) {
      errors.push(`[pair] Orphan Chinese doc without English counterpart: ${relPath(file)}`)
    }
  } else {
    enFiles.push(file)
    const zhCounterpart = file.slice(0, -'.md'.length) + '.zh.md'
    if (!mdSet.has(zhCounterpart)) {
      errors.push(`[pair] Missing Chinese counterpart for ${relPath(file)} (expected ${relPath(zhCounterpart)})`)
    }
  }
}

const parsedCache = new Map()
function getParsed(absPath) {
  if (!parsedCache.has(absPath)) {
    parsedCache.set(absPath, parseMarkdown(readFileSync(absPath, 'utf8')))
  }
  return parsedCache.get(absPath)
}

// 2–4. Check switchers, heading & fence parity, and relative links for every complete pair.
for (const enFile of enFiles) {
  const zhFile = enFile.slice(0, -'.md'.length) + '.zh.md'
  if (!mdSet.has(zhFile)) continue

  const enParsed = getParsed(enFile)
  const zhParsed = getParsed(zhFile)

  if (enParsed.unclosedFence) errors.push(`[markdown] Unclosed code fence in ${relPath(enFile)}`)
  if (zhParsed.unclosedFence) errors.push(`[markdown] Unclosed code fence in ${relPath(zhFile)}`)

  // Switcher check
  const enBase = basename(enFile)
  const zhBase = basename(zhFile)
  const expectedEnSwitcher = `English | [中文](${zhBase})`
  const expectedZhSwitcher = `[English](${enBase}) | 中文`

  const enSwitcher = findSwitcherLine(enParsed)
  if (!enSwitcher || enSwitcher.text.trim() !== expectedEnSwitcher) {
    errors.push(
      `[switcher] ${relPath(enFile)}: expected "${expectedEnSwitcher}" immediately after H1, got ${JSON.stringify(enSwitcher?.text ?? null)}`,
    )
  }

  const zhSwitcher = findSwitcherLine(zhParsed)
  if (!zhSwitcher || zhSwitcher.text.trim() !== expectedZhSwitcher) {
    errors.push(
      `[switcher] ${relPath(zhFile)}: expected "${expectedZhSwitcher}" immediately after H1, got ${JSON.stringify(zhSwitcher?.text ?? null)}`,
    )
  }

  // Heading depth parity
  const enDepths = enParsed.headings.map((h) => h.depth)
  const zhDepths = zhParsed.headings.map((h) => h.depth)
  if (enDepths.join(',') !== zhDepths.join(',')) {
    errors.push(
      `[structure] Heading depth mismatch between ${relPath(enFile)} [${enDepths.join(',')}] and ${relPath(zhFile)} [${zhDepths.join(',')}]`,
    )
  }

  // Fenced code block byte-exact parity
  if (enParsed.fences.length !== zhParsed.fences.length) {
    errors.push(
      `[fences] Code block count mismatch: ${relPath(enFile)} has ${enParsed.fences.length}, ${relPath(zhFile)} has ${zhParsed.fences.length}`,
    )
  } else {
    for (let i = 0; i < enParsed.fences.length; i++) {
      const a = enParsed.fences[i]
      const b = zhParsed.fences[i]
      if (a.info !== b.info || a.body !== b.body) {
        errors.push(
          `[fences] Code block #${i + 1} differs between ${relPath(enFile)}:${a.lineNo} and ${relPath(zhFile)}:${b.lineNo}`,
        )
      }
    }
  }

  // Relative link validation on both sides
  for (const [docFile, parsed, isZh, switcherLineNo] of [
    [enFile, enParsed, false, enSwitcher?.lineNo ?? -1],
    [zhFile, zhParsed, true, zhSwitcher?.lineNo ?? -1],
  ]) {
    for (const { lineNo, text } of parsed.proseLines) {
      if (lineNo === switcherLineNo) continue
      for (const rawTarget of extractMarkdownLinks(text)) {
        if (isExternalUrl(rawTarget) || rawTarget.startsWith('#')) continue
        const [pathPart, fragment] = rawTarget.split('#')
        const resolvedTarget = resolve(dirname(docFile), pathPart)
        if (!existsSync(resolvedTarget)) {
          errors.push(`[links] Broken relative link "${rawTarget}" in ${relPath(docFile)}:${lineNo}`)
          continue
        }
        const stat = statSync(resolvedTarget)
        if (stat.isDirectory()) {
          if (existsSync(join(resolvedTarget, 'README.md'))) {
            errors.push(
              `[links] Directory link "${rawTarget}" in ${relPath(docFile)}:${lineNo} should point explicitly to README.${isZh ? 'zh.md' : 'md'}`,
            )
          }
          continue
        }
        if (mdSet.has(resolvedTarget)) {
          if (isZh && !resolvedTarget.endsWith('.zh.md')) {
            errors.push(
              `[links] Chinese doc ${relPath(docFile)}:${lineNo} links to English doc "${rawTarget}" instead of its .zh.md counterpart`,
            )
          } else if (!isZh && resolvedTarget.endsWith('.zh.md')) {
            errors.push(
              `[links] English doc ${relPath(docFile)}:${lineNo} links to Chinese doc "${rawTarget}" instead of its .md counterpart`,
            )
          }
          if (fragment && /^[a-z0-9-]+$/i.test(fragment)) {
            const targetParsed = getParsed(resolvedTarget)
            const headingSlugs = new Set(
              targetParsed.headings.map((h) =>
                h.text
                  .toLowerCase()
                  .replace(/[^\w\s-]/g, '')
                  .trim()
                  .replace(/\s+/g, '-'),
              ),
            )
            if (!targetParsed.htmlIds.has(fragment) && !headingSlugs.has(fragment.toLowerCase())) {
              errors.push(
                `[links] Anchor "#${fragment}" not found in target ${relPath(resolvedTarget)} (referenced from ${relPath(docFile)}:${lineNo})`,
              )
            }
          }
        }
      }
    }
  }
}

// 5. Verify `.ts` files contain no unexpected Han characters (`// i18n-allow` exempts a line).
const tsFiles = allFiles.filter((f) => f.endsWith('.ts'))
const tsLineCounts = new Map()

for (const tsFile of tsFiles) {
  const lines = readFileSync(tsFile, 'utf8').replace(/\r\n/g, '\n').split('\n')
  tsLineCounts.set(tsFile, lines.length)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (HAN_RE.test(line) && !line.includes('// i18n-allow')) {
      errors.push(`[ts-i18n] Unexpected CJK text in ${relPath(tsFile)}:${i + 1} (add "// i18n-allow" if intentional test data)`)
    }
  }
}

// 6. Verify local `file.ts:line` and section-relative `:line` bounds in GUIDE docs.
for (const docFile of mdFiles) {
  const base = basename(docFile)
  if (base !== 'GUIDE.md' && base !== 'GUIDE.zh.md') continue

  const parsed = getParsed(docFile)
  const docDir = dirname(docFile)
  let currentSectionTs = null

  for (const { lineNo, text } of parsed.proseLines) {
    const headingMatch = /^#{2,6}\s+.*`([^`]+\.ts)`/.exec(text)
    if (headingMatch) {
      const candidate = resolve(docDir, headingMatch[1])
      currentSectionTs = existsSync(candidate) ? candidate : null
    }

    for (const codeSpan of text.matchAll(/`([^`]+)`/g)) {
      const span = codeSpan[1]
      // Explicit file:line-line(, line-line)*
      const explicitMatch = /^([\w./-]+\.ts):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)$/.exec(span)
      if (explicitMatch) {
        const [, refFile, rangesStr] = explicitMatch
        const absRef = resolve(docDir, refFile)
        // Skip external upstream repo references such as `pi-durable/src/...`
        if (!existsSync(absRef)) continue
        const maxLine = tsLineCounts.get(absRef) ?? readFileSync(absRef, 'utf8').split('\n').length
        for (const range of rangesStr.split(',')) {
          const [startStr, endStr] = range.trim().split('-')
          const start = Number(startStr)
          const end = endStr ? Number(endStr) : start
          if (start < 1 || end < start || end > maxLine) {
            errors.push(
              `[line-ref] Out-of-bounds line reference "${span}" in ${relPath(docFile)}:${lineNo} (${relPath(absRef)} has ${maxLine} lines)`,
            )
          }
        }
        continue
      }

      // Section-relative shorthand `:line` or `:start-end`
      const shortMatch = /^:(\d+(?:-\d+)?)$/.exec(span)
      if (shortMatch && currentSectionTs) {
        const maxLine = tsLineCounts.get(currentSectionTs) ?? readFileSync(currentSectionTs, 'utf8').split('\n').length
        const [startStr, endStr] = shortMatch[1].split('-')
        const start = Number(startStr)
        const end = endStr ? Number(endStr) : start
        if (start < 1 || end < start || end > maxLine) {
          errors.push(
            `[line-ref] Out-of-bounds shorthand "${span}" in ${relPath(docFile)}:${lineNo} (${relPath(currentSectionTs)} has ${maxLine} lines)`,
          )
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`verify-i18n failed with ${errors.length} error(s):\n`)
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

console.log(
  `verify-i18n passed (${enFiles.length} bilingual doc pairs, ${tsFiles.length} TypeScript lab files).`,
)
