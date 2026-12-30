# Delivery list link integrity

`nextCursor` in `packages/github-app/src/client.ts` parses GitHub pagination
`Link` headers with a bounded single-pass scanner instead of splitting on commas
and matching only a trailing `rel="next"`. Previously, a `next` relation followed
by another parameter was ignored, causing a continuing page to appear terminal.

The parser enforces the existing 4,096-character header limit alongside explicit
bounds on link entries (64) and parameters per entry (32). It rejects ASCII
control characters other than horizontal tab, tracks angle-bracketed URI
references and quoted parameter values (including escaped characters), compares
parameter names and whitespace-separated `rel` tokens case-insensitively, and
accepts both quoted and token `rel` values in any parameter order.

Any ambiguous, malformed, or duplicate `next` target rejects the entire listing
with `DeliveryError('response')`, including duplicate `rel` parameters on a
single entry, extended `rel*` parameters, unterminated quotes, dangling escapes,
missing angle brackets, trailing commas, and multiple entries carrying a `next`
token. Existing target validation remains unchanged: fixed origin
(`https://api.github.com`), fixed path (`/app/hook/deliveries`), no userinfo or
fragment, allowed query parameters (`cursor` required once, optional `per_page=100`),
bounded cursor format, loop guard, and three-page cap.

Errors omit raw `Link` header contents and cursor values, return no partial
rows, and release the process-wide active-listing guard in `finally`. Both
`listInternal` and `listInternalWithCompleteness` share this path; no public API
or network behavior changes.

Verification uses injected transports and synthetic keys only. Live GitHub App
installation, trusted identity, tenant mapping, and `DeliveryReconciliation`
persistence remain open outside this change.
