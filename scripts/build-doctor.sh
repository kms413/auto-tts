#!/usr/bin/env bash
# Reports which auto-tts build every launch path would actually serve.
# Usage: ./scripts/build-doctor.sh
set -uo pipefail
MARKERS='splitIntoSubtitles|panel.text.label.subtitle|SoundSculpture|TimelineEditor'
row() { # $1 label, $2 package root
  local label="$1" root="$2" ver dist asset hit
  if [ ! -d "$root" ]; then printf '%-22s %-58s %s\n' "$label" "MISSING" "-"; return; fi
  ver="$(grep -m1 '"version"' "$root/package.json" 2>/dev/null | tr -dc '0-9.')"
  dist="$root/frontend/dist"
  asset="$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' "$dist/index.html" 2>/dev/null | head -1)"
  if grep -qE "$MARKERS" "$dist"/assets/*.js 2>/dev/null; then hit="NEW (has splitting)"; else hit="OLD (no splitting)"; fi
  printf '%-22s %-58s %-9s %-28s %s\n' "$label" "$root" "v$ver" "${asset:-<none>}" "$hit"
}
echo "launch path            package root                                               version   frontend bundle              verdict"
echo "------------------------------------------------------------------------------------------------------------------------------------------"
row "repo (correct)"      "/f/Projects/auto-tts"
row "bunx cache"          "/f/Library/Bun/cache/auto-tts@0.5.0@@registry.npmmirror.com@@@1"
row "npx cache"           "/f/Library/npm-cache/_npx/aadcb862a2e9c19d/node_modules/auto-tts"
row "desktop bundle"      "/f/Projects/auto-tts/desktop/dist/auto-tts/_internal"
echo
echo "PATH resolves 'auto-tts' -> $(command -v auto-tts || echo '<not found>')"
echo "listeners on 8000/8123   -> $( (ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null) | grep -cE ':(8000|8123)' )"
