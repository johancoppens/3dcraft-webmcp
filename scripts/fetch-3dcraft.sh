#!/usr/bin/env bash
# Fetches a 3DCraft web build from its GitHub release into vendor/3dcraft-web
# and writes craft3d.json, which names the hashed files for the page.
#
#   scripts/fetch-3dcraft.sh [version]        (default: 0.3.1)
#   scripts/fetch-3dcraft.sh --zip <file>     (a zip from `cargo xtask package --formats web`)
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
dest="$here/vendor/3dcraft-web"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [ "${1:-}" = "--zip" ]; then
  zip=$(realpath "$2")
else
  version=${1:-0.3.1}
  base="https://github.com/johancoppens/3dcraft/releases/download/v$version"
  name="3dcraft-web-$version.zip"
  curl -fsSL -o "$work/$name" "$base/$name"
  curl -fsSL -o "$work/SHA256SUMS.txt" "$base/SHA256SUMS.txt"
  (cd "$work" && grep " $name\$" SHA256SUMS.txt | sha256sum -c -)
  zip="$work/$name"
fi

mkdir "$work/out"
unzip -q "$zip" -d "$work/out"
site=$(find "$work/out" -mindepth 1 -maxdepth 1 -type d -name '3dcraft-web-*')
[ -d "$site" ] || { echo "no 3dcraft-web-* folder in $zip" >&2; exit 1; }

js=$(cd "$site" && ls craft3d-web-*.js | grep -v _bg)
wasm=$(cd "$site" && ls craft3d-web-*_bg.wasm)
worker=$(cd "$site" && ls craft3d-worker-*.js)
version=$(basename "$site" | sed 's/^3dcraft-web-//')
printf '{"version": "%s", "js": "%s", "wasm": "%s", "worker": "%s"}\n' \
  "$version" "$js" "$wasm" "$worker" > "$site/craft3d.json"

rm -rf "$dest"
mkdir -p "$(dirname "$dest")"
mv "$site" "$dest"
echo "3DCraft web $version in vendor/3dcraft-web"
