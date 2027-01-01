import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_mirror_readback import MirrorReadbackPorts, reconcile_dependent  # noqa: E402


class RecordingStore:
    def __init__(self, issue, fields):
        self.issue = copy.deepcopy(issue)
        self.fields = copy.deepcopy(fields)
        self.writes = []
        self.readbacks = []

    def write(self, op):
        self.writes.append(copy.deepcopy(op))
        if op["kind"] == "labels":
            self.issue["labels"] = copy.deepcopy(op["labels"])
        else:
            self.fields[op["field"]] = op["to"]

    def readback(self, op):
        self.readbacks.append(copy.deepcopy(op))
        return {
            "complete": True,
            "labels": copy.deepcopy(self.issue["labels"]),
            "fields": copy.deepcopy(self.fields),
        }


class MirrorBindingInventoryTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((ROOT / "planning/manifest.json").read_text())
        blocked = [i for i in self.manifest["items"] if i.get("blocked_by")]
        self.item = blocked[0]
        self.sibling_item = next(
            i for i in self.manifest["items"] if i["key"] != self.item["key"]
        )
        self.key = self.item["key"]
        self.sibling_key = self.sibling_item["key"]
        self.project = {
            "org": self.manifest["defaults"]["org"],
            "number": 8,
            "node_id": "PVT_8",
            "title": self.manifest["defaults"]["project_title"],
        }
        self.issue = {
            "complete": True,
            "project_complete": True,
            "observed_at": 990,
            "project_observed_at": 990,
            "org": self.project["org"],
            "repo": self.manifest["defaults"]["repo"],
            "number": 700,
            "project_item_id": "PVTI_1",
            "labels": ["type:docs", "triage:human", "status:backlog"],
        }
        self.sibling_issue = {
            "org": self.project["org"],
            "repo": self.manifest["defaults"]["repo"],
            "number": 701,
            "project_item_id": "PVTI_2",
            "labels": ["type:docs", "status:backlog"],
        }
        self.fields = {
            "Status": "Backlog",
            "Readiness": "Blocked",
            "Readiness Note": "Blocked by {old}",
        }

    def run_reconcile(self, store, *, observed_issues=None, issue=None, fields=None):
        obs = self.issue if issue is None else issue
        item_fields = store.fields if fields is None else fields
        return reconcile_dependent(
            self.manifest,
            self.item,
            {self.item["blocked_by"][0]: "closed"},
            {"M0"},
            {"M0": "M0"},
            obs,
            {"id": self.project["node_id"]},
            {"fields": item_fields},
            self.project,
            MirrorReadbackPorts(store.write, store.readback),
            now=1000,
            max_age_seconds=30,
            observed_issues=observed_issues,
        )

    def test_unique_target_with_valid_sibling_produces_ordered_readbacks(self):
        inventory = {
            self.key: copy.deepcopy(self.issue),
            self.sibling_key: copy.deepcopy(self.sibling_issue),
        }
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=inventory)
        self.assertEqual(result["status"], "verified")
        self.assertTrue(result["receipt"]["verified"])
        changes = result["receipt"]["changes"]
        self.assertEqual(
            [change["field"] for change in changes],
            ["labels", "Status", "Readiness", "Readiness Note"],
        )
        self.assertEqual(
            [op.get("field") or op["kind"] for op in store.readbacks],
            ["labels", "Status", "Readiness", "Readiness Note"],
        )
        self.assertEqual(store.fields["Status"], "Ready")
        self.assertEqual(store.fields["Readiness"], "Ready")
        self.assertEqual(store.fields["Readiness Note"], "")

    def test_duplicate_issue_number_is_denied_with_bounded_audit_and_no_writes(self):
        duplicate = dict(self.sibling_issue, number=self.issue["number"])
        inventory = {
            self.key: copy.deepcopy(self.issue),
            self.sibling_key: duplicate,
        }
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=inventory)
        self.assertEqual(result["status"], "denied")
        self.assertEqual(result["reason"], "ambiguous_issue_binding")
        self.assertIsNone(result["receipt"])
        self.assertEqual(store.writes, [])
        self.assertEqual(store.readbacks, [])
        audit = result["audit"]
        self.assertFalse(audit["allowed"])
        self.assertEqual(audit["reason_code"], "ambiguous_issue_binding")
        self.assertEqual(audit["affected"]["key"], self.key)
        self.assertEqual(audit["affected"]["issue"], self.issue["number"])
        self.assertLessEqual(len(audit["reason"]), 200)

    def test_duplicate_project_item_id_prevents_earlier_label_write(self):
        duplicate = dict(self.sibling_issue, project_item_id=self.issue["project_item_id"])
        inventory = {
            self.key: copy.deepcopy(self.issue),
            self.sibling_key: duplicate,
        }
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=inventory)
        self.assertEqual(result["status"], "denied")
        self.assertEqual(result["reason"], "ambiguous_project_target")
        self.assertIsNone(result["receipt"])
        # The labels op would pass alone; refusal on the later field op must block it too.
        self.assertEqual(store.writes, [])
        self.assertEqual(store.readbacks, [])
        audit = result["audit"]
        self.assertFalse(audit["allowed"])
        self.assertEqual(audit["reason_code"], "ambiguous_project_target")
        self.assertEqual(audit["affected"]["kind"], "field")
        self.assertEqual(audit["affected"]["project_item_id"], self.issue["project_item_id"])
        self.assertLessEqual(len(audit["reason"]), 200)

    def test_missing_selected_entry_is_denied_without_writes(self):
        inventory = {
            self.sibling_key: copy.deepcopy(self.sibling_issue),
        }
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=inventory)
        self.assertEqual(result["status"], "denied")
        self.assertEqual(result["reason"], "unbound_issue")
        self.assertIsNone(result["receipt"])
        self.assertEqual(store.writes, [])
        audit = result["audit"]
        self.assertFalse(audit["allowed"])
        self.assertEqual(audit["reason_code"], "unbound_issue")
        self.assertEqual(audit["affected"]["key"], self.key)

    def test_mismatched_selected_entry_fields_are_denied_without_writes(self):
        cases = [
            ("org", "other-org"),
            ("repo", "other-repo"),
            ("number", 999),
            ("project_item_id", "PVTI_other"),
            ("node_id", "I_other"),
        ]
        for field, wrong_value in cases:
            with self.subTest(field=field):
                entry = copy.deepcopy(self.issue)
                entry[field] = wrong_value
                inventory = {
                    self.key: entry,
                    self.sibling_key: copy.deepcopy(self.sibling_issue),
                }
                store = RecordingStore(self.issue, self.fields)
                result = self.run_reconcile(store, observed_issues=inventory)
                self.assertEqual(result["status"], "denied")
                self.assertEqual(result["reason"], "binding_inventory_mismatch")
                self.assertIsNone(result["receipt"])
                self.assertEqual(store.writes, [])
                self.assertFalse(result["audit"]["allowed"])
                self.assertEqual(result["audit"]["reason_code"], "binding_inventory_mismatch")

    def test_mismatched_selected_entry_bool_number_is_denied(self):
        issue = dict(self.issue, number=1)
        entry = dict(issue, number=True)
        inventory = {
            self.key: entry,
            self.sibling_key: copy.deepcopy(self.sibling_issue),
        }
        store = RecordingStore(issue, self.fields)
        result = self.run_reconcile(store, observed_issues=inventory, issue=issue)
        self.assertEqual(result["status"], "denied")
        self.assertEqual(result["reason"], "binding_inventory_mismatch")
        self.assertEqual(store.writes, [])

    def test_non_mapping_inventory_is_denied_without_writes(self):
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=[self.issue])
        self.assertEqual(result["status"], "denied")
        self.assertEqual(result["reason"], "invalid_binding_inventory")
        self.assertIsNone(result["receipt"])
        self.assertEqual(store.writes, [])
        self.assertFalse(result["audit"]["allowed"])

    def test_omitted_inventory_preserves_existing_single_issue_path(self):
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=None)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(
            [change["field"] for change in result["receipt"]["changes"]],
            ["labels", "Status", "Readiness", "Readiness Note"],
        )

    def test_audit_record_bounds_control_chars_and_long_values(self):
        noisy_org = "bad\x00org\n" + ("x" * 300)
        entry = dict(self.issue, org=noisy_org)
        inventory = {self.key: entry}
        store = RecordingStore(self.issue, self.fields)
        result = self.run_reconcile(store, observed_issues=inventory)
        self.assertEqual(result["status"], "denied")
        self.assertIsNone(result["receipt"])
        audit = result["audit"]
        self.assertLessEqual(len(audit["reason"]), 200)
        self.assertNotIn("\x00", audit["reason"])
        self.assertNotIn("\n", audit["reason"])


if __name__ == "__main__":
    unittest.main()
