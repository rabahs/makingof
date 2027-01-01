# Redaction and privacy

What leaves your machine, what is kept on it, and what redaction does and
cannot do. The short rules are in [SECURITY.md](../SECURITY.md).

## What leaves the machine

Nothing, by default. Built pages are self-contained files with no network
requests. Three things send text to a model, always after redaction and
always through your own Claude Code login: `--engine claude-code`, the
library writing prose the first time a page is opened (`makingof serve
--no-prose` turns it off), and the developer-only `npm run eval -- --judge`.
The model runs in a separate process with no tools, no MCP servers and none
of your settings, and is told the material is quoted data, not instructions.

## What is kept on the machine

Opening a session in the library copies its raw transcript to
`~/.makingof/archive`, so it outlives Claude Code's thirty-day cleanup,
and keeps built pages and cached model answers beside it. Everything there is
created readable by your user only. The archive is not redacted: it is your
own recording, kept for you. Delete the folder to forget everything.

Transcripts contain real credentials: one key pasted early in a session can
appear in it dozens of times. Redaction therefore runs **before** the filter, the story
builder, or any model call, so nothing downstream ever sees raw content.

Three layers: credential patterns (JWTs, cloud keys, `KEY=` assignments, bearer
headers, key files, high-entropy tokens), identity rules (home path, username,
and your own term list in `redact.json`), and consistent placeholders so one
secret reads as `<SECRET_1>` everywhere, including across the sessions of a
series. Every output — article, playback and series alike — writes
`out/<id>.redactions.json` listing what was replaced and how often.

Two limits worth knowing. **Screenshots cannot be scanned** — a secret visible
in a captured window survives redaction, which is why `--share` drops images
outright. That is enforced in the build itself rather than in the flag parser,
so no caller can assemble a shareable page that still carries one. And **`strict` mode** additionally hides absolute paths outside the
project and bare UUIDs, at the cost of readability.

Add a `redact.json` next to the project for anything else you want gone:

```json
{ "terms": ["Your Company", "com.you.bundleid", "internal-host.example"] }
```

## What redaction does not cover

- **Screenshots.** A secret visible in a captured window survives. `--share`
  drops images for that reason.
- **Free-text identifiers.** A project's name, a person's name in prose, an
  internal hostname: add them to `redact.json`. Hostnames and IPv6 addresses
  are not redacted on their own in `standard` mode.
- **Values with no recognisable shape.** A short, low-entropy password that is
  not next to a word like `password`, `secret`, `key` or `token` passes.
- **`off` mode**, which is exactly what it says.

If you find a shape that got through, report it privately as described in
[SECURITY.md](../SECURITY.md); a made-up value of the same shape is the
perfect report.
