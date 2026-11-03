#!/usr/bin/env python3
"""Validate the approved planning manifest.

The manifest is the source of truth for the program's hierarchy, labels,
milestones, fields, views, coverage and milestone gates. This validator fails on
unknown references, duplicate keys, hierarchy or dependency cycles, and statistics
that drift from the items.

Usage:
    python3 scripts/ctr_plan.py validate [--manifest planning/manifest.yaml]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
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
    """Return one cycle as a node list, or None when the graph is acyclic."""
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(node: str) -> list[str] | None:
        state[node] = 1
        stack.append(node)
        for nxt in graph.get(node, []):
            if state.get(nxt) == 1:
                return stack[stack.index(nxt) :] + [nxt]
            if state.get(nxt, 0) == 0:
                found = visit(nxt)
                if found:
                    return found
        stack.pop()
        state[node] = 2
        return None

    for node in graph:
        if state.get(node, 0) == 0:
            cycle = visit(node)
            if cycle:
                return cycle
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
                    allowed = {option.get("name") for option in field.get("options", [])}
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
        errors.append(
            f"gates must define exactly the milestone keys {sorted(milestones)}; got {sorted(gates)}"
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
        for path_key in path.get("keys", []):
            if not isinstance(path_key, str) or path_key not in by_key:
                errors.append(
                    f"critical_paths[{milestone_key!r}] references unknown item {path_key!r}"
                )
        for zero_key in path.get("zero_float", []):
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
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
