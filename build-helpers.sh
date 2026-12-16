#!/bin/sh
# Builds the two small macOS helpers from their source, in an installed copy of the mods.
# Usage: sh build-helpers.sh [Herdr home, default ~/.config/herdr-app]
set -e
m="${1:-$HOME/.config/herdr-app}/mods"
swiftc -O -o "$m/sheet-tabs-guarded/bin/cmdwatch" "$m/sheet-tabs-guarded/bin/cmdwatch.swift"   # hold ⌘ to see the keys
swiftc -O -o "$m/reply-quote/bin/clip" "$m/reply-quote/bin/clip.swift"                         # Reply's Insert keeps your clipboard
echo "Built cmdwatch and clip in $m"
