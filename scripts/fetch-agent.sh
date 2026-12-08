#!/usr/bin/env bash
# Fetches Google's example agent extension (GoogleChromeLabs/webmcp-extension,
# Apache-2.0) into .chrome/extensions/agent and builds it. Its small local
# server asks a model (Gemini, OpenAI, Anthropic, Ollama, or any server with an
# OpenAI-style API through OPENAI_BASE_URL); the side panel runs the tools the
# model calls on the page. Settings: .chrome/extensions/agent/.env (kept when
# fetched again).
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
dest="$here/.chrome/extensions/agent"
kept=$(mktemp)
trap 'rm -f "$kept"' EXIT
[ -f "$dest/.env" ] && cp -p "$dest/.env" "$kept"
rm -rf "$dest"
mkdir -p "$(dirname "$dest")"
git clone --depth 1 --quiet https://github.com/GoogleChromeLabs/webmcp-extension "$dest"
if [ -s "$kept" ]; then cp -p "$kept" "$dest/.env"; else cp "$dest/.env.example" "$dest/.env"; fi
chmod 600 "$dest/.env"
# One run per tool call, and a later "Keep going?" (see the script).
python3 "$here/scripts/patch-agent.py" "$dest"
(cd "$dest" && npm install --no-audit --no-fund >/dev/null && npm run build >/dev/null)
echo "agent extension in .chrome/extensions/agent (settings: .env there; server: npm run agent-server)"
