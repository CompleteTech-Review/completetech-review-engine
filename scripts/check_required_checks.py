#!/usr/bin/env python3
"""Fail when a required status check cannot be produced by a pull-request workflow.

The required check names live in the ruleset export (the single source of truth).
GitHub reports a check under the job's display name, so a workflow rename would
leave a required check that never reports and blocks every merge. This script
compares each required context with the job names that the workflows in
.github/workflows actually produce on pull_request. It is offline: it reads files
only and never calls the GitHub API.

Only one direction is enforced: every required context must be produced. Jobs
that are not required may exist freely.
"""

from __future__ import annotations

import argparse
import itertools
import json
import re
import sys
from pathlib import Path

import yaml

DEFAULT_EXPORT = ".github/rulesets/main-protection.json"
DEFAULT_WORKFLOWS = ".github/workflows"

MATRIX_EXPR = re.compile(r"\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}")
ANY_EXPR = re.compile(r"\$\{\{.*?\}\}")


class CheckError(Exception):
    """Raised for any input this script cannot prove correct."""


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


def _matrix_combinations(matrix: dict) -> tuple[list[str], list[tuple]]:
    if "include" in matrix or "exclude" in matrix:
        raise CheckError("matrix include/exclude is not supported by this check")
    keys = list(matrix)
    value_lists = []
    for key in keys:
        values = matrix[key]
        if not isinstance(values, list) or not all(
            isinstance(v, (str, int, float, bool)) for v in values
        ):
            raise CheckError(f"matrix.{key} must be a list of scalars")
        value_lists.append(values)
    return keys, list(itertools.product(*value_lists))


def job_check_names(job_id: str, job: dict) -> list[str]:
    """Return the check names GitHub reports for one job.

    Raises CheckError for forms this script cannot expand exactly.
    """
    if "uses" in job:
        raise CheckError(f"job {job_id!r} calls a reusable workflow; not supported")
    template = str(job.get("name", job_id))
    matrix = (job.get("strategy") or {}).get("matrix")
    if not matrix:
        if ANY_EXPR.search(template) and not MATRIX_EXPR.search(template):
            raise CheckError(f"job {job_id!r} name uses an unsupported expression")
        return [template]

    keys, combos = _matrix_combinations(matrix)
    names = []
    for combo in combos:
        values = dict(zip(keys, combo))
        if MATRIX_EXPR.search(template):
            name = MATRIX_EXPR.sub(
                lambda m: str(values[m.group(1)]) if m.group(1) in values else _bad(m),
                template,
            )
            if ANY_EXPR.search(name):
                raise CheckError(f"job {job_id!r} name uses an unsupported expression")
        else:
            name = f"{template} ({', '.join(str(v) for v in combo)})"
        names.append(name)
    return names


def _bad(match: re.Match) -> str:
    raise CheckError(f"job name references unknown matrix key {match.group(1)!r}")


class Producer:
    """A pull_request job that reports one or more check names."""

    def __init__(self, source: str, path_filtered: bool, conditional: bool) -> None:
        self.source = source
        self.path_filtered = path_filtered
        self.conditional = conditional

    def describe(self) -> str:
        tags = [t for t, on in (("path-filtered", self.path_filtered), ("conditional", self.conditional)) if on]
        return f"{self.source} ({', '.join(tags)})" if tags else self.source


def pull_request_producers(workflows_dir: Path) -> tuple[dict[str, Producer], list[str]]:
    """Map each check name produced on pull_request to its producer.

    Returns (producers, unresolved). Jobs whose names cannot be expanded exactly are
    returned as unresolved messages instead of being guessed. Jobs that are not
    required are allowed to be unusual; only a required name's producer matters.
    """
    produced: dict[str, Producer] = {}
    unresolved: list[str] = []
    files = sorted(p for p in workflows_dir.iterdir() if p.suffix in (".yml", ".yaml"))
    if not files:
        raise CheckError(f"no workflow files found in {workflows_dir}")
    for path in files:
        doc = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        triggers = _workflow_triggers(doc)
        if "pull_request" not in triggers:
            continue
        pr_filter = triggers.get("pull_request") or {}
        path_filtered = bool(pr_filter.get("paths") or pr_filter.get("paths-ignore"))
        for job_id, job in (doc.get("jobs") or {}).items():
            job = job or {}
            try:
                names = job_check_names(job_id, job)
            except CheckError as exc:
                unresolved.append(f"{path.name}: {exc}")
                continue
            conditional = "if" in job
            for name in names:
                if name in produced:
                    raise CheckError(
                        f"check name {name!r} is produced by both "
                        f"{produced[name].source} and {path.name}"
                    )
                produced[name] = Producer(path.name, path_filtered, conditional)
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
        lines += [f"  {name} <- {prod.describe()}" for name, prod in sorted(produced.items())]
        raise CheckError("\n".join(lines))

    problems = []
    for c in required:
        prod = produced[c]
        if prod.path_filtered:
            problems.append(f"{c!r} comes from path-filtered {prod.source} and would stay pending")
        if prod.conditional:
            problems.append(f"{c!r} comes from {prod.source} which has an `if:`; a required job must always run")
    if problems:
        raise CheckError("\n".join(problems))

    return [f"ok   {c} <- {produced[c].source}" for c in required]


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
