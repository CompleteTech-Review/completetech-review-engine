"""Tests for the planning manifest validator."""

from __future__ import annotations

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from ctr_plan import load_manifest, validate_manifest  # noqa: E402

DATA = load_manifest(ROOT / "planning" / "manifest.yaml")


def fresh() -> dict:
    return copy.deepcopy(DATA)


def joined(errors: list[str]) -> str:
    return "\n".join(errors)


class RepositoryManifestTests(unittest.TestCase):
    def test_repository_manifest_is_valid(self) -> None:
        self.assertEqual(validate_manifest(fresh()), [])

    def test_json_mirror_is_valid(self) -> None:
        mirror = load_manifest(ROOT / "planning" / "manifest.json")
        self.assertEqual(validate_manifest(mirror), [])


class ReferenceTests(unittest.TestCase):
    def test_duplicate_item_key_fails(self) -> None:
        data = fresh()
        data["items"].append(copy.deepcopy(data["items"][1]))
        self.assertIn("duplicate item key", joined(validate_manifest(data)))

    def test_unknown_parent_fails(self) -> None:
        data = fresh()
        task = next(item for item in data["items"] if item["level"] == "Task")
        task["parent"] = "CTR-NOPE"
        self.assertIn("unknown parent", joined(validate_manifest(data)))

    def test_unknown_label_fails(self) -> None:
        data = fresh()
        data["items"][1]["labels"].append("area:nope")
        self.assertIn("unknown label", joined(validate_manifest(data)))

    def test_unknown_blocked_by_fails(self) -> None:
        data = fresh()
        data["items"][1]["blocked_by"].append("CTR-NOPE")
        self.assertIn("unknown blocked_by", joined(validate_manifest(data)))

    def test_unknown_milestone_fails(self) -> None:
        data = fresh()
        task = next(item for item in data["items"] if item["level"] == "Task")
        task["milestone"] = "M99"
        self.assertIn("unknown milestone", joined(validate_manifest(data)))

    def test_unknown_field_fails(self) -> None:
        data = fresh()
        data["items"][1]["fields"]["NoSuchField"] = "x"
        self.assertIn("unknown field", joined(validate_manifest(data)))

    def test_unknown_single_select_value_fails(self) -> None:
        data = fresh()
        data["items"][1]["fields"]["Status"] = "Sideways"
        self.assertIn("unknown value", joined(validate_manifest(data)))

    def test_unknown_trace_fails(self) -> None:
        data = fresh()
        data["items"][1]["traces"] = ["CTR-NOPE"]
        self.assertIn("is not a requirement id", joined(validate_manifest(data)))

    def test_unknown_gate_item_fails(self) -> None:
        data = fresh()
        data["gates"]["M0"] = "CTR-NOPE"
        self.assertIn("references unknown item", joined(validate_manifest(data)))

    def test_unknown_coverage_item_fails(self) -> None:
        data = fresh()
        data["coverage"]["CTR-REQ-001"].append("CTR-NOPE")
        self.assertIn("references unknown item", joined(validate_manifest(data)))

    def test_missing_requirement_coverage_fails(self) -> None:
        data = fresh()
        del data["coverage"]["CTR-OPS-006"]
        self.assertIn("has no coverage entry", joined(validate_manifest(data)))

    def test_unknown_view_field_fails(self) -> None:
        data = fresh()
        data["taxonomy"]["views"][0]["visible_fields"].append("NoSuchField")
        self.assertIn("unknown field", joined(validate_manifest(data)))

    def test_stats_drift_fails(self) -> None:
        data = fresh()
        data["stats"]["items"] += 1
        self.assertIn("stats.items", joined(validate_manifest(data)))

    def test_malformed_item_is_reported_without_a_traceback(self) -> None:
        data = fresh()
        del data["items"][1]["level"]
        data["items"][2]["blocked_by"] = 5
        data["items"][3]["fields"] = "not-a-mapping"
        errors = validate_manifest(data)
        text = joined(errors)
        self.assertIn("unknown level", text)
        self.assertIn("blocked_by must be a list", text)
        self.assertIn("fields must be a mapping", text)

    def test_missing_taxonomy_labels_is_reported_without_a_traceback(self) -> None:
        data = fresh()
        del data["taxonomy"]["labels"]
        errors = validate_manifest(data)
        self.assertIn("taxonomy.labels must be a list", joined(errors))

    def test_non_mapping_stats_is_reported_without_a_traceback(self) -> None:
        data = fresh()
        data["stats"] = "not-a-mapping"
        errors = validate_manifest(data)
        self.assertIn("stats must be a mapping", joined(errors))

    def test_non_mapping_item_is_reported_without_a_traceback(self) -> None:
        data = fresh()
        data["items"][1] = "not-a-mapping"
        errors = validate_manifest(data)
        self.assertIn("items[1] must be a mapping", joined(errors))

    def test_non_mapping_coverage_does_not_cascade(self) -> None:
        data = fresh()
        data["coverage"] = []
        errors = validate_manifest(data)
        text = joined(errors)
        self.assertIn("coverage must be a mapping", text)
        self.assertNotIn("has no coverage entry", text)

    def test_unhashable_values_are_reported_without_a_traceback(self) -> None:
        data = fresh()
        data["items"][1]["labels"] = ["type:epic", {"bad": 1}]
        data["items"][1]["blocked_by"] = [["not-a-key"]]
        data["items"][1]["traces"] = [{"not": "an id"}]
        data["items"][1]["fields"]["Status"] = {"bad": 1}
        data["taxonomy"]["views"][0]["visible_fields"].append({"bad": 1})
        errors = validate_manifest(data)
        text = joined(errors)
        self.assertIn("unknown label", text)
        self.assertIn("unknown blocked_by reference", text)
        self.assertIn("is not a requirement id", text)
        self.assertIn("has unknown value", text)
        self.assertIn("exposes unknown field", text)


class CycleTests(unittest.TestCase):
    def test_parent_cycle_fails(self) -> None:
        data = fresh()
        by_key = {item["key"]: item for item in data["items"]}
        feature = next(item for item in data["items"] if item["level"] == "Feature")
        epic = by_key[feature["parent"]]
        epic["parent"] = feature["key"]
        feature["parent"] = epic["key"]
        self.assertIn("cycle", joined(validate_manifest(data)).lower())

    def test_blocked_by_cycle_fails(self) -> None:
        data = fresh()
        tasks = [item for item in data["items"] if item["level"] == "Task"][:2]
        tasks[0]["blocked_by"] = [tasks[1]["key"]]
        tasks[1]["blocked_by"] = [tasks[0]["key"]]
        self.assertIn("blocked_by graph contains a cycle", joined(validate_manifest(data)))


class CommandLineTests(unittest.TestCase):
    def test_cli_returns_nonzero_for_a_cycle(self) -> None:
        data = fresh()
        by_key = {item["key"]: item for item in data["items"]}
        feature = next(item for item in data["items"] if item["level"] == "Feature")
        epic = by_key[feature["parent"]]
        epic["parent"] = feature["key"]
        feature["parent"] = epic["key"]

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "ctr_plan.py"),
                    "validate",
                    "--manifest",
                    str(path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("cycle", result.stderr.lower())

    def test_cli_returns_zero_for_the_repository_manifest(self) -> None:
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "ctr_plan.py"), "validate"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("OK: manifest v1", result.stdout)


if __name__ == "__main__":
    unittest.main()
