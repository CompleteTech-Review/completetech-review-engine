# Publication sanitization

Finding titles, bodies and file locations are model- or tool-derived and must be treated
as untrusted. Before they are interpolated into a customer-facing review, inline comment
or check output, pass them through `sanitizePublishedText` from `@ctr/core`.

## What the sanitizer does

- Redacts common credential shapes: private-key blocks (including PGP and lowercase
  forms), GitHub/AWS/Slack tokens, bearer tokens, database URLs, and
  `password`/`secret`/`token`/`api_key` assignments including prefixed env-var names such
  as `DB_PASSWORD`, `ACCESS_TOKEN`, `CLIENT_SECRET` and `AWS_SECRET_ACCESS_KEY`.
- Strips C0/C1 control characters and bidi/line-separator characters.
- Removes external URLs. There is currently no link allowlist, so every link and image
  stays inert; adding an allowlist requires a security review.
- Neutralizes `@user` and `@team` mentions with a zero-width space.
- Escapes raw HTML and Markdown metacharacters, including table pipes, image/link syntax
  and code fences.
- Bounds the result. The publisher uses 500 units for titles/locations and 4,000 for
  finding bodies; the database additionally bounds publication body to 65,535 characters
  and payload to 1 MiB.

## Rules

- Never interpolate a finding title/body/file directly into Markdown.
- The GitHub file `path` field is an API path, not rendered Markdown; leave it exact and
  let the API validate it.
- The finding table renders the sanitized location as plain text, not a code span, so
  escaped underscores and other Markdown characters render correctly.
- Do not call the sanitizer twice; escaped text is not idempotent.
- Treat sanitized text as display text, not as trusted data for further parsing.
- Add tests for any future allowlist or new interpolation point.
