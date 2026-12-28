# Session opening comment

`renderSessionOpeningComment` is a package-local, deterministic offline renderer. It
accepts structured answers keyed by the three IDs in the scope issue form:
`what-to-build`, `intended-users`, and `existing-decisions`, plus an existing
`PlanningSession`. It restates those answers, the session key and round limit, and
exactly the session's engagements in their recorded order, including each reason.
An empty engagement list is shown as “None yet.” The existing interview model
already records the session key, round limit and engagement reasons; the separate
quote renderer already describes the planned duration and units.

Answers are untrusted. A missing, blank or non-string field is shown as “Not
provided.” A non-object or array of answers is treated as missing fields. Each
answer is limited to its first 2,000 UTF-16 code units, with an explicit truncation
marker; a surrogate pair is not split. If a nonblank answer's first 2,000 code units
normalize to empty, it renders as `… [truncated]` rather than “Not provided.” For
answers and engagement reasons, whitespace and control characters become spaces;
text containing only whitespace, controls, format characters or default-ignorable
characters is blank. In nonblank answers and reasons, Unicode bidirectional
controls appear as literal `\uXXXX` escapes so they cannot reorder displayed text.
For opaque identifiers (session keys and specialist IDs), backslashes, whitespace,
control characters, lone UTF-16 surrogates, Unicode format characters and
default-ignorable characters are visibly escaped (`\\`,
`\uXXXX`, or `\u{…}`). Identifiers that are not in NFC form have all their
original code points visibly escaped, so canonical normalization cannot collapse them
with other identifiers. This ensures distinct valid identifiers do not collapse to the same
displayed text. Mention, issue and commit-SHA reference patterns (`@…`, `#…`,
`GH-…`, and 7–40 hex digits) are broken with `U+200B`, and ASCII punctuation is
encoded as numeric HTML entities, including `@`, HTML delimiters, Markdown syntax
and entity delimiters. This keeps user text in a single paragraph and prevents it
from supplying formatting, links, HTML or GitHub mentions and references when
rendered as GitHub Markdown. Encoding is for Markdown display, not a general HTML or
other context sanitizer. Answer and reason text can be truncated or normalized and
should not be used to reconstruct the original answers.

The caller must supply authentic session facts. The renderer rejects an invalid
round limit, blank or oversized session key, blank or oversized engagement ID or
reason, or more than 50 engagements. Keys and IDs are limited to 512 UTF-16 code
units and reasons to 2,000; it rejects rather than silently omitting specialists.
It does not verify session status, authenticity, specialist selection, form
provenance, or whether a constraint is truly decided. Form parsing, session
creation, permission checks, posting, quoting, and read-back are outside this
helper. It is not exported from the shared package entry point or wired to live
services. The integration owner must connect the renderer to an authorized delivery
flow and verify the resulting GitHub comment; issue acceptance for posting remains
open. A round limit is not a duration, so the existing pre-session quote remains a
separate requirement under ADR 0006.
