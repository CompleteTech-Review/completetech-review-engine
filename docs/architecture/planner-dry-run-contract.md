# Planner dry-run acceptance contract

This offline contract tracks [#166], part of [#22]. The source baseline is
`fda50f24bf09e959dee06e2e423a4c6357124123`. The planner runtime source
integration landed through [#1102] (`d80c11c`). The item inventory records
[#680] and [#887] as closed.

## Contract

The fixture starts with an operator-imported, unverified manual preview. Its
identity is the current version and the SHA-256 of its canonical contents.
`plannerWrites` must be explicitly false in the fixture. A successful preview
decision requires an active tenant/repository binding and a current, matching
observation of the command and its author. Only a verified `admin`, `maintain`
or `write` role qualifies. Missing, stale or mismatched evidence denies the
preview decision. Payload claims carry no authority.

A valid `/approve-plan <version> <sha256>` yields
`dry_run_authorized` for that preview. A subsequent
`/write <version> <sha256>` requires an existing authorization for the same
issue session and current preview, plus its own current, matching command and
role observation.
Success yields `dry_run_ready`. A malformed command or an answer command
cannot authorize a preview. Every fixture decision has zero external effects.

The example treats command parsing, binding verification and the freshness
of the latest observation as precomputed fixture inputs. The two outcome
names refer to preview decisions. In the [runtime contract], a terminal
comment receipt requires durable persistence and remote read-back before queue
acknowledgement. Preview authorization and the receipt carry no authority to
create or update issues, labels, milestones, Projects, fields or views. The
fixture maps all other outcomes to `denied`. The runtime can produce a fixed
comment reply for some of those outcomes.

## Offline check

Run the fenced Python block with this command from the repository root.
The command reads this document and runs the embedded standard-library check
with bytecode caching disabled.

````bash
set -o pipefail
sed -n '/^```python$/,/^```$/{ /^```/d; p; }' docs/architecture/planner-dry-run-contract.md |
  python3 -I -B - | grep -Fx 'PASS: 20 synthetic dry-run cases'
````

```python
import hashlib

preview = (1, hashlib.sha256(b"synthetic preview fixture").hexdigest())
session = "synthetic-session"

def decide(record, authorization=None):
    if record.get("plannerWrites") is not False:
        return "denied"
    if any(record.get(key) is not True for key in (
        "binding_active", "observation_current", "command_matches_author",
    )):
        return "denied"
    if record.get("verified_role") not in ("admin", "maintain", "write"):
        return "denied"
    version = record.get("version")
    if type(version) is not int or (version, record.get("hash")) != preview:
        return "denied"
    if record.get("session") != session:
        return "denied"
    if record.get("command") == "approve_preview":
        return "dry_run_authorized"
    if record.get("command") == "dry_run" and authorization == (session, preview):
        return "dry_run_ready"
    return "denied"

approval = {
    "session": session,
    "plannerWrites": False,
    "binding_active": True,
    "observation_current": True,
    "command_matches_author": True,
    "verified_role": "write",
    "version": preview[0],
    "hash": preview[1],
    "command": "approve_preview",
}
dry_run = dict(approval, command="dry_run")
authorization = (session, preview)
cases = [
    ("authorize", approval, None, "dry_run_authorized"),
    ("admin can authorize", dict(approval, verified_role="admin"),
     None, "dry_run_authorized"),
    ("maintain can authorize", dict(approval, verified_role="maintain"),
     None, "dry_run_authorized"),
    ("preview", dry_run, authorization, "dry_run_ready"),
    ("missing mode", {k: v for k, v in approval.items() if k != "plannerWrites"},
     None, "denied"),
    ("wrong mode", dict(approval, plannerWrites=True), None, "denied"),
    ("string mode", dict(approval, plannerWrites="false"), None, "denied"),
    ("inactive binding", dict(approval, binding_active=False), None, "denied"),
    ("superseded observation", dict(dry_run, observation_current=False),
     authorization, "denied"),
    ("author mismatch", dict(approval, command_matches_author=False),
     None, "denied"),
    ("missing role", dict(approval, verified_role=None, claimed_role="admin"),
     None, "denied"),
    ("revoked role", dict(dry_run, verified_role="read"), authorization, "denied"),
    ("wrong version", dict(approval, version=2), None, "denied"),
    ("boolean version", dict(approval, version=True), None, "denied"),
    ("wrong hash", dict(approval, hash="0" * 64), None, "denied"),
    ("missing authorization", dry_run, None, "denied"),
    ("different authorization", dry_run, (session, (2, preview[1])), "denied"),
    ("different session authorization", dry_run, ("other-session", preview),
     "denied"),
    ("malformed command", dict(approval, command="help"), None, "denied"),
    ("answer command", dict(approval, command="answer_choices"), None, "denied"),
]
for name, record, authorization, expected in cases:
    actual = decide(record, authorization)
    if actual != expected:
        raise SystemExit(f"{name}: expected {expected}, got {actual}")
print(f"PASS: {len(cases)} synthetic dry-run cases")
```

## Remaining evidence

The fixture covers the decision boundary for a manual preview. Runtime
acceptance requires the owned PostgreSQL and loopback HTTP checks described
in the [runtime contract], including role and retention checks, catalog
capture, and verification that the selected service test runs and is
included in the Turbo cache key. The runtime contract also calls for the
repository's frozen gates, two fresh independent reviews of the exact head, and
required CI. The comments-only trial tracked by [#166] requires evidence of
an end-to-end trial under the applicable deployment controls. Generated plans
also require the applicable product requirements and independent-verifier
evidence.

[#22]: https://github.com/CompleteTech-Review/completetech-review-engine/issues/22
[#166]: https://github.com/CompleteTech-Review/completetech-review-engine/issues/166
[#680]: https://github.com/CompleteTech-Review/completetech-review-engine/issues/680
[#887]: https://github.com/CompleteTech-Review/completetech-review-engine/issues/887
[#1102]: https://github.com/CompleteTech-Review/completetech-review-engine/pull/1102
[runtime contract]: planner-comment-runtime.md
