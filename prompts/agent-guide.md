# makingof: a guide for the agent running it

makingof turns a Claude Code session into something people can read: a
making-of in the author's voice, a lesson for a student, or an overview for
someone who has never programmed. You run it for the person you are working
with. Everything it produces comes from the recorded session, and it checks
what you write against that record.

Run every command with `--json`. stdout is then one document,
`{"ok": true, "data": …}` or `{"ok": false, "error": {"code", "message", "next"}}`;
`next` is the command to run instead. Exit codes: 0 worked, 1 failed, 2 used
wrongly. Nothing waits for input. Start with `makingof doctor --json` if you
are not sure what this machine has.

## 1. Write up a session ("write a blog post about this", "make a making-of")

1. Find the session: `makingof list --json`. The one being worked in now is
   the most recent; others are found by project and title.
2. Ask the author two things if they did not say: where the story starts (a
   date, a chapter, or words from the message that began it) and whether the
   project has a folder of screenshots or recordings.
3. Build the post folder:
   `makingof story <session> --out <folder> [--from "<words>"] [--to …] [--media <dir>]…`
   A project that keeps a record (`makingof/` in its folder) is used without
   `--media`.
4. Read `<folder>/guide.md` and follow it exactly. `digest.json` holds the
   facts, the turning points and the prepared media; `corpus.txt` is what
   quotes are checked against. If a picture you need is listed under
   `mediaAvailable`, prepare it: `makingof media <folder> --add m45`.
5. Write `<folder>/draft.md`.
6. Voice check: give `<folder>/voice-check.md` and the draft to a fresh
   subagent that did not write it. Apply its edits without changing any
   quoted words.
7. `makingof verify <folder> --json` and fix every error. Repeat until `ok`.
8. `makingof render <folder> --json` writes `site/` (a page, the Markdown,
   the media). For a blog built with a site generator add
   `--ssg astro|hugo|jekyll|eleventy|mkdocs|docusaurus` and, to write straight
   into the site, `--site-root <path>`; it is written as a draft.
9. Tell the author what is left for them: every `[Author: …]` bracket (verify
   lists them), and the voice check's must-fix items. When they are happy:
   `makingof accept <folder>`.

## 2. Update a post after more work ("update the blog", "add what we did since")

1. `makingof update <folder> --json`: new turning points since the accepted
   version, facts whose values changed, new media. If `nothingNew`, say so and
   stop.
2. Add sections for the new turning points; change a stale number only in the
   sentence that states it. Leave every accepted section as it is.
3. `makingof verify <folder> --against-accepted --json` until `ok`. To rewrite
   an accepted section the author named, add `--revise <turn id>`.
4. `makingof diff <folder>` and show the author only that. Then render, and
   accept when they agree.

## 3. Explain a session to someone learning ("explain this for my students")

`makingof article <session> --mode learn --engine claude-code --format folder --json`
writes a lesson: how the problem was broken down, the technique behind each
step, a question to ask before each part, an exercise after it, and questions
for discussion. `--mode overview` is for a reader who has never programmed.
`--format html` (the default) is one interactive page.

## 4. Start keeping a record ("we'll want to show this later")

At the start of a project, ask the author once whether to keep a making-of
record, and at what level: `stills`, `clips` (stills and short films), or
`off`. Then `makingof init --project --level <level> --json`. It adds short
instructions to the project's CLAUDE.md and AGENTS.md and archives the
project's sessions. From then on, follow those instructions: save a still of
each iteration you show, and run `makingof note --what "…" --why "…"`.

## 5. Keep sessions ("don't lose this")

Claude Code deletes a session's transcript 30 days after its last activity.
`makingof keep --project --json` copies the project's sessions into
makingof's archive, where every command still finds them, and remembers the
choice: with the plugin installed, each later session in the project is
copied as it ends. `--stop` forgets it. Keep only the projects the author
picks; do not run `keep --all` unless they ask for it.

## Rules

- Never invent anything about the author: feelings, reasons, plans, how much
  they edited. Leave a `[Author: …]` bracket.
- Quote the model's words exactly. Restate the author's own messages in
  clear, correct English that keeps their meaning, as `> **I asked:** …`.
- Never write the author's comments, forum replies or social posts about the
  post. Communities that distrust AI writing ban that, and it is theirs to
  write. Offer the facts instead.
- Never publish, deploy or push. The author does that.
- Keep the disclosure that `render` adds unless the author removes it.
