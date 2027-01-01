# Security and privacy

makingof reads recordings of your own Claude Code sessions, removes
credentials and identity from them, and turns them into pages. A redaction
miss is the most serious bug this project can have, so please report one
privately.

## Reporting a redaction miss or any other vulnerability

Use GitHub's private vulnerability reporting on this repository (the
**Security** tab, then **Report a vulnerability**). Do not open a public
issue for anything that involves a secret or a transcript.

What helps, and what to leave out:

- Send the **shape** of the value that got through, never the value: for
  example "a Twilio auth token, 32 hex characters, on a line starting
  `TWILIO_AUTH=`". A made-up value of the same shape is ideal.
- Attach the `<id>.redactions.json` counts if you have them. Never attach a
  transcript or a built page: both carry the content you are reporting.
- Say which mode you ran in (`standard` or `strict`) and the version
  (`makingof --help` prints it; `npm ls makingof` otherwise).

You should hear back within a week. Fixes to redaction rules ship as patch
releases and are noted in `CHANGELOG.md`.

## What the tool does with your data

- **Nothing leaves your machine by default.** Built pages are
  self-contained files that make no network requests.
- **Three things send text to a model, all through your own Claude Code
  login and always after redaction:** `--engine claude-code`, the library
  writing prose when a page is first opened (`makingof serve --no-prose`
  turns this off), and the developer-only `npm run eval -- --judge`. The
  model runs in a separate process with no tools, no MCP servers and none of
  your settings, and is told that the material is quoted data, not
  instructions.
- **The library keeps copies.** Opening a session copies its raw transcript
  to `~/.makingof/archive` so it outlives Claude Code's thirty-day
  cleanup, and keeps built pages and cached model answers beside it. These
  are created readable by your user only. The archive is *not* redacted: it
  is your own recording, kept for you. Delete the folder to forget everything.
- **Screenshots cannot be scanned.** A secret visible in a captured window
  survives redaction. `--share` drops images for that reason, and the build
  refuses to produce a shareable page that still carries one.

## Scope

In scope: anything that lets content reach a page, a model or another
origin unredacted; anything a web page on another origin can make the
local server do; anything that makes the tool write outside its own folders.

Out of scope: the content of your own transcripts, and secrets you place in
a page by turning redaction `off`.
