"""Offline tests for the route job (scripts/ci_route.py) and the workflows that use it."""
from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import ci_route  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
NOW = datetime(2026, 12, 14, 4, 0, tzinfo=timezone.utc)
REPO = "CompleteTech-Review/completetech-review-engine"
DB_LABELS = ["self-hosted", "linux", "x64", "dot", "ctr-db"]
CPU_LABELS = ["self-hosted", "linux", "x64", "dot", "ctr-cpu"]
SELF_DB = {"group": "dot", "labels": DB_LABELS}
SELF_CPU = {"group": "dot", "labels": CPU_LABELS}

# Routed jobs with PostgreSQL or LocalStack fixtures use ctr-db.
CTR_DB_JOBS = {
    "evidence-operator.yml": {"evidence-contract"},
    "ingress-diagnostic.yml": {"ingress-diagnostic"},
    "tenant-isolation.yml": {"focused"},
}
CONCURRENCY_HOSTED_WORKFLOWS = {"ci.yml", "planning.yml", "queue-reference.yml"}
# The required CI checks and their prerequisites run GitHub-hosted.
HOSTED_CI_JOBS = {
    "verify", "verify-core", "durable-ingress", "durable-ingress-latency", "policy-examples",
    "database", "database-work", "database-work-2", "database-operators", "planner-operator",
    "database-owned", "database-owned-2", "workflow-lint",
}
UNROUTED = CONCURRENCY_HOSTED_WORKFLOWS | {
    "codeql.yml", "environment-substrate.yml", "evals-smoke.yml", "image-policy.yml",
    "changesets.yml", "images.yml", "planner-permission-sandbox.yml", "readiness-sync.yml",
    "review-planning-permissions.yml",
}


def stamp(seconds_ago: int) -> str:
    return (NOW - timedelta(seconds=seconds_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def job(status: str, labels: list[str], seconds_ago: int) -> dict:
    return {"status": status, "labels": labels, "created_at": stamp(seconds_ago)}


class FakeApi(ci_route.Api):
    """Serves canned run and job listings and counts calls like ci_route.Api."""

    def __init__(self, runs: dict[str, list[dict]], jobs: dict[int, list[dict]], fail: bool = False):
        self.runs, self.jobs, self.fail = runs, jobs, fail
        super().__init__("", "https://example.invalid")
        self.paths: list[str] = []

    def get(self, path: str) -> dict:
        self.calls += 1
        self.paths.append(path)
        if self.calls > ci_route.API_CALL_BUDGET:
            raise AssertionError("route job exceeded its API call budget")
        if self.fail:
            raise OSError("network down")
        if "/jobs?" in path:
            run_id = int(path.split("/runs/")[1].split("/")[0])
            jobs = self.jobs.get(run_id, [])
            return {"jobs": jobs[:100], "total_count": len(jobs)}
        status = path.split("status=")[1].split("&")[0]
        runs = self.runs.get(status, [])
        return {"workflow_runs": runs[:100], "total_count": len(runs)}


def run(
    run_id: int,
    seconds_ago: int,
    path: str = ".github/workflows/evidence-operator.yml",
    *,
    event: str = "push",
    head_branch: str = "main",
) -> dict:
    return {
        "id": run_id,
        "created_at": stamp(seconds_ago),
        "path": path,
        "event": event,
        "head_branch": head_branch,
    }


def route(
    mode: str | None,
    api: FakeApi | None = None,
    *,
    event: str = "push",
    ref: str = "refs/heads/main",
) -> dict[str, object]:
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "output"
        summary = Path(tmp) / "summary"
        env = {"GITHUB_OUTPUT": str(output), "GITHUB_STEP_SUMMARY": str(summary),
               "GITHUB_REPOSITORY": REPO, "GITHUB_RUN_ID": "999", "GH_TOKEN": "t",
               "GITHUB_EVENT_NAME": event, "GITHUB_REF": ref}
        if mode is not None:
            env["CT_CI_POOL"] = mode
        with redirect_stdout(io.StringIO()):
            assert ci_route.main(env=env, now=NOW, api=api) == 0
        lines = output.read_text(encoding="utf-8").splitlines()
        assert summary.read_text(encoding="utf-8").startswith("| Pool |")
    return {line.split("=", 1)[0]: json.loads(line.split("=", 1)[1]) for line in lines}


class RouteDecisionTests(unittest.TestCase):
    def test_missing_invalid_and_hosted_mode_route_every_pool_hosted(self) -> None:
        for mode in (None, "", "  ", "HOSTED", "hosted", " Self ", " auto ", "selfhosted", "on", "auto-ish"):
            with self.subTest(mode=mode):
                api = FakeApi({}, {})
                self.assertEqual(route(mode, api), {"ctr-db": "ubuntu-24.04", "ctr-cpu": "ubuntu-24.04"})
                self.assertEqual(api.calls, 0)

    def test_self_mode_routes_every_pool_self_hosted_without_api_calls(self) -> None:
        api = FakeApi({}, {})
        for event in ("push", "schedule", "workflow_dispatch"):
            with self.subTest(event=event):
                self.assertEqual(route("SeLf", api, event=event), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
                self.assertEqual(api.calls, 0)

    def test_untrusted_events_and_refs_stay_hosted_without_queue_lookups(self) -> None:
        for event, ref in (
            ("pull_request", "refs/pull/42/merge"),
            ("pull_request_target", "refs/heads/main"),
            ("push", "refs/heads/Main"),
            ("workflow_dispatch", "refs/heads/topic"),
            ("workflow_dispatch", "refs/tags/main"),
            ("", "refs/heads/main"),
            ("push", ""),
        ):
            for mode in ("self", "auto"):
                with self.subTest(event=event, ref=ref, mode=mode):
                    api = FakeApi({}, {})
                    self.assertEqual(route(mode, api, event=event, ref=ref),
                                     {"ctr-db": "ubuntu-24.04", "ctr-cpu": "ubuntu-24.04"})
                    self.assertEqual(api.calls, 0)

    def test_self_hosted_selectors_require_the_dot_runner_group(self) -> None:
        for pool, labels in (("ctr-db", DB_LABELS), ("ctr-cpu", CPU_LABELS)):
            with self.subTest(pool=pool):
                self.assertEqual(json.loads(ci_route.runs_on_value(pool, "self-hosted")),
                                 {"group": "dot", "labels": labels})

    def test_auto_with_an_empty_queue_routes_self_hosted(self) -> None:
        api = FakeApi({"queued": [], "in_progress": []}, {})
        self.assertEqual(route("auto", api), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
        self.assertEqual(api.calls, 2)

    def test_dead_man_spills_only_the_stalled_pool_after_four_minutes(self) -> None:
        # The controller is down: a ctr-cpu job has waited 241 s and nothing serves it.
        runs = {"queued": [], "in_progress": [run(1, 400)]}
        jobs = {1: [job("queued", CPU_LABELS, 241), job("completed", ["ubuntu-24.04"], 400)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": SELF_DB, "ctr-cpu": "ubuntu-24.04"})
        jobs = {1: [job("queued", CPU_LABELS, 240)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
        jobs = {1: [job("queued", DB_LABELS, 600)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": "ubuntu-24.04", "ctr-cpu": SELF_CPU})

    def test_legacy_dot_labels_count_as_ctr_cpu_and_hosted_jobs_are_ignored(self) -> None:
        runs = {"queued": [run(1, 900)], "in_progress": []}
        jobs = {1: [job("queued", ["self-hosted", "linux", "x64", "dot"], 900),
                    job("queued", ["ubuntu-24.04"], 900), job("in_progress", DB_LABELS, 900)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": SELF_DB, "ctr-cpu": "ubuntu-24.04"})

    def test_more_than_twelve_queued_spills(self) -> None:
        runs = {"queued": [run(1, 60)], "in_progress": []}
        for count, expected in ((12, SELF_DB), (13, "ubuntu-24.04")):
            with self.subTest(count=count):
                jobs = {1: [job("queued", DB_LABELS, 30)] * count}
                self.assertEqual(route("auto", FakeApi(runs, jobs))["ctr-db"], expected)

    def test_queued_count_is_extrapolated_from_the_sampled_runs(self) -> None:
        # 2 of 6 queued runs are sampled. The third lookup samples the in-progress group.
        runs = {"queued": [run(i, 100 + i) for i in range(1, 7)],
                "in_progress": [run(i, 100 + i) for i in range(7, 13)]}
        jobs = {6: [job("queued", CPU_LABELS, 30)], 12: [job("queued", CPU_LABELS, 30)] * 2}
        api = FakeApi(runs, jobs)
        # About 3 queued jobs from queued runs and 12 from in-progress runs.
        self.assertEqual(route("auto", api)["ctr-cpu"], "ubuntu-24.04")
        jobs[12].pop()
        self.assertEqual(route("auto", FakeApi(runs, jobs))["ctr-cpu"], SELF_CPU)  # about 9
        self.assertEqual(api.calls, ci_route.API_CALL_BUDGET)
        sampled = [int(p.split("/runs/")[1].split("/")[0]) for p in api.paths if "/jobs?" in p]
        self.assertEqual(sampled, [6, 5, 12])

    def test_hosted_only_queued_runs_do_not_hide_a_stalled_in_progress_run(self) -> None:
        for first in (1, 4):
            with self.subTest(first_queued_run=first):
                runs = {"queued": [run(i, 60) for i in range(first, first + 3)],
                        "in_progress": [run(10, 800)]}
                jobs = {r["id"]: [job("queued", ["ubuntu-24.04"], 60)] for r in runs["queued"]}
                jobs[10] = [job("queued", DB_LABELS, 600)]
                api = FakeApi(runs, jobs)
                self.assertEqual(route("auto", api), {"ctr-db": "ubuntu-24.04", "ctr-cpu": SELF_CPU})
                self.assertIn(f"/repos/{REPO}/actions/runs/10/jobs?filter=latest&per_page=100", api.paths)
                self.assertEqual(api.calls, ci_route.API_CALL_BUDGET)

    def test_old_ineligible_runs_cannot_trigger_hosted_fallback_or_consume_samples(self) -> None:
        for status in ("queued", "in_progress"):
            with self.subTest(status=status):
                # A PR can even have a head branch named main in a fork.
                pull_requests = [run(i, 900, event="pull_request") for i in range(1, 5)]
                topic_dispatch = run(5, 900, event="workflow_dispatch", head_branch="topic")
                other_event = run(6, 900, event="workflow_run")
                eligible = run(7, 60, event="schedule")
                api = FakeApi({status: [*pull_requests, topic_dispatch, other_event, eligible]}, {})
                self.assertEqual(route("auto", api), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
                self.assertEqual(
                    [p for p in api.paths if "/jobs?" in p],
                    [f"/repos/{REPO}/actions/runs/7/jobs?filter=latest&per_page=100"],
                )
                self.assertTrue(all("branch=main" in p for p in api.paths if "/jobs?" not in p))

    def test_ineligible_runs_cannot_inflate_the_extrapolated_queue(self) -> None:
        eligible = run(1, 200, event="workflow_dispatch")
        pull_requests = [run(i, 60, event="pull_request") for i in range(2, 10)]
        jobs = {1: [job("queued", DB_LABELS, 30)] * 5}
        api = FakeApi({"in_progress": [eligible, *pull_requests]}, jobs)
        self.assertEqual(route("auto", api), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
        self.assertEqual(api.calls, 3)

    def test_auto_routes_hosted_if_an_unsampled_run_could_hide_a_stalled_job(self) -> None:
        for status in ("queued", "in_progress"):
            with self.subTest(status=status):
                runs = {status: [run(i, 800 - i) for i in range(1, 5)]}
                api = FakeApi(runs, {4: [job("queued", DB_LABELS, 600)]})
                self.assertEqual(route("auto", api), {"ctr-db": "ubuntu-24.04", "ctr-cpu": "ubuntu-24.04"})
                self.assertEqual(api.calls, ci_route.API_CALL_BUDGET)

    def test_auto_routes_hosted_when_a_run_or_job_listing_is_truncated(self) -> None:
        hosted = {"ctr-db": "ubuntu-24.04", "ctr-cpu": "ubuntu-24.04"}
        with self.subTest(listing="runs"):
            runs = {"queued": [run(i, 60) for i in range(1, 102)]}
            self.assertEqual(route("auto", FakeApi(runs, {})), hosted)
        with self.subTest(listing="jobs"):
            jobs = {1: [job("queued", ["ubuntu-24.04"], 60)] * 100 + [job("queued", DB_LABELS, 600)]}
            self.assertEqual(route("auto", FakeApi({"in_progress": [run(1, 800)]}, jobs)), hosted)

    def test_busy_in_progress_runs_do_not_inflate_the_queued_count(self) -> None:
        # One sampled queued run holds 1 waiting job; 40 in-progress runs are busy, not queued.
        runs = {"queued": [run(1, 60)], "in_progress": [run(i, 100 + i) for i in range(2, 42)]}
        jobs = {1: [job("queued", DB_LABELS, 60)], 41: [job("in_progress", ["ubuntu-24.04"], 140)],
                40: [job("completed", ["ubuntu-24.04"], 140)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs))["ctr-db"], SELF_DB)

    def test_queued_runs_are_sampled_before_older_in_progress_runs(self) -> None:
        # Older in-progress runs (busy GitHub-hosted jobs) must not hide a waiting run.
        runs = {"queued": [run(20, 300)],
                "in_progress": [run(1, 100), run(2, 200), run(3, 240), run(4, 800), run(5, 900)]}
        jobs = {20: [job("queued", CPU_LABELS, 300)]}
        api = FakeApi(runs, jobs)
        self.assertEqual(route("auto", api), {"ctr-db": SELF_DB, "ctr-cpu": "ubuntu-24.04"})
        sampled = [int(p.split("/runs/")[1].split("/")[0]) for p in api.paths if "/jobs?" in p]
        self.assertEqual(sampled, [20, 5, 4])

    def test_this_run_and_unrouted_workflows_are_not_sampled(self) -> None:
        unrouted = [run(i, 8000, f".github/workflows/{name}")
                    for i, name in enumerate(sorted(UNROUTED), 1)]
        runs = {"queued": [run(999, 9000), *unrouted],
                "in_progress": [run(50, 10)]}
        api = FakeApi(runs, {})
        route("auto", api)
        self.assertEqual([p for p in api.paths if "/jobs?" in p],
                         [f"/repos/{REPO}/actions/runs/50/jobs?filter=latest&per_page=100"])

    def test_api_failure_in_auto_routes_hosted_and_never_fails_the_job(self) -> None:
        self.assertEqual(route("auto", FakeApi({}, {}, fail=True)),
                         {"ctr-db": "ubuntu-24.04", "ctr-cpu": "ubuntu-24.04"})

    def test_real_client_enforces_the_call_budget(self) -> None:
        api = ci_route.Api("t", "https://example.invalid", budget=0)
        with self.assertRaises(RuntimeError):
            api.get("/")


class RoutedWorkflowTests(unittest.TestCase):
    def workflows(self) -> dict[str, dict]:
        return {path.name: yaml.safe_load(path.read_text(encoding="utf-8"))
                for path in sorted(WORKFLOWS.glob("*.yml"))}

    def test_terraform_validation_runs_on_github_hosted_without_routing(self) -> None:
        workflows = self.workflows()
        for name, job_id in (("ci.yml", "policy-examples"), ("environment-substrate.yml", "offline")):
            with self.subTest(workflow=name, job=job_id):
                job = workflows[name]["jobs"][job_id]
                self.assertEqual(job["runs-on"], "ubuntu-24.04")
                self.assertNotIn("needs", job)

    def test_every_routed_workflow_carries_the_exact_route_job(self) -> None:
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            with self.subTest(workflow=name):
                jobs = workflow["jobs"]
                self.assertEqual(next(iter(jobs)), "route")
                self.assertEqual(jobs["route"], ci_route.ROUTE_JOB)

    def test_sample_allowlist_matches_workflows_with_a_router(self) -> None:
        self.assertEqual(
            ci_route.ROUTED_WORKFLOWS,
            {f".github/workflows/{name}" for name, workflow in self.workflows().items()
             if "route" in workflow["jobs"]},
        )

    def test_router_runs_only_for_trusted_main_events_in_self_or_auto_mode(self) -> None:
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            with self.subTest(workflow=name):
                route_job = workflow["jobs"]["route"]
                self.assertEqual(route_job["steps"][0]["with"].get("ref"), "refs/heads/main")
                self.assertEqual(
                    route_job.get("if"),
                    "${{ github.ref == 'refs/heads/main' && github.ref_protected && "
                    "(github.event_name == 'push' || github.event_name == 'schedule' || "
                    "github.event_name == 'workflow_dispatch') && "
                    "(vars.CT_CI_POOL == 'self' || vars.CT_CI_POOL == 'auto') }}",
                )

    def test_only_router_failure_is_advisory(self) -> None:
        # GitHub excludes job-level continue-on-error failures from the run result.
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            for job_id, body in workflow["jobs"].items():
                with self.subTest(workflow=name, job=job_id):
                    self.assertIs(body.get("continue-on-error", False), job_id == "route")

    def test_failed_router_cannot_publish_partial_or_stale_selectors(self) -> None:
        # A tolerated job failure may appear successful to needs.route. Check the
        # runner-side status, including checkout cleanup and errors after writing outputs.
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            with self.subTest(workflow=name):
                route_job = workflow["jobs"]["route"]
                for step in route_job["steps"]:
                    self.assertIs(step.get("continue-on-error", False), False)
                for pool in ("ctr-db", "ctr-cpu"):
                    self.assertEqual(
                        route_job["outputs"][pool],
                        f"${{{{ (job.status == 'success' && steps.route.outputs.{pool}) || '' }}}}",
                    )

    def test_routed_jobs_run_on_hosted_when_the_router_is_skipped_or_fails(self) -> None:
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            for job_id, body in workflow["jobs"].items():
                if job_id == "route":
                    continue
                pool = "ctr-db" if job_id in CTR_DB_JOBS.get(name, set()) else "ctr-cpu"
                with self.subTest(workflow=name, job=job_id):
                    self.assertEqual(body["needs"], ci_route.ROUTE_NEED)
                    self.assertEqual(body.get("if"), "${{ !cancelled() }}")
                    self.assertEqual(body["runs-on"], ci_route.RUNS_ON[pool])

    def test_pool_map_names_only_existing_jobs(self) -> None:
        workflows = self.workflows()
        for name, jobs in CTR_DB_JOBS.items():
            with self.subTest(workflow=name):
                self.assertLessEqual(jobs, set(workflows[name]["jobs"]))

    def test_required_ci_checks_and_prerequisites_stay_github_hosted(self) -> None:
        jobs = self.workflows()["ci.yml"]["jobs"]
        for job_id in HOSTED_CI_JOBS:
            with self.subTest(job=job_id):
                job = jobs[job_id]
                self.assertEqual(job["runs-on"], "ubuntu-24.04")
                if job_id in {"verify", "database"}:
                    self.assertLessEqual(set(job["needs"]), HOSTED_CI_JOBS)
                else:
                    self.assertNotIn("needs", job)

    def test_unrouted_workflows_stay_github_hosted(self) -> None:
        workflows = self.workflows()
        for name in UNROUTED:
            jobs = workflows[name]["jobs"]
            self.assertNotIn("route", jobs)
            for job_id, body in jobs.items():
                with self.subTest(workflow=name, job=job_id):
                    self.assertNotIn("route", json.dumps(body.get("needs", [])))
                    latest = name in {"changesets.yml", "images.yml"}
                    self.assertEqual(body["runs-on"], "ubuntu-latest" if latest else "ubuntu-24.04")

    def test_concurrency_sensitive_workflows_stay_hosted(self) -> None:
        workflows = self.workflows()
        for name in CONCURRENCY_HOSTED_WORKFLOWS:
            with self.subTest(workflow=name):
                workflow = workflows[name]
                self.assertIn("concurrency", workflow)
                self.assertNotIn("route", workflow["jobs"])
                for body in workflow["jobs"].values():
                    self.assertEqual(body["runs-on"], "ubuntu-24.04")

    def test_image_policy_runs_on_hosted_without_routing(self) -> None:
        jobs = self.workflows()["image-policy.yml"]["jobs"]
        self.assertNotIn("route", jobs)
        self.assertEqual(jobs["tests"]["runs-on"], "ubuntu-24.04")
        self.assertNotIn("needs", jobs["tests"])

    def test_concurrency_in_routed_workflows_leaves_the_router_free(self) -> None:
        workflows = self.workflows()
        for name, workflow in workflows.items():
            if name in UNROUTED:
                continue
            with self.subTest(workflow=name):
                self.assertNotIn("concurrency", workflow)
                self.assertNotIn("concurrency", workflow["jobs"]["route"])
                for job_id, body in workflow["jobs"].items():
                    if job_id == "route":
                        continue
                    pool = "ctr-db" if job_id in CTR_DB_JOBS.get(name, set()) else "ctr-cpu"
                    # A fallback uses the same selector as runs-on for its
                    # concurrency group, so it can start beside a stalled job.
                    selector = ci_route.RUNS_ON[pool].removeprefix("${{ fromJSON(").removesuffix(") }}")
                    prefix = "release-notes" if name == "release.yml" else name.removesuffix(".yml")
                    group = f"{prefix}-${{{{ github.ref }}}}-${{{{ {selector} }}}}"
                    cancel = "${{ github.event_name == 'pull_request' }}" if name == "evidence-operator.yml" else False
                    self.assertEqual(body["concurrency"], {"group": group, "cancel-in-progress": cancel})

    def test_routed_localstack_uses_a_separate_loopback_port_per_job(self) -> None:
        workflows = self.workflows()
        for name, job_id, endpoint_var, wait_step, test_step in (
            ("evidence-operator.yml", "evidence-contract", "EVIDENCE_LOCALSTACK_ENDPOINT",
             "Wait for loopback service endpoint",
             "Require PostgreSQL, S3, KMS, Secrets Manager and HTTP roundtrip"),
            ("ingress-diagnostic.yml", "ingress-diagnostic", "CTR_SQS_TEST_ENDPOINT",
             "Wait for LocalStack", "Instrumented joined durable ingress integration"),
        ):
            with self.subTest(workflow=name):
                job = workflows[name]["jobs"][job_id]
                self.assertEqual(job["services"]["localstack"]["ports"], ["127.0.0.1::4566"])
                steps = {step["name"]: step for step in job["steps"]}
                endpoint = "http://127.0.0.1:${{ job.services.localstack.ports['4566'] }}"
                self.assertEqual(steps[wait_step]["env"][endpoint_var], endpoint)
                self.assertEqual(steps[test_step]["env"][endpoint_var], endpoint)
                self.assertIn(f'"${{{endpoint_var}}}/_localstack/health"', steps[wait_step]["run"])

    def test_actionlint_knows_every_pool_label(self) -> None:
        config = yaml.safe_load((ROOT / ".github/actionlint.yaml").read_text(encoding="utf-8"))
        labels = set(config["self-hosted-runner"]["labels"])
        for pool_labels in ci_route.POOLS.values():
            self.assertLessEqual(set(pool_labels) - {"self-hosted", "linux", "x64"}, labels)

    def test_actionlint_queue_exception_is_scoped_to_changesets(self) -> None:
        config = yaml.safe_load((ROOT / ".github/actionlint.yaml").read_text(encoding="utf-8"))
        patterns = config["paths"][".github/workflows/changesets.yml"]["ignore"]
        self.assertEqual(len(patterns), 1)
        self.assertRegex(
            'unexpected key "queue" for "concurrency" section. expected one of "cancel-in-progress", "group"',
            patterns[0],
        )
        self.assertNotRegex('unexpected key "queue" for "jobs" section', patterns[0])

    def test_router_is_standalone(self) -> None:
        # The route job checks out only scripts/ci_route.py and runs it with the system
        # python3, so it must import nothing outside the standard library.
        source = (ROOT / "scripts/ci_route.py").read_text(encoding="utf-8")
        imports = {line.split()[1].split(".")[0] for line in source.splitlines()
                   if line.startswith(("import ", "from "))}
        self.assertLessEqual(imports, {"__future__", "json", "os", "sys", "urllib", "datetime"})


if __name__ == "__main__":
    unittest.main()
