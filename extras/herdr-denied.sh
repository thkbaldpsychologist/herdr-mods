#!/bin/sh
# Claude Code PermissionDenied hook (auto mode blocked a tool call): log it for Herdr, approve nothing.
# One JSON line per denial in ~/.herdr-bus/denials.jsonl; Herdr shows it with an Approve & retry button.
dir="$HOME/.herdr-bus"; mkdir -p "$dir" 2>/dev/null
event="$(cat | tr -d '\n')"
[ -n "$event" ] || exit 0
printf '{"ts":%s000,"terminal":"%s","host":"%s","event":%s}\n' "$(date +%s)" "${HC_TERMINAL_ID:-}" "$(hostname -s 2>/dev/null)" "$event" >> "$dir/denials.jsonl" 2>/dev/null
exit 0
