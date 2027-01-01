#!/bin/sh
# At the end of a session: if its project asked for its sessions to be kept,
# copy this one into makingof's archive so Claude Code's 30-day cleanup cannot
# take it. A long transcript takes longer to copy than a hook may run, so the
# copy carries on in the background.
command -v makingof >/dev/null 2>&1 || exit 0
input=$(cat)
path=$(printf '%s' "$input" | sed -n 's/.*"transcript_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
dir=$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
[ -n "$path" ] && [ -f "$path" ] && [ -n "$dir" ] || exit 0
while :; do
  if [ -f "$dir/.makingof/config.json" ]; then
    grep -q '"keep":[[:space:]]*true' "$dir/.makingof/config.json" || exit 0
    (makingof keep "$path" >/dev/null 2>&1 &)
    exit 0
  fi
  [ "$dir" = "/" ] && exit 0
  dir=$(dirname "$dir")
done
