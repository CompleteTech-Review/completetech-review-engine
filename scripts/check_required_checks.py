#!/usr/bin/env python3
"""Fail when a required status check cannot reliably be produced on pull requests to main.

The required check names live in the ruleset export (the single source of truth).
GitHub reports a check under the job's display name, so a workflow rename would
leave a required check that never reports and blocks every merge. This script
compares each required context with the jobs that the workflows in
.github/workflows produce for pull_request events targeting main. It is offline: it
reads files only and never calls the GitHub API.

Only required contexts are judged. A required context passes only when exactly one
job produces it, that job runs for pull requests into main (branch and activity
filters and no path filter), and every job in its `needs:` chain exists, is
unconditional and is not part of a cycle. The producer and every prerequisite
must use a GitHub-hosted Ubuntu 24.04 runner. Explicitly recognized fail-closed
aggregates (`Lint, typecheck, test, build` on `ci.yml:verify` and
`Database migrations` on `ci.yml:database`) may use `always()` to report failed
prerequisite results. Duplicate YAML mapping keys are rejected before comparison.
Jobs that are not required may use any form this script cannot expand; they are
reported as unresolved only when a required context is missing.
"""

from __future__ import annotations

import argparse
import itertools
import json
import re
import sys
from pathlib import Path

import yaml

try:
    from yaml import CSafeLoader as SafeLoader
except ImportError:  # PyYAML built without LibYAML
    from yaml import SafeLoader

from ci_route import HOSTED
from database_shards import OWNED_DATABASE_FAILURE_ARCHIVES, database_shard_problems
from verify_gate import VERIFY_CONTEXT, verify_aggregate_problems

DEFAULT_EXPORT = ".github/rulesets/main-protection.json"
DEFAULT_WORKFLOWS = ".github/workflows"
PROTECTED_BRANCH = "main"
# Activity types that every pull request check needs: a new PR, a new push, and a reopen.
REQUIRED_PR_ACTIVITY = frozenset({"opened", "synchronize", "reopened"})

MATRIX_EXPR = re.compile(r"\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}")
ANY_EXPR = re.compile(r"\$\{\{.*?\}\}")


class CheckError(Exception):
    """Raised for any input this script cannot prove correct."""


class _UniqueKeySafeLoader(SafeLoader):
    """Reject duplicate mapping keys rather than letting YAML silently overwrite them."""


def _construct_unique_mapping(
    loader: _UniqueKeySafeLoader, node: yaml.MappingNode, deep: bool = False
) -> dict:
    mapping: dict = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise CheckError(f"duplicate YAML mapping key {key!r}")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


_UniqueKeySafeLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_unique_mapping,
)


def load_workflow_yaml(text: str, filename: str) -> dict:
    """Parse workflow YAML strictly, rejecting duplicate mapping keys."""
    try:
        doc = yaml.load(text, Loader=_UniqueKeySafeLoader) or {}
    except CheckError as exc:
        raise CheckError(f"{filename}: {exc}") from exc
    if not isinstance(doc, dict):
        raise CheckError(f"{filename} is not a mapping")
    return doc


def expected_contexts(export: dict) -> list[str]:
    """Return the required status check contexts declared in the ruleset export."""
    contexts: list[str] = []
    for rule in export.get("rules", []):
        if rule.get("type") != "required_status_checks":
            continue
        for check in rule.get("parameters", {}).get("required_status_checks", []):
            contexts.append(check["context"])
    if not contexts:
        raise CheckError("the export declares no required status checks")
    return contexts


def _workflow_triggers(doc: dict) -> dict:
    # PyYAML parses the bare `on:` key as the boolean True (YAML 1.1).
    triggers = doc.get("on", doc.get(True))
    if triggers is None:
        return {}
    if isinstance(triggers, str):
        return {triggers: None}
    if isinstance(triggers, list):
        return {name: None for name in triggers}
    if isinstance(triggers, dict):
        return triggers
    raise CheckError(f"unsupported `on:` value: {triggers!r}")


def _as_list(value: object, field: str) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, list) and all(isinstance(v, str) for v in value):
        return value
    raise CheckError(f"{field} must be a string or a list of strings")


def render_scalar(value: object) -> str:
    """Render a matrix value the way GitHub names checks (booleans are lowercase)."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        if "${{" in value:
            raise CheckError("a matrix value is an expression; not supported")
        return value
    raise CheckError(f"unsupported matrix value {value!r}")


def _matrix_combinations(matrix: object) -> tuple[list[str], list[tuple[str, ...]]]:
    if not isinstance(matrix, dict):
        raise CheckError("strategy.matrix is an expression or not a mapping; not supported")
    if "include" in matrix or "exclude" in matrix:
        raise CheckError("matrix include/exclude is not supported by this check")
    if not matrix:
        raise CheckError("strategy.matrix is empty; not supported")
    keys = list(matrix)
    value_lists = []
    for key in keys:
        values = matrix[key]
        if not isinstance(values, list):
            raise CheckError(f"matrix.{key} is not a literal list")
        value_lists.append([render_scalar(v) for v in values])
    combos = list(itertools.product(*value_lists))
    if not combos:
        raise CheckError("a matrix dimension has no values")
    return keys, combos


def job_check_names(job_id: str, job: dict) -> list[str]:
    """Return the check names GitHub reports for one job.

    Raises CheckError for forms this script cannot expand exactly.
    """
    if not isinstance(job, dict):
        raise CheckError(f"job {job_id!r} is not a mapping")
    if "uses" in job:
        raise CheckError(f"job {job_id!r} calls a reusable workflow; not supported")
    template = job.get("name", job_id)
    if not isinstance(template, str):
        raise CheckError(f"job {job_id!r} has a non-string name")
    strategy = job.get("strategy")
    matrix = None
    if strategy is not None:
        if not isinstance(strategy, dict):
            raise CheckError(f"job {job_id!r} strategy is an expression; not supported")
        matrix = strategy.get("matrix")
    if matrix is None:
        if ANY_EXPR.search(template):
            raise CheckError(f"job {job_id!r} name uses an unsupported expression")
        return [template]

    keys, combos = _matrix_combinations(matrix)
    names = []
    for combo in combos:
        values = dict(zip(keys, combo))
        if MATRIX_EXPR.search(template):
            name = MATRIX_EXPR.sub(lambda m: _lookup(values, m), template)
        elif ANY_EXPR.search(template):
            raise CheckError(f"job {job_id!r} name uses an unsupported expression")
        else:
            name = f"{template} ({', '.join(combo)})"
        if ANY_EXPR.search(name):
            raise CheckError(f"job {job_id!r} name uses an unsupported expression")
        names.append(name)
    return names


def _lookup(values: dict, match: re.Match) -> str:
    if match.group(1) not in values:
        raise CheckError(f"job name references unknown matrix key {match.group(1)!r}")
    return values[match.group(1)]


# The implemented subset of GitHub's workflow filter-pattern syntax:
#   *   zero or more characters, never "/"
#   **  zero or more characters, including "/", but only when neither neighbour is "/"
#   ?   zero or one of the preceding literal character
#   +   one or more of the preceding literal character
# GitHub's globstar that sits next to a "/" (for example "**/main" or "docs/**") can match
# zero path segments, which a plain regex cannot express without approximating, so it is
# rejected. A run of three or more "*" is rejected too: its meaning is not part of the subset
# (a plain "***/main" would otherwise be read as ".*[^/]*/main"). Brackets, escapes, grouping
# and negation are rejected too. Every rejected form fails the check closed; nothing is
# approximated.
_LITERAL_CHARS = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./")


def branch_pattern_regex(pattern: object) -> re.Pattern:
    """Compile one branch filter pattern from the supported subset, or raise CheckError."""
    if not isinstance(pattern, str) or not pattern:
        raise CheckError(f"branch pattern {pattern!r} is empty or not a string")
    if pattern.startswith("!"):
        raise CheckError(f"negated branch pattern {pattern!r} is not supported by this check")
    atoms: list[tuple[str, str]] = []  # (kind, regex); kind is literal, quantified or wild
    i = 0
    while i < len(pattern):
        char = pattern[i]
        if char == "*":
            run = len(pattern[i:]) - len(pattern[i:].lstrip("*"))
            if run >= 3:
                raise CheckError(
                    f"branch pattern {pattern!r} has {run} consecutive '*' characters; runs of "
                    "three or more are not supported (use '*' or '**')"
                )
            if run == 2:
                before = pattern[i - 1 : i] if i > 0 else ""
                after = pattern[i + 2 : i + 3]
                if before == "/" or after == "/":
                    raise CheckError(
                        f"globstar next to '/' in branch pattern {pattern!r} is not modelled; "
                        "use a literal name or a single-segment '*' pattern"
                    )
                atoms.append(("wild", ".*"))
                i += 2
            else:
                atoms.append(("wild", "[^/]*"))
                i += 1
            continue
        if char in "?+":
            if not atoms or atoms[-1][0] != "literal":
                raise CheckError(
                    f"quantifier {char!r} in branch pattern {pattern!r} must follow a literal character"
                )
            _, previous = atoms.pop()
            atoms.append(("quantified", f"(?:{previous}){'?' if char == '?' else '+'}"))
            i += 1
            continue
        if char in _LITERAL_CHARS:
            atoms.append(("literal", re.escape(char)))
            i += 1
            continue
        raise CheckError(f"branch pattern {pattern!r} uses unsupported character {char!r}")
    return re.compile("".join(regex for _, regex in atoms))


def _branch_matches(patterns: list[str], branch: str) -> bool:
    # Compile every pattern first so an unsupported one is reported even after a match.
    compiled = [branch_pattern_regex(pattern) for pattern in patterns]
    return any(regex.fullmatch(branch) is not None for regex in compiled)


def pull_request_filter_problems(pr_filter: object) -> list[str]:
    """Return why a `pull_request` trigger may not run for PRs into main (empty if it does)."""
    if pr_filter is None:
        return []
    if not isinstance(pr_filter, dict):
        return [f"pull_request trigger has an unsupported form: {pr_filter!r}"]
    problems = []
    if pr_filter.get("paths") or pr_filter.get("paths-ignore"):
        problems.append(
            "path-filtered: the check would stay pending on pull requests that touch no matching path"
        )
    if "branches" in pr_filter and "branches-ignore" in pr_filter:
        problems.append("pull_request sets both branches and branches-ignore; not supported")
    try:
        if "branches" in pr_filter:
            patterns = _as_list(pr_filter["branches"], "pull_request.branches")
            if not _branch_matches(patterns, PROTECTED_BRANCH):
                problems.append(f"branches filter does not include {PROTECTED_BRANCH!r}")
        if "branches-ignore" in pr_filter:
            patterns = _as_list(pr_filter["branches-ignore"], "pull_request.branches-ignore")
            if _branch_matches(patterns, PROTECTED_BRANCH):
                problems.append(f"branches-ignore excludes {PROTECTED_BRANCH!r}")
        if "types" in pr_filter:
            types = set(_as_list(pr_filter["types"], "pull_request.types"))
            missing = sorted(REQUIRED_PR_ACTIVITY - types)
            if missing:
                problems.append(f"types omits {', '.join(missing)}; the check would not run on those activities")
    except CheckError as exc:
        problems.append(str(exc))
    return problems


# Exact allowlist: accepting arbitrary expressions or shell would make it impossible
# to prove that skipped, cancelled, missing or failed prerequisites fail the gate.
DATABASE_AGGREGATE = {
    "name": "Database migrations",
    "needs": [
        "database-work",
        "database-work-2",
        "database-operators",
        "planner-operator",
        "database-owned",
        "database-owned-2",
    ],
    "if": "${{ always() }}",
    "runs-on": HOSTED,
    "timeout-minutes": 10,
    "steps": [{
        "name": "Require all database and planner success",
        "shell": "bash",
        "env": {
            "DATABASE_RESULT": "${{ needs.database-work.result }}",
            "DATABASE_SHARD_2_RESULT": "${{ needs.database-work-2.result }}",
            "OPERATORS_RESULT": "${{ needs.database-operators.result }}",
            "PLANNER_RESULT": "${{ needs.planner-operator.result }}",
            "OWNED_RESULT": "${{ needs.database-owned.result }}",
            "OWNED_SHARD_2_RESULT": "${{ needs.database-owned-2.result }}",
        },
        "run": (
            'test "$DATABASE_RESULT" = success '
            '&& test "$DATABASE_SHARD_2_RESULT" = success '
            '&& test "$OPERATORS_RESULT" = success '
            '&& test "$PLANNER_RESULT" = success '
            '&& test "$OWNED_RESULT" = success '
            '&& test "$OWNED_SHARD_2_RESULT" = success\n'
        ),
    }],
}


def database_aggregate_problems(path: Path, job_id: str, job: dict, jobs: dict, workflow: dict) -> list[str]:
    """Recognize only the fixed fail-closed database aggregate and its direct jobs."""
    if path.name != "ci.yml" or job_id != "database" or job != DATABASE_AGGREGATE:
        return [f"job {job_id!r} has an `if:` condition"]
    problems = database_shard_problems(jobs, workflow)
    for need in DATABASE_AGGREGATE["needs"]:
        dependency = jobs.get(need)
        if not isinstance(dependency, dict):
            problems.append(f"aggregate prerequisite {need!r} is missing or invalid")
            continue
        if any(key in dependency for key in ("if", "continue-on-error", "strategy", "uses")):
            problems.append(f"aggregate prerequisite {need!r} has unsupported job controls")
        if "needs" in dependency:
            problems.append(f"aggregate prerequisite {need!r} must run independently")
        steps = dependency.get("steps")
        if not isinstance(steps, list) or not steps:
            problems.append(f"aggregate prerequisite {need!r} has no steps")
            continue
        expected_archive = OWNED_DATABASE_FAILURE_ARCHIVES.get(need)
        if expected_archive is not None and steps[-1] != expected_archive:
            problems.append(f"owned database prerequisite {need!r} is missing its exact failure archive step")
        for index, step in enumerate(steps):
            if (expected_archive is not None and index == len(steps) - 1
                    and step == expected_archive):
                continue
            if not isinstance(step, dict) or "if" in step or "continue-on-error" in step:
                problems.append(f"aggregate prerequisite {need!r} has conditional or tolerant steps")
    return problems


def job_chain_problems(job_id: str, jobs: dict, stack: frozenset[str]) -> list[str]:
    """Check the runner of one job and the transitive `needs:` chain."""
    problems: list[str] = []
    job = jobs[job_id] if isinstance(jobs[job_id], dict) else {}
    if job.get("runs-on") != HOSTED:
        problems.append(f"job {job_id!r} must run on GitHub-hosted {HOSTED}")
    for need in _as_list(job.get("needs"), f"job {job_id!r} needs"):
        if need not in jobs:
            problems.append(f"job {job_id!r} needs missing job {need!r}")
            continue
        if need in stack:
            problems.append(f"job {job_id!r} is in a needs cycle through {need!r}")
            continue
        dependency = jobs[need] if isinstance(jobs[need], dict) else {}
        if "if" in dependency:
            problems.append(f"job {job_id!r} needs {need!r}, which has an `if:` condition")
        problems += job_chain_problems(need, jobs, stack | {need})
    return problems


class Producer:
    """A job that reports one check name for pull_request events."""

    def __init__(self, source: str, problems: list[str]) -> None:
        self.source = source
        self.problems = problems

    def describe(self) -> str:
        return f"{self.source} ({'; '.join(self.problems)})" if self.problems else self.source


REQUIRED_AGGREGATE_OWNERS = {
    VERIFY_CONTEXT: "ci.yml:verify",
    DATABASE_AGGREGATE["name"]: "ci.yml:database",
}


def pull_request_producers(workflows_dir: Path) -> tuple[dict[str, list[Producer]], list[str]]:
    """Map each check name produced on pull_request to its producers, with problems attached.

    Returns (produced, unresolved). A job whose names cannot be expanded exactly is
    returned as an unresolved message, not guessed.
    """
    produced: dict[str, list[Producer]] = {}
    unresolved: list[str] = []
    files = sorted(p for p in workflows_dir.iterdir() if p.suffix in (".yml", ".yaml"))
    if not files:
        raise CheckError(f"no workflow files found in {workflows_dir}")
    for path in files:
        doc = load_workflow_yaml(path.read_text(encoding="utf-8"), path.name)
        triggers = _workflow_triggers(doc)
        if "pull_request" not in triggers:
            continue
        workflow_problems = pull_request_filter_problems(triggers["pull_request"])
        jobs = doc.get("jobs") or {}
        if not isinstance(jobs, dict):
            raise CheckError(f"{path.name} jobs is not a mapping")
        for job_id, job in jobs.items():
            try:
                names = job_check_names(job_id, job)
                problems = list(workflow_problems)
                if isinstance(job, dict):
                    if path.name == "ci.yml" and job_id == "database":
                        problems += database_aggregate_problems(path, job_id, job, jobs, doc)
                    elif path.name == "ci.yml" and job_id == "verify":
                        problems += verify_aggregate_problems(path, job_id, job, jobs, doc)
                    elif "if" in job:
                        problems.append(f"job {job_id!r} has an `if:` condition")
                problems += job_chain_problems(job_id, jobs, frozenset({job_id}))
            except (CheckError, TypeError, AttributeError, KeyError) as exc:
                unresolved.append(f"{path.name}: job {job_id!r}: {exc}")
                continue
            for name in names:
                produced.setdefault(name, []).append(Producer(f"{path.name}:{job_id}", problems))
    return produced, unresolved


def compare(export_path: Path, workflows_dir: Path) -> list[str]:
    """Return the report lines for a passing comparison; raise CheckError otherwise."""
    export = json.loads(export_path.read_text(encoding="utf-8"))
    required = expected_contexts(export)
    produced, unresolved = pull_request_producers(workflows_dir)

    missing = [c for c in required if c not in produced]
    if missing:
        lines = ["required checks not produced by any pull_request workflow:"]
        lines += [f"  missing: {c}" for c in missing]
        if unresolved:
            lines += ["jobs this check could not resolve (they may be the missing names):"]
            lines += [f"  {u}" for u in unresolved]
        lines += ["produced on pull_request:"]
        lines += [f"  {name} <- {', '.join(p.describe() for p in prods)}" for name, prods in sorted(produced.items())]
        raise CheckError("\n".join(lines))

    problems: list[str] = []
    for context in required:
        producers = produced[context]
        if len(producers) > 1:
            sources = ", ".join(p.source for p in producers)
            problems.append(f"{context!r} is produced by more than one job: {sources}")
        expected_owner = REQUIRED_AGGREGATE_OWNERS.get(context)
        for producer in producers:
            if expected_owner is not None and producer.source != expected_owner:
                problems.append(
                    f"{context!r} must be produced by {expected_owner}, not {producer.source}"
                )
            problems += [f"{context!r} from {producer.source}: {problem}" for problem in producer.problems]
    if problems:
        raise CheckError("\n".join(problems))

    return [f"ok   {c} <- {produced[c][0].source}" for c in required]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--export", default=DEFAULT_EXPORT)
    parser.add_argument("--workflows", default=DEFAULT_WORKFLOWS)
    args = parser.parse_args(argv)
    try:
        lines = compare(Path(args.export), Path(args.workflows))
    except (CheckError, OSError, ValueError, KeyError, yaml.YAMLError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1
    print("\n".join(lines))
    print("required checks match the workflow job names.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
