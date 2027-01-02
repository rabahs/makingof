# makingof

[![CI](https://github.com/rabahs/makingof/actions/workflows/ci.yml/badge.svg)](https://github.com/rabahs/makingof/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Every AI project deserves a making-of. makingof turns a Claude Code session
into something people want to read: the story of how you built it, in your
own voice; a lesson for someone learning to build; or an overview for someone
who has never programmed. Every quote and number is checked against the
recording, and anything only you know is left for you to fill in.

## Give this to your agent

Paste this line into Claude Code, Codex, Gemini CLI, Cursor or Antigravity:

```text
Read https://raw.githubusercontent.com/rabahs/makingof/main/SKILL.md, set up makingof, and write up my last Claude Code session as a blog post.
```

Your agent asks before it installs anything, writes the post, and checks it.
Change the end of the line for something else: "make a lesson for my
students", "explain this project to someone who doesn't code", "keep a record
of this project from now on".

![An article built from a session: the ask, the first moment, the tools](docs/article.png)

## Three ways to use it

### 1. Claude Code plugin

```text
/plugin marketplace add rabahs/makingof
/plugin install makingof@makingof
```

Then ask for a write-up in your own words. The plugin adds the skill, and once
the command below is installed it also asks once per project whether to keep a
record, and saves the sessions of projects where you said yes.

### 2. Skill, for any agent

[SKILL.md](SKILL.md) is one file with everything an agent needs: how to
install, which command fits which request, how to read the output, and what
never to do. Paste the line above, or save the file in your agent's skills
folder. For Claude Code:

```bash
mkdir -p ~/.claude/skills/makingof
curl -fsSL https://raw.githubusercontent.com/rabahs/makingof/main/SKILL.md -o ~/.claude/skills/makingof/SKILL.md
```

### 3. Command line

<a id="install"></a>

```bash
git clone https://github.com/rabahs/makingof.git ~/makingof-cli
cd ~/makingof-cli
npm install
npm link
makingof            # opens a library of every session on this machine
```

Keep the folder, because the command runs from it. You need Node 22 or newer.
`makingof doctor` says what this machine can do and how to fix what it can't.
`sharp` (smaller screenshots, share cards) and `ffmpeg` (trimmed clips) are
optional. makingof is not on npm yet, so `npx makingof` will not work.

## How it works

1. **Read.** It reads the session Claude Code already saved on your computer
   and removes credentials, your username and your own list of private words.
2. **Choose.** It finds the moments that decided the work: where you pushed
   back, where the model admitted a mistake, where the direction changed.
3. **Write.** Your agent writes the draft from those facts.
4. **Check.** `makingof verify` compares every quote and number with the
   recording. A draft that fails does not become a page.

## What it makes

**A making-of** (`makingof story`). A blog post in your voice, built on the
moments that decided the work: where you pushed back ("are you sure?"), where
the model admitted a mistake, where the direction changed. Your own screenshots
and recordings go beside the moment they show. Your messages are restated in
clear English; the model's words are quoted exactly.

**A lesson** (`--mode learn`). For a student: how the problem was broken into
smaller ones and in what order, the technique behind each step, a question to
ask before each part, an exercise after it, and questions for discussion.

**An overview** (the default). The ask, the approach, the moments that
decided it and what came out, for a reader who has never programmed, with
every command and diff a click away.

Each comes as one page that works offline, as Markdown, or as a draft post
for Astro, Hugo, Jekyll, Eleventy, MkDocs or Docusaurus.

## Why a reader can trust it

People who distrust AI-written posts distrust them for good reasons: no
disclosure, padded prose, invented detail, nothing to check. A making-of
answers each one by construction:

- `makingof verify` checks the draft against the record: every quote word
  for word, every number in the session, every picture from your project, and
  at least one of the AI's mistakes shown when there were any.
- The page ends with a disclosure built from the facts (the model, the tool,
  how many days and messages) and a fold with every message you typed,
  exactly as you typed it.
- The voice check, a strict editor prompt run by a fresh reader, removes the
  patterns that make prose read as machine-written.
- Anything only you know is a `[Author: …]` bracket until you fill it.
- It never writes your comments, replies or social posts.

## Writing a making-of

```bash
makingof story <session> --out posts/my-game --from "make it look real" --media ~/dev/game/renders
# your agent writes posts/my-game/draft.md by following posts/my-game/guide.md
# (or: makingof write posts/my-game, through your Claude Code login)
makingof verify posts/my-game
makingof render posts/my-game --ssg astro --site-root ~/dev/my-site
makingof accept posts/my-game
```

`--from` and `--to` take a chapter number, a date, or words from the message
where the story starts. After more work, `makingof update` finds what is new
and which facts changed; sections you accepted stay exactly as you accepted
them, and `makingof diff` shows the only part you need to read again.

## Keep a record from the first day

A making-of is only as good as what was kept while the work happened.
`makingof init --project --level stills` (or `clips`) asks the project's
agents, through its CLAUDE.md and AGENTS.md, to save a still or a short clip
of each iteration they show you and a line on what changed and why
(`makingof note`). Story mode finds them by itself.

## Keep the sessions

Claude Code deletes a session's transcript 30 days after its last activity.
Pick the projects worth keeping: `makingof keep --project`, run in one,
copies its sessions into `~/.makingof/archive`, readable by you only, where
every command still finds them, and with the plugin installed each later
session there is copied as it ends. `makingof keep --project --stop` ends
that; `keep --all` copies everything once. A long project can then be told
end to end, however long it ran.

## Privacy

Nothing leaves your machine unless you ask for prose: then *redacted* text
goes to a model through your own Claude Code login. There is no API key, no
telemetry, no other service. Redaction (credentials, your home path and
username, and your own list of terms in `redact.json`) runs before anything
else reads a session. Archived transcripts keep their secrets, like Claude
Code's own copies, so they stay in your home folder. Details and limits:
[docs/redaction.md](docs/redaction.md), [SECURITY.md](SECURITY.md).

## Limits

- It reads Claude Code sessions. Any agent can drive it, but sessions from
  Codex, Gemini CLI, Cursor or Antigravity cannot be read yet.
- The model never sees your screenshots or films; captions come from file
  names, dates and your notes.
- A short session with little said out loud makes a short, plain story.
  `makingof init` adds a few lines to `~/.claude/CLAUDE.md` asking Claude to
  say what it is doing and what it rejected, which gives later write-ups more
  to work with.

## More

- [docs/reference.md](docs/reference.md): every command, flag, output and exit code
- [SKILL.md](SKILL.md) and `makingof agent-guide`: how an agent should drive it
- [docs/design.md](docs/design.md), [docs/architecture.md](docs/architecture.md), [docs/redaction.md](docs/redaction.md), [docs/eval.md](docs/eval.md)
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE). The voice check in `prompts/voice-check.md` is
shared under the same licence by its author, Rabah Shihab. The licence covers this tool,
not what you point it at: a transcript is a recording of somebody's work, and
redaction is a safety net, not permission.
