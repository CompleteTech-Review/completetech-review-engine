# TrustKeeper review contract

Refs #518 (`CTR-E15-F10-T02`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.
The manifest already states the six areas of scope and declares the evidence sources;
this offline contract supplies `trust-keeper-review-rubric@0.1.0` and a structured
model response. It does not establish reference resolution or runtime execution.

Review login and account recovery paths, including authentication failure and bypass;
session issuance, rotation, expiration and revocation; OAuth/OIDC state, nonce, issuer
and redirect validation; role and permission checks at each access boundary; tenant
isolation for reads and writes; and personal-data exposure in responses, logs and
other outputs. Identify the affected boundary, preconditions, impact and specific
remedy. Distinguish a concrete code-supported hypothesis from a verified result;
report missing evidence rather than assuming a check passed.

| Actionable output       | Finding type           | Maximum evidence level |
| ----------------------- | ---------------------- | ---------------------- |
| Authorization bypass    | `authorization-bypass` | `test_reproduced`      |
| Session weakness        | `session-weakness`     | `test_reproduced`      |
| Tenant-isolation defect | `tenant-isolation`     | `test_reproduced`      |
| Privacy leak            | `privacy-leak`         | `test_reproduced`      |

These are conservative ceilings for the manifest's enhanced CI test sources, not
assignments. Without CI evidence, TrustKeeper findings reach at most `model_inferred`,
as stated by the feature. The model response accepts only `model_inferred`, even if
context mentions CI. Promotion requires independently validated evidence matched to
the finding; this contract does not implement that binding or claim that a test ran.

`buildTrustKeeperPrompt` puts the caller's authorized shared PR context bytes first,
then appends the rubric, allowing provider prefix caching. The caller must obtain the
run-bound artifact through the authorized context path; this string template does not
authenticate it, configure provider caching or invoke a model. Context is untrusted.
The strict response schema rejects unknown fields, including free-text verdicts and
decisions. Policy, not a model verdict, computes decisions from validated findings
and mandatory work. The contract is not wired into manifest resolution or the shared
runtime. Original specification sections remain unavailable for comparison.
