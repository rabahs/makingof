#!/bin/sh
# At the start of a session: if this project has never been asked, ask once
# whether to keep a making-of record. Silent when makingof is not installed,
# when the project already answered, or when the user said never to ask.
command -v makingof >/dev/null 2>&1 || exit 0
home=${MAKINGOF_HOME:-$HOME/.makingof}
[ -f "$home/never-ask" ] && exit 0
input=$(cat)
dir=$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
[ -n "$dir" ] || dir=$(pwd)
while :; do
  # Answered about a record. A config that only says to keep sessions still asks.
  [ -f "$dir/.makingof/config.json" ] && grep -q '"record"' "$dir/.makingof/config.json" && exit 0
  [ -f "$dir/.makingof/config.json" ] && break
  [ -d "$dir/.git" ] && break
  [ "$dir" = "/" ] && break
  dir=$(dirname "$dir")
done
echo "makingof is installed. If this session starts or continues a project the user may want to show or teach from later, ask them once whether to keep a making-of record (stills, clips, or off) and run: makingof init --project --level <their answer>. If they never want to be asked, run: makingof init --project --level never. Do not ask again in this project after that."
