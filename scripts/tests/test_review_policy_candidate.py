"""Offline proposal tests; no authenticated or network interfaces are invoked."""

from __future__ import annotations

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import review_policy_candidate as policy  # noqa: E402


class ReviewPolicyCandidateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.source = policy.SOURCE.read_bytes()
        self.baseline = json.loads(self.source)

    @staticmethod
    def rule(data: dict, kind: str) -> dict:
        return next(rule for rule in data["rules"] if rule["type"] == kind)

    def test_exact_four_field_delta_preserves_baseline_and_other_protections(self) -> None:
        baseline = copy.deepcopy(self.baseline)
        actual = json.loads(policy.generate(self.source))
        expected = copy.deepcopy(baseline)
        self.rule(expected, "pull_request")["parameters"].update({
            "required_approving_review_count": 1,
            "require_code_owner_review": True,
            "require_last_push_approval": True,
            "required_review_thread_resolution": True,
        })
        self.assertEqual(actual, expected)
        self.assertEqual(self.baseline, baseline)
        self.assertEqual(policy.SOURCE.read_bytes(), self.source)
        self.assertEqual(actual["bypass_actors"], [])
        self.assertIn({"type": "required_linear_history"}, actual["rules"])
        checks = self.rule(actual, "required_status_checks")["parameters"]
        self.assertIs(checks["strict_required_status_checks_policy"], True)
        self.assertEqual([check["context"] for check in checks["required_status_checks"]], [
            "Lint, typecheck, test, build", "Analyze TypeScript (typescript)",
            "Workflow lint", "Database migrations",
        ])
        self.assertIs(self.rule(actual, "pull_request")["parameters"]["dismiss_stale_reviews_on_push"], True)

    def test_deterministic_committed_candidate(self) -> None:
        generated = policy.generate(self.source)
        self.assertEqual(generated, policy.generate(self.source))
        self.assertEqual(generated, policy.CANDIDATE.read_bytes())
        policy.check(self.source, generated)

    def test_unsafe_or_unexpected_sources_fail_closed(self) -> None:
        mutations = [
            lambda d: d.update(enforcement="disabled"),
            lambda d: d.update(target="tag"),
            lambda d: d.pop("bypass_actors"),
            lambda d: d.update(bypass_actors=[{"actor_type": "Integration", "actor_id": 1}]),
            lambda d: d["conditions"]["ref_name"].update(exclude=["refs/heads/main"]),
            lambda d: d["rules"].remove(self.rule(d, "required_linear_history")),
            lambda d: d["rules"].append(copy.deepcopy(self.rule(d, "pull_request"))),
            lambda d: d["rules"].append(copy.deepcopy(self.rule(d, "required_status_checks"))),
            lambda d: d["rules"].append({"type": "creation"}),
            lambda d: d["rules"].append(None),
            lambda d: self.rule(d, "pull_request").update(parameters=None),
            lambda d: self.rule(d, "pull_request")["parameters"].update(dismiss_stale_reviews_on_push=False),
            lambda d: self.rule(d, "pull_request")["parameters"].update(required_approving_review_count=False),
            lambda d: self.rule(d, "pull_request")["parameters"].update(required_approving_review_count=2),
            lambda d: self.rule(d, "required_status_checks")["parameters"].update(strict_required_status_checks_policy=False),
            lambda d: self.rule(d, "required_status_checks")["parameters"].update(required_status_checks=[]),
            lambda d: self.rule(d, "required_status_checks")["parameters"]["required_status_checks"].append({"context": "Workflow lint"}),
            lambda d: self.rule(d, "required_status_checks")["parameters"]["required_status_checks"][0].update(context="Renamed"),
            lambda d: self.rule(d, "required_status_checks")["parameters"]["required_status_checks"][0].update(integration_id=7),
            lambda d: self.rule(d, "pull_request")["parameters"].update(allowed_merge_methods=["squash"]),
        ]
        for mutation in mutations:
            data = copy.deepcopy(self.baseline)
            mutation(data)
            with self.subTest(source=data):
                with self.assertRaises(policy.PolicyError):
                    policy.generate(json.dumps(data).encode())

    def test_source_pin_rejects_otherwise_safe_unreviewed_change(self) -> None:
        with self.assertRaisesRegex(policy.PolicyError, "pinned committed evidence"):
            policy.generate(self.source + b"\n")

    def test_candidate_rejects_extra_missing_or_weakened_values_and_type_confusion(self) -> None:
        candidate = json.loads(policy.generate(self.source))
        mutations = [
            lambda d: d.update(bypass_actors=[{"actor_id": 1}]),
            lambda d: d.update(extra="unreviewed"),
            lambda d: d["rules"].remove(self.rule(d, "deletion")),
            lambda d: self.rule(d, "pull_request")["parameters"].update(required_approving_review_count=True),
            lambda d: self.rule(d, "pull_request")["parameters"].update(require_code_owner_review=False),
            lambda d: self.rule(d, "pull_request")["parameters"].pop("require_last_push_approval"),
            lambda d: self.rule(d, "pull_request")["parameters"].update(required_review_thread_resolution=False),
            lambda d: self.rule(d, "required_status_checks")["parameters"].update(strict_required_status_checks_policy=False),
        ]
        for mutation in mutations:
            data = copy.deepcopy(candidate)
            mutation(data)
            with self.subTest(candidate=data), self.assertRaisesRegex(policy.PolicyError, "unexpected differences"):
                policy.check(self.source, json.dumps(data).encode())

    def test_candidate_format_only_change_is_rejected_separately(self) -> None:
        with self.assertRaisesRegex(policy.PolicyError, "formatting differs"):
            policy.check(self.source, policy.generate(self.source) + b"\n")

    def test_cli_generation_matches_candidate_and_missing_source_fails_cleanly(self) -> None:
        command = [sys.executable, str(policy.ROOT / "scripts/review_policy_candidate.py"), "generate"]
        result = subprocess.run(command, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, policy.CANDIDATE.read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(command + ["--source", str(Path(directory) / "absent")],
                                    capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")
            self.assertIn(b"FAIL:", result.stderr)
            self.assertNotIn(b"Traceback", result.stderr)

    def test_malformed_and_duplicate_json_fails(self) -> None:
        for raw in (b"{", b"[]", b'{"rules": [], "rules": []}', b'{"rules": NaN}', b"\xff"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                policy.generate(raw)
            with self.subTest(candidate=raw), self.assertRaises(ValueError):
                policy.check(self.source, raw)

    def test_cli_checks_without_mutating_either_input_and_reports_failure(self) -> None:
        script = policy.ROOT / "scripts/review_policy_candidate.py"
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "source.json"
            candidate = Path(tmp) / "candidate.json"
            source.write_bytes(self.source)
            candidate.write_bytes(policy.generate(self.source))
            command = [sys.executable, str(script), "check", "--source", str(source), "--candidate", str(candidate)]
            result = subprocess.run(command, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("live enforcement is unverified", result.stdout)
            self.assertEqual(source.read_bytes(), self.source)
            self.assertEqual(candidate.read_bytes(), policy.generate(self.source))
            candidate.write_text("{}", encoding="utf-8")
            result = subprocess.run(command, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(candidate.read_text(), "{}")
            self.assertEqual(source.read_bytes(), self.source)


if __name__ == "__main__":
    unittest.main()
