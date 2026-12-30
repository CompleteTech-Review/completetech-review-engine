import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_mirror_readback import MirrorReadbackPorts, reconcile_dependent  # noqa: E402


class Store:
    def __init__(
        self,
        issue,
        fields,
        *,
        project=None,
        lose_ack=False,
        bad_readback=False,
        fail_readback_at=None,
        readback_override=None,
    ):
        self.issue = copy.deepcopy(issue)
        self.fields = copy.deepcopy(fields)
        self.project = copy.deepcopy(project) if project is not None else {
            "org": self.issue["org"],
            "number": 8,
            "node_id": "PVT_8",
        }
        self.writes = []
        self.lose_ack = lose_ack
        self.bad_readback = bad_readback
        self.fail_readback_at = fail_readback_at
        self.readback_override = readback_override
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
        if op["kind"] == "labels":
            result = {
                "complete": True,
                "org": self.issue["org"],
                "repo": self.issue["repo"],
                "issue": self.issue["number"],
                "labels": copy.deepcopy(self.issue["labels"]),
            }
        else:
            result = {
                "complete": True,
                "org": self.issue["org"],
                "repo": self.issue["repo"],
                "issue": self.issue["number"],
                "project_id": self.project["node_id"],
                "project_number": self.project["number"],
                "project_item_id": self.issue["project_item_id"],
                "fields": copy.deepcopy(self.fields),
            }
        if self.bad_readback or self.readbacks == self.fail_readback_at:
            result["complete"] = False
        if self.readback_override is not None:
            result = self.readback_override(self.readbacks, op, result)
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

    def test_label_readback_missing_identity_stops_without_receipt(self):
        for missing_key in ("org", "repo", "issue"):
            with self.subTest(missing=missing_key):
                def drop_key(_n, op, result, key=missing_key):
                    if op["kind"] == "labels":
                        result.pop(key, None)
                    return result

                store = Store(self.issue, self.fields, readback_override=drop_key)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_uncertain")
                self.assertIsNone(result["receipt"])
                self.assertEqual([w["kind"] for w in store.writes], ["labels"])

    def test_label_readback_wrong_target_with_matching_labels_stops_without_receipt(self):
        mismatches = [
            ("org", "other-org"),
            ("repo", "other-repo"),
            ("issue", 701),
            ("number", 701),
            ("key", "CTR-OTHER"),
        ]
        for field, bad_value in mismatches:
            with self.subTest(field=field):
                def swap_target(_n, op, result, k=field, v=bad_value):
                    if op["kind"] == "labels":
                        result[k] = v
                    return result

                store = Store(self.issue, self.fields, readback_override=swap_target)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_target_mismatch")
                self.assertIsNone(result["receipt"])
                self.assertEqual([w["kind"] for w in store.writes], ["labels"])

    def test_label_readback_rejects_boolean_issue_id(self):
        def bool_issue(_n, op, result):
            if op["kind"] == "labels":
                result["issue"] = True
            return result

        store = Store(self.issue, self.fields, readback_override=bool_issue)
        result = self.run_reconcile(store)
        self.assertEqual(result["status"], "unresolved")
        self.assertEqual(result["reason"], "readback_uncertain")
        self.assertIsNone(result["receipt"])
        self.assertEqual([w["kind"] for w in store.writes], ["labels"])

    def test_label_readback_rejects_malformed_labels(self):
        bad_label_payloads = [
            "status:ready",
            {"status:ready": True},
            ["status:ready", 123],
            ["status:ready", ""],
            ["status:ready", "   "],
            ["status:ready", "status:ready"],
            None,
        ]
        for payload in bad_label_payloads:
            with self.subTest(labels=payload):
                def corrupt_labels(_n, op, result, value=payload):
                    if op["kind"] == "labels":
                        result["labels"] = value
                    return result

                store = Store(self.issue, self.fields, readback_override=corrupt_labels)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_uncertain")
                self.assertIsNone(result["receipt"])
                self.assertEqual([w["kind"] for w in store.writes], ["labels"])

    def test_field_readback_missing_project_or_item_identity_stops_without_receipt(self):
        for missing_key in ("project_id", "project_number", "project_item_id"):
            with self.subTest(missing=missing_key):
                def drop_key(_n, op, result, key=missing_key):
                    if op["kind"] == "field":
                        result.pop(key, None)
                    return result

                store = Store(self.issue, self.fields, readback_override=drop_key)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_uncertain")
                self.assertIsNone(result["receipt"])
                # Labels succeeded; Status was first field op and stopped further writes.
                self.assertEqual([w["kind"] for w in store.writes], ["labels", "field"])
                self.assertEqual(store.writes[-1]["field"], "Status")

    def test_field_readback_wrong_project_or_item_with_same_value_stops_without_receipt(self):
        mismatches = [
            ("project_id", "PVT_OTHER"),
            ("project_number", 99),
            ("project_item_id", "PVTI_OTHER"),
            ("issue", 701),
            ("org", "other-org"),
            ("repo", "other-repo"),
            ("key", "CTR-OTHER"),
            ("project_title", "Other Project"),
        ]
        for field, bad_value in mismatches:
            with self.subTest(field=field):
                def swap_target(_n, op, result, k=field, v=bad_value):
                    if op["kind"] == "field":
                        result[k] = v
                    return result

                store = Store(self.issue, self.fields, readback_override=swap_target)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_target_mismatch")
                self.assertIsNone(result["receipt"])
                self.assertEqual([w["kind"] for w in store.writes], ["labels", "field"])

    def test_field_readback_rejects_missing_or_non_string_value(self):
        cases = [
            None,
            [],
            {},
            {"Status": 123},
            {"Status": True},
        ]
        for fields_payload in cases:
            with self.subTest(fields=fields_payload):
                def bad_fields(_n, op, result, value=fields_payload):
                    if op["kind"] == "field":
                        result["fields"] = value
                    return result

                store = Store(self.issue, self.fields, readback_override=bad_fields)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_uncertain")
                self.assertIsNone(result["receipt"])
                self.assertEqual([w["kind"] for w in store.writes], ["labels", "field"])

    def test_ambiguous_readback_stops_subsequent_writes_without_receipt(self):
        ambiguous_cases = [
            {"ambiguous": True},
            {"items": [{"project_item_id": "PVTI_1"}, {"project_item_id": "PVTI_2"}]},
            {"issues": [{"issue": 700}, {"issue": 701}]},
            {"results": []},
            {"matches": [1, 2]},
            {"target": "PVTI_1"},
        ]
        for extra in ambiguous_cases:
            with self.subTest(extra=extra):
                def make_ambiguous(_n, op, result, patch=extra):
                    if op["kind"] == "labels":
                        result.update(patch)
                    return result

                store = Store(self.issue, self.fields, readback_override=make_ambiguous)
                result = self.run_reconcile(store)
                self.assertEqual(result["status"], "unresolved")
                self.assertEqual(result["reason"], "readback_uncertain")
                self.assertIsNone(result["receipt"])
                self.assertEqual([w["kind"] for w in store.writes], ["labels"])

    def test_nested_target_mismatch_stops_without_receipt(self):
        def bad_nested_target(_n, op, result):
            if op["kind"] == "field":
                result["target"] = {"project_item_id": "PVTI_OTHER"}
            return result

        store = Store(self.issue, self.fields, readback_override=bad_nested_target)
        result = self.run_reconcile(store)
        self.assertEqual(result["status"], "unresolved")
        self.assertEqual(result["reason"], "readback_target_mismatch")
        self.assertIsNone(result["receipt"])
        self.assertEqual([w["kind"] for w in store.writes], ["labels", "field"])

    def test_second_confirmation_for_another_item_stops_and_retry_converges_without_repeating_first(self):
        def foreign_second_readback(call_num, op, result):
            if call_num == 2:
                # Same expected value ("Ready"), but observation belongs to another item.
                return {
                    "complete": True,
                    "org": op["org"],
                    "repo": op["repo"],
                    "issue": op["issue"],
                    "project_id": op["project_id"],
                    "project_number": op["project_number"],
                    "project_item_id": "PVTI_OTHER_ITEM",
                    "fields": {"Status": "Ready"},
                }
            return result

        store = Store(self.issue, self.fields, readback_override=foreign_second_readback)
        first = self.run_reconcile(store)
        self.assertEqual(first["status"], "unresolved")
        self.assertEqual(first["reason"], "readback_target_mismatch")
        self.assertIsNone(first["receipt"])
        self.assertEqual([w["kind"] for w in store.writes], ["labels", "field"])
        self.assertEqual(store.writes[1]["field"], "Status")

        # Fresh retry observes the updated labels and Status already applied externally.
        retry_issue = dict(self.issue, labels=copy.deepcopy(store.issue["labels"]))
        retry_args = list(self.args)
        retry_args[5] = retry_issue
        retry_args[7] = {"fields": copy.deepcopy(store.fields)}
        retry = reconcile_dependent(*retry_args, MirrorReadbackPorts(store.write, store.readback), now=1000, max_age_seconds=30)
        self.assertEqual(retry["status"], "verified")
        self.assertTrue(retry["receipt"]["verified"])
        # The first change (labels) and already-applied Status are not repeated.
        self.assertEqual([op.get("field") for op in store.writes[2:]], ["Readiness", "Readiness Note"])
        self.assertEqual([change["field"] for change in retry["receipt"]["changes"]], ["Readiness", "Readiness Note"])

    def test_second_confirmation_for_another_issue_stops_and_retry_converges(self):
        def foreign_second_issue(call_num, _op, result):
            if call_num == 2:
                result["issue"] = 702
            return result

        store = Store(self.issue, self.fields, readback_override=foreign_second_issue)
        first = self.run_reconcile(store)
        self.assertEqual(first["status"], "unresolved")
        self.assertEqual(first["reason"], "readback_target_mismatch")
        self.assertIsNone(first["receipt"])
        self.assertEqual([w["kind"] for w in store.writes], ["labels", "field"])

        retry_issue = dict(self.issue, labels=copy.deepcopy(store.issue["labels"]))
        retry_args = list(self.args)
        retry_args[5] = retry_issue
        retry_args[7] = {"fields": copy.deepcopy(store.fields)}
        retry = reconcile_dependent(*retry_args, MirrorReadbackPorts(store.write, store.readback), now=1000, max_age_seconds=30)
        self.assertEqual(retry["status"], "verified")
        self.assertEqual([op.get("field") for op in store.writes[2:]], ["Readiness", "Readiness Note"])

    def test_receipt_output_stays_bounded(self):
        noisy_fields = dict(self.fields, **{"Readiness Note": "x" * 500})
        store = Store(self.issue, noisy_fields)
        result = self.run_reconcile(store)
        self.assertEqual(result["status"], "verified")
        self.assertLessEqual(len(result["receipt"]["key"]), 160)
        self.assertLessEqual(len(result["receipt"]["result"]), 160)
        self.assertLessEqual(len(result["receipt"]["changes"]), 32)


if __name__ == "__main__":
    unittest.main()
