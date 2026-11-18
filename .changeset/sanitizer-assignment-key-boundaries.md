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
