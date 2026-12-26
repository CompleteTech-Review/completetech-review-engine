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

`Lint, typecheck, test, build` (`verify`) requires success from four parallel
jobs. `verify-core` runs the workspace checks. The existing `OPA policy examples`
job (`policy-examples`) validates the webhook queue Terraform module before
running the OPA examples. `durable-ingress` runs the SQS
contract, recovery tests and direct load profile. `durable-ingress-latency` runs
the finite-send-latency profile. Each ingress job pulls LocalStack 4.2.0 while
installing and building its dependencies. Both operations must succeed before
the job starts its SQS-only container on the loopback interface and checks
readiness. The job owns its PostgreSQL 16 fixtures, validates failure
checkpoints before upload and removes its container even on failure.
The aggregate uses `always()` and rejects every failed, cancelled or skipped
prerequisite, following
[ADR-0014](../adr/0014-parallel-durable-ingress-verification.md).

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

**Known inconsistency (not changed here; optional, outside #914's required completion):**
`required_linear_history` rejects merge commits, but `merge` is in `allowed_merge_methods`.
Reconciling the two is an owner decision and a live ruleset change. See
[Completion record for #914](#completion-record-for-914).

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
  - a run of three or more consecutive `*` (for example `***/main` or `a***b`) is rejected,
    because its meaning is outside the subset;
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
over `scripts/` and runs the repository script regression tests, including the
ruleset tests with a mocked `gh`. Planning runs the manifest validator tests,
and Image policy runs the image tests when their inputs change.

`Ruleset guard` is not a required check: adding a required context is a change to the
ruleset export and must be made there. A scheduled live drift alarm is not wired; it
can run `check-ruleset.sh` when a token with write access to the ruleset is available.
Read-only access is not enough for the bypass comparison (see the token note under
"Apply and verify").

## Self-hosted CI eligibility

Pull request jobs run on GitHub-hosted runners in every `CT_CI_POOL` mode. In `self`
or `auto` mode, a push, schedule, or manual dispatch on protected
`refs/heads/main` runs the router. It reads its script from `refs/heads/main` and
can select the `ctr-db` or `ctr-cpu` labels in the `dot` runner group. A skipped or
failed router leaves the workload on GitHub-hosted runners. The workload's
result determines the workflow's success or failure. CI, including all required
checks and their prerequisites, stays hosted. Planning, Queue reference, and
Changesets also stay hosted to preserve workflow-level concurrency. Image policy
stays hosted for its GitHub CLI requirement. Both Terraform validators, Evaluation
smoke, Readiness sync, Images, and both Planner sandbox permissions jobs also
run on GitHub-hosted runners independently of routing.

For the four routed workflows, the workload job takes a concurrency slot for
its ref and selected runner target after the router has run. A job waiting for a
self-hosted runner leaves the router and the hosted slot available to later runs.

The organization owner must set the `dot` runner group's **Workflow access** to
**Selected workflows** in GitHub before granting this repository access to the
fleet. Allow only the following paths in this repository, each with the
`@refs/heads/main` suffix:

- `.github/workflows/evidence-operator.yml`
- `.github/workflows/ingress-diagnostic.yml`
- `.github/workflows/release.yml`
- `.github/workflows/tenant-isolation.yml`

Use the full GitHub workflow identifier, for example
`CompleteTech-Review/completetech-review-engine/.github/workflows/evidence-operator.yml@refs/heads/main`.
Verify in GitHub that pull request and unprotected workflow refs are ineligible
and that the fleet is inaccessible through any unrestricted runner group. An
untrusted revision can change its workflow YAML, so the GitHub runner group
restriction enforces eligibility. Keep `CT_CI_POOL=hosted` while the owner applies
and verifies the policy. Any future enablement for pull requests requires disposable
workers isolated per job, with eligibility for those workers enforced in GitHub.

Evidence operator and ingress diagnostics each publish their own LocalStack
container on a Docker-assigned IPv4 loopback port. Before enabling the fleet,
verify that the runner's Docker version and network keep published loopback ports
unreachable from other machines. Where agents share a host, verify concurrent
jobs get distinct ports and require mutually trusted jobs or separate network
namespaces for the agents and their fixtures.

For eligible runs, `self` selects the `dot` pools and `auto` spills a pool to
GitHub-hosted runners when a sampled job has been queued for over four minutes or
the estimated queue exceeds 12 jobs. The router samples up to three eligible main
runs across the queued and in-progress lists. It excludes pull requests and
other ineligible runs before sampling or estimating the queue. A truncated
listing, an eligible unsampled run older than four minutes, or an API lookup
failure sends both pools to GitHub-hosted runners. The mode is case-insensitive
and must have no surrounding whitespace. In `hosted` mode or when the value is
missing or invalid, the workload runs on GitHub-hosted runners without a router
checkout.

To roll back runner routing, set `CT_CI_POOL=hosted`, cancel runs already stalled
on a self-hosted pool, and start fresh runs. The job assignment in a started run
persists when the variable changes.

## Rollback

The export change in #914 mirrors live values, so it changes nothing in GitHub by
itself. To roll back the repository side, revert the pull request. To revert a live
ruleset change made from this export, revert the export commit and run
`apply-ruleset.sh` with owner approval.

## Completion record for #914

The required criteria of #914 are complete and evidenced below. The additional source hardening
and the optional items after it are not part of the required criteria; none of the optional items
was performed or authorized for this work.

Required criteria:

- **Ruleset export, guards and bot eligibility** (#1028, merged at `ea3c20303b0adbd75f477695f4e52f5ea98da403`):
  the export pins the live values, including `require_extra_approval_for_unattributed_changes: true`,
  `required_approving_review_count: 0`, `allowed_merge_methods` and `bypass_actors: []`. The live
  ruleset `main-protection` (id 26424543) matches these values and is `active`, and its
  `updated_at` is still 2026-11-03, so the flag was not changed. Active enforcement is asserted,
  required contexts are derived from the export and checked against the workflow jobs, apply fails
  before any write on a lookup error or ambiguous match, and shellcheck runs in CI.
  - **Agent and bot eligibility under the pinned `true` flag:** the protected merge path worked
    under the unchanged live value. Normal pull requests merged with 0 required approvals:
    [#1028](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1028),
    [#1034](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1034),
    [#1035](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1035) and
    [#1041](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1041).
    The bot pull request [#1037](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1037)
    (`app/dependabot`) was observed `CLEAN` on its original base `2666367c…`, as recorded in
    [comment 6756362099](https://github.com/CompleteTech-Review/completetech-review-engine/issues/914#issuecomment-6756362099).
    Its head `22636d583dfb7557c2db272988bcb52c0ca72997` reports success for the four required
    checks (Lint, typecheck, test, build; Analyze TypeScript; Workflow lint; Database migrations)
    and for the non-required `Ruleset guard`, with no approving review. It is `BEHIND` only
    because `main` has advanced, and strict policy requires it to be updated before merging.
- **Image verification and digest recording** (#1034, merged at `2666367c551b0742a0c3c2e55f162788c512f490`):
  the publish job pins verification to its signer workflow, source ref, source commit, issuer and
  predicate, and requires gh 2.102.0 or later. Record-digest reads its values from the environment,
  and a running non-PR publish is never cancelled. A queued publish can still be superseded by a newer
  queued run, so a superseded commit may have no `sha-` tag or attestation.
- **Runbook corrections at #914:** the image runbooks then described the publish job as running
  on pushes to `main` and on `workflow_dispatch`, never on pull requests, with no tag trigger. They
  state that local verification needs the `read:packages` scope, that the certificate SAN is the
  workflow identity while the OIDC issuer is in extension `1.3.6.1.4.1.57264.1.8`, and that the source
  ref is the run's ref.
- **First strict attestation verification:** the normal push run
  [Images 42725244176](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/42725244176)
  on `main` at `2666367c551b0742a0c3c2e55f162788c512f490` completed the `Verify attestation` step
  successfully in all three publish jobs: [ctr-web](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/42725244176/job/129529081776),
  [ctr-worker](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/42725244176/job/129529082075)
  and [ctr-api](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/42725244176/job/129529082096).
  It was not a manual dispatch.
- **Automated Node base updates:** the Dependabot Updates run
  [42725251253](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/42725251253)
  opened the grouped pull request [#1037](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1037).
  It changes the `node` base tag and digest in all three Dockerfiles together, from
  `node:24.18.0-bookworm-slim@sha256:6f7b03f7…` to `node:24.22.2-bookworm-slim@sha256:01d566e8…`.
  That is the automated tag-and-digest update the acceptance criterion asks for. This record does
  not merge or review #1037. Its companion pins (`.node-version`, `.nvmrc` and `paseo.json`) are
  not changed by it, as [container-images.md](container-images.md) describes.

Not observed, and not claimed: a digest-only refresh of an unchanged tag. No such Dependabot pull
request has been seen in this repository. The written criterion asks for automated digest bumps so
base security releases propagate, and the grouped tag-and-digest update above meets that. A
same-tag refresh is not a stated requirement, so it is not a completion gate.

The image runbooks are [image-verification.md](image-verification.md) and
[container-images.md](container-images.md).

Current publication policy (#1182) restricts publication to an explicitly authorized
manual `workflow_dispatch` on `main` with the boolean `publish` input enabled. That
input defaults to `false`. Matching pushes to `main` and default manual runs build
images for validation. All three image builds and the packaged API smoke test must pass
before a requested publish starts. This scheduling restriction leaves the required
checks, protected merge rules, publisher permissions and attestation verification
intact. The historical publish evidence above does not verify the new dispatch gate.

Additional source hardening (delivered in this PR; optional in the readiness comment
[6756617014](https://github.com/CompleteTech-Review/completetech-review-engine/issues/914#issuecomment-6756617014),
so not one of the required criteria above):

- **Triple-star guard:** the ruleset guard rejects runs of three or more `*` in `pull_request`
  branch filters with a reason, and still accepts the supported subset. Before this, `***/main`
  and `a***b` were accepted.

Optional, not part of #914 completion (not implemented or authorized by this work). This record
links no tracking issue for these items:

- **Live merge-method policy:** reconciling `required_linear_history` with `merge` in
  `allowed_merge_methods` (see the known inconsistency above). This changes the live ruleset and
  is an owner decision.
- **Scheduled drift alarm:** a cron run of `check-ruleset.sh`. It is not wired. It needs a token
  with write access to the ruleset to read `bypass_actors`.
- **Manual dispatch:** a `workflow_dispatch` run of the publish job. The first normal push run
  above already exercised the pinned verification.
- **Bot pull request merge:** merging or reviewing #1037. Its companion pin change (`.node-version`,
  `.nvmrc` and `paseo.json`) is a separate maintainer step.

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
