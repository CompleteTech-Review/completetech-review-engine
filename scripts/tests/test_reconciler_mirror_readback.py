import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_mirror_readback import MirrorReadbackPorts, reconcile_dependent  # noqa: E402


class Store:
    def __init__(self, issue, fields, *, lose_ack=False, bad_readback=False, fail_readback_at=None):
        self.issue = copy.deepcopy(issue)
        self.fields = copy.deepcopy(fields)
        self.writes = []
        self.lose_ack = lose_ack
        self.bad_readback = bad_readback
        self.fail_readback_at = fail_readback_at
        self.readbacks = 0

    def write(self, op):
        self.writes.append(copy.deepcopy(op))
        if op["kind"] == "labels":
            self.issue["labels"] = copy.deepcopy(op["labels"])
        else:
            self.fields[op["field"]] = op["to"]
        if self.lose_ack:
            raise RuntimeError("ack lost")

    def readback(self, op):
        self.readbacks += 1
        result = {"complete": True, "labels": copy.deepcopy(self.issue["labels"]), "fields": copy.deepcopy(self.fields)}
        if self.bad_readback or self.readbacks == self.fail_readback_at:
            result["complete"] = False
        return result


class MirrorReadbackTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((ROOT / "planning/manifest.json").read_text())
        self.item = next(i for i in self.manifest["items"] if i.get("blocked_by"))
        self.key = self.item["key"]
        self.project = {"org": self.manifest["defaults"]["org"], "number": 8, "node_id": "PVT_8", "title": self.manifest["defaults"]["project_title"]}
        self.issue = {"complete": True, "project_complete": True, "observed_at": 990, "project_observed_at": 990, "org": self.project["org"], "repo": self.manifest["defaults"]["repo"], "number": 700, "project_item_id": "PVTI_1", "labels": ["type:docs", "triage:human", "status:backlog"]}
        self.fields = {"Status": "Backlog", "Readiness": "Blocked", "Readiness Note": "Blocked by {old}"}
        self.args = (self.manifest, self.item, {self.item["blocked_by"][0]: "closed"}, {"M0"}, {"M0": "M0"}, self.issue, {"id": "PVT_8"}, {"fields": self.fields}, self.project)

    def run_reconcile(self, store, issue=None, project=None):
        args = list(self.args)
        args[5] = self.issue if issue is None else issue
        args[6] = {"id": self.project["node_id"]} if project is None else {"id": project["node_id"]}
        args[7] = {"fields": store.fields}
        args[8] = self.project
        return reconcile_dependent(*args, MirrorReadbackPorts(store.write, store.readback), now=1000, max_age_seconds=30)

    def test_last_blocker_closing_recomputes_and_reads_back(self):
        store = Store(self.issue, self.fields)
        result = self.run_reconcile(store)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(store.fields["Readiness"], "Ready")
        self.assertEqual(store.fields["Readiness Note"], "")
        self.assertEqual(store.fields["Status"], "Ready")
        self.assertTrue(result["receipt"]["verified"])
        changes = result["receipt"]["changes"]
        self.assertEqual([change["field"] for change in changes], ["labels", "Status", "Readiness", "Readiness Note"])
        self.assertEqual(changes[0]["target"], {"key": self.key, "org": self.issue["org"], "repo": self.issue["repo"], "issue": 700})
        self.assertEqual(changes[1]["target"]["project_item_id"], "PVTI_1")
        self.assertEqual([change["result"] for change in changes[1:]], ["Ready", "Ready", ""])
        self.assertEqual(result["receipt"]["field"], "Readiness Note")
        self.assertEqual(result["receipt"]["result"], "")

    def test_remaining_blocker_stays_blocked(self):
        states = {self.item["blocked_by"][0]: "closed", "CTR-OTHER": "open"}
        item = dict(self.item, blocked_by=[*self.item["blocked_by"], "CTR-OTHER"])
        args = list(self.args); args[1] = item; args[2] = states
        store = Store(self.issue, self.fields)
        result = reconcile_dependent(*args, MirrorReadbackPorts(store.write, store.readback), now=1000, max_age_seconds=30)
        self.assertEqual(store.fields["Readiness"], "Blocked")
        self.assertEqual(result["status"], "verified")

    def test_human_status_is_preserved(self):
        fields = dict(self.fields, Status="In progress")
        store = Store(self.issue, fields)
        self.run_reconcile(store)
        self.assertEqual(store.fields["Status"], "In progress")
        self.assertFalse(any(w.get("field") == "Status" for w in store.writes))
        label_writes = [w for w in store.writes if w["kind"] == "labels"]
        self.assertTrue(label_writes)
        self.assertIn("status:in-progress", label_writes[-1]["labels"])
        self.assertNotIn("status:ready", label_writes[-1]["labels"])

    def test_unrecognized_human_status_stops_before_any_write(self):
        fields = dict(self.fields, Status="Waiting on legal")
        store = Store(self.issue, fields)
        result = self.run_reconcile(store)
        self.assertEqual(result["status"], "unresolved")
        self.assertEqual(result["reason"], "unrecognized_human_status")
        self.assertIsNone(result["receipt"])
        self.assertEqual(store.fields["Status"], "Waiting on legal")
        self.assertEqual(store.writes, [])
        self.assertFalse(any("status:ready" in write.get("labels", []) for write in store.writes))

    def test_empty_status_is_written_with_matching_mirror_label(self):
        for empty_status in (None, ""):
            with self.subTest(status=empty_status):
                fields = dict(self.fields, Status=empty_status)
                store = Store(self.issue, fields)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "verified")
                self.assertEqual(store.fields["Status"], "Ready")
                status_writes = [w for w in store.writes if w.get("field") == "Status"]
                self.assertEqual(len(status_writes), 1)
                self.assertEqual(status_writes[0]["to"], "Ready")
                label_writes = [w for w in store.writes if w["kind"] == "labels"]
                self.assertTrue(label_writes)
                self.assertIn("status:ready", label_writes[-1]["labels"])

    def test_unrelated_labels_survive_mirror_update(self):
        store = Store(self.issue, self.fields)
        self.run_reconcile(store)
        self.assertIn("triage:human", store.issue["labels"])

    def test_stale_observation_refuses_without_write(self):
        issue = dict(self.issue, observed_at=900)
        store = Store(issue, self.fields)
        result = self.run_reconcile(store, issue=issue)
        self.assertEqual(result["reason"], "stale_observation")
        self.assertEqual(store.writes, [])

    def test_wrong_project_refuses_without_write(self):
        store = Store(self.issue, self.fields)
        result = self.run_reconcile(store, project={**self.project, "node_id": "PVT_wrong"})
        self.assertEqual(result["status"], "denied")
        self.assertEqual(store.writes, [])

    def test_lost_ack_stops_without_receipt(self):
        store = Store(self.issue, self.fields, lose_ack=True)
        result = self.run_reconcile(store)
        self.assertEqual(result["reason"], "write_acknowledgement_lost")
        self.assertIsNone(result["receipt"])
        self.assertEqual(len(store.writes), 1)

    def test_uncertain_readback_stops_without_receipt(self):
        store = Store(self.issue, self.fields, bad_readback=True)
        result = self.run_reconcile(store)
        self.assertEqual(result["reason"], "readback_uncertain")
        self.assertIsNone(result["receipt"])

    def test_failure_mid_sequence_has_no_verified_receipt_and_retry_writes_remaining_differences(self):
        store = Store(self.issue, self.fields, fail_readback_at=2)
        failed = self.run_reconcile(store)
        self.assertEqual(failed["reason"], "readback_uncertain")
        self.assertIsNone(failed["receipt"])
        self.assertEqual([op["kind"] for op in store.writes], ["labels", "field"])

        # Refresh the supplied observation from the partial external result.
        retry_issue = dict(self.issue, labels=copy.deepcopy(store.issue["labels"]))
        retry_args = list(self.args)
        retry_args[5] = retry_issue
        retry_args[7] = {"fields": copy.deepcopy(store.fields)}
        retry = reconcile_dependent(*retry_args, MirrorReadbackPorts(store.write, store.readback), now=1000, max_age_seconds=30)
        self.assertEqual(retry["status"], "verified")
        self.assertEqual([op.get("field") for op in store.writes[2:]], ["Readiness", "Readiness Note"])
        self.assertEqual([change["field"] for change in retry["receipt"]["changes"]], ["Readiness", "Readiness Note"])

    def test_synchronized_retry_has_bounded_receipt_and_no_write(self):
        store = Store(self.issue, self.fields)
        first = self.run_reconcile(store)
        writes = len(store.writes)
        # Retry against the now observed state.
        self.issue["labels"] = copy.deepcopy(store.issue["labels"])
        self.fields.update(store.fields)
        result = self.run_reconcile(store)
        self.assertEqual(first["status"], "verified")
        self.assertEqual(result["status"], "already_aligned")
        self.assertEqual(len(store.writes), writes)
        self.assertTrue(result["receipt"]["verified"])
        self.assertEqual(result["receipt"]["changes"], [])


if __name__ == "__main__":
    unittest.main()
