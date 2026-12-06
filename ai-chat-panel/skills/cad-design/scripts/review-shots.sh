#!/usr/bin/env bash
# Render a design-review set with the Clanker preview: four clay views, an x-ray, a section and a validation report.
# Usage: review-shots.sh <model.step|stl|3mf|obj|glb> <outdir> [WxDxH expected size in mm]
# Env: SECTION=y:0.5 picks another section plane (axis:fraction); the default x:0.5 cuts across the first axis.
set -u
model="${1:-}"
out="${2:-}"
expect="${3:-}"
if [ -z "$model" ] || [ -z "$out" ] || [ ! -f "$model" ]; then
  echo "usage: review-shots.sh <model> <outdir> [WxDxH]" >&2
  exit 2
fi
if [ -x "$HOME/.clanker/clanker-preview" ]; then
  preview=("$HOME/.clanker/clanker-preview")
elif [ -f "$HOME/.clanker/clanker-preview.js" ]; then
  preview=(node "$HOME/.clanker/clanker-preview.js")
else
  echo "Clanker preview not found in ~/.clanker. Open Clanker Controller once so it writes the launcher." >&2
  exit 3
fi
mkdir -p "$out"
fail=0
shot() { # name, args...
  local name="$1"; shift
  if "${preview[@]}" render "$model" "$@" --out "$out/$name.png" >"$out/$name.log" 2>&1; then
    echo "ok   $out/$name.png"
  else
    echo "FAIL $name (see $out/$name.log)"; fail=1
  fi
}
shot iso     --view iso   --mode clay --crop-to-content --no-overlay
shot front   --view front --mode clay --crop-to-content --no-overlay
shot top     --view top   --mode clay --crop-to-content --no-overlay
shot right   --view right --mode clay --crop-to-content --no-overlay
shot xray    --view iso   --mode xray --crop-to-content --no-overlay
shot section --view iso   --mode clay --section "${SECTION:-x:0.5}" --crop-to-content --no-overlay
validate_args=(--require-watertight --json)
[ -n "$expect" ] && validate_args+=(--expect-size "$expect")
if "${preview[@]}" validate "$model" "${validate_args[@]}" >"$out/validate.json" 2>"$out/validate.err"; then
  echo "ok   $out/validate.json"
else
  echo "WARN validation reported problems: $out/validate.json"; fail=1
fi
exit $fail
