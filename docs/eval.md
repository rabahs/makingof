# Checking it: the evaluation loop

`npm run eval` is a developer tool. It reads real sessions on your machine,
needs a headless-capable Chrome (macOS and Linux paths are found
automatically; set `MAKINGOF_CHROME` otherwise), and with `--install` or
`--judge` spends model calls through your own Claude Code login. It never runs
in CI for those reasons.

Quality claims here are backed by a loop that can be run, not by reading the
code. `npm run eval` builds the article and the playback for six real sessions
on this machine, renders both in headless Chrome with an error listener
installed before the page's own script, and checks what a reader would see
against a short contract: the script ran, no harness text or identity leaked,
counts agree in number, only shell commands are drawn as commands, every cap
says what it hides, every quote is verbatim, every milestone has prose. Each
failure is reported with the exact offending text. `--install` adds the
stranger's path: pack the tarball, install it into an empty prefix, run every
command, start the server and fetch every page. `--judge` has a model read each
article as a non-programmer and score it on a fixed rubric, quoting the
passages it marks down. `--engine claude-code` judges the version worth showing
anyone.

Every run writes `eval/results/<time>.json` and `eval/results/latest.md`, and
says what changed since the previous run. The first run found 35 failures
across six sessions; the mechanical ones are the kind a reader notices and a
test suite on synthetic fixtures never would. Those files are local only: they
embed real session content.

## Adding a check

Checks live in `eval/checks.ts`. Each one reads the built article and
playback, their rendered text, or the redaction report, and calls `add(check,
severity, evidence, view)` with the exact text that failed. Prefer evidence a
reader could point at on the page over a count. Interface labels that repeat
by design are listed in `UI_LABELS` so the repetition check ignores them.

The reader judge in `eval/judge.ts` reads only what a reader sees: the
visible-only render removes hidden elements and the bodies of closed folds
before the dump. It varies by about a point per page between runs, so compare
sub-scores across several rounds before believing a move.

## Modes

`npm run eval -- --mode learn` (or `deep`) builds and writes every page for
that mode and has the judge read as that mode's reader: a first-year
engineering student for learn, a senior engineer for deep. Learn pages
written by a model must show how the problem was broken down
(`decomposition-present`) and ask questions their own steps answer
(`predict-has-answer`); deep pages are exempt from `default-page-is-prose`.
