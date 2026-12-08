#!/usr/bin/env bash
# Opens the project's own Chrome (npm run chrome) with WebMCP switched on, a
# profile of its own under .chrome/, and the extensions that are there: the
# Model Context Tool Inspector (npm run inspector) and Google's example agent
# (npm run agent).
#
#   scripts/browser.sh [url]        (default: http://localhost:8765/)
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
chrome=$(ls -d "$here"/.chrome/chrome/*/chrome-linux64/chrome 2>/dev/null | sort -V | tail -1)
[ -x "$chrome" ] || { echo "no Chrome under .chrome/: run npm run chrome" >&2; exit 1; }

flags=(
  --user-data-dir="$here/.chrome/profile"
  # chrome://flags/#enable-webmcp-testing, by its feature names.
  --enable-features=WebMCPTesting,WebMCP
  --no-first-run
  --no-default-browser-check
)
extensions=()
inspector="$here/.chrome/extensions/inspector"
agent="$here/.chrome/extensions/agent/dist"
[ -f "$inspector/js-genai.js" ] && extensions+=("$inspector")
[ -f "$agent/manifest.json" ] && extensions+=("$agent")
if [ ${#extensions[@]} -gt 0 ]; then
  flags+=(--load-extension="$(IFS=,; echo "${extensions[*]}")")
fi

exec "$chrome" "${flags[@]}" "${1:-http://localhost:8765/}"
