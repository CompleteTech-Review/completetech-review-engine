import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_graph_drift import compare_issue_graph  # noqa: E402


def _make_manifest():
    return {
        "defaults": {
            "org": "CompleteTech-Review",
            "repo": "completetech-review-engine",
            "project_title": "CompleteTech Review",
        },
        "items": [
            {"key": "CTR-PROGRAM", "parent": None, "blocked_by": []},
            {"key": "CTR-E01", "parent": "CTR-PROGRAM", "blocked_by": []},
            {"key": "CTR-E01-F01", "parent": "CTR-E01", "blocked_by": []},
            {"key": "CTR-E01-F01-T01", "parent": "CTR-E01-F01", "blocked_by": []},
            {"key": "CTR-E01-F01-T02", "parent": "CTR-E01-F01", "blocked_by": ["CTR-E01-F01-T01"]},
            {
                "key": "CTR-E01-F01-T03",
                "parent": "CTR-E01-F01",
                "blocked_by": ["CTR-E01-F01-T01", "CTR-E01-F01-T02"],
            },
        ],
    }


def _issue(number, key=None, *, parent=None, blocked_by=None, body=None, **extra):
    if body is None:
        body = f"<!-- ctr-key: {key} -->\n\nSecret issue body text for {key}." if key else "Unrelated issue body"
    record = {
        "number": number,
        "body": body,
        "parent": parent,
        "blocked_by": [] if blocked_by is None else blocked_by,
    }
    record.update(extra)
    return record


def _make_clean_capture():
    return {
        "complete": True,
        "issues": [
            _issue(1, "CTR-PROGRAM", parent=None, blocked_by=[]),
            _issue(2, "CTR-E01", parent=1, blocked_by=[]),
            _issue(3, "CTR-E01-F01", parent=2, blocked_by=[]),
            _issue(4, "CTR-E01-F01-T01", parent=3, blocked_by=[]),
            _issue(5, "CTR-E01-F01-T02", parent=3, blocked_by=[4]),
            _issue(6, "CTR-E01-F01-T03", parent=3, blocked_by=[4, 5]),
        ],
    }


class ReconcilerGraphDriftTests(unittest.TestCase):
    def test_clean_reordered_graph_is_verified_and_deterministic(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        reordered = copy.deepcopy(capture)
        reordered["issues"].reverse()
        for item in reordered["issues"]:
            item["blocked_by"].reverse()
        # Extra unrelated issue with no ctr-key and no incoming edges is ignored.
        reordered["issues"].append(_issue(999, None, parent=None, blocked_by=[]))

        result_a = compare_issue_graph(manifest, capture)
        result_b = compare_issue_graph(manifest, reordered)

        self.assertEqual(result_a["status"], "verified")
        self.assertEqual(result_a, result_b)
        self.assertEqual(result_a["hierarchy"], {"missing": [], "unexpected": []})
        self.assertEqual(result_a["dependencies"], {"missing": [], "unexpected": []})
        self.assertEqual(result_a["incomplete_reads"], [])
        self.assertEqual(result_a["foreign_targets"], [])
        self.assertEqual(result_a["ambiguous_bindings"], [])
        self.assertEqual(result_a["unmapped_manifest_keys"], [])
        self.assertEqual(result_a["summary"]["matched_hierarchy_edges"], 5)
        self.assertEqual(result_a["summary"]["matched_dependency_edges"], 3)
        self.assertNotIn("Secret issue body text", json.dumps(result_a))

    def test_reversed_dependency_edge_preserves_direction(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        # Flip T02 blocked_by T01 into T01 blocked_by T02.
        for item in capture["issues"]:
            if item["number"] == 4:
                item["blocked_by"] = [5]
            elif item["number"] == 5:
                item["blocked_by"] = []

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "drift")
        self.assertEqual(result["hierarchy"], {"missing": [], "unexpected": []})
        self.assertEqual(
            result["dependencies"]["missing"],
            [{"issue": "CTR-E01-F01-T02", "blocked_by": "CTR-E01-F01-T01"}],
        )
        self.assertEqual(
            result["dependencies"]["unexpected"],
            [{"issue": "CTR-E01-F01-T01", "blocked_by": "CTR-E01-F01-T02"}],
        )
        self.assertNotIn("Secret issue body text", json.dumps(result))

    def test_reversed_hierarchy_edge_is_separate_from_dependencies(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        # Swap parent direction between E01 (#2) and PROGRAM (#1).
        for item in capture["issues"]:
            if item["number"] == 1:
                item["parent"] = 2
            elif item["number"] == 2:
                item["parent"] = None

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "drift")
        self.assertEqual(result["dependencies"], {"missing": [], "unexpected": []})
        self.assertEqual(
            result["hierarchy"]["missing"],
            [{"child": "CTR-E01", "parent": "CTR-PROGRAM"}],
        )
        self.assertEqual(
            result["hierarchy"]["unexpected"],
            [{"child": "CTR-PROGRAM", "parent": "CTR-E01"}],
        )

    def test_multiple_blockers_missing_and_unexpected(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        # T03 expects blockers [T01 (#4), T02 (#5)].
        # Observe only [T02 (#5), E01 (#2)] so T01 is missing and E01 is unexpected.
        for item in capture["issues"]:
            if item["number"] == 6:
                item["blocked_by"] = [5, 2]

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "drift")
        self.assertEqual(
            result["dependencies"]["missing"],
            [{"issue": "CTR-E01-F01-T03", "blocked_by": "CTR-E01-F01-T01"}],
        )
        self.assertEqual(
            result["dependencies"]["unexpected"],
            [{"issue": "CTR-E01-F01-T03", "blocked_by": "CTR-E01"}],
        )

    def test_duplicate_markers_are_ambiguous_and_unverified(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        # Issue #5 carries two distinct ctr-key markers.
        for item in capture["issues"]:
            if item["number"] == 5:
                item["body"] = (
                    "<!-- ctr-key: CTR-E01-F01-T02 -->\n"
                    "<!-- ctr-key: CTR-E01-F01-T03 -->\n"
                    "Conflicting secret body."
                )

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        multiple_marker_bindings = [
            entry for entry in result["ambiguous_bindings"] if entry["kind"] == "multiple_markers"
        ]
        self.assertEqual(len(multiple_marker_bindings), 1)
        self.assertEqual(multiple_marker_bindings[0]["issue"], 5)
        self.assertEqual(
            multiple_marker_bindings[0]["keys"],
            ["CTR-E01-F01-T02", "CTR-E01-F01-T03"],
        )
        self.assertIn("CTR-E01-F01-T02", result["unmapped_manifest_keys"])
        self.assertIn("CTR-E01-F01-T03", result["unmapped_manifest_keys"])
        self.assertNotIn("Conflicting secret body", json.dumps(result))

    def test_duplicate_key_across_issues_is_ambiguous(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        capture["issues"].append(
            _issue(77, "CTR-E01-F01-T01", parent=3, blocked_by=[])
        )

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        self.assertEqual(
            result["ambiguous_bindings"],
            [
                {
                    "kind": "duplicate_key",
                    "key": "CTR-E01-F01-T01",
                    "issue": None,
                    "issues": [4, 77],
                    "keys": ["CTR-E01-F01-T01"],
                }
            ],
        )
        self.assertIn("CTR-E01-F01-T01", result["unmapped_manifest_keys"])
        self.assertEqual(result["hierarchy"]["missing"], [])
        self.assertEqual(result["dependencies"]["missing"], [])

    def test_key_in_multi_marker_body_is_ambiguous_across_all_claimants(self):
        manifest = {
            "defaults": {
                "org": "CompleteTech-Review",
                "repo": "completetech-review-engine",
                "project_title": "CompleteTech Review",
            },
            "items": [
                {"key": "K1", "parent": None, "blocked_by": []},
                {"key": "K2", "parent": None, "blocked_by": ["K1"]},
            ],
        }
        capture = {
            "complete": True,
            "issues": [
                _issue(1, body="<!-- ctr-key: K1 -->\n<!-- ctr-key: Kx -->", parent=None),
                _issue(2, "K1", parent=None),
                _issue(3, "K2", parent=None, blocked_by=[]),
            ],
        }

        result = compare_issue_graph(manifest, capture)

        self.assertEqual(result["status"], "unverified")
        self.assertIn("K1", result["unmapped_manifest_keys"])
        self.assertIn(
            {"kind": "duplicate_key", "key": "K1", "issue": None, "issues": [1, 2], "keys": ["K1"]},
            result["ambiguous_bindings"],
        )
        self.assertEqual(result["dependencies"]["missing"], [])

    def test_duplicate_number_markers_make_key_ambiguous_across_all_claimants(self):
        manifest = {
            "items": [
                {"key": "K1", "parent": None, "blocked_by": []},
                {"key": "K2", "parent": None, "blocked_by": ["K1"]},
            ]
        }
        capture = {
            "complete": True,
            "issues": [
                _issue(4, "K1", parent=None, blocked_by=[]),
                _issue(4, "K1", parent=None, blocked_by=[]),
                _issue(77, "K1", parent=None, blocked_by=[]),
                _issue(2, "K2", parent=None, blocked_by=[]),
            ],
        }

        result = compare_issue_graph(manifest, capture)

        self.assertEqual(result["status"], "unverified")
        self.assertIn("K1", result["unmapped_manifest_keys"])
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertIn(
            {"kind": "duplicate_key", "key": "K1", "issue": None, "issues": [4, 77], "keys": ["K1"]},
            result["ambiguous_bindings"],
        )

    def test_duplicate_issue_number_is_ambiguous(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        capture["issues"].append(_issue(4, "CTR-E01-F01-T01", parent=3, blocked_by=[]))

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        kinds = [entry["kind"] for entry in result["ambiguous_bindings"]]
        self.assertIn("duplicate_issue_number", kinds)
        self.assertNotIn("Secret issue body text", json.dumps(result))

    def test_ambiguous_targets_do_not_become_confirmed_missing_edges(self):
        cases = (
            ("parent multiple markers", "parent", "multiple_markers"),
            ("parent duplicate number", "parent", "duplicate_number"),
            ("parent duplicate key", "parent", "duplicate_key"),
            ("blocked_by multiple markers", "blocked_by", "multiple_markers"),
            ("blocked_by duplicate number", "blocked_by", "duplicate_number"),
            ("blocked_by duplicate key", "blocked_by", "duplicate_key"),
        )
        for label, relation, ambiguity in cases:
            with self.subTest(label=label):
                capture = _make_clean_capture()
                if relation == "parent":
                    target_number, target_key = 2, "CTR-E01"
                    capture["issues"][2]["parent"] = target_number
                else:
                    target_number, target_key = 4, "CTR-E01-F01-T01"
                    capture["issues"][4]["blocked_by"] = [target_number]

                if ambiguity == "multiple_markers":
                    target = next(i for i in capture["issues"] if i["number"] == target_number)
                    alternate = "CTR-PROGRAM" if relation == "parent" else "CTR-E01-F01-T02"
                    target["body"] = f"<!-- ctr-key: {target_key} -->\n<!-- ctr-key: {alternate} -->"
                elif ambiguity == "duplicate_number":
                    capture["issues"].append(_issue(target_number, target_key))
                else:
                    capture["issues"].append(_issue(77, target_key))

                result = compare_issue_graph(_make_manifest(), capture)
                self.assertEqual(result["status"], "unverified")
                missing_key = "hierarchy" if relation == "parent" else "dependencies"
                self.assertEqual(result[missing_key]["missing"], [])

    def test_incomplete_pagination_never_verifies_or_claims_missing(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        capture["complete"] = False
        capture["issues"] = [i for i in capture["issues"] if i["number"] != 6]

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        self.assertTrue(result["incomplete_reads"])
        self.assertEqual(result["hierarchy"]["missing"], [])
        self.assertEqual(result["dependencies"]["missing"], [])

    def test_has_next_page_overrides_complete_true(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        capture["page_info"] = {"hasNextPage": True}

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        self.assertTrue(any(r["scope"] == "capture" for r in result["incomplete_reads"]))

    def test_per_issue_incomplete_blocked_by_pagination(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        for item in capture["issues"]:
            if item["number"] == 6:
                item["blocked_by"] = [4]
                item["blocked_by_complete"] = False

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        self.assertTrue(
            any(r["scope"] == "blocked_by" and r["issue"] == 6 for r in result["incomplete_reads"])
        )
        # Missing edge on T03 must not be claimed when its blocked_by read is incomplete.
        self.assertEqual(result["dependencies"]["missing"], [])

    def test_foreign_targets_distinguished_from_confirmed_drift(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        for item in capture["issues"]:
            if item["number"] == 6:
                item["blocked_by"] = [
                    4,
                    5,
                    {"number": 42, "repository": "other-org/other-repo"},
                ]
            if item["number"] == 4:
                item["parent"] = 999  # not in capture

        result = compare_issue_graph(manifest, capture)
        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["dependencies"]["unexpected"], [])
        self.assertEqual(result["hierarchy"]["unexpected"], [])
        reasons = {(t["relation"], t["target_issue"], t["reason"]) for t in result["foreign_targets"]}
        self.assertIn(("blocked_by", 42, "foreign_repository"), reasons)
        self.assertIn(("parent", 999, "missing_issue"), reasons)

    def test_repository_target_is_unverified_when_expected_repository_is_unknown(self):
        manifest = {
            "items": [
                {"key": "K1", "parent": None, "blocked_by": []},
                {"key": "K2", "parent": "K1", "blocked_by": ["K1"]},
            ]
        }
        capture = {
            "complete": True,
            "issues": [
                _issue(1, "K1", parent=None, blocked_by=[]),
                _issue(
                    2,
                    "K2",
                    parent={"number": 1, "repository": "other-org/other-repo"},
                    blocked_by=[{"number": 1, "repository": "other-org/other-repo"}],
                ),
            ],
        }

        result = compare_issue_graph(manifest, capture)

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["summary"]["matched_dependency_edges"], 0)
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertEqual(result["hierarchy"]["missing"], [])
        self.assertEqual(
            result["foreign_targets"],
            [
                {
                    "relation": "blocked_by",
                    "source_key": "K2",
                    "source_issue": 2,
                    "target_issue": 1,
                    "target_repository": "other-org/other-repo",
                    "reason": "unknown_expected_repository",
                },
                {
                    "relation": "parent",
                    "source_key": "K2",
                    "source_issue": 2,
                    "target_issue": 1,
                    "target_repository": "other-org/other-repo",
                    "reason": "unknown_expected_repository",
                },
            ],
        )

    def test_invalid_inputs_rejected(self):
        manifest = _make_manifest()
        with self.assertRaises(ValueError):
            compare_issue_graph(manifest, {"issues": []})
        with self.assertRaises(ValueError):
            compare_issue_graph(manifest, {"complete": 1, "issues": []})
        with self.assertRaises(ValueError):
            compare_issue_graph(manifest, {"complete": True, "issues": [{"number": 0, "body": ""}]})

        bad_manifest = copy.deepcopy(manifest)
        bad_manifest["items"].append(copy.deepcopy(bad_manifest["items"][0]))
        with self.assertRaises(ValueError):
            compare_issue_graph(bad_manifest, _make_clean_capture())

    def test_cli_outputs_deterministic_json_without_bodies(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = Path(directory) / "manifest.json"
            capture_path = Path(directory) / "capture.json"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            capture_path.write_text(json.dumps(capture), encoding="utf-8")
            cmd = [
                sys.executable,
                "-B",
                str(ROOT / "scripts/reconciler_graph_drift.py"),
                str(manifest_path),
                str(capture_path),
            ]
            proc = subprocess.run(cmd, text=True, capture_output=True, check=False)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["status"], "verified")
            self.assertNotIn("Secret issue body text", proc.stdout)


if __name__ == "__main__":
    unittest.main()
