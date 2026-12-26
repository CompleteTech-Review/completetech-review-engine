"""Offline regression tests for the main-protection ruleset scripts.

A fake `gh` on PATH serves fixtures from a temp directory, records every call and
stores any write payload. Nothing here talks to GitHub. The fake applies `--jq`
filters with the real `jq`, so the scripts' own filters are exercised.
"""

from __future__ import annotations

import copy
import io
import itertools
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import textwrap
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import yaml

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


def dump_workflow(workflow: dict) -> str:
    # Hundreds of mutations round-trip the entire workflow through the real guard.
    dumper = getattr(yaml, "CSafeDumper", yaml.SafeDumper)
    return yaml.dump(workflow, Dumper=dumper, sort_keys=False)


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

    def mutate_live_rule(self, rule_type: str, key: str, value: object) -> None:
        """Set one parameter of the live rule of `rule_type` and save the live ruleset."""
        live = self.live_from(load_export())
        for rule in live["rules"]:
            if rule["type"] == rule_type:
                rule["parameters"][key] = value
        self.set_live(live)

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
        self.assertIn("target or conditions differ from the export", result.stderr)

    def test_fails_when_ruleset_targets_another_branch_type(self) -> None:
        live = self.live_from(load_export())
        live["target"] = "push"
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("may not apply to main", result.stderr)
        self.assertIn('actual   target: "push"', result.stderr)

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

    # Full drift: every field the export declares must equal the live value.
    def test_fails_when_a_bypass_actor_is_added(self) -> None:
        live = self.live_from(load_export())
        live["bypass_actors"] = [{"actor_id": 5, "actor_type": "OrganizationAdmin", "bypass_mode": "always"}]
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("bypass_actors: export [] live", result.stderr)

    # Live bypass_actors must be an array. GitHub omits or nulls it for callers without
    # write access, so an absent, null or malformed value must fail, never read as [].
    def test_fails_when_live_bypass_actors_is_absent(self) -> None:
        live = self.live_from(load_export())
        del live["bypass_actors"]
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no bypass_actors array", result.stderr)
        self.assertIn('"<absent>"', result.stderr)
        self.assertNotIn("matches the export", result.stdout)

    def test_fails_when_live_bypass_actors_is_null(self) -> None:
        live = self.live_from(load_export())
        live["bypass_actors"] = None
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no bypass_actors array", result.stderr)
        self.assertIn("null", result.stderr)

    def test_fails_when_live_bypass_actors_is_malformed(self) -> None:
        for malformed in ("none", {"actor_id": 5}, 0):
            with self.subTest(value=malformed):
                live = self.live_from(load_export())
                live["bypass_actors"] = malformed
                self.set_live(live)
                result = self.run_script(CHECK_SCRIPT)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("no bypass_actors array", result.stderr)

    def test_passes_with_explicit_empty_live_bypass_actors(self) -> None:
        live = self.live_from(load_export())
        live["bypass_actors"] = []
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_export_without_bypass_key_defaults_to_empty_and_still_compares_live(self) -> None:
        export = load_export()
        del export["bypass_actors"]
        export_path = self.write_export(export)
        # Live [] matches the defaulted expectation.
        result = self.run_script(CHECK_SCRIPT, str(export_path))
        self.assertEqual(result.returncode, 0, result.stderr)
        # A live bypass actor still fails against the defaulted expectation.
        live = self.live_from(load_export())
        live["bypass_actors"] = [{"actor_id": 5, "actor_type": "OrganizationAdmin", "bypass_mode": "always"}]
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT, str(export_path))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("bypass_actors: export [] live", result.stderr)

    def test_fails_when_unattributed_changes_flag_flips(self) -> None:
        self.mutate_live_rule("pull_request", "require_extra_approval_for_unattributed_changes", False)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule pull_request.require_extra_approval_for_unattributed_changes: export true live false", result.stderr)

    def test_fails_when_approval_count_changes(self) -> None:
        self.mutate_live_rule("pull_request", "required_approving_review_count", 3)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule pull_request.required_approving_review_count: export 0 live 3", result.stderr)

    def test_fails_when_strict_up_to_date_policy_is_turned_off(self) -> None:
        live = self.live_from(load_export())
        for rule in live["rules"]:
            if rule["type"] == "required_status_checks":
                rule["parameters"]["strict_required_status_checks_policy"] = False
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule required_status_checks.strict_required_status_checks_policy: export true live false", result.stderr)

    def test_fails_when_merge_methods_are_narrowed(self) -> None:
        self.mutate_live_rule("pull_request", "allowed_merge_methods", ["squash", "rebase"])
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule pull_request.allowed_merge_methods", result.stderr)

    def test_fails_when_required_reviewers_are_added(self) -> None:
        self.mutate_live_rule("pull_request", "required_reviewers", [{"type": "User"}])
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule pull_request.required_reviewers", result.stderr)

    def test_fails_when_an_extra_rule_type_is_added(self) -> None:
        live = self.live_from(load_export())
        live["rules"].append({"type": "creation"})
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rule types: export", result.stderr)

    def test_passes_when_only_server_keys_and_array_order_differ(self) -> None:
        live = self.live_from(load_export())
        live.update({"node_id": "RRS_x", "created_at": "2026-11-03T04:59:22Z", "_links": {"self": {"href": "x"}}})
        for rule in live["rules"]:
            if rule["type"] == "pull_request":
                rule["parameters"]["allowed_merge_methods"] = list(reversed(rule["parameters"]["allowed_merge_methods"]))
        self.set_live(live)
        result = self.run_script(CHECK_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)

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
        self.assertIn("resolve manually", result.stderr)
        self.assertEqual(self.writes(), [])

    def test_creates_when_absent_with_explicit_empty_bypass_actors(self) -> None:
        self.set_list([])
        result = self.run_script(APPLY_SCRIPT)
        self.assertEqual(result.returncode, 0, result.stderr)
        writes = self.writes()
        self.assertEqual(len(writes), 1)
        self.assertIn("POST", writes[0])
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
        self.assertEqual(params["required_reviewers"], [])
        self.assertEqual(params["dismissal_restriction"], {"enabled": False, "allowed_actors": []})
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
    """check_required_checks.py: required contexts must be produced on PRs into main."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="required-checks-tests-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.workflows = self.tmp / "workflows"
        shutil.copytree(WORKFLOWS, self.workflows)
        self.export = self.tmp / "export.json"
        shutil.copy(EXPORT, self.export)

    def run_check(self) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = check_required_checks.main(
                ["--export", str(self.export), "--workflows", str(self.workflows)]
            )
        return code, out.getvalue(), err.getvalue()

    def edit_workflow(self, name: str, old: str, new: str) -> None:
        path = self.workflows / name
        text = path.read_text(encoding="utf-8")
        self.assertIn(old, text, f"fixture edit target missing in {name}")
        path.write_text(text.replace(old, new, 1), encoding="utf-8")

    def ci_verify_name(self) -> str:
        return "    name: Lint, typecheck, test, build\n"

    def ci_workflow_lint_name(self) -> str:
        return "    name: Workflow lint\n"

    def assert_verify_workflow_rejected(self, workflow: dict) -> None:
        (self.workflows / "ci.yml").write_text(dump_workflow(workflow), encoding="utf-8")
        code, _, err = self.run_check()
        self.assertEqual(code, 1, err)
        self.assertIn("Lint, typecheck, test, build", err)

    def test_verify_aggregate_status_matrix(self) -> None:
        workflow = yaml.safe_load((self.workflows / "ci.yml").read_text())
        step = workflow["jobs"]["verify"]["steps"][0]
        statuses = ("success", "failure", "cancelled", "skipped", "", "unexpected", None)
        for core, ingress, latency, policy in itertools.product(statuses, repeat=4):
            with self.subTest(verify_core=core, durable_ingress=ingress, finite_latency=latency, policy=policy):
                env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin")}
                if core is not None:
                    env["VERIFY_CORE_RESULT"] = core
                if ingress is not None:
                    env["DURABLE_INGRESS_RESULT"] = ingress
                if latency is not None:
                    env["DURABLE_INGRESS_LATENCY_RESULT"] = latency
                if policy is not None:
                    env["POLICY_EXAMPLES_RESULT"] = policy
                result = subprocess.run(
                    ["bash", "-e", "-o", "pipefail", "-c", step["run"]], env=env, check=False
                )
                self.assertEqual(result.returncode == 0, core == ingress == latency == policy == "success")

    def test_verify_aggregate_rejects_relaxed_controls(self) -> None:
        path = self.workflows / "ci.yml"
        original = path.read_text(encoding="utf-8")
        changes = [
            (
                "  verify:\n    name: Lint, typecheck, test, build\n    needs: [verify-core, durable-ingress, durable-ingress-latency, policy-examples]\n    if: ${{ always() }}\n",
                "  verify:\n    name: Lint, typecheck, test, build\n    needs: [verify-core, durable-ingress, durable-ingress-latency, policy-examples]\n",
            ),
            (
                "  verify:\n    name: Lint, typecheck, test, build\n    needs: [verify-core, durable-ingress, durable-ingress-latency, policy-examples]\n    if: ${{ always() }}\n",
                "  verify:\n    name: Lint, typecheck, test, build\n    needs: [verify-core, durable-ingress, durable-ingress-latency, policy-examples]\n    if: ${{ success() }}\n",
            ),
            ("    needs: [verify-core, durable-ingress, durable-ingress-latency, policy-examples]", "    needs: [verify-core]"),
            ("    needs: [verify-core, durable-ingress, durable-ingress-latency, policy-examples]", "    needs: [durable-ingress]"),
            (
                'test "$VERIFY_CORE_RESULT" = success && test "$DURABLE_INGRESS_RESULT" = success',
                'test "$VERIFY_CORE_RESULT" = success || test "$DURABLE_INGRESS_RESULT" = success',
            ),
            ("${{ needs.verify-core.result }}", "success"),
            ("${{ needs.durable-ingress.result }}", "success"),
            (
                "  verify:\n    name: Lint, typecheck, test, build\n",
                "  verify:\n    name: Lint, typecheck, test, build\n    continue-on-error: true\n",
            ),
            (
                "    name: Core lint, typecheck, test, build\n",
                "    name: Core lint, typecheck, test, build\n    if: false\n",
            ),
            (
                "    name: Core lint, typecheck, test, build\n",
                "    name: Core lint, typecheck, test, build\n    continue-on-error: true\n",
            ),
            (
                "    name: Core lint, typecheck, test, build\n",
                "    name: Core lint, typecheck, test, build\n    strategy: {matrix: {x: [1]}}\n",
            ),
            (
                "    name: Core lint, typecheck, test, build\n",
                "    name: Core lint, typecheck, test, build\n    uses: ./reusable.yml\n",
            ),
            (
                "    name: Core lint, typecheck, test, build\n",
                "    name: Core lint, typecheck, test, build\n    needs: workflow-lint\n",
            ),
            (
                "    # Ubuntu 24.04 provides PostgreSQL 16 packages used by the ingress fixture.\n"
                "    runs-on: ubuntu-24.04\n",
                "    # Ubuntu 24.04 provides PostgreSQL 16 packages used by the ingress fixture.\n"
                "    runs-on: ${{ fromJSON(needs.route.outputs.ctr-cpu) }}\n",
            ),
            (
                "    name: Core lint, typecheck, test, build\n",
                "    name: Core lint, typecheck, test, build\n    services:\n      localstack:\n        image: localstack/localstack:4.2.0\n",
            ),
            (
                "    name: Durable ingress integration\n",
                "    name: Durable ingress integration\n    if: false\n",
            ),
            (
                "    name: Durable ingress integration\n",
                "    name: Durable ingress integration\n    continue-on-error: true\n",
            ),
            (
                "    name: Durable ingress integration\n",
                "    name: Durable ingress integration\n    strategy: {matrix: {x: [1]}}\n",
            ),
            (
                "    name: Durable ingress integration\n",
                "    name: Durable ingress integration\n    uses: ./reusable.yml\n",
            ),
            (
                "    name: Durable ingress integration\n",
                "    name: Durable ingress integration\n    needs: verify-core\n",
            ),
            ("      - name: Unit tests\n", "      - name: Unit tests\n        if: false\n"),
            ("      - name: Unit tests\n", "      - name: Unit tests\n        continue-on-error: true\n"),
            ("          CTR_DB_CORE_PARTITION: '1'\n", ""),
            ("CTR_DB_CORE_PARTITION: '1'", "CTR_DB_CORE_PARTITION: '0'"),
            ("if: ${{ env.INGRESS_PROFILE == 'direct' }}", "if: false"),
            ("      - name: Local SQS contract\n", "      - name: Local SQS contract\n        continue-on-error: true\n"),
            (
                "      - name: Joined durable ingress integration\n",
                "      - name: Joined durable ingress integration\n        if: false\n",
            ),
            (
                "      - name: Joined durable ingress integration\n",
                "      - name: Joined durable ingress integration\n        continue-on-error: true\n",
            ),
        ]
        for old, new in changes:
            with self.subTest(change=new):
                self.assertIn(old, original)
                path.write_text(original.replace(old, new, 1), encoding="utf-8")
                code, _, err = self.run_check()
                self.assertEqual(code, 1, err)
                self.assertIn("Lint, typecheck, test, build", err)
        path.write_text(original, encoding="utf-8")

    def test_verify_aggregate_rejects_each_missing_duplicate_or_masked_need(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        aggregate = original["jobs"]["verify"]
        for need in aggregate["needs"]:
            for duplicate in (False, True):
                with self.subTest(need=need, duplicate=duplicate):
                    workflow = copy.deepcopy(original)
                    needs = workflow["jobs"]["verify"]["needs"]
                    needs.append(need) if duplicate else needs.remove(need)
                    self.assert_verify_workflow_rejected(workflow)
        for variable in aggregate["steps"][0]["env"]:
            with self.subTest(masked_result=variable):
                workflow = copy.deepcopy(original)
                workflow["jobs"]["verify"]["steps"][0]["env"][variable] = "success"
                self.assert_verify_workflow_rejected(workflow)

    def test_policy_prerequisite_rejects_validation_and_policy_mutations(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for mutation in ("drop", "duplicate", "skip", "weaken", "dynamic", "conditional_job", "masked_job", "drop_opa"):
            with self.subTest(mutation=mutation):
                workflow = copy.deepcopy(original)
                job = workflow["jobs"]["policy-examples"]
                steps = job["steps"]
                validation = next(step for step in steps if step["name"] == "Validate webhook queue module")
                if mutation == "drop":
                    steps.remove(validation)
                elif mutation == "duplicate":
                    steps.append(copy.deepcopy(validation))
                elif mutation == "skip":
                    validation["if"] = "${{ false }}"
                elif mutation == "weaken":
                    validation["continue-on-error"] = True
                elif mutation == "dynamic":
                    validation["run"] = "${{ inputs.validation_command }}"
                elif mutation == "conditional_job":
                    job["if"] = "${{ false }}"
                elif mutation == "masked_job":
                    job["continue-on-error"] = True
                else:
                    steps.pop()
                self.assert_verify_workflow_rejected(workflow)

    def test_verify_prerequisites_reject_routing_or_added_dependencies(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for job_id in original["jobs"]["verify"]["needs"]:
            with self.subTest(job=job_id, mutation="route dependency"):
                workflow = copy.deepcopy(original)
                workflow["jobs"][job_id]["needs"] = "route"
                self.assert_verify_workflow_rejected(workflow)
            with self.subTest(job=job_id, mutation="routed runner"):
                workflow = copy.deepcopy(original)
                workflow["jobs"][job_id]["runs-on"] = "${{ fromJSON(needs.route.outputs.ctr-cpu) }}"
                self.assert_verify_workflow_rejected(workflow)

    def test_core_requires_review_app_permission_probe_tests(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        steps = original["jobs"]["verify-core"]["steps"]
        index = next(i for i, step in enumerate(steps) if step["name"] == "Review app permission probe tests")
        self.assertEqual(steps[index - 1]["name"], "Typecheck")
        self.assertEqual(steps[index + 1]["name"], "Unit tests")
        self.assertEqual(steps[index]["run"], "node --test scripts/review-planning-permissions.test.mjs")
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)
        for mutation in ("drop", "change"):
            with self.subTest(mutation=mutation):
                workflow = copy.deepcopy(original)
                candidate = workflow["jobs"]["verify-core"]["steps"]
                if mutation == "drop":
                    candidate.pop(index)
                else:
                    candidate[index]["run"] = "true"
                self.assert_verify_workflow_rejected(workflow)

    def test_planner_probe_step_is_required_and_exact(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        steps = original["jobs"]["verify-core"]["steps"]
        index = next(i for i, step in enumerate(steps) if step["name"] == "Planner permission probe tests")
        self.assertEqual(steps[index - 1]["name"], "Unit tests")
        self.assertEqual(steps[index + 1]["name"], "Build")
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)
        for mutation in ("remove", "command", "skip", "move"):
            with self.subTest(mutation=mutation):
                workflow = copy.deepcopy(original)
                candidate = workflow["jobs"]["verify-core"]["steps"]
                if mutation == "remove":
                    candidate.pop(index)
                elif mutation == "command":
                    candidate[index]["run"] = "true"
                elif mutation == "skip":
                    candidate[index]["if"] = "${{ false }}"
                else:
                    candidate[index], candidate[index + 1] = candidate[index + 1], candidate[index]
                self.assert_verify_workflow_rejected(workflow)

    def test_core_cache_rejects_broader_keys_and_restore_prefixes(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        steps = original["jobs"]["verify-core"]["steps"]
        cache_index = next(i for i, step in enumerate(steps) if step["name"] == "Restore Turborepo cache")
        cache = steps[cache_index]["with"]
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)
        for field in ("key", "restore-keys"):
            for boundary in ("runner.os", ".node-version", "pnpm-lock.yaml", "tsconfig.base.json", "eslint.config.mjs"):
                with self.subTest(field=field, boundary=boundary):
                    workflow = copy.deepcopy(original)
                    candidate = workflow["jobs"]["verify-core"]["steps"][cache_index]["with"]
                    self.assertIn(boundary, cache[field])
                    candidate[field] = cache[field].replace(boundary, "missing-boundary")
                    self.assert_verify_workflow_rejected(workflow)
        for extra in ("turbo-verify-v2-", "turbo-verify-v2-${{ runner.os }}-"):
            with self.subTest(extra_restore=extra):
                workflow = copy.deepcopy(original)
                candidate = workflow["jobs"]["verify-core"]["steps"][cache_index]["with"]
                candidate["restore-keys"] += extra + "\n"
                self.assert_verify_workflow_rejected(workflow)
        prefixes = cache["restore-keys"].splitlines()
        self.assertEqual(len(prefixes), 2)
        for replacement in (prefixes[0] + "\n", prefixes[1] + "\n", "\n".join(reversed(prefixes)) + "\n"):
            with self.subTest(restore_order=replacement):
                workflow = copy.deepcopy(original)
                workflow["jobs"]["verify-core"]["steps"][cache_index]["with"]["restore-keys"] = replacement
                self.assert_verify_workflow_rejected(workflow)
        for field, old in (("key", "turbo.json"), ("key", "github.sha"), ("restore-keys", "turbo.json")):
            with self.subTest(field=field, modified=old):
                workflow = copy.deepcopy(original)
                candidate = workflow["jobs"]["verify-core"]["steps"][cache_index]["with"]
                self.assertIn(old, cache[field])
                candidate[field] = cache[field].replace(old, "other")
                self.assert_verify_workflow_rejected(workflow)
        for field in ("path", "key", "restore-keys"):
            with self.subTest(missing=field):
                workflow = copy.deepcopy(original)
                del workflow["jobs"]["verify-core"]["steps"][cache_index]["with"][field]
                self.assert_verify_workflow_rejected(workflow)

    def test_format_check_requires_content_cache_in_existing_archive(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        steps = original["jobs"]["verify-core"]["steps"]
        index = next(i for i, step in enumerate(steps) if step["name"] == "Check formatting")
        archive = next(step for step in steps if step["name"] == "Restore Turborepo cache")
        self.assertEqual(archive["with"]["path"], ".turbo/cache")
        command = steps[index]["run"]
        self.assertEqual(
            command,
            "pnpm format:check --cache --cache-strategy content --cache-location .turbo/cache/prettier-check",
        )
        for altered in (
            command.replace("content", "metadata"),
            command.replace(".turbo/cache/", ""),
            command.replace("format:check", "format"),
        ):
            with self.subTest(command=altered):
                workflow = copy.deepcopy(original)
                workflow["jobs"]["verify-core"]["steps"][index]["run"] = altered
                self.assert_verify_workflow_rejected(workflow)

    def test_verify_prerequisites_reject_command_env_and_setup_mutations(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for job_id in ("verify-core", "durable-ingress"):
            def change(edit):
                workflow = copy.deepcopy(original)
                edit(workflow["jobs"][job_id])
                self.assert_verify_workflow_rejected(workflow)

            with self.subTest(job=job_id, mutation="missing job"):
                workflow = copy.deepcopy(original)
                del workflow["jobs"][job_id]
                self.assert_verify_workflow_rejected(workflow)
            for key, value in (
                ("if", "${{ always() }}"),
                ("continue-on-error", True),
                ("strategy", {"matrix": {"x": [1]}}),
                ("needs", []),
                ("uses", "./reusable.yml"),
                ("env", {"CTR_INGRESS_INTEGRATION": "0"}),
                ("defaults", {"run": {"shell": "sh"}}),
                ("container", "node:24"),
                ("timeout-minutes", 21),
                ("runs-on", "ubuntu-latest"),
            ):
                with self.subTest(job=job_id, key=key):
                    change(lambda job: job.update({key: value}))
            for index, step in enumerate(original["jobs"][job_id]["steps"]):
                edits = [
                    lambda job: job["steps"].pop(index),
                    lambda job: job["steps"].insert(index, copy.deepcopy(step)),
                    lambda job: job["steps"][index].update({"continue-on-error": True}),
                    lambda job: job["steps"][index].update(shell="sh"),
                ]
                if "if" not in step:
                    edits.append(lambda job: job["steps"][index].update({"if": "${{ always() }}"}))
                if "run" in step:
                    edits.append(lambda job: job["steps"][index].update(run=step["run"] + " || true"))
                for mutation, edit in enumerate(edits):
                    with self.subTest(job=job_id, step=step["name"], mutation=mutation):
                        change(edit)
        # verify-core must never reintroduce services.localstack.
        workflow = copy.deepcopy(original)
        workflow["jobs"]["verify-core"]["services"] = copy.deepcopy(
            {"localstack": {"image": "localstack/localstack:4.2.0"}}
        )
        self.assert_verify_workflow_rejected(workflow)
        for job_id, wrong_profile in (("durable-ingress", "finite-send-latency"),
                                      ("durable-ingress-latency", "direct")):
            with self.subTest(job=job_id, wrong_profile=wrong_profile):
                workflow = copy.deepcopy(original)
                workflow["jobs"][job_id]["env"]["INGRESS_PROFILE"] = wrong_profile
                self.assert_verify_workflow_rejected(workflow)
        # Container lifecycle and gating env mutations must fail closed.
        for mutation, edit in (
            ("unexpected services", lambda j: j.update(services={})),
            ("unfiltered ingress install", lambda j: j["steps"][3].update(
                run=j["steps"][3]["run"].replace(" --filter @ctr/api... --filter @ctr/queue...", ""))),
            ("wrong localstack image", lambda j: j["steps"][3].update(run=j["steps"][3]["run"].replace("4.2.0", "latest"))),
            ("public localstack port", lambda j: j["steps"][4].update(run=j["steps"][4]["run"].replace("127.0.0.1:4566:4566", "4566:4566"))),
            ("missing cleanup", lambda j: j["steps"].pop()),
            ("missing SQS env", lambda j: j["steps"][5].update(env={})),
            ("missing ingress flag", lambda j: j["steps"][8]["env"].update(CTR_INGRESS_INTEGRATION="0")),
            ("missing PG bindir", lambda j: j["steps"][8]["env"].pop("CTR_TEST_PG_BINDIR")),
            ("wrong joined step id", lambda j: j["steps"][8].update(id="other-id")),
        ):
            with self.subTest(durable_ingress_mutation=mutation):
                workflow = copy.deepcopy(original)
                edit(workflow["jobs"]["durable-ingress"])
                self.assert_verify_workflow_rejected(workflow)

    def test_ingress_pull_overlap_and_failure_cleanup(self) -> None:
        workflow = yaml.safe_load((self.workflows / "ci.yml").read_text())
        script = workflow["jobs"]["durable-ingress"]["steps"][3]["run"]
        for scenario in ("success", "pull-fails", "install-fails"):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                docker = root / "docker"
                docker.write_text(textwrap.dedent("""\
                    #!/bin/bash
                    echo $$ > "$FAKE_STATE/docker-pid"
                    if [ "$SCENARIO" = pull-fails ]; then exit 42; fi
                    if [ "$SCENARIO" = install-fails ]; then exec sleep 30; fi
                    for attempt in {1..100}; do
                      [ -f "$FAKE_STATE/install-started" ] && exit 0
                      sleep 0.01
                    done
                    exit 1
                """))
                pnpm = root / "pnpm"
                pnpm.write_text(textwrap.dedent("""\
                    #!/bin/bash
                    for attempt in {1..100}; do
                      [ -f "$FAKE_STATE/docker-pid" ] && break
                      sleep 0.01
                    done
                    [ -f "$FAKE_STATE/docker-pid" ] || exit 1
                    touch "$FAKE_STATE/install-started"
                    [ "$SCENARIO" != install-fails ]
                """))
                docker.chmod(0o755)
                pnpm.chmod(0o755)
                env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}",
                       "FAKE_STATE": directory, "SCENARIO": scenario}
                result = subprocess.run(["bash", "-eo", "pipefail", "-c", script], env=env,
                                        capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode == 0, scenario == "success", result.stderr)
                pid = int((root / "docker-pid").read_text())
                with self.assertRaises(ProcessLookupError):
                    os.kill(pid, 0)

    def test_ingress_failure_checkpoint_steps_are_exact(self) -> None:
        path = self.workflows / "ci.yml"
        original = path.read_text(encoding="utf-8")
        prefix, marker, suffix = original.partition(
            "      - name: Validate sanitized ingress failure checkpoints\n"
        )
        self.assertTrue(marker)
        body, sep, tail = suffix.partition("\n  verify:\n")
        self.assertTrue(sep)
        subject = marker + body
        changes = [
            ("if: ${{ failure() && steps.joined-ingress.outcome == 'failure' }}", "if: ${{ failure() }}"),
            ("if: ${{ failure() && steps.joined-ingress.outcome == 'failure' }}", "if: ${{ always() }}"),
            ("        if: ${{ failure() && steps.joined-ingress.outcome == 'failure' }}\n", ""),
            ("id: validate-ingress-failure", "id: other-validator"),
            ("if: ${{ failure() && steps.validate-ingress-failure.outcome == 'success' }}", "if: ${{ failure() }}"),
            ("if: ${{ failure() && steps.validate-ingress-failure.outcome == 'success' }}", "if: ${{ always() }}"),
            ("        if: ${{ failure() && steps.validate-ingress-failure.outcome == 'success' }}\n", ""),
            ("actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9", "actions/upload-artifact@main"),
            ("name: ingress-gating-failure-${{ github.run_id }}-${{ github.run_attempt }}-${{ env.INGRESS_PROFILE }}", "name: raw-ingress"),
            (
                "${{ steps.validate-ingress-failure.outputs.staging-dir }}/${{ env.INGRESS_PROFILE }}.json",
                "${{ env.CTR_REFERENCE_FAILURE_FILE }}.${{ env.INGRESS_PROFILE }}.json",
            ),
            ("if-no-files-found: ignore", "if-no-files-found: warn"),
            ("retention-days: 3", "retention-days: 90"),
            ("retention-days: 3", "retention-days: 3\n          include-hidden-files: true"),
            (
                "      - name: Retain sanitized ingress failure checkpoints\n",
                "      - name: Retain sanitized ingress failure checkpoints\n        continue-on-error: true\n",
            ),
            (
                "          retention-days: 3",
                "          retention-days: 3\n\n      - name: After archive\n        run: 'true'",
            ),
        ]
        for old, new in changes:
            with self.subTest(change=new):
                self.assertIn(old, subject)
                path.write_text(prefix + subject.replace(old, new, 1) + sep + tail, encoding="utf-8")
                code, _, err = self.run_check()
                self.assertEqual(code, 1, err)
                self.assertIn("exact failure checkpoint", err)
        path.write_text(original, encoding="utf-8")

    def test_ingress_profiles_select_disjoint_service_files(self) -> None:
        api = REPO_ROOT / "apps/api"
        scripts = json.loads((api / "package.json").read_text())["scripts"]
        profiles = {
            "direct": "test/durable-ingress.integration.test.ts",
            "finite-send-latency": "test/durable-ingress-latency.integration.test.ts",
        }
        for profile, path in profiles.items():
            with self.subTest(profile=profile):
                self.assertTrue((api / path).is_file())
                self.assertEqual(scripts[f"test:integration:{profile}"], f"vitest run {path} --maxWorkers=1")
        local = scripts["test:integration"].split()
        self.assertEqual(local[:2], ["vitest", "run"])
        self.assertEqual(local[-1], "--maxWorkers=1")
        self.assertCountEqual(local[2:-1], [*profiles.values(), "test/ingress-fault-proxy.test.ts"])

    def test_required_aggregate_context_rejects_job_id_rename_bypass(self) -> None:
        # Renaming ci.yml:verify or ci.yml:database (or moving the display name to another
        # workflow) must fail closed instead of bypassing the aggregate contract guard.
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for job_id, bypass_id, expected_context in (
            ("verify", "verify-bypass", "Lint, typecheck, test, build"),
            ("database", "database-bypass", "Database migrations"),
        ):
            with self.subTest(job_id=job_id):
                workflow = copy.deepcopy(original)
                del workflow["jobs"][job_id]
                workflow["jobs"][bypass_id] = {
                    "name": expected_context,
                    "runs-on": "ubuntu-24.04",
                    "steps": [{"run": "true"}],
                }
                (self.workflows / "ci.yml").write_text(dump_workflow(workflow), encoding="utf-8")
                code, _, err = self.run_check()
                self.assertEqual(code, 1)
                self.assertIn(f"must be produced by ci.yml:{job_id}, not ci.yml:{bypass_id}", err)

        # Shadowing the context from a separate workflow while dropping ci.yml:verify also fails.
        workflow = copy.deepcopy(original)
        del workflow["jobs"]["verify"]
        (self.workflows / "ci.yml").write_text(dump_workflow(workflow), encoding="utf-8")
        (self.workflows / "extra.yml").write_text(
            textwrap.dedent(
                """\
                name: Extra
                on: pull_request
                jobs:
                  shadow:
                    name: Lint, typecheck, test, build
                    runs-on: ubuntu-latest
                    steps: [{run: "true"}]
                """
            ),
            encoding="utf-8",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("must be produced by ci.yml:verify, not extra.yml:shadow", err)

    def test_duplicate_yaml_keys_fail_closed(self) -> None:
        self.edit_workflow(
            "ci.yml",
            "  workflow-lint:\n    name: Workflow lint\n",
            "  workflow-lint:\n    name: Workflow lint\n    name: Workflow lint\n",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("duplicate YAML mapping key 'name'", err)

    def test_repository_workflows_produce_every_required_check(self) -> None:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = check_required_checks.main(["--export", str(EXPORT), "--workflows", str(WORKFLOWS)])
        self.assertEqual(code, 0, err.getvalue())
        self.assertIn("required checks match the workflow job names.", out.getvalue())

    def test_database_aggregate_status_matrix(self) -> None:
        workflow = yaml.safe_load((self.workflows / "ci.yml").read_text())
        step = workflow["jobs"]["database"]["steps"][0]
        statuses = ("success", "failure", "cancelled", "skipped", "", "unexpected")
        variables = (
            "DATABASE_RESULT",
            "DATABASE_SHARD_2_RESULT",
            "OPERATORS_RESULT",
            "PLANNER_RESULT",
            "OWNED_RESULT",
            "OWNED_SHARD_2_RESULT",
        )
        # First verify the exact all-success pass and every single-variable failure in isolated processes.
        all_success = dict.fromkeys(variables, "success")
        base_env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin")}
        self.assertEqual(
            subprocess.run(["bash", "-e", "-o", "pipefail", "-c", step["run"]], env={**base_env, **all_success}, check=False).returncode,
            0,
        )
        for var in variables:
            for status in statuses:
                if status == "success":
                    continue
                with self.subTest(variable=var, status=status):
                    env = {**base_env, **all_success, var: status}
                    self.assertNotEqual(
                        subprocess.run(["bash", "-e", "-o", "pipefail", "-c", step["run"]], env=env, check=False).returncode,
                        0,
                    )
        # Exhaustively verify all 6^6 = 46,656 combinations against the exact workflow shell command.
        harness = textwrap.dedent(
            f"""\
            check() {{
            {step["run"]}
            }}
            statuses=(success failure cancelled skipped "" unexpected)
            passed=0
            failed=0
            for DATABASE_RESULT in "${{statuses[@]}}"; do
              for DATABASE_SHARD_2_RESULT in "${{statuses[@]}}"; do
                for OPERATORS_RESULT in "${{statuses[@]}}"; do
                  for PLANNER_RESULT in "${{statuses[@]}}"; do
                    for OWNED_RESULT in "${{statuses[@]}}"; do
                      for OWNED_SHARD_2_RESULT in "${{statuses[@]}}"; do
                        if check; then
                          if [ "$DATABASE_RESULT" != success ] || [ "$DATABASE_SHARD_2_RESULT" != success ] || [ "$OPERATORS_RESULT" != success ] || [ "$PLANNER_RESULT" != success ] || [ "$OWNED_RESULT" != success ] || [ "$OWNED_SHARD_2_RESULT" != success ]; then
                            echo "FAIL-OPEN: $DATABASE_RESULT,$DATABASE_SHARD_2_RESULT,$OPERATORS_RESULT,$PLANNER_RESULT,$OWNED_RESULT,$OWNED_SHARD_2_RESULT" >&2
                            exit 2
                          fi
                          passed=$((passed + 1))
                        else
                          if [ "$DATABASE_RESULT" = success ] && [ "$DATABASE_SHARD_2_RESULT" = success ] && [ "$OPERATORS_RESULT" = success ] && [ "$PLANNER_RESULT" = success ] && [ "$OWNED_RESULT" = success ] && [ "$OWNED_SHARD_2_RESULT" = success ]; then
                            echo "FALSE-FAIL on all-success" >&2
                            exit 3
                          fi
                          failed=$((failed + 1))
                        fi
                      done
                    done
                  done
                done
              done
            done
            echo "$passed $failed"
            """
        )
        matrix = subprocess.run(
            ["bash", "-e", "-o", "pipefail", "-c", harness],
            env=base_env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(matrix.returncode, 0, matrix.stderr)
        self.assertEqual(matrix.stdout.strip(), f"1 {len(statuses) ** len(variables) - 1}")

    def test_database_aggregate_rejects_relaxed_controls(self) -> None:
        path = self.workflows / "ci.yml"
        original = path.read_text(encoding="utf-8")
        full_needs = (
            "    needs:\n"
            "      - database-work\n"
            "      - database-work-2\n"
            "      - database-operators\n"
            "      - planner-operator\n"
            "      - database-owned\n"
            "      - database-owned-2"
        )
        full_run = (
            'test "$DATABASE_RESULT" = success && test "$DATABASE_SHARD_2_RESULT" = success '
            '&& test "$OPERATORS_RESULT" = success && test "$PLANNER_RESULT" = success '
            '&& test "$OWNED_RESULT" = success && test "$OWNED_SHARD_2_RESULT" = success'
        )
        changes = [
            ("    if: ${{ always() }}\n", ""),
            ("    if: ${{ always() }}", "    if: ${{ success() }}"),
            (full_needs, "    needs: [database-work]"),
            (full_needs, "    needs: [database-work, planner-operator]"),
            (full_needs, "    needs: [database-work, database-operators, planner-operator]"),
            (full_needs, "    needs: [database-work, database-work-2, database-operators, planner-operator, database-owned]"),
            (full_run, 'test "$DATABASE_RESULT" = success || test "$PLANNER_RESULT" = success'),
            ("${{ needs.planner-operator.result }}", "success"),
            ("${{ needs.database-operators.result }}", "success"),
            ("${{ needs.database-owned.result }}", "success"),
            ("${{ needs.database-owned-2.result }}", "success"),
            ("  database-operators:\n", "  missing-operators:\n"),
            ("    name: Database operator integrations\n", "    name: Database operator integrations\n    if: false\n"),
            ("    name: Database operator integrations\n", "    name: Database operator integrations\n    continue-on-error: true\n"),
            ("    name: Database operator integrations\n", "    name: Database operator integrations\n    strategy: {matrix: {x: [1]}}\n"),
            ("    name: Database operator integrations\n", "    name: Database operator integrations\n    uses: ./reusable.yml\n"),
            ("    name: Database operator integrations\n", "    name: Database operator integrations\n    needs: database-work\n"),
            ("      - name: API authorization, identity and signed evidence admission\n", "      - name: API authorization, identity and signed evidence admission\n        if: false\n"),
            ("      - name: API authorization, identity and signed evidence admission\n", "      - name: API authorization, identity and signed evidence admission\n        continue-on-error: true\n"),
            ("    name: Database migrations\n", "    name: Database migrations\n    continue-on-error: true\n"),
            ("    name: Database migration execution\n", "    name: Database migration execution\n    continue-on-error: true\n"),
            ("    name: Planner operator integration\n", "    name: Planner operator integration\n    needs: database-work\n"),
            ("    name: Planner operator integration\n", "    name: Planner operator integration\n    if: false\n"),
            ("      - name: Planner comment HTTP and owned database contract\n", "      - name: Planner comment HTTP and owned database contract\n        continue-on-error: true\n"),
            ("      - name: Run migration tests\n", "      - name: Run migration tests\n        if: false\n"),
            ("  database-owned:\n", "  missing-owned:\n"),
            ("  database-owned-2:\n", "  missing-owned-2:\n"),
            ("    name: Owned database verification\n", "    name: Owned database verification\n    if: false\n"),
            ("    name: Owned database verification\n", "    name: Owned database verification\n    continue-on-error: true\n"),
            ("    name: Owned database verification\n", "    name: Owned database verification\n    strategy: {matrix: {x: [1]}}\n"),
            ("    name: Owned database verification\n", "    name: Owned database verification\n    uses: ./reusable.yml\n"),
            ("    name: Owned database verification\n", "    name: Owned database verification\n    needs: database-work\n"),
            ("      - name: Run all seven owned PostgreSQL verification phases (shard 1/2)\n", "      - name: Run all seven owned PostgreSQL verification phases (shard 1/2)\n        if: false\n"),
            ("      - name: Run all seven owned PostgreSQL verification phases (shard 1/2)\n", "      - name: Run all seven owned PostgreSQL verification phases (shard 1/2)\n        continue-on-error: true\n"),
            ("    name: Owned database verification (shard 2/2)\n", "    name: Owned database verification (shard 2/2)\n    if: false\n"),
            ("    name: Owned database verification (shard 2/2)\n", "    name: Owned database verification (shard 2/2)\n    continue-on-error: true\n"),
            ("    name: Owned database verification (shard 2/2)\n", "    name: Owned database verification (shard 2/2)\n    strategy: {matrix: {x: [1]}}\n"),
            ("    name: Owned database verification (shard 2/2)\n", "    name: Owned database verification (shard 2/2)\n    uses: ./reusable.yml\n"),
            ("    name: Owned database verification (shard 2/2)\n", "    name: Owned database verification (shard 2/2)\n    needs: database-owned\n"),
            ("      - name: Run owned PostgreSQL verification suite (shard 2/2)\n", "      - name: Run owned PostgreSQL verification suite (shard 2/2)\n        if: false\n"),
            ("      - name: Run owned PostgreSQL verification suite (shard 2/2)\n", "      - name: Run owned PostgreSQL verification suite (shard 2/2)\n        continue-on-error: true\n"),
        ]
        for old, new in changes:
            with self.subTest(change=new):
                self.assertIn(old, original)
                path.write_text(original.replace(old, new, 1), encoding="utf-8")
                code, _, err = self.run_check()
                self.assertEqual(code, 1, err)
        path.write_text(original, encoding="utf-8")

    def assert_workflow_rejected(self, workflow: dict) -> None:
        # Exercise the real CLI entrypoint and compare against temporary workflow files.
        (self.workflows / "ci.yml").write_text(dump_workflow(workflow), encoding="utf-8")
        code, _, err = self.run_check()
        self.assertEqual(code, 1, err)
        self.assertIn("Database migrations", err)

    def test_database_prerequisites_reject_routing_or_added_dependencies(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for job_id in original["jobs"]["database"]["needs"]:
            with self.subTest(job=job_id, mutation="route dependency"):
                workflow = copy.deepcopy(original)
                workflow["jobs"][job_id]["needs"] = "route"
                self.assert_workflow_rejected(workflow)
            with self.subTest(job=job_id, mutation="routed runner"):
                workflow = copy.deepcopy(original)
                workflow["jobs"][job_id]["runs-on"] = "${{ fromJSON(needs.route.outputs.ctr-db) }}"
                self.assert_workflow_rejected(workflow)

    def test_database_shards_reject_command_and_setup_mutations(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for job_id in ("database-work", "database-work-2"):
            def change(edit):
                workflow = copy.deepcopy(original)
                edit(workflow["jobs"][job_id])
                self.assert_workflow_rejected(workflow)

            with self.subTest(job=job_id, mutation="missing job"):
                workflow = copy.deepcopy(original)
                del workflow["jobs"][job_id]
                self.assert_workflow_rejected(workflow)
            for key, value in (("if", "${{ always() }}"), ("continue-on-error", True),
                               ("strategy", {"matrix": {"shard": [1, 2]}}),
                               ("needs", []), ("uses", "./reusable.yml"),
                               ("env", {"CTR_FIXTURE_TESTS": "1"}), ("defaults", {}),
                               ("container", "postgres:16-alpine"), ("timeout-minutes", 11),
                               ("runs-on", "ubuntu-latest"), ("services", {})):
                with self.subTest(job=job_id, key=key):
                    change(lambda job: job.update({key: value}))
            suite_index = next(i for i, step in enumerate(original["jobs"][job_id]["steps"])
                               if step["name"] == "Run migration tests")
            service_test = "pnpm --filter @ctr/db test --config vitest.service.config.ts"
            for command in (
                f"{service_test} --maxWorkers=2",
                f"{service_test} --maxWorkers=2 --shard=1/2",
                f"{service_test} --maxWorkers=2 --shard=2/2",
                f"{service_test} --maxWorkers=2 --shard=1/3",
                f"{service_test} --maxWorkers=3 --shard=1/2",
                f"{service_test} --maxWorkers=2 --shard=1/2 --passWithNoTests",
                f"{service_test} --maxWorkers=2 --shard=1/2 test/one.test.ts",
                f"{service_test} --maxWorkers=2 --shard=1/2 --exclude '**/*.test.ts'",
                f"{service_test} --maxWorkers=2 --shard=1/2 || true",
                "pnpm --filter @ctr/db test --config vitest.config.ts --maxWorkers=2 --shard=1/2",
                "pnpm --filter @ctr/db test --maxWorkers=2 --shard=1/2",
            ):
                if command == original["jobs"][job_id]["steps"][suite_index]["run"]:
                    continue  # The unchanged command is covered by the passing repository check.
                with self.subTest(job=job_id, command=command):
                    change(lambda job: job["steps"][suite_index].update(run=command))
            for env in ({}, {"DB_TESTS_REQUIRED": "0"},
                        {"DATABASE_URL": "postgres://ctr:ctr@localhost:5432/ctr", "DB_TESTS_REQUIRED": "1",
                         "CTR_FIXTURE_TESTS": "1"}):
                with self.subTest(job=job_id, env=env):
                    change(lambda job: job["steps"][suite_index].update(env=env))
            # Every step is mandatory, ordered, unconditional, and strictly shaped,
            # including setup, discovery, the suite, and every original smoke step.
            for index, step in enumerate(original["jobs"][job_id]["steps"]):
                edits = [lambda job: job["steps"].pop(index),
                         lambda job: job["steps"].insert(index, copy.deepcopy(step)),
                         lambda job: job["steps"][index].update({"if": "${{ always() }}"}),
                         lambda job: job["steps"][index].update({"continue-on-error": True}),
                         lambda job: job["steps"][index].update(shell="bash")]
                if "run" in step:
                    edits.append(lambda job: job["steps"][index].update(run=step["run"] + " || true"))
                for mutation, edit in enumerate(edits):
                    with self.subTest(job=job_id, step=step["name"], mutation=mutation):
                        change(edit)
            change(lambda job: job["services"]["postgres"]["env"].update(POSTGRES_DB="other"))
            change(lambda job: job["services"]["postgres"].update(image="postgres:17-alpine"))
            change(lambda job: job["steps"][0]["with"].update({"persist-credentials": True}))
            change(lambda job: job["steps"][1]["with"].update(version="latest"))
            change(lambda job: job["steps"][2]["with"].update({"package-manager-cache": True}))
        for key, value in (("defaults", {}), ("env", {}),
                           ("env", {"NEXT_TELEMETRY_DISABLED": "1", "TURBO_TELEMETRY_DISABLED": "1",
                                    "CTR_FIXTURE_TESTS": "1"})):
            with self.subTest(workflow_key=key, value=value):
                workflow = copy.deepcopy(original)
                workflow[key] = value
                self.assert_workflow_rejected(workflow)

    def test_database_aggregate_rejects_each_missing_duplicate_or_masked_need(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        aggregate = original["jobs"]["database"]
        for need in aggregate["needs"]:
            for duplicate in (False, True):
                with self.subTest(need=need, duplicate=duplicate):
                    workflow = copy.deepcopy(original)
                    needs = workflow["jobs"]["database"]["needs"]
                    needs.append(need) if duplicate else needs.remove(need)
                    self.assert_workflow_rejected(workflow)
        for variable in aggregate["steps"][0]["env"]:
            with self.subTest(masked_result=variable):
                workflow = copy.deepcopy(original)
                workflow["jobs"]["database"]["steps"][0]["env"][variable] = "success"
                self.assert_workflow_rejected(workflow)

    def test_owned_database_shards_reject_command_and_setup_mutations(self) -> None:
        original = yaml.safe_load((self.workflows / "ci.yml").read_text())
        for job_id in ("database-owned", "database-owned-2"):
            def change(edit):
                workflow = copy.deepcopy(original)
                edit(workflow["jobs"][job_id])
                self.assert_workflow_rejected(workflow)

            with self.subTest(job=job_id, mutation="missing job"):
                workflow = copy.deepcopy(original)
                del workflow["jobs"][job_id]
                self.assert_workflow_rejected(workflow)
            for key, value in (
                ("if", "${{ always() }}"),
                ("continue-on-error", True),
                ("strategy", {"matrix": {"shard": [1, 2]}}),
                ("needs", []),
                ("uses", "./reusable.yml"),
                ("env", {"NODE_COMPILE_CACHE": "/tmp/ctr-node-compile-cache", "CTR_FIXTURE_TESTS": "0"}),
                ("env", {}),
                ("defaults", {}),
                ("services", {"postgres": {"image": "postgres:16-alpine"}}),
                ("timeout-minutes", 21),
                ("runs-on", "ubuntu-latest"),
            ):
                with self.subTest(job=job_id, key=key, value=value):
                    change(lambda job: job.update({key: value}))
            verify_step = -3 if job_id == "database-owned" else -2
            for command in (
                'install -d -m 700 "$RUNNER_TEMP/owned-db-verification"\n'
                'pnpm --filter @ctr/db verify:owned --temp-root /tmp --archive-dir "$RUNNER_TEMP/owned-db-verification"\n',
                'install -d -m 700 "$RUNNER_TEMP/owned-db-verification"\n'
                'pnpm --filter @ctr/db verify:owned --temp-root /tmp --archive-dir "$RUNNER_TEMP/owned-db-verification" --shard 1/2\n',
                'install -d -m 700 "$RUNNER_TEMP/owned-db-verification"\n'
                'pnpm --filter @ctr/db verify:owned --temp-root /tmp --archive-dir "$RUNNER_TEMP/owned-db-verification" --shard 2/2\n',
                'install -d -m 700 "$RUNNER_TEMP/owned-db-verification"\n'
                'pnpm --filter @ctr/db verify:owned --temp-root /tmp --archive-dir "$RUNNER_TEMP/owned-db-verification" --shard 1/3\n',
            ):
                if command == original["jobs"][job_id]["steps"][verify_step]["run"]:
                    continue
                with self.subTest(job=job_id, command=command):
                    change(lambda job: job["steps"][verify_step].update(run=command))
            for env in ({}, {"CTR_TEST_PG_BINDIR": "/usr/lib/postgresql/16/bin", "DB_TESTS_REQUIRED": "0"}):
                with self.subTest(job=job_id, step_env=env):
                    change(lambda job: job["steps"][verify_step].update(env=env))
            # Every gating step before the failure archive is mandatory, ordered, unconditional, and exact.
            for index, step in enumerate(original["jobs"][job_id]["steps"][:-1]):
                edits = [
                    lambda job: job["steps"].pop(index),
                    lambda job: job["steps"].insert(index, copy.deepcopy(step)),
                    lambda job: job["steps"][index].update({"if": "${{ always() }}"}),
                    lambda job: job["steps"][index].update({"continue-on-error": True}),
                    lambda job: job["steps"][index].update(shell="bash"),
                ]
                if "run" in step:
                    edits.append(lambda job: job["steps"][index].update(run=step["run"] + " || true"))
                for mutation, edit in enumerate(edits):
                    with self.subTest(job=job_id, step=step["name"], mutation=mutation):
                        change(edit)

    def test_owned_database_requires_suspension_proofs_after_shard_one_verification(self) -> None:
        workflow = yaml.safe_load((self.workflows / "ci.yml").read_text())
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)
        first = workflow["jobs"]["database-owned"]["steps"]
        second = workflow["jobs"]["database-owned-2"]["steps"]
        proof = first.pop(-2)
        second.insert(-1, proof)
        self.assert_workflow_rejected(workflow)
        second.pop(-2)
        first.insert(-2, proof)
        self.assert_workflow_rejected(workflow)

    def test_owned_database_failure_archive_is_exact(self) -> None:
        path = self.workflows / "ci.yml"
        original = path.read_text(encoding="utf-8")
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)
        parsed = yaml.safe_load(original)
        for job_id in ("database-owned", "database-owned-2"):
            mutations = [
                ("if", "${{ always() }}"),
                ("if", "false"),
                ("if", None),
                ("uses", "actions/upload-artifact@main"),
                ("with.name", "unrelated-evidence"),
                ("with.name", (
                    "owned-database-shard-2-failure-${{ github.run_id }}-${{ github.run_attempt }}"
                    if job_id == "database-owned"
                    else "owned-database-failure-${{ github.run_id }}-${{ github.run_attempt }}"
                )),
                ("with.path", "${{ github.workspace }}/"),
                ("with.if-no-files-found", "ignore"),
                ("with.retention-days", 90),
                ("with.include-hidden-files", True),
                ("continue-on-error", True),
                ("run", "true"),
                ("append-step", {"name": "After archive", "run": "true"}),
            ]
            for field, value in mutations:
                with self.subTest(job=job_id, field=field, value=value):
                    workflow = copy.deepcopy(parsed)
                    steps = workflow["jobs"][job_id]["steps"]
                    archive = steps[-1]
                    if field == "append-step":
                        steps.append(value)
                    elif field.startswith("with."):
                        archive["with"][field.split(".", 1)[1]] = value
                    elif value is None:
                        del archive[field]
                    else:
                        archive[field] = value
                    path.write_text(dump_workflow(workflow), encoding="utf-8")
                    code, _, err = self.run_check()
                    self.assertEqual(code, 1, err)
                    self.assertIn("exact failure archive step", err)
        path.write_text(original, encoding="utf-8")

    def test_renamed_job_fails_with_the_missing_context_named(self) -> None:
        self.edit_workflow("ci.yml", self.ci_verify_name(), "    name: Lint and test\n")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("missing: Lint, typecheck, test, build", err)

    def test_path_filtered_pull_request_workflow_fails_for_path_reason(self) -> None:
        self.edit_workflow(
            "ci.yml",
            "  pull_request:\n  push:",
            "  pull_request:\n    paths: ['apps/**']\n  push:",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("path-filtered", err)
        self.assertNotIn("missing:", err)

    def test_job_level_if_on_required_producer_fails_for_if_reason(self) -> None:
        self.edit_workflow(
            "ci.yml",
            "  workflow-lint:\n    name: Workflow lint\n",
            "  workflow-lint:\n    name: Workflow lint\n    if: github.event_name == 'push'\n",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("'Workflow lint' from ci.yml:workflow-lint: job 'workflow-lint' has an `if:` condition", err)

    def test_required_producers_must_run_on_github_hosted(self) -> None:
        for filename, job_id in (("ci.yml", "workflow-lint"), ("codeql.yml", "analyze")):
            path = self.workflows / filename
            original = path.read_text(encoding="utf-8")
            for runner in (["self-hosted", "linux"], "${{ fromJSON(needs.route.outputs.ctr-cpu) }}"):
                with self.subTest(job=job_id, runner=runner):
                    workflow = yaml.safe_load(original)
                    workflow["jobs"][job_id]["runs-on"] = runner
                    path.write_text(dump_workflow(workflow), encoding="utf-8")
                    code, _, err = self.run_check()
                    self.assertEqual(code, 1, err)
                    self.assertIn(f"job {job_id!r} must run on GitHub-hosted ubuntu-24.04", err)
            path.write_text(original, encoding="utf-8")

    def test_required_producers_cannot_depend_transitively_on_self_hosted(self) -> None:
        self.edit_workflow(
            "ci.yml",
            self.ci_workflow_lint_name(),
            self.ci_workflow_lint_name() + "    needs: hosted-gate\n",
        )
        path = self.workflows / "ci.yml"
        workflow = yaml.safe_load(path.read_text(encoding="utf-8"))
        workflow["jobs"]["hosted-gate"] = {
            "runs-on": "ubuntu-24.04", "needs": "self-gate", "steps": [{"run": "true"}],
        }
        workflow["jobs"]["self-gate"] = {"runs-on": "self-hosted", "steps": [{"run": "true"}]}
        path.write_text(dump_workflow(workflow), encoding="utf-8")
        code, _, err = self.run_check()
        self.assertEqual(code, 1, err)
        self.assertIn("'Workflow lint' from ci.yml:workflow-lint: job 'self-gate' must run on GitHub-hosted ubuntu-24.04", err)

    def test_push_only_workflow_does_not_satisfy_a_required_check(self) -> None:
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
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("missing: Workflow lint", err)

    def test_export_without_required_checks_fails_for_empty_list_reason(self) -> None:
        export = load_export()
        for rule in export["rules"]:
            if rule["type"] == "required_status_checks":
                rule["parameters"]["required_status_checks"] = []
        self.export.write_text(json.dumps(export), encoding="utf-8")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("declares no required status checks", err)

    def test_branches_ignore_main_fails_for_branch_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: [main]\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branches-ignore excludes 'main'", err)

    def test_branches_filter_without_main_fails_for_branch_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: [develop]\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branches filter does not include 'main'", err)

    def test_branches_filter_with_main_passes(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: [main, 'release/*']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)

    def test_types_without_normal_activity_fails_for_activity_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    types: [closed]\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("types omits opened, reopened, synchronize", err)

    def test_types_with_normal_activity_passes(self) -> None:
        self.edit_workflow(
            "ci.yml",
            "  pull_request:\n  push:",
            "  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]\n  push:",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)

    def test_required_job_needing_a_conditional_job_fails_for_needs_reason(self) -> None:
        self.edit_workflow("ci.yml", self.ci_workflow_lint_name(), self.ci_workflow_lint_name() + "    needs: gate\n")
        (self.workflows / "ci.yml").write_text(
            (self.workflows / "ci.yml").read_text(encoding="utf-8")
            + "  gate:\n    runs-on: ubuntu-24.04\n    if: github.event_name == 'push'\n    steps: [{run: 'true'}]\n",
            encoding="utf-8",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("job 'workflow-lint' needs 'gate', which has an `if:` condition", err)

    def test_required_job_needing_a_missing_job_fails_for_missing_need_reason(self) -> None:
        self.edit_workflow("ci.yml", self.ci_workflow_lint_name(), self.ci_workflow_lint_name() + "    needs: ghost\n")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("job 'workflow-lint' needs missing job 'ghost'", err)

    def test_needs_cycle_through_a_required_job_fails_for_cycle_reason(self) -> None:
        self.edit_workflow("ci.yml", self.ci_workflow_lint_name(), self.ci_workflow_lint_name() + "    needs: policy-examples\n")
        name = "  policy-examples:\n    name: OPA policy examples\n"
        self.edit_workflow("ci.yml", name, name + "    needs: workflow-lint\n")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("is in a needs cycle", err)

    def test_unrelated_dynamic_matrix_in_a_non_required_job_passes(self) -> None:
        path = self.workflows / "ci.yml"
        path.write_text(
            path.read_text(encoding="utf-8")
            + "  unrelated:\n    runs-on: ubuntu-latest\n    strategy:\n"
            + "      matrix: \"${{ fromJSON('[1]') }}\"\n    steps: [{run: 'true'}]\n",
            encoding="utf-8",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)

    def test_unrelated_duplicate_non_required_name_passes(self) -> None:
        (self.workflows / "extra.yml").write_text(
            textwrap.dedent(
                """\
                name: Extra
                on: pull_request
                jobs:
                  other:
                    name: OPA policy examples
                    runs-on: ubuntu-latest
                    steps: [{run: "true"}]
                """
            ),
            encoding="utf-8",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)

    def test_duplicate_required_name_fails_for_duplicate_reason(self) -> None:
        (self.workflows / "extra.yml").write_text(
            textwrap.dedent(
                """\
                name: Extra
                on: pull_request
                jobs:
                  other:
                    name: Workflow lint
                    runs-on: ubuntu-latest
                    steps: [{run: "true"}]
                """
            ),
            encoding="utf-8",
        )
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("'Workflow lint' is produced by more than one job", err)

    def test_required_job_with_computed_matrix_fails_as_unresolved(self) -> None:
        self.edit_workflow("ci.yml", self.ci_verify_name(), self.ci_verify_name() + "    strategy:\n      matrix: \"${{ fromJSON('[1]') }}\"\n")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("missing: Lint, typecheck, test, build", err)
        self.assertIn("could not resolve", err)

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

    def test_boolean_matrix_values_render_lowercase_like_github(self) -> None:
        job = {"name": "Probe ${{ matrix.flag }}", "strategy": {"matrix": {"flag": [True, False]}}}
        self.assertEqual(check_required_checks.job_check_names("probe", job), ["Probe true", "Probe false"])
        plain = {"name": "Probe", "strategy": {"matrix": {"flag": [True]}}}
        self.assertEqual(check_required_checks.job_check_names("probe", plain), ["Probe (true)"])

    def test_unsupported_matrix_forms_fail_with_checkerror(self) -> None:
        cases = {
            "include": {"name": "X", "strategy": {"matrix": {"include": [{"a": 1}]}}},
            "computed string": {"name": "X", "strategy": {"matrix": "${{ fromJSON('[1]') }}"}},
            "expression value": {"name": "X", "strategy": {"matrix": {"os": "${{ fromJSON('[1]') }}"}}},
            "empty matrix": {"name": "X", "strategy": {"matrix": {}}},
        }
        for label, job in cases.items():
            with self.subTest(form=label):
                with self.assertRaises(check_required_checks.CheckError):
                    check_required_checks.job_check_names("x", job)

    # GitHub filter-pattern semantics (+ and ? are not glob characters).
    def test_branches_pattern_mai_question_does_not_include_main(self) -> None:
        # mai? matches "ma" or "mai", never "main".
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: ['mai?']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branches filter does not include 'main'", err)

    def test_branches_ignore_main_plus_excludes_main(self) -> None:
        # main+ matches "main" and "mainn", so it excludes main.
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['main+']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branches-ignore excludes 'main'", err)

    def test_branches_ignore_mai_question_does_not_exclude_main(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['mai?']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)

    def test_branches_question_within_name_includes_main(self) -> None:
        # ma?in matches "min" and "main"; main is included.
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: ['ma?in']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 0, err)

    def test_branches_with_unsupported_bracket_syntax_fails_for_unsupported_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: ['[m]ain']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("uses unsupported character '['", err)

    def test_branches_ignore_negated_pattern_fails_for_negation_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['!main']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("negated branch pattern '!main' is not supported", err)

    def test_branches_with_wildcards_and_literal_main_passes(self) -> None:
        for patterns in ("[main, 'release/*']", "['*']", "['**']", "['ma*']", "[main]"):
            with self.subTest(patterns=patterns):
                self.setUp()
                self.edit_workflow("ci.yml", "  pull_request:\n  push:", f"  pull_request:\n    branches: {patterns}\n  push:")
                code, _, err = self.run_check()
                self.assertEqual(code, 0, err)

    # Globstar next to "/" can match zero path segments in GitHub; it is rejected, not approximated.
    def test_branches_ignore_globstar_prefix_fails_for_globstar_reason(self) -> None:
        # Without this rejection, **/main would be read as .*/main and miss main.
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['**/main']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("globstar next to '/' in branch pattern '**/main' is not modelled", err)
        self.assertNotIn("missing:", err)

    def test_branches_globstar_prefix_fails_for_globstar_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: ['**/main']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("globstar next to '/' in branch pattern '**/main' is not modelled", err)

    def test_branches_ignore_globstar_suffix_fails_for_globstar_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['main/**']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("globstar next to '/' in branch pattern 'main/**' is not modelled", err)

    def test_branches_globstar_middle_fails_for_globstar_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: ['docs/**/x']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("globstar next to '/' in branch pattern 'docs/**/x' is not modelled", err)

    def test_mixed_list_with_globstar_fails_even_when_main_is_listed(self) -> None:
        # Every pattern is compiled, so one unsupported entry fails the whole filter.
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: [main, 'release/**']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("globstar next to '/' in branch pattern 'release/**' is not modelled", err)

    # A run of three or more "*" has no modelled meaning. Before this rejection, ***/main was
    # read as .*[^/]*/main and accepted, so these fail on the prior source as well.
    def test_branches_ignore_triple_star_prefix_fails_for_star_run_reason(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['***/main']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branch pattern '***/main' has 3 consecutive '*' characters", err)
        self.assertIn("runs of three or more are not supported", err)
        self.assertNotIn("missing:", err)

    def test_branches_include_mixed_list_with_triple_star_fails_even_when_main_is_listed(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches: [main, '***']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branch pattern '***' has 3 consecutive '*' characters", err)

    def test_branches_ignore_mixed_list_with_inline_triple_star_fails(self) -> None:
        self.edit_workflow("ci.yml", "  pull_request:\n  push:", "  pull_request:\n    branches-ignore: ['develop', 'a***b']\n  push:")
        code, _, err = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("branch pattern 'a***b' has 3 consecutive '*' characters", err)

    def test_branch_pattern_regex_models_github_semantics(self) -> None:
        cases = [
            ("main", "main", True),
            ("mai?", "ma", True),
            ("mai?", "mai", True),
            ("mai?", "main", False),
            ("main+", "main", True),
            ("main+", "mainn", True),
            ("main+", "mai", False),
            ("ma?in", "min", True),
            ("ma?in", "main", True),
            ("*", "main", True),
            ("*", "release/1", False),
            ("**", "release/1", True),
            ("release/*", "release/1", True),
            ("release/*", "release/1/2", False),
            ("a**b", "ab", True),
            ("a**b", "a/x/b", True),
        ]
        for pattern, branch, expected in cases:
            with self.subTest(pattern=pattern, branch=branch):
                regex = check_required_checks.branch_pattern_regex(pattern)
                self.assertEqual(regex.fullmatch(branch) is not None, expected)

    def test_branch_pattern_regex_rejects_unmodelled_syntax(self) -> None:
        for pattern in (
            "?main",
            "**?",
            "main??",
            "ma\\in",
            "[m]ain",
            "!main",
            "ma(in)",
            "",
            "**/main",
            "main/**",
            "docs/**/x",
            "x/**/y",
            "/**",
            "**/",
        ):
            with self.subTest(pattern=pattern):
                with self.assertRaises(check_required_checks.CheckError):
                    check_required_checks.branch_pattern_regex(pattern)

    def test_branch_pattern_regex_rejects_runs_of_three_or_more_stars(self) -> None:
        for pattern in ("***", "****", "***main", "main***", "a***b", "***/main", "main/***", "x/***/y"):
            with self.subTest(pattern=pattern):
                with self.assertRaisesRegex(check_required_checks.CheckError, r"consecutive '\*' characters; runs of three or more are not supported"):
                    check_required_checks.branch_pattern_regex(pattern)

    def test_branch_pattern_regex_keeps_single_and_double_star_forms(self) -> None:
        # Runs of one and two stars keep their meaning; only longer runs are rejected.
        for pattern, branch, expected in (("*", "main", True), ("**", "a/b", True), ("a**b", "a/x/b", True), ("ma*", "main", True)):
            with self.subTest(pattern=pattern, branch=branch):
                self.assertEqual(check_required_checks.branch_pattern_regex(pattern).fullmatch(branch) is not None, expected)

    def test_pull_request_filter_problems_accepts_bare_and_main_filters(self) -> None:
        check = check_required_checks.pull_request_filter_problems
        self.assertEqual(check(None), [])
        self.assertEqual(check({}), [])
        self.assertEqual(check({"branches": ["main"], "types": ["opened", "synchronize", "reopened"]}), [])
        self.assertIn("path-filtered", check({"paths": ["a/**"]})[0])


if __name__ == "__main__":
    unittest.main()
