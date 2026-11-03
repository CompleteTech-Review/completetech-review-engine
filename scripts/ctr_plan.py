#!/usr/bin/env python3
"""Validate the approved planning manifest and sync readiness from live state.

The manifest is the source of truth for the program's hierarchy, labels,
milestones, fields, views, coverage and milestone gates. This validator fails on
unknown references, duplicate keys, hierarchy or dependency cycles, and statistics
that drift from the items.

`approval.sha256` is format-checked only (64 lowercase hex characters); it is
never recomputed from the manifest content. The approval binds a manifest
version to its blob at approval time — see docs/governance/manifest-change-control.md.

Usage:
    python3 scripts/ctr_plan.py validate [--manifest planning/manifest.yaml]
    python3 scripts/ctr_plan.py sync [--dry-run | --apply] [--max-writes N]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError:  # pragma: no cover - exercised by the CLI error path
    yaml = None

REQUIRED_SECTIONS = (
    "manifest",
    "defaults",
    "taxonomy",
    "requirements",
    "gates",
    "critical_paths",
    "coverage",
    "stats",
    "items",
    "approval",
)

LEVELS = {"Program", "Epic", "Feature", "Task"}
PARENT_LEVEL = {"Epic": "Program", "Feature": "Epic", "Task": "Feature"}
BUILTIN_VIEW_FIELDS = {
    "Title",
    "Assignees",
    "Labels",
    "Milestone",
    "Linked pull requests",
    "Sub-issues progress",
    "Parent issue",
}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


def _is_scalar(value: Any) -> bool:
    """True for values that are safe to use as a Counter key or set member."""
    return isinstance(value, (str, int, float, bool))


class ManifestError(Exception):
    """Raised when the manifest cannot be loaded."""


def load_manifest(path: Path) -> dict[str, Any]:
    """Load a YAML or JSON manifest and require a mapping at the root."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ManifestError(f"cannot read {path}: {exc}") from exc

    if path.suffix == ".json":
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ManifestError(f"{path} is not valid JSON: {exc}") from exc
    else:
        if yaml is None:
            raise ManifestError(
                "PyYAML is required to read YAML manifests; install it with "
                "`python3 -m pip install pyyaml` or validate the JSON mirror instead."
            )
        try:
            data = yaml.safe_load(text)
        except yaml.YAMLError as exc:
            raise ManifestError(f"{path} is not valid YAML: {exc}") from exc

    if not isinstance(data, dict):
        raise ManifestError(f"{path} must contain a mapping at the root")
    return data


def _find_cycle(graph: dict[str, list[str]]) -> list[str] | None:
    """Return one cycle as a node list, or None when the graph is acyclic.

    Iterative depth-first search. A recursive visit overflowed Python's
    recursion limit on a parent chain roughly a thousand items deep, which is
    a legal (if unwise) manifest shape, so the visit stack lives on the heap:
    depth costs memory, not stack frames. `path` and `frames` stay in lockstep
    (frames[i] iterates the neighbours of path[i]).
    """
    state: dict[str, int] = {}
    for start in graph:
        if state.get(start, 0) != 0:
            continue
        state[start] = 1
        path: list[Any] = [start]
        frames: list[Any] = [iter(graph.get(start, []))]
        while frames:
            neighbour = next(frames[-1], None)
            if neighbour is None:
                frames.pop()
                state[path.pop()] = 2
                continue
            if state.get(neighbour) == 1:
                return path[path.index(neighbour) :] + [neighbour]
            if state.get(neighbour, 0) == 0:
                state[neighbour] = 1
                path.append(neighbour)
                frames.append(iter(graph.get(neighbour, [])))
    return None


def _index_names(entries: Any, field: str, label: str, errors: list[str]) -> dict[str, Any]:
    """Index taxonomy entries by name/key, reporting duplicates and bad shapes."""
    indexed: dict[str, Any] = {}
    if not isinstance(entries, list):
        errors.append(f"{label} must be a list")
        return indexed
    for position, entry in enumerate(entries):
        if not isinstance(entry, dict):
            errors.append(f"{label}[{position}] must be a mapping")
            continue
        name = entry.get(field)
        if not isinstance(name, str) or not name:
            errors.append(f"{label}[{position}] is missing a non-empty {field!r}")
            continue
        if name in indexed:
            errors.append(f"{label} contains duplicate {field} {name!r}")
            continue
        indexed[name] = entry
    return indexed


def _compare_stats(data: dict[str, Any], errors: list[str]) -> None:
    """Recompute every derivable statistic and fail if the stored value drifts."""
    stats = data.get("stats")
    if not isinstance(stats, dict):
        errors.append("stats must be a mapping")
        return

    taxonomy = data["taxonomy"]
    raw_items = data["items"]
    items = [item for item in raw_items if isinstance(item, dict)]
    raw_labels = taxonomy.get("labels")
    label_count = len(raw_labels) if isinstance(raw_labels, list) else 0

    def field_value(item: dict[str, Any], name: str) -> Any:
        fields = item.get("fields")
        return fields.get(name) if isinstance(fields, dict) else None

    def label_list(item: dict[str, Any]) -> list[str]:
        labels = item.get("labels")
        return labels if isinstance(labels, list) else []

    def blocker_list(item: dict[str, Any]) -> list[str]:
        blockers = item.get("blocked_by")
        return blockers if isinstance(blockers, list) else []

    by_level = Counter(
        item.get("level") for item in items if item.get("level") in LEVELS
    )
    by_status = Counter(
        value for item in items if _is_scalar(value := field_value(item, "Status"))
    )
    by_readiness = Counter(
        value for item in items if _is_scalar(value := field_value(item, "Readiness"))
    )
    by_priority = Counter(
        value for item in items if _is_scalar(value := field_value(item, "Priority"))
    )
    tasks = [item for item in items if item.get("level") == "Task"]
    tasks_by_milestone = Counter(
        value
        for item in tasks
        if _is_scalar(value := item.get("milestone"))
    )
    tasks_by_size = Counter(
        value for item in tasks if _is_scalar(value := field_value(item, "Size"))
    )
    tasks_by_area = Counter(
        label.split(":", 1)[1]
        for item in tasks
        for label in label_list(item)
        if isinstance(label, str) and label.startswith("area:")
    )
    needs = Counter(
        label
        for item in items
        for label in label_list(item)
        if isinstance(label, str) and label.startswith("needs:")
    )

    blocks = Counter()
    for item in items:
        for blocker in blocker_list(item):
            if isinstance(blocker, str):
                blocks[blocker] += 1
    children = Counter(
        parent for item in items if isinstance((parent := item.get("parent")), str)
    )

    computed: dict[str, Any] = {
        "items": len(items),
        "parent_links": sum(1 for item in items if item.get("parent")),
        "blocked_by_edges": sum(len(blocker_list(item)) for item in items),
        "labels": label_count,
        "field_values": sum(
            len(item["fields"]) for item in items if isinstance(item.get("fields"), dict)
        ),
        "by_level": dict(by_level),
        "by_status": dict(by_status),
        "by_readiness": dict(by_readiness),
        "by_priority": dict(by_priority),
        "tasks_by_milestone": dict(tasks_by_milestone),
        "tasks_by_size": dict(tasks_by_size),
        "tasks_by_area": dict(tasks_by_area),
        "needs": dict(needs),
        "max_blocking": max(blocks.values()) if blocks else 0,
        "max_blocked_by": max((len(blocker_list(item)) for item in items), default=0),
        "max_children": max(children.values()) if children else 0,
    }

    for key, expected in computed.items():
        actual = stats.get(key)
        if actual != expected:
            errors.append(
                f"stats.{key} is {actual!r} but the items and taxonomy produce {expected!r}"
            )


def validate_manifest(data: dict[str, Any]) -> list[str]:
    """Return a list of validation errors; an empty list means the manifest is valid."""
    errors: list[str] = []

    if not isinstance(data, dict):
        return ["manifest root must be a mapping"]

    for section in REQUIRED_SECTIONS:
        if section not in data:
            errors.append(f"missing required section {section!r}")
    if errors:
        return errors

    manifest = data["manifest"]
    defaults = data["defaults"]
    taxonomy = data["taxonomy"]
    if not isinstance(manifest, dict):
        errors.append("manifest must be a mapping")
    if not isinstance(defaults, dict):
        errors.append("defaults must be a mapping")
    if not isinstance(taxonomy, dict):
        errors.append("taxonomy must be a mapping")
    if errors:
        return errors

    labels = _index_names(taxonomy.get("labels"), "name", "taxonomy.labels", errors)
    issue_types = _index_names(taxonomy.get("issue_types"), "name", "taxonomy.issue_types", errors)
    milestones = _index_names(taxonomy.get("milestones"), "key", "taxonomy.milestones", errors)
    fields = _index_names(taxonomy.get("fields"), "name", "taxonomy.fields", errors)
    views = _index_names(taxonomy.get("views"), "name", "taxonomy.views", errors)

    # Field options must be a list of mappings; the single-select value check
    # below would otherwise raise AttributeError on an options list of plain
    # strings or other non-mapping entries.
    for field_name, field in fields.items():
        options = field.get("options")
        if options is None:
            continue
        if not isinstance(options, list):
            errors.append(f"taxonomy.fields[{field_name!r}] options must be a list")
            continue
        for position, option in enumerate(options):
            if not isinstance(option, dict):
                errors.append(
                    f"taxonomy.fields[{field_name!r}] option {position} must be a mapping"
                )

    # Requirements have a unique CTR-REQ/CTR-OPS id.
    requirements = data["requirements"]
    requirement_ids: set[str] = set()
    if not isinstance(requirements, list):
        errors.append("requirements must be a list")
    else:
        for position, requirement in enumerate(requirements):
            if not isinstance(requirement, dict):
                errors.append(f"requirements[{position}] must be a mapping")
                continue
            req_id = requirement.get("id")
            if not isinstance(req_id, str) or not req_id:
                errors.append(f"requirements[{position}] is missing an id")
            elif req_id in requirement_ids:
                errors.append(f"duplicate requirement id {req_id!r}")
            else:
                requirement_ids.add(req_id)

    # Items: unique keys first, then references.
    items = data["items"]
    if not isinstance(items, list):
        errors.append("items must be a list")
        return errors

    by_key: dict[str, dict[str, Any]] = {}
    for position, item in enumerate(items):
        if not isinstance(item, dict):
            errors.append(f"items[{position}] must be a mapping")
            continue
        key = item.get("key")
        if not isinstance(key, str) or not key:
            errors.append(f"items[{position}] is missing a non-empty key")
            continue
        if key in by_key:
            errors.append(f"duplicate item key {key!r}")
            continue
        by_key[key] = item

    for key, item in by_key.items():
        level = item.get("level")
        if level not in LEVELS:
            errors.append(f"{key}: unknown level {level!r}")
        issue_type = item.get("issue_type")
        if not isinstance(issue_type, str) or issue_type not in issue_types:
            errors.append(f"{key}: unknown issue_type {issue_type!r}")
        if not isinstance(item.get("title"), str) or not item.get("title"):
            errors.append(f"{key}: missing a non-empty title")

        milestone = item.get("milestone")
        if milestone is not None and (
            not isinstance(milestone, str) or milestone not in milestones
        ):
            errors.append(f"{key}: unknown milestone {milestone!r}")

        item_labels = item.get("labels", [])
        if not isinstance(item_labels, list):
            errors.append(f"{key}: labels must be a list")
        else:
            for label in item_labels:
                if not isinstance(label, str) or label not in labels:
                    errors.append(f"{key}: unknown label {label!r}")

        parent = item.get("parent")
        if level == "Program":
            if parent is not None:
                errors.append(f"{key}: Program must not have a parent")
        elif parent is None:
            errors.append(f"{key}: {level} must have a parent")
        elif not isinstance(parent, str) or parent not in by_key:
            errors.append(f"{key}: unknown parent {parent!r}")
        else:
            expected = PARENT_LEVEL.get(level)
            actual = by_key[parent].get("level")
            if expected and actual != expected:
                errors.append(
                    f"{key}: {level} parent {parent!r} is {actual!r}, expected {expected!r}"
                )

        blocked_by = item.get("blocked_by", [])
        if not isinstance(blocked_by, list):
            errors.append(f"{key}: blocked_by must be a list")
        else:
            for blocker in blocked_by:
                if not isinstance(blocker, str) or blocker not in by_key:
                    errors.append(f"{key}: unknown blocked_by reference {blocker!r}")
            if key in blocked_by:
                errors.append(f"{key}: item blocks itself")

        item_fields = item.get("fields", {})
        if not isinstance(item_fields, dict):
            errors.append(f"{key}: fields must be a mapping")
        else:
            for field_name, value in item_fields.items():
                field = fields.get(field_name)
                if field is None:
                    errors.append(f"{key}: unknown field {field_name!r}")
                    continue
                if field.get("type") == "single_select" and value is not None:
                    # Skip non-mapping options: a malformed options list is
                    # reported in the taxonomy loop above and must not crash
                    # this per-item check.
                    allowed = {
                        option.get("name")
                        for option in field.get("options") or []
                        if isinstance(option, dict)
                    }
                    if not isinstance(value, str) or value not in allowed:
                        errors.append(f"{key}: field {field_name!r} has unknown value {value!r}")
            if item_fields.get("Key") != key:
                errors.append(f"{key}: fields.Key must equal the item key")
            if level and item_fields.get("Level") != level:
                errors.append(f"{key}: fields.Level must equal the item level")

        traces = item.get("traces", [])
        if not isinstance(traces, list):
            errors.append(f"{key}: traces must be a list")
        else:
            for trace in traces:
                if not isinstance(trace, str) or trace not in requirement_ids:
                    errors.append(f"{key}: trace {trace!r} is not a requirement id")

    parent_graph = {
        key: [item["parent"]]
        for key, item in by_key.items()
        if isinstance(item.get("parent"), str)
    }
    parent_cycle = _find_cycle(parent_graph)
    if parent_cycle:
        errors.append(f"parent hierarchy contains a cycle: {' -> '.join(parent_cycle)}")

    blocked_graph = {
        key: [blocker for blocker in item["blocked_by"] if isinstance(blocker, str)]
        for key, item in by_key.items()
        if isinstance(item.get("blocked_by"), list)
    }
    blocked_cycle = _find_cycle(blocked_graph)
    if blocked_cycle:
        errors.append(f"blocked_by graph contains a cycle: {' -> '.join(blocked_cycle)}")

    # Coverage must reference real requirements and real items, and cover every task.
    coverage = data["coverage"]
    coverage_is_mapping = isinstance(coverage, dict)
    if not coverage_is_mapping:
        errors.append("coverage must be a mapping")
        coverage = {}
    covered_items: set[str] = set()
    for req_id, keys in coverage.items():
        if req_id not in requirement_ids:
            errors.append(f"coverage references unknown requirement {req_id!r}")
        if not isinstance(keys, list):
            errors.append(f"coverage[{req_id!r}] must be a list")
            continue
        for covered in keys:
            if not isinstance(covered, str) or covered not in by_key:
                errors.append(f"coverage[{req_id!r}] references unknown item {covered!r}")
            else:
                covered_items.add(covered)
    if coverage_is_mapping:
        for req_id in requirement_ids:
            if req_id not in coverage:
                errors.append(f"requirement {req_id!r} has no coverage entry")
        for key, item in by_key.items():
            if item.get("level") == "Task" and key not in covered_items:
                errors.append(f"task {key!r} is not covered by any requirement")

    # Gates must point at a real task in the matching milestone.
    gates = data["gates"]
    if not isinstance(gates, dict):
        errors.append("gates must be a mapping")
        gates = {}
    if set(gates) != set(milestones):
        # Manifest keys can be mixed types (a YAML `on:` key parses as bool
        # True), so sort with key=str: a bare sorted() would raise TypeError
        # while composing this very diagnostic.
        errors.append(
            "gates must define exactly the milestone keys "
            f"{sorted(milestones, key=str)}; got {sorted(gates, key=str)}"
        )
    for milestone_key, gate_key in gates.items():
        if not isinstance(gate_key, str):
            errors.append(f"gate {milestone_key} has a non-string item reference {gate_key!r}")
            continue
        gate = by_key.get(gate_key)
        if gate is None:
            errors.append(f"gate {milestone_key} references unknown item {gate_key!r}")
            continue
        if gate.get("level") != "Task":
            errors.append(f"gate {milestone_key} item {gate_key!r} must be a Task")
        if gate.get("milestone") != milestone_key:
            errors.append(
                f"gate {milestone_key} item {gate_key!r} is in {gate.get('milestone')!r}"
            )

    # Critical paths must be consistent with the gates.
    critical_paths = data["critical_paths"]
    if not isinstance(critical_paths, dict):
        errors.append("critical_paths must be a mapping")
        critical_paths = {}
    if set(critical_paths) != set(milestones):
        errors.append("critical_paths must define exactly the milestone keys")
    for milestone_key, path in critical_paths.items():
        if not isinstance(path, dict):
            errors.append(f"critical_paths[{milestone_key!r}] must be a mapping")
            continue
        if path.get("gate") != gates.get(milestone_key):
            errors.append(
                f"critical_paths[{milestone_key!r}].gate does not match gates[{milestone_key!r}]"
            )
        # keys/zero_float are usually lists, but a scalar (or an explicit null)
        # must produce a clean diagnostic instead of a TypeError on iteration.
        keys = path.get("keys")
        if keys is None:
            keys = []
        if not isinstance(keys, list):
            errors.append(f"critical_paths[{milestone_key!r}] keys must be a list")
        else:
            for path_key in keys:
                if not isinstance(path_key, str) or path_key not in by_key:
                    errors.append(
                        f"critical_paths[{milestone_key!r}] references unknown item {path_key!r}"
                    )
        zero_float = path.get("zero_float")
        if zero_float is None:
            zero_float = []
        if not isinstance(zero_float, list):
            errors.append(f"critical_paths[{milestone_key!r}] zero_float must be a list")
        else:
            for zero_key in zero_float:
                if not isinstance(zero_key, str) or zero_key not in by_key:
                    errors.append(
                        f"critical_paths[{milestone_key!r}] zero_float references unknown item {zero_key!r}"
                    )

    # Views may only show known custom fields or GitHub built-ins.
    known_view_fields = set(fields) | BUILTIN_VIEW_FIELDS
    for name, view in views.items():
        visible_fields = view.get("visible_fields", [])
        if not isinstance(visible_fields, list):
            errors.append(f"view {name!r} visible_fields must be a list")
            visible_fields = []
        for field_name in visible_fields:
            if not isinstance(field_name, str) or field_name not in known_view_fields:
                errors.append(f"view {name!r} exposes unknown field {field_name!r}")
        sort_by = view.get("sort_by", [])
        if not isinstance(sort_by, list):
            errors.append(f"view {name!r} sort_by must be a list")
            sort_by = []
        for entry in sort_by:
            if (
                not isinstance(entry, list)
                or len(entry) != 2
                or not isinstance(entry[0], str)
                or entry[0] not in known_view_fields
            ):
                errors.append(f"view {name!r} has an invalid sort_by entry {entry!r}")
        group_by = view.get("group_by")
        if group_by and (
            not isinstance(group_by, str) or group_by not in known_view_fields
        ):
            errors.append(f"view {name!r} groups by unknown field {group_by!r}")

    approval = data["approval"]
    if not isinstance(approval, dict):
        errors.append("approval must be a mapping")
    else:
        if approval.get("version") != manifest.get("version"):
            errors.append("approval.version must match manifest.version")
        # Format-check only: recomputing this digest would require pinning a
        # canonical serialization of the manifest, a product decision outside
        # this validator. The approval binds the version to the manifest blob
        # at approval time (docs/governance/manifest-change-control.md, §4).
        if not isinstance(approval.get("sha256"), str) or not SHA256_RE.match(
            approval.get("sha256", "")
        ):
            errors.append("approval.sha256 must be a 64-character lowercase hex digest")

    _compare_stats(data, errors)
    return errors


def _command_validate(args: argparse.Namespace) -> int:
    manifest_path = Path(args.manifest)
    try:
        data = load_manifest(manifest_path)
    except ManifestError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    errors = validate_manifest(data)

    mirror_path = manifest_path.with_name("manifest.json")
    if manifest_path.suffix != ".json":
        if not mirror_path.exists():
            errors.append(f"{mirror_path} is missing; the YAML manifest requires a JSON mirror")
        else:
            try:
                mirror = load_manifest(mirror_path)
            except ManifestError as exc:
                errors.append(str(exc))
            else:
                if mirror != data:
                    errors.append(f"{mirror_path} does not match {manifest_path}")

    if errors:
        print(f"INVALID: {manifest_path} has {len(errors)} error(s):", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1

    version = data["manifest"].get("version")
    print(
        f"OK: manifest {version} is consistent "
        f"({len(data['items'])} items, {len(data['requirements'])} requirements, "
        f"{len(data['taxonomy']['labels'])} labels)"
    )
    return 0


# ---------------------------------------------------------------------------
# Interim readiness sync (#242)
#
# Until the planning reconciler ships, this subcommand recomputes each manifest
# item's Readiness, Readiness Note, Status and the automation-owned mirror
# labels (status:*, priority:*) from live GitHub state, diffs that against the
# live issue and Project board, and repairs drift. It defaults to a dry run;
# --apply enables writes. Writes only ever touch issue labels, the issue
# milestone and the configured ProjectsV2 board of defaults.org/defaults.repo —
# never issue bodies, never repository files, and issue state writes stay
# disabled in v1. Every operation is capped per run and reported.
# ---------------------------------------------------------------------------

CTR_KEY_MARKER = re.compile(r"<!--\s*ctr-key:\s*([^\s>]+)\s*-->")

READINESS_READY = "Ready"
READINESS_NEEDS_INPUT = "Needs input"
READINESS_BLOCKED = "Blocked"
STATUS_NEEDS_TRIAGE = "Needs triage"
STATUS_BACKLOG = "Backlog"
STATUS_READY = "Ready"
STATUS_DONE = "Done"

# Owners drive items through these states; sync never downgrades them.
HUMAN_STATUSES = {"In progress", "In review", STATUS_DONE}
MIRROR_PREFIXES = ("status:", "priority:")
NEEDS_LABEL_PREFIX = "needs:"
STATUS_MIRRORS = {
    STATUS_NEEDS_TRIAGE: "status:needs-triage",
    STATUS_BACKLOG: "status:backlog",
    STATUS_READY: "status:ready",
    "In progress": "status:in-progress",
    "In review": "status:in-review",
    STATUS_DONE: "status:done",
}
PRIORITY_MIRRORS = {
    "P0": "priority:p0",
    "P1": "priority:p1",
    "P2": "priority:p2",
    "P3": "priority:p3",
}
FIELD_TO_DESIRED = {
    "Status": "status",
    "Readiness": "readiness",
    "Readiness Note": "readiness_note",
    "Priority": "priority",
    "Level": "level",
}

PROJECTS_LIST_QUERY = """
query($org: String!, $cursor: String) {
  organization(login: $org) {
    projectsV2(first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id number title }
    }
  }
}
"""

PROJECT_QUERY = """
query($org: String!, $number: Int!, $cursor: String) {
  organization(login: $org) {
    projectV2(number: $number) {
      id
      number
      title
      fields(first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on ProjectV2Field { id name }
          ... on ProjectV2SingleSelectField { id name options { id name } }
          ... on ProjectV2IterationField { id name }
        }
      }
      items(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          content { __typename ... on Issue { number state } }
          fieldValues(first: 20) {
            nodes {
              __typename
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                field {
                  __typename
                  ... on ProjectV2Field { name }
                  ... on ProjectV2SingleSelectField { name }
                  ... on ProjectV2IterationField { name }
                }
              }
              ... on ProjectV2ItemFieldTextValue {
                text
                field {
                  __typename
                  ... on ProjectV2Field { name }
                  ... on ProjectV2SingleSelectField { name }
                  ... on ProjectV2IterationField { name }
                }
              }
            }
          }
        }
      }
    }
  }
}
"""

ADD_ITEM_MUTATION = """
mutation($project: ID!, $content: ID!) {
  addProjectV2ItemById(input: {projectId: $project, contentId: $content}) {
    item { id }
  }
}
"""

UPDATE_FIELD_MUTATION = """
mutation($project: ID!, $item: ID!, $field: ID!, $value: ProjectV2FieldValue!) {
  updateProjectV2ItemFieldValue(
    input: {projectId: $project, itemId: $item, fieldId: $field, value: $value}
  ) {
    projectItem { id }
  }
}
"""


class SyncError(Exception):
    """Raised when the sync cannot proceed or a write would be malformed."""


class GitHubError(RuntimeError):
    """Raised when a GitHub REST or GraphQL call fails."""


def marker_keys(body: Any) -> list[str]:
    """Every distinct ctr-key in an issue body, in order of first appearance."""
    if not isinstance(body, str):
        return []
    return list(dict.fromkeys(match.group(1) for match in CTR_KEY_MARKER.finditer(body)))


def marker_key(body: Any) -> str | None:
    """Extract the item key from an issue body's ctr-key marker."""
    keys = marker_keys(body)
    return keys[0] if keys else None


def _milestone_sort_key(key: str) -> int:
    match = re.fullmatch(r"M(\d+)", str(key))
    return int(match.group(1)) if match else 10**9


def current_milestone_key(states: dict[str, str]) -> str | None:
    """The current milestone is the lowest-numbered open M#; None if all closed."""
    open_keys = [
        key for key, state in states.items() if state == "open" and re.fullmatch(r"M\d+", key)
    ]
    return min(open_keys, key=_milestone_sort_key) if open_keys else None


def ready_window(states: dict[str, str], current: str | None = None) -> set[str]:
    """Ready at a given time spans the current milestone and the next one."""
    current = current or current_milestone_key(states)
    if current is None:
        return set()
    ordered = sorted(
        (key for key in states if re.fullmatch(r"M\d+", key)),
        key=_milestone_sort_key,
    )
    position = ordered.index(current)
    return set(ordered[position : position + 2])


def window_uncertainty(
    milestone: Any, state_by_key: dict[str, str], ordered: list[str]
) -> str | None:
    """Why an item's Ready-window membership cannot be derived, or None.

    An item's milestone sits in the window only when the current milestone is
    its own milestone or the one directly before it. An unknown live state at
    either of those positions (for example a taxonomy milestone title that has
    no live counterpart) makes that derivation a guess; deriving an empty or
    shifted window would rewrite Ready items to Backlog, so the item is
    reported uncertain instead and this run writes nothing for it.
    """
    if not isinstance(milestone, str) or milestone not in ordered:
        return None
    position = ordered.index(milestone)
    # Walk the milestones before the item. The current milestone is the first
    # one that is open. A known open first pins the window; an unknown first
    # could be open or closed, so the current milestone is not derivable. An
    # unknown after a known open cannot change the answer.
    for earlier in ordered[:position]:
        state = state_by_key.get(earlier)
        if state == "unknown":
            return (
                "milestone state unknown: "
                f"{earlier} (cannot derive the current milestone)"
            )
        if state == "open":
            return None
    if state_by_key.get(milestone) == "unknown":
        return f"milestone state unknown: {milestone}"
    return None


def needs_labels(item: dict[str, Any]) -> list[str]:
    """Sorted needs:* labels of an item (the missing inputs the rubric names)."""
    return sorted(
        label
        for label in item.get("labels") or []
        if isinstance(label, str) and label.startswith(NEEDS_LABEL_PREFIX)
    )


def is_unclassified(item: dict[str, Any]) -> bool:
    """True when no type:* label classifies the item; those route to Needs triage."""
    return not any(
        isinstance(label, str) and label.startswith("type:")
        for label in item.get("labels") or []
    )


def compute_readiness(
    item: dict[str, Any], open_blockers: set[str]
) -> tuple[str, str]:
    """Return (Readiness, note) from the item and the set of open blocker keys.

    Blocked dominates, then Needs input (any needs:* label), then Ready. The
    Blocked note lists the still-open blockers in blocked_by order so the text
    is byte-stable against the manifest's own notes.
    """
    blocked = [
        blocker
        for blocker in item.get("blocked_by") or []
        if isinstance(blocker, str) and blocker in open_blockers
    ]
    if blocked:
        note = "Blocked by " + ", ".join("{" + blocker + "}" for blocker in blocked)
        return READINESS_BLOCKED, note
    missing = needs_labels(item)
    if missing:
        return READINESS_NEEDS_INPUT, "Needs input: " + ", ".join(missing)
    return READINESS_READY, ""


def compute_status(readiness: str, unclassified: bool, in_ready_window: bool) -> str:
    """Compute the Status field: triage first, then the Ready window."""
    if unclassified:
        return STATUS_NEEDS_TRIAGE
    if readiness == READINESS_READY and in_ready_window:
        return STATUS_READY
    return STATUS_BACKLOG


def mirror_labels(status: Any, priority: Any) -> list[str]:
    """Mirror label names for computed field values (set by automation)."""
    mirrors: list[str] = []
    if status in STATUS_MIRRORS:
        mirrors.append(STATUS_MIRRORS[status])
    if priority in PRIORITY_MIRRORS:
        mirrors.append(PRIORITY_MIRRORS[priority])
    return mirrors


def desired_labels(
    item: dict[str, Any], status: Any, priority: Any, known_labels: set[str]
) -> list[str]:
    """The item's non-mirror manifest labels plus the computed mirror labels."""
    base = {
        label
        for label in item.get("labels") or []
        if isinstance(label, str) and not label.startswith(MIRROR_PREFIXES)
    }
    mirrors = set(mirror_labels(status, priority)) & known_labels
    return sorted(base | mirrors)


def desired_note(live_note: str, readiness: str, computed_note: str) -> str | None:
    """The Readiness Note value sync wants, or None to keep the live note.

    Blocked items always get the deterministic blocker list; Ready items get
    the note cleared; Needs-input items only get the generic label note when
    the live note is empty, so a human-written explanation survives.
    """
    if readiness == READINESS_BLOCKED:
        return computed_note if computed_note != live_note else None
    if readiness == READINESS_READY:
        return "" if live_note else None
    if readiness == READINESS_NEEDS_INPUT:
        if not live_note.strip() and computed_note != live_note:
            return computed_note
        return None
    return None


def compute_desired_state(
    item: dict[str, Any],
    blocker_states: dict[str, str],
    window: set[str],
    milestone_title_by_key: dict[str, str],
) -> dict[str, Any]:
    """Pure desired-state computation for one manifest item.

    blocker_states maps every blocked_by key of the item to "open", "closed"
    or "unknown". The rubric is applied conservatively: any unknown input
    yields an uncertain result and sync leaves the live fields untouched.
    """
    blockers = [b for b in item.get("blocked_by") or [] if isinstance(b, str)]
    unknown = sorted(b for b in blockers if blocker_states.get(b) not in ("open", "closed"))
    if unknown:
        return {
            "uncertain": True,
            "reason": "blocker state unknown: " + ", ".join(unknown),
        }
    open_blockers = {b for b in blockers if blocker_states[b] == "open"}
    readiness, note = compute_readiness(item, open_blockers)
    milestone = item.get("milestone")
    unclassified = is_unclassified(item)
    fields = item.get("fields") or {}
    return {
        "uncertain": False,
        "reason": None,
        "readiness": readiness,
        "readiness_note": note,
        "status": compute_status(readiness, unclassified, milestone in window),
        "unclassified": unclassified,
        "in_window": milestone in window,
        "priority": fields.get("Priority"),
        "level": item.get("level"),
        "milestone_title": milestone_title_by_key.get(milestone),
        "open_blockers": sorted(open_blockers),
    }


def diff_item(
    desired: dict[str, Any],
    *,
    live_labels: list[str],
    live_milestone_title: str | None,
    project: dict[str, Any] | None,
    project_item: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """The minimal write operations between a desired state and live state."""
    ops: list[dict[str, Any]] = []

    live = set(live_labels)
    wanted = set(desired["labels"])
    # Only the automation-owned mirror families are ever removed; every other
    # live label (triage:*, handoff:*, or one a human added) survives.
    stale = {label for label in live if label.startswith(MIRROR_PREFIXES)} - wanted
    final = (live | wanted) - stale
    if final != live:
        ops.append(
            {
                "kind": "labels",
                "add": sorted(wanted - live),
                "remove": sorted(stale),
                "labels": sorted(final),
            }
        )

    # v1 never removes a milestone: a None desired title is left alone.
    if desired["milestone_title"] and desired["milestone_title"] != live_milestone_title:
        ops.append(
            {"kind": "milestone", "from": live_milestone_title, "to": desired["milestone_title"]}
        )

    if project is None:
        return ops
    live_fields = (project_item or {}).get("fields") or {}
    if project_item is None:
        ops.append({"kind": "add-to-project"})
    for name in ("Status", "Readiness", "Priority", "Level", "Readiness Note"):
        value = desired.get(FIELD_TO_DESIRED[name])
        if value is None:
            continue  # never clear a field sync cannot compute
        live_value = live_fields.get(name, "" if name == "Readiness Note" else None)
        if live_value != value:
            ops.append({"kind": "field", "field": name, "from": live_value, "to": value})
    return ops


def field_value_payload(field: dict[str, Any], value: Any) -> dict[str, Any]:
    """A ProjectsV2 field value payload for the client's set_project_field."""
    if field.get("type") == "single_select":
        for option in field.get("options") or []:
            if option.get("name") == value:
                return {"singleSelectOptionId": option["id"]}
        raise SyncError(f"project field {field.get('name')!r} has no option {value!r}")
    return {"text": "" if value is None else str(value)}


def execute_op(
    client: Any,
    project: dict[str, Any] | None,
    op: dict[str, Any],
    issue: dict[str, Any],
    milestone_number_by_title: dict[str, str],
    project_item_id: str | None,
) -> str | None:
    """Perform one write operation; returns the new project item id, if any."""
    kind = op["kind"]
    if kind == "labels":
        client.update_labels(issue["number"], op["labels"])
    elif kind == "milestone":
        if not op["to"]:
            return None  # v1 never removes a milestone
        number = milestone_number_by_title.get(op["to"])
        if number is None:
            raise SyncError(f"milestone {op['to']!r} does not exist in the repository")
        client.update_milestone(issue["number"], number)
    elif kind == "add-to-project":
        return client.add_project_item(project["id"], issue["node_id"])
    elif kind == "field":
        field = (project or {}).get("fields", {}).get(op["field"])
        if not field:
            raise SyncError(f"project is missing the {op['field']!r} field")
        if not project_item_id:
            raise SyncError("cannot write a field for an item that is not on the project")
        client.set_project_field(
            project["id"], project_item_id, field["id"], field_value_payload(field, op["to"])
        )
    return None


class GitHubClient:
    """REST + GraphQL GitHub client whose transport is injectable for tests."""

    def __init__(
        self,
        token: str | None,
        org: str,
        repo: str,
        *,
        request: Any = None,
        sleep: Any = time.sleep,
    ) -> None:
        if not token:
            raise GitHubError(
                "GITHUB_TOKEN is not set; the sync needs a token with repo read access"
            )
        self.token = token
        self.org = org
        self.repo = repo
        self._sleep = sleep
        self._request = request or self._urllib_request

    def _headers(self) -> dict[str, str]:
        """GitHub API headers; JSON bodies must declare their content type."""
        return {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
            "User-Agent": "ctr-plan-sync (interim readiness sync, #242)",
            "X-GitHub-Api-Version": "2022-11-28",
        }

    def _urllib_request(self, method: str, url: str, payload: dict | None) -> Any:
        last_error: Exception | None = None
        for attempt in range(3):
            body = json.dumps(payload).encode("utf-8") if payload is not None else None
            request = urllib.request.Request(
                url,
                data=body,
                method=method,
                headers=self._headers(),
            )
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    text = response.read().decode("utf-8")
                return json.loads(text) if text else None
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")[:300]
                last_error = GitHubError(f"{method} {url} -> HTTP {exc.code}: {detail}")
                if exc.code in (429, 500, 502, 503, 504) and attempt < 2:
                    self._sleep(2**attempt)
                    continue
                raise last_error from None
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_error = GitHubError(f"{method} {url} failed: {exc}")
                if attempt < 2:
                    self._sleep(2**attempt)
                    continue
                raise last_error from None
        raise last_error or GitHubError(f"{method} {url} failed")

    def rest(self, method: str, path: str, payload: dict | None = None) -> Any:
        return self._request(method, f"https://api.github.com{path}", payload)

    def graphql(self, query: str, variables: dict[str, Any]) -> Any:
        payload = self._request(
            "POST", "https://api.github.com/graphql", {"query": query, "variables": variables}
        )
        if not isinstance(payload, dict) or payload.get("errors"):
            raise GitHubError(f"graphql call failed: {(payload or {}).get('errors')}")
        return payload.get("data")

    def rest_paginated(self, path: str, params: dict[str, Any] | None = None) -> list:
        rows: list = []
        page = 1
        query = dict(params or {})
        while True:
            query.update({"per_page": 100, "page": page})
            batch = self.rest("GET", f"{path}?{urllib.parse.urlencode(query)}")
            if not isinstance(batch, list) or not batch:
                break
            rows.extend(batch)
            if len(batch) < 100:
                break
            page += 1
        return rows

    def list_issues(self) -> list[dict[str, Any]]:
        """Every issue of the configured repository (PRs excluded), normalized."""
        raw = self.rest_paginated(f"/repos/{self.org}/{self.repo}/issues", {"state": "all"})
        issues = []
        for row in raw:
            if not isinstance(row, dict) or row.get("pull_request"):
                continue
            milestone = row.get("milestone")
            issues.append(
                {
                    "number": row.get("number"),
                    "node_id": row.get("node_id"),
                    "state": row.get("state"),
                    "title": row.get("title"),
                    "body": row.get("body"),
                    "labels": sorted(
                        label.get("name")
                        for label in row.get("labels") or []
                        if isinstance(label, dict) and label.get("name")
                    ),
                    "milestone": milestone.get("title") if isinstance(milestone, dict) else None,
                }
            )
        return issues

    def list_milestones(self) -> list[dict[str, Any]]:
        raw = self.rest_paginated(f"/repos/{self.org}/{self.repo}/milestones", {"state": "all"})
        return [
            {"title": row.get("title"), "number": row.get("number"), "state": row.get("state")}
            for row in raw
            if isinstance(row, dict)
        ]

    def update_labels(self, number: int, labels: list[str]) -> None:
        self.rest("PUT", f"/repos/{self.org}/{self.repo}/issues/{number}/labels", {"labels": labels})

    def update_milestone(self, number: int, milestone_number: int | None) -> None:
        self.rest(
            "PATCH", f"/repos/{self.org}/{self.repo}/issues/{number}", {"milestone": milestone_number}
        )

    def add_project_item(self, project_id: str, issue_node_id: str) -> str | None:
        data = self.graphql(ADD_ITEM_MUTATION, {"project": project_id, "content": issue_node_id})
        result = (data or {}).get("addProjectV2ItemById") or {}
        return (result.get("item") or {}).get("id")

    def set_project_field(
        self, project_id: str, item_id: str, field_id: str, value: dict[str, Any]
    ) -> None:
        self.graphql(
            UPDATE_FIELD_MUTATION,
            {
                "project": project_id,
                "item": item_id,
                "field": field_id,
                "value": value,
            },
        )

    def get_project(
        self, *, number: int | None = None, title: str | None = None
    ) -> dict[str, Any] | None:
        """Load the ProjectsV2 board by number or title; None when absent."""
        if number is None:
            cursor = None
            while True:
                data = self.graphql(PROJECTS_LIST_QUERY, {"org": self.org, "cursor": cursor})
                connection = ((data or {}).get("organization") or {}).get("projectsV2") or {}
                for row in connection.get("nodes") or []:
                    if title is not None and row.get("title") == title:
                        number = row.get("number")
                        break
                if number is not None or not (connection.get("pageInfo") or {}).get("hasNextPage"):
                    break
                cursor = (connection.get("pageInfo") or {}).get("endCursor")
            if number is None:
                return None
        board: dict[str, Any] = {}
        fields: dict[str, Any] = {}
        items: list[dict[str, Any]] = []
        cursor = None
        while True:
            data = self.graphql(PROJECT_QUERY, {"org": self.org, "number": number, "cursor": cursor})
            board = (((data or {}).get("organization") or {}).get("projectV2")) or {}
            if not board:
                return None
            fields_page = board.get("fields") or {}
            for node in fields_page.get("nodes") or []:
                entry: dict[str, Any] = {
                    "id": node.get("id"),
                    "name": node.get("name"),
                    "type": "text",
                }
                if node.get("__typename") == "ProjectV2SingleSelectField":
                    entry["type"] = "single_select"
                    entry["options"] = [
                        {"id": option.get("id"), "name": option.get("name")}
                        for option in node.get("options") or []
                    ]
                if entry["name"]:
                    fields[entry["name"]] = entry
            if (fields_page.get("pageInfo") or {}).get("hasNextPage"):
                # A truncated field list would silently drop definitions the
                # writes below depend on; refuse the read instead of guessing.
                raise GitHubError(
                    "projectV2.fields has more than 100 fields; refusing a truncated board read"
                )
            for node in (board.get("items") or {}).get("nodes") or []:
                content = node.get("content") or {}
                if content.get("__typename") != "Issue":
                    continue
                values: dict[str, Any] = {}
                for value in (node.get("fieldValues") or {}).get("nodes") or []:
                    field_name = (value.get("field") or {}).get("name")
                    if not field_name:
                        continue
                    if value.get("__typename") == "ProjectV2ItemFieldSingleSelectValue":
                        values[field_name] = value.get("name")
                    elif value.get("__typename") == "ProjectV2ItemFieldTextValue":
                        values[field_name] = value.get("text")
                items.append({"id": node.get("id"), "number": content.get("number"), "fields": values})
            page_info = (board.get("items") or {}).get("pageInfo") or {}
            if not page_info.get("hasNextPage"):
                break
            cursor = page_info.get("endCursor")
        return {
            "id": board.get("id"),
            "number": number,
            "title": board.get("title"),
            "fields": fields,
            "items": items,
        }


def sync_manifest(
    data: dict[str, Any],
    client: Any,
    *,
    apply: bool = False,
    max_writes: int = 50,
    project_number: int | None = None,
    include_project: bool = True,
) -> dict[str, Any]:
    """Compute desired state for every item, diff against GitHub, optionally write.

    `client` needs only the surface used here (list_issues, list_milestones,
    get_project, update_labels, update_milestone, add_project_item,
    set_project_field), so tests can inject a fake. With apply=False nothing is
    written and every operation is reported as would-write.
    """
    defaults = data.get("defaults") or {}
    org = defaults.get("org")
    repo = defaults.get("repo")
    if not isinstance(org, str) or not org or not isinstance(repo, str) or not repo:
        raise SyncError("manifest defaults.org and defaults.repo must be set")

    taxonomy = data.get("taxonomy") or {}
    milestone_title_by_key = {
        row.get("key"): row.get("title")
        for row in taxonomy.get("milestones") or []
        if isinstance(row, dict) and isinstance(row.get("key"), str)
    }
    known_labels = {
        row.get("name")
        for row in taxonomy.get("labels") or []
        if isinstance(row, dict) and isinstance(row.get("name"), str)
    }

    live_milestones = client.list_milestones()
    milestone_number_by_title = {
        row["title"]: row["number"] for row in live_milestones if row.get("title")
    }
    state_by_key = {
        key: next(
            (row["state"] for row in live_milestones if row.get("title") == title),
            "unknown",
        )
        for key, title in milestone_title_by_key.items()
    }
    current = current_milestone_key(state_by_key)
    window = ready_window(state_by_key, current)
    ordered_milestones = sorted(
        (key for key in state_by_key if re.fullmatch(r"M\d+", key)),
        key=_milestone_sort_key,
    )
    unknown_milestone_keys = sorted(
        key for key, state in state_by_key.items() if state == "unknown"
    )

    # Resolve ctr-key markers to issues. A key claimed by more than one issue,
    # or claimed by an issue whose body carries several markers, has no
    # trustworthy mapping: every such key is ambiguous and none of its
    # claimants — not even the first-seen one — is ever used.
    claims: dict[str, list[dict[str, Any]]] = {}
    ambiguous_keys: dict[str, str] = {}
    for issue in client.list_issues():
        keys = marker_keys(issue.get("body"))
        if len(keys) > 1:
            reason = (
                f"issue #{issue.get('number')} body contains multiple ctr-key markers: "
                + ", ".join(keys)
            )
            for key in keys:
                ambiguous_keys.setdefault(key, reason)
            continue
        if keys:
            claims.setdefault(keys[0], []).append(issue)
    key_to_issue: dict[str, dict[str, Any]] = {}
    for key, rows in claims.items():
        if len(rows) == 1 and key not in ambiguous_keys:
            key_to_issue[key] = rows[0]
            continue
        ambiguous_keys.setdefault(
            key,
            f"ctr-key {key} is claimed by multiple issues: "
            + ", ".join(f"#{row.get('number')}" for row in rows),
        )
    open_blocker_keys = {
        key for key, issue in key_to_issue.items() if issue.get("state") == "open"
    }

    project = None
    project_error = None
    if include_project:
        try:
            project = client.get_project(
                number=project_number, title=defaults.get("project_title")
            )
        except GitHubError as exc:
            # An unreadable board must not fail the run: issue labels and
            # milestones still sync, and the report says the project was skipped.
            project_error = str(exc)
    project_index = {
        row.get("number"): row for row in (project or {}).get("items") or []
    }

    counts = {
        "items_examined": 0,
        "issues_matched": 0,
        "without_issue": 0,
        "skipped_closed": 0,
        "uncertain": 0,
        "human_status_kept": 0,
        "state_writes_disabled": 0,
        "skipped_identical": 0,
        "changes_needed": 0,
        "would_write": 0,
        "written": 0,
        "beyond_cap": 0,
        "capped": False,
        "errors": 0,
    }
    changes: list[dict[str, Any]] = []
    uncertain_items: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    budget = max(0, max_writes)

    for item in data.get("items") or []:
        if not isinstance(item, dict):
            continue
        counts["items_examined"] += 1
        key = item.get("key")
        if key in ambiguous_keys:
            # More than one issue (or more than one marker) claims this key:
            # sync never guesses which one is the item's issue.
            counts["uncertain"] += 1
            uncertain_items.append({"key": key, "reason": ambiguous_keys[key]})
            continue
        issue = key_to_issue.get(key)
        if issue is None:
            counts["without_issue"] += 1
            continue
        counts["issues_matched"] += 1
        if issue.get("state") == "closed":
            counts["skipped_closed"] += 1
            continue

        uncertain_reason = window_uncertainty(
            item.get("milestone"), state_by_key, ordered_milestones
        )
        if uncertain_reason:
            counts["uncertain"] += 1
            uncertain_items.append({"key": key, "reason": uncertain_reason})
            continue

        blocker_states: dict[str, str] = {}
        for blocker in item.get("blocked_by") or []:
            if not isinstance(blocker, str):
                continue
            if blocker in open_blocker_keys:
                blocker_states[blocker] = "open"
            elif blocker in key_to_issue:
                blocker_states[blocker] = "closed"
            else:
                blocker_states[blocker] = "unknown"

        desired = compute_desired_state(item, blocker_states, window, milestone_title_by_key)
        if desired["uncertain"]:
            counts["uncertain"] += 1
            uncertain_items.append({"key": key, "reason": desired["reason"]})
            continue

        project_item = project_index.get(issue.get("number")) if project else None
        live_fields = (project_item or {}).get("fields") or {}
        live_status = live_fields.get("Status")
        # The human-status guard applies regardless of classification: an
        # unclassified item with In progress/In review/Done keeps that Status
        # instead of being downgraded to Needs triage.
        if live_status in HUMAN_STATUSES:
            effective_status = live_status
            counts["human_status_kept"] += 1
        else:
            effective_status = desired["status"]

        note = desired_note(
            live_fields.get("Readiness Note") or "",
            desired["readiness"],
            desired["readiness_note"],
        )
        plan = {
            "labels": desired_labels(item, effective_status, desired["priority"], known_labels),
            "milestone_title": desired["milestone_title"],
            "status": effective_status,
            "readiness": desired["readiness"],
            "readiness_note": note,
            "priority": desired["priority"],
            "level": desired["level"],
        }
        if item.get("auto_close_after_verify"):
            # v1 never writes issue state; a verified-done item is only reported.
            counts["state_writes_disabled"] += 1

        ops = diff_item(
            plan,
            live_labels=issue.get("labels") or [],
            live_milestone_title=issue.get("milestone"),
            project=project,
            project_item=project_item,
        )
        if not ops:
            counts["skipped_identical"] += 1
            continue
        counts["changes_needed"] += len(ops)

        project_item_id = (project_item or {}).get("id")
        for op in ops:
            record: dict[str, Any] = {
                "key": key,
                "issue": issue.get("number"),
                "kind": op["kind"],
            }
            if op["kind"] == "labels":
                record.update({"add": op["add"], "remove": op["remove"], "labels": op["labels"]})
            elif op["kind"] == "milestone":
                record.update({"from": op["from"], "to": op["to"]})
            elif op["kind"] == "field":
                record.update({"field": op["field"], "from": op["from"], "to": op["to"]})
            if apply:
                if budget <= 0:
                    counts["beyond_cap"] += 1
                    record["applied"] = False
                    record["reason"] = "write cap reached"
                    changes.append(record)
                    continue
                try:
                    added_id = execute_op(
                        client, project, op, issue, milestone_number_by_title, project_item_id
                    )
                except (GitHubError, SyncError) as exc:
                    counts["errors"] += 1
                    errors.append(
                        {
                            "key": key,
                            "issue": issue.get("number"),
                            "kind": op["kind"],
                            "error": str(exc),
                        }
                    )
                    record["applied"] = False
                    record["error"] = str(exc)
                    changes.append(record)
                    continue
                budget -= 1
                counts["written"] += 1
                record["applied"] = True
                if op["kind"] == "add-to-project":
                    project_item_id = added_id
                    project_index[issue.get("number")] = {"id": added_id, "fields": {}}
            else:
                record["applied"] = False
                counts["would_write"] += 1
            changes.append(record)

    if not apply:
        # Informational in dry runs: how far past the cap an apply would land.
        counts["beyond_cap"] = max(0, counts["would_write"] - max(0, max_writes))
    else:
        counts["capped"] = counts["beyond_cap"] > 0

    return {
        "kind": "readiness-sync",
        "issue": "issue:242",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "dry_run": not apply,
        "org": org,
        "repo": repo,
        "current_milestone": current,
        "ready_window": sorted(window),
        "milestone_states_unknown": unknown_milestone_keys,
        "project": (
            {"id": project["id"], "number": project["number"], "title": project["title"]}
            if project
            else None
        ),
        "project_error": project_error,
        "counts": counts,
        "changes": changes,
        "errors": errors,
        "uncertain_items": uncertain_items,
    }


def partial_sync_report(error: str, *, apply: bool) -> dict[str, Any]:
    """A minimal error report so every sync run leaves a report artifact.

    Written on the catch-all crash path: the scheduled workflow uploads the
    report with `if: always()`, so even a crashed run must produce a file that
    says what happened and that the report is partial.
    """
    return {
        "kind": "readiness-sync",
        "issue": "issue:242",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "dry_run": not apply,
        "error": error,
        "partial": True,
    }


def _command_sync(args: argparse.Namespace) -> int:
    manifest_path = Path(args.manifest)
    try:
        data = load_manifest(manifest_path)
    except ManifestError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    errors = validate_manifest(data)
    if errors:
        print(
            f"INVALID: {manifest_path} has {len(errors)} error(s); refusing to sync:",
            file=sys.stderr,
        )
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 2

    defaults = data.get("defaults") or {}
    org = defaults.get("org")
    repo = defaults.get("repo")
    if not isinstance(org, str) or not org or not isinstance(repo, str) or not repo:
        print("error: manifest defaults.org and defaults.repo must be set", file=sys.stderr)
        return 2

    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    try:
        client = GitHubClient(token, org, repo)
    except GitHubError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    try:
        report = sync_manifest(
            data,
            client,
            apply=args.apply,
            max_writes=args.max_writes,
            project_number=args.project_number,
            include_project=not args.skip_project,
        )
    except Exception as exc:  # noqa: BLE001 - every run must leave a report artifact
        if not args.no_report_file:
            error_report = partial_sync_report(str(exc) or type(exc).__name__, apply=args.apply)
            Path(args.report).write_text(json.dumps(error_report, indent=2) + "\n", encoding="utf-8")
        if isinstance(exc, (GitHubError, SyncError)):
            print(f"error: {exc}", file=sys.stderr)
            return 2
        raise

    if not args.no_report_file:
        Path(args.report).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    counts = report["counts"]
    mode = "apply" if args.apply else "dry run"
    print(f"Readiness sync ({mode}) for {org}/{repo}")
    print(
        f"  current milestone {report['current_milestone']}; "
        f"ready window {', '.join(report['ready_window']) or 'none'}"
    )
    print(
        f"  items examined {counts['items_examined']}; issues matched {counts['issues_matched']}; "
        f"identical {counts['skipped_identical']}; changes {counts['changes_needed']}"
    )
    print(
        f"  would-write {counts['would_write']}; written {counts['written']}; "
        f"beyond cap {counts['beyond_cap']}; errors {counts['errors']}"
    )
    print(
        f"  uncertain {counts['uncertain']}; human status kept {counts['human_status_kept']}; "
        f"state writes disabled {counts['state_writes_disabled']}"
    )
    if report.get("project_error"):
        print(f"  project unavailable, issues-only run: {report['project_error']}", file=sys.stderr)
    if not args.no_report_file:
        print(f"  report: {args.report}")

    if args.apply and counts["errors"]:
        print("error: some writes failed; see the errors array in the report", file=sys.stderr)
        return 1
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    validate = subparsers.add_parser("validate", help="validate the planning manifest")
    validate.add_argument(
        "--manifest",
        default="planning/manifest.yaml",
        help="path to manifest.yaml or manifest.json (default: planning/manifest.yaml)",
    )
    validate.set_defaults(func=_command_validate)
    sync = subparsers.add_parser(
        "sync",
        help="recompute readiness, status and mirror labels from live blockers (#242)",
    )
    sync.add_argument(
        "--manifest",
        default="planning/manifest.yaml",
        help="path to manifest.yaml or manifest.json (default: planning/manifest.yaml)",
    )
    mode = sync.add_mutually_exclusive_group()
    mode.add_argument(
        "--dry-run",
        action="store_true",
        help="observe only: report drift, write nothing (the default)",
    )
    mode.add_argument(
        "--apply",
        action="store_true",
        help="write labels, milestones and Project fields (capped by --max-writes)",
    )
    sync.add_argument(
        "--max-writes",
        type=int,
        default=50,
        help="maximum writes per run (default: 50)",
    )
    sync.add_argument(
        "--report",
        default="sync-report.json",
        help="where to write the JSON report (default: sync-report.json)",
    )
    sync.add_argument(
        "--no-report-file",
        action="store_true",
        help="print the summary without writing the report file",
    )
    sync.add_argument(
        "--project-number",
        type=int,
        default=None,
        help="target this ProjectsV2 number instead of discovering by title",
    )
    sync.add_argument(
        "--skip-project",
        action="store_true",
        help="do not read or write the Project; sync issue labels and milestones only",
    )
    sync.set_defaults(func=_command_sync)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
