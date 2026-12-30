"""Verify path-filtered non-required workflows stay closed over workspace dependencies.

These offline checks fail closed when a new transitive workspace dependency is added
without updating a path-filtered workflow, or when a path-filtered workflow is promoted
to a required status check in the branch-protection ruleset export.
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
RULESET_EXPORT = ROOT / ".github/rulesets/main-protection.json"
DEPENDENCY_SECTIONS = ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")
SHARED_ROOT_INPUTS = {
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
    "turbo.json",
    ".node-version",
    ".npmrc",
    "patches/**",
}


def load_workspace_manifests(root: Path = ROOT) -> tuple[dict[str, str], dict[str, dict]]:
    dirs: dict[str, str] = {}
    manifests: dict[str, dict] = {}
    for pattern in ("apps/*/package.json", "packages/*/package.json"):
        for path in sorted(root.glob(pattern)):
            manifest = json.loads(path.read_text(encoding="utf-8"))
            name = manifest["name"]
            dirs[name] = path.parent.relative_to(root).as_posix()
            manifests[name] = manifest
    return dirs, manifests


def workspace_closure(targets: tuple[str, ...], manifests: dict[str, dict]) -> set[str]:
    selected: set[str] = set()
    pending = list(targets)
    while pending:
        name = pending.pop()
        if name in selected:
            continue
        selected.add(name)
        manifest = manifests[name]
        for section in DEPENDENCY_SECTIONS:
            for dependency, version in manifest.get(section, {}).items():
                if str(version).startswith("workspace:"):
                    pending.append(dependency)
    return selected


def missing_path_patterns(
    declared_paths: set[str],
    targets: tuple[str, ...],
    dirs: dict[str, str],
    manifests: dict[str, dict],
    extra_required: set[str],
) -> set[str]:
    required = set(SHARED_ROOT_INPUTS) | set(extra_required)
    for pkg in workspace_closure(targets, manifests):
        required.add(f"{dirs[pkg]}/**")
    return required - declared_paths


def required_status_contexts(export_path: Path = RULESET_EXPORT) -> set[str]:
    export = json.loads(export_path.read_text(encoding="utf-8"))
    contexts: set[str] = set()
    for rule in export.get("rules", []):
        if rule.get("type") == "required_status_checks":
            for check in rule.get("parameters", {}).get("required_status_checks", []):
                contexts.add(check["context"])
    if not contexts:
        raise ValueError(f"{export_path} defines no required status check contexts")
    return contexts


def workflow_triggers(doc: dict) -> dict:
    return doc.get("on", doc.get(True, {}))


def overlapping_required_checks(doc: dict, required_contexts: set[str]) -> set[str]:
    job_names = {
        job.get("name", job_id)
        for job_id, job in (doc.get("jobs") or {}).items()
        if isinstance(job, dict)
    }
    return job_names & required_contexts


class WorkflowPathClosureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.dirs, cls.manifests = load_workspace_manifests()
        cls.required_contexts = required_status_contexts()

    def _assert_workflow_closure(
        self,
        workflow_relpath: str,
        targets: tuple[str, ...],
        extra_required: set[str],
    ) -> None:
        doc = yaml.safe_load((ROOT / workflow_relpath).read_text(encoding="utf-8"))
        triggers = workflow_triggers(doc)
        self.assertIn("workflow_dispatch", triggers, f"{workflow_relpath} must allow manual runs")
        for event in ("pull_request", "push"):
            event_cfg = triggers.get(event)
            self.assertIsInstance(event_cfg, dict, f"{workflow_relpath} {event} must configure paths")
            declared = set(event_cfg.get("paths") or [])
            missing = missing_path_patterns(
                declared,
                targets,
                self.dirs,
                self.manifests,
                extra_required | {workflow_relpath},
            )
            self.assertEqual(missing, set(), f"{workflow_relpath} {event} missing paths: {missing}")
        overlap = overlapping_required_checks(doc, self.required_contexts)
        self.assertEqual(
            overlap,
            set(),
            f"path-filtered workflow {workflow_relpath} must not own required checks: {overlap}",
        )

    def test_evidence_operator_paths_cover_full_dependency_closure(self) -> None:
        self._assert_workflow_closure(
            ".github/workflows/evidence-operator.yml",
            ("@ctr/evidence", "@ctr/db"),
            {"fixtures/evidence/**", "schemas/**"},
        )

    def test_queue_reference_paths_cover_full_dependency_closure(self) -> None:
        self._assert_workflow_closure(
            ".github/workflows/queue-reference.yml",
            ("@ctr/worker", "@ctr/api"),
            {"schemas/**"},
        )

    def test_queue_reference_allows_a_bounded_localstack_pull_window(self) -> None:
        doc = yaml.safe_load((ROOT / ".github/workflows/queue-reference.yml").read_text("utf-8"))
        step = next(
            step
            for step in doc["jobs"]["reference"]["steps"]
            if step.get("name") == "Install dependencies, build and start LocalStack"
        )
        run = step["run"]
        self.assertIn("timeout 300s docker pull localstack/localstack:4.2.0", run)

    def test_negative_control_detects_missing_transitive_workspace_dependency(self) -> None:
        dirs = dict(self.dirs)
        manifests = {k: dict(v) for k, v in self.manifests.items()}
        dirs["@ctr/new-shared"] = "packages/new-shared"
        manifests["@ctr/new-shared"] = {"name": "@ctr/new-shared", "dependencies": {}}
        manifests["@ctr/db"] = {
            **manifests["@ctr/db"],
            "dependencies": {
                **manifests["@ctr/db"].get("dependencies", {}),
                "@ctr/new-shared": "workspace:*",
            },
        }
        doc = yaml.safe_load((ROOT / ".github/workflows/evidence-operator.yml").read_text("utf-8"))
        declared = set(workflow_triggers(doc)["pull_request"]["paths"])
        missing = missing_path_patterns(
            declared,
            ("@ctr/evidence", "@ctr/db"),
            dirs,
            manifests,
            {"fixtures/evidence/**", "schemas/**", ".github/workflows/evidence-operator.yml"},
        )
        self.assertEqual(missing, {"packages/new-shared/**"})

    def test_negative_control_detects_required_check_overlap(self) -> None:
        doc = yaml.safe_load((ROOT / ".github/workflows/queue-reference.yml").read_text("utf-8"))
        promoted_required = self.required_contexts | {"Real local queue and Temporal handoff"}
        self.assertEqual(
            overlapping_required_checks(doc, promoted_required),
            {"Real local queue and Temporal handoff"},
        )

    def test_negative_control_rejects_empty_required_status_contexts(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            empty_export = Path(tmpdir) / "empty-ruleset.json"
            empty_export.write_text(json.dumps({"rules": []}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "no required status check contexts"):
                required_status_contexts(empty_export)


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
