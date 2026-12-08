#!/usr/bin/env bash
# Fetches the Model Context Tool Inspector (an extension by Google's Chrome
# team, Apache-2.0) from its source into .chrome/extensions/inspector and
# builds the Gemini library it bundles. scripts/browser.sh loads it unpacked,
# which Chrome for Testing allows from the command line.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
dest="$here/.chrome/extensions/inspector"
rm -rf "$dest"
mkdir -p "$(dirname "$dest")"
git clone --depth 1 --quiet https://github.com/beaufortfrancois/model-context-tool-inspector "$dest"
(cd "$dest" && npm install --no-audit --no-fund >/dev/null)
echo "Inspector $(sed -n 's/.*"version": "\(.*\)".*/\1/p' "$dest/manifest.json") in .chrome/extensions/inspector"
