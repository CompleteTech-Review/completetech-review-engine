import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from reconciler_graph_drift import compare_issue_graph  # noqa: E402
from reconciler_graph_pages import (  # noqa: E402
    collect_and_compare_issue_graph,
    collect_issue_graph_pages,
)

REPO = "CompleteTech-Review/completetech-review-engine"
OBS_ID = "obs-2027-01-01T12:00:00Z"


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
            {
                "key": "CTR-E01-F01-T02",
                "parent": "CTR-E01-F01",
                "blocked_by": ["CTR-E01-F01-T01"],
            },
            {
                "key": "CTR-E01-F01-T03",
                "parent": "CTR-E01-F01",
                "blocked_by": ["CTR-E01-F01-T01", "CTR-E01-F01-T02"],
            },
        ],
    }


def _issue_node(number, key=None, *, parent=None, body=None, **extra):
    if body is None:
        body = (
            f"<!-- ctr-key: {key} -->\n\nSensitive body text for {key}."
            if key
            else "Unrelated issue body"
        )
    node = {"number": number, "body": body, "parent": parent}
    node.update(extra)
    return node


def _issue_page(
    issues,
    *,
    has_next_page=False,
    end_cursor=None,
    repository=REPO,
    observation_id=OBS_ID,
    start_cursor=None,
    include_start_cursor=False,
):
    page = {
        "repository": repository,
        "observation_id": observation_id,
        "issues": issues,
        "has_next_page": has_next_page,
        "end_cursor": end_cursor,
    }
    if include_start_cursor:
        page["start_cursor"] = start_cursor
    return page


def _blocked_page(
    issue_number,
    blocked_by,
    *,
    has_next_page=False,
    end_cursor=None,
    repository=REPO,
    observation_id=OBS_ID,
    start_cursor=None,
    include_start_cursor=False,
):
    page = {
        "repository": repository,
        "observation_id": observation_id,
        "issue_number": issue_number,
        "blocked_by": blocked_by,
        "has_next_page": has_next_page,
        "end_cursor": end_cursor,
    }
    if include_start_cursor:
        page["start_cursor"] = start_cursor
    return page


def _make_issue_reader(pages_by_cursor, calls=None):
    def reader(cursor):
        if calls is not None:
            calls.append(cursor)
        if cursor not in pages_by_cursor:
            raise AssertionError(f"unexpected issue cursor: {cursor!r}")
        return copy.deepcopy(pages_by_cursor[cursor])

    return reader


def _make_blocked_reader(pages_by_issue_and_cursor, calls=None):
    def reader(issue_number, cursor):
        if calls is not None:
            calls.append((issue_number, cursor))
        issue_pages = pages_by_issue_and_cursor.get(issue_number)
        if issue_pages is None or cursor not in issue_pages:
            raise AssertionError(
                f"unexpected blocked-by call: issue={issue_number!r}, cursor={cursor!r}"
            )
        return copy.deepcopy(issue_pages[cursor])

    return reader


def _clean_fixtures():
    issue_pages = {
        None: _issue_page(
            [
                _issue_node(1, "CTR-PROGRAM", parent=None),
                _issue_node(2, "CTR-E01", parent=1),
                _issue_node(3, "CTR-E01-F01", parent=2),
            ],
            has_next_page=True,
            end_cursor="issue-p2",
        ),
        "issue-p2": _issue_page(
            [
                _issue_node(4, "CTR-E01-F01-T01", parent=3),
                _issue_node(5, "CTR-E01-F01-T02", parent=3),
                _issue_node(6, "CTR-E01-F01-T03", parent=3),
            ],
            has_next_page=False,
            end_cursor=None,
        ),
    }
    blocked_pages = {
        1: {None: _blocked_page(1, [])},
        2: {None: _blocked_page(2, [])},
        3: {None: _blocked_page(3, [])},
        4: {None: _blocked_page(4, [])},
        5: {None: _blocked_page(5, [4])},
        6: {
            None: _blocked_page(6, [4], has_next_page=True, end_cursor="cursor-1"),
            "cursor-1": _blocked_page(6, [5], has_next_page=False, end_cursor=None),
        },
    }
    return issue_pages, blocked_pages


class ReconcilerGraphPagesTests(unittest.TestCase):
    def test_clean_multipage_collection_verifies_graph(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        issue_calls = []
        blocked_calls = []

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages, issue_calls),
            _make_blocked_reader(blocked_pages, blocked_calls),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(issue_calls, [None, "issue-p2"])
        self.assertEqual(
            blocked_calls,
            [(1, None), (2, None), (3, None), (4, None), (5, None), (6, None), (6, "cursor-1")],
        )
        self.assertEqual(result["status"], "verified")
        self.assertTrue(result["complete"])
        self.assertIsNone(result["reason"])
        self.assertEqual(result["repository"], REPO)
        self.assertEqual(result["observation_id"], OBS_ID)
        self.assertEqual(result["pages_read"], 9)
        self.assertEqual(result["issue_pages_read"], 2)
        self.assertEqual(result["blocked_by_pages_read"], 7)
        self.assertEqual(result["issue_count"], 6)
        self.assertEqual(result["summary"]["matched_hierarchy_edges"], 5)
        self.assertEqual(result["summary"]["matched_dependency_edges"], 3)
        self.assertNotIn("Sensitive body text", json.dumps(result))

    def test_dependency_found_only_on_last_page_is_verified(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        # Put issue #6's blockers across three pages with the required edge (5) only on page 3.
        blocked_pages[6] = {
            None: _blocked_page(6, [], has_next_page=True, end_cursor="b-p2"),
            "b-p2": _blocked_page(6, [4], has_next_page=True, end_cursor="b-p3"),
            "b-p3": _blocked_page(6, [5], has_next_page=False, end_cursor=None),
        }

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "verified")
        self.assertTrue(result["complete"])
        self.assertEqual(result["dependencies"], {"missing": [], "unexpected": []})
        self.assertEqual(result["summary"]["matched_dependency_edges"], 3)

    def test_reversed_edge_reports_drift_via_comparator(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        # Flip T02 (#5) blocked_by T01 (#4) into T01 (#4) blocked_by T02 (#5).
        blocked_pages[4] = {None: _blocked_page(4, [5])}
        blocked_pages[5] = {None: _blocked_page(5, [])}

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "drift")
        self.assertTrue(result["complete"])
        self.assertEqual(
            result["dependencies"]["missing"],
            [{"issue": "CTR-E01-F01-T02", "blocked_by": "CTR-E01-F01-T01"}],
        )
        self.assertEqual(
            result["dependencies"]["unexpected"],
            [{"issue": "CTR-E01-F01-T01", "blocked_by": "CTR-E01-F01-T02"}],
        )
        self.assertNotIn("Sensitive body text", json.dumps(result))

    def test_separate_issues_reusing_cursor_text_succeed(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        # Both repository issue pages and multiple separate issues reuse "same-cursor".
        issue_pages = {
            None: _issue_page(
                [
                    _issue_node(1, "CTR-PROGRAM", parent=None),
                    _issue_node(2, "CTR-E01", parent=1),
                    _issue_node(3, "CTR-E01-F01", parent=2),
                ],
                has_next_page=True,
                end_cursor="same-cursor",
                include_start_cursor=True,
                start_cursor=None,
            ),
            "same-cursor": _issue_page(
                [
                    _issue_node(4, "CTR-E01-F01-T01", parent=3),
                    _issue_node(5, "CTR-E01-F01-T02", parent=3),
                    _issue_node(6, "CTR-E01-F01-T03", parent=3),
                ],
                has_next_page=False,
                end_cursor=None,
                include_start_cursor=True,
                start_cursor="same-cursor",
            ),
        }
        blocked_pages[5] = {
            None: _blocked_page(
                5,
                [],
                has_next_page=True,
                end_cursor="same-cursor",
                include_start_cursor=True,
                start_cursor=None,
            ),
            "same-cursor": _blocked_page(
                5,
                [4],
                has_next_page=False,
                end_cursor=None,
                include_start_cursor=True,
                start_cursor="same-cursor",
            ),
        }
        blocked_pages[6] = {
            None: _blocked_page(
                6,
                [4],
                has_next_page=True,
                end_cursor="same-cursor",
                include_start_cursor=True,
                start_cursor=None,
            ),
            "same-cursor": _blocked_page(
                6,
                [5],
                has_next_page=False,
                end_cursor=None,
                include_start_cursor=True,
                start_cursor="same-cursor",
            ),
        }

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "verified")
        self.assertTrue(result["complete"])

    def test_repeated_cursor_in_issue_collection_refuses_verification(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        issue_pages["issue-p2"] = _issue_page(
            [_issue_node(4, "CTR-E01-F01-T01", parent=3)],
            has_next_page=True,
            end_cursor="issue-p2",
        )

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["complete"])
        self.assertEqual(result["reason"], "cursor_loop")
        self.assertEqual(result["failure"]["scope"], "issues")
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertEqual(result["hierarchy"]["missing"], [])

    def test_repeated_cursor_in_blocked_by_collection_refuses_verification(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        blocked_pages[6] = {
            None: _blocked_page(6, [4], has_next_page=True, end_cursor="loop-c"),
            "loop-c": _blocked_page(6, [], has_next_page=True, end_cursor="loop-c"),
        }

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["complete"])
        self.assertEqual(result["reason"], "cursor_loop")
        self.assertEqual(result["failure"], {"scope": "blocked_by", "reason": "cursor_loop", "issue": 6})
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertEqual(result["hierarchy"]["missing"], [])

    def test_interrupted_nested_read_cannot_establish_missing_dependency(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()

        def failing_blocked_reader(issue_number, cursor):
            if issue_number == 6 and cursor == "cursor-1":
                raise RuntimeError("secret-token-should-not-leak")
            return copy.deepcopy(blocked_pages[issue_number][cursor])

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            failing_blocked_reader,
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["complete"])
        self.assertEqual(result["reason"], "blocked_by_reader_error")
        self.assertEqual(
            result["failure"],
            {"scope": "blocked_by", "reason": "blocked_by_reader_error", "issue": 6},
        )
        # Edge (T03 blocked_by T02) was on the failed page and must NOT be reported missing.
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertEqual(result["hierarchy"]["missing"], [])
        self.assertNotIn("secret-token-should-not-leak", json.dumps(result))
        self.assertNotIn("Sensitive body text", json.dumps(result))

    def test_mismatched_issue_identity_in_blocked_by_page_refuses_verification(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        blocked_pages[5] = {None: _blocked_page(999, [4])}

        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["complete"])
        self.assertEqual(result["reason"], "issue_identity_mismatch")
        self.assertEqual(
            result["failure"],
            {"scope": "blocked_by", "reason": "issue_identity_mismatch", "issue": 5},
        )
        self.assertEqual(result["dependencies"]["missing"], [])

    def test_mismatched_repository_and_observation_scope_refuse_verification(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        bad_repo_pages = copy.deepcopy(issue_pages)
        bad_repo_pages["issue-p2"]["repository"] = "other-org/other-repo"

        repo_result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(bad_repo_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )
        self.assertEqual(repo_result["status"], "unverified")
        self.assertEqual(repo_result["reason"], "repository_mismatch")
        self.assertEqual(repo_result["dependencies"]["missing"], [])

        bad_obs_blocked = copy.deepcopy(blocked_pages)
        bad_obs_blocked[5][None]["observation_id"] = "obs-stale"
        obs_result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(bad_obs_blocked),
            repository=REPO,
            observation_id=OBS_ID,
        )
        self.assertEqual(obs_result["status"], "unverified")
        self.assertEqual(obs_result["reason"], "observation_mismatch")
        self.assertEqual(obs_result["dependencies"]["missing"], [])

    def test_exhausted_page_budget_refuses_verification_and_missing_dependency(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        # Full read needs 9 pages (2 issue pages + 7 blocked-by pages). Cap at 8.
        result = collect_and_compare_issue_graph(
            manifest,
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
            max_pages=8,
        )

        self.assertEqual(result["status"], "unverified")
        self.assertFalse(result["complete"])
        self.assertEqual(result["reason"], "page_limit_exceeded")
        self.assertEqual(result["pages_read"], 8)
        self.assertEqual(result["dependencies"]["missing"], [])
        self.assertEqual(result["hierarchy"]["missing"], [])

    def test_capture_shape_is_directly_accepted_by_compare_issue_graph(self):
        manifest = _make_manifest()
        issue_pages, blocked_pages = _clean_fixtures()
        capture = collect_issue_graph_pages(
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )

        self.assertTrue(capture["complete"])
        self.assertEqual(capture["repository"], REPO)
        self.assertEqual(capture["page_info"], {"has_next_page": False})
        self.assertEqual(len(capture["issues"]), 6)

        direct = compare_issue_graph(manifest, capture)
        self.assertEqual(direct["status"], "verified")
        self.assertEqual(direct["summary"]["matched_hierarchy_edges"], 5)
        self.assertEqual(direct["summary"]["matched_dependency_edges"], 3)

    def test_deep_copy_isolation_and_parent_omission_preserved(self):
        issue_pages, blocked_pages = _clean_fixtures()
        # Omit parent on issue #2 so comparator sees field_omitted.
        del issue_pages[None]["issues"][1]["parent"]
        original_issue_pages = copy.deepcopy(issue_pages)
        capture = collect_issue_graph_pages(
            _make_issue_reader(issue_pages),
            _make_blocked_reader(blocked_pages),
            repository=REPO,
            observation_id=OBS_ID,
        )
        # Mutate returned capture; source fixtures stay untouched.
        capture["issues"][0]["blocked_by"].append(999)
        self.assertEqual(issue_pages, original_issue_pages)
        self.assertNotIn("parent", capture["issues"][1])

    def test_invalid_caller_args_raise_value_error(self):
        issue_pages, blocked_pages = _clean_fixtures()
        issue_reader = _make_issue_reader(issue_pages)
        blocked_reader = _make_blocked_reader(blocked_pages)
        with self.assertRaises(ValueError):
            collect_issue_graph_pages("not-callable", blocked_reader, repository=REPO, observation_id=OBS_ID)
        with self.assertRaises(ValueError):
            collect_issue_graph_pages(issue_reader, "not-callable", repository=REPO, observation_id=OBS_ID)
        with self.assertRaises(ValueError):
            collect_issue_graph_pages(issue_reader, blocked_reader, repository="", observation_id=OBS_ID)
        with self.assertRaises(ValueError):
            collect_issue_graph_pages(issue_reader, blocked_reader, repository=REPO, observation_id=" ")
        with self.assertRaises(ValueError):
            collect_issue_graph_pages(issue_reader, blocked_reader, repository=REPO, observation_id=OBS_ID, max_pages=0)
        with self.assertRaises(ValueError):
            collect_issue_graph_pages(issue_reader, blocked_reader, repository=REPO, observation_id=OBS_ID, max_pages=True)


if __name__ == "__main__":
    unittest.main()
