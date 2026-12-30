# Fixed review-command grammar

This is source preparation for child #1238 of #358 (CTR-E07-F09-T01,
CTR-REQ-030). Original Product Spec v1.2 sections 7/8 remain unavailable. The
grammar below is a bounded replacement engineering contract derived from the
child issue and its explicit implementation clarification: same-line reason text
is opaque data, including literal slash-command tokens. It does not establish
specification parity, accept an ADR or alter active customer behavior.

`packages/core/src/review-command.ts` supplies a pure, fixed, case-sensitive
parser, immutable limits and constant sanitized help text. There is no model or
provider dependency, I/O, reply publication, authorization, review mutation,
workflow cancellation, enqueue operation or completed-command audit. Recognition
never grants authority or proves execution. The existing `parsePlannerCommand`
is a repository precedent for fixed parsing, frozen results and constant help;
its whitespace behavior and runtime authorization are not inherited here.

## Complete-input grammar

| Complete input              | Result                                                        |
| --------------------------- | ------------------------------------------------------------- |
| `/review`                   | `{ kind: 'review' }`                                          |
| `/review full`              | `{ kind: 'full' }`                                            |
| `/review override <reason>` | `{ kind: 'override', reason }`                                |
| `/review dismiss <reason>`  | `{ kind: 'dismiss', reason }`                                 |
| Anything else               | The same frozen `{ kind: 'help', help: REVIEW_COMMAND_HELP }` |

The words, slash and separators are exact: lowercase ASCII words, ASCII slash
U+002F and one ASCII space U+0020 between command fields. No leading or trailing
padding is accepted. Command recognition never trims, normalizes case, decodes
escapes, removes Markdown or extracts a substring. Complete words must match;
`/reviews`, `/review fullish` and `/review full extra` return help.

Every input must fit **2048 UTF-8 bytes**, inclusive. The parser first rejects
nonstrings without coercion, then checks UTF-16 length as an inexpensive lower
bound and checks UTF-8 bytes. It never truncates. A reason is bounded before
returning a recognized result to **1000 UTF-8 bytes**, inclusive, independently
of the input cap. Because the longest prefix is 17 ASCII bytes, the reason cap
currently makes every accepted command smaller than the input cap. Both bounds
remain explicit; hitting the input cap does not make a malformed command valid.

All Unicode general-category Cc controls, Cf format characters, Cs lone
surrogates, Zl line separators and Zp paragraph separators are rejected anywhere
in the input. This includes tabs, CR/LF, C1 controls, BOM, zero-width joiners and
bidi controls. Valid surrogate pairs, letters, combining marks, symbols,
private-use and unassigned code points are not normalized or reinterpreted.

Reasons must contain at least one character and must equal their ECMAScript
`String.prototype.trim()` result. This is a rejection check only: the original
text is returned unchanged. Thus all-whitespace reasons and leading/trailing
Unicode whitespace fail. Ordinary internal spaces, including repeated ASCII
spaces and non-ASCII spaces, are retained. A reason is untrusted data: markup,
quotes, shell-like strings, URLs and literal `/review` tokens are not instructions
to this parser. For example, `/review override Re-run because /review full used
a stale head` is one override result whose entire suffix is the reason. The
parser never recursively parses the reason or returns multiple actions.

All multiline inputs fail, including surrounding blank lines and stacked
commands. Prose, quotes, fenced blocks, Markdown lists and indented examples
also fail because the entire raw input must match. In particular, neither a tab
nor four spaces can be trimmed away to promote an example to a command. This
module does not attempt transport routing: a future handler decides which
inputs warrant a help reply, using its own supported and authorized contract.

## Immutable data and future integration

`parseReviewCommand` returns owned frozen objects. Every field is a primitive;
there are no mutable nested references. `ReviewCommand` has readonly
discriminated variants containing only `kind`, a recognized operation's
untrusted `reason`, or fixed `help`. `REVIEW_COMMAND_LIMITS` is frozen and
`REVIEW_COMMAND_HELP` is a constant string. All rejected inputs share the same
help result, with no source text, diagnostic detail, actor, authority claim or
execution receipt. Help describes all four forms and explicitly requires
separate permission, current-head and audit checks; it reports no applied
override or dismissal. The parser emits no logs or diagnostics.

## Internal help delivery boundary

`apps/api/src/review-command-help.ts` composes the audited help result with two
injected ports: current reply authorization and a local writer. It accepts help
delivery only when trusted ingress has already marked the comment as a review
command attempt and supplied a verified binding for actor, repository, PR, head
and comment identity. Unverified events, unrelated discussion and incomplete
bindings are ignored before audit, authorization or writing. The adapter does
not classify comments or activate webhooks.

For malformed attempts, the adapter calls `authorizeReviewCommand`, waits for
its audit acknowledgement, checks current reply authorization for the captured
target, and then calls the writer with only `REVIEW_COMMAND_HELP`, that trusted
target and a deterministic delivery identity. The identity is derived from the
bound actor, repository, PR, head and comment ID so a local writer can recognize
redelivery. The writer must enforce deduplication for that identity. Denied or
unavailable authorization and failed audit cause no write. Writer errors return
unavailable without exposing error text; completion may be uncertain, so a
retry uses the same identity. Recognized commands retain the existing
`authorizeReviewCommand` path and are not sent through this help writer.

This is an offline composition boundary, not a production transport. A caller
must still provide trusted ingress classification, a current reply authorization
implementation, and a writer with durable deduplication. No webhook is enabled,
no message is posted to GitHub, and this adapter does not authorize or execute a
recognized command. Consumers must preserve command reasons as untrusted text,
escape them for their presentation context and avoid reflecting rejected input
into help or diagnostics. A pure parse result is not an audit receipt.

Focused offline parser tests cover all forms, exact words, whitespace, reason/input
byte boundaries, Unicode and controls, Markdown/prose/stacked input, opaque
hostile reasons, identical non-disclosing help and immutable outputs. These tests
and changed-file static checks provide component evidence only. Full `pnpm verify`,
two independent fresh final-candidate reviews, required exact-head CI and green
protected integration remain separate requirements. No mocked or static check
establishes deployed behavior or live permission enforcement.

Focused API adapter tests cover malformed text, unrelated discussion, missing
verification or binding, denied reply authorization, failed audit, duplicate
delivery and uncertain writer completion. They assert that input text and error
details do not appear in output or diagnostics and that only constant help is
passed to the writer.

Rollback removes this module, its export and documentation; it requires no data,
schema or active state change. Parent #358 and permission issue #359 stay open.
