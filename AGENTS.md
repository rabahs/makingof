# makingof

Notes for people and agents changing this code. To use the tool instead
of changing it, read SKILL.md; this file is the lore. Claude Code reads it
through CLAUDE.md, other agents read it here.

Turns Claude Code session transcripts into something people can read or watch:
an overview for someone who has never programmed, or a lesson for someone
learning to build with an AI (core/src/modes.ts). See README.md for what it
produces and how to run it.

These are the rules that were learned the hard way. Each one is here because
breaking it produced a real bug in this repo.

## Nothing is invented

The value of this tool is that everything in the output happened. Two rules
follow:

- **Label reconstructions.** The terminal replay's keystrokes are synthesised —
  a model called a tool, nobody typed. Every replay says so in its header. Never
  present a reconstruction as a recording.
- **Prose comes from the material.** Chapter titles, quotes and summaries are
  selected or model-written from the transcript, never authored freehand. The
  `quote` field is checked against the source before it is kept; do the same for
  anything similar you add.

## A cap that hides substance must say what it is hiding

This mistake has appeared three times:

- The diff picker chose the largest edit *under sixty lines*, so a milestone
  that wrote a 610-line game script displayed a small helper instead.
- Reading time counted narrative text that an engine had already replaced,
  putting "5 min" on a piece of barely 600 words.
- Commands were stored capped at three lines with no marker, silently dropping
  706 lines across 39% of the commands in one session.

Truncating is fine. Truncating invisibly is not. When you add a limit, emit the
count of what it dropped and render it (`… 15 more lines`).

## Redaction runs before anything else reads the content

`Redactor` runs immediately after parsing, before filtering, before rendering,
and before any text reaches a model. Two things this catches that are easy to
reintroduce:

- The explainer once received the raw command instead of the redacted one, so a
  secret could reach a headline. Anything that reads `input.command` must redact
  first.
- The redaction report itself once named the user terms it replaced, and value
  samples once carried a suffix, then a prefix. The report is written beside the
  page and only its count is shown on it; keep it free of the things it exists
  to remove, which now means it quotes nothing at all.

After any change that touches output, grep the built pages for known secrets.

## A model can only describe what it is shown

The method notes were impossible until the commands were added to the digest,
and the code explanations until the diffs were. If an engine's output is vague
about something, check whether it was ever given that something before tuning
the prompt.

Still unshown: screenshots. The article displays them; the engine has never seen
one.

## Verifying the viewers

The output is self-contained HTML with inline JS, so it needs a browser to be
verified. Headless Chrome, driven like this:

- **Rebuild the harness file from the page you just generated**, and assert the
  new markup is present before screenshotting. Screenshotting a stale copy
  produced two wrong conclusions in one session.
- **Register the error listener before the page's own script**, in `<head>`. A
  listener added at the end of `<body>` runs after the failure and catches
  nothing — a missing `add()` helper killed an entire page silently that way.
- **Measure rather than look** when the question is numeric. Scroll offsets,
  element heights and token counts are cheap to read out via `document.title`
  and settle arguments a screenshot cannot.
- `--virtual-time-budget` advances animation; `--dump-dom` alone often
  snapshots before anything has run.
- Note that `scroll-behavior: smooth` never completes under virtual time, so a
  programmatic scroll appears not to work.

## Served pages are the exported pages

`makingof serve` does not have its own templates. It serves exactly what
`build` writes, plus a bar and a poll script spliced in at serve time. So a
viewer edit must stay inert offline: nothing in `viewer/*.html` may fetch a
URL (the one exception is `library.html`, which only ever exists served), and
the position-restore code only acts when it finds a key that only a
served page's own `pagehide` could have written. A reader page's rendered DOM
is fingerprinted in headless Chrome before and after any viewer change.

## Editing these files

`viewer/*.html` are large single files edited by string replacement. Always
assert the anchor exists before replacing, and put each edit in its own block —
a failed assertion aborts the whole script and silently skips the edits after
it, which has happened more than once. After a splice, typecheck *and* load the
page: a dropped brace kills the script without any build error.

## The article is an overview; the record is folded

The pages are for someone learning: they want the ask and how it was
addressed, not a log of what happened, with the details one press away. So
the article leads with the ask, the
approach (decisions and reasons), short moments, the tools explained once,
where it got stuck, the outcome and the lessons. Commands, diffs, file lists
and source live behind `details` folds. The loop's `default-page-is-prose`
check fails if a shell prompt, a diff count or a transcript shows on the
default page. Judge a change by whether a learner could retell the story.

## Claims about output quality come from the loop

`npm run eval` is how this project finds out whether its pages are fit to show
someone. It runs on the real sessions on your machine, renders in headless Chrome,
and reports every failure with the offending text; `--install` exercises the
packed tarball end to end and `--judge` has a model read the page as a
non-programmer. Before saying the output is good, or that a fix landed, run it
and read `eval/results/latest.md`, which also says what changed since the run
before. The first run found sixteen leaks of harness text and nine plural
errors that the fixture tests had never seen, because fixtures only contain
what somebody thought to put in them.

Two things the loop taught: a session still being written is excluded from the
default pick, because this tool's own session legitimately contains the very
strings the checks hunt for; and the chapter reference on an article section is
the chapter's own number, not an array position.

## A story is checked, not trusted

Story mode's writer can be any model in any tool, so `verify` (core/src/post.ts)
is the guarantee, and it must keep failing when it should. Whenever it changes:
plant an invented quote, an unsourced number and a missing picture in a draft
and see all three caught, as test/post.test.ts does.

- The model's words are quoted exactly; the author's own messages are restated
  in clear English as `> **I asked:** …` and
  checked for belonging to a real message. Quotation marks always mean exact.
- An accepted section changes only when the author names it (`--revise`), or
  when a number the update listed as stale takes its new value.
- A writer never sees a picture's content: captions come from names, dates and
  notes. Paths that include the home folder stay in `.media-sources.json`.
- Facts about time use the author's calendar (local dates), not UTC.

## Structured calls need two turns

`claude -p --json-schema` returns the answer as a tool call that needs a second
turn. With `--max-turns 1` calls failed as `error_max_turns` whenever the model
answered that way, and sections silently fell back to offline text. Every
structured call (engine, writer, judge) uses two; there is no other tool, so
the extra turn can do nothing else.

## Names

The tool is **makingof** ("every AI project deserves a making-of"). It was
developed as **aiexplainer**. What still says so, on purpose:

- The `aiexplainer` command, kept as an alias of `makingof`.
- `~/.aiexplainer`: used when it exists and `~/.makingof` does not, so nobody's
  library or archive moves. `AIEXPLAINER_HOME`, `AIEXPLAINER_PROMPT_DUMP`,
  `AIEXPLAINER_DRY_RUN` and `AIEXPLAINER_CHROME` still work beside the
  `MAKINGOF_*` names.
- Browser storage keys (`aiexplainer.pos.…`, `aiexplainer.study.…`) and the
  markers serve splices in (`id="aiexplainer-bar"`, `data-aiexplainer-server`).
  Renaming the keys would wipe every reader's saved place and study progress.

## Cost

`--engine claude-code` spawns the CLI once per milestone plus a few whole-
article calls, around ten calls per article. Results are cached by content under
`out/.cache`, so rebuilds are free until the input changes. Deleting the cache
or changing chapter boundaries re-runs everything.
