"""Tests for the planning manifest validator."""

from __future__ import annotations

import copy
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from ctr_plan import (  # noqa: E402
    GitHubClient,
    _find_cycle,
    load_manifest,
    validate_manifest,
)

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


class ManifestChangeControlContractTests(unittest.TestCase):
    def test_planning_workflow_covers_pull_requests_and_validator_cycle_tests(self) -> None:
        workflow = (ROOT / ".github" / "workflows" / "planning.yml").read_text(
            encoding="utf-8"
        )
        self.assertIn("pull_request:", workflow)
        self.assertIn("'planning/**'", workflow)
        self.assertIn("'.github/CODEOWNERS'", workflow)
        self.assertIn("'docs/governance/manifest-change-control.md'", workflow)
        self.assertIn("name: Validate planning manifest", workflow)
        self.assertIn("run: python3 scripts/ctr_plan.py validate", workflow)
        self.assertIn(
            "run: python3 -m unittest discover -s scripts/tests -p 'test_ctr_plan.py' -v",
            workflow,
        )
        self.assertTrue(issubclass(CycleTests, unittest.TestCase))
        self.assertTrue(hasattr(CycleTests, "test_parent_cycle_fails"))
        self.assertTrue(hasattr(CycleTests, "test_blocked_by_cycle_fails"))

    def test_documented_planning_owner_is_effective_for_both_manifest_files(self) -> None:
        codeowners = (ROOT / ".github" / "CODEOWNERS").read_text(encoding="utf-8")
        guide = (ROOT / "docs" / "governance" / "manifest-change-control.md").read_text(
            encoding="utf-8"
        )
        rules = [
            line.split()
            for line in codeowners.splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]

        def effective_owners(path: str) -> list[str]:
            owners: list[str] = []
            for pattern, *rule_owners in rules:
                normalized = pattern.strip("/")
                if pattern == "*" or normalized == "planning":
                    if path.startswith("planning/"):
                        owners = rule_owners
            return owners

        documented = re.search(r"`/planning/` rule is assigned to `([^`]+)`", guide)
        self.assertIsNotNone(documented)
        expected_owner = documented.group(1)
        for path in ("planning/manifest.yaml", "planning/manifest.json"):
            with self.subTest(path=path):
                self.assertEqual(effective_owners(path), [expected_owner])

    def test_approval_example_tracks_git_blob_content_across_commits(self) -> None:
        guide = (ROOT / "docs" / "governance" / "manifest-change-control.md").read_text(
            encoding="utf-8"
        )
        self.assertIn("approved manifest vN <sha12>", guide)
        self.assertIn("git rev-parse <pr-head>:planning/manifest.yaml", guide)

        with tempfile.TemporaryDirectory() as directory:
            repository = Path(directory)
            subprocess.run(["git", "init", "-q", str(repository)], check=True)
            subprocess.run(
                ["git", "-C", str(repository), "config", "user.name", "Test"], check=True
            )
            subprocess.run(
                [
                    "git",
                    "-C",
                    str(repository),
                    "config",
                    "user.email",
                    "test@example.invalid",
                ],
                check=True,
            )
            manifest = repository / "planning" / "manifest.yaml"
            manifest.parent.mkdir()
            manifest.write_text("manifest:\n  version: v1\n", encoding="utf-8")

            def commit(message: str) -> None:
                subprocess.run(["git", "-C", str(repository), "add", "."], check=True)
                subprocess.run(
                    ["git", "-C", str(repository), "commit", "-qm", message], check=True
                )

            def blob_prefix() -> str:
                result = subprocess.run(
                    [
                        "git",
                        "-C",
                        str(repository),
                        "rev-parse",
                        "HEAD:planning/manifest.yaml",
                    ],
                    capture_output=True,
                    text=True,
                    check=True,
                )
                return result.stdout.strip()[:12]

            commit("initial approved manifest")
            approved_prefix = blob_prefix()
            self.assertRegex(approved_prefix, r"^[0-9a-f]{12}$")
            approval = f"approved manifest v1 {approved_prefix}"
            self.assertRegex(approval, r"^approved manifest v1 [0-9a-f]{12}$")

            manifest.write_text("manifest:\n  version: v2\n", encoding="utf-8")
            commit("edit manifest")
            edited_prefix = blob_prefix()
            self.assertNotEqual(edited_prefix, approved_prefix)

            (repository / "README.md").write_text("unrelated change\n", encoding="utf-8")
            commit("unrelated change")
            self.assertEqual(blob_prefix(), edited_prefix)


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

    def test_mixed_type_gate_keys_do_not_crash_the_mismatch_message(self) -> None:
        # A YAML `on:` key parses as bool True; the gates-mismatch message used
        # to raise TypeError from a bare sorted() over the mixed key types.
        data = fresh()
        data["gates"][True] = data["gates"]["M0"]
        errors = validate_manifest(data)
        self.assertIn("gates must define exactly the milestone keys", joined(errors))

    def test_scalar_critical_path_keys_are_reported_without_a_traceback(self) -> None:
        # keys: 5 (a scalar) used to raise TypeError on iteration.
        data = fresh()
        milestone = next(iter(data["critical_paths"]))
        data["critical_paths"][milestone]["keys"] = 5
        self.assertIn(
            f"critical_paths[{milestone!r}] keys must be a list",
            joined(validate_manifest(data)),
        )

    def test_scalar_critical_path_zero_float_is_reported_without_a_traceback(self) -> None:
        data = fresh()
        milestone = next(iter(data["critical_paths"]))
        data["critical_paths"][milestone]["zero_float"] = 5
        self.assertIn(
            f"critical_paths[{milestone!r}] zero_float must be a list",
            joined(validate_manifest(data)),
        )

    def test_null_critical_path_keys_are_tolerated(self) -> None:
        # An explicit YAML `keys:` (null) must behave like an absent key.
        data = fresh()
        milestone = next(iter(data["critical_paths"]))
        data["critical_paths"][milestone]["keys"] = None
        errors = validate_manifest(data)
        self.assertNotIn("keys must be a list", joined(errors))

    def test_field_options_of_strings_are_reported_without_a_traceback(self) -> None:
        # options: ["a", "b"] used to raise AttributeError from option.get(...)
        # in the single-select value check.
        data = fresh()
        field = next(f for f in data["taxonomy"]["fields"] if f.get("type") == "single_select")
        field["options"] = ["a", "b"]
        errors = validate_manifest(data)
        text = joined(errors)
        self.assertIn(f"taxonomy.fields[{field['name']!r}] option 0 must be a mapping", text)
        self.assertIn(f"taxonomy.fields[{field['name']!r}] option 1 must be a mapping", text)

    def test_field_options_scalar_is_reported_without_a_traceback(self) -> None:
        data = fresh()
        field = next(f for f in data["taxonomy"]["fields"] if f.get("type") == "single_select")
        field["options"] = "not-a-list"
        self.assertIn(
            f"taxonomy.fields[{field['name']!r}] options must be a list",
            joined(validate_manifest(data)),
        )

    def test_approval_sha256_is_format_checked_only(self) -> None:
        data = fresh()
        data["approval"]["sha256"] = "not-a-digest"
        self.assertIn(
            "approval.sha256 must be a 64-character lowercase hex digest",
            joined(validate_manifest(data)),
        )
        # A different but well-formed digest is accepted: the validator never
        # recomputes the digest, the approval binds at approval time
        # (docs/governance/manifest-change-control.md, section 4).
        data["approval"]["sha256"] = "a" * 64
        self.assertEqual(validate_manifest(data), [])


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

    def test_deep_acyclic_chain_does_not_recursion_error(self) -> None:
        # A ~1200-node parent chain is a legal (if unwise) manifest shape; the
        # recursive _find_cycle overflowed Python's recursion limit on it.
        graph = {f"N{i:04d}": [f"N{i + 1:04d}"] for i in range(1200)}
        self.assertIsNone(_find_cycle(graph))

    def test_deep_cycle_is_reported(self) -> None:
        graph = {str(i): [str(i + 1)] for i in range(1200)}
        graph["1200"] = ["0"]
        cycle = _find_cycle(graph)
        self.assertIsNotNone(cycle)
        # The reported path repeats the entry node at the end (A -> B -> A),
        # matching the long-standing message convention.
        self.assertEqual(len(cycle), 1202)
        self.assertEqual(cycle[0], cycle[-1])
        self.assertEqual(len(set(cycle)), 1201)

    def test_deep_parent_chain_validates_without_a_recursion_error(self) -> None:
        # End to end: validate_manifest must return diagnostics for a deep
        # parent chain instead of crashing with RecursionError.
        data = fresh()
        depth = 1200
        items = []
        for i in range(depth):
            item = {
                "key": f"CTR-DEEP-{i:05d}",
                "level": "Task",
                "issue_type": "Task",
                "title": f"deep {i}",
                "labels": [],
                "fields": {},
                "blocked_by": [],
                "traces": [],
            }
            if i + 1 < depth:
                item["parent"] = f"CTR-DEEP-{i + 1:05d}"
            items.append(item)
        data["items"] = items
        errors = validate_manifest(data)
        self.assertIsInstance(errors, list)
        self.assertNotIn("cycle", joined(errors).lower())


class GitHubClientHeaderTests(unittest.TestCase):
    def test_json_headers_declare_content_type(self) -> None:
        client = GitHubClient(token="test-token", org="CompleteTech-Review", repo="repo")
        headers = client._headers()
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["Accept"], "application/vnd.github+json")
        self.assertIn("Authorization", headers)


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


# ---------------------------------------------------------------------------
# Interim readiness sync (#242): pure computations plus fake-client runs.
# No test here touches the network: the client surface is injected.
# ---------------------------------------------------------------------------

from ctr_plan import (  # noqa: E402
    GitHubError,
    STATUS_BACKLOG,
    STATUS_NEEDS_TRIAGE,
    STATUS_READY,
    READINESS_BLOCKED,
    READINESS_NEEDS_INPUT,
    READINESS_READY,
    _command_sync,
    build_parser,
    compute_desired_state,
    compute_readiness,
    compute_status,
    current_milestone_key,
    desired_labels,
    desired_note,
    diff_item,
    is_unclassified,
    marker_key,
    marker_keys,
    mirror_labels,
    ready_window,
    sync_manifest,
    window_uncertainty,
)


def sync_item(
    key="CTR-T01",
    labels=None,
    blocked_by=(),
    milestone="M0",
    priority="P0",
    auto_close=False,
) -> dict:
    if labels is None:
        labels = ["type:task", "area:governance", "scope:core", "priority:p0", "status:backlog"]
    fields = {
        "Status": "Backlog",
        "Readiness": "Blocked",
        "Level": "Task",
        "Key": key,
        "Readiness Note": "Blocked by {CTR-T00}",
    }
    if priority:
        fields["Priority"] = priority
    return {
        "key": key,
        "level": "Task",
        "title": key,
        "parent": "CTR-F",
        "issue_type": "Task",
        "milestone": milestone,
        "labels": list(labels),
        "fields": fields,
        "blocked_by": list(blocked_by),
        "assign_owner": False,
        "auto_close_after_verify": auto_close,
        "traces": [],
        "acceptance": [],
        "body": f"<!-- ctr-key: {key} -->",
    }


SYNC_MILESTONE_ROWS = [
    {"key": "M0", "title": "M0 Foundations"},
    {"key": "M1", "title": "M1 Vertical slice"},
    {"key": "M2", "title": "M2 Workflows and models"},
]
SYNC_MILESTONES = [
    {"title": "M0 Foundations", "number": 1, "state": "open"},
    {"title": "M1 Vertical slice", "number": 2, "state": "open"},
    {"title": "M2 Workflows and models", "number": 3, "state": "closed"},
]
SYNC_TAXONOMY_LABELS = [
    "type:task",
    "type:epic",
    "area:governance",
    "scope:core",
    "status:backlog",
    "status:ready",
    "status:needs-triage",
    "status:in-progress",
    "priority:p0",
    "priority:p1",
    "needs:adr",
    "needs:decision",
]


def sync_manifest_fixture(items: list[dict]) -> dict:
    return {
        "manifest": {"name": "Sync fixture", "version": "vtest"},
        "defaults": {"org": "octo-org", "repo": "octo-repo", "project_title": "Sync Board"},
        "taxonomy": {
            "milestones": [dict(row) for row in SYNC_MILESTONE_ROWS],
            "labels": [{"name": name} for name in SYNC_TAXONOMY_LABELS],
        },
        "items": items,
    }


def sync_issue(
    number: int,
    key: str,
    labels: list[str],
    milestone: str | None = "M0 Foundations",
    state: str = "open",
) -> dict:
    return {
        "number": number,
        "node_id": f"I_{number}",
        "state": state,
        "title": key,
        "body": f"<!-- ctr-key: {key} -->\n",
        "labels": list(labels),
        "milestone": milestone,
    }


LIVE_FIELDS = {
    "Status": "Backlog",
    "Readiness": "Blocked",
    "Priority": "P0",
    "Level": "Task",
    "Readiness Note": "Blocked by {CTR-T00}",
}


def fake_project(items: list[dict] | None = None) -> dict:
    def select(name: str, *options: str) -> dict:
        return {
            "id": f"F_{name}",
            "name": name,
            "type": "single_select",
            "options": [{"id": f"O_{name}_{option}", "name": option} for option in options],
        }

    return {
        "id": "PV_board",
        "number": 7,
        "title": "Sync Board",
        "fields": {
            "Status": select("Status", "Needs triage", "Backlog", "Ready", "In progress"),
            "Readiness": select("Readiness", "Ready", "Needs input", "Blocked"),
            "Priority": select("Priority", "P0", "P1", "P2", "P3"),
            "Level": select("Level", "Program", "Epic", "Feature", "Task"),
            "Readiness Note": {
                "id": "F_Readiness Note",
                "name": "Readiness Note",
                "type": "text",
            },
        },
        "items": [
            {"id": f"PI_{item['number']}", "number": item["number"], "fields": dict(item["fields"])}
            for item in (items or [])
        ],
    }


class FakeGitHubClient:
    """In-memory stand-in for GitHubClient.

    Mutations are recorded in `calls` AND applied to the in-memory state, so a
    second sync run sees a converged world (real idempotency checks).
    """

    def __init__(self, issues=(), milestones=(), project=None):
        self.issues: dict[int, dict] = {}
        for issue in issues:
            self.issues[issue["number"]] = {
                "body": None,
                "milestone": None,
                **issue,
                "labels": list(issue.get("labels", [])),
            }
        self.milestones = [dict(row) for row in milestones]
        self.project = fake_project(project) if isinstance(project, list) else project
        self.calls: list = []
        self._next_item_id = 1000

    def list_issues(self):
        self.calls.append("list_issues")
        return [
            {
                "number": number,
                "node_id": issue["node_id"],
                "state": issue["state"],
                "title": issue.get("title"),
                "body": issue.get("body"),
                "labels": sorted(issue["labels"]),
                "milestone": issue["milestone"],
            }
            for number, issue in sorted(self.issues.items())
        ]

    def list_milestones(self):
        self.calls.append("list_milestones")
        return [dict(row) for row in self.milestones]

    def get_project(self, number=None, title=None):
        self.calls.append("get_project")
        if self.project is None:
            return None
        if number is not None and self.project.get("number") != number:
            return None
        if number is None and title is not None and self.project.get("title") != title:
            return None
        return {
            "id": self.project["id"],
            "number": self.project["number"],
            "title": self.project["title"],
            "fields": {
                name: dict(field, options=[dict(o) for o in field.get("options", [])])
                for name, field in self.project["fields"].items()
            },
            "items": [
                {"id": item["id"], "number": item["number"], "fields": dict(item["fields"])}
                for item in self.project["items"]
            ],
        }

    def update_labels(self, number, labels):
        self.calls.append(("update_labels", number, tuple(labels)))
        self.issues[number]["labels"] = list(labels)

    def update_milestone(self, number, milestone_number):
        self.calls.append(("update_milestone", number, milestone_number))
        title = next(
            (row["title"] for row in self.milestones if row["number"] == milestone_number), None
        )
        self.issues[number]["milestone"] = title

    def add_project_item(self, project_id, issue_node_id):
        self.calls.append(("add_project_item", project_id, issue_node_id))
        self._next_item_id += 1
        item_id = f"PI_{self._next_item_id}"
        number = next(
            n for n, issue in self.issues.items() if issue["node_id"] == issue_node_id
        )
        self.project["items"].append({"id": item_id, "number": number, "fields": {}})
        return item_id

    def set_project_field(self, project_id, item_id, field_id, value):
        self.calls.append(("set_project_field", item_id, field_id, tuple(sorted(value.items()))))
        item = next(item for item in self.project["items"] if item["id"] == item_id)
        field = next(f for f in self.project["fields"].values() if f["id"] == field_id)
        if field["type"] == "single_select":
            option = next(o for o in field["options"] if o["id"] == value["singleSelectOptionId"])
            item["fields"][field["name"]] = option["name"]
        else:
            item["fields"][field["name"]] = value["text"]


class UnreadableProjectClient(FakeGitHubClient):
    def get_project(self, number=None, title=None):
        self.calls.append("get_project")
        raise GitHubError("graphql call failed: project read forbidden")


def standard_client(**overrides) -> FakeGitHubClient:
    """Two items, both live: the blocker CTR-T00 (open) and CTR-T01 (blocked)."""
    issues = overrides.pop(
        "issues",
        [
            sync_issue(100, "CTR-T00", ["type:task", "area:governance", "scope:core", "status:backlog"]),
            sync_issue(
                101,
                "CTR-T01",
                ["type:task", "area:governance", "scope:core", "priority:p0", "status:backlog"],
            ),
        ],
    )
    project_items = overrides.pop("project_items", [dict(number=101, fields=dict(LIVE_FIELDS))])
    return FakeGitHubClient(
        issues=issues,
        milestones=SYNC_MILESTONES,
        project=project_items,
        **overrides,
    )


class ReadyWindowTests(unittest.TestCase):
    def test_current_milestone_is_the_lowest_open(self) -> None:
        states = {"M0": "closed", "M1": "open", "M2": "open"}
        self.assertEqual(current_milestone_key(states), "M1")

    def test_current_milestone_is_none_when_everything_is_closed(self) -> None:
        self.assertIsNone(current_milestone_key({"M0": "closed", "M1": "closed"}))

    def test_ready_window_covers_the_current_and_next_milestone(self) -> None:
        states = {key: "open" for key in ("M0", "M1", "M2", "M7")}
        self.assertEqual(ready_window(states), {"M0", "M1"})

    def test_ready_window_at_the_last_open_milestone_is_just_itself(self) -> None:
        states = {"M0": "closed", "M1": "open"}
        self.assertEqual(ready_window(states), {"M1"})

    def test_ready_window_is_empty_without_an_open_milestone(self) -> None:
        self.assertEqual(ready_window({"M0": "closed"}), set())


class ReadinessComputationTests(unittest.TestCase):
    def test_an_open_blocker_means_blocked_with_a_deterministic_note(self) -> None:
        item = sync_item(blocked_by=["CTR-T00", "CTR-T09"])
        readiness, note = compute_readiness(item, {"CTR-T00"})
        self.assertEqual(readiness, READINESS_BLOCKED)
        self.assertEqual(note, "Blocked by {CTR-T00}")

    def test_a_closed_blocker_no_longer_blocks(self) -> None:
        item = sync_item(blocked_by=["CTR-T00"])
        self.assertEqual(compute_readiness(item, set()), (READINESS_READY, ""))

    def test_needs_labels_mean_needs_input(self) -> None:
        item = sync_item(labels=["type:task", "needs:adr"])
        readiness, note = compute_readiness(item, set())
        self.assertEqual(readiness, READINESS_NEEDS_INPUT)
        self.assertEqual(note, "Needs input: needs:adr")

    def test_blocked_dominates_needs_input(self) -> None:
        item = sync_item(labels=["type:task", "needs:adr"], blocked_by=["CTR-T00"])
        self.assertEqual(compute_readiness(item, {"CTR-T00"})[0], READINESS_BLOCKED)

    def test_unclassified_items_have_no_type_label(self) -> None:
        self.assertTrue(is_unclassified(sync_item(labels=["area:governance"])))
        self.assertFalse(is_unclassified(sync_item()))

    def test_unclassified_items_route_to_needs_triage(self) -> None:
        self.assertEqual(compute_status(READINESS_READY, True, True), STATUS_NEEDS_TRIAGE)

    def test_repository_gate_task_note_is_byte_stable_with_the_manifest(self) -> None:
        # All 11 blockers of the M0 gate are open: the computed note must equal
        # the manifest's own Readiness Note so a converged world does not churn.
        gate = next(item for item in DATA["items"] if item["key"] == "CTR-E01-F08-T01")
        open_blockers = {b for b in gate["blocked_by"] if isinstance(b, str)}
        readiness, note = compute_readiness(gate, open_blockers)
        self.assertEqual(readiness, READINESS_BLOCKED)
        self.assertEqual(note, gate["fields"]["Readiness Note"])

    def test_repository_taxonomy_window_starts_at_m0(self) -> None:
        states = {row["key"]: "open" for row in DATA["taxonomy"]["milestones"]}
        self.assertEqual(current_milestone_key(states), "M0")
        self.assertEqual(ready_window(states), {"M0", "M1"})


class DesiredStateTests(unittest.TestCase):
    def window(self) -> set[str]:
        return {"M0", "M1"}

    def titles(self) -> dict[str, str]:
        return {row["key"]: row["title"] for row in SYNC_MILESTONE_ROWS}

    def test_unblocked_in_window_item_is_ready_and_status_ready(self) -> None:
        desired = compute_desired_state(sync_item(key="CTR-T00"), {}, self.window(), self.titles())
        self.assertFalse(desired["uncertain"])
        self.assertEqual(desired["readiness"], READINESS_READY)
        self.assertEqual(desired["status"], STATUS_READY)
        self.assertTrue(desired["in_window"])
        self.assertEqual(desired["milestone_title"], "M0 Foundations")

    def test_out_of_window_ready_item_is_backlog_status(self) -> None:
        desired = compute_desired_state(
            sync_item(key="CTR-T00", milestone="M2"), {}, self.window(), self.titles()
        )
        self.assertEqual(desired["readiness"], READINESS_READY)
        self.assertEqual(desired["status"], STATUS_BACKLOG)

    def test_an_item_without_a_milestone_is_out_of_window(self) -> None:
        desired = compute_desired_state(
            sync_item(key="CTR-T00", milestone=None), {}, self.window(), self.titles()
        )
        self.assertEqual(desired["status"], STATUS_BACKLOG)

    def test_open_blocker_yields_blocked_desired_state(self) -> None:
        item = sync_item(key="CTR-T01", blocked_by=["CTR-T00"])
        desired = compute_desired_state(
            item, {"CTR-T00": "open"}, self.window(), self.titles()
        )
        self.assertEqual(desired["readiness"], READINESS_BLOCKED)
        self.assertEqual(desired["status"], STATUS_BACKLOG)
        self.assertEqual(desired["open_blockers"], ["CTR-T00"])

    def test_unknown_blocker_state_is_uncertain(self) -> None:
        item = sync_item(key="CTR-T01", blocked_by=["CTR-T404"])
        desired = compute_desired_state(item, {}, self.window(), self.titles())
        self.assertTrue(desired["uncertain"])
        self.assertIn("CTR-T404", desired["reason"])

    def test_labels_carry_the_computed_mirrors(self) -> None:
        item = sync_item(key="CTR-T00", labels=["type:task", "status:backlog", "priority:p1"])
        desired = compute_desired_state(item, {}, self.window(), self.titles())
        labels = desired_labels(item, desired["status"], desired["priority"], set(SYNC_TAXONOMY_LABELS))
        self.assertIn("status:ready", labels)
        self.assertIn("priority:p0", labels)
        self.assertNotIn("status:backlog", labels)
        self.assertNotIn("priority:p1", labels)

    def test_mirror_labels_cover_the_human_statuses(self) -> None:
        self.assertEqual(mirror_labels("In progress", None), ["status:in-progress"])


class NotePolicyTests(unittest.TestCase):
    def test_blocked_always_writes_the_deterministic_note(self) -> None:
        self.assertEqual(
            desired_note("stale", READINESS_BLOCKED, "Blocked by {CTR-T00}"),
            "Blocked by {CTR-T00}",
        )
        self.assertIsNone(desired_note("Blocked by {CTR-T00}", READINESS_BLOCKED, "Blocked by {CTR-T00}"))

    def test_ready_clears_the_note(self) -> None:
        self.assertEqual(desired_note("old", READINESS_READY, ""), "")
        self.assertIsNone(desired_note("", READINESS_READY, ""))

    def test_needs_input_keeps_a_human_note(self) -> None:
        self.assertIsNone(desired_note("Waiting on legal", READINESS_NEEDS_INPUT, "Needs input: needs:adr"))

    def test_needs_input_fills_an_empty_note(self) -> None:
        self.assertEqual(
            desired_note("", READINESS_NEEDS_INPUT, "Needs input: needs:adr"),
            "Needs input: needs:adr",
        )


class DiffTests(unittest.TestCase):
    def base_desired(self, **overrides) -> dict:
        desired = {
            "labels": ["area:governance", "priority:p0", "scope:core", "status:backlog", "type:task"],
            "milestone_title": "M0 Foundations",
            "status": "Backlog",
            "readiness": "Blocked",
            "readiness_note": None,
            "priority": "P0",
            "level": "Task",
        }
        desired.update(overrides)
        return desired

    def project(self, item=None) -> dict:
        return fake_project([item] if item else [])

    def test_identical_state_yields_no_ops(self) -> None:
        desired = self.base_desired(readiness_note=None)
        item = dict(number=101, fields=dict(LIVE_FIELDS))
        ops = diff_item(
            desired,
            live_labels=["status:backlog", "priority:p0", "type:task", "area:governance", "scope:core"],
            live_milestone_title="M0 Foundations",
            project=self.project(item),
            project_item=item,
        )
        self.assertEqual(ops, [])

    def test_stale_mirror_is_removed_and_human_labels_survive(self) -> None:
        ops = diff_item(
            self.base_desired(),
            live_labels=["type:task", "status:ready", "wip"],
            live_milestone_title="M0 Foundations",
            project=None,
            project_item=None,
        )
        self.assertEqual(len(ops), 1)
        self.assertEqual(ops[0]["kind"], "labels")
        self.assertEqual(ops[0]["add"], ["area:governance", "priority:p0", "scope:core", "status:backlog"])
        self.assertEqual(ops[0]["remove"], ["status:ready"])
        self.assertIn("wip", ops[0]["labels"])

    def test_field_drift_produces_a_field_op(self) -> None:
        item = dict(number=101, fields=dict(LIVE_FIELDS, Readiness="Ready"))
        ops = diff_item(
            self.base_desired(),
            live_labels=["type:task", "status:backlog", "priority:p0", "area:governance", "scope:core"],
            live_milestone_title="M0 Foundations",
            project=self.project(item),
            project_item=item,
        )
        self.assertEqual(
            ops, [{"kind": "field", "field": "Readiness", "from": "Ready", "to": "Blocked"}]
        )

    def test_milestone_drift_produces_a_milestone_op(self) -> None:
        ops = diff_item(
            self.base_desired(),
            live_labels=["type:task", "status:backlog", "priority:p0", "area:governance", "scope:core"],
            live_milestone_title=None,
            project=None,
            project_item=None,
        )
        self.assertEqual(
            ops, [{"kind": "milestone", "from": None, "to": "M0 Foundations"}]
        )

    def test_a_missing_milestone_desire_never_removes_one(self) -> None:
        ops = diff_item(
            self.base_desired(milestone_title=None),
            live_labels=["type:task", "status:backlog", "priority:p0", "area:governance", "scope:core"],
            live_milestone_title="M0 Foundations",
            project=None,
            project_item=None,
        )
        self.assertEqual(ops, [])

    def test_an_issue_absent_from_the_project_is_added_then_populated(self) -> None:
        item = dict(number=101, fields=dict(LIVE_FIELDS))
        ops = diff_item(
            self.base_desired(),
            live_labels=["type:task", "status:backlog", "priority:p0", "area:governance", "scope:core"],
            live_milestone_title="M0 Foundations",
            project=self.project(item),
            project_item=None,
        )
        self.assertEqual(ops[0]["kind"], "add-to-project")
        self.assertEqual([op["kind"] for op in ops[1:]], ["field"] * 4)
        self.assertEqual(
            [op["field"] for op in ops[1:]],
            ["Status", "Readiness", "Priority", "Level"],
        )


def sync_world_items() -> list[dict]:
    return [sync_item(key="CTR-T00"), sync_item(key="CTR-T01", blocked_by=["CTR-T00"])]


class SyncRunTests(unittest.TestCase):
    def test_dry_run_writes_nothing_and_reports_would_write(self) -> None:
        client = standard_client()
        # The live blocker closed: CTR-T01 should become Ready, and its live
        # board row already matches except the Status field.
        client.issues[100]["state"] = "closed"
        client.project["items"][0]["fields"]["Readiness"] = "Ready"
        client.project["items"][0]["fields"]["Readiness Note"] = ""

        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=False)

        self.assertTrue(report["dry_run"])
        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["would_write"], 2)
        self.assertEqual(report["counts"]["changes_needed"], 2)
        self.assertEqual(len(client.calls), 3)  # reads only
        kinds = {change["kind"] for change in report["changes"]}
        self.assertEqual(kinds, {"labels", "field"})

    def test_apply_writes_and_a_second_run_writes_nothing(self) -> None:
        client = standard_client()
        client.issues[100]["state"] = "closed"
        data = sync_manifest_fixture(sync_world_items())

        first = sync_manifest(data, client, apply=True)
        # labels (status mirror swap) + Status + Readiness + Readiness Note.
        self.assertEqual(first["counts"]["written"], 4)
        self.assertEqual(first["counts"]["errors"], 0)
        self.assertTrue(first["changes"][0]["applied"])

        second = sync_manifest(data, client, apply=True)
        self.assertEqual(second["counts"]["written"], 0)
        self.assertEqual(second["counts"]["skipped_identical"], 1)

    def test_write_cap_limits_writes_and_reports_the_remainder(self) -> None:
        client = standard_client()
        client.issues[100]["state"] = "closed"
        data = sync_manifest_fixture(sync_world_items())

        report = sync_manifest(data, client, apply=True, max_writes=1)
        self.assertEqual(report["counts"]["written"], 1)
        self.assertEqual(report["counts"]["beyond_cap"], 3)
        self.assertTrue(report["counts"]["capped"])
        deferred = [change for change in report["changes"] if not change["applied"]]
        self.assertEqual(len(deferred), 3)

    def test_dry_run_reports_beyond_cap_informationally(self) -> None:
        client = standard_client()
        client.issues[100]["state"] = "closed"
        data = sync_manifest_fixture(sync_world_items())
        report = sync_manifest(data, client, apply=False, max_writes=1)
        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["would_write"], 4)
        self.assertEqual(report["counts"]["beyond_cap"], 3)
        self.assertFalse(report["counts"]["capped"])

    def test_verified_done_items_never_get_a_state_write(self) -> None:
        client = standard_client()
        data = sync_manifest_fixture(
            [sync_item(key="CTR-T00", auto_close=True), sync_item(key="CTR-T01", blocked_by=["CTR-T00"])]
        )
        report = sync_manifest(data, client, apply=True)
        self.assertEqual(report["counts"]["state_writes_disabled"], 1)
        self.assertEqual(client.issues[100]["state"], "open")
        self.assertFalse(
            any(call[0] == "update_state" for call in client.calls if isinstance(call, tuple))
        )

    def test_uncertain_items_are_skipped_and_reported(self) -> None:
        client = standard_client()
        del client.issues[100]  # the blocker has no live issue
        data = sync_manifest_fixture(sync_world_items())
        report = sync_manifest(data, client, apply=True)
        self.assertEqual(report["counts"]["uncertain"], 1)
        self.assertIn("blocker state unknown", report["uncertain_items"][0]["reason"])
        self.assertIn("CTR-T00", report["uncertain_items"][0]["reason"])
        self.assertEqual(report["counts"]["written"], 0)

    def test_a_human_status_is_kept_not_downgraded(self) -> None:
        client = standard_client()
        client.issues[100]["state"] = "closed"
        client.project["items"][0]["fields"]["Status"] = "In progress"
        data = sync_manifest_fixture(sync_world_items())
        report = sync_manifest(data, client, apply=False)
        self.assertEqual(report["counts"]["human_status_kept"], 1)
        labels_change = next(c for c in report["changes"] if c["kind"] == "labels")
        self.assertIn("status:in-progress", labels_change["labels"])
        self.assertNotIn("status:ready", labels_change["labels"])
        status_ops = [c for c in report["changes"] if c.get("field") == "Status"]
        self.assertEqual(status_ops, [])

    def test_a_closed_issue_is_left_alone(self) -> None:
        client = standard_client()
        client.issues[100]["state"] = "closed"
        client.issues[101]["state"] = "closed"
        data = sync_manifest_fixture(sync_world_items())
        report = sync_manifest(data, client, apply=True)
        self.assertEqual(report["counts"]["skipped_closed"], 2)
        self.assertEqual(report["counts"]["written"], 0)

    def test_an_unreadable_project_degrades_to_issues_only(self) -> None:
        client = UnreadableProjectClient(
            issues=[
                sync_issue(100, "CTR-T00", ["type:task", "status:ready"]),
                sync_issue(101, "CTR-T01", ["type:task", "status:backlog"]),
            ],
            milestones=SYNC_MILESTONES,
            project=None,
        )
        data = sync_manifest_fixture(sync_world_items())
        report = sync_manifest(data, client, apply=True)
        self.assertIn("forbidden", report["project_error"])
        self.assertIsNone(report["project"])
        self.assertEqual(report["counts"]["written"], 2)  # one label fix per item
        self.assertEqual({change["kind"] for change in report["changes"]}, {"labels"})
        self.assertFalse(
            any(call[0] == "set_project_field" for call in client.calls if isinstance(call, tuple))
        )

    def test_report_shape_carries_the_required_counts(self) -> None:
        client = standard_client()
        report = sync_manifest(
            sync_manifest_fixture(sync_world_items()),
            client,
            apply=False,
        )
        for key in (
            "items_examined",
            "changes_needed",
            "written",
            "skipped_identical",
            "would_write",
            "beyond_cap",
            "errors",
        ):
            self.assertIn(key, report["counts"])
        self.assertEqual(report["org"], "octo-org")
        self.assertEqual(report["repo"], "octo-repo")
        self.assertEqual(report["current_milestone"], "M0")
        self.assertEqual(report["ready_window"], ["M0", "M1"])
        self.assertEqual(report["milestone_states_unknown"], [])
        self.assertEqual(report["project"]["title"], "Sync Board")

    def test_a_marker_claimed_by_two_issues_marks_the_item_uncertain(self) -> None:
        client = standard_client(
            issues=[
                sync_issue(100, "CTR-T00", ["type:task", "status:backlog"]),
                sync_issue(102, "CTR-T00", ["type:task", "status:backlog"]),
                sync_issue(101, "CTR-T01", ["type:task", "status:backlog"]),
            ]
        )
        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=True)

        self.assertEqual(report["counts"]["uncertain"], 2)
        self.assertEqual(report["counts"]["written"], 0)
        reasons = {entry["key"]: entry["reason"] for entry in report["uncertain_items"]}
        # The item whose marker is ambiguous is uncertain, and so is the item
        # blocked on it: an ambiguous blocker state is an unknown blocker state.
        self.assertIn("claimed by multiple issues", reasons["CTR-T00"])
        self.assertIn("#100", reasons["CTR-T00"])
        self.assertIn("#102", reasons["CTR-T00"])
        self.assertIn("blocker state unknown", reasons["CTR-T01"])

    def test_a_body_with_multiple_markers_marks_every_claimed_item_uncertain(self) -> None:
        client = standard_client()
        client.issues[101]["body"] = "<!-- ctr-key: CTR-T01 -->\n<!-- ctr-key: CTR-T00 -->\n"
        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=True)

        self.assertEqual(report["counts"]["written"], 0)
        reasons = {entry["key"]: entry["reason"] for entry in report["uncertain_items"]}
        self.assertEqual(set(reasons), {"CTR-T00", "CTR-T01"})
        self.assertIn("multiple ctr-key markers", reasons["CTR-T00"])
        self.assertIn("multiple ctr-key markers", reasons["CTR-T01"])

    def test_a_repeated_identical_marker_in_one_body_is_not_ambiguous(self) -> None:
        client = standard_client()
        client.issues[100]["body"] = "<!-- ctr-key: CTR-T00 -->\n<!-- ctr-key: CTR-T00 -->\n"
        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=False)
        self.assertEqual(report["counts"]["uncertain"], 0)

    def test_an_unclassified_item_keeps_a_human_status(self) -> None:
        client = standard_client(
            project_items=[
                dict(number=100, fields=dict(LIVE_FIELDS, Status="In progress")),
                dict(number=101, fields=dict(LIVE_FIELDS)),
            ]
        )
        client.issues[100]["labels"] = ["area:governance", "scope:core", "status:backlog"]
        data = sync_manifest_fixture(
            [
                # The manifest item itself carries no type: label → unclassified.
                sync_item(key="CTR-T00", labels=["area:governance", "scope:core", "status:backlog"]),
                sync_item(key="CTR-T01", blocked_by=["CTR-T00"]),
            ]
        )
        report = sync_manifest(data, client, apply=False)

        self.assertEqual(report["counts"]["human_status_kept"], 1)
        status_ops = [c for c in report["changes"] if c.get("field") == "Status"]
        self.assertEqual(status_ops, [])  # never downgraded to Needs triage
        labels_change = next(
            c for c in report["changes"] if c["kind"] == "labels" and c["key"] == "CTR-T00"
        )
        self.assertIn("status:in-progress", labels_change["labels"])

    def test_unknown_milestone_states_make_window_items_uncertain(self) -> None:
        client = FakeGitHubClient(
            issues=[
                sync_issue(100, "CTR-T00", ["type:task", "status:backlog"]),
                sync_issue(101, "CTR-T01", ["type:task", "status:backlog"]),
            ],
            milestones=[],  # no live milestone matches any taxonomy title
            project=[dict(number=101, fields=dict(LIVE_FIELDS))],
        )
        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=True)

        self.assertEqual(report["counts"]["uncertain"], 2)
        self.assertEqual(report["counts"]["written"], 0)
        for entry in report["uncertain_items"]:
            self.assertIn("milestone state unknown: M0", entry["reason"])
        self.assertEqual(report["milestone_states_unknown"], ["M0", "M1", "M2"])
        self.assertEqual(report["ready_window"], [])

    def test_an_unknown_next_milestone_does_not_uncertain_known_window_items(self) -> None:
        # M1's live title is missing, but both items sit in M0, whose state is
        # known: current is pinned at M0, so their window membership is certain.
        milestones = [row for row in SYNC_MILESTONES if row["title"] != "M1 Vertical slice"]
        client = FakeGitHubClient(
            issues=[
                sync_issue(100, "CTR-T00", ["type:task", "status:backlog"]),
                sync_issue(101, "CTR-T01", ["type:task", "status:backlog"]),
            ],
            milestones=milestones,
            project=[dict(number=101, fields=dict(LIVE_FIELDS))],
        )
        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=True)
        self.assertEqual(report["counts"]["uncertain"], 0)
        self.assertEqual(report["milestone_states_unknown"], ["M1"])

    def test_three_claimants_on_one_marker(self) -> None:
        # #100 is the first-seen claimant, #102 trips the ambiguity guard and
        # #103 would be re-inserted by the else branch of the old code. The
        # downstream item's live board says Ready, so the old open-blocker
        # derivation would have produced Readiness/note write ops.
        client = standard_client(
            issues=[
                sync_issue(100, "CTR-T00", ["type:task", "status:backlog"], state="closed"),
                sync_issue(102, "CTR-T00", ["type:task", "status:backlog"]),
                sync_issue(103, "CTR-T00", ["type:task", "status:backlog"]),
                sync_issue(101, "CTR-T01", ["type:task", "status:backlog"]),
            ],
            project_items=[
                dict(number=101, fields=dict(LIVE_FIELDS, Readiness="Ready", **{"Readiness Note": ""}))
            ],
        )
        report = sync_manifest(sync_manifest_fixture(sync_world_items()), client, apply=True)

        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["changes_needed"], 0)
        reasons = {entry["key"]: entry["reason"] for entry in report["uncertain_items"]}
        # Every claimant — including the first-seen closed one — is listed.
        self.assertIn("claimed by multiple issues", reasons["CTR-T00"])
        for number in ("#100", "#102", "#103"):
            self.assertIn(number, reasons["CTR-T00"])
        # The downstream blocked item is uncertain, with no derived write plan.
        self.assertIn("blocker state unknown", reasons["CTR-T01"])
        self.assertFalse(
            any(c.get("field") in ("Status", "Readiness") for c in report["changes"])
        )

    def test_multi_marker_body_overlapping_single_marker_claimant(self) -> None:
        # #100 claims CTR-T00 alone; #104's body claims CTR-T01 and CTR-T00.
        # The single-marker claimant must not be used for CTR-T00.
        client = standard_client(
            issues=[
                sync_issue(100, "CTR-T00", ["type:task", "status:backlog"], state="closed"),
                sync_issue(101, "CTR-T01", ["type:task", "status:backlog"]),
                sync_issue(105, "CTR-T02", ["type:task", "status:backlog"]),
            ]
        )
        client.issues[101]["body"] = "<!-- ctr-key: CTR-T01 -->\n<!-- ctr-key: CTR-T00 -->\n"
        data = sync_manifest_fixture(
            [
                sync_item(key="CTR-T00"),
                sync_item(key="CTR-T01", blocked_by=["CTR-T00"]),
                sync_item(key="CTR-T02", blocked_by=["CTR-T00"]),
            ]
        )
        report = sync_manifest(data, client, apply=True)

        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["changes_needed"], 0)
        reasons = {entry["key"]: entry["reason"] for entry in report["uncertain_items"]}
        self.assertEqual(set(reasons), {"CTR-T00", "CTR-T01", "CTR-T02"})
        self.assertIn("multiple ctr-key markers", reasons["CTR-T00"])
        # CTR-T02 is blocked only by CTR-T00: the closed claimant must not
        # yield a "blocker closed" state, let alone a Ready write plan.
        self.assertIn("blocker state unknown", reasons["CTR-T02"])
        self.assertFalse(
            any(c.get("field") in ("Status", "Readiness") for c in report["changes"])
        )

    def test_earlier_unknown_milestone_makes_later_items_uncertain(self) -> None:
        # M0's live title is missing (unknown) while M1 is closed and M2 open:
        # the unknown M0 could be open, which would put M2 outside the window.
        # The old code derived a window and could write Ready; fail closed.
        milestones = [
            {"title": "M1 Vertical slice", "number": 2, "state": "closed"},
            {"title": "M2 Workflows and models", "number": 3, "state": "open"},
        ]
        client = FakeGitHubClient(
            issues=[sync_issue(100, "CTR-T00", ["type:task", "status:backlog"])],
            milestones=milestones,
            project=[dict(number=100, fields=dict(LIVE_FIELDS))],
        )
        data = sync_manifest_fixture([sync_item(key="CTR-T00", milestone="M2")])
        report = sync_manifest(data, client, apply=True)

        self.assertEqual(report["counts"]["uncertain"], 1)
        self.assertIn("M0", report["uncertain_items"][0]["reason"])
        self.assertEqual(report["counts"]["written"], 0)
        self.assertEqual(report["counts"]["changes_needed"], 0)
        self.assertEqual(report["milestone_states_unknown"], ["M0"])


class MarkerKeyTests(unittest.TestCase):
    def test_marker_keys_returns_every_distinct_marker_in_order(self) -> None:
        body = "<!-- ctr-key: CTR-B -->\n<!-- ctr-key: CTR-A -->\n<!-- ctr-key: CTR-B -->"
        self.assertEqual(marker_keys(body), ["CTR-B", "CTR-A"])

    def test_marker_keys_is_empty_without_a_marker(self) -> None:
        self.assertEqual(marker_keys("no marker"), [])
        self.assertEqual(marker_keys(None), [])

    def test_marker_key_still_reads_the_first_marker(self) -> None:
        self.assertEqual(marker_key("x\n<!-- ctr-key: CTR-A -->\n"), "CTR-A")
        self.assertIsNone(marker_key("no marker"))


class WindowUncertaintyTests(unittest.TestCase):
    ORDERED = ["M0", "M1", "M2"]

    def test_an_unknown_own_milestone_state_is_uncertain(self) -> None:
        reason = window_uncertainty(
            "M1", {"M0": "closed", "M1": "unknown", "M2": "open"}, self.ORDERED
        )
        self.assertIn("milestone state unknown: M1", reason)

    def test_an_unknown_predecessor_blocks_the_current_milestone_derivation(self) -> None:
        reason = window_uncertainty(
            "M2", {"M0": "closed", "M1": "unknown", "M2": "open"}, self.ORDERED
        )
        self.assertIn("M1", reason)
        self.assertIn("current milestone", reason)

    def test_an_earlier_open_milestone_pins_the_window_deterministically(self) -> None:
        # M0 open: current is M0 no matter what M1 is, so an M2 item is
        # deterministically outside the window and never uncertain.
        self.assertIsNone(
            window_uncertainty("M2", {"M0": "open", "M1": "unknown", "M2": "open"}, self.ORDERED)
        )

    def test_an_unknown_before_a_known_open_pin_is_uncertain(self) -> None:
        # M0 could be open (current M0, window M0/M1) or closed (current M1,
        # window M1/M2); the M2 item can be inside or outside, so no write.
        reason = window_uncertainty(
            "M2", {"M0": "unknown", "M1": "open", "M2": "open"}, self.ORDERED
        )
        self.assertIn("M0", reason)
        self.assertIn("current milestone", reason)

    def test_an_unknown_earlier_milestone_fails_closed_for_later_items(self) -> None:
        # M0 unknown: it could be open, which would pin current below M2's
        # window, so an M2 item must be uncertain, not Ready.
        reason = window_uncertainty(
            "M2", {"M0": "unknown", "M1": "closed", "M2": "open"}, self.ORDERED
        )
        self.assertIn("M0", reason)
        self.assertIn("current milestone", reason)

    def test_fully_known_states_never_add_uncertainty(self) -> None:
        self.assertIsNone(
            window_uncertainty("M1", {"M0": "open", "M1": "open", "M2": "closed"}, self.ORDERED)
        )
        self.assertIsNone(
            window_uncertainty("M1", {"M0": "closed", "M1": "closed", "M2": "open"}, self.ORDERED)
        )

    def test_an_item_without_a_milestone_is_never_window_uncertain(self) -> None:
        self.assertIsNone(window_uncertainty(None, {}, self.ORDERED))


class ProjectFieldsReadTests(unittest.TestCase):
    @staticmethod
    def transport_with_board(board: dict):
        calls: list = []

        def transport(method: str, url: str, payload: dict | None):
            calls.append((method, url, payload))
            return {"data": {"organization": {"projectV2": board}}}

        return transport, calls

    def board(self, has_next_page: bool) -> dict:
        return {
            "id": "PV_board",
            "number": 7,
            "title": "Sync Board",
            "fields": {
                "pageInfo": {"hasNextPage": has_next_page, "endCursor": "CURSOR"},
                "nodes": [
                    {
                        "__typename": "ProjectV2SingleSelectField",
                        "id": "F_status",
                        "name": "Status",
                        "options": [{"id": "O_ready", "name": "Ready"}],
                    },
                    {"__typename": "ProjectV2Field", "id": "F_note", "name": "Readiness Note"},
                ],
            },
            "items": {"pageInfo": {"hasNextPage": False}, "nodes": []},
        }

    def test_a_truncated_fields_connection_fails_closed(self) -> None:
        transport, calls = self.transport_with_board(self.board(has_next_page=True))
        client = GitHubClient("t", "org", "repo", request=transport)
        with self.assertRaises(GitHubError):
            client.get_project(number=7)
        self.assertEqual(len(calls), 1)
        variables = calls[0][2]["variables"]
        self.assertEqual(variables["number"], 7)

    def test_a_complete_fields_page_is_read_whole(self) -> None:
        transport, _ = self.transport_with_board(self.board(has_next_page=False))
        client = GitHubClient("t", "org", "repo", request=transport)
        project = client.get_project(number=7)
        self.assertEqual(set(project["fields"]), {"Status", "Readiness Note"})
        self.assertEqual(
            project["fields"]["Status"]["options"], [{"id": "O_ready", "name": "Ready"}]
        )
        self.assertEqual(project["fields"]["Readiness Note"]["type"], "text")
        self.assertEqual(project["items"], [])


class CrashPathReportTests(unittest.TestCase):
    def sync_args(self, manifest_path: Path, report_path: Path):
        return build_parser().parse_args(
            ["sync", "--manifest", str(manifest_path), "--report", str(report_path)]
        )

    def test_an_unexpected_crash_writes_a_partial_report_and_reraises(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = Path(directory) / "manifest.json"
            manifest_path.write_text(json.dumps(fresh()), encoding="utf-8")
            report_path = Path(directory) / "sync-report.json"
            args = self.sync_args(manifest_path, report_path)
            env = {k: v for k, v in os.environ.items() if k not in ("GITHUB_TOKEN", "GH_TOKEN")}
            env["GITHUB_TOKEN"] = "test-token"
            with mock.patch.dict(os.environ, env, clear=True):
                with mock.patch("ctr_plan.sync_manifest", side_effect=RuntimeError("boom")):
                    with self.assertRaises(RuntimeError):
                        _command_sync(args)
            report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertTrue(report["partial"])
        self.assertIn("boom", report["error"])
        self.assertTrue(report["dry_run"])
        self.assertEqual(report["kind"], "readiness-sync")
        self.assertEqual(report["issue"], "issue:242")

    def test_a_github_failure_writes_the_error_report_and_exits_two(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = Path(directory) / "manifest.json"
            manifest_path.write_text(json.dumps(fresh()), encoding="utf-8")
            report_path = Path(directory) / "sync-report.json"
            args = self.sync_args(manifest_path, report_path)
            env = {k: v for k, v in os.environ.items() if k not in ("GITHUB_TOKEN", "GH_TOKEN")}
            env["GITHUB_TOKEN"] = "test-token"
            with mock.patch.dict(os.environ, env, clear=True):
                with mock.patch(
                    "ctr_plan.sync_manifest", side_effect=GitHubError("api down")
                ):
                    code = _command_sync(args)
            report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertEqual(code, 2)
        self.assertTrue(report["partial"])
        self.assertIn("api down", report["error"])


class SyncCommandLineTests(unittest.TestCase):
    def test_sync_without_a_token_fails_closed(self) -> None:
        env = dict(os.environ)
        env.pop("GITHUB_TOKEN", None)
        env.pop("GH_TOKEN", None)
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "ctr_plan.py"),
                "sync",
                "--no-report-file",
            ],
            capture_output=True,
            text=True,
            check=False,
            env=env,
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("GITHUB_TOKEN", result.stderr)


if __name__ == "__main__":
    unittest.main()
