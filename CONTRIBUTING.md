# Contributing

Thank you for looking. This is a small project with firm rules, most of them
learned from real bugs; they are written down in `AGENTS.md`, which is for
anyone changing the code, with or without Claude.

## Setting up

```bash
git clone https://github.com/rabahs/makingof.git && cd makingof
npm install
npm test            # synthetic fixtures only
npm run typecheck
npm run cli -- --help
```

Node 22 or newer (`.nvmrc`). `npm run cli -- <command>` runs the source
without compiling; `npm link` gives you the `makingof` command.

## The rules that matter most

- **Never commit a transcript or a built page.** Fixtures under
  `test/fixtures` are synthetic and the only `.jsonl` files allowed in the
  repository; `out/`, `eval/results/` and `*.cast` are ignored for the same
  reason. CI runs a secret scan over the whole history on every push.
- **Redaction runs before anything else reads content.** If you add code
  that reads a tool's input or output, call `red.text()` first, then cut or
  format. A test that puts a shaped secret through your path is expected.
- **A cap that hides substance must say what it hides.** Truncate as much as
  you like, but emit the count and render it (`… 15 more lines`).
- **Nothing is invented.** Prose on a page is selected or model-written from
  the transcript. Anything a model writes that is checkable against the
  source (a quote) is checked before it is kept.
- **Viewer files are edited by string replacement** (`viewer/*.html` are
  single large files). Assert the anchor exists, one edit per block, then
  load the page in a browser: a dropped brace kills the script with no build
  error. `npm run eval` renders real sessions in headless Chrome and checks
  what a reader sees; it needs sessions on your machine and Chrome, and
  `--judge` spends model calls through your login.

## Making a change

1. Open an issue first for anything beyond a small fix, so the shape can be
   agreed before the work.
2. Branch from `main`; keep commits focused, with a message that says what
   is now true and why, not what you did.
3. `npm run typecheck && npm test` must pass. If you touched a viewer,
   `npm run eval` on a couple of sessions and read `eval/results/latest.md`.
4. `SKILL.md` and `plugin/skills/makingof/SKILL.md` are the same file. Change
   one, copy it over the other; a test compares them.
5. Open a pull request. CI runs typecheck, tests, a tarball smoke and the
   secret scan; all must be green.

## Before publishing

Three checks, rerun before any push to a public remote: `npm run prepublish-check`
runs them all and exits 1 if any fails. By hand, each must come back empty or clean:

```bash
git ls-files | grep -E '^(out/|eval/results/)|\.jsonl$' | grep -v '^test/fixtures/'   # nothing built or recorded
git grep -n -i -E 'your-name|your-company|your-other-project' -- ':!package-lock.json'  # put your own terms in; only author credits may match
gitleaks detect --source . --redact --no-banner                                       # whole history, no leaks
```

Fixtures are the only transcripts allowed in the repository and are
synthetic. Real session content lives under `out/` and `eval/results/`,
which are ignored, and under `~/.makingof`, which is outside the tree.

## Reporting problems

Bugs and ideas go in GitHub issues. Anything involving a secret that got
through redaction goes through private vulnerability reporting instead; see
`SECURITY.md`.
