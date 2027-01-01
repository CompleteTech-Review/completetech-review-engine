import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_dependency_evidence import bind_dependency_evidence  # noqa: E402

REPO = "CompleteTech-Review/completetech-review-engine"
NOW = 1_700_000_100
MAX_AGE = 300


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
            {"key": "CTR-E01-F01-T01", "parent": "CTR-E01", "blocked_by": []},
            {"key": "CTR-E01-F01-T02", "parent": "CTR-E01", "blocked_by": []},
            {
                "key": "CTR-E01-F01-T03",
                "parent": "CTR-E01",
                "blocked_by": ["CTR-E01-F01-T01", "CTR-E01-F01-T02"],
            },
        ],
    }


def _issue(number, key, *, parent=None, blocked_by=None, **extra):
    record = {
        "number": number,
        "body": f"<!-- ctr-key: {key} -->\n\nSecret body content for {key}.",
        "parent": parent,
        "blocked_by": [] if blocked_by is None else blocked_by,
    }
    record.update(extra)
    return record


def _make_clean_capture(observation_id="obs-1"):
    return {
        "repository": REPO,
        "observation_id": observation_id,
        "complete": True,
        "issues": [
            _issue(1, "CTR-PROGRAM", parent=None, blocked_by=[]),
            _issue(2, "CTR-E01", parent=1, blocked_by=[]),
            _issue(3, "CTR-E01-F01-T01", parent=2, blocked_by=[]),
            _issue(4, "CTR-E01-F01-T02", parent=2, blocked_by=[]),
            _issue(5, "CTR-E01-F01-T03", parent=2, blocked_by=[3, 4]),
        ],
    }


def _state_row(
    issue,
    key,
    state,
    *,
    repository=REPO,
    observed_at=NOW - 30,
    observation_id="obs-1",
    complete=True,
    **extra,
):
    row = {
        "issue": issue,
        "key": key,
        "repository": repository,
        "state": state,
        "observed_at": observed_at,
        "observation_id": observation_id,
        "complete": complete,
    }
    row.update(extra)
    return row


class ReconcilerDependencyEvidenceTests(unittest.TestCase):
    def test_aligned_graph_binds_exact_blocker_states_without_bodies(self):
        result = bind_dependency_evidence(
            _make_manifest(),
            _make_clean_capture(),
            "CTR-E01-F01-T03",
            [
                _state_row(3, "CTR-E01-F01-T01", "closed"),
                _state_row(4, "CTR-E01-F01-T02", "open"),
            ],
            now=NOW,
            max_age_seconds=MAX_AGE,
        )

        self.assertEqual(result["graph_status"], "verified")
        self.assertEqual(result["state_status"], "bound")
        self.assertTrue(result["usable"])
        self.assertEqual(result["acceptance"], "unknown")
        self.assertEqual(
            result["blocker_states"],
            {"CTR-E01-F01-T01": "closed", "CTR-E01-F01-T02": "open"},
        )
        self.assertEqual(
            result["graph_differences"],
            {
                "hierarchy": {"missing": [], "unexpected": []},
                "dependencies": {"missing": [], "unexpected": []},
            },
        )
        self.assertEqual(result["diagnostics"], [])
        self.assertFalse(result["diagnostics_truncated"])
        self.assertNotIn("Secret body content", json.dumps(result))

    def test_changed_edges_preserved_separately_from_state_binding(self):
        capture = _make_clean_capture()
        # Drop blocker #4 from T03 (#5) and add unexpected blocker #1 (CTR-PROGRAM).
        capture["issues"][4]["blocked_by"] = [3, 1]

        result = bind_dependency_evidence(
            _make_manifest(),
            capture,
            "CTR-E01-F01-T03",
            [
                _state_row(3, "CTR-E01-F01-T01", "closed"),
                # T02 state is missing so we see confirmed graph drift AND unknown state separately.
            ],
            now=NOW,
            max_age_seconds=MAX_AGE,
        )

        self.assertEqual(result["graph_status"], "drift")
        self.assertEqual(result["state_status"], "unknown")
        self.assertFalse(result["usable"])
        self.assertEqual(
            result["graph_differences"]["dependencies"]["missing"],
            [{"issue": "CTR-E01-F01-T03", "blocked_by": "CTR-E01-F01-T02"}],
        )
        self.assertEqual(
            result["graph_differences"]["dependencies"]["unexpected"],
            [{"issue": "CTR-E01-F01-T03", "blocked_by": "CTR-PROGRAM"}],
        )
        self.assertEqual(
            result["blocker_states"],
            {"CTR-E01-F01-T01": "closed", "CTR-E01-F01-T02": "unknown"},
        )
        self.assertEqual(result["blocker_evidence"]["CTR-E01-F01-T02"]["reason"], "missing_state")

    def test_swapped_state_rows_rejected_even_when_edges_match(self):
        # Edge set is completely correct, but state rows swap issue #3 and issue #4.
        result = bind_dependency_evidence(
            _make_manifest(),
            _make_clean_capture(),
            "CTR-E01-F01-T03",
            [
                _state_row(4, "CTR-E01-F01-T01", "closed"),
                _state_row(3, "CTR-E01-F01-T02", "open"),
            ],
            now=NOW,
            max_age_seconds=MAX_AGE,
        )

        self.assertEqual(result["graph_status"], "verified")
        self.assertEqual(result["state_status"], "unknown")
        self.assertFalse(result["usable"])
        self.assertEqual(
            result["blocker_states"],
            {"CTR-E01-F01-T01": "unknown", "CTR-E01-F01-T02": "unknown"},
        )
        reasons = {d["reason"] for d in result["diagnostics"]}
        self.assertIn("issue_identity_mismatch", reasons)

    def test_wrong_repository_or_observation_rejected_with_verified_edges(self):
        cases = (
            (
                "wrong_repository",
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed", repository="other-org/other-repo"),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "repository_mismatch",
            ),
            (
                "wrong_observation",
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed", observation_id="obs-old"),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "observation_mismatch",
            ),
            (
                "missing_observation",
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed", observation_id=None),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "missing_observation_id",
            ),
        )
        for label, rows, expected_reason in cases:
            with self.subTest(label=label):
                result = bind_dependency_evidence(
                    _make_manifest(),
                    _make_clean_capture("obs-2"),
                    "CTR-E01-F01-T03",
                    [
                        dict(r, observation_id="obs-2")
                        if label == "wrong_repository"
                        else (
                            r
                            if label != "missing_observation"
                            else (
                                r
                                if r["issue"] == 3
                                else dict(r, observation_id="obs-2")
                            )
                        )
                        for r in rows
                    ],
                    now=NOW,
                    max_age_seconds=MAX_AGE,
                )
                self.assertEqual(result["graph_status"], "verified")
                self.assertEqual(result["state_status"], "unknown")
                self.assertFalse(result["usable"])
                self.assertEqual(result["blocker_states"]["CTR-E01-F01-T01"], "unknown")
                self.assertEqual(
                    result["blocker_evidence"]["CTR-E01-F01-T01"]["reason"], expected_reason
                )

    def test_reopened_blocker_with_unchanged_edges_updates_state_without_inferring_acceptance(self):
        manifest = _make_manifest()

        first = bind_dependency_evidence(
            manifest,
            _make_clean_capture("obs-1"),
            "CTR-E01-F01-T03",
            [
                _state_row(3, "CTR-E01-F01-T01", "closed", observation_id="obs-1", observed_at=NOW - 120),
                _state_row(4, "CTR-E01-F01-T02", "closed", observation_id="obs-1", observed_at=NOW - 120),
            ],
            now=NOW,
            max_age_seconds=MAX_AGE,
        )
        second = bind_dependency_evidence(
            manifest,
            _make_clean_capture("obs-2"),
            "CTR-E01-F01-T03",
            [
                _state_row(3, "CTR-E01-F01-T01", "closed", observation_id="obs-2", observed_at=NOW - 5),
                _state_row(4, "CTR-E01-F01-T02", "open", observation_id="obs-2", observed_at=NOW - 5),
            ],
            now=NOW,
            max_age_seconds=MAX_AGE,
        )

        self.assertEqual(first["graph_status"], "verified")
        self.assertEqual(first["blocker_states"]["CTR-E01-F01-T02"], "closed")
        self.assertEqual(first["acceptance"], "unknown")

        self.assertEqual(second["graph_status"], "verified")
        self.assertEqual(second["state_status"], "bound")
        self.assertTrue(second["usable"])
        self.assertEqual(second["blocker_states"]["CTR-E01-F01-T02"], "open")
        self.assertEqual(second["acceptance"], "unknown")

    def test_contradictory_stale_future_and_incomplete_evidence_report_uncertainty(self):
        cases = (
            (
                "contradictory",
                _make_clean_capture(),
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed"),
                    _state_row(3, "CTR-E01-F01-T01", "open"),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "contradictory_state",
            ),
            (
                "stale",
                _make_clean_capture(),
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed", observed_at=NOW - MAX_AGE - 1),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "stale_state",
            ),
            (
                "future",
                _make_clean_capture(),
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed", observed_at=NOW + 1),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "future_state",
            ),
            (
                "incomplete_row",
                _make_clean_capture(),
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed", complete=False),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "incomplete_state",
            ),
            (
                "incomplete_capture",
                dict(_make_clean_capture(), complete=False),
                [
                    _state_row(3, "CTR-E01-F01-T01", "closed"),
                    _state_row(4, "CTR-E01-F01-T02", "closed"),
                ],
                "incomplete_capture",
            ),
        )
        for label, capture, rows, expected_reason in cases:
            with self.subTest(label=label):
                result = bind_dependency_evidence(
                    _make_manifest(),
                    capture,
                    "CTR-E01-F01-T03",
                    rows,
                    now=NOW,
                    max_age_seconds=MAX_AGE,
                )
                self.assertEqual(result["state_status"], "unknown")
                self.assertFalse(result["usable"])
                self.assertEqual(result["blocker_states"]["CTR-E01-F01-T01"], "unknown")
                self.assertEqual(
                    result["blocker_evidence"]["CTR-E01-F01-T01"]["reason"], expected_reason
                )

    def test_ambiguous_issue_identity_prevents_state_binding(self):
        capture = _make_clean_capture()
        capture["issues"].append(
            _issue(99, "CTR-E01-F01-T01", parent=2, blocked_by=[])
        )
        result = bind_dependency_evidence(
            _make_manifest(),
            capture,
            "CTR-E01-F01-T03",
            [
                _state_row(3, "CTR-E01-F01-T01", "closed"),
                _state_row(4, "CTR-E01-F01-T02", "closed"),
            ],
            now=NOW,
            max_age_seconds=MAX_AGE,
        )

        self.assertEqual(result["graph_status"], "unverified")
        self.assertEqual(result["state_status"], "unknown")
        self.assertFalse(result["usable"])
        self.assertEqual(result["blocker_states"]["CTR-E01-F01-T01"], "unknown")
        self.assertEqual(
            result["blocker_evidence"]["CTR-E01-F01-T01"]["reason"], "ambiguous_issue_identity"
        )

    def test_diagnostics_are_bounded_and_strip_body_text(self):
        rows = [
            _state_row(
                3,
                "CTR-E01-F01-T01",
                "closed",
                repository=f"other-org/repo-{idx}\nsecret-body-text",
                body="should never appear in diagnostics",
            )
            for idx in range(10)
        ]
        result = bind_dependency_evidence(
            _make_manifest(),
            _make_clean_capture(),
            "CTR-E01-F01-T03",
            rows,
            now=NOW,
            max_age_seconds=MAX_AGE,
            max_diagnostics=3,
        )

        self.assertEqual(len(result["diagnostics"]), 3)
        self.assertGreater(result["diagnostic_count"], 3)
        self.assertTrue(result["diagnostics_truncated"])
        self.assertNotIn("should never appear", json.dumps(result))
        self.assertNotIn("\n", json.dumps(result["diagnostics"]))

    def test_invalid_inputs_rejected(self):
        manifest = _make_manifest()
        capture = _make_clean_capture()
        with self.assertRaises(ValueError):
            bind_dependency_evidence(
                manifest, capture, "UNKNOWN-KEY", [], now=NOW, max_age_seconds=MAX_AGE
            )
        with self.assertRaises(ValueError):
            bind_dependency_evidence(
                manifest, capture, "CTR-E01-F01-T03", [], now=True, max_age_seconds=MAX_AGE
            )
        with self.assertRaises(ValueError):
            bind_dependency_evidence(
                manifest, capture, "CTR-E01-F01-T03", [], now=NOW, max_age_seconds=-1
            )
        with self.assertRaises(ValueError):
            bind_dependency_evidence(
                manifest,
                capture,
                "CTR-E01-F01-T03",
                [],
                now=NOW,
                max_age_seconds=MAX_AGE,
                max_diagnostics=0,
            )


if __name__ == "__main__":
    unittest.main()
