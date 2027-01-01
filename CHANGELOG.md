# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.1.0 (2027-01-01)

First public version. Installed from GitHub; not on npm yet.

- An article that leads with the ask and how it was approached, tells the
  moments as short paragraphs, explains the tools once, says where it got
  stuck and what came out, and folds every command, diff and file list behind
  "Show the details".
- A playback of every step with the terminal a keystroke away, a student view
  that explains each move, and a terminal replay that writes asciicast and
  WebVTT files.
- A local library of every session on the machine, which builds a page on
  click and writes the prose through your own Claude Code login.
- Redaction of credentials, identity and your own term list before anything
  else reads the content, with a report of what was removed.
- An evaluation loop (`npm run eval`) that renders real sessions in headless
  Chrome and checks what a reader sees.
- Modes: `--mode overview` (the default) and `--mode learn`, one profile each
  in `core/src/modes.ts`. `--for reader|student` still works.
- A command line an agent can drive: `--json`, exit codes 0/1/2, errors that
  name the next command, and `makingof doctor`.
- Named makingof; it was developed as aiexplainer. The `aiexplainer` command
  and an existing `~/.aiexplainer` library keep working.
- Story mode: `makingof story` builds a post folder from a session (turning
  points, facts, verbatim messages, the project's own media), any agent or
  `makingof write` writes the draft, `verify` checks it against the record,
  `render` adds a disclosure, the author's messages as typed and a share card,
  and `accept`/`update`/`diff` let a post grow without re-reviewing what was
  accepted. Output as a page, Markdown, or a draft for Astro, Hugo, Jekyll,
  Eleventy, MkDocs or Docusaurus.
- Learn mode for students: how the problem was broken down, the technique of
  each step, a question before it, an exercise after it.
- `--from`/`--to` by chapter, date or words from a message.
- `init --project` and `note`: a record kept from a project's first day.
- `keep`: sessions archived past Claude Code's 30-day cleanup. `keep --project`
  also keeps the project's later sessions as they end, until `--stop`.
- `SKILL.md`, one file any coding agent can follow to install and run it.
- `agent-guide`, `--json`, exit codes, `doctor`, and a Claude Code plugin.
- `makingof --version`, and local pages refuse to be framed by another site.
