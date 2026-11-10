# Webhook signature verification

<!-- ctr-key: CTR-E04-F01-T02 -->

GitHub App deliveries to `POST /github/webhooks/review` and `POST /github/webhooks/planner`
are verified against the `X-Hub-Signature-256` header before the request can reach the
handler. The verifier lives in `apps/api/src/webhook-signature.ts`; the route wiring is in
`apps/api/src/webhook-ingress.ts`. Admission and body bounds are documented in
[webhook-ingress.md](webhook-ingress.md) and are unchanged here.

This step only verifies. A valid delivery still answers `503`. Nothing is persisted,
queued or acknowledged until durable acceptance
([CTR-E04-F01-T03](https://github.com/CompleteTech-Review/completetech-review-engine/issues/292))
replaces the handler.

## Algorithm

- Header: `X-Hub-Signature-256`. Its value must be exactly `sha256=` followed by 64
  lowercase hexadecimal characters. Uppercase, a bare digest, surrounding whitespace, a
  different prefix or any other length is malformed.
- Digest: HMAC-SHA-256 over the exact bytes of the request body, keyed with the app's
  secret (its UTF-8 bytes), computed with `node:crypto`. The body is never decoded,
  parsed or re-serialized before verification, so invalid UTF-8, a byte order mark, CRLF
  line endings and form-urlencoded bodies are checked as received.
- Comparison: `crypto.timingSafeEqual` over the two 32-byte digests.
- No SHA-1. `X-Hub-Signature` (HMAC-SHA-1) is not read and is never a fallback. GitHub
  documents it as legacy only.
- Repeated headers: Node joins a repeated `X-Hub-Signature-256` with `, `. The joined value
  is malformed, so a duplicate is rejected even when one of its copies is valid.

Reference: [Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).
The documented example (secret `It's a Secret to Everybody`, payload `Hello, World!`)
produces `sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17`.
RFC 4231 test case 2 is also checked through the same primitive.

## Secrets and configuration

Each app has a current secret and an optional previous secret. Both are validated by
`@ctr/config`: at least 16 characters, used byte-for-byte, never trimmed, and redacted by
`redactConfig`. Blank values count as unset.

| Variable                                 | App     | Purpose                                                              |
| ---------------------------------------- | ------- | -------------------------------------------------------------------- |
| `GITHUB_WEBHOOK_SECRET`                  | review  | Current review secret. Without it, the review route answers `503`.   |
| `GITHUB_WEBHOOK_SECRET_PREVIOUS`         | review  | Retiring review secret, accepted only while the current one is set.  |
| `GITHUB_PLANNER_WEBHOOK_SECRET`          | planner | Current planner secret. Without it, the planner route answers `503`. |
| `GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS` | planner | Retiring planner secret, accepted only while the current one is set. |

Rules:

- A previous secret without its current secret fails configuration at process start. The
  error names the variable and never its value.
- The planner never falls back to the review secrets, and the review never falls back to
  the planner secrets. An app with no current secret is unavailable even when the other
  app is configured.
- Every configured key for the app is checked on every request. No check stops early, so
  the work and the number of comparisons do not reveal which key matched.

## Responses

Checks run after admission (`404`, `405`, `415`, `413` and `400` are unchanged) and after
the body is read within its ceiling.

| Condition                                                               | Response                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| App has no current secret (whatever the signature)                      | `503` `webhook_unavailable`                                          |
| Signature missing, malformed, duplicated, or matching no configured key | `401` `invalid_signature`, `Webhook signature is missing or invalid` |
| Signature matches the current or previous secret                        | `503` `webhook_unavailable` (no success response yet)                |

The `401` body is fixed. It echoes neither the header, the digest, the body nor a secret.

## Rotation

1. Set `GITHUB_WEBHOOK_SECRET_PREVIOUS` to the value the app is about to retire, and set
   `GITHUB_WEBHOOK_SECRET` to the new value. Restart the API.
2. Change the GitHub App's webhook secret to the new value. Deliveries signed with either
   secret are accepted during this window.
3. Once deliveries signed with the new secret are confirmed, unset
   `GITHUB_WEBHOOK_SECRET_PREVIOUS` and restart. Deliveries signed with the old secret now
   answer `401`.

Planner rotation uses the `GITHUB_PLANNER_WEBHOOK_SECRET` pair in the same way. The two
apps are independent: rotating one does not change how the other verifies.

## Logging

- A rejected signature is logged as `webhook signature rejected` with the status code.
  Neither the header value nor the body is logged.
- The configured redaction list still censors `X-Hub-Signature-256` and `X-Hub-Signature`
  in any log record that carries headers (see `apps/api/test/logger-redaction.test.ts`).
- Secret values never appear in configuration errors or in `redactConfig` output.

## Not in this change

- No persistence, queue, acknowledgement, success response or handler seam.
- No vendor or GitHub call, and no new permission or authorization policy.
- No change to admission, body bounds, parser-error handling or the root request guard.

## Verification

- `apps/api/test/webhook-signature.test.ts` (verifier unit tests): the GitHub documented
  vector and RFC 4231 case 2; accepted and rejected header formats; SHA-1 rejected;
  one-bit digest change; tampering, re-serialization, invalid UTF-8, BOM and CRLF bytes;
  empty and form-urlencoded bodies; key position, unknown keys, empty key list; and a spy on
  `timingSafeEqual` asserting one comparison per configured key for every outcome.
- `apps/api/test/webhook-signature-ingress.test.ts` (routes, `buildApp` with parsed
  configuration): valid current and previous signatures on both routes; wrong, missing,
  malformed, SHA-1, tampered and duplicated signatures; exact bytes; planner and review
  isolation, including unconfigured apps that must not fall back; rotation removal and
  replacement; unconfigured routes; and trace-level logs without body, header or secret.
- `packages/config/test/webhook-secrets.test.ts`: accepted pairs, byte-exact values, no
  planner fallback, blank handling, previous-requires-current, min length without echo,
  and redaction.
- Mutation checks, each of which fails the intended assertion: `===` in place of
  `timingSafeEqual`; stopping at the first matching key; bare, uppercase, whitespace and
  prefix-case variants accepted; malformed headers passing; first copy of a duplicate taken;
  previous key ignored; planner fallback to review; unconfigured route answering `401`;
  verification skipped; header logged; body re-serialized; previous without current accepted;
  previous secret not redacted or without a minimum length; planner previous not wired; and
  the header echoed in the `401` body.

## Risks and rollback

- Risk: a wrongly configured secret makes deliveries fail with `401`, and those deliveries
  are not persisted. The rotation window above keeps both secrets valid while the change is
  made, so a mismatch can be corrected without a gap.
- Risk: the 25 MB body ceiling is still buffered before verification. This is unchanged
  from the ingress scaffold.
- Rollback: revert `apps/api/src/webhook-signature.ts`, the verification hook in
  `apps/api/src/webhook-ingress.ts`, the secret wiring in `apps/api/src/app.ts`, and the
  configuration keys in `packages/config/src/index.ts`. Nothing is persisted, so there is no
  data to undo.
