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
- Redacts complete opaque GitHub installation tokens, including the app-qualified
  `ghs_APPID_JWT` format with underscores, periods and hyphens. Matching does not decode
  JWT claims or infer whether a credential is authentic. It consumes trailing allowed
  token punctuation too; adjacent punctuation from that alphabet can be conservatively
  removed. Existing legacy GitHub token detection remains supported. GitHub's
  [May 2026 format guidance](https://github.blog/changelog/2026-05-15-github-app-installation-tokens-per-request-override-header/)
  describes both formats, and its
  [October 2026 rollout announcement](https://github.blog/changelog/2026-10-02-stateless-github-app-installation-tokens-rolled-out/)
  confirms the new default. This is text redaction, not installation-token validation.
  Matching uses the canonical publication text emitted by the existing bounded
  Markdown parser and cleanup steps. Generated removal markers and actual formatting
  delimiters carry provenance; literal code remains credential-visible text without
  acquiring HTML, image or link ownership. Four immutable matching views combine
  decoded escapes/entities with retaining or omitting generated markers and retaining
  or omitting visible emphasis/code delimiters in prose, including unmatched
  delimiters. Literal code punctuation is not omitted by this representation view.
  Entity and backslash spellings of a recognized credential are still conservatively
  decoded for matching inside inline, fenced and indented code; this can hide a
  credential-like code example. This recognition never grants decoded punctuation
  HTML, image or link ownership. Fallback cleanup masks parser-decoded literal bytes
  while identifying syntax and keeps their visible content and original offsets. Matching spans are merged before any
  credential prefix is removed, so a partial match cannot hide a complete match in
  another view. True whitespace and block breaks remain boundaries.
  Actual removals also carry private bounded recognition summaries and value
  occupancy. A URL/image/HTML/email removed as an entire credential value occupies
  that value's slot, preserving following whitespace-separated evidence; formatting
  gaps still permit split keys and partial values to match. Removed installation
  anchors, including partial `ghs_` prefix fragments, can recognize an immediately
  adjacent visible suffix. These summaries contain at most a prefix fragment and
  twenty body characters per candidate, never the raw removed node. Href targets
  seed the boundary before their retained label independently of the trailing
  removal marker, so unrelated label evidence stays outside redaction intervals.
  Summaries are transported with canonical UTF-16 offsets through cleanup and
  retired after installation matching; only canonical text reaches output escaping.
  Long recognizable bodies can be compacted before parsing without changing their
  prefix or punctuation: distinct case-normalized alphanumeric runs receive distinct
  ASCII letters absent from the input, decoded input and generated marker vocabulary.
  Equal runs retain equality for reference resolution. If no such letter is available,
  that run keeps the ordinary parser bound. Trusted compaction evidence ensures a
  shortened credential cannot be published as ordinary prose; it does not turn an
  unrelated short `ghs_` mention into a credential.
  Raw-prose `\href{target}{label}` cleanup retains the label and removes the first
  argument. Its introducer and brace delimiters must have syntax provenance;
  escaped/entity-decoded introducers or delimiters and literal code cannot own a
  link and retain their noncredential arguments. Syntax ownership is resolved before
  deleting parser-decoded private markers or invisible controls, so deletion cannot
  synthesize a new href or reference-image introducer. URL and email removal is a
  separate global text privacy policy: it also applies inside code and retained
  literal arguments, without claiming that those bytes own link syntax.
  A conservative malformed-reference cleanup also removes explicit reference images
  with corresponding URL-like declarations containing extra prose. It applies only
  to parser-confirmed prose, never literal code or unresolved shortcut images.
  If raw input or a parser prefix was clipped, recognizable `ghs_` fragments are
  conservatively redacted even below the ordinary 20-character detection floor;
  this can also hide short token-like prose in already-truncated input. Canonical
  offset metadata and matching remain bounded by the existing input cap. Sorting
  and merging spans takes O(n log n) time within that cap; parser input and nesting
  limits remain unchanged.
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
  characters are removed before pattern matching; U+200B is inserted only after
  redaction to neutralize mentions and GitHub shorthand references.
- Removes Markdown images, link destinations, reference definitions and raw HTML;
  safe link labels and code text are retained where possible, with removal markers.
  There is no link allowlist, and link and image contents are never fetched. Plain
  text bypasses parsing; for markup exceeding 4,096 UTF-16 units, a surrogate-safe
  prefix is parsed and an explicit omission marker is included within the output bound.
  Installation-token matching runs after canonical cleanup and before destructive
  generic credential redaction. Generic patterns, balanced composite values, quoted
  keys and scalar assignments use a direct canonical projection omitting only
  parser-owned hidden syntax and generated markers, with offsets mapped back to
  canonical text. A removal marker cannot introduce a false whitespace boundary
  inside a credential value; genuine whitespace and unrelated markers remain.
  Controls and internal markers are stripped again
  after entity decoding. Recursive containers that reach the parser nesting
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
