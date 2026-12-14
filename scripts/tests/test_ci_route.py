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
SELF_DB = ["self-hosted", "linux", "x64", "dot", "ctr-db"]
SELF_CPU = ["self-hosted", "linux", "x64", "dot", "ctr-cpu"]

# Jobs that need PostgreSQL or LocalStack fixtures run in the ctr-db pool.
CTR_DB_JOBS = {
    "ci.yml": {"durable-ingress", "database-work", "database-work-2", "database-owned",
               "database-owned-2", "database-operators", "planner-operator"},
    "queue-reference.yml": {"reference"},
    "evidence-operator.yml": {"evidence-contract"},
    "ingress-diagnostic.yml": {"ingress-diagnostic"},
}
# Fail-closed required aggregates only run `test` on their prerequisites' results and
# stay on GitHub-hosted runners, so a required check never waits for a self-hosted slot.
HOSTED_AGGREGATES = {"ci.yml": {"verify", "database"}}
UNROUTED = {"images.yml"}


def stamp(seconds_ago: int) -> str:
    return (NOW - timedelta(seconds=seconds_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def job(status: str, labels: list[str], seconds_ago: int) -> dict:
    return {"status": status, "labels": labels, "created_at": stamp(seconds_ago)}


class FakeApi:
    """Serves canned run and job listings and counts calls like ci_route.Api."""

    def __init__(self, runs: dict[str, list[dict]], jobs: dict[int, list[dict]], fail: bool = False):
        self.runs, self.jobs, self.fail = runs, jobs, fail
        self.calls = 0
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
            return {"jobs": self.jobs.get(run_id, [])}
        status = path.split("status=")[1].split("&")[0]
        return {"workflow_runs": self.runs.get(status, [])}


def run(run_id: int, seconds_ago: int, path: str = ".github/workflows/ci.yml") -> dict:
    return {"id": run_id, "created_at": stamp(seconds_ago), "path": path}


def route(mode: str | None, api: FakeApi | None = None) -> dict[str, object]:
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "output"
        summary = Path(tmp) / "summary"
        env = {"GITHUB_OUTPUT": str(output), "GITHUB_STEP_SUMMARY": str(summary),
               "GITHUB_REPOSITORY": REPO, "GITHUB_RUN_ID": "999", "GH_TOKEN": "t"}
        if mode is not None:
            env["CT_CI_POOL"] = mode
        with redirect_stdout(io.StringIO()):
            assert ci_route.main(env=env, now=NOW, api=api) == 0
        lines = output.read_text(encoding="utf-8").splitlines()
        assert summary.read_text(encoding="utf-8").startswith("| Pool |")
    return {line.split("=", 1)[0]: json.loads(line.split("=", 1)[1]) for line in lines}


class RouteDecisionTests(unittest.TestCase):
    def test_missing_invalid_and_hosted_mode_route_every_pool_hosted(self) -> None:
        for mode in (None, "", "  ", "HOSTED", "hosted", "selfhosted", "on", "auto-ish"):
            with self.subTest(mode=mode):
                self.assertEqual(route(mode), {"ctr-db": "ubuntu-24.04", "ctr-cpu": "ubuntu-24.04"})

    def test_self_mode_routes_every_pool_self_hosted_without_api_calls(self) -> None:
        api = FakeApi({}, {})
        self.assertEqual(route(" Self ", api), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
        self.assertEqual(api.calls, 0)

    def test_auto_with_an_empty_queue_routes_self_hosted(self) -> None:
        api = FakeApi({"queued": [], "in_progress": []}, {})
        self.assertEqual(route("auto", api), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
        self.assertEqual(api.calls, 2)

    def test_dead_man_spills_only_the_stalled_pool_after_four_minutes(self) -> None:
        # The controller is down: a ctr-cpu job has waited 241 s and nothing serves it.
        runs = {"queued": [], "in_progress": [run(1, 400)]}
        jobs = {1: [job("queued", SELF_CPU, 241), job("completed", ["ubuntu-24.04"], 400)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": SELF_DB, "ctr-cpu": "ubuntu-24.04"})
        jobs = {1: [job("queued", SELF_CPU, 240)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": SELF_DB, "ctr-cpu": SELF_CPU})
        jobs = {1: [job("queued", SELF_DB, 600)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": "ubuntu-24.04", "ctr-cpu": SELF_CPU})

    def test_legacy_dot_labels_count_as_ctr_cpu_and_hosted_jobs_are_ignored(self) -> None:
        runs = {"queued": [run(1, 900)], "in_progress": []}
        jobs = {1: [job("queued", ["self-hosted", "linux", "x64", "dot"], 900),
                    job("queued", ["ubuntu-24.04"], 900), job("in_progress", SELF_DB, 900)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs)), {"ctr-db": SELF_DB, "ctr-cpu": "ubuntu-24.04"})

    def test_more_than_twelve_queued_spills(self) -> None:
        runs = {"queued": [run(1, 60)], "in_progress": []}
        for count, expected in ((12, SELF_DB), (13, "ubuntu-24.04")):
            with self.subTest(count=count):
                jobs = {1: [job("queued", SELF_DB, 30)] * count}
                self.assertEqual(route("auto", FakeApi(runs, jobs))["ctr-db"], expected)

    def test_queued_count_is_extrapolated_from_the_sampled_runs(self) -> None:
        # 3 of 6 queued runs are sampled, holding 7 queued jobs: about 14 in that group.
        # The 6 in-progress runs are not sampled and add nothing.
        runs = {"queued": [run(i, 100 + i) for i in range(1, 7)],
                "in_progress": [run(i, 100 + i) for i in range(7, 13)]}
        jobs = {6: [job("queued", SELF_CPU, 30)] * 4, 5: [job("queued", SELF_CPU, 30)] * 3}
        api = FakeApi(runs, jobs)
        self.assertEqual(route("auto", api)["ctr-cpu"], "ubuntu-24.04")
        jobs = {6: [job("queued", SELF_CPU, 30)] * 3, 5: [job("queued", SELF_CPU, 30)] * 3}
        self.assertEqual(route("auto", FakeApi(runs, jobs))["ctr-cpu"], SELF_CPU)  # about 12
        self.assertEqual(api.calls, ci_route.API_CALL_BUDGET)
        sampled = [int(p.split("/runs/")[1].split("/")[0]) for p in api.paths if "/jobs?" in p]
        self.assertEqual(sampled, [6, 5, 4])  # queued runs, oldest first

    def test_busy_in_progress_runs_do_not_inflate_the_queued_count(self) -> None:
        # One sampled queued run holds 1 waiting job; 40 in-progress runs are busy, not queued.
        runs = {"queued": [run(1, 60)], "in_progress": [run(i, 100 + i) for i in range(2, 42)]}
        jobs = {1: [job("queued", SELF_DB, 60)], 41: [job("in_progress", ["ubuntu-24.04"], 140)],
                40: [job("completed", ["ubuntu-24.04"], 140)]}
        self.assertEqual(route("auto", FakeApi(runs, jobs))["ctr-db"], SELF_DB)

    def test_queued_runs_are_sampled_before_older_in_progress_runs(self) -> None:
        # Older in-progress runs (busy GitHub-hosted jobs) must not hide a waiting run.
        runs = {"queued": [run(20, 300)], "in_progress": [run(i, 900 + i) for i in range(1, 6)]}
        jobs = {20: [job("queued", SELF_CPU, 300)]}
        api = FakeApi(runs, jobs)
        self.assertEqual(route("auto", api)["ctr-cpu"], "ubuntu-24.04")
        sampled = [int(p.split("/runs/")[1].split("/")[0]) for p in api.paths if "/jobs?" in p]
        self.assertEqual(sampled, [20, 5, 4])

    def test_this_run_and_unrouted_workflows_are_not_sampled(self) -> None:
        runs = {"queued": [run(999, 9000), run(5, 8000, ".github/workflows/images.yml")],
                "in_progress": [run(6, 10)]}
        api = FakeApi(runs, {6: []})
        route("auto", api)
        self.assertEqual([p for p in api.paths if "/jobs?" in p],
                         [f"/repos/{REPO}/actions/runs/6/jobs?filter=latest&per_page=100"])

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

    def test_every_routed_workflow_carries_the_exact_route_job(self) -> None:
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            with self.subTest(workflow=name):
                jobs = workflow["jobs"]
                self.assertEqual(next(iter(jobs)), "route")
                self.assertEqual(jobs["route"], ci_route.ROUTE_JOB)

    def test_every_job_takes_its_pool_from_the_route_job(self) -> None:
        for name, workflow in self.workflows().items():
            if name in UNROUTED:
                continue
            for job_id, body in workflow["jobs"].items():
                if job_id == "route":
                    continue
                with self.subTest(workflow=name, job=job_id):
                    if job_id in HOSTED_AGGREGATES.get(name, set()):
                        self.assertEqual(body["runs-on"], "ubuntu-24.04")
                        self.assertNotIn("route", body["needs"])
                        continue
                    pool = "ctr-db" if job_id in CTR_DB_JOBS.get(name, set()) else "ctr-cpu"
                    self.assertEqual(body["needs"], ci_route.ROUTE_NEED)
                    self.assertEqual(body["runs-on"], ci_route.RUNS_ON[pool])
                    self.assertNotIn("if", body)

    def test_pool_map_names_only_existing_jobs(self) -> None:
        workflows = self.workflows()
        for name, jobs in {**CTR_DB_JOBS, **HOSTED_AGGREGATES}.items():
            self.assertLessEqual(jobs, set(workflows[name]["jobs"]))

    def test_images_workflow_stays_github_hosted(self) -> None:
        for name in UNROUTED:
            for job_id, body in self.workflows()[name]["jobs"].items():
                with self.subTest(workflow=name, job=job_id):
                    self.assertNotIn("route", json.dumps(body.get("needs", [])))
                    self.assertTrue(str(body["runs-on"]).startswith("ubuntu-"))

    def test_actionlint_knows_every_pool_label(self) -> None:
        config = yaml.safe_load((ROOT / ".github/actionlint.yaml").read_text(encoding="utf-8"))
        labels = set(config["self-hosted-runner"]["labels"])
        for pool_labels in ci_route.POOLS.values():
            self.assertLessEqual(set(pool_labels) - {"self-hosted", "linux", "x64"}, labels)

    def test_router_is_standalone(self) -> None:
        # The route job checks out only scripts/ci_route.py and runs it with the system
        # python3, so it must import nothing outside the standard library.
        source = (ROOT / "scripts/ci_route.py").read_text(encoding="utf-8")
        imports = {line.split()[1].split(".")[0] for line in source.splitlines()
                   if line.startswith(("import ", "from "))}
        self.assertLessEqual(imports, {"__future__", "json", "os", "sys", "urllib", "datetime"})


if __name__ == "__main__":
    unittest.main()
