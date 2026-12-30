"""Replay tests for ctr_plan readiness and status sync across blocker transitions.

Uses the local FakeGitHubClient pattern from test_ctr_plan.py to run successive
authoritative inventories through ctr_plan.sync_manifest without network access,
receivers, or read-back transports.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "scripts" / "tests"))

from ctr_plan import (  # noqa: E402
    READINESS_BLOCKED,
    READINESS_READY,
    STATUS_BACKLOG,
    STATUS_READY,
    sync_manifest,
)
from test_ctr_plan import (  # noqa: E402
    FakeGitHubClient,
    SYNC_MILESTONES,
    sync_issue,
    sync_item,
    sync_manifest_fixture,
)

SHARED_BLOCKER = "CTR-B1"
SOLO_BLOCKER = "CTR-B2"
DEP_SHARED_ONLY = "CTR-D1"
DEP_BOTH = "CTR-D2"
UNRELATED = "CTR-U1"

MUTATION_OPS = frozenset(
    {"update_labels", "update_milestone", "add_project_item", "set_project_field"}
)

BASE_LABELS = ["type:task", "area:governance", "scope:core", "priority:p0"]


def _mutations(calls: list) -> list:
    return [call for call in calls if isinstance(call, tuple) and call[0] in MUTATION_OPS]


def _fields_for(client: FakeGitHubClient, issue_number: int) -> dict[str, str]:
    item = next(row for row in client.project["items"] if row["number"] == issue_number)
    return dict(item["fields"])


def _labels_for(client: FakeGitHubClient, issue_number: int) -> set[str]:
    return set(client.issues[issue_number]["labels"])


def _build_fixture() -> tuple[dict, FakeGitHubClient]:
    """Small manifest and converged live inventory for blocker transition replay.

    - CTR-B1 (#100): shared blocker for CTR-D1 and CTR-D2 (open)
    - CTR-B2 (#101): second blocker affecting only CTR-D2 (open)
    - CTR-D1 (#201): depends on CTR-B1 only (Backlog / Blocked)
    - CTR-D2 (#202): depends on CTR-B1 and CTR-B2 (Backlog / Blocked)
    - CTR-U1 (#300): unrelated unblocked issue (Ready / Ready)
    """
    manifest = sync_manifest_fixture(
        [
            sync_item(key=SHARED_BLOCKER, labels=[*BASE_LABELS, "status:ready"]),
            sync_item(key=SOLO_BLOCKER, labels=[*BASE_LABELS, "status:ready"]),
            sync_item(
                key=DEP_SHARED_ONLY,
                labels=[*BASE_LABELS, "status:backlog"],
                blocked_by=[SHARED_BLOCKER],
            ),
            sync_item(
                key=DEP_BOTH,
                labels=[*BASE_LABELS, "status:backlog"],
                blocked_by=[SHARED_BLOCKER, SOLO_BLOCKER],
            ),
            sync_item(key=UNRELATED, labels=[*BASE_LABELS, "status:ready"]),
        ]
    )

    issues = [
        sync_issue(100, SHARED_BLOCKER, [*BASE_LABELS, "status:ready"], state="open"),
        sync_issue(101, SOLO_BLOCKER, [*BASE_LABELS, "status:ready"], state="open"),
        sync_issue(
            201,
            DEP_SHARED_ONLY,
            [*BASE_LABELS, "status:backlog", "triage:manual"],
            state="open",
        ),
        sync_issue(
            202,
            DEP_BOTH,
            [*BASE_LABELS, "status:backlog", "handoff:owner"],
            state="open",
        ),
        sync_issue(
            300,
            UNRELATED,
            [*BASE_LABELS, "status:ready", "review:keep"],
            state="open",
        ),
    ]

    project_items = [
        {
            "number": 100,
            "fields": {
                "Status": STATUS_READY,
                "Readiness": READINESS_READY,
                "Priority": "P0",
                "Level": "Task",
                "Readiness Note": "",
            },
        },
        {
            "number": 101,
            "fields": {
                "Status": STATUS_READY,
                "Readiness": READINESS_READY,
                "Priority": "P0",
                "Level": "Task",
                "Readiness Note": "",
            },
        },
        {
            "number": 201,
            "fields": {
                "Status": STATUS_BACKLOG,
                "Readiness": READINESS_BLOCKED,
                "Priority": "P0",
                "Level": "Task",
                "Readiness Note": f"Blocked by {{{SHARED_BLOCKER}}}",
            },
        },
        {
            "number": 202,
            "fields": {
                "Status": STATUS_BACKLOG,
                "Readiness": READINESS_BLOCKED,
                "Priority": "P0",
                "Level": "Task",
                "Readiness Note": f"Blocked by {{{SHARED_BLOCKER}}}, {{{SOLO_BLOCKER}}}",
            },
        },
        {
            "number": 300,
            "fields": {
                "Status": STATUS_READY,
                "Readiness": READINESS_READY,
                "Priority": "P0",
                "Level": "Task",
                "Readiness Note": "",
            },
        },
    ]

    client = FakeGitHubClient(
        issues=issues,
        milestones=SYNC_MILESTONES,
        project=project_items,
    )
    return manifest, client


class BlockerTransitionReplayTests(unittest.TestCase):
    def test_close_replay_unrelated_edit_and_reopen_sequence(self) -> None:
        manifest, client = _build_fixture()

        # Baseline sweep: world is already converged, so no writes occur.
        baseline = sync_manifest(manifest, client, apply=True)
        self.assertEqual(baseline["counts"]["written"], 0)
        self.assertEqual(baseline["counts"]["changes_needed"], 0)
        self.assertEqual(baseline["counts"]["uncertain"], 0)
        self.assertEqual(baseline["counts"]["skipped_identical"], 5)
        self.assertEqual(_mutations(client.calls), [])

        # Step 1: close the shared blocker CTR-B1 and sweep.
        client.issues[100]["state"] = "closed"
        client.calls.clear()
        after_close = sync_manifest(manifest, client, apply=True)

        self.assertEqual(after_close["counts"]["errors"], 0)
        self.assertEqual(after_close["counts"]["uncertain"], 0)
        self.assertEqual(after_close["counts"]["skipped_closed"], 1)
        # CTR-D1: labels + Status + Readiness + Readiness Note (4 writes)
        # CTR-D2: Readiness Note only (1 write)
        self.assertEqual(after_close["counts"]["written"], 5)
        self.assertEqual(
            {change["key"] for change in after_close["changes"]},
            {DEP_SHARED_ONLY, DEP_BOTH},
        )
        self.assertTrue(all(change["applied"] for change in after_close["changes"]))

        # CTR-D1 promoted to Ready with mirror swap and manual label preserved.
        d1_fields = _fields_for(client, 201)
        self.assertEqual(d1_fields["Status"], STATUS_READY)
        self.assertEqual(d1_fields["Readiness"], READINESS_READY)
        self.assertEqual(d1_fields["Readiness Note"], "")
        d1_labels = _labels_for(client, 201)
        self.assertIn("status:ready", d1_labels)
        self.assertNotIn("status:backlog", d1_labels)
        self.assertIn("priority:p0", d1_labels)
        self.assertIn("triage:manual", d1_labels)

        # CTR-D2 remains Backlog/Blocked, retains CTR-B2 in note and manual label.
        d2_fields = _fields_for(client, 202)
        self.assertEqual(d2_fields["Status"], STATUS_BACKLOG)
        self.assertEqual(d2_fields["Readiness"], READINESS_BLOCKED)
        self.assertEqual(d2_fields["Readiness Note"], f"Blocked by {{{SOLO_BLOCKER}}}")
        d2_labels = _labels_for(client, 202)
        self.assertIn("status:backlog", d2_labels)
        self.assertNotIn("status:ready", d2_labels)
        self.assertIn("priority:p0", d2_labels)
        self.assertIn("handoff:owner", d2_labels)
        self.assertFalse(
            any(c["key"] == DEP_BOTH and c["kind"] == "labels" for c in after_close["changes"])
        )

        # Unrelated issue CTR-U1 was not touched and keeps its manual label.
        u1_fields = _fields_for(client, 300)
        self.assertEqual(u1_fields["Status"], STATUS_READY)
        self.assertEqual(u1_fields["Readiness"], READINESS_READY)
        self.assertEqual(u1_fields["Readiness Note"], "")
        self.assertIn("review:keep", _labels_for(client, 300))

        # Step 2: replay the sweep against the same closed-blocker inventory.
        client.calls.clear()
        replay_closed = sync_manifest(manifest, client, apply=True)
        self.assertEqual(replay_closed["counts"]["written"], 0)
        self.assertEqual(replay_closed["counts"]["changes_needed"], 0)
        self.assertEqual(replay_closed["counts"]["skipped_identical"], 4)
        self.assertEqual(replay_closed["counts"]["skipped_closed"], 1)
        self.assertEqual(_mutations(client.calls), [])

        # Step 3: unrelated edits (manual label on CTR-U1 + non-manifest issue).
        client.issues[300]["labels"].append("notes:human-edit")
        client.issues[300]["body"] += "Human comment text\n"
        client.issues[999] = {
            "number": 999,
            "node_id": "I_999",
            "state": "open",
            "title": "Unrelated non-manifest issue",
            "body": "No ctr-key marker here.\n",
            "labels": ["triage:external"],
            "milestone": None,
        }
        client.calls.clear()
        after_unrelated = sync_manifest(manifest, client, apply=True)
        self.assertEqual(after_unrelated["counts"]["written"], 0)
        self.assertEqual(after_unrelated["counts"]["changes_needed"], 0)
        self.assertEqual(_mutations(client.calls), [])
        self.assertIn("notes:human-edit", _labels_for(client, 300))
        self.assertIn("review:keep", _labels_for(client, 300))
        self.assertEqual(client.issues[999]["labels"], ["triage:external"])

        # Step 4: reopen the shared blocker CTR-B1 and sweep.
        client.issues[100]["state"] = "open"
        client.calls.clear()
        after_reopen = sync_manifest(manifest, client, apply=True)

        self.assertEqual(after_reopen["counts"]["errors"], 0)
        self.assertEqual(after_reopen["counts"]["uncertain"], 0)
        self.assertEqual(after_reopen["counts"]["written"], 5)
        self.assertEqual(
            {change["key"] for change in after_reopen["changes"]},
            {DEP_SHARED_ONLY, DEP_BOTH},
        )

        # CTR-D1 returns to Backlog/Blocked with mirror swap and manual label preserved.
        d1_fields = _fields_for(client, 201)
        self.assertEqual(d1_fields["Status"], STATUS_BACKLOG)
        self.assertEqual(d1_fields["Readiness"], READINESS_BLOCKED)
        self.assertEqual(d1_fields["Readiness Note"], f"Blocked by {{{SHARED_BLOCKER}}}")
        d1_labels = _labels_for(client, 201)
        self.assertIn("status:backlog", d1_labels)
        self.assertNotIn("status:ready", d1_labels)
        self.assertIn("priority:p0", d1_labels)
        self.assertIn("triage:manual", d1_labels)

        # CTR-D2 restores both blockers in blocked_by order and keeps manual label.
        d2_fields = _fields_for(client, 202)
        self.assertEqual(d2_fields["Status"], STATUS_BACKLOG)
        self.assertEqual(d2_fields["Readiness"], READINESS_BLOCKED)
        self.assertEqual(
            d2_fields["Readiness Note"],
            f"Blocked by {{{SHARED_BLOCKER}}}, {{{SOLO_BLOCKER}}}",
        )
        self.assertIn("handoff:owner", _labels_for(client, 202))

        # Step 5: replay after reopen produces no duplicate writes.
        client.calls.clear()
        replay_reopened = sync_manifest(manifest, client, apply=True)
        self.assertEqual(replay_reopened["counts"]["written"], 0)
        self.assertEqual(replay_reopened["counts"]["changes_needed"], 0)
        self.assertEqual(replay_reopened["counts"]["skipped_identical"], 5)
        self.assertEqual(_mutations(client.calls), [])

    def test_missing_shared_blocker_marks_dependents_uncertain_without_promoting(self) -> None:
        manifest, client = _build_fixture()
        del client.issues[100]  # CTR-B1 missing from authoritative inventory

        report = sync_manifest(manifest, client, apply=True)

        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["changes_needed"], 0)
        self.assertEqual(report["counts"]["uncertain"], 2)
        self.assertEqual(_mutations(client.calls), [])

        reasons = {entry["key"]: entry["reason"] for entry in report["uncertain_items"]}
        self.assertEqual(set(reasons), {DEP_SHARED_ONLY, DEP_BOTH})
        self.assertIn(f"blocker state unknown: {SHARED_BLOCKER}", reasons[DEP_SHARED_ONLY])
        self.assertIn(f"blocker state unknown: {SHARED_BLOCKER}", reasons[DEP_BOTH])

        # Neither dependent is promoted; manual labels remain intact.
        self.assertEqual(_fields_for(client, 201)["Status"], STATUS_BACKLOG)
        self.assertEqual(_fields_for(client, 201)["Readiness"], READINESS_BLOCKED)
        self.assertEqual(_fields_for(client, 202)["Status"], STATUS_BACKLOG)
        self.assertEqual(_fields_for(client, 202)["Readiness"], READINESS_BLOCKED)
        self.assertIn("triage:manual", _labels_for(client, 201))
        self.assertIn("handoff:owner", _labels_for(client, 202))
        self.assertEqual(_fields_for(client, 300)["Status"], STATUS_READY)

    def test_closed_shared_blocker_with_unknown_second_blocker_only_promotes_unblocked(
        self,
    ) -> None:
        manifest, client = _build_fixture()
        client.issues[100]["state"] = "closed"
        del client.issues[101]  # CTR-B2 missing from authoritative inventory

        report = sync_manifest(manifest, client, apply=True)

        self.assertEqual(report["counts"]["uncertain"], 1)
        self.assertEqual(report["uncertain_items"][0]["key"], DEP_BOTH)
        self.assertIn(
            f"blocker state unknown: {SOLO_BLOCKER}",
            report["uncertain_items"][0]["reason"],
        )

        # CTR-D1 depends only on closed CTR-B1, so it promotes normally.
        d1_fields = _fields_for(client, 201)
        self.assertEqual(d1_fields["Status"], STATUS_READY)
        self.assertEqual(d1_fields["Readiness"], READINESS_READY)
        self.assertEqual(d1_fields["Readiness Note"], "")
        self.assertIn("status:ready", _labels_for(client, 201))
        self.assertIn("triage:manual", _labels_for(client, 201))

        # CTR-D2 has an unknown second blocker, so it must not be promoted or written.
        d2_fields = _fields_for(client, 202)
        self.assertEqual(d2_fields["Status"], STATUS_BACKLOG)
        self.assertEqual(d2_fields["Readiness"], READINESS_BLOCKED)
        self.assertEqual(
            d2_fields["Readiness Note"],
            f"Blocked by {{{SHARED_BLOCKER}}}, {{{SOLO_BLOCKER}}}",
        )
        self.assertIn("handoff:owner", _labels_for(client, 202))
        self.assertFalse(any(change["key"] == DEP_BOTH for change in report["changes"]))

    def test_ambiguous_shared_blocker_marker_does_not_promote_dependents(self) -> None:
        manifest, client = _build_fixture()
        client.issues[100]["state"] = "closed"
        client.issues[102] = sync_issue(
            102, SHARED_BLOCKER, [*BASE_LABELS, "status:backlog"], state="open"
        )

        report = sync_manifest(manifest, client, apply=True)

        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["changes_needed"], 0)
        self.assertEqual(_mutations(client.calls), [])

        reasons = {entry["key"]: entry["reason"] for entry in report["uncertain_items"]}
        self.assertEqual(set(reasons), {SHARED_BLOCKER, DEP_SHARED_ONLY, DEP_BOTH})
        self.assertIn("claimed by multiple issues", reasons[SHARED_BLOCKER])
        self.assertIn("blocker state unknown", reasons[DEP_SHARED_ONLY])
        self.assertIn("blocker state unknown", reasons[DEP_BOTH])

        self.assertEqual(_fields_for(client, 201)["Readiness"], READINESS_BLOCKED)
        self.assertEqual(_fields_for(client, 202)["Readiness"], READINESS_BLOCKED)


if __name__ == "__main__":
    unittest.main()
