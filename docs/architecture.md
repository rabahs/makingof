# Architecture

One pipeline, one module per stage, and a library that drives it.

```
core/src/parse.ts         streaming parser, main-path reconstruction, token counts
core/src/redact.ts        secret and identity redaction, with a report
core/src/filter.ts        noise rules, beats (commands, reads, edits, lookups, …), diffs, images
core/src/outcome.ts       how a failed tool result reads: refused, timed out, session error
core/src/explain.ts       shell commands rewritten as plain English
core/src/moves.ts         why each step follows the last, as facts about how Claude Code works
core/src/teach.ts         chapter briefings and the habits worth copying
core/src/story/           chapters, titles, phases, struggles; the engine interface
core/src/story/heuristic.ts   the offline story
core/src/story/claude-code.ts the model-written story, through the claude CLI
core/src/article.ts       the short read: ask, approach, moments, tools, outcome
core/src/terminal.ts      asciicast and WebVTT for the replay
core/src/modes.ts         who a page is for: one profile per mode (overview, learn)
core/src/scope.ts         --from/--to: part of a session, said on every page
core/src/markdown.ts      an article as Markdown, Markdown as a page with no script
core/src/ssg.ts           a post where each static site generator expects it
core/src/story/spine.ts   a story's turning points: the person's pushback, the model's admissions
core/src/media.ts         the project's stills and clips, timed and given to their turn
core/src/post.ts          a post folder: digest, verify, render, accept, update, diff
core/src/story/writer.ts  the built-in writer and voice check, held to verify
core/src/record.ts        init --project and note: a record kept from the first day
core/src/keep.ts          sessions copied past Claude Code's 30-day cleanup
core/src/home.ts          where makingof keeps its library and archive
prompts/                  the writing guide, the voice check, the agent guide
plugin/, .claude-plugin/  the Claude Code plugin and its marketplace
core/src/series.ts        several sessions of one project as one story
core/src/build.ts         parse → redact → filter → story, for one session
core/src/render.ts        inlines a page's data into its viewer template
core/src/discover.ts      finds sessions under ~/.claude/projects
core/src/library.ts       the library: builds on open, archives, writes prose, caches
core/src/serve.ts         the local HTTP server, same-origin only
core/src/cli.ts           the command line
core/src/index.ts         the public API (the pure pipeline; serving is separate)
viewer/article.html       the article
viewer/template.html      the playback
viewer/primer.html        the student primer spliced into the playback
viewer/cast.html          the terminal replay player
viewer/library.html       the library page (served only)
eval/                     the evaluation loop (developer tool, see eval.md)
```

Every stage receives redacted text; `Redactor` runs immediately after parsing.
Pages are self-contained HTML: styles, script, data and images inlined. The
served pages are the exported pages plus a bar and a poll script spliced in at
serve time, so a viewer change must stay inert offline.
