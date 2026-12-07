# Cross-repository CI smoke consumption (`completetech-review-evals` & `completetech-review-action`)

<!-- ctr-key: CTR-E02-F02-T02, CTR-E02-F05-T03 -->

Operational contract and activation runbook for `#750` (evaluation smoke slot), `#273`
(least-privilege cross-repository CI access), and `#32` (companion repository scaffolds).

## Pinned companion baselines

All cross-repository checkouts MUST pin an immutable 40-character commit SHA and set
`persist-credentials: false`. Never float on a mutable branch or tag.

| Companion repository                             | Visibility | Pinned `main` SHA                          | Verified scope                                                                            |
| ------------------------------------------------ | ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `CompleteTech-Review/completetech-review-evals`  | Private    | `a2f5e55d70964093d6cf8aca17f2fc3464da25fb` | 58 corpus cases (`npm run validate`), 9 test files / 148 tests (`npm test`), Node 24.22.3 |
| `CompleteTech-Review/completetech-review-action` | Private    | `022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6` | 3 test files / 68 tests (`npm test`), bundled `dist/index.js` (`node20` runtime)          |

## Privacy and no-redistribution policy

`completetech-review-evals` carries a binding private/no-redistribution policy
(`docs/LICENSE-POLICY.md`). Consumer tooling in this repository MUST obey three rules:

1. **No corpus copying:** Never copy `corpus/cases/*`, `corpus/snapshots/*`, or diffs into
   `completetech-review-engine`.
2. **Aggregate reporting only:** `scripts/evals-smoke.mjs` captures validator and test output
   in memory and emits only bounded aggregate counts (`totalCases`, `validCases`, `invalidCases`,
   `testFilesPassed`, `testsPassed`), pass/fail status, and the verified commit SHA. Never upload
   raw corpus bytes, case names, or failing case payloads as CI artifacts or logs.
3. **Credential isolation:** Subprocesses receive a minimal sanitized environment with all
   GitHub/cross-repo tokens stripped (`CROSS_REPO_TOKEN`, `GITHUB_TOKEN`, etc.).

## Least-privilege CI credential contract (`#273`)

Deploy keys are disabled by organization policy. Provision a dedicated read-only credential
stored as repository secret `CROSS_REPO_TOKEN` in `CompleteTech-Review/completetech-review-engine`:

- **Credential type:** Fine-grained personal access token owned by a service/org account OR a
  dedicated read-only GitHub App installation token minted per workflow run.
- **Repository access (strict allow-list):** ONLY
  - `CompleteTech-Review/completetech-review-evals`
  - `CompleteTech-Review/completetech-review-action`
- **Exact minimum permissions:**
  - `Contents: Read-only`
  - `Metadata: Read-only`
  - All write, administration, workflow, pull-request, and issue permissions MUST remain `No access`.
- **Checkout hygiene:** Every `actions/checkout` step consuming `CROSS_REPO_TOKEN` MUST set
  `persist-credentials: false` and pin an exact 40-char commit SHA.
- **Rotation and revocation:** Rotate `CROSS_REPO_TOKEN` at least every 90 days (or immediately on
  suspected disclosure). During rotation, issue the replacement token with identical read-only
  scopes, update the repository secret, run `Evaluation smoke (opt-in)` via `workflow_dispatch`
  to confirm success, and immediately revoke the previous token.

## Local verification (offline)

With a local clean clone of `completetech-review-evals` checked out at the pinned SHA:

```bash
node --test scripts/evals-smoke.test.mjs
node scripts/evals-smoke.mjs --evals-dir /path/to/completetech-review-evals --run-tests
```

Expected aggregate output: `status: "passed"`, `validate: 58/58 valid (0 invalid)`,
`tests: 9/9 files, 148/148 passed`.

## Live hosted activation checklist (`#750` & `#273`)

The `.github/workflows/evals-smoke.yml` workflow is deliberately **`workflow_dispatch`-only**
and **non-required** (NOT added to `.github/rulesets/main-protection.json` / live ruleset
`26424543`) so pull requests cannot fail before `CROSS_REPO_TOKEN` is provisioned and before
E11 promotes evaluation smoke checks to a merge gate.

Before closing `#273` and `#750`:

1. Provision read-only `CROSS_REPO_TOKEN` with `Contents: Read-only` and `Metadata: Read-only`
   scoped exclusively to `completetech-review-evals` and `completetech-review-action`.
2. Trigger `.github/workflows/evals-smoke.yml` via `workflow_dispatch` with `run_tests=true`
   and verify green execution on pinned SHA `a2f5e55d70964093d6cf8aca17f2fc3464da25fb`.
3. Verify a negative scope check confirming `CROSS_REPO_TOKEN` cannot push or open issues/PRs
   in either companion repository.
4. Record the first scheduled rotation rehearsal date and owner in operations tracking.
5. Keep the smoke job non-blocking on `main` ruleset `26424543` until E11 explicitly approves
   gate promotion.
