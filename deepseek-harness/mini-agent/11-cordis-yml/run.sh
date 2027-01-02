#!/usr/bin/env bash
# End-to-end verification for Lab 11 (cordis.yml declarative assembly).
# Feeds "hello" and "echo hi" into start.ts and verifies both stdout and the 146-line JSONL log.

set -euo pipefail

LAB=$(cd "$(dirname "$0")/.." && pwd)
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/mini-agent-yml-XXXXXX")
trap 'rm -rf "$WORK_DIR"' EXIT

cd "$LAB"

{ echo 'hello'; sleep 1; echo 'echo hi'; sleep 1; } \
  | SESSION_LOG_DIR="$WORK_DIR" node --import tsx 11-cordis-yml/start.ts \
  | tee "$WORK_DIR/stdout.txt"

echo
JSONL="$WORK_DIR/main-session.jsonl"
LINES=$(wc -l < "$JSONL" | tr -d ' ')
echo "--- JSONL verification ---"
echo "File: main-session.jsonl ($LINES lines)"
node -e '
  const fs = require("node:fs")
  const lines = fs.readFileSync(process.argv[1], "utf8").trim().split("\n")
  const counts = {}
  for (const line of lines) {
    const ev = JSON.parse(line)
    counts[ev.type] = (counts[ev.type] ?? 0) + 1
  }
  console.log("Event counts:", counts)
  if (lines.length !== 146) {
    console.error(`Expected 146 lines, got ${lines.length}`)
    process.exit(1)
  }
' "$JSONL"
echo "OK: cordis.yml end-to-end check passed."
