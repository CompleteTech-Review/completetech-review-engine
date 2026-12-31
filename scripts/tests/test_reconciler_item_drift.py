import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_item_drift import compare_item_mirror_drift  # noqa: E402


def _make_manifest():
    return {
        "defaults": {
            "org": "CompleteTech-Review",
            "repo": "completetech-review-engine",
            "project_title": "CompleteTech Review",
        },
        "items": [
            {"key": "CTR-PROGRAM"},
            {"key": "CTR-E01"},
            {"key": "CTR-E01-F04-T06"},
        ],
    }


def _make_trusted_project():
    return {
        "org": "CompleteTech-Review",
        "number": 7,
        "node_id": "PVT_kwDOExample7",
        "title": "CompleteTech Review",
    }


def _issue(number, key=None, *, labels=None, repo="CompleteTech-Review/completetech-review-engine", body=None, **extra):
    if body is None:
        body = (
            f"<!-- ctr-key: {key} -->\n\nSensitive body content for {key}."
            if key
            else "Unrelated issue body secret."
        )
    record = {
        "number": number,
        "repository": repo,
        "body": body,
        "labels": ["type:task", "area:planning"] if labels is None else list(labels),
    }
    record.update(extra)
    return record


def _project_item(
    item_id,
    issue_number,
    *,
    status="Ready",
    priority="P2",
    repo="CompleteTech-Review/completetech-review-engine",
    project_id="PVT_kwDOExample7",
    fields=None,
    **extra,
):
    if fields is None:
        fields = {"Status": status, "Priority": priority}
    record = {
        "id": item_id,
        "project_id": project_id,
        "issue_number": issue_number,
        "repository": repo,
        "fields": fields,
    }
    record.update(extra)
    return record


def _make_clean_capture():
    return {
        "complete": True,
        "repository": "CompleteTech-Review/completetech-review-engine",
        "project": {
            "org": "CompleteTech-Review",
            "number": 7,
            "node_id": "PVT_kwDOExample7",
            "title": "CompleteTech Review",
        },
        "issues": [
            _issue(1, "CTR-PROGRAM", labels=["type:program", "status:ready", "priority:p1", "custom:keep"]),
            _issue(2, "CTR-E01", labels=["type:epic", "status:in-progress", "priority:p0", "area:gov"]),
            _issue(3, "CTR-E01-F04-T06", labels=["type:task", "status:backlog", "priority:p2", "triage:reconcile"]),
        ],
        "project_items": [
            _project_item("PVTI_1", 1, status="Ready", priority="P1"),
            _project_item("PVTI_2", 2, status="In progress", priority="P0"),
            _project_item("PVTI_3", 3, status="Backlog", priority="P2"),
        ],
    }


class ReconcilerItemDriftTests(unittest.TestCase):
    def test_clean_inventory_with_unrelated_labels_is_verified(self):
        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            _make_clean_capture(),
        )

        self.assertEqual(result["status"], "verified")
        self.assertFalse(result["acceptance_inferred"])
        self.assertEqual(result["missing_project_membership"], [])
        self.assertEqual(result["duplicate_bindings"], [])
        self.assertEqual(result["wrong_repository"], [])
        self.assertEqual(result["label_mirror_drift"], [])
        self.assertEqual(result["incomplete_reads"], [])
        self.assertEqual(result["project_mismatch"], [])
        self.assertEqual(result["unmapped_manifest_keys"], [])
        self.assertEqual(result["summary"]["matched_items"], 3)
        self.assertEqual(result["summary"]["expected_manifest_items"], 3)
        self.assertNotIn("Sensitive body content", json.dumps(result))
        self.assertNotIn("Unrelated issue body secret", json.dumps(result))

    def test_reordered_pages_and_labels_produce_identical_output(self):
        manifest = _make_manifest()
        project = _make_trusted_project()
        capture = _make_clean_capture()
        capture["issues"].append(_issue(999, None, labels=["unrelated", "status:ready"]))

        reordered = copy.deepcopy(capture)
        reordered["issues"].reverse()
        reordered["project_items"].reverse()
        for issue in reordered["issues"]:
            issue["labels"].reverse()

        result_a = compare_item_mirror_drift(manifest, project, capture)
        result_b = compare_item_mirror_drift(manifest, project, reordered)

        self.assertEqual(result_a["status"], "verified")
        self.assertEqual(result_a, result_b)

    def test_missing_project_membership_reports_drift(self):
        capture = _make_clean_capture()
        capture["project_items"] = [
            item for item in capture["project_items"] if item["issue_number"] != 3
        ]

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "drift")
        self.assertFalse(result["acceptance_inferred"])
        self.assertEqual(
            result["missing_project_membership"],
            [{"key": "CTR-E01-F04-T06", "issue": 3}],
        )
        self.assertEqual(result["label_mirror_drift"], [])
        self.assertEqual(result["incomplete_reads"], [])

    def test_one_issue_appearing_twice_is_reported_as_duplicate_binding(self):
        capture = _make_clean_capture()
        dup = copy.deepcopy(capture["issues"][2])
        capture["issues"].append(dup)

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["acceptance_inferred"])
        self.assertTrue(
            any(
                entry["kind"] == "duplicate_issue_number" and entry["issue"] == 3
                for entry in result["duplicate_bindings"]
            )
        )
        self.assertIn("CTR-E01-F04-T06", result["unmapped_manifest_keys"])
        self.assertNotIn("Sensitive body content", json.dumps(result))

    def test_duplicate_project_item_binding_is_reported(self):
        capture = _make_clean_capture()
        capture["project_items"].append(
            _project_item("PVTI_3_DUP", 3, status="Backlog", priority="P2")
        )

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(
            result["duplicate_bindings"],
            [
                {
                    "kind": "duplicate_project_item",
                    "key": "CTR-E01-F04-T06",
                    "issue": 3,
                    "issues": [3],
                    "item_ids": ["PVTI_3", "PVTI_3_DUP"],
                }
            ],
        )
        self.assertEqual(result["missing_project_membership"], [])

    def test_duplicate_key_across_two_issues_is_reported(self):
        capture = _make_clean_capture()
        capture["issues"].append(
            _issue(4, "CTR-E01-F04-T06", labels=["type:task", "status:backlog", "priority:p2"])
        )

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(
            result["duplicate_bindings"],
            [
                {
                    "kind": "duplicate_key",
                    "key": "CTR-E01-F04-T06",
                    "issue": None,
                    "issues": [3, 4],
                    "item_ids": [],
                }
            ],
        )
        self.assertIn("CTR-E01-F04-T06", result["unmapped_manifest_keys"])

    def test_multiple_markers_in_issue_body_marks_key_ambiguous(self):
        capture = _make_clean_capture()
        capture["issues"][2]["body"] = (
            "<!-- ctr-key: CTR-E01-F04-T06 -->\n"
            "<!-- ctr-key: CTR-E01 -->\n"
            "Sensitive duplicate marker body."
        )

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertTrue(
            any(entry["kind"] == "multiple_markers" and entry["issue"] == 3 for entry in result["duplicate_bindings"])
        )
        self.assertIn("CTR-E01", result["unmapped_manifest_keys"])
        self.assertIn("CTR-E01-F04-T06", result["unmapped_manifest_keys"])
        self.assertNotIn("Sensitive duplicate marker body", json.dumps(result))

    def test_multiple_markers_diagnostic_omits_non_manifest_marker(self):
        capture = _make_clean_capture()
        capture["issues"][2]["body"] = (
            "<!-- ctr-key: AAA-private-token-xyz -->\n"
            "<!-- ctr-key: CTR-E01-F04-T06 -->\n"
            "Sensitive duplicate marker body."
        )

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertTrue(
            any(
                entry["kind"] == "multiple_markers"
                and entry["issue"] == 3
                and entry["key"] == "CTR-E01-F04-T06"
                for entry in result["duplicate_bindings"]
            )
        )
        self.assertNotIn("AAA-private-token-xyz", json.dumps(result))
        self.assertNotIn("Sensitive duplicate marker body", json.dumps(result))

    def test_foreign_item_sharing_number_is_separated_as_wrong_repository(self):
        capture = _make_clean_capture()
        capture["project_items"].append(
            _project_item(
                "PVTI_FOREIGN_3",
                3,
                status="Done",
                priority="P0",
                repo="OtherOrg/other-repo",
            )
        )

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["acceptance_inferred"])
        self.assertEqual(result["duplicate_bindings"], [])
        self.assertEqual(result["label_mirror_drift"], [])
        self.assertEqual(
            result["wrong_repository"],
            [
                {
                    "scope": "project_item",
                    "key": "CTR-E01-F04-T06",
                    "issue": 3,
                    "item_id": "PVTI_FOREIGN_3",
                    "repository": "OtherOrg/other-repo",
                }
            ],
        )

    def test_foreign_issue_is_reported_under_wrong_repository(self):
        capture = _make_clean_capture()
        capture["issues"].append(
            _issue(
                3,
                "CTR-E01-F04-T06",
                repo="OtherOrg/other-repo",
                labels=["status:backlog", "priority:p2"],
            )
        )

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["duplicate_bindings"], [])
        self.assertEqual(
            result["wrong_repository"],
            [
                {
                    "scope": "issue",
                    "key": "CTR-E01-F04-T06",
                    "issue": 3,
                    "item_id": None,
                    "repository": "OtherOrg/other-repo",
                }
            ],
        )

    def test_missing_field_reads_are_unverified_not_label_drift(self):
        capture = _make_clean_capture()
        capture["project_items"][2]["fields"] = {"Status": "Backlog"}  # Priority omitted

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["label_mirror_drift"], [])
        self.assertEqual(
            result["incomplete_reads"],
            [
                {
                    "scope": "project_item_field",
                    "reason": "missing_field_read",
                    "key": "CTR-E01-F04-T06",
                    "issue": 3,
                    "field": "Priority",
                }
            ],
        )

    def test_non_string_field_values_are_incomplete_in_comparator_and_cli(self):
        script = ROOT / "scripts" / "reconciler_item_drift.py"
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            manifest_path = tmp_path / "manifest.json"
            project_path = tmp_path / "project.json"
            capture_path = tmp_path / "capture.json"
            manifest_path.write_text(json.dumps(_make_manifest()), encoding="utf-8")
            project_path.write_text(json.dumps(_make_trusted_project()), encoding="utf-8")
            for field, value in (
                ("Status", ["Backlog"]),
                ("Priority", {"v": "P2"}),
                ("Status", False),
                ("Priority", 42),
            ):
                with self.subTest(field=field, value=value):
                    capture = _make_clean_capture()
                    capture["project_items"][2]["fields"][field] = value
                    result = compare_item_mirror_drift(_make_manifest(), _make_trusted_project(), capture)
                    self.assertEqual(result["status"], "unverified")
                    self.assertEqual(result["label_mirror_drift"], [])
                    self.assertIn(
                        {
                            "scope": "project_item_field",
                            "reason": "unrecognized_field_value",
                            "key": "CTR-E01-F04-T06",
                            "issue": 3,
                            "field": field,
                        },
                        result["incomplete_reads"],
                    )
                    capture_path.write_text(json.dumps(capture), encoding="utf-8")
                    run = subprocess.run(
                        [sys.executable, str(script), str(manifest_path), str(project_path), str(capture_path)],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    self.assertEqual(run.returncode, 1, run.stderr)
                    self.assertEqual(json.loads(run.stdout)["status"], "unverified")
                    self.assertEqual(run.stderr, "")

    def test_missing_labels_field_is_incomplete_read(self):
        capture = _make_clean_capture()
        del capture["issues"][1]["labels"]

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["label_mirror_drift"], [])
        self.assertTrue(
            any(
                entry["scope"] == "issue_labels"
                and entry["reason"] == "field_omitted"
                and entry["key"] == "CTR-E01"
                for entry in result["incomplete_reads"]
            )
        )

    def test_label_only_drift_distinguishes_missing_and_surplus_mirrors(self):
        capture = _make_clean_capture()
        # Issue 3 has Status=Backlog, Priority=P2 -> expected status:backlog, priority:p2
        # Give it status:ready (surplus) and omit status:backlog + priority:p2 (missing),
        # plus unrelated labels that must be ignored.
        capture["issues"][2]["labels"] = [
            "type:task",
            "area:planning",
            "triage:reconcile",
            "status:ready",
        ]

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "drift")
        self.assertFalse(result["acceptance_inferred"])
        self.assertEqual(result["missing_project_membership"], [])
        self.assertEqual(result["incomplete_reads"], [])
        self.assertEqual(
            result["label_mirror_drift"],
            [
                {
                    "key": "CTR-E01-F04-T06",
                    "issue": 3,
                    "observed_status": "Backlog",
                    "observed_priority": "P2",
                    "missing_mirror_labels": ["priority:p2", "status:backlog"],
                    "surplus_mirror_labels": ["status:ready"],
                }
            ],
        )

    def test_incomplete_pagination_withholds_missing_membership_and_never_verifies(self):
        capture = _make_clean_capture()
        capture["project_items"] = capture["project_items"][:2]
        capture["project_items_page_info"] = {"hasNextPage": True}

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["missing_project_membership"], [])
        self.assertTrue(
            any(
                entry["scope"] == "project_items" and entry["reason"] == "has_next_page"
                for entry in result["incomplete_reads"]
            )
        )

    def test_capture_project_identity_is_required_for_membership(self):
        for project in (None, {}, {"title": "CompleteTech Review"}, {"number": 7}):
            with self.subTest(project=project):
                capture = _make_clean_capture()
                if project is None:
                    del capture["project"]
                else:
                    capture["project"] = project
                for item in capture["project_items"]:
                    item.pop("project_id")
                result = compare_item_mirror_drift(_make_manifest(), _make_trusted_project(), capture)
                self.assertEqual(result["status"], "unverified")
                self.assertTrue(any(r["reason"] == "project_identity_omitted" for r in result["incomplete_reads"]))
                capture["project_items"] = []
                result = compare_item_mirror_drift(_make_manifest(), _make_trusted_project(), capture)
                self.assertEqual(result["status"], "unverified")
                self.assertEqual(result["missing_project_membership"], [])

    def test_capture_identity_can_identify_items_without_per_item_identity(self):
        for project in ({"node_id": "PVT_kwDOExample7"}, {"org": "CompleteTech-Review", "number": 7}):
            with self.subTest(project=project):
                capture = _make_clean_capture()
                capture["project"] = project
                for item in capture["project_items"]:
                    item.pop("project_id")
                self.assertEqual(compare_item_mirror_drift(_make_manifest(), _make_trusted_project(), capture)["status"], "verified")

    def test_project_identity_mismatch_is_reported(self):
        capture = _make_clean_capture()
        capture["project"]["node_id"] = "PVT_WRONG"

        result = compare_item_mirror_drift(
            _make_manifest(),
            _make_trusted_project(),
            capture,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(len(result["project_mismatch"]), 1)
        self.assertEqual(result["project_mismatch"][0]["field"], "node_id")

    def test_each_capture_project_id_is_checked_independently(self):
        trusted_id = _make_trusted_project()["node_id"]
        cases = (
            ({"node_id": None, "id": "PVT_WRONG"}, {"id"}),
            ({"node_id": trusted_id, "id": "PVT_WRONG"}, {"id"}),
            ({"node_id": "PVT_WRONG", "id": trusted_id}, {"node_id"}),
            ({"node_id": "PVT_WRONG", "id": "PVT_OTHER"}, {"node_id", "id"}),
            ({"node_id": None, "id": trusted_id}, set()),
            ({"node_id": trusted_id, "id": trusted_id}, set()),
            ({"node_id": ["invalid"], "id": trusted_id}, {"node_id"}),
        )
        for project, expected_fields in cases:
            with self.subTest(project=project):
                capture = _make_clean_capture()
                capture["project"] = project
                for item in capture["project_items"]:
                    item.pop("project_id")
                result = compare_item_mirror_drift(_make_manifest(), _make_trusted_project(), capture)
                self.assertEqual(result["status"], "unverified" if expected_fields else "verified")
                self.assertEqual({entry["field"] for entry in result["project_mismatch"]}, expected_fields)
                self.assertFalse(any(entry["reason"] == "project_identity_omitted" for entry in result["incomplete_reads"]))

    def test_cli_exit_codes_and_no_body_leak(self):
        script = ROOT / "scripts" / "reconciler_item_drift.py"
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            manifest_path = tmp_path / "manifest.json"
            project_path = tmp_path / "project.json"
            capture_path = tmp_path / "capture.json"
            manifest_path.write_text(json.dumps(_make_manifest()), encoding="utf-8")
            project_path.write_text(json.dumps(_make_trusted_project()), encoding="utf-8")
            capture_path.write_text(json.dumps(_make_clean_capture()), encoding="utf-8")

            ok = subprocess.run(
                [sys.executable, str(script), str(manifest_path), str(project_path), str(capture_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(ok.returncode, 0, ok.stderr)
            payload = json.loads(ok.stdout)
            self.assertEqual(payload["status"], "verified")
            self.assertNotIn("Sensitive body content", ok.stdout)

            # An unidentified Project collection cannot verify membership.
            unidentified = _make_clean_capture()
            del unidentified["project"]
            for item in unidentified["project_items"]:
                item.pop("project_id")
            capture_path.write_text(json.dumps(unidentified), encoding="utf-8")
            unknown = subprocess.run(
                [sys.executable, str(script), str(manifest_path), str(project_path), str(capture_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(unknown.returncode, 1, unknown.stderr)
            self.assertEqual(json.loads(unknown.stdout)["status"], "unverified")

            # Label drift exits 1.
            drifted = _make_clean_capture()
            drifted["issues"][2]["labels"] = ["type:task", "status:ready", "priority:p2"]
            capture_path.write_text(json.dumps(drifted), encoding="utf-8")
            drift_run = subprocess.run(
                [sys.executable, str(script), str(manifest_path), str(project_path), str(capture_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(drift_run.returncode, 1, drift_run.stderr)
            self.assertEqual(json.loads(drift_run.stdout)["status"], "drift")

            # Duplicate JSON key exits 2.
            capture_path.write_text('{"complete": true, "complete": true}', encoding="utf-8")
            bad = subprocess.run(
                [sys.executable, str(script), str(manifest_path), str(project_path), str(capture_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(bad.returncode, 2)


if __name__ == "__main__":
    unittest.main()
