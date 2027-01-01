#!/usr/bin/env bash
# The three checks to rerun before any push to a public remote (CONTRIBUTING.md).
# Each must come back clean; the script exits 1 if any does not.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
fail=0

bad=$(git ls-files | grep -E '^(out/|eval/results/)|\.jsonl$' | grep -v '^test/fixtures/' || true)
if [ -n "$bad" ]; then echo "✗ built or recorded files are tracked:"; echo "$bad"; fail=1; else echo "✓ nothing built or recorded is tracked"; fi

# Your own names, companies and other projects: the literal terms in your
# untracked redact.json, which you keep for redaction anyway. The voice
# check's first line is its author's approved credit, like the licence.
if [ -f redact.json ] && command -v node >/dev/null; then
  terms=$(node -e 'const t=require("./redact.json").terms||[];console.log(t.filter(s=>s.trim().length>=3).map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|"))')
  if [ -n "$terms" ]; then
    hits=$(git grep -n -i -E "$terms" -- ':!package-lock.json' ':!LICENSE' ':!package.json' ':!.github/' ':!.claude-plugin/' ':!plugin/.claude-plugin/' ':!tools/publish/' | grep -v -E '[a-z]+/makingof|^prompts/voice-check\.md:1:|^README\.md:[0-9]+:shared under the same licence by its author, [A-Z][a-z]+ [A-Z][a-z]+\.' || true)
    if [ -n "$hits" ]; then echo "✗ terms from redact.json appear in the tree:"; echo "$hits" | head -20; fail=1; else echo "✓ no term from redact.json in the tree"; fi
  fi
else
  echo "! no redact.json here, so personal names were not checked"
fi

if command -v gitleaks >/dev/null; then
  if gitleaks detect --source . --redact --no-banner >/dev/null 2>&1; then echo "✓ gitleaks: no leaks in the history"; else echo "✗ gitleaks found a possible secret: gitleaks detect --source . --redact"; fail=1; fi
else
  echo "✗ gitleaks is not installed, so secrets were not scanned"; fail=1
fi
exit $fail
