# Design notes

How the pages are built and why they look the way they do. These sections
grew with the project and read as its history; the [README](../README.md)
has the short version.

## Two views of the same session

**The article** is for understanding a session. It throws away roughly nine
tenths of the material and keeps the arc: what the problem was, the handful of
moments that set the direction, the change at the centre of each, and what came
out. A multi-day session of dozens of exchanges becomes a few minutes' read with
six to eight moments. The opening adapts to how the session actually started, since a bug
report, a question and a feature request each deserve their own framing. Nothing
is invented: the prose is the model's own words, selected, and everything around
it is derived from what measurably happened.

The article leads with the overview a learner asked for, in this order: the
ask; how it was approached, as the decisions and their reasons and, where the
record names one, the alternative not taken; the moments that decided it, each
a short paragraph; the tools it reached for, each explained once by what it is
for; where it got stuck and what it did; what came out; what to take away;
and the words used, defined. Everything that is a record rather than an
explanation — the commands, the diffs, the files, the source — is behind
"Show the details" on each moment and "Show the files it built" at the end.
Nothing is lost; it stops being the default. The ask and the
approach come first because a log explains nothing to someone learning.

**The playback** is for studying one. Every step in order, playable, with the
terminal a keystroke away.

```bash
makingof article <id>   # out/<id>.article.html
makingof build   <id>   # out/<id>.html
```

### How each milestone was done

Every milestone carries a **How it was done** panel: one short paragraph naming
the real tools and technique, then the handful of commands that did the work,
each annotated with its goal and a plain-English reading.

The method paragraph is written by the model, which is only possible because
the commands are now part of what it is given. Before that it could describe
what happened but not how, and guessed at tooling it had never seen.

The commands are chosen for what they teach: doing beats looking around, a
variety of tools beats ten greps, and a failure is always kept, because the
recovery is usually the instructive part. Twenty lines of each are kept and six are shown, with the rest counted,
since a lot of real work is `cd somewhere && python3 - <<'EOF'` followed by the
script that actually matters.

Each command reads as three things, in the order you need them: the goal in
the model's words, the plain-English reading underneath it, then the command
itself. Both explanations are on screen while the command is being typed, not
after it has finished.

**Watch it type** replays that block in place: the commands arrive one at a
time, type themselves out, and their output lands after the real wait. The
block is a fixed-height window that scrolls to follow the active line, so
playing it never resizes the section or shifts the page. The finished
transcript is what renders by default, so a reader who is skimming loses
nothing by never pressing it. The timing is the terminal replay's, not a second
guess at it — a test asserts the two agree.

### What the code does

Where a milestone changed code it also carries a **What the code does** panel:
a short plain-English account of the behaviour the change creates, the list of
files it touched with their sizes, and the diff itself behind a fold.

The excerpt is chosen by size, largest first. It used to pick the biggest edit
*under sixty lines*, which hid the work: a milestone that wrote a 610-line game
script showed a small sound-effects helper instead, and a 96-line ROM decoder
showed nothing at all. Now it picks the file the step is really about and
truncates the excerpt instead of the choice.

Like the method note, this is only possible because the diff is part of what
the engine is given.

### How it's put together

The article closes with the shape of what was built: every file written with a
one-line note on what it is for, the most-written file shown as **real source**
rather than a diff, and the design choices visible in the project.

For a new file the diff markers are stripped, because a brand-new file is
source and the `+` down the left margin only gets in the way. A mixed hunk
keeps its markers, since stripping those would misrepresent what changed.

The source block is syntax highlighted and theme-aware, deliberately unlike the
terminals: phosphor green is right for a replay, where one hue and varying
brightness *is* the point, and wrong for code, where the colours have to mean
different things. Highlighting is restrained — comments, strings, numbers,
keywords, and the name being defined — since colouring every token reads as
noise rather than structure.

The tokeniser is a few hundred bytes written in the template rather than a CDN
library. An article is one self-contained file that should still open from disk
years from now, which is worth more here than broader language coverage.

## Two things a transcript will not tell you

**A session file is live.** Building the same session an hour apart gave 87
chapters and then 119, because the work carried on in between. A session whose
last step is under two hours old is marked *still being written* in the byline
and on the console, so a snapshot is not mistaken for a finished account.

**Truncation has to be visible.** Commands were stored capped at three lines
with no marker: in one ROM-porting session that silently discarded 706 lines
across 39% of the commands, including the emulator automation scripts that were
the most interesting thing in it. Twenty lines are kept now, six are shown, and
whatever is still hidden is counted in the output — `… 15 more lines`.

That marker now appears in both views: the article always had it, and the
playback used to cap a command at twenty lines and say nothing.

Both are instances of the same rule, which is worth stating plainly because it
was broken three separate ways before it was noticed: **a cap that hides
substance must say what it is hiding.** The diff picker had it too, choosing
the largest edit under sixty lines and so showing a sound-effects helper in
place of a 610-line game script.

## Written for people who do not code

The page defaults to plain English. Every shell command is rewritten as a
sentence that says what happened, and the terminal itself is hidden behind a
toggle for anyone who wants it:

Each command becomes two lines: the goal, in the model's own words, and the
method underneath.

| What ran | What the page says |
|---|---|
| `git log --oneline -5` | **List repo root and recent commits** — Looked at the last 5 changes made to this project |
| `grep -rn "level_complete\|level_finished" scripts` | **Find level completion code** — Searched the whole project for "level_complete" and 1 related term |
| `sed -n '200,300p' scripts/hud.gd` | **Decode the flags around the exit door** — Read lines 200 to 300 of hud.gd |
| `for f in levels/*.tmx; do grep -c door "$f"; done` | **Count exit regions per level** — For every file in a list: searched the code for "door" |
| `tools/build_android.sh --publish` | **Ship the test build** — Built the app and sent it to the store for testing |

The goal line comes from the description Claude Code already records for every
shell command: 480 of 503 commands in one real session had one, and 473 of
those were unique. The method line comes from parsing the command itself, which
resolves about 90% of the time and otherwise stays quiet.

Repetition is actively suppressed. Identical consecutive commands collapse into
one card with a count, a method line is dropped when it would repeat the line
above it, and the "why" text has several phrasings per phase so a reader does
not meet the same sentence twenty times.

Every chapter opens with a briefing that answers two questions in plain terms:
what was actually done, counted in searches, edits and checks, and why working
that way makes sense.

Alongside those, the page calls out **habits worth copying** where the work
shows them: looked before changing, saw the problem before fixing it, checked
its own work, asked instead of guessing, changed its mind when challenged,
recovered from a failure. Each habit is shown at most three times across a
session and spread out, because advice repeated in every chapter stops being
advice. The synopsis lists which habits the session demonstrates, so a viewer
knows what to watch for before pressing play.

Two toggles in the transport bar: **Highlights** hides the routine searching and
reading so you see only the steps that changed something or proved something,
and **Terminal** reveals the real commands and their output.

## Written for a student, too

A reader who can already read code has the opposite problem: not what the
words mean, but what the agent is *doing*. Why a search is followed by a read,
why a read precedes an edit, why a command was run again after it failed, what
a dry run is for. `--for student` answers that on the page.

```bash
makingof build <id> --for student
```

The terminal is open from the start, the plain-English line stays under every
command even when it repeats, and each step carries a **move**: a chip naming
what kind of step it is, and one sentence on why it follows the last —

> **Refused by the harness** — The command never ran. Claude Code's permission
> layer refused it and handed the refusal back as the tool result, so the model
> reads that text and has to decide what to do instead.

> **Retry** — The failure text came back as a tool result and that is all the
> model has to go on. This is the same command again, with whatever it changed
> in between. ← *Dry run: release checklist*

A student page also opens with a short primer — how Claude Code works, in
the order you'll see it: a session is a file, a message is a turn, the loop, a
result is all the model knows, why it reads more than it writes, failures and
refusals, compaction, sub-agents — and with **Where it went wrong, and what it
did next**: every failure in the session, whether the command failed, timed
out, was refused by the harness or the session itself broke, what the model
said next in its own words, what it did about it, and how that ended.

Seventeen kinds of move, from *search, then read* to *dry run → for real → verify*.
The sentence is fixed per kind and states how Claude Code works; it never
describes this session, so nothing is invented. Where a specific helps, the
page shows the step's own words. The everyday moves show their sentence twice
and then only the chip; a refusal, a failure, a retry or a dry run always keeps
it.

## Story building

Chapters are one per human prompt. Titles come from the model's own opening
line with its lead-in stripped, so "I'll check the iOS build and release state"
becomes "Check the iOS build and release state". Each chapter gets a phase from
its tool mix, and chapters where the same file was reworked three or more times,
or where a command failed and was retried, are flagged as struggles — usually
the most instructive parts to watch.

### A project's sessions as one story

Work does not respect session boundaries. A game gets built over five sittings
across two weeks, and each session alone reads as a fragment: the middle ones
open with no context and end with nothing resolved.

```bash
makingof series <project> --engine claude-code
```

Sessions are merged oldest first, chapters renumbered into one sequence, and
milestones chosen across the whole run. Each chapter remembers which session it
came from, and the article lists its sources. This is also the answer to the
thirty-day cleanup: a built article outlives the transcripts it came from.

### Letting a model write the summaries

```bash
makingof article <id> --engine claude-code
```

Heuristics can find where the important moments are. They cannot say what a
moment achieved in a sentence a stranger would understand, and on a long build
session that shows: headings come out as "Two very different jobs here" and
the excerpt is whichever paragraph scored best. `--engine claude-code` hands
that job to a model, via the Claude Code CLI you already have logged in. Four
kinds of call, all structured and all cached:

| Call | What it decides |
|---|---|
| **pick** | Which chapters become milestones. One line per chapter goes in, a ranked choice with reasons comes back. This is the call that matters most: choosing *which* moments tell the story is harder than describing them. |
| **section** | Per milestone: heading, a summary capped at 70 words, why it mattered, and one sentence quoted verbatim from what the model said. |
| **whole** | Standfirst, situation, closing, and 3 to 5 lessons. Each lesson names the milestone it was seen in and what would have gone wrong without it. |
| **decisions** | Each question the model handed back, restated in a line, with what the choice changed downstream. |

`build --engine claude-code` also rewrites the playback's chapter briefings, a
dozen chapters per call, so the full view teaches as well as the short one.

Word limits are in the schemas, because a model asked for "two or three
sentences" writes four long ones. A quote is only kept if it really appears in
the transcript, so the engine cannot paraphrase and present it as verbatim.

Everything sent is built from the redacted playback. Results are cached under
`out/.cache` by call kind, model, prompt and a prompt-version number, so
editing a heuristic no longer invalidates every cached answer and a rebuild is
free. Failed calls retry twice before falling back to heuristic text, since one
dropped call costs a whole section. The CLI is run with no tools, no session
persistence, stdin closed, and a scratch working directory, so it cannot touch
files or read a project's instructions.

Use `--model` to pick the model (default `sonnet`).

There is deliberately no API-key engine. Anyone with sessions worth reading
already has the Claude Code CLI installed and logged in, so a key would only
mean paying a second time for work they can already do. The tool drives your
own subscription, on your own machine, the way any script of yours would.
