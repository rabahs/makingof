# Writing a making-of

You are writing a blog post, in the author's own voice, about how they built
something with an AI. Everything you need is in this folder:

- `digest.json`: the facts you may state, the turning points (the author's
  message, the model's first reply and its final report, quotable sentences),
  every message the author typed, the prepared media, and the author's notes.
- `corpus.txt`: every word the author and the model said in the part of the
  session being told. It is what quotes are checked against.
- `media/`: the project's own stills and clips, prepared for the page.

People will read this who were not there, and some of them distrust anything
an AI helped write. The post earns their trust by being true, specific and
plain. Write `draft.md`, then run `makingof verify` until it passes.

## What `makingof verify` checks

1. **Quotes are verbatim; the author's messages are restated.** Anything in
   "double quotes" of 12 characters or more, and every plain `>` blockquote,
   must appear word for word in `corpus.txt` (spacing and quote style aside).
   Use quotes for the model's words: they are the evidence of what it did and
   admitted. To shorten, join verbatim pieces with `…`.

   The author typed fast, with typos and loose grammar; the post speaks for
   them and is published. Restate each of their messages in clear, correct
   English that keeps exactly what they meant, as a labelled blockquote:
   `> **I asked:** Are you sure the walls were hung with fabric?` (or
   `**I wrote:**`, `**I said:**`), or paraphrase it in the prose without
   quotation marks. Do not add requests or reasons the message did not
   contain. A restatement must belong to a message in the section's turns and
   share its substance; verify checks that. The disclosure tells readers the
   messages are edited for clarity, and the list at the end shows each as typed.
2. **Numbers come from the record.** Every number of two digits or more in
   your prose must appear in `digest.json` (facts, notes, media) or in
   `corpus.txt`. If you cannot source a number, leave it out.
3. **Media is the prepared media.** Use `![caption](media/…)` with a path from
   `digest.json` → `media[].path`. A caption says what the record says: the
   name, date, version or note, and for a cut clip its `trimmed` label (for
   example "first 20 s of 1 min 31 s"). Describe what a picture shows only if
   you have looked at it.
4. **Mistakes are shown.** When `facts.corrections` or `facts.admissions` is
   above zero, quote at least one moment where the author pushed back or the
   model admitted a mistake or an invention. Those moments are why a sceptical
   reader believes the rest.
5. **Each section names its turning point.** Put `<!-- t12 -->` on the line
   after each `##` heading, with the turn id or ids it tells (`<!-- t12 t14 -->`).
   Updating the post later depends on these.
6. **Nothing is invented about the author.** What only the author knows (how
   they felt, why they started, what they will do next, how much they edited)
   goes in a bracket for them to fill: `[Author: one sentence on why you
   started]`. Never guess it.

## Shape

- `# Title`: a plain name for what was made. No colon, no "How I…", no teaser.
- One standfirst paragraph: what was made, and where it can be seen.
- One short paragraph of method: the tool and model (`facts.tool`,
  `facts.models`), the span (`facts.from`, `facts.to`, `facts.days`), how many
  messages the author typed (`facts.prompts`), and `facts.contextResets` when
  it is above zero. Dates are `facts.fromDate` and `facts.toDate`, the
  author's own calendar; `from` and `to` are UTC and can be a day off.
- Then the story, in the order it happened, one `##` section per turning point
  (or two close ones together). Open each with what the author asked,
  restated clearly; then what the model did and said, in its own quoted words
  where they matter; then what changed. Put a picture or
  clip where it shows the change.
- A section on what it missed: what the author caught and how it was put right.
- End on a fact, a link or an open question. No summary, no moral, no "in the
  end".
- Leave out the disclosure: `makingof render` adds one built from the facts. To
  word it yourself, wrap yours in `<!-- makingof:disclosure -->` and
  `<!-- /makingof:disclosure -->`.

You do not have to use every turning point, and you may tell a turn the digest
did not rank: `turns` lists every message.

## Voice

The author's first person: "I asked…". The model is "it" or "Claude"; say what
it did and what it wrote, never what it "knew", "felt" or "understood".
Contractions, uneven sentence lengths, plain words. No headings that tease, no
bold in running text, no paragraph that ends on a polished aphorism.

When the draft is done, run the voice check: give `voice-check.md` and the
draft to a fresh reader that did not write it (a subagent), apply its edits,
and keep every quote verbatim while you do. Then `makingof verify` again.

## Length

1,500 to 3,500 words. A few turning points told with substance beat many thin
ones.
