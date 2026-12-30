"""Offline unit tests for scripts/reconciler_write_scope.py."""

from __future__ import annotations

import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_write_scope import (  # noqa: E402
    ALLOWED_OPERATION_KINDS,
    ALLOWED_PROJECT_FIELDS,
    MAX_AUDIT_ID_LENGTH,
    MAX_REASON_LENGTH,
    TrustedProjectIdentity,
    evaluate_write_scope,
    filter_proposed_operations,
)


def _synthetic_manifest() -> dict:
    return {
        "defaults": {
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "project_title": "CompleteTech Review",
        },
        "taxonomy": {
            "labels": [
                {"name": "type:task"},
                {"name": "area:governance"},
                {"name": "status:needs-triage"},
                {"name": "status:backlog"},
                {"name": "status:ready"},
                {"name": "status:in-progress"},
                {"name": "status:in-review"},
                {"name": "status:done"},
                {"name": "priority:p0"},
                {"name": "priority:p1"},
                {"name": "priority:p2"},
                {"name": "priority:p3"},
            ],
            "milestones": [
                {"key": "M0", "title": "M0 Foundation"},
                {"key": "M1", "title": "M1 MVP"},
            ],
            "fields": [
                {
                    "name": "Status",
                    "type": "single_select",
                    "options": [
                        {"name": "Needs triage"},
                        {"name": "Backlog"},
                        {"name": "Ready"},
                        {"name": "In progress"},
                        {"name": "In review"},
                        {"name": "Done"},
                    ],
                },
                {
                    "name": "Readiness",
                    "type": "single_select",
                    "options": [
                        {"name": "Ready"},
                        {"name": "Needs input"},
                        {"name": "Blocked"},
                    ],
                },
                {"name": "Readiness Note", "type": "text"},
                {
                    "name": "Priority",
                    "type": "single_select",
                    "options": [
                        {"name": "P0"},
                        {"name": "P1"},
                        {"name": "P2"},
                        {"name": "P3"},
                    ],
                },
                {
                    "name": "Level",
                    "type": "single_select",
                    "options": [
                        {"name": "Program"},
                        {"name": "Epic"},
                        {"name": "Feature"},
                        {"name": "Task"},
                    ],
                },
                {
                    "name": "Size",
                    "type": "single_select",
                    "options": [{"name": "S"}, {"name": "M"}],
                },
                {
                    "name": "Claim Status",
                    "type": "single_select",
                    "options": [{"name": "verified"}, {"name": "proposed"}],
                },
            ],
        },
        "items": [
            {"key": "CTR-E01-F04-T04", "level": "Task", "milestone": "M1"},
            {"key": "CTR-E01-F04-T05", "level": "Task", "milestone": "M1"},
        ],
    }


def _trusted_project() -> TrustedProjectIdentity:
    return TrustedProjectIdentity(
        org="CompleteTech-Review",
        number=7,
        node_id="PVT_kwDOExample007",
        title="CompleteTech Review",
    )


def _observed_issues() -> dict[str, dict]:
    return {
        "CTR-E01-F04-T04": {
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "number": 862,
            "node_id": "I_kwDOExample862",
            "project_item_id": "PVTI_lADOExample862",
            "labels": ["type:task", "area:governance", "status:backlog", "handoff:owner"],
        },
        "CTR-E01-F04-T05": {
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "number": 863,
            "node_id": "I_kwDOExample863",
        },
    }


class ReconcilerWriteScopeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.manifest = _synthetic_manifest()
        self.project = _trusted_project()
        self.observed = _observed_issues()

    def test_vocabulary_reuses_ctr_plan_diff_kinds_and_fields(self) -> None:
        self.assertEqual(
            ALLOWED_OPERATION_KINDS,
            frozenset({"labels", "milestone", "add-to-project", "field"}),
        )
        self.assertEqual(
            ALLOWED_PROJECT_FIELDS,
            frozenset({"Status", "Readiness", "Readiness Note", "Priority", "Level"}),
        )

    def test_allow_labels_op_preserving_existing_non_mirror_label(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": ["status:ready", "priority:p2"],
            "remove": ["status:backlog"],
            "labels": [
                "area:governance",
                "handoff:owner",
                "priority:p2",
                "status:ready",
                "type:task",
            ],
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertTrue(decision.allowed)
        self.assertEqual(decision.reason_code, "allowed")
        self.assertEqual(decision.operation, op)
        # Returned copy must not alias caller input.
        decision.operation["add"].append("mutated")
        self.assertNotIn("mutated", op["add"])

    def test_reject_labels_op_silently_dropping_observed_non_mirror_label(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": ["status:ready"],
            "remove": ["status:backlog"],
            "labels": ["area:governance", "status:ready", "type:task"],
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "invalid_label")

    def test_reject_labels_op_silently_adding_known_label(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": [],
            "remove": [],
            "labels": [
                "area:governance",
                "handoff:owner",
                "priority:p0",
                "status:backlog",
                "type:task",
            ],
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "invalid_label")

    def test_reject_labels_op_when_observed_labels_missing_or_null(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": ["status:ready"],
            "remove": [],
            "labels": ["type:task", "area:governance", "status:ready"],
        }
        missing_obs = copy.deepcopy(self.observed)
        del missing_obs["CTR-E01-F04-T04"]["labels"]
        null_obs = copy.deepcopy(self.observed)
        null_obs["CTR-E01-F04-T04"]["labels"] = None

        for label, observed in (("missing", missing_obs), ("null", null_obs)):
            with self.subTest(observation=label):
                manifest_before = copy.deepcopy(self.manifest)
                observed_before = copy.deepcopy(observed)
                op_before = copy.deepcopy(op)

                decision = evaluate_write_scope(
                    self.manifest, self.project, observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "invalid_label")
                self.assertIsNone(decision.operation)
                audit = decision.to_audit_record()
                self.assertFalse(audit["allowed"])
                self.assertEqual(audit["reason_code"], "invalid_label")
                self.assertLessEqual(len(audit["reason"]), MAX_REASON_LENGTH)
                self.assertEqual(audit["affected"]["key"], "CTR-E01-F04-T04")
                self.assertEqual(audit["affected"]["kind"], "labels")
                self.assertEqual(self.manifest, manifest_before)
                self.assertEqual(observed, observed_before)
                self.assertEqual(op, op_before)

    def test_reject_labels_op_when_observed_labels_malformed(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": ["status:ready"],
            "remove": [],
            "labels": ["status:ready"],
        }
        for bad_labels in (
            "type:task",
            123,
            {"type:task": True},
            [""],
            ["   "],
            [None],
            [123],
        ):
            with self.subTest(observed_labels=bad_labels):
                observed = copy.deepcopy(self.observed)
                observed["CTR-E01-F04-T04"]["labels"] = bad_labels
                manifest_before = copy.deepcopy(self.manifest)
                observed_before = copy.deepcopy(observed)
                op_before = copy.deepcopy(op)

                decision = evaluate_write_scope(
                    self.manifest, self.project, observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "invalid_label")
                self.assertIsNone(decision.operation)
                audit = decision.to_audit_record()
                self.assertFalse(audit["allowed"])
                self.assertLessEqual(len(audit["reason"]), MAX_REASON_LENGTH)
                self.assertEqual(self.manifest, manifest_before)
                self.assertEqual(observed, observed_before)
                self.assertEqual(op, op_before)

    def test_allow_labels_op_when_observed_labels_is_empty_list(self) -> None:
        observed = copy.deepcopy(self.observed)
        observed["CTR-E01-F04-T04"]["labels"] = []
        for add, final in (
            (["status:ready"], ["status:ready"]),
            ([], []),
        ):
            with self.subTest(add=add, final=final):
                op = {
                    "key": "CTR-E01-F04-T04",
                    "org": "CompleteTech-Review",
                    "repo": "completetech-review",
                    "issue": 862,
                    "kind": "labels",
                    "add": add,
                    "remove": [],
                    "labels": final,
                }
                manifest_before = copy.deepcopy(self.manifest)
                observed_before = copy.deepcopy(observed)
                op_before = copy.deepcopy(op)

                decision = evaluate_write_scope(
                    self.manifest, self.project, observed, op
                )
                self.assertTrue(decision.allowed, decision.reason)
                self.assertEqual(decision.reason_code, "allowed")
                self.assertEqual(decision.operation, op)
                self.assertEqual(self.manifest, manifest_before)
                self.assertEqual(observed, observed_before)
                self.assertEqual(op, op_before)

    def test_reject_labels_op_silently_adding_known_label_when_observed_empty(self) -> None:
        observed = copy.deepcopy(self.observed)
        observed["CTR-E01-F04-T04"]["labels"] = []
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": [],
            "remove": [],
            "labels": ["status:ready"],
        }
        decision = evaluate_write_scope(self.manifest, self.project, observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "invalid_label")
        self.assertIsNone(decision.operation)

    def test_filter_mixed_batch_refuses_missing_observed_labels_only(self) -> None:
        valid_labels_op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": ["status:ready"],
            "remove": ["status:backlog"],
            "labels": [
                "area:governance",
                "handoff:owner",
                "status:ready",
                "type:task",
            ],
        }
        # CTR-E01-F04-T05 in _observed_issues() has no "labels" key.
        refused_labels_op = {
            "key": "CTR-E01-F04-T05",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 863,
            "kind": "labels",
            "add": ["status:ready"],
            "remove": [],
            "labels": ["status:ready"],
        }
        valid_milestone_op = {
            "key": "CTR-E01-F04-T05",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 863,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        ops = [valid_labels_op, refused_labels_op, valid_milestone_op]
        manifest_before = copy.deepcopy(self.manifest)
        observed_before = copy.deepcopy(self.observed)
        ops_before = copy.deepcopy(ops)

        result = filter_proposed_operations(
            self.manifest, self.project, self.observed, ops
        )
        self.assertEqual(result["allowed"], [valid_labels_op, valid_milestone_op])
        self.assertEqual(len(result["refused"]), 1)
        self.assertEqual(result["refused"][0]["reason_code"], "invalid_label")
        self.assertEqual(result["refused"][0]["affected"]["key"], "CTR-E01-F04-T05")
        self.assertEqual(result["refused"][0]["affected"]["kind"], "labels")
        self.assertLessEqual(len(result["refused"][0]["reason"]), MAX_REASON_LENGTH)
        self.assertIsNone(result["decisions"][1].operation)
        self.assertEqual(self.manifest, manifest_before)
        self.assertEqual(self.observed, observed_before)
        self.assertEqual(ops, ops_before)

    def test_allow_milestone_op(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": "M0 Foundation",
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertTrue(decision.allowed)
        self.assertEqual(decision.reason_code, "allowed")

    def test_allow_add_to_project_op(self) -> None:
        op = {
            "key": "CTR-E01-F04-T05",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 863,
            "kind": "add-to-project",
            "project_id": self.project.node_id,
            "project_number": self.project.number,
            "project_title": self.project.title,
            "issue_node_id": "I_kwDOExample863",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertTrue(decision.allowed)
        self.assertEqual(decision.reason_code, "allowed")

    def test_allow_each_supported_project_field_op(self) -> None:
        cases = [
            ("Status", "Backlog", "Ready"),
            ("Readiness", "Blocked", "Ready"),
            ("Readiness Note", "Blocked by {CTR-E01-F04-T03}", ""),
            ("Priority", "P3", "P2"),
            ("Level", None, "Task"),
        ]
        for field_name, old_val, new_val in cases:
            with self.subTest(field=field_name):
                op = {
                    "key": "CTR-E01-F04-T04",
                    "org": "CompleteTech-Review",
                    "repo": "completetech-review",
                    "issue": 862,
                    "kind": "field",
                    "project_id": self.project.node_id,
                    "project_number": self.project.number,
                    "project_item_id": "PVTI_lADOExample862",
                    "field": field_name,
                    "from": old_val,
                    "to": new_val,
                }
                decision = evaluate_write_scope(
                    self.manifest, self.project, self.observed, op
                )
                self.assertTrue(decision.allowed, decision.reason)

    def test_reject_wrong_organization(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "Other-Org",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "org_mismatch")
        self.assertEqual(decision.affected["org"], "Other-Org")
        self.assertEqual(decision.affected["key"], "CTR-E01-F04-T04")
        self.assertIsNone(decision.operation)

    def test_reject_wrong_repository(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "other-repo",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "repo_mismatch")
        self.assertEqual(decision.affected["repo"], "other-repo")
        self.assertIsNone(decision.operation)

    def test_reject_wrong_project_id_number_and_title(self) -> None:
        base = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "field",
            "project_id": self.project.node_id,
            "project_number": self.project.number,
            "project_title": self.project.title,
            "project_item_id": "PVTI_lADOExample862",
            "field": "Readiness",
            "from": "Blocked",
            "to": "Ready",
        }
        for key, bad_val in (
            ("project_id", "PVT_kwDOForeign999"),
            ("project_number", 99),
            ("project_number", True),
            ("project_title", "Other Project"),
        ):
            with self.subTest(field=key, value=bad_val):
                op = dict(base, **{key: bad_val})
                decision = evaluate_write_scope(
                    self.manifest, self.project, self.observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "project_mismatch")
                self.assertIsNone(decision.operation)

    def test_reject_trusted_project_not_matching_manifest_defaults(self) -> None:
        bad_projects = [
            TrustedProjectIdentity(
                org="Foreign-Org", number=7, node_id="PVT_1", title="CompleteTech Review"
            ),
            TrustedProjectIdentity(
                org="CompleteTech-Review", number=7, node_id="PVT_1", title="Wrong Title"
            ),
        ]
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        for bad_project in bad_projects:
            with self.subTest(project=bad_project):
                decision = evaluate_write_scope(
                    self.manifest, bad_project, self.observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "invalid_project_identity")

    def test_reject_wrong_project_item_id(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "field",
            "project_id": self.project.node_id,
            "project_number": self.project.number,
            "project_item_id": "PVTI_lADOForeign999",
            "field": "Status",
            "from": "Backlog",
            "to": "Ready",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "project_item_mismatch")
        self.assertEqual(decision.affected["project_item_id"], "PVTI_lADOForeign999")

    def test_reject_unknown_manifest_key(self) -> None:
        observed = dict(self.observed)
        observed["CTR-UNKNOWN-999"] = {
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "number": 999,
        }
        op = {
            "key": "CTR-UNKNOWN-999",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 999,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "unknown_manifest_key")
        self.assertEqual(decision.affected["key"], "CTR-UNKNOWN-999")

    def test_reject_unbound_issue_and_issue_number_mismatch(self) -> None:
        unobserved_op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, {}, unobserved_op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "unbound_issue")

        wrong_issue_op = dict(unobserved_op, issue=1234)
        decision = evaluate_write_scope(
            self.manifest, self.project, self.observed, wrong_issue_op
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "issue_mismatch")
        self.assertEqual(decision.affected["issue"], 1234)

    def test_reject_observed_issue_in_foreign_repo_or_org(self) -> None:
        bad_observed = copy.deepcopy(self.observed)
        bad_observed["CTR-E01-F04-T04"]["repo"] = "wrong-repo"
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, bad_observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "unbound_issue")

    def test_reject_ambiguous_issue_binding_across_keys(self) -> None:
        ambiguous = copy.deepcopy(self.observed)
        ambiguous["CTR-E01-F04-T05"]["number"] = 862
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, ambiguous, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "ambiguous_issue_binding")

    def test_project_operations_require_unique_target_bindings(self) -> None:
        add_op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "add-to-project",
            "project_id": self.project.node_id,
            "project_number": self.project.number,
            "issue_node_id": "I_kwDOExample862",
        }
        field_op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "field",
            "project_id": self.project.node_id,
            "project_number": self.project.number,
            "project_item_id": "PVTI_lADOExample862",
            "field": "Status",
            "from": "Backlog",
            "to": "Ready",
        }

        for kind, op, identity_field, shared_identity in (
            ("add-to-project", add_op, "node_id", "I_kwDOExample862"),
            ("field", field_op, "project_item_id", "PVTI_lADOExample862"),
        ):
            for reversed_order in (False, True):
                with self.subTest(kind=kind, reversed_order=reversed_order):
                    first = copy.deepcopy(self.observed["CTR-E01-F04-T04"])
                    second = copy.deepcopy(self.observed["CTR-E01-F04-T05"])
                    second[identity_field] = shared_identity
                    entries = [
                        ("CTR-E01-F04-T04", first),
                        ("CTR-E01-F04-T05", second),
                    ]
                    if reversed_order:
                        entries.reverse()
                    observed = dict(entries)
                    operation = dict(op)
                    decision = evaluate_write_scope(
                        self.manifest, self.project, observed, operation
                    )
                    self.assertFalse(decision.allowed)
                    self.assertEqual(decision.reason_code, "ambiguous_project_target")
                    self.assertIsNone(decision.operation)
                    self.assertFalse(decision.to_audit_record()["allowed"])

    def test_mixed_batch_refuses_shared_targets_and_allows_independent_targets(self) -> None:
        self.manifest["items"].append(
            {"key": "CTR-E01-F04-T06", "level": "Task", "milestone": "M1"}
        )
        observed = copy.deepcopy(self.observed)
        observed["CTR-E01-F04-T05"]["node_id"] = "I_kwDOExample862"
        observed["CTR-E01-F04-T05"]["project_item_id"] = "PVTI_lADOExample862"
        observed["CTR-E01-F04-T05"]["labels"] = []
        observed["CTR-E01-F04-T06"] = {
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "number": 864,
            "node_id": "I_kwDOExample864",
            "project_item_id": "PVTI_lADOExample864",
            "labels": [],
        }
        operations = [
            {
                "key": "CTR-E01-F04-T06",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 864,
                "kind": "add-to-project",
                "project_id": self.project.node_id,
                "project_number": self.project.number,
                "issue_node_id": "I_kwDOExample864",
            },
            {
                "key": "CTR-E01-F04-T05",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 863,
                "kind": "field",
                "project_id": self.project.node_id,
                "project_number": self.project.number,
                "project_item_id": "PVTI_lADOExample862",
                "field": "Status",
                "from": "Backlog", "to": "Ready",
            },
            {
                "key": "CTR-E01-F04-T04",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 862,
                "kind": "field",
                "project_id": self.project.node_id,
                "project_number": self.project.number,
                "project_item_id": "PVTI_lADOExample862",
                "field": "Status",
                "from": "Backlog", "to": "Ready",
            },
            {
                "key": "CTR-E01-F04-T06",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 864,
                "kind": "field",
                "project_id": self.project.node_id,
                "project_number": self.project.number,
                "project_item_id": "PVTI_lADOExample864",
                "field": "Status",
                "from": "Backlog", "to": "Ready",
            },
            {
                "key": "CTR-E01-F04-T04",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 862,
                "kind": "milestone",
                "from": None,
                "to": "M1 MVP",
            },
            {
                "key": "CTR-E01-F04-T05",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 863,
                "kind": "labels",
                "add": ["status:ready"],
                "remove": [],
                "labels": ["status:ready"],
            },
        ]

        result = filter_proposed_operations(
            self.manifest, self.project, observed, operations
        )
        self.assertEqual(
            [op["kind"] for op in result["allowed"]],
            ["add-to-project", "field", "milestone", "labels"],
        )
        self.assertEqual(len(result["refused"]), 2)
        self.assertEqual(
            [record["reason_code"] for record in result["refused"]],
            ["ambiguous_project_target", "ambiguous_project_target"],
        )

    def test_reject_unknown_operation_and_state_or_acceptance_writes(self) -> None:
        for bad_kind in ("close", "reopen", "state", "acceptance", "approve"):
            with self.subTest(kind=bad_kind):
                op = {
                    "key": "CTR-E01-F04-T04",
                    "org": "CompleteTech-Review",
                    "repo": "completetech-review",
                    "issue": 862,
                    "kind": bad_kind,
                }
                decision = evaluate_write_scope(
                    self.manifest, self.project, self.observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "state_or_acceptance_write")

        unknown_op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "update-body",
        }
        decision = evaluate_write_scope(
            self.manifest, self.project, self.observed, unknown_op
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "unknown_operation")

    def test_reject_unrelated_and_state_acceptance_fields(self) -> None:
        base = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "field",
            "project_id": self.project.node_id,
            "project_number": self.project.number,
            "project_item_id": "PVTI_lADOExample862",
            "from": None,
            "to": "x",
        }
        decision = evaluate_write_scope(
            self.manifest, self.project, self.observed, dict(base, field="Size", to="S")
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "unrelated_field")

        for field_name in ("Claim Status", "Acceptance", "State", "Approved"):
            with self.subTest(field=field_name):
                decision = evaluate_write_scope(
                    self.manifest,
                    self.project,
                    self.observed,
                    dict(base, field=field_name, to="verified"),
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "state_or_acceptance_write")

    def test_reject_extra_state_or_unexpected_keys_on_allowed_op(self) -> None:
        op = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
            "state": "closed",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "state_or_acceptance_write")

        op_extra = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
            "body": "rewrite",
        }
        decision = evaluate_write_scope(
            self.manifest, self.project, self.observed, op_extra
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "unexpected_operation_field")

    def test_reject_removing_non_mirror_label_and_unknown_label(self) -> None:
        remove_human = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": [],
            "remove": ["handoff:owner"],
            "labels": ["type:task", "area:governance", "status:backlog"],
        }
        decision = evaluate_write_scope(
            self.manifest, self.project, self.observed, remove_human
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "invalid_label")

        add_unknown = {
            "key": "CTR-E01-F04-T04",
            "org": "CompleteTech-Review",
            "repo": "completetech-review",
            "issue": 862,
            "kind": "labels",
            "add": ["approved:owner"],
            "remove": [],
            "labels": [
                "approved:owner",
                "area:governance",
                "handoff:owner",
                "status:backlog",
                "type:task",
            ],
        }
        decision = evaluate_write_scope(
            self.manifest, self.project, self.observed, add_unknown
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.reason_code, "invalid_label")

    def test_reject_milestone_removal_and_unknown_milestone(self) -> None:
        for bad_to in (None, "", "M99 Unknown"):
            with self.subTest(to=bad_to):
                op = {
                    "key": "CTR-E01-F04-T04",
                    "org": "CompleteTech-Review",
                    "repo": "completetech-review",
                    "issue": 862,
                    "kind": "milestone",
                    "from": "M1 MVP",
                    "to": bad_to,
                }
                decision = evaluate_write_scope(
                    self.manifest, self.project, self.observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "invalid_milestone")

    def test_reject_invalid_single_select_option_and_none_field_value(self) -> None:
        for bad_val in ("Shipped", None):
            with self.subTest(value=bad_val):
                op = {
                    "key": "CTR-E01-F04-T04",
                    "org": "CompleteTech-Review",
                    "repo": "completetech-review",
                    "issue": 862,
                    "kind": "field",
                    "project_id": self.project.node_id,
                    "project_number": self.project.number,
                    "project_item_id": "PVTI_lADOExample862",
                    "field": "Status",
                    "from": "Backlog",
                    "to": bad_val,
                }
                decision = evaluate_write_scope(
                    self.manifest, self.project, self.observed, op
                )
                self.assertFalse(decision.allowed)
                self.assertEqual(decision.reason_code, "invalid_field_value")

    def test_refusal_audit_reason_and_identity_are_bounded_and_sanitized(self) -> None:
        huge = "bad-\n\r\x00" + ("x" * 500)
        op = {
            "key": huge,
            "org": huge,
            "repo": huge,
            "issue": 862,
            "kind": "milestone",
            "from": None,
            "to": "M1 MVP",
        }
        decision = evaluate_write_scope(self.manifest, self.project, self.observed, op)
        self.assertFalse(decision.allowed)
        self.assertLessEqual(len(decision.reason), MAX_REASON_LENGTH)
        self.assertNotIn("\n", decision.reason)
        self.assertNotIn("\r", decision.reason)
        audit = decision.to_audit_record()
        self.assertFalse(audit["allowed"])
        self.assertLessEqual(len(audit["reason"]), MAX_REASON_LENGTH)
        self.assertLessEqual(len(audit["affected"]["org"]), MAX_AUDIT_ID_LENGTH)
        self.assertNotIn("\n", audit["affected"]["org"])
        self.assertNotIn("\x00", audit["affected"]["org"])

    def test_filter_proposed_operations_does_not_mutate_inputs(self) -> None:
        ops = [
            {
                "key": "CTR-E01-F04-T04",
                "org": "CompleteTech-Review",
                "repo": "completetech-review",
                "issue": 862,
                "kind": "milestone",
                "from": None,
                "to": "M1 MVP",
            },
            {
                "key": "CTR-E01-F04-T04",
                "org": "Foreign-Org",
                "repo": "completetech-review",
                "issue": 862,
                "kind": "milestone",
                "from": None,
                "to": "M1 MVP",
            },
        ]
        manifest_before = copy.deepcopy(self.manifest)
        observed_before = copy.deepcopy(self.observed)
        ops_before = copy.deepcopy(ops)

        result = filter_proposed_operations(
            self.manifest, self.project, self.observed, ops
        )
        self.assertEqual(len(result["allowed"]), 1)
        self.assertEqual(len(result["refused"]), 1)
        self.assertEqual(result["refused"][0]["reason_code"], "org_mismatch")
        self.assertEqual(self.manifest, manifest_before)
        self.assertEqual(self.observed, observed_before)
        self.assertEqual(ops, ops_before)


if __name__ == "__main__":
    unittest.main()
