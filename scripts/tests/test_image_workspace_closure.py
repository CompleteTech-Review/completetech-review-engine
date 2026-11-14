"""Check workspace resolution and the selected build graph in each image context.

Legacy pnpm deploy resolves copied workspace manifests beyond its selected target.
An unrelated copied app can therefore make deployment fail when its workspace
dependency's manifest is absent. These are source checks, not Docker build proof.
"""

from __future__ import annotations

import json
import re
import shlex
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SECTIONS = ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")


def manifest_copies_before_install(text: str) -> set[str]:
    copies = set()
    for line in text.splitlines():
        if line.startswith("RUN ") and "pnpm install" in line:
            break
        if not line.startswith("COPY "):
            continue
        words = shlex.split(line)
        if any(word.startswith("--from=") for word in words):
            continue
        for source in words[1:-1]:
            if source.endswith("/package.json"):
                copies.add(source)
    return copies


def missing_workspace_manifests(manifests: dict[str, dict]) -> set[tuple[str, str]]:
    missing = set()
    for name, manifest in manifests.items():
        for section in SECTIONS:
            for dependency, version in manifest.get(section, {}).items():
                if version.startswith("workspace:") and dependency not in manifests:
                    missing.add((name, dependency))
    return missing


def runtime_closure(target: str, manifests: dict[str, dict]) -> set[str]:
    selected = set()
    pending = [target]
    while pending:
        name = pending.pop()
        if name in selected:
            continue
        selected.add(name)
        manifest = manifests[name]
        for section in ("dependencies", "optionalDependencies"):
            for dependency, version in manifest.get(section, {}).items():
                if version.startswith("workspace:"):
                    pending.append(dependency)
    return selected


class ImageWorkspaceClosureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.paths = {}
        cls.manifests = {}
        for pattern in ("apps/*/package.json", "packages/*/package.json"):
            for path in ROOT.glob(pattern):
                manifest = json.loads(path.read_text(encoding="utf-8"))
                cls.paths[manifest["name"]] = path.relative_to(ROOT).as_posix()
                cls.manifests[manifest["name"]] = manifest

    def image_manifests(self, text: str) -> dict[str, dict]:
        copied = manifest_copies_before_install(text)
        return {
            name: manifest
            for name, manifest in self.manifests.items()
            if self.paths[name] in copied
        }

    def test_every_image_context_can_resolve_all_copied_workspace_manifests(self) -> None:
        for app in ("api", "web", "worker"):
            with self.subTest(app=app):
                text = (ROOT / "apps" / app / "Dockerfile").read_text(encoding="utf-8")
                manifests = self.image_manifests(text)
                self.assertIn(f"@ctr/{app}", manifests)
                self.assertEqual(missing_workspace_manifests(manifests), set())

    def test_selected_runtime_dependencies_have_source_and_build_steps(self) -> None:
        for app in ("api", "web", "worker"):
            with self.subTest(app=app):
                text = (ROOT / "apps" / app / "Dockerfile").read_text(encoding="utf-8")
                closure = runtime_closure(f"@ctr/{app}", self.manifests)
                build_steps = set(re.findall(r"pnpm\s+--filter\s+(\S+)\s+build\b", text))
                self.assertTrue(closure <= build_steps, closure - build_steps)
                source_copies = set()
                for line in text.splitlines():
                    if line.startswith("COPY "):
                        words = shlex.split(line)
                        if not any(word.startswith("--from=") for word in words):
                            source_copies.update(words[1:-1])
                for name in closure:
                    directory = str(Path(self.paths[name]).parent)
                    self.assertIn(directory, source_copies, name)

    def test_removing_review_manifest_detects_the_observed_deploy_regression(self) -> None:
        for app in ("api", "web"):
            with self.subTest(app=app):
                text = (ROOT / "apps" / app / "Dockerfile").read_text(encoding="utf-8")
                manifests = self.image_manifests(text)
                manifests.pop("@ctr/review", None)
                self.assertIn(
                    ("@ctr/worker", "@ctr/review"), missing_workspace_manifests(manifests)
                )

    def test_removing_github_app_manifest_detects_admission_dependency(self) -> None:
        for app in ("api", "web", "worker"):
            with self.subTest(app=app):
                text = (ROOT / "apps" / app / "Dockerfile").read_text(encoding="utf-8")
                manifests = self.image_manifests(text)
                manifests.pop("@ctr/github-app", None)
                self.assertIn(
                    ("@ctr/worker", "@ctr/github-app"), missing_workspace_manifests(manifests)
                )

    def test_new_copied_app_dependency_cannot_silently_escape_the_check(self) -> None:
        manifests = {"@ctr/app": {"dependencies": {"@ctr/new": "workspace:*"}}}
        self.assertEqual(missing_workspace_manifests(manifests), {("@ctr/app", "@ctr/new")})


if __name__ == "__main__":
    unittest.main()
