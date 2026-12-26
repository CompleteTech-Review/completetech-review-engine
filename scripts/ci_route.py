#!/usr/bin/env python3
"""Route job: choose self-hosted pools or GitHub-hosted runners for this workflow run.

For protected main pushes, schedules and manual runs in self or auto mode, routed
workflows run this script from refs/heads/main on a GitHub-hosted runner with
GITHUB_TOKEN (actions: read, contents: read). A router failure is advisory and
leaves the workloads on GitHub-hosted runners. The GitHub runner group policy
limits access to the protected workflows.
CI, Planning, Queue reference and Image policy always run on GitHub-hosted
runners, as do the other workflows that lack a route job.

The self-hosted selectors name the dot runner group and use these labels:

  ctr-db   jobs with PostgreSQL or LocalStack fixtures; self-hosted labels
           [self-hosted, linux, x64, dot, ctr-db]
  ctr-cpu  other routed Linux jobs; self-hosted labels [self-hosted, linux, x64, dot, ctr-cpu]

The repository variable CT_CI_POOL selects the mode (case-insensitive):

  hosted (also when missing or invalid)  routed jobs run GitHub-hosted
  self                                   routed jobs run self-hosted
  auto                                   per pool: GitHub-hosted when that pool's oldest
                                         queued self-hosted job has waited more than 4 min
                                         or more than 12 are queued, otherwise self-hosted

`auto` samples the oldest eligible main runs within each status, with at least
one lookup for each nonempty status. If an unsampled eligible run could hide a
job older than the wait threshold, a listing is truncated, or an API call fails,
both pools go hosted.
The script makes at most 5 API calls and uses only the Python standard library,
so the route job needs no setup step.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone

HOSTED = "ubuntu-24.04"
RUNNER_GROUP = "dot"
TRUSTED_BRANCH = "main"
TRUSTED_REF = f"refs/heads/{TRUSTED_BRANCH}"
TRUSTED_EVENTS = ("push", "schedule", "workflow_dispatch")
POOLS = {
    "ctr-db": ["self-hosted", "linux", "x64", "dot", "ctr-db"],
    "ctr-cpu": ["self-hosted", "linux", "x64", "dot", "ctr-cpu"],
}
MODES = ("auto", "hosted", "self")
MAX_QUEUED_AGE_SECONDS = 4 * 60
MAX_QUEUED = 12
API_CALL_BUDGET = 5
RUN_LIST_CALLS = 2  # queued runs, in-progress runs
SAMPLED_RUNS = API_CALL_BUDGET - RUN_LIST_CALLS
ROUTED_WORKFLOWS = frozenset({
    ".github/workflows/evidence-operator.yml",
    ".github/workflows/ingress-diagnostic.yml",
    ".github/workflows/release.yml",
    ".github/workflows/tenant-isolation.yml",
})

# scripts/tests/test_ci_route.py checks the route job and the pool expressions against these.
ROUTE_NEED = "route"
ROUTE_JOB = {
    "name": "Route runners",
    "if": "${{ github.ref == 'refs/heads/main' && github.ref_protected && "
          "(github.event_name == 'push' || github.event_name == 'schedule' || "
          "github.event_name == 'workflow_dispatch') && "
          "(vars.CT_CI_POOL == 'self' || vars.CT_CI_POOL == 'auto') }}",
    "runs-on": HOSTED,
    "timeout-minutes": 5,
    "continue-on-error": True,
    "permissions": {"actions": "read", "contents": "read"},
    # Check the runner's status before GitHub applies job-level continue-on-error.
    "outputs": {
        pool: f"${{{{ (job.status == 'success' && steps.route.outputs.{pool}) || '' }}}}"
        for pool in POOLS
    },
    "steps": [
        {
            "name": "Checkout router",
            "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
            "with": {
                "persist-credentials": False,
                "ref": TRUSTED_REF,
                "sparse-checkout": "scripts/ci_route.py",
                "sparse-checkout-cone-mode": False,
            },
        },
        {
            "name": "Choose runners",
            "id": "route",
            "env": {
                "CT_CI_POOL": "${{ vars.CT_CI_POOL }}",
                "GH_TOKEN": "${{ github.token }}",
            },
            "run": "python3 scripts/ci_route.py\n",
        },
    ],
}
RUNS_ON = {
    pool: ("${{ fromJSON((needs.route.result == 'success' && "
           f"needs.route.outputs.{pool}) || '{json.dumps(HOSTED)}') }}}}")
    for pool in POOLS
}


def parse_mode(value: str | None) -> str:
    """Return the routing mode; a missing or unknown value means hosted."""
    # Match the case-insensitive literal comparisons in the workflow job condition.
    mode = (value or "").lower()
    return mode if mode in MODES else "hosted"


def _parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def job_pool(labels: list[str]) -> str | None:
    """Return the pool a queued job waits for, or None when it does not wait for self-hosted."""
    lowered = {label.lower() for label in labels}
    if "self-hosted" not in lowered:
        return None
    return "ctr-db" if "ctr-db" in lowered else "ctr-cpu"


def pool_backlog(groups: dict[str, list[dict]], jobs_by_run: dict[int, list[dict]], now: datetime) -> dict:
    """Summarize queued self-hosted jobs per pool from a sample of the active runs.

    `groups` maps each run status to the eligible active runs, excluding this one.
    `jobs_by_run` holds the jobs of the sampled runs. The oldest wait is the
    oldest queued job seen. The queued count is extrapolated within each status
    group from that group's sampled runs.
    """
    backlog = {pool: {"oldest_seconds": 0, "queued": 0} for pool in POOLS}
    for runs in groups.values():
        sampled = [run["id"] for run in runs if run["id"] in jobs_by_run]
        counts = dict.fromkeys(POOLS, 0)
        for run_id in sampled:
            for job in jobs_by_run[run_id]:
                if job.get("status") != "queued":
                    continue
                pool = job_pool(job.get("labels") or [])
                if pool is None:
                    continue
                age = max(0, int((now - _parse_time(job["created_at"])).total_seconds()))
                counts[pool] += 1
                backlog[pool]["oldest_seconds"] = max(backlog[pool]["oldest_seconds"], age)
        for pool, count in counts.items():
            if sampled:
                backlog[pool]["queued"] += -(-count * len(runs) // len(sampled))  # ceiling
    return backlog


def choose(mode: str, backlog: dict | None) -> dict[str, dict]:
    """Return {pool: {"target": "hosted" | "self-hosted", "reason": str}}."""
    decisions = {}
    for pool in POOLS:
        if mode == "self":
            decisions[pool] = {"target": "self-hosted", "reason": "CT_CI_POOL=self"}
        elif mode == "hosted":
            decisions[pool] = {"target": "hosted", "reason": "CT_CI_POOL is hosted, missing or invalid"}
        elif backlog is None:
            decisions[pool] = {"target": "hosted", "reason": "auto: queue data unavailable or incomplete"}
        else:
            entry = backlog[pool]
            if entry["oldest_seconds"] > MAX_QUEUED_AGE_SECONDS:
                reason = f"auto: oldest queued {pool} job waited {entry['oldest_seconds']} s"
                decisions[pool] = {"target": "hosted", "reason": reason}
            elif entry["queued"] > MAX_QUEUED:
                reason = f"auto: about {entry['queued']} {pool} jobs queued"
                decisions[pool] = {"target": "hosted", "reason": reason}
            else:
                reason = (f"auto: {entry['queued']} queued, oldest {entry['oldest_seconds']} s")
                decisions[pool] = {"target": "self-hosted", "reason": reason}
    return decisions


def runs_on_value(pool: str, target: str) -> str:
    """Return the JSON the pool's jobs pass to fromJSON() in runs-on."""
    selector = {"group": RUNNER_GROUP, "labels": POOLS[pool]} if target == "self-hosted" else HOSTED
    return json.dumps(selector, separators=(",", ":"))


class Api:
    """Minimal GitHub REST client with a hard call budget."""

    def __init__(self, token: str, base: str, budget: int = API_CALL_BUDGET) -> None:
        self.token = token
        self.base = base.rstrip("/")
        self.calls = 0
        self.budget = budget

    def get(self, path: str) -> dict:
        if self.calls >= self.budget:
            raise RuntimeError("API call budget exhausted")
        self.calls += 1
        request = urllib.request.Request(self.base + path, headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "ctr-ci-route",
        })
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.load(response)


def fetch_backlog(api: Api, repository: str, current_run: int, now: datetime) -> dict | None:
    groups: dict[str, list[dict]] = {}
    seen: set[int] = set()
    for status in ("queued", "in_progress"):
        page = api.get(
            f"/repos/{repository}/actions/runs?branch={TRUSTED_BRANCH}&status={status}&per_page=100"
        )
        runs = page["workflow_runs"]
        if page["total_count"] != len(runs):
            return None
        batch = [run for run in runs
                 if run["id"] != current_run and run["id"] not in seen
                 and run.get("path") in ROUTED_WORKFLOWS
                 and run.get("event") in TRUSTED_EVENTS
                 and run.get("head_branch") == TRUSTED_BRANCH]
        seen.update(run["id"] for run in batch)
        groups[status] = sorted(batch, key=lambda run: (run["created_at"], run["id"]))
    # A run is already in progress after its hosted route job starts. Reserve a
    # lookup for that group even when the queued group could fill the sample.
    queued_slots = SAMPLED_RUNS - 1 if groups["in_progress"] else SAMPLED_RUNS
    sample = (groups["queued"][:queued_slots] + groups["in_progress"])[:SAMPLED_RUNS]
    jobs_by_run = {}
    for run in sample:
        page = api.get(f"/repos/{repository}/actions/runs/{run['id']}/jobs?filter=latest&per_page=100")
        jobs = page["jobs"]
        if page["total_count"] != len(jobs):
            return None
        jobs_by_run[run["id"]] = jobs
    # A job cannot have waited longer than its run has existed. Recent
    # unsampled runs can affect the count estimate, but cannot hide a stall.
    for runs in groups.values():
        for run in runs:
            if (run["id"] not in jobs_by_run
                    and (now - _parse_time(run["created_at"])).total_seconds() > MAX_QUEUED_AGE_SECONDS):
                return None
    return pool_backlog(groups, jobs_by_run, now)


def main(env: dict[str, str] | None = None, now: datetime | None = None, api: Api | None = None) -> int:
    env = dict(os.environ) if env is None else env
    now = now or datetime.now(timezone.utc)
    # Actions comparisons ignore case. Require the exact protected ref here.
    trusted = env.get("GITHUB_REF") == TRUSTED_REF and env.get("GITHUB_EVENT_NAME") in TRUSTED_EVENTS
    mode = parse_mode(env.get("CT_CI_POOL")) if trusted else "hosted"
    backlog = None
    if mode == "auto":
        try:
            api = api or Api(env["GH_TOKEN"], env.get("GITHUB_API_URL", "https://api.github.com"))
            backlog = fetch_backlog(api, env["GITHUB_REPOSITORY"], int(env.get("GITHUB_RUN_ID", "0")), now)
        except Exception as exc:  # noqa: BLE001 - any lookup error routes hosted
            print(f"::warning::route: queue lookup failed ({type(exc).__name__}); using GitHub-hosted runners")
    decisions = choose(mode, backlog)
    if not trusted:
        for decision in decisions.values():
            decision["reason"] = "routing is limited to protected main runs"
    lines = [f"{pool}={runs_on_value(pool, d['target'])}" for pool, d in decisions.items()]
    summary = ["| Pool | Runners | Reason |", "| --- | --- | --- |"]
    summary += [f"| {pool} | {d['target']} | {d['reason']} |" for pool, d in decisions.items()]
    for pool, decision in decisions.items():
        print(f"route: {pool} -> {decision['target']} ({decision['reason']})")
    output = env.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")
    else:
        print("\n".join(lines))
    step_summary = env.get("GITHUB_STEP_SUMMARY")
    if step_summary:
        with open(step_summary, "a", encoding="utf-8") as handle:
            handle.write("\n".join(summary) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
