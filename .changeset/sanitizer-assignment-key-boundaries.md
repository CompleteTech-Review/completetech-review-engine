---
'@ctr/core': patch
---

Protect adjacent credential values when assignment names exceed the bounded matcher
length. Temporarily alias long credential names during redaction and restore their
text afterward, including quoted names and composite values. Skip assignment
matching when no credential keyword is present to preserve performance headroom on
long ordinary input.

Redact multiword entity-quoted scalar values before raw assignment matching loses
key association, including mixed literal/entity quote pairs and bounded input that
cuts off an encoded-quoted value. Preserve ordinary fields and existing code/prose
entity handling outside credential values.

Recognize complete stateless GitHub installation-token character shapes, including
underscores, periods, hyphens and trailing allowed characters. Keep mixed
encoded/escaped characters and complete flat inline formatting associated with the
installation-token prefix before redaction. Preserve legacy token detection and
unrelated JWT/prose text without parsing or verifying JWTs.

Protect raw cuts inside closing markers, entities and escapes; recognize complete
flat code spans with longer backtick runs. Withhold unsafe alias names containing
embedded assignment syntax rather than restoring credential values. Avoid rebuilding
clean ASCII and allocating code-point arrays when text already fits its bound,
without changing redaction rules or test/resource limits.

Keep contiguous token characters private when ordinary separated prose shares a flat
formatting span, while retaining the prose and its existing presentation handling.

Retain cutoff provenance from the initial UTF-16 bound, code-point bound and markup
bound through normalization. Account for code-span edge-space/newline normalization
and ordinary non-token punctuation without exposing already-associated token tails
or removing genuinely separated prose.

Keep entity-encoded removable controls associated with an installation-token body,
including complete flat spans containing only those controls. They contribute zero
body characters, so they cannot satisfy the minimum token length; visible entities
and real whitespace remain boundaries.

Preserve named/numeric backslash escape state inside encoded quoted scalars even
when the outer quotes are literal, and recognize encoded escapes before removing
installation-token prefixes. Keep Markdown-escaped credential-name punctuation in
adjacent assignment headers. Redact retained token fragments at a known input cut
even when the cut removes the minimum-length suffix; uncut short shapes stay intact.
The same unit scanner carries cutoff provenance through complete encoded escape
introducers, transparent controls, partial escaped entities and empty retained
formatting openers, rather than interpreting each retained fragment independently.

Keep encoded padding attached to complete quoted scalar values. Recognize combined
entity/escape spellings of credential names in a bounded source-mapped view, without
changing ordinary code/prose presentation. Preserve literal control-only flat spans
until installation-token recognition so initial normalization cannot expose a suffix.

Use one source-mapped entity reader for scalar quotes and installation-token units.
Keep composed encodings, repeated escapes and multi-character entities attached to
their prefix while preserving actual whitespace and visible non-token boundaries.

Include encoded outer quotes and normalized header tails in private credential
aliases, and retain actual cutoff association inside incomplete composed entities.
Normalize removable controls during entity recognition so a newly exposed outer
entity cannot discard its scalar or token association.

Avoid impossible entity scans after the last semicolon, reuse up to 128 decoded
entity spellings per recognition scan, and bypass per-character control replacement
for printable ASCII while retaining all resource assertions and input bounds.

Apply the markup parser's actual source cutoff before parsing; do not relocate it
to a shortened display after whitespace or reference definitions are removed.
Preserve complete short token shapes separated from those source cutoffs.

Keep preceding quoted scalars separate from following encoded credential headers.
Consume complete literal and encoded scalars before later key matching, and retain
cutoff provenance through unfinished inner entity prefixes without crossing real
whitespace or punctuation boundaries.

Preserve complete scalar quote envelopes around differently encoded inner quotes,
while keeping explicit following fields separate. Normalize encoded quote pairs
before header aliases and honor exact backtick-run widths inside flat code spans so
literal punctuation cannot consume ordinary evidence through a fictitious span.

Recognize normalized ordinary field names and completed unquoted fields before
later quoted values or prose, so a mixed scalar close cannot borrow their quote.
Follow successive explicit fields, including quoted values with padded contents.
Recognize escaped ordinary-name punctuation and padded paired prose without borrowing
their quotes; retain a credential closer when the quote is followed by a new assignment.
Retain complete credential envelopes whose closing quote is attached to field-like
private content, with recognition-only source positions and bounded scans.
