#!/usr/bin/env bash
# Run from docs/figures with Mermaid CLI and librsvg on PATH.
set -euo pipefail
cd "$(dirname "$0")"
for source in [0-9][0-9].mmd; do
  id="${source%.mmd}"
  mmdc -i "$source" -o "$id.svg" -c theme.json -b white
  # Preserve the spaces between Mermaid's separate word spans in native readers.
  sed 's/<svg id=/<svg xml:space="preserve" id=/' "$id.svg" > "$id.svg.tmp"
  mv "$id.svg.tmp" "$id.svg"
  rsvg-convert -b white -z 2 "$id.svg" -o "$id.png"
done
