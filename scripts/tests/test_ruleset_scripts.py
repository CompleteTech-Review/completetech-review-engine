"""Offline regression tests for the main-protection ruleset scripts.

A fake `gh` on PATH serves fixtures from a temp directory, records every call and
stores any write payload. Nothing here talks to GitHub. The fake applies `--jq`
filters with the real `jq`, so the scripts' own filters are exercised.
"""

from __future__ import annotations

import copy
import io
import json
import os
import shutil
import stat
import subprocess
import tempfile
import textwrap
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import check_required_checks  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]
EXPORT = REPO_ROOT / ".github/rulesets/main-protection.json"
WORKFLOWS = REPO_ROOT / ".github/workflows"
CHECK_SCRIPT = REPO_ROOT / "scripts/check-ruleset.sh"
APPLY_SCRIPT = REPO_ROOT / "scripts/apply-ruleset.sh"
CURRENT_REPO = "CompleteTech-Review/completetech-review-engine"
LIVE_ID = 26424543

FAKE_GH = textwrap.dedent(
    """\
    #!/usr/bin/env bash
    # Fake gh for offline tests. Fixtures live in $FAKE_GH_STATE.
    set -euo pipefail
    state="$FAKE_GH_STATE"
    printf '%s\\n' "$*" >>"$state/calls.log"
    if [ "${1:-}" != api ]; then
      echo "fake gh: unsupported command: $*" >&2
      exit 2
    fi
    shift
    method=GET
    endpoint=""
    jq_filter=""
    input=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --method) method="$2"; shift 2 ;;
        --jq) jq_filter="$2"; shift 2 ;;
        --input) input="$2"; shift 2 ;;
        --paginate) shift ;;
        *) endpoint="$1"; shift ;;
      esac
    done
    if [ "$method" = GET ]; then
      case "$endpoint" in
        repos/*/rulesets) base="$state/list" ;;
        repos/*/rulesets/*) base="$state/ruleset-${endpoint##*/}" ;;
        repos/*/rules/branches/main) base="$state/branch-rules" ;;
        *) echo "fake gh: no fixture for $endpoint" >&2; exit 1 ;;
      esac
      if [ -e "$base.error" ]; then
        echo "HTTP 500: fixture error for $endpoint" >&2
        exit 1
      fi
      if [ ! -f "$base.json" ]; then
        echo "HTTP 404: no fixture for $endpoint" >&2
        exit 1
      fi
      if [ -n "$jq_filter" ]; then
        jq -r "$jq_filter" "$base.json"
      else
        cat "$base.json"
      fi
    else
      cp "$input" "$state/payload.json"
      echo '{"id": 26424543, "name": "main-protection", "enforcement": "active"}'
    fi
    """
)


def load_export(path: Path = EXPORT) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


class RulesetScriptTestCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = Path(tempfile.mkdtemp(prefix="ruleset-tests-"))
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        self.state = tmp / "state"
        self.state.mkdir()
        bindir = tmp / "bin"
        bindir.mkdir()
        fake = bindir / "gh"
        fake.write_text(FAKE_GH, encoding="utf-8")
        fake.chmod(fake.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        self.tmp = tmp

        self.env = {k: v for k, v in os.environ.items() if k != "REPO"}
        self.env["PATH"] = f"{bindir}{os.pathsep}{self.env.get('PATH', '')}"
        self.env["FAKE_GH_STATE"] = str(self.state)

        # Default live state: exactly the export, plus the fields GitHub returns.
        self.set_live(self.live_from(load_export()))
        self.set_list([{"id": LIVE_ID, "name": "main-protection"}])
        self.set_branch_rules(load_export()["rules"])

    # fixture helpers -----------------------------------------------------
    def live_from(self, export: dict) -> dict:
        live = copy.deepcopy(export)
        live["id"] = LIVE_ID
        live["enforcement"] = "active"
        live.setdefault("bypass_actors", [])
        return live

    def set_live(self, live: dict, ruleset_id: int = LIVE_ID) -> None:
        (self.state / f"ruleset-{ruleset_id}.json").write_text(json.dumps(live), encoding="utf-8")

    def set_branch_rules(self, rules: list[dict]) -> None:
        (self.state / "branch-rules.json").write_text(json.dumps(rules), encoding="utf-8")

    def set_list(self, entries: list[dict]) -> None:
        (self.state / "list.json").write_text(json.dumps(entries), encoding="utf-8")

    def set_error(self, name: str) -> None:
        (self.state / f"{name}.error").write_text("", encoding="utf-8")

    def write_export(self, export: dict) -> Path:
        path = self.tmp / "export.json"
        path.write_text(json.dumps(export), encoding="utf-8")
        return path

    # runners -------------------------------------------------------------
    def run_script(self, script: Path, *args: str, env: dict | None = None) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["bash", str(script), *args],
            cwd=REPO_ROOT,
            env=env if env is not None else self.env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    def calls(self) -> list[str]:
        log = self.state / "calls.log"
        return log.read_text(encoding="utf-8").splitlines() if log.exists() else []

    def writes(self) -> list[str]:
        return [c for c in self.calls() if "--method" in c]

    def payload(self) -> dict:
        return json.loads((self.state / "payload.json").read_text(encoding="utf-8"))


class CheckRulesetTests(RulesetScriptTestCase):
    def test_passes_when_live_matches_export(self) -> None:
        result = self.run_script(CHECK_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("ruleset main-protection is active, applies to main, and matches the export.", result.stdout)
        self.assertIn("ok   required_linear_history", result.stdout)

    def test_fails_when_enforcement_is_not_active(self) -> None:
        for state in ("evaluate", "disabled"):
            with self.subTest(enforcement=state):
                live = self.live_from(load_export())
                live["enforcement"] = state
                self.set_live(live)
                result = self.run_script(CHECK_SCRIPT)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"enforcement is '{state}', expected 'active'", result.stderr)

    def test_fails_when_list_call_errors(self) -> None:
        self.set_error("list")
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not list rulesets", result.stderr)
        self.assertNotIn("is not present", result.stderr)

    def test_fails_when_ruleset_is_absent(self) -> None:
        self.set_list([])
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ruleset main-protection is not present", result.stderr)

    def test_fails_when_name_is_duplicated(self) -> None:
        self.set_list([{"id": LIVE_ID, "name": "main-protection"}, {"id": 7, "name": "main-protection"}])
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("2 rulesets named main-protection", result.stderr)

    def test_fails_when_detail_read_errors(self) -> None:
        self.set_error(f"ruleset-{LIVE_ID}")
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not read ruleset", result.stderr)

    def test_fails_when_a_required_check_is_renamed(self) -> None:
        live = self.live_from(load_export())
        for rule in live["rules"]:
            if rule["type"] == "required_status_checks":
                rule["parameters"]["required_status_checks"][0]["context"] = "Lint, typecheck, test"
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("required checks differ from the export", result.stderr)
        self.assertIn("Lint, typecheck, test", result.stderr)

    def test_fails_when_a_rule_is_removed(self) -> None:
        live = self.live_from(load_export())
        live["rules"] = [r for r in live["rules"] if r["type"] != "required_linear_history"]
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule required_linear_history is not active", result.stderr)

    def test_fails_when_ruleset_excludes_main(self) -> None:
        # Enforcement, checks and rule types all still match, but main is excluded.
        live = self.live_from(load_export())
        live["conditions"] = {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": ["refs/heads/main"]}}
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("may not apply to main", result.stderr)

    def test_fails_when_ruleset_targets_another_branch_type(self) -> None:
        live = self.live_from(load_export())
        live["target"] = "push"
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("may not apply to main", result.stderr)

    def test_fails_when_effective_rules_on_main_lack_a_check(self) -> None:
        rules = load_export()["rules"]
        for rule in rules:
            if rule["type"] == "required_status_checks":
                rule["parameters"]["required_status_checks"] = rule["parameters"]["required_status_checks"][1:]
        self.set_branch_rules(rules)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("is not enforced on main", result.stderr)

    def test_fails_when_effective_rules_on_main_are_unreadable(self) -> None:
        self.set_error("branch-rules")
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not read effective rules on main", result.stderr)

    def test_expected_checks_are_derived_from_the_export(self) -> None:
        # The export gains a required check the live ruleset does not have. The check
        # must fail, which shows the expectation is read from the export, not hardcoded.
        export = load_export()
        for rule in export["rules"]:
            if rule["type"] == "required_status_checks":
                rule["parameters"]["required_status_checks"].append({"context": "Extra gate"})
        export_path = self.write_export(export)
        result = self.run_script(CHECK_SCRIPT, str(export_path))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Extra gate", result.stderr)

    def test_missing_export_fails(self) -> None:
        result = self.run_script(CHECK_SCRIPT, str(self.tmp / "absent.json"))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ruleset export not found", result.stderr)

    def test_default_repo_is_the_current_repository(self) -> None:
        result = self.run_script(CHECK_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        for call in self.calls():
            self.assertIn(f"repos/{CURRENT_REPO}/", call)
        self.assertEqual(self.writes(), [])


class ApplyRulesetTests(RulesetScriptTestCase):
    def test_fails_before_any_write_when_list_errors(self) -> None:
        self.set_error("list")
        result = self.run_script(APPLY_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("nothing was written", result.stderr)
        self.assertEqual(self.writes(), [])
        self.assertFalse((self.state / "payload.json").exists())

    def test_refuses_duplicate_names_without_writing(self) -> None:
        self.set_list([{"id": 1, "name": "main-protection"}, {"id": 2, "name": "main-protection"}])
        result = self.run_script(APPLY_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.writes(), [])

    def test_creates_when_absent_with_explicit_empty_bypass_actors(self) -> None:
        self.set_list([])
        result = self.run_script(APPLY_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        writes = self.writes()
        self.assertEqual(len(writes), 1)
        self.assertIn(f"POST", writes[0])
        self.assertIn(f"repos/{CURRENT_REPO}/rulesets", writes[0])
        payload = self.payload()
        self.assertIn("bypass_actors", payload)
        self.assertEqual(payload["bypass_actors"], [])

    def test_updates_existing_ruleset_by_id(self) -> None:
        result = self.run_script(APPLY_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        writes = self.writes()
        self.assertEqual(len(writes), 1)
        self.assertIn("PUT", writes[0])
        self.assertIn(f"repos/{CURRENT_REPO}/rulesets/{LIVE_ID}", writes[0])

    def test_sends_empty_bypass_actors_even_when_export_omits_it(self) -> None:
        export = load_export()
        del export["bypass_actors"]
        result = self.run_script(APPLY_SCRIPT, str(self.write_export(export)))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.payload()["bypass_actors"], [])

    def test_payload_keeps_export_policy_values_unchanged(self) -> None:
        export = load_export()
        result = self.run_script(APPLY_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = self.payload()
        expected = copy.deepcopy(export)
        expected["bypass_actors"] = []
        self.assertEqual(payload, expected)
        pr_rule = next(r for r in payload["rules"] if r["type"] == "pull_request")
        self.assertIs(pr_rule["parameters"]["require_extra_approval_for_unattributed_changes"], True)
        self.assertEqual(pr_rule["parameters"]["allowed_merge_methods"], ["merge", "squash", "rebase"])
        self.assertEqual(pr_rule["parameters"]["required_approving_review_count"], 0)

    def test_rejects_export_for_another_ruleset_name(self) -> None:
        export = load_export()
        export["name"] = "some-other-ruleset"
        result = self.run_script(APPLY_SCRIPT, str(self.write_export(export)))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not define ruleset main-protection", result.stderr)
        self.assertEqual(self.calls(), [])

    def test_default_repo_is_the_current_repository(self) -> None:
        result = self.run_script(APPLY_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        for call in self.calls():
            self.assertIn(f"repos/{CURRENT_REPO}/", call)


class RepositoryExportTests(unittest.TestCase):
    """The committed export must record the live values read on 2026-11-09."""

    def test_export_pins_the_current_live_policy(self) -> None:
        export = load_export()
        self.assertEqual(export["enforcement"], "active")
        self.assertEqual(export["bypass_actors"], [])
        pr_rule = next(r for r in export["rules"] if r["type"] == "pull_request")
        params = pr_rule["parameters"]
        self.assertIs(params["require_extra_approval_for_unattributed_changes"], True)
        self.assertEqual(params["allowed_merge_methods"], ["merge", "squash", "rebase"])
        self.assertEqual(params["required_approving_review_count"], 0)
        self.assertFalse(params["require_code_owner_review"])
        self.assertEqual(
            sorted(r["type"] for r in export["rules"]),
            sorted(
                [
                    "deletion",
                    "non_fast_forward",
                    "required_linear_history",
                    "pull_request",
                    "required_status_checks",
                ]
            ),
        )


class RequiredChecksTests(unittest.TestCase):
    """check_required_checks.py: export contexts must be produced by workflows."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="required-checks-tests-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.workflows = self.tmp / "workflows"
        shutil.copytree(WORKFLOWS, self.workflows)
        self.export = self.tmp / "export.json"
        shutil.copy(EXPORT, self.export)

    def run_check(self) -> tuple[int, str]:
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = check_required_checks.main(
                ["--export", str(self.export), "--workflows", str(self.workflows)]
            )
        return code, buf.getvalue()

    def edit_workflow(self, name: str, old: str, new: str) -> None:
        path = self.workflows / name
        text = path.read_text(encoding="utf-8")
        self.assertIn(old, text, f"fixture edit target missing in {name}")
        path.write_text(text.replace(old, new, 1), encoding="utf-8")

    def test_repository_workflows_produce_every_required_check(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = check_required_checks.main(["--export", str(EXPORT), "--workflows", str(WORKFLOWS)])
        self.assertEqual(code, 0, buf.getvalue())
        self.assertIn("required checks match the workflow job names.", buf.getvalue())

    def test_renamed_job_fails_the_comparison(self) -> None:
        self.edit_workflow("ci.yml", "name: Lint, typecheck, test, build", "name: Lint and test")
        code, out = self.run_check()
        self.assertEqual(code, 1)

    def test_path_filtered_pull_request_workflow_fails(self) -> None:
        self.edit_workflow(
            "ci.yml",
            "  pull_request:\n  push:",
            "  pull_request:\n    paths: ['apps/**']\n  push:",
        )
        code, _ = self.run_check()
        self.assertEqual(code, 1)

    def test_conditional_producer_fails(self) -> None:
        self.edit_workflow(
            "ci.yml",
            "  workflow-lint:\n    name: Workflow lint\n",
            "  workflow-lint:\n    name: Workflow lint\n    if: github.event_name == 'push'\n",
        )
        code, _ = self.run_check()
        self.assertEqual(code, 1)

    def test_push_only_workflow_does_not_satisfy_a_required_check(self) -> None:
        # Only a pull_request-triggered job can satisfy a required check.
        (self.workflows / "ci.yml").write_text(
            textwrap.dedent(
                """\
                name: CI
                on:
                  push:
                    branches: [main]
                jobs:
                  verify:
                    name: Lint, typecheck, test, build
                    runs-on: ubuntu-latest
                    steps: [{run: "true"}]
                """
            ),
            encoding="utf-8",
        )
        code, _ = self.run_check()
        self.assertEqual(code, 1)

    def test_export_without_required_checks_fails(self) -> None:
        export = load_export()
        for rule in export["rules"]:
            if rule["type"] == "required_status_checks":
                rule["parameters"]["required_status_checks"] = []
        self.export.write_text(json.dumps(export), encoding="utf-8")
        code, _ = self.run_check()
        self.assertEqual(code, 1)

    def test_matrix_job_names_expand_like_github(self) -> None:
        job = {"name": "Analyze TypeScript", "strategy": {"matrix": {"language": ["typescript"]}}}
        self.assertEqual(
            check_required_checks.job_check_names("analyze", job),
            ["Analyze TypeScript (typescript)"],
        )
        templated = {"name": "Build ${{ matrix.os }}", "strategy": {"matrix": {"os": ["linux", "mac"]}}}
        self.assertEqual(
            check_required_checks.job_check_names("build", templated),
            ["Build linux", "Build mac"],
        )

    def test_unsupported_matrix_forms_fail_hard(self) -> None:
        job = {"name": "X", "strategy": {"matrix": {"include": [{"a": 1}]}}}
        with self.assertRaises(check_required_checks.CheckError):
            check_required_checks.job_check_names("x", job)


if __name__ == "__main__":
    unittest.main()
