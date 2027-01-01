# The session file format

What a Claude Code session transcript looks like on disk, as far as this
project has had to learn it. Undocumented upstream and version-dependent.

Undocumented, version-dependent, and worth writing down. One JSONL file per
session at `~/.claude/projects/<slugified-project-path>/<session-uuid>.jsonl`,
one JSON record per line.

Records form a linked list through `uuid` and `parentUuid`. Walking back from
the newest leaf gives the surviving conversation and drops abandoned branches.
A `system` record with `subtype: "compact_boundary"` breaks that chain, so
`logicalParentUuid` has to be followed as a fallback.

Conversation records are `user`, `assistant`, and `system`. Everything else is
bookkeeping and can be skipped: in one 3,535-line session, 496 records were
`attachment` (mostly token reminders), 182 `queue-operation`, 177
`last-prompt`, 176 `ai-title`, plus `mode`, `bridge-session`, `atis-latch`, and
`file-history-snapshot`.

Things that surprised us:

- **`thinking` blocks are present but empty.** Reasoning is not recoverable, so
  the "why" has to come from the model's narration and the shape of the work.
- **One assistant message spans several records** that repeat the same `usage`
  object. Summing per record double-counts tokens; dedupe by `message.id`.
- **Sub-agent transcripts live in `<session-id>/subagents/agent-*.jsonl`.** On
  this machine, 31 of 51 session files were sub-agent transcripts. They are
  counted and reported but not yet replayed.
- **Screenshots are inline base64 JPEGs** of roughly 600 KB each, inside
  `tool_result` content arrays.
- **Harness failures arrive as assistant records with `model: "<synthetic>"`.**
  They are events, not the model speaking, and must never title a chapter.
- **A project path can poison heuristics.** Commands are prefixed with
  `cd <project>`, and a project called `<project>-godot` made every command look
  like a Godot test run until the prefix was stripped before matching.
- **Sessions are deleted after about 30 days.** A built page is self-contained,
  so it outlives its source transcript.
