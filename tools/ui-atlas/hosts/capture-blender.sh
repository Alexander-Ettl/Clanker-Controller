#!/bin/bash
# Captures real Blender with the Clanker add-on panel, without opening a window on your desktop.
# Runs Blender inside a throwaway virtual KWin compositor; Blender saves its own window and quits.
# Usage: tools/ui-atlas/hosts/capture-blender.sh [out.png] [plain]
#   default out: site-v1-proposal/public/img/hosts/blender.png; with `plain` Blender runs without Clanker (the before picture).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
out="${1:-$root/site-v1-proposal/public/img/hosts/blender.png}"
[ "${2:-}" = plain ] && export CLANKER_PLAIN=1
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
unset DISPLAY
log="$(mktemp -d)"
kwin_wayland --virtual --no-lockscreen --no-global-shortcuts --no-kactivities --width 2560 --height 1440 --socket wayland-clanker > "$log/kwin.log" 2>&1 &
kpid=$!
trap 'kill $kpid 2>/dev/null || true' EXIT
sleep 3
WAYLAND_DISPLAY=wayland-clanker CLANKER_SHOT="$out" CLANKER_SHOT_DELAY="${CLANKER_SHOT_DELAY:-22}" LIBGL_ALWAYS_SOFTWARE=1 \
  timeout 90 blender --enable-event-simulate --factory-startup --window-geometry 0 0 2560 1440 \
  --python "$here/blender_clanker.py" > "$log/blender.log" 2>&1
echo "Saved $out (logs in $log)"
