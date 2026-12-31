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


def _manifest():
    return {
        "items": [
            {"key": "K1", "parent": None, "blocked_by": []},
            {"key": "K2", "parent": "K1", "blocked_by": ["K1"]},
            {"key": "K3", "parent": "K1", "blocked_by": []},
        ]
    }


def _capture():
    return {
        "complete": True,
        "issues": [
            {"number": 1, "body": "<!-- ctr-key: K1 --> secret one", "parent": None, "blocked_by": []},
            {"number": 2, "body": "<!-- ctr-key: K2 --> secret two", "parent": 1, "blocked_by": [1]},
            {"number": 3, "body": "<!-- ctr-key: K3 --> secret three", "parent": 1, "blocked_by": []},
        ],
    }


class GraphPaginationEvidenceTests(unittest.TestCase):
    def test_omitted_optional_page_metadata_preserves_clean_capture(self):
        self.assertEqual(compare_issue_graph(_manifest(), _capture())["status"], "verified")

    def test_conflicting_has_next_spellings_are_rejected_at_every_scope(self):
        mutations = (
            lambda capture: capture.update(page_info={"hasNextPage": True, "has_next_page": False}),
            lambda capture: capture["issues"][1].update(
                parent_page_info={"hasNextPage": True, "has_next_page": False}
            ),
            lambda capture: capture["issues"][1].update(
                blocked_by_page_info={"hasNextPage": True, "has_next_page": False}
            ),
        )
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                capture = _capture()
                mutate(capture)
                with self.assertRaisesRegex(ValueError, "contradictory"):
                    compare_issue_graph(_manifest(), capture)

    def test_nonboolean_markers_are_rejected_at_every_scope(self):
        mutations = (
            lambda capture: capture.update(pagination={"hasNextPage": 1}),
            lambda capture: capture["issues"][1].update(parent_page_info={"has_next_page": "false"}),
            lambda capture: capture["issues"][1].update(blocked_by_page_info={"hasNextPage": None}),
        )
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                capture = _capture()
                mutate(capture)
                with self.assertRaisesRegex(ValueError, "must be booleans"):
                    compare_issue_graph(_manifest(), capture)

    def test_invalid_page_containers_are_rejected_at_every_scope(self):
        mutations = (
            lambda capture: capture.update(page_info=[]),
            lambda capture: capture["issues"][1].update(parent_page_info=None),
            lambda capture: capture["issues"][1].update(blocked_by_page_info="page"),
        )
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                capture = _capture()
                mutate(capture)
                with self.assertRaisesRegex(ValueError, "must be an object"):
                    compare_issue_graph(_manifest(), capture)

    def test_unfinished_parent_and_blocked_by_reads_are_independent(self):
        capture = _capture()
        capture["issues"][1]["parent_page_info"] = {"has_next_page": True}
        capture["issues"][1]["blocked_by_page_info"] = {"hasNextPage": False}
        capture["issues"][2]["parent"] = None
        result = compare_issue_graph(_manifest(), capture)

        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["hierarchy"]["missing"], [{"child": "K3", "parent": "K1"}])
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertEqual(
            result["incomplete_reads"],
            [{"scope": "parent", "reason": "incomplete_read", "issue": 2, "key": "K2"}],
        )

    def test_inventory_page_evidence_and_reordered_capture_are_deterministic(self):
        capture = _capture()
        capture["pagination"] = {"hasNextPage": True}
        reversed_capture = copy.deepcopy(capture)
        reversed_capture["issues"].reverse()

        result = compare_issue_graph(_manifest(), capture)
        self.assertEqual(result, compare_issue_graph(_manifest(), reversed_capture))
        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["hierarchy"]["missing"], [])
        self.assertEqual(result["dependencies"]["missing"], [])

    def test_cli_diagnostics_are_deterministic_and_do_not_include_bodies(self):
        manifest = _manifest()
        capture = _capture()
        capture["issues"][1]["blocked_by_page_info"] = {"has_next_page": True}
        reordered = copy.deepcopy(capture)
        reordered["issues"].reverse()
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = Path(directory) / "manifest.json"
            outputs = []
            for index, value in enumerate((capture, reordered)):
                capture_path = Path(directory) / f"capture-{index}.json"
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                capture_path.write_text(json.dumps(value), encoding="utf-8")
                proc = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "scripts/reconciler_graph_drift.py"), str(manifest_path), str(capture_path)],
                    text=True,
                    capture_output=True,
                    check=False,
                )
                self.assertEqual(proc.returncode, 1, proc.stderr)
                outputs.append(proc.stdout)
            self.assertEqual(outputs[0], outputs[1])
            self.assertNotIn("secret one", outputs[0])
            self.assertNotIn("secret two", outputs[0])
            self.assertIn('"scope": "blocked_by"', outputs[0])


if __name__ == "__main__":
    unittest.main()
