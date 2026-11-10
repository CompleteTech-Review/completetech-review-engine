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

The export also pins the values read from the live ruleset, so re-applying it does not
silently change policy:

- `require_extra_approval_for_unattributed_changes`: `true` (the live value; #914 records
  the API default as `true`, and the export now writes it explicitly);
- `allowed_merge_methods`: `["merge", "squash", "rebase"]` (the live value);
- `required_reviewers`: `[]` and `dismissal_restriction`: `{"enabled": false, "allowed_actors": []}`
  (the live values GitHub returns for an unconfigured review gate);
- `strict_required_status_checks_policy`: `true` and `do_not_enforce_on_create`: `true`;
- `bypass_actors`: `[]` (no actor may bypass the ruleset).

Narrowing `allowed_merge_methods` or changing the unattributed-changes flag is a
policy decision and is not made by the export.

**Known inconsistency (not changed here; tracked in #914):** `required_linear_history`
rejects merge commits, but `merge` is in `allowed_merge_methods`. Reconciling the two is
an owner decision and is tracked in #914, which stays open for the remaining items.

## Apply and verify

```bash
./scripts/check-ruleset.sh     # read-only: GET requests only
./scripts/apply-ruleset.sh     # writes to GitHub; owner-approved changes only
```

Both scripts default to `CompleteTech-Review/completetech-review-engine`; override
with `REPO=`.

**Token visibility for the bypass comparison.** GitHub returns `bypass_actors` only to
callers with write access to the ruleset. `check-ruleset.sh` is GET-only, but it needs a
token that can read the ruleset's bypass actors to pass the bypass comparison. If the
live response omits `bypass_actors`, or returns it as `null` or a non-array, the check
fails and prints a message. It never assumes an empty list. The runbook does not request
or grant any access; the operator's token must already have it. Without that
visibility, the drift check cannot verify bypass policy, and it must not be reported as
having done so.

`apply-ruleset.sh` is idempotent: it updates the ruleset with the same name instead
of creating a duplicate. It fails before any write if the lookup of existing rulesets
errors or finds more than one match. It always sends `bypass_actors` explicitly.

`check-ruleset.sh` is read-only (GET requests only). It fails if the ruleset is missing or
ambiguous, if a lookup errors, if `enforcement` is not `active`, if a rule type in the
export is absent, or if the required check names differ from the export. It then compares
the live ruleset with the export on every field the export declares: `target`,
`conditions`, `bypass_actors`, the number and types of rules, and every rule parameter
except the required check list (compared by name). Server-only keys that the export does
not declare are ignored, and arrays of scalars are compared order-insensitively. Last, it
reads the effective rules on `main` to confirm the required checks are enforced there. The
success line states what was checked. Expectations are read from the export, not
hardcoded.

## Check names and CI guard

Required check names are the job names GitHub reports. The `Ruleset guard` job in
`ci.yml` runs `scripts/check_required_checks.py`. For each required context it requires
exactly one producing job that can run for pull requests into `main`:

- the `pull_request` trigger has no `paths`/`paths-ignore` filter, its `branches` (if set)
  includes `main`, its `branches-ignore` (if set) excludes `main`, and its `types` (if
  set) includes `opened`, `synchronize` and `reopened`. Branch patterns are checked
  against the supported subset below. Any pattern outside it fails the check with a
  reason; none is approximated:
  - literal characters `A-Z a-z 0-9 _ - . /`;
  - `*`: zero or more characters, never `/`;
  - `**`: zero or more characters including `/`, only when neither neighbour is `/`
    (so `**` alone and `a**b` are accepted, but `**/main`, `main/**` and `docs/**/x` are
    rejected, because GitHub's globstar beside `/` can match zero path segments);
  - `?` and `+`: directly after a literal character, meaning zero or one, or one or more;
  - rejected: brackets, escapes, grouping, `!` negation, and any other character.
    The subset is limited on purpose. A legitimate future filter that needs a rejected form
    makes the guard fail until the subset is extended and tested.
- the job has no `if:`, and neither does any job in its transitive `needs:` chain;
- every `needs:` job exists and is not part of a cycle;
- the job name is literal or expands from a literal matrix. A computed matrix makes the
  job unresolved, and it fails only if a required context depends on it.

Jobs that are not required may use forms the check cannot expand, and duplicate names
are rejected only when they affect a required context. A workflow rename therefore
fails CI instead of leaving a merge blocked with no alarm. The same job runs shellcheck
over `scripts/` and the offline regression tests in `scripts/tests/test_ruleset_scripts.py`
(which use a mocked `gh`; they never reach GitHub).

`Ruleset guard` is not a required check: adding a required context is a change to the
ruleset export and must be made there. A scheduled live drift alarm is not wired; it
can run `check-ruleset.sh` when a token with write access to the ruleset is available.
Read-only access is not enough for the bypass comparison (see the token note under
"Apply and verify").

## Rollback

The export change in #914 mirrors live values, so it changes nothing in GitHub by
itself. To roll back the repository side, revert the pull request. To revert a live
ruleset change made from this export, revert the export commit and run
`apply-ruleset.sh` with owner approval.

## Remaining work tracked in #914

Part 1 of #914 added the ruleset export and drift checks. The image items of #914 are
handled in [image-verification.md](image-verification.md) and [container-images.md](container-images.md):
the publish job pins verification to its signer workflow, source ref and source commit,
requires gh 2.102.0 or later, and checks the source ref against Git's ref grammar; the
Dependabot `docker` entry is configured to propose Node 24 patch and minor updates of the
pinned base, with major upgrades ignored; Record-digest reads its values from the
environment; and a running publish is never cancelled. A queued publish can be superseded by a
newer queued run, so a superseded commit may have no `sha-` tag or attestation.

#914 stays open for the items below. The first two need live evidence that this repository
cannot produce, and the others need an owner decision or a live change this work does not make:

- first post-merge: the first normal Images publish on `main` passes the pinned Verify
  attestation for ctr-api, ctr-worker and ctr-web (link the run). It is the first live
  exercise of the pinned flags;
- Dependabot: a `docker` pull request for the Node base is observed. Digest-only refresh of an
  unchanged tag is not documented publicly, so it stays unverified until Dependabot is seen to
  propose it;
- the `required_linear_history` versus `merge` reconciliation (see the known inconsistency
  above), which changes the live ruleset;
- the scheduled live drift alarm for the ruleset, which needs a token with write access to
  the ruleset;
- the triple-star guard limitation in the ruleset subset, deferred from the ruleset guard and
  not addressed in the image phase;
- optionally validating the publish job via `workflow_dispatch` before relying on the first
  main push.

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
