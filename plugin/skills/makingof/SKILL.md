---
name: makingof
description: Turn a Claude Code session into something people can read, with every quote and number checked against the recording. Use when the user asks to write up, blog about, explain or teach from a session or project, to update a write-up after more work, to keep a making-of record of a project, or to save sessions from the 30-day cleanup.
---

# makingof

makingof reads the sessions Claude Code records on this computer and turns one
into a blog post in the user's voice, a lesson for a student, or an overview
for someone who has never programmed. You write the words. It supplies the
facts, then checks your draft against the recording.

Any coding agent with a shell can run it. It can only read sessions recorded
by Claude Code.

## Set up

You need `git` and Node 22 or newer (`node --version`).

1. Check whether it is already here:

   ```bash
   makingof doctor --json
   ```

   If that prints JSON, makingof is installed: go to step 3.

2. If the command is not found, tell the user you are about to install
   makingof from GitHub into `~/makingof-cli`, and ask before you do it. Then:

   ```bash
   git clone https://github.com/rabahs/makingof.git ~/makingof-cli
   cd ~/makingof-cli
   npm install
   npm link
   ```

   Keep that folder. The `makingof` command runs from it.

3. Read what `makingof doctor --json` says. `"ok": true` means you can start.
   Otherwise each failed check has a `fix`. `sharp` and `ffmpeg` are optional.
   If the `sessions` check failed, Claude Code has recorded nothing on this
   computer, so there is nothing to write up yet: tell the user that.

If something goes wrong:

- **`npm link` is refused (`EACCES`).** Do not use `sudo`. Skip the link and
  run `node ~/makingof-cli/core/dist/cli.js` wherever this file says
  `makingof`.
- **No network, or a sandbox blocks the install.** Give the user the four
  commands above to run themselves, and wait.
- **`npx makingof` or `npm install makingof`.** Do not use either. makingof is
  not on npm yet, so that name could belong to someone else's package.

To update later: `cd ~/makingof-cli && git pull && npm install`.

## Do the work

1. **Read the guide.** Run `makingof agent-guide`. It matches the installed
   version and has the full steps for every job below.

2. **Pick the job.**

   | The user wants | Start with |
   |---|---|
   | A blog post about a session | `makingof story <session> --out <folder> --json` |
   | A post updated after more work | `makingof update <folder> --json` |
   | A lesson for a student | `makingof article <session> --mode learn --engine claude-code --json` |
   | An overview for a non-programmer | `makingof article <session> --engine claude-code --json` |
   | A record kept from now on | `makingof init --project --level stills --json` |
   | Sessions kept past 30 days | `makingof keep --project --json` |

3. **Find the session.** `makingof list --json`. The most recent one is
   usually the one you are in. Ask the user only if two could fit.

4. **Write.** For a blog post, read `guide.md` in the post folder and write
   `draft.md` beside it. The other jobs write their own output.

5. **Check.** `makingof verify <folder> --json`. Fix every error and run it
   again until `ok` is `true`. Do not hand over a draft that fails.

6. **Hand it over.** `makingof render <folder> --json`, then tell the user
   where the page is and which `[Author: …]` brackets are theirs to fill.
   When they are happy with it, run `makingof accept <folder>`, so a later
   update leaves what they approved alone.

## Reading the output

Always pass `--json`. You get one document on stdout:

```json
{ "ok": true, "data": {} }
{ "ok": false, "error": { "code": "not-found", "message": "…", "next": "makingof list" } }
```

When `ok` is `false`, `next` is the command to try. Exit codes: 0 worked, 1
failed, 2 used wrongly. No command waits for input.

## Rules

- Never invent a quote, a number, or anything about the user. Leave an
  `[Author: …]` bracket for what only they know.
- Never publish, deploy or push. Never write the user's comments or social
  posts about the piece.
- `--engine claude-code`, `makingof write` and opening a page in the library
  (`makingof serve`, unless `--no-prose`) send redacted text to a model through
  the user's own Claude Code login, which uses their plan. Everything else runs
  offline.
- A session can hold secrets. Redaction runs first, but tell the user to read
  the page before they share it. Screenshots are not scanned.

## Links

- Source and issues: https://github.com/rabahs/makingof
- Every command and flag: https://github.com/rabahs/makingof/blob/main/docs/reference.md
- What redaction covers: https://github.com/rabahs/makingof/blob/main/docs/redaction.md
