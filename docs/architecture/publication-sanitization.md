# Publication sanitization

Finding titles, bodies and file locations are model- or tool-derived and must be treated
as untrusted. Before they are interpolated into a customer-facing review, inline comment
or check output, pass them through `sanitizePublishedText` from `@ctr/core`.

## What the sanitizer does

- Redacts common credential shapes: private-key blocks (including PGP, OpenSSH,
  encrypted and lowercase forms), GitHub/AWS/Slack tokens, bearer tokens, database URLs
  (including driver-suffixed forms such as `postgresql+psycopg://`), and
  `password`/`secret`/`token`/`api_key` assignments. Names may be prefixed or suffixed
  (for example `DB_PASSWORD`, `AWS_SECRET_ACCESS_KEY`, `PASSWORD_HASH_VALUE`) up to 500
  characters on either side of the keyword, and JSON-quoted keys such as
  `{"password": "..."}` are covered. Longer ASCII credential-shaped names and quoted
  names receive private aliases during matching so adjacent values remain protected
  without raising regex repetition limits. Safe original names are restored afterward;
  a name with credential-bearing text before an embedded assignment delimiter is
  withheld so restoring it cannot reintroduce a credential value.
  Entity-encoded names, Markdown-escaped name punctuation and possible encoded
  assignment delimiters keep neighboring
  assignment headers intact until markup decoding and the second redaction pass. Single- and
  double-quoted scalar values whose opening or closing quote uses a named, decimal or
  hexadecimal entity are redacted before raw scalar matching can discard their key.
  Named and numeric backslash entities retain quote-escape state, including between
  literal outer quotes and across controls removed during publication normalization.
  Encoded whitespace and removable controls before the opening scalar quote retain
  the complete value's association with its header. Credential-name recognition
  combines entity decoding, removable-control normalization and escaped punctuation.
  A bounded stack handles repeatedly encoded names without repeated full-input passes;
  source positions preserve each original header and its semicolon boundaries.
  Header aliases include encoded outer quotes and trailing normalized padding through
  the literal delimiter. A preceding quoted scalar is excluded from header aliases;
  scalar recognition advances past completed literal values before finding the next
  assignment. Control removal occurs during entity recognition, including
  when removing an inner control exposes the rest of an outer entity.
  Scalar quotes and installation-token units use that same bounded entity decoding
  so composed encodings cannot discard a credential prefix before a later pass.
  A complete scalar keeps its matching source quote spelling when a differently
  encoded inner quote would otherwise shorten the value. Quote positions are indexed
  once, with escape state; a quote belonging to a following explicit field does not
  become the preceding scalar's closer. Ordinary field headers use entity-normalized
  names and Markdown-escaped name punctuation with literal delimiters, including an
  unquoted field followed by another quoted field or paired, optionally padded prose.
  A new assignment directly after a quote distinguishes a credential closer from a
  padded prose opener. A quote attached to an unquoted value can still close
  the credential envelope; field-like text inside that envelope remains private.
  Entity-bearing input is normalized before
  quoted-key alias matching, so mixed quote pairs cannot join neighboring values into
  an invented credential name.
  This scan uses recognized credential headers with literal assignment delimiters;
  ordinary code/prose entities keep their existing presentation behavior. An encoded
  opening quote without a closing quote is redacted through the bounded input tail.
  Explicit following assignment headers remain outside a complete scalar, including
  after a comma or semicolon without a space. Suffix text without an assignment header
  retains its existing redaction rules.
- Recognizes installation-token bodies after `ghs_` using letters, digits,
  underscores, periods and hyphens, including trailing allowed characters. This is
  shape recognition, without JWT parsing or verification. Raw matching retains
  encoded/escaped token characters and complete flat inline-formatting spans so an
  early redaction cannot leave a decoded suffix. Encoded backslashes followed by
  allowed escaped token punctuation, including repeated escape introducers, remain
  part of that same shape. Multi-character entities count their decoded characters;
  removable-control entities still count zero. Whitespace and ordinary field
  delimiters stop the scan; unrelated JWT-shaped text remains readable. A known raw
  input cut also bounds a contiguous formatted token tail when its closing marker
  has been omitted or split, including cuts inside an entity or escape. A recognized
  token prefix intersecting a known input cut is withheld even if fewer than 20 body
  characters survive; an uncut short shape retains its existing minimum-length rule.
  This includes cuts after an encoded escape introducer, within its escaped entity,
  across removable controls, or immediately after a flat formatting opener.
  Composed entity prefixes retain the same cutoff association after decoding their
  complete inner units, including a trailing stack of unfinished inner prefixes;
  their raw semicolons do not become token boundaries. Actual separating whitespace
  or punctuation still ends that association.
  Inline code delimiters may have any matching run width within the input bound.
  Literal backtick runs of a different width inside a flat code span do not close it
  or create another token-associated span. Token characters before non-token
  punctuation or whitespace remain private when separated ordinary
  prose shares the same flat span. Recognition accounts for code-span edge spaces and
  newline normalization, while retaining actual separating whitespace. Token recognition
  handles both raw input cuts and the markup parser cut before lossy parsing can remove
  trailing whitespace or reference definitions. The second redaction pass uses the normal
  minimum length instead of treating the shortened display's end as a new source cut.
  Literal and entity-encoded controls removed by the
  publication policy remain associated with a token before its prefix is redacted,
  including flat spans that contain only removable controls. Those controls contribute
  zero token characters; visible decoded punctuation and actual whitespace still
  separate ordinary evidence. Arbitrarily
  nested or link/HTML-interrupted token fragments are
  outside this recognizer's coverage.
- Redacts nested object and array values after a credential key as a unit, so
  `{"password": {"secret": "..."}}` and `{"password": ["..."]}` do not leave the inner
  value readable. Malformed suffix text between a quoted key and its delimiter is
  consumed with the key rather than left behind. An unbalanced top-level object/array
  value is redacted to the end of the text (fail closed); inside a quoted string it is
  bounded by that string so the rest of the body survives. Whitespace-separated key-like
  text is not treated as a reliable string boundary in malformed JSON: an unclosed
  credential composite is redacted to the end rather than risk an unlabeled secret in
  its tail.
- Keeps a following assignment separate: `password="x",secret="y"` redacts both values
  instead of swallowing the second key, and a quoted assignment string preserves its
  enclosing quotes.
- Removes canonical internal markers even when the numeric index is missing.
- Strips C0/C1 control characters and bidi/line-separator/word-joiner characters
  (including U+061C, U+200B/U+200C/U+200D, U+200E/U+200F, U+202A-U+202E,
  U+2060-U+206F, U+180B-U+180E, U+034F, U+3164, U+FE00-U+FE0F, U+2028/U+2029,
  U+FEFF, U+00AD, U+E000-U+F8FF, U+F0000-U+FFFFD and U+100000-U+10FFFD). Existing zero-width
  characters are removed before assignment matching. A complete flat span containing
  only removable controls temporarily retains one control for installation-token
  recognition, then discards it before subsequent matching or rendering. This keeps
  ordinary empty-span presentation unchanged. U+200B is inserted into the final
  output only after redaction to neutralize mentions and GitHub shorthand references.
- Removes Markdown images, link destinations, reference definitions and raw HTML;
  safe link labels and code text are retained where possible, with removal markers.
  There is no link allowlist, and link and image contents are never fetched. Plain
  text bypasses parsing; for markup exceeding 4,096 UTF-16 units, a surrogate-safe
  prefix is parsed and an explicit omission marker is included within the output bound.
  Credential redaction runs before and after parsing, with controls and internal markers
  stripped again after entity decoding. Recursive containers that reach the parser nesting
  limit receive an omission marker; retained leaf content does not. A bounded, quote-aware
  scan removes multiline HTML block tags, comments, declarations, processing instructions
  and CDATA with markers. Unfinished tags recover only at a delimiter inside the still-open
  quoted value, or are removed through the end of the block; surrounding evidence is retained
  where possible. In inline prose, unfinished tags and processing instructions with
  attribute assignments, external declarations, and CDATA are removed across text,
  line breaks and emphasis. Bare mentions and code tokens remain separate; ordinary prose
  after an attribute run is retained where possible. Parsed prose link destinations are removed even when
  adjacent to text; use code spans or fences for code that resembles a link.
- Neutralizes mentions, email-like GFM references, GitHub issue and commit shorthand,
  and policy separator text. Numeric agent-version display remains readable.
- Escapes remaining Markdown metacharacters, including table pipes and code fences.
  ASCII dollar signs in untrusted text become fullwidth dollar signs (＄), so GitHub
  cannot interpret them as inline or display math delimiters. This changes copied text;
  no trusted HTML is introduced for this purpose.
- Bounds the result. The publisher uses 500 units for titles/locations and 4,000 for
  finding bodies; the database additionally bounds publication body to 65,535 characters
  and payload to 1 MiB.
- Caps the **entire composed review/check body** at 65,535 code points. The dry-run
  composer throws `ReviewBodyTooLargeError` instead of returning an over-limit payload;
  `assertReviewBodyWithinLimit` is the shared assertion the live publisher must call, and
  the bound counts code points so a non-BMP character counts once.

## Rules

- Never interpolate a finding title/body/file directly into Markdown.
- The GitHub file `path` field is an API path, not rendered Markdown; leave it exact and
  let the API validate it.
- The finding table and agent name render sanitized text outside code spans, so
  escaped underscores and other Markdown characters render correctly.
- Do not call the sanitizer twice; escaped text is not idempotent.
- Treat sanitized text as display text, not as trusted data for further parsing.
- Add tests for any future allowlist or new interpolation point.

The token parser is pinned to [markdown-it 15.0.3](https://markdown-it.github.io/markdown-it/).
Its maintainer [advisory GHSA-vfgh-jcmw-g37q](https://github.com/markdown-it/markdown-it/security/advisories/GHSA-vfgh-jcmw-g37q)
identifies 15.0.3 as patched for the HTML parsing resource issue. The sanitizer never
renders parser HTML and additionally limits parser input and nesting.
