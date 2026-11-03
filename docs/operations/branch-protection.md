# Main branch protection

<!-- ctr-key: CTR-E02-F02-T03 -->

`main` is protected by the repository ruleset `main-protection`. The source of truth
is [`.github/rulesets/main-protection.json`](../../.github/rulesets/main-protection.json);
the live rule is applied from that file, never edited only in the GitHub UI.

## Rules

| Rule                      | Effect                                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `deletion`                | `main` cannot be deleted                                                                                                                       |
| `non_fast_forward`        | `main` cannot be force-pushed                                                                                                                  |
| `required_linear_history` | merge commits are rejected; squash or rebase only                                                                                              |
| `pull_request`            | every change reaches `main` through a pull request                                                                                             |
| `required_status_checks`  | `Lint, typecheck, test, build`, `Analyze TypeScript (typescript)`, `Workflow lint` and `Database migrations` must pass on an up-to-date branch |

`strict_required_status_checks_policy` is on: the pull request branch must be up to
date with `main` before merging. Required check names are the job names reported by
GitHub, not workflow names.

`Validate planning manifest` is intentionally **not** a required check because it is
path-filtered to `planning/**`, the validator and its tests. A path-filtered check
would stay pending on unrelated pull requests and block them.

`Workflow lint` runs `actionlint` and `zizmor` on every pull request. It is required;
the job checks that every action is pinned to a commit SHA and that the workflows
pass the security audit.

`Database migrations` runs the migration runner against a real Postgres service and
exercises the tenancy constraints. It is required for every pull request.

## Apply and verify

```bash
./scripts/apply-ruleset.sh
./scripts/check-ruleset.sh
```

`apply-ruleset.sh` is idempotent: it updates the ruleset with the same name instead
of creating a duplicate. `check-ruleset.sh` fails if the ruleset is missing, a rule
is absent, or the required check names differ from the export.

## The review requirement (open human gate)

The issue asks for **a pull request review** as well as the checks. That is not
enabled, because:

- the repository has one human identity (`CompleteDotTech`);
- GitHub forbids approving your own pull request;
- enabling one required approval now would block every merge, including the agent
  work that is closing the rest of the program.

The ruleset therefore requires a pull request but sets
`required_approving_review_count` to `0` and `require_code_owner_review` to `false`.
This is recorded rather than faked. CODEOWNERS names the owner for `planning/`, but
GitHub does not enforce a code-owner approval until the review requirement is on.

**Exact ask to close the gate:** add a second human with write access (or a
maintainer team with at least two members), then set:

```json
"required_approving_review_count": 1,
"require_code_owner_review": true
```

and re-apply the ruleset. Until then, #241, #252 and #751 stay open as
`orchestrator:blocked`.

## Bypass policy

- No `--admin` merge, no ruleset bypass, no force-push to `main`.
- No workflow may be edited to weaken or skip a required check.
- A genuine emergency uses a revert pull request through the same gates, not a
  bypass. If a bypass is ever required, it is an owner decision recorded in an ADR.
