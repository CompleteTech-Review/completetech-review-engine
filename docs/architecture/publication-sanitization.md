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
  `{"password": "..."}` are covered. Names beyond the 500-character bound are outside the
  redaction contract; the bound keeps the matcher linear.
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
  has been omitted or split, including cuts inside an entity or escape, after a code
  closer's single padding space/newline, or within a shorter retained backtick run. A recognized
  token prefix intersecting a known input cut is withheld even if fewer than 20 body
  characters survive; an uncut short shape retains its existing minimum-length rule.
  This includes cuts after an encoded escape introducer, within its escaped entity,
  across removable controls, or immediately after a flat formatting opener.
  Composed entity spellings (an entity whose decoded text forms another entity,
  such as `&amp;#103;` or `&am&#112;;bsol;`) are decoded for recognition. Tests
  cover such spellings in the `ghs_` prefix and in escape introducers, and a
  trailing stack of unfinished inner entity prefixes (`&am&#11`) at a known raw cut;
  their raw semicolons do not become token boundaries. Actual separating whitespace
  or punctuation still ends that association.
  A `ghs_` prefix is recognized whenever it is not preceded by an ASCII letter or
  digit, so `_`/`__` emphasis, escaped `\_` markers and `_`-attached occurrences are
  covered. Underscore markers are already token-body characters, so they need no
  separate span tracking; this deliberately over-redacts an identifier such as
  `x_ghs_` followed by a complete body. Legacy credential shapes (`ghp_`,
  `github_pat_`, `AKIA`, `xox*-`) use the same ASCII-alphanumeric boundaries (#1216).
  Inline code delimiters may have any matching run width within the input bound.
  Literal backtick runs of a different width inside a flat code span do not close it
  or create another token-associated span. Token characters before non-token
  punctuation or whitespace remain private when separated ordinary
  prose shares the same flat span. Recognition accounts for code-span edge spaces and
  newline normalization, while retaining actual separating whitespace. Token recognition
  handles both raw input cuts and the markup parser cut before lossy parsing can remove
  trailing whitespace or reference definitions. The second redaction pass uses the normal
  minimum length instead of treating the shortened display's end as a new source cut.
  Literal ASCII body runs use the same exact token alphabet in bulk. Cutoff entity
  source maps start at the first ampersand and retain its entire suffix, avoiding
  unrelated prefix allocation without bounding composed encodings to a short window.
  Literal and entity-encoded controls removed by the
  publication policy remain associated with a token before its prefix is redacted,
  including flat spans that contain only removable controls. Those controls contribute
  zero token characters; visible decoded punctuation and actual whitespace still
  separate ordinary evidence. The zero-width witness kept inside such a span for
  recognition does not count toward the raw input bound: the bound cuts at the same
  positions as the control-stripped text. The real end of input separates a flat
  span after a token like whitespace does, so a body tail after a closer
  (`` `ghs_…`tail ``, `**ghs_…**tail`) stays associated whether or not text follows.
  Enclosing code runs are paired in order within their Markdown block or table cell
  (escaped backticks do not open), so a token's own closer is never reused as the
  opener of a later span: after a complete code-wrapped token the scan consumes that
  closer and continues only through token characters or spans that immediately
  follow it, leaving separated prose, later code spans, paragraphs and list items as
  they render without the token. When the consumed closer belongs to a span opened
  immediately before the prefix, the opener is removed with the token; a span with
  earlier content is closed before the redaction instead of leaving a stray
  backtick. A single closing space/newline trimmed from an enclosing code span stays
  associated with its closer and adjacent token tail; the original leading trim is
  preserved when earlier code content or redactions remain. Two closing spaces still
  leave a real separator after normalization. At a proven raw/pre-bound cut, unmatched
  padded openers in the same inline block retain association through closing padding
  and incomplete backtick runs. A clipped final run cannot pair with an unrelated
  shorter opener and hide the wider opener. Complete code-run pairing and cutoff
  decisions use bounded block-lexer paragraph, heading, list and table-cell source ranges without
  inline expansion or HTML rendering. Escaped or already paired openers, earlier blocks, real
  separators, and the uncut end of input do not supply that cutoff exception.
  A padded flat span immediately after token characters retains conservative association
  when a newline-prefixed closer of at least three backticks resembles a fence start.
  That fallback cannot supply an enclosing opener for another token; actual whitespace
  within its body still separates ordinary evidence.
  Raw offsets also track quote/list continuation prefixes removed by block parsing,
  so one normalized code-edge newline remains associated across those prefixes while
  extra content whitespace remains a separator. At a proven input cut, a separate
  bounded block parse with one synthetic ordinary character exposes a trailing empty
  continuation prefix; that character supplies no token body, delimiter or output.
  A cut inside bounded indentation before a still-missing quote marker is ambiguous:
  within that same quoted inline block, an unmatched padded opener conservatively
  withholds the token fragment. Complete continuation prefixes still retain extra
  content whitespace as a real separator; earlier blocks cannot supply the opener.
  When a token absorbs only the first word
  of a following multi-word code span, the rest of that span keeps its own opener and
  padding. Emphasis markers
  are not re-emitted in that case because their role is not known. Arbitrarily nested or link/HTML-interrupted token fragments are
  outside this recognizer's coverage, and so is formatting inside the `ghs_` prefix
  itself (`**ghs**_…`, `gh*s*_…`, `ghs*_*…`): the prefix must be contiguous apart from
  removable controls, entity and escape units. That case behaves as on main and, with
  the same split for legacy shapes, is tracked in #1218.
- Redacts nested object and array values after a credential key as a unit, so
  `{"password": {"secret": "..."}}` and `{"password": ["..."]}` do not leave the inner
  value readable. Malformed suffix text between a quoted key and its delimiter is
  consumed with the key rather than left behind. An unbalanced top-level object/array
  value is redacted to the end of the text (fail closed); inside a quoted string it is
  bounded by that string so the rest of the body survives. Whitespace-separated key-like
  text is not treated as a reliable string boundary in malformed JSON: an unclosed
  credential composite is redacted to the end rather than risk an unlabeled secret in
  its tail.
- Withholds a complete exact-spelling encoded scalar envelope (#1203): when a credential
  key already recognized by the assignment matchers is followed by a literal `=`/`:` and an
  encoded quote opener (`&quot;`, `&#34;`, `&#x22;`, `&apos;`, `&#39;`, `&#x27;`, or one of
  these behind `&amp;` layers), the value is withheld through the next unescaped occurrence
  of the same source spelling. Literal quotes, other spellings, later prose, field names and
  quote parity never close it. A literal or encoded backslash escapes the following unit,
  including across removable controls. A header inside an existing JSON-like literal quoted
  string is left to the literal matchers, and literal openers are not affected.
  Every existing pass still runs on exactly the text it would otherwise see; the envelope
  endpoints are carried alongside (by replacement offsets, and through Markdown parsing as
  in-band Private Use Area markers that are stripped before detection and again after
  parsing, so they cannot survive normalization and any entity decoding to a marker fails
  marker-free equality before control stripping). The envelope is withheld only after all
  existing redaction and link removal, so the result never shows text the existing passes
  remove; withheld width is tracked out-of-band through presentation and truncation rather
  than via invisible filler, preserving both line-start Markdown escapes and the final
  truncation point.
  This is deliberately conservative. Without an exact closer (including mixed-spelling
  input such as a `&quot;` opener closed only by `"` or `&#34;`), everything from the
  opener to the end of the bounded input is withheld, including ordinary prose such as
  `token=&quot;abc and later evidence`. Encoded backslashes before controls are treated as
  escapes even where Markdown would not decode them, which can extend the envelope. If
  the marked Markdown result differs from the unmarked one, everything from the first
  difference is withheld; a closer whose opener was removed with markup withholds the
  preceding text. A closed literal quoted value immediately after a credential header is
  left to the literal matchers, while unclosed stray quotes and non-credential strings do
  not suppress later encoded envelopes. Unrestricted mixed-quote preservation (#1186),
  overlong or encoded keys and encoded assignment delimiters (#1117) are not claimed.
- Keeps a following assignment separate: `password="x",secret="y"` redacts both values
  instead of swallowing the second key, and a quoted assignment string preserves its
  enclosing quotes.
- Removes canonical internal markers even when the numeric index is missing.
- Strips C0/C1 control characters and bidi/line-separator/word-joiner characters
  (including U+061C, U+200B/U+200C/U+200D, U+200E/U+200F, U+202A-U+202E,
  U+2060-U+206F, U+180B-U+180E, U+034F, U+3164, U+FE00-U+FE0F, U+2028/U+2029,
  U+FEFF, U+00AD, U+E000-U+F8FF, U+F0000-U+FFFFD and U+100000-U+10FFFD). Existing zero-width
  characters are removed before pattern matching; U+200B is inserted only after
  redaction to neutralize mentions and GitHub shorthand references.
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

## Remaining scalar work

Issue #1202 isolates installation-token recognition. The existing credential
assignment/key/literal-scalar matchers are not modified. A seeded differential probe
against the default-branch sanitizer (60,000 calls without a `ghs_` letter
sequence, including control-only flat spans, entities, quotes, assignments and
padding around the raw bound at `maxLength` 100, 500 and the default) found no
output differences; this is probe evidence, not a proof for all inputs. Encoded scalar envelopes after a credential
header are tracked separately in #1203 and are not changed here.

Issue #1186 retains the proposed
overlong/encoded-key and mixed-quote scalar changes; its combined candidate is not
merged because quote-role heuristics introduced a known privacy regression. The
scalar candidate and its tests remain preserved separately. No completion of its
broader scalar acceptance is claimed here. Parent #1117 retains encoded delimiters and #1088 retains nested
formatting and link/HTML-interrupted token presentations. ADR0011 remains Proposed.
