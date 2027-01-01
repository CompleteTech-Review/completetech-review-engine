#!/usr/bin/env python3
"""Offline comparator for manifest parent and blocked_by relationships.

Compares the approved manifest's ``parent`` (hierarchy) and ``blocked_by``
(dependency) edges against a supplied native issue graph snapshot using the
marker helpers in ``ctr_plan.py``.

This module is strictly offline and read-only: it never fetches from GitHub,
writes labels, posts comments, copies issue bodies into diagnostics, or alters
the sync CLI.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

from ctr_plan import ManifestError, load_manifest, marker_key, marker_keys


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_positive_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _expected_repository(manifest: dict[str, Any], capture: dict[str, Any]) -> str | None:
    if _is_nonempty_str(capture.get("repository")):
        return capture["repository"].strip()
    defaults = manifest.get("defaults")
    if isinstance(defaults, dict):
        org = defaults.get("org")
        repo = defaults.get("repo")
        if _is_nonempty_str(org) and _is_nonempty_str(repo):
            return f"{org.strip()}/{repo.strip()}"
    return None


def _page_has_next(info: Any, label: str) -> bool:
    """Validate supported page-info spellings and return their continuation state."""
    if not isinstance(info, dict):
        raise ValueError(f"{label} must be an object")
    values = [info[key] for key in ("hasNextPage", "has_next_page") if key in info]
    if any(type(value) is not bool for value in values):
        raise ValueError(f"{label} has-next markers must be booleans")
    if len(values) == 2 and values[0] != values[1]:
        raise ValueError(f"{label} has contradictory has-next markers")
    return any(values)


def _optional_page_has_next(record: dict[str, Any], field: str, label: str) -> bool:
    if field not in record:
        return False
    return _page_has_next(record[field], label)


def _optional_complete(record: dict[str, Any], field: str, label: str) -> bool | None:
    if field not in record or record[field] is None:
        return None
    if type(record[field]) is not bool:
        raise ValueError(f"{label} must be a boolean")
    return record[field]


def _validate_manifest(
    manifest: Any,
) -> tuple[set[str], set[tuple[str, str]], set[tuple[str, str]]]:
    if not isinstance(manifest, dict) or not isinstance(manifest.get("items"), list):
        raise ValueError("manifest must contain an items list")

    manifest_keys: set[str] = set()
    hierarchy_edges: set[tuple[str, str]] = set()
    dependency_edges: set[tuple[str, str]] = set()

    for item in manifest["items"]:
        if not isinstance(item, dict) or not _is_nonempty_str(item.get("key")):
            raise ValueError("manifest items must have nonempty string keys")
        key = item["key"]
        if key in manifest_keys:
            raise ValueError(f"manifest contains duplicate key: {key}")
        manifest_keys.add(key)

    for item in manifest["items"]:
        key = item["key"]
        parent = item.get("parent")
        if parent is not None:
            if not _is_nonempty_str(parent):
                raise ValueError(f"{key}: parent must be null or a nonempty string")
            if parent not in manifest_keys:
                raise ValueError(f"{key}: unknown parent key {parent!r}")
            hierarchy_edges.add((key, parent))

        blocked_by = item.get("blocked_by", [])
        if not isinstance(blocked_by, list):
            raise ValueError(f"{key}: blocked_by must be a list")
        for blocker in blocked_by:
            if not _is_nonempty_str(blocker):
                raise ValueError(f"{key}: blocked_by entries must be nonempty strings")
            if blocker not in manifest_keys:
                raise ValueError(f"{key}: unknown blocked_by key {blocker!r}")
            dependency_edges.add((key, blocker))

    return manifest_keys, hierarchy_edges, dependency_edges


def _parse_target(raw: Any) -> tuple[int, str | None]:
    if _is_positive_int(raw):
        return raw, None
    if isinstance(raw, dict):
        number = raw.get("number")
        if not _is_positive_int(number):
            raise ValueError("relationship target number must be a positive integer")
        repo = raw.get("repository", raw.get("repo"))
        if repo is not None and not _is_nonempty_str(repo):
            raise ValueError("relationship target repository must be a nonempty string")
        return number, repo.strip() if isinstance(repo, str) else None
    raise ValueError("relationship target must be a positive integer or object")


def _sort_incomplete_reads(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        items,
        key=lambda entry: (
            entry["scope"],
            entry["reason"],
            entry["issue"] if entry["issue"] is not None else -1,
            entry["key"] or "",
        ),
    )


def _sort_foreign_targets(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        items,
        key=lambda entry: (
            entry["relation"],
            entry["source_key"],
            entry["source_issue"],
            entry["target_issue"],
            entry["target_repository"] or "",
            entry["reason"],
        ),
    )


def _sort_ambiguous_bindings(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        items,
        key=lambda entry: (
            entry["kind"],
            entry["key"] or "",
            entry["issue"] if entry["issue"] is not None else -1,
            tuple(entry["issues"]),
            tuple(entry["keys"]),
        ),
    )


def compare_issue_graph(manifest: dict[str, Any], capture: dict[str, Any]) -> dict[str, Any]:
    """Compare manifest parent/blocked_by edges with a supplied native issue graph.

    Returns a deterministic structured report separating confirmed edge drift
    (hierarchy vs dependencies, missing vs unexpected, direction preserved) from
    uncertainty (incomplete reads, foreign targets, ambiguous bindings, unmapped
    manifest keys). Never reports ``verified`` when any uncertainty exists and
    never copies issue bodies into the result.
    """
    manifest_keys, expected_hierarchy, expected_dependencies = _validate_manifest(manifest)

    if not isinstance(capture, dict) or not isinstance(capture.get("issues"), list):
        raise ValueError("capture must contain an issues list")
    if type(capture.get("complete")) is not bool:
        raise ValueError("capture complete must be a boolean")

    expected_repo = _expected_repository(manifest, capture)

    incomplete_reads: list[dict[str, Any]] = []
    foreign_targets: list[dict[str, Any]] = []
    ambiguous_bindings: list[dict[str, Any]] = []

    capture_incomplete = False
    if not capture["complete"]:
        capture_incomplete = True
        incomplete_reads.append(
            {
                "scope": "capture",
                "reason": "capture_marked_incomplete",
                "issue": None,
                "key": None,
            }
        )
    inventory_has_next = _optional_page_has_next(capture, "page_info", "capture page_info")
    inventory_has_next = _optional_page_has_next(
        capture, "pagination", "capture pagination"
    ) or inventory_has_next
    if inventory_has_next:
        capture_incomplete = True
        incomplete_reads.append(
            {
                "scope": "capture",
                "reason": "has_next_page",
                "issue": None,
                "key": None,
            }
        )

    issues_by_number: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for raw_issue in capture["issues"]:
        if not isinstance(raw_issue, dict) or not _is_positive_int(raw_issue.get("number")):
            raise ValueError("capture issues must be objects with positive integer numbers")
        issues_by_number[raw_issue["number"]].append(raw_issue)

    duplicate_numbers: set[int] = set()
    unique_issues: dict[int, dict[str, Any]] = {}
    multi_marker_numbers_by_key: dict[str, list[int]] = defaultdict(list)
    for number in sorted(issues_by_number):
        entries = issues_by_number[number]
        if len(entries) > 1:
            duplicate_numbers.add(number)
            ambiguous_bindings.append(
                {
                    "kind": "duplicate_issue_number",
                    "key": None,
                    "issue": number,
                    "issues": [number],
                    "keys": [],
                }
            )
            # Duplicate-number entries cannot be used as issues, but their
            # markers still make every manifest key they claim ambiguous.
            for issue in entries:
                for key in marker_keys(issue.get("body")):
                    if key in manifest_keys:
                        multi_marker_numbers_by_key[key].append(number)
        else:
            unique_issues[number] = entries[0]

    # Resolve observed issue numbers to ctr-key values via ctr_plan marker helpers.
    number_to_single_key: dict[int, str] = {}
    key_to_numbers: dict[str, list[int]] = defaultdict(list)
    issue_numbers_with_ambiguous_markers: set[int] = set()

    for number in sorted(unique_issues):
        issue = unique_issues[number]
        body = issue.get("body")
        keys = marker_keys(body)
        if len(keys) > 1:
            issue_numbers_with_ambiguous_markers.add(number)
            for key in keys:
                if key in manifest_keys:
                    multi_marker_numbers_by_key[key].append(number)
            ambiguous_bindings.append(
                {
                    "kind": "multiple_markers",
                    "key": None,
                    "issue": number,
                    "issues": [number],
                    "keys": sorted(keys),
                }
            )
            continue
        single = marker_key(body)
        if single is None:
            continue
        number_to_single_key[number] = single
        if single in manifest_keys:
            key_to_numbers[single].append(number)

    unambiguous_key_to_number: dict[str, int] = {}
    unambiguous_number_to_key: dict[int, str] = {}
    ambiguous_manifest_keys: set[str] = set(multi_marker_numbers_by_key)

    # A key mentioned in a multi-marker body is ambiguous even when another
    # issue carries that key alone. Keep all claimants out of the mapping.
    for key in sorted(multi_marker_numbers_by_key):
        numbers = sorted(set(multi_marker_numbers_by_key[key] + key_to_numbers.get(key, [])))
        ambiguous_bindings.append(
            {
                "kind": "duplicate_key",
                "key": key,
                "issue": None,
                "issues": numbers,
                "keys": [key],
            }
        )

    for key in sorted(key_to_numbers):
        numbers = sorted(key_to_numbers[key])
        if key in ambiguous_manifest_keys:
            continue
        if len(numbers) > 1:
            ambiguous_manifest_keys.add(key)
            ambiguous_bindings.append(
                {
                    "kind": "duplicate_key",
                    "key": key,
                    "issue": None,
                    "issues": numbers,
                    "keys": [key],
                }
            )
        else:
            num = numbers[0]
            unambiguous_key_to_number[key] = num
            unambiguous_number_to_key[num] = key

    unmapped_manifest_keys = sorted(
        key for key in manifest_keys if key not in unambiguous_key_to_number
    )

    # Track per-source relationship completeness.
    parent_complete_for_key: dict[str, bool] = {}
    blocked_by_complete_for_key: dict[str, bool] = {}

    observed_hierarchy: set[tuple[str, str]] = set()
    observed_dependencies: set[tuple[str, str]] = set()
    uncertain_sources: set[tuple[str, str]] = set()

    def _resolve_target(
        relation: str, source_key: str, source_issue: int, raw_target: Any
    ) -> str | None:
        target_number, target_repo = _parse_target(raw_target)
        if target_repo is not None and expected_repo is None:
            uncertain_sources.add((relation, source_key))
            foreign_targets.append(
                {
                    "relation": relation,
                    "source_key": source_key,
                    "source_issue": source_issue,
                    "target_issue": target_number,
                    "target_repository": target_repo,
                    "reason": "unknown_expected_repository",
                }
            )
            return None
        if target_repo is not None and target_repo != expected_repo:
            foreign_targets.append(
                {
                    "relation": relation,
                    "source_key": source_key,
                    "source_issue": source_issue,
                    "target_issue": target_number,
                    "target_repository": target_repo,
                    "reason": "foreign_repository",
                }
            )
            return None
        if target_number in duplicate_numbers or target_number in issue_numbers_with_ambiguous_markers:
            # Already reported under ambiguous_bindings; never treat as resolved or foreign.
            uncertain_sources.add((relation, source_key))
            return None
        if target_number not in unique_issues:
            foreign_targets.append(
                {
                    "relation": relation,
                    "source_key": source_key,
                    "source_issue": source_issue,
                    "target_issue": target_number,
                    "target_repository": target_repo,
                    "reason": "missing_issue",
                }
            )
            return None
        resolved_key = unambiguous_number_to_key.get(target_number)
        if resolved_key is not None:
            return resolved_key
        raw_key = number_to_single_key.get(target_number)
        if raw_key in ambiguous_manifest_keys:
            # Already reported under ambiguous_bindings.
            uncertain_sources.add((relation, source_key))
            return None
        if raw_key is not None and raw_key not in manifest_keys:
            foreign_targets.append(
                {
                    "relation": relation,
                    "source_key": source_key,
                    "source_issue": source_issue,
                    "target_issue": target_number,
                    "target_repository": target_repo,
                    "reason": "unknown_manifest_key",
                }
            )
            return None
        foreign_targets.append(
            {
                "relation": relation,
                "source_key": source_key,
                "source_issue": source_issue,
                "target_issue": target_number,
                "target_repository": target_repo,
                "reason": "unbound_issue",
            }
        )
        return None

    for key in sorted(unambiguous_key_to_number):
        number = unambiguous_key_to_number[key]
        issue = unique_issues[number]

        # Hierarchy (parent)
        parent_complete = True
        parent_marker = _optional_complete(
            issue, "parent_complete", f"issue #{number}: parent_complete"
        )
        parent_has_next = _optional_page_has_next(
            issue, "parent_page_info", f"issue #{number}: parent_page_info"
        )
        if "parent" not in issue:
            parent_complete = False
            incomplete_reads.append(
                {"scope": "parent", "reason": "field_omitted", "issue": number, "key": key}
            )
        elif parent_marker is False or parent_has_next:
            parent_complete = False
            incomplete_reads.append(
                {"scope": "parent", "reason": "incomplete_read", "issue": number, "key": key}
            )
        parent_complete_for_key[key] = parent_complete

        if "parent" in issue and issue["parent"] is not None:
            target_key = _resolve_target("parent", key, number, issue["parent"])
            if target_key is not None:
                observed_hierarchy.add((key, target_key))

        # Dependencies (blocked_by)
        blocked_complete = True
        blocked_marker = _optional_complete(
            issue, "blocked_by_complete", f"issue #{number}: blocked_by_complete"
        )
        blocked_has_next = _optional_page_has_next(
            issue,
            "blocked_by_page_info",
            f"issue #{number}: blocked_by_page_info",
        )
        if "blocked_by" not in issue:
            blocked_complete = False
            incomplete_reads.append(
                {"scope": "blocked_by", "reason": "field_omitted", "issue": number, "key": key}
            )
        else:
            if not isinstance(issue["blocked_by"], list):
                raise ValueError(f"issue #{number}: blocked_by must be a list")
            if blocked_marker is False or blocked_has_next:
                blocked_complete = False
                incomplete_reads.append(
                    {
                        "scope": "blocked_by",
                        "reason": "incomplete_read",
                        "issue": number,
                        "key": key,
                    }
                )
            for raw_blocker in issue["blocked_by"]:
                target_key = _resolve_target("blocked_by", key, number, raw_blocker)
                if target_key is not None:
                    observed_dependencies.add((key, target_key))
        blocked_by_complete_for_key[key] = blocked_complete

    # Confirmed missing edges are only reported when capture and both endpoints are unambiguous and complete.
    missing_hierarchy = sorted(
        (child, parent)
        for child, parent in expected_hierarchy - observed_hierarchy
        if (
            not capture_incomplete
            and child in unambiguous_key_to_number
            and parent in unambiguous_key_to_number
            and parent_complete_for_key.get(child, False)
            and ("parent", child) not in uncertain_sources
        )
    )
    unexpected_hierarchy = sorted(observed_hierarchy - expected_hierarchy)

    missing_dependencies = sorted(
        (issue_key, blocker_key)
        for issue_key, blocker_key in expected_dependencies - observed_dependencies
        if (
            not capture_incomplete
            and issue_key in unambiguous_key_to_number
            and blocker_key in unambiguous_key_to_number
            and blocked_by_complete_for_key.get(issue_key, False)
            and ("blocked_by", issue_key) not in uncertain_sources
        )
    )
    unexpected_dependencies = sorted(observed_dependencies - expected_dependencies)

    sorted_incomplete = _sort_incomplete_reads(incomplete_reads)
    sorted_foreign = _sort_foreign_targets(foreign_targets)
    sorted_ambiguous = _sort_ambiguous_bindings(ambiguous_bindings)

    has_uncertainty = bool(
        sorted_incomplete or sorted_foreign or sorted_ambiguous or unmapped_manifest_keys
    )
    has_drift = bool(
        missing_hierarchy or unexpected_hierarchy or missing_dependencies or unexpected_dependencies
    )
    status = "unverified" if has_uncertainty else "drift" if has_drift else "verified"

    return {
        "status": status,
        "hierarchy": {
            "missing": [{"child": c, "parent": p} for c, p in missing_hierarchy],
            "unexpected": [{"child": c, "parent": p} for c, p in unexpected_hierarchy],
        },
        "dependencies": {
            "missing": [{"issue": i, "blocked_by": b} for i, b in missing_dependencies],
            "unexpected": [{"issue": i, "blocked_by": b} for i, b in unexpected_dependencies],
        },
        "incomplete_reads": sorted_incomplete,
        "foreign_targets": sorted_foreign,
        "ambiguous_bindings": sorted_ambiguous,
        "unmapped_manifest_keys": unmapped_manifest_keys,
        "summary": {
            "expected_hierarchy_edges": len(expected_hierarchy),
            "expected_dependency_edges": len(expected_dependencies),
            "matched_hierarchy_edges": len(expected_hierarchy & observed_hierarchy),
            "matched_dependency_edges": len(expected_dependencies & observed_dependencies),
            "missing_hierarchy_edges": len(missing_hierarchy),
            "unexpected_hierarchy_edges": len(unexpected_hierarchy),
            "missing_dependency_edges": len(missing_dependencies),
            "unexpected_dependency_edges": len(unexpected_dependencies),
            "incomplete_read_count": len(sorted_incomplete),
            "foreign_target_count": len(sorted_foreign),
            "ambiguous_binding_count": len(sorted_ambiguous),
            "unmapped_manifest_key_count": len(unmapped_manifest_keys),
        },
    }


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="manifest YAML or JSON")
    parser.add_argument("capture", type=Path, help="captured native issue graph JSON")
    args = parser.parse_args(argv)
    try:
        manifest = load_manifest(args.manifest)
        capture = json.loads(
            args.capture.read_text(encoding="utf-8"),
            object_pairs_hook=_unique_object,
        )
        result = compare_issue_graph(manifest, capture)
        output = json.dumps(result, indent=2, ensure_ascii=True, allow_nan=False)
    except (ManifestError, OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(output)
    return 0 if result["status"] == "verified" else 1


if __name__ == "__main__":
    sys.exit(main())
