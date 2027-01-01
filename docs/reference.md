# Reference

Every command, flag, output and exit code. For what makingof is and how to
start, see the [README](../README.md); for how an agent should drive it,
run `makingof agent-guide`.

`<target>` is a path, a full session id, or any unambiguous id prefix from
`makingof list`; archived sessions count. `<post>` is a post folder made by
`makingof story`.

## Output an agent can read

With `--json`, stdout is exactly one JSON document:

```json
{ "ok": true, "data": { "output": "article", "path": "…", "mode": "learn", "session": { "id": "…", "stillOpen": false } } }
{ "ok": false, "error": { "code": "not-found", "message": "No session file or id matching \"x\".", "next": "makingof list" } }
```

Everything a person would read goes to stderr. Exit codes: `0` it worked,
`1` it failed, `2` the command was used wrongly; a failure never exits 0.
Error codes: `usage`, `not-found`, `ambiguous`, `engine-missing`,
`not-verified`, `failed`. Nothing waits for input; without a terminal,
`makingof` with no command prints its usage instead of opening a browser,
and `init --project` needs `--level`.

## Every command

| Command | What it does |
|---|---|
| *(nothing)* or `serve` | Start the library on `http://localhost:4747` and open it. Run it twice and the second one just opens the first. The first time a session's page is opened the prose is written through your Claude Code login, since the offline article reads a full point worse to a non-programmer; `--no-prose` turns that off. `--port <n>`, `--no-open`. |
| `list` | Every session under `~/.claude/projects`, grouped by project with the most recently worked on first. `--flat` for one plain table. |
| `article <target>` | The short read: a few minutes, the arc only. |
| `build <target>` | The full playback: every step, playable. |
| `dump <target>` | Write the intermediate `Playback` JSON, for debugging the parser. |
| `series <project>` | Every session for a project, told as one story. |
| `cast <target>` | One asciicast file per chapter, for replay and video. |
| `path <target>` | Print the transcript's absolute path, bare, so it composes: `cat "$(makingof path a1b2c3d4)"`. |
| `init [--install]` | Guidance to add to `~/.claude/CLAUDE.md` so future sessions explain themselves better. |
| `story <target>` | Start a making-of: a post folder with `digest.json`, `corpus.txt`, `guide.md`, `voice-check.md` and `media/`. `--out`, `--from`, `--to`, `--media <dir>` (repeatable), `--clip <seconds>`, `--voice-prompt <file>`. |
| `write <post>` | Write `draft.md` through your Claude Code login, repair what verify finds, apply the voice check's edits where verify still passes. `--model`. |
| `verify <post>` | Check `draft.md` against the record. `--against-accepted`, `--revise <turn>` (repeatable). Exit 1 when it fails. |
| `render <post>` | `site/`: `index.html` (no script), `post.md`, the media used, `card.png`. `--format md`, `--site-url`, `--ssg <name>`, `--site-root`, `--slug`, `--force`, `--no-disclosure`, `--no-prompts`, `--no-credit`. |
| `media <post> --add m45,m46` | Prepare more of the media the digest found. |
| `accept <post>` | Keep this version; later updates may not change its sections. |
| `update <post>` | What happened since the accepted version: new turns, stale facts, new media (`update.json`). |
| `diff <post>` | What changed since the accepted version, by section. |
| `badge <post> --site-url <url>` | A making-of badge for the project's README. |
| `agent-guide` | How an agent should drive makingof, from the installed version. |
| `--version` | The version, for a bug report. |
| `doctor` | What is installed, what is missing, and what each missing piece costs you, with how to get it. |
| `keep <session>` / `--all` | Copy sessions into makingof's archive (`~/.makingof/archive`, readable by you only) so they outlive Claude Code's 30-day cleanup. Copies already current are skipped. |
| `keep --project` [`--stop`] | Copy this project's sessions, and remember to keep the ones to come: the plugin's end-of-session hook copies each session as it ends while `.makingof/config.json` says `"keep": true`. `--stop` forgets the choice; copies already made stay. |
| `init --project --level <l>` | Ask this project's agents to keep a record from now on: a still (`stills`) or also a short clip (`clips`) of each iteration, and a line on what changed and why. Also archives the project's sessions. `off` records the answer. |
| `note --what "…"` | One line in that record: `--why`, `--version N`, `--decision`, `--fix`, `--media <file>`. Agents run it; you can too. |

## Options

| Flag | Default | Meaning |
|---|---|---|
| `--out <dir>` | `out` | Where to write. |
| `--redact <mode>` | `standard` | `off`, `standard`, or `strict`. |
| `--images <mode>` | `keep` | `keep` or `drop` embedded screenshots. |
| `--engine <name>` | `heuristic` | `heuristic` (offline) or `claude-code` (uses your Claude Code login). |
| `--terms <file>` | `./redact.json` | Extra literal terms to replace. |
| `--share` | off | Forces redaction on and drops screenshots. |
| `--model <name>` | `sonnet` | Model for the `claude-code` engine. |
| `--flat` | off | `list` only: one table instead of grouping by project. |
| `--port <n>` | `4747` | `serve` only: the port to listen on. |
| `--no-open` | off | `serve` only: do not open the browser. |
| `--no-prose` | off | `serve` only: do not write the prose when a page is opened. |
| `--mode <mode>` | `overview` (the library uses `learn`) | Who the page is for. `learn` shows the terminal without a click and, on every step, why it followed the last; with `--engine claude-code`, the prose names the technique too. A learn article is written to `<id>.learn.article.html`. |
| `--for <who>` | | The older name: `reader` is `--mode overview`, `student` is `--mode learn`. |
| `--from <n\|date\|words>` | start | Tell only part of the session: a chapter number, a date, or words from the message where it starts. The page says what was left out. |
| `--to <n\|date\|words>` | end | Where it stops, the same three ways. |
| `--format <f>` | `html` | `article`: `html` (interactive page), `md` (`article.md` + `media/`), `folder` (md, a page with no script, `article.json`). |
| `--json` | off | One JSON document on stdout, `{ok, data}` or `{ok, error}`; see below. |


## A post folder

| File | Written by | What it is |
|---|---|---|
| `digest.json` | `story` | Facts a post may state, turning points (the author's message, the model's first reply and report, quotable sentences), every message verbatim, prepared and available media, the project's notes. |
| `corpus.txt` | `story`, `update` | Every word the author and the model said in scope, redacted. Quotes are checked against it. |
| `guide.md`, `voice-check.md` | `story` | How to write it; the voice check to run with a fresh reader. |
| `media/` | `story`, `media` | Stills resized, clips cut to `--clip` seconds with a poster. |
| `.media-sources.json` | `story` | Where each found file is on disk. Local only; never rendered. |
| `draft.md` | the writer | The post. `<!-- t12 -->` after each heading names the turns it tells. |
| `update.json` | `update` | The delta since the accepted version. |
| `post.makingof.json`, `versions/` | `accept`, `render` | The accepted version's sections, and a copy of each accepted version. |
| `site/` | `render` | `index.html`, `post.md`, the media used, `card.png`, and `site/<ssg>/` for a generator. |

## What verify checks

Errors (render and accept refuse until they are fixed): quotes in quotation
marks or plain blockquotes are word for word in `corpus.txt`; the author's
restated messages (`> **I asked:** …`) belong to a message in the section's
turns; numbers of two digits or more appear in the record; pictures are from
the prepared media; at least one pushback or admission is shown when the
record has one; turn ids exist; with `--against-accepted`, accepted sections
are unchanged except for stale numbers taking their new values.

Warnings: sections without a turn marker, `[Author: …]` brackets left to
fill, more than 3 machine-writing tells per 1,000 words.
