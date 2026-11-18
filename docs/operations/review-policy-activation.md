# Offline proposal for independent review on main

Refs #751 (`CTR-E02-F02-T03`), #252 (`CTR-E01-F06-T04`), #241
(`CTR-E01-F03-T04`), and parents #29 / #26. Traces: CTR-OPS-003,
CTR-OPS-001, CTR-OPS-002. This preparation does not satisfy or close their live
review-enforcement acceptance criteria.

[main-review-policy-candidate.json](main-review-policy-candidate.json) is **offline
proposed desired state**, never an active-policy export or enforcement evidence.
Its `enforcement: active` is a proposed API payload value. The committed live-state
export remains [.github/rulesets/main-protection.json](../../.github/rulesets/main-protection.json):
it records zero required approvals and code-owner review disabled. No policy was
applied, identity added, permission verified, or approval recorded by this work.
The current connector has no exposed ruleset-write operation; administrative
application and an eligible independent reviewer remain external prerequisites.

The proposal changes only four `pull_request.parameters` values:

| Parameter                           | Export | Proposal |
| ----------------------------------- | ------ | -------- |
| `required_approving_review_count`   | `0`    | `1`      |
| `require_code_owner_review`         | false  | true     |
| `require_last_push_approval`        | false  | true     |
| `required_review_thread_resolution` | false  | true     |

Stale-review dismissal stays enabled. Every other byte of the export is preserved,
including strict updates, deletion/force-push protection, linear history, no bypass,
all four check names and all other parameters. No weaker waiver substitutes for
review. [CODEOWNERS](../../.github/CODEOWNERS) currently names one real identity and
records the need for a second; this proposal neither invents nor adds one.

## Offline generation and validation

Run from the repository root, without credentials or network access:

```bash
python3 scripts/review_policy_candidate.py check
python3 scripts/review_policy_candidate.py generate > /tmp/main-review-policy-candidate.json
cmp /tmp/main-review-policy-candidate.json docs/operations/main-review-policy-candidate.json
python3 -m unittest discover -s scripts/tests -p test_review_policy_candidate.py
python3 -m unittest discover -s scripts/tests -p test_ruleset_scripts.py
```

The generator only writes JSON to stdout; the checker reads files. Both reject
malformed JSON, duplicate keys/rules, unsafe source protections and unexpected
changes. The source SHA-256 is pinned to the committed export's exact bytes in the
generator. Even formatting or otherwise safe source changes require explicit
review and an intentional pin/proposal update; do not blindly update the pin to
make a check pass. The candidate must match deterministic output exactly. Neither
command consults GitHub, proves current live state, nor validates reviewer eligibility.

## External activation prerequisites

Before an administrator performs the separate activation procedure:

1. Verify a real independent identity with repository access and code-owner review
   eligibility. Confirm an eligible owner can approve affected paths and is neither
   the PR author nor the person making the last reviewable push. Add the verified
   identity to CODEOWNERS through a separately reviewed change as needed, including
   `planning/` ownership. Record actual eligibility evidence; do not use a made-up
   login, self-approval or a synthetic approval record.
2. Obtain an administrative interface and real ruleset-write permissions. These
   commands require Bash, `gh`, `jq` and authorized authentication. A connector
   lacking the operation or a denied legacy branch-protection read proves neither
   write permission nor enforcement. Stop on denied or incomplete read-back.
3. Review the candidate at a recorded commit SHA and refresh live-state evidence.
   Establish that the current ruleset still matches the source export, including
   every protection; review changes and regenerate deliberately if it has drifted.
   Review effective rules on main and other applicable policies. Keep all required
   checks and no-bypass restrictions. Preserve the existing ruleset identity.

## Separate administrator procedure (not executed by this preparation)

Only after those prerequisites, use the existing scripts' actual positional file
argument and `REPO` environment variable. The apply script performs a write; the
check script is read-only. Neither has a dry-run or approval option.

```bash
set -euo pipefail
REPO=CompleteTech-Review/completetech-review-engine bash scripts/check-ruleset.sh .github/rulesets/main-protection.json
python3 scripts/review_policy_candidate.py check
REPO=CompleteTech-Review/completetech-review-engine bash scripts/apply-ruleset.sh docs/operations/main-review-policy-candidate.json
REPO=CompleteTech-Review/completetech-review-engine bash scripts/check-ruleset.sh docs/operations/main-review-policy-candidate.json
```

The apply script resolves by name and updates an existing ruleset, but can create
one if absent. A failed preflight check must stop activation; do not run apply to
work around absence, duplicates, drift or access failures. For the recorded source,
the existing ruleset ID is `26424543`; verify the actual current identity before
writing. Retain the real response and read-back evidence at the reviewed SHA.

The existing checker compares declared parameters in the ruleset response, but its
effective-main check covers rule types and check names only. Also read effective
review parameters explicitly, and require all five booleans/count below:

```bash
gh api repos/CompleteTech-Review/completetech-review-engine/rules/branches/main |
  jq -e 'any(.[]; .type == "pull_request" and
    .parameters.required_approving_review_count == 1 and
    .parameters.require_code_owner_review == true and
    .parameters.require_last_push_approval == true and
    .parameters.required_review_thread_resolution == true and
    .parameters.dismiss_stale_reviews_on_push == true)'
```

Capture the underlying effective response as evidence as well as the assertion
result. Confirm that the complete candidate applies to main, without exceptions or
bypass; a ruleset payload alone is not enough. Verify actual non-author code-owner
approval and required checks on a real reviewed PR at its head SHA before claiming
the acceptance criteria are met. For manifest changes, also retain the genuine
`approved manifest vN <sha12>` comment bound to the manifest blob, as described in
[manifest change control](../governance/manifest-change-control.md); this candidate
is not that approval.

After successful application and effective read-back, export the actual live
ruleset into a separately reviewed update of the active export, retaining explicit
`bypass_actors` and all declared policy fields. Run the existing checker against
that updated export. Retire or deliberately update this pinned preparation at that
time; it must fail when its baseline changes. Link actual application, effective
read-back, reviewed SHA and independent approval evidence before issue closure.

## Risk and rollback

Merging these four preparation files changes no GitHub protection. Revert those
files to withdraw the proposal. After activation, do not reapply the old export as
an automatic rollback: that would remove required reviews. If eligibility or
read-back fails, stop the rollout/merges, resolve access or policy drift with an
administrator and reverify while preserving protections. No bypass or weaker
compensating waiver is authorized here.
