#!/usr/bin/env python3
"""Offline comparator for Project item membership and managed label mirrors.

Compares an approved manifest, a trusted Project identity, and a supplied
synthetic snapshot of repository issues and Project v2 items. Reuses the
``ctr_plan.py`` marker helpers and ``mirror_labels`` function for the observed
``Status`` and ``Priority`` field values.

This module is strictly offline and read-only: it never fetches from GitHub,
writes labels, modifies Project items, posts comments, infers acceptance, or
copies issue bodies into diagnostics.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

from ctr_plan import (
    MIRROR_PREFIXES,
    PRIORITY_MIRRORS,
    STATUS_MIRRORS,
    ManifestError,
    load_manifest,
    marker_key,
    marker_keys,
    mirror_labels,
)

MAX_DIAGNOSTIC_TEXT = 160
MAX_DIAGNOSTIC_ITEMS = 256
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_positive_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _bound_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = _CONTROL.sub(" ", value).strip()
    return cleaned[:MAX_DIAGNOSTIC_TEXT]


def _bound_list(items: list[dict[str, Any]], key: str, truncated: dict[str, bool]) -> list[dict[str, Any]]:
    if len(items) > MAX_DIAGNOSTIC_ITEMS:
        truncated[key] = True
        return items[:MAX_DIAGNOSTIC_ITEMS]
    truncated[key] = False
    return items


def _bound_str_list(items: list[str], key: str, truncated: dict[str, bool]) -> list[str]:
    if len(items) > MAX_DIAGNOSTIC_ITEMS:
        truncated[key] = True
        return items[:MAX_DIAGNOSTIC_ITEMS]
    truncated[key] = False
    return items


def _page_has_next(info: Any) -> bool:
    if not isinstance(info, dict):
        return False
    return info.get("hasNextPage") is True or info.get("has_next_page") is True


def _validate_manifest(manifest: Any) -> tuple[set[str], str]:
    if not isinstance(manifest, dict) or not isinstance(manifest.get("items"), list):
        raise ValueError("manifest must contain an items list")

    defaults = manifest.get("defaults")
    if not isinstance(defaults, dict):
        raise ValueError("manifest defaults must be an object with org and repo")
    org = defaults.get("org")
    repo = defaults.get("repo")
    if not _is_nonempty_str(org) or not _is_nonempty_str(repo):
        raise ValueError("manifest defaults must contain nonempty org and repo")
    expected_repo = f"{org.strip()}/{repo.strip()}"

    manifest_keys: set[str] = set()
    for item in manifest["items"]:
        if not isinstance(item, dict) or not _is_nonempty_str(item.get("key")):
            raise ValueError("manifest items must have nonempty string keys")
        key = item["key"].strip()
        if key in manifest_keys:
            raise ValueError(f"manifest contains duplicate key: {key}")
        manifest_keys.add(key)

    return manifest_keys, expected_repo


def _validate_trusted_project(trusted_project: Any) -> dict[str, Any]:
    if not isinstance(trusted_project, dict):
        raise ValueError("trusted_project must be an object")
    org = trusted_project.get("org")
    number = trusted_project.get("number")
    node_id = trusted_project.get("node_id")
    title = trusted_project.get("title")
    if (
        not _is_nonempty_str(org)
        or not _is_positive_int(number)
        or not _is_nonempty_str(node_id)
        or not _is_nonempty_str(title)
    ):
        raise ValueError(
            "trusted_project must contain nonempty org, positive integer number, node_id and title"
        )
    return {
        "org": org.strip(),
        "number": number,
        "node_id": node_id.strip(),
        "title": title.strip(),
    }


def _check_project_identity(
    observed: Any,
    trusted: dict[str, Any],
    *,
    scope: str,
    item_id: str | None = None,
) -> list[dict[str, Any]]:
    mismatches: list[dict[str, Any]] = []
    if not isinstance(observed, dict):
        return mismatches

    for field in ("node_id", "id"):
        node_id = observed.get(field)
        if node_id is not None and node_id != trusted["node_id"]:
            mismatches.append(
                {
                    "scope": scope,
                    "field": field,
                    "item_id": _bound_text(item_id) if item_id is not None else None,
                    "expected": _bound_text(trusted["node_id"]),
                    "observed": _bound_text(node_id),
                }
            )

    number = observed.get("number")
    if number is not None and number != trusted["number"]:
        mismatches.append(
            {
                "scope": scope,
                "field": "number",
                "item_id": _bound_text(item_id) if item_id is not None else None,
                "expected": str(trusted["number"]),
                "observed": _bound_text(str(number)),
            }
        )

    org = observed.get("org")
    if org is not None and org != trusted["org"]:
        mismatches.append(
            {
                "scope": scope,
                "field": "org",
                "item_id": _bound_text(item_id) if item_id is not None else None,
                "expected": _bound_text(trusted["org"]),
                "observed": _bound_text(org),
            }
        )

    title = observed.get("title")
    if title is not None and title != trusted["title"]:
        mismatches.append(
            {
                "scope": scope,
                "field": "title",
                "item_id": _bound_text(item_id) if item_id is not None else None,
                "expected": _bound_text(trusted["title"]),
                "observed": _bound_text(title),
            }
        )

    return mismatches


def _extract_item_issue_number(item: dict[str, Any]) -> int:
    content = item.get("content")
    if "issue_number" in item:
        number = item["issue_number"]
    elif "number" in item:
        number = item["number"]
    elif isinstance(content, dict) and "number" in content:
        number = content["number"]
    else:
        raise ValueError("project item must have issue_number, number, or content.number")
    if not _is_positive_int(number):
        raise ValueError("project item issue number must be a positive integer")
    return number


def _extract_repo(record: dict[str, Any], default_repo: str | None) -> str | None:
    content = record.get("content")
    raw = record.get("repository", record.get("repo"))
    if raw is None and isinstance(content, dict):
        raw = content.get("repository", content.get("repo"))
    if raw is None:
        return default_repo
    if not _is_nonempty_str(raw):
        raise ValueError("repository must be a nonempty string when present")
    return raw.strip()


def compare_item_mirror_drift(
    manifest: dict[str, Any],
    trusted_project: dict[str, Any],
    capture: dict[str, Any],
) -> dict[str, Any]:
    """Compare manifest items with observed Project membership and mirror labels.

    Returns a deterministic, bounded report separating confirmed drift
    (``missing_project_membership`` and ``label_mirror_drift``) from uncertainty
    (``incomplete_reads``, ``project_mismatch``, ``duplicate_bindings``,
    ``wrong_repository``, and ``unmapped_manifest_keys``). Never infers
    acceptance and never copies issue bodies into diagnostics.
    """
    manifest_keys, expected_repo = _validate_manifest(manifest)
    trusted = _validate_trusted_project(trusted_project)

    if not isinstance(capture, dict):
        raise ValueError("capture must be an object")
    if type(capture.get("complete")) is not bool:
        raise ValueError("capture complete must be a boolean")
    if not isinstance(capture.get("issues"), list):
        raise ValueError("capture must contain an issues list")
    if not isinstance(capture.get("project_items"), list):
        raise ValueError("capture must contain a project_items list")

    capture_repo: str | None = None
    if capture.get("repository") is not None:
        if not _is_nonempty_str(capture["repository"]):
            raise ValueError("capture repository must be a nonempty string")
        capture_repo = capture["repository"].strip()

    incomplete_reads: list[dict[str, Any]] = []
    project_mismatch: list[dict[str, Any]] = []
    wrong_repository: list[dict[str, Any]] = []
    duplicate_bindings: list[dict[str, Any]] = []
    missing_project_membership: list[dict[str, Any]] = []
    label_mirror_drift: list[dict[str, Any]] = []

    if capture_repo is not None and capture_repo != expected_repo:
        wrong_repository.append(
            {
                "scope": "capture",
                "key": None,
                "issue": None,
                "item_id": None,
                "repository": _bound_text(capture_repo),
            }
        )

    # A Project node ID, or its organization and number together, identifies
    # the collection even when it is empty. Item-level identity is supplementary.
    observed_project = capture.get("project")
    has_project_identity = isinstance(observed_project, dict) and (
        _is_nonempty_str(observed_project.get("node_id"))
        or _is_nonempty_str(observed_project.get("id"))
        or (
            _is_nonempty_str(observed_project.get("org"))
            and _is_positive_int(observed_project.get("number"))
        )
    )
    if not has_project_identity:
        incomplete_reads.append(
            {
                "scope": "capture",
                "reason": "project_identity_omitted",
                "key": None,
                "issue": None,
                "field": None,
            }
        )
    if "project" in capture and capture["project"] is not None:
        project_mismatch.extend(
            _check_project_identity(capture["project"], trusted, scope="capture")
        )

    # Check capture-level and collection-level completeness / pagination.
    issues_incomplete = False
    project_items_incomplete = not has_project_identity

    if not capture["complete"]:
        issues_incomplete = True
        project_items_incomplete = True
        incomplete_reads.append(
            {
                "scope": "capture",
                "reason": "capture_marked_incomplete",
                "key": None,
                "issue": None,
                "field": None,
            }
        )
    if _page_has_next(capture.get("page_info")) or _page_has_next(capture.get("pagination")):
        issues_incomplete = True
        project_items_incomplete = True
        incomplete_reads.append(
            {
                "scope": "capture",
                "reason": "has_next_page",
                "key": None,
                "issue": None,
                "field": None,
            }
        )

    if capture.get("issues_complete") is False:
        issues_incomplete = True
        incomplete_reads.append(
            {
                "scope": "issues",
                "reason": "incomplete_read",
                "key": None,
                "issue": None,
                "field": None,
            }
        )
    elif capture.get("issues_complete") is not None and type(capture.get("issues_complete")) is not bool:
        raise ValueError("capture issues_complete must be a boolean")
    if _page_has_next(capture.get("issues_page_info")) or _page_has_next(capture.get("issues_pagination")):
        issues_incomplete = True
        incomplete_reads.append(
            {
                "scope": "issues",
                "reason": "has_next_page",
                "key": None,
                "issue": None,
                "field": None,
            }
        )

    if capture.get("project_items_complete") is False:
        project_items_incomplete = True
        incomplete_reads.append(
            {
                "scope": "project_items",
                "reason": "incomplete_read",
                "key": None,
                "issue": None,
                "field": None,
            }
        )
    elif (
        capture.get("project_items_complete") is not None
        and type(capture.get("project_items_complete")) is not bool
    ):
        raise ValueError("capture project_items_complete must be a boolean")
    if _page_has_next(capture.get("project_items_page_info")) or _page_has_next(
        capture.get("project_items_pagination")
    ):
        project_items_incomplete = True
        incomplete_reads.append(
            {
                "scope": "project_items",
                "reason": "has_next_page",
                "key": None,
                "issue": None,
                "field": None,
            }
        )

    # Partition issues into expected-repository vs wrong-repository records.
    expected_issues_by_number: dict[int, list[dict[str, Any]]] = defaultdict(list)
    foreign_issues: list[tuple[dict[str, Any], str]] = []

    for raw_issue in capture["issues"]:
        if not isinstance(raw_issue, dict) or not _is_positive_int(raw_issue.get("number")):
            raise ValueError("capture issues must be objects with positive integer numbers")
        repo = _extract_repo(raw_issue, capture_repo)
        if repo is not None and repo != expected_repo:
            foreign_issues.append((raw_issue, repo))
        else:
            expected_issues_by_number[raw_issue["number"]].append(raw_issue)

    duplicate_numbers: set[int] = set()
    unique_issues: dict[int, dict[str, Any]] = {}
    multi_marker_numbers_by_key: dict[str, list[int]] = defaultdict(list)

    for number in sorted(expected_issues_by_number):
        entries = expected_issues_by_number[number]
        if len(entries) > 1:
            duplicate_numbers.add(number)
            claimed_keys: list[str] = []
            for entry in entries:
                for key in marker_keys(entry.get("body")):
                    if key in manifest_keys:
                        multi_marker_numbers_by_key[key].append(number)
                        claimed_keys.append(key)
            first_key = sorted(set(claimed_keys))[0] if claimed_keys else None
            duplicate_bindings.append(
                {
                    "kind": "duplicate_issue_number",
                    "key": _bound_text(first_key) if first_key is not None else None,
                    "issue": number,
                    "issues": [number],
                    "item_ids": [],
                }
            )
        else:
            unique_issues[number] = entries[0]

    # Resolve observed issue numbers to ctr-key values via ctr_plan marker helpers.
    key_to_numbers: dict[str, list[int]] = defaultdict(list)
    number_to_single_key: dict[int, str] = {}

    for number in sorted(unique_issues):
        issue = unique_issues[number]
        keys = marker_keys(issue.get("body"))
        if len(keys) > 1:
            manifest_keys_in_body = sorted(key for key in keys if key in manifest_keys)
            for key in keys:
                if key in manifest_keys:
                    multi_marker_numbers_by_key[key].append(number)
            duplicate_bindings.append(
                {
                    "kind": "multiple_markers",
                    "key": _bound_text(manifest_keys_in_body[0]) if manifest_keys_in_body else None,
                    "issue": number,
                    "issues": [number],
                    "item_ids": [],
                }
            )
            continue
        single = marker_key(issue.get("body"))
        if single is None:
            continue
        number_to_single_key[number] = single
        if single in manifest_keys:
            key_to_numbers[single].append(number)

    unambiguous_key_to_number: dict[str, int] = {}
    unambiguous_number_to_key: dict[int, str] = {}
    ambiguous_manifest_keys: set[str] = set(multi_marker_numbers_by_key)

    for key in sorted(multi_marker_numbers_by_key):
        numbers = sorted(set(multi_marker_numbers_by_key[key] + key_to_numbers.get(key, [])))
        duplicate_bindings.append(
            {
                "kind": "duplicate_key",
                "key": _bound_text(key),
                "issue": None,
                "issues": numbers,
                "item_ids": [],
            }
        )

    for key in sorted(key_to_numbers):
        if key in ambiguous_manifest_keys:
            continue
        numbers = sorted(key_to_numbers[key])
        if len(numbers) > 1:
            ambiguous_manifest_keys.add(key)
            duplicate_bindings.append(
                {
                    "kind": "duplicate_key",
                    "key": _bound_text(key),
                    "issue": None,
                    "issues": numbers,
                    "item_ids": [],
                }
            )
        else:
            num = numbers[0]
            unambiguous_key_to_number[key] = num
            unambiguous_number_to_key[num] = key

    unmapped_manifest_keys = sorted(
        key for key in manifest_keys if key not in unambiguous_key_to_number
    )

    for raw_issue, repo in foreign_issues:
        single = marker_key(raw_issue.get("body"))
        bound_key = single if single in manifest_keys else None
        wrong_repository.append(
            {
                "scope": "issue",
                "key": _bound_text(bound_key) if bound_key is not None else None,
                "issue": raw_issue["number"],
                "item_id": None,
                "repository": _bound_text(repo),
            }
        )

    # Partition project items into expected-repository vs foreign-repository.
    expected_items_by_issue: dict[int, list[dict[str, Any]]] = defaultdict(list)
    seen_item_ids: dict[str, list[int]] = defaultdict(list)

    for raw_item in capture["project_items"]:
        if not isinstance(raw_item, dict):
            raise ValueError("capture project_items entries must be objects")
        issue_number = _extract_item_issue_number(raw_item)
        item_id = raw_item.get("id")
        if item_id is not None and not _is_nonempty_str(item_id):
            raise ValueError("project item id must be a nonempty string when present")
        item_id_str = item_id.strip() if isinstance(item_id, str) else None

        # Check optional per-item project identity.
        item_project: dict[str, Any] = {}
        if "project_id" in raw_item and raw_item["project_id"] is not None:
            item_project["node_id"] = raw_item["project_id"]
        if "project_number" in raw_item and raw_item["project_number"] is not None:
            item_project["number"] = raw_item["project_number"]
        if "project_org" in raw_item and raw_item["project_org"] is not None:
            item_project["org"] = raw_item["project_org"]
        if "project_title" in raw_item and raw_item["project_title"] is not None:
            item_project["title"] = raw_item["project_title"]
        if item_project:
            project_mismatch.extend(
                _check_project_identity(
                    item_project,
                    trusted,
                    scope="project_item",
                    item_id=item_id_str,
                )
            )

        repo = _extract_repo(raw_item, capture_repo)
        if repo is not None and repo != expected_repo:
            mapped_key = unambiguous_number_to_key.get(issue_number)
            wrong_repository.append(
                {
                    "scope": "project_item",
                    "key": _bound_text(mapped_key) if mapped_key is not None else None,
                    "issue": issue_number,
                    "item_id": _bound_text(item_id_str) if item_id_str is not None else None,
                    "repository": _bound_text(repo),
                }
            )
            continue

        expected_items_by_issue[issue_number].append(raw_item)
        if item_id_str is not None:
            seen_item_ids[item_id_str].append(issue_number)

    # Detect duplicate project item IDs across different issues.
    for item_id_str in sorted(seen_item_ids):
        numbers = sorted(set(seen_item_ids[item_id_str]))
        if len(numbers) > 1:
            duplicate_bindings.append(
                {
                    "kind": "duplicate_project_item_id",
                    "key": None,
                    "issue": None,
                    "issues": numbers,
                    "item_ids": [_bound_text(item_id_str)],
                }
            )

    matched_items = 0
    for key in sorted(unambiguous_key_to_number):
        number = unambiguous_key_to_number[key]
        issue = unique_issues[number]
        bound_items = expected_items_by_issue.get(number, [])

        if not bound_items:
            if not project_items_incomplete:
                missing_project_membership.append({"key": _bound_text(key), "issue": number})
            continue

        if len(bound_items) > 1:
            item_ids = sorted(
                _bound_text(entry["id"])
                for entry in bound_items
                if isinstance(entry.get("id"), str)
            )
            duplicate_bindings.append(
                {
                    "kind": "duplicate_project_item",
                    "key": _bound_text(key),
                    "issue": number,
                    "issues": [number],
                    "item_ids": item_ids,
                }
            )
            continue

        item = bound_items[0]
        item_incomplete = False

        if issue.get("complete") is False:
            item_incomplete = True
            incomplete_reads.append(
                {
                    "scope": "issue",
                    "reason": "incomplete_read",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": None,
                }
            )

        # Check labels completeness.
        if "labels" not in issue:
            item_incomplete = True
            incomplete_reads.append(
                {
                    "scope": "issue_labels",
                    "reason": "field_omitted",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": "labels",
                }
            )
        elif not isinstance(issue["labels"], list):
            raise ValueError(f"issue #{number}: labels must be a list")
        elif issue.get("labels_complete") is False or _page_has_next(issue.get("labels_page_info")):
            item_incomplete = True
            incomplete_reads.append(
                {
                    "scope": "issue_labels",
                    "reason": "has_next_page"
                    if _page_has_next(issue.get("labels_page_info"))
                    else "incomplete_read",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": "labels",
                }
            )

        # Check project item fields completeness.
        fields = item.get("fields")
        if "fields" not in item:
            item_incomplete = True
            incomplete_reads.append(
                {
                    "scope": "project_item_field",
                    "reason": "field_omitted",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": "fields",
                }
            )
        elif not isinstance(fields, dict):
            item_incomplete = True
            incomplete_reads.append(
                {
                    "scope": "project_item_field",
                    "reason": "invalid_fields",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": "fields",
                }
            )
        else:
            if item.get("fields_complete") is False or _page_has_next(item.get("fields_page_info")):
                item_incomplete = True
                incomplete_reads.append(
                    {
                        "scope": "project_item_field",
                        "reason": "has_next_page"
                        if _page_has_next(item.get("fields_page_info"))
                        else "incomplete_read",
                        "key": _bound_text(key),
                        "issue": number,
                        "field": "fields",
                    }
                )
            for field_name in ("Status", "Priority"):
                if field_name not in fields:
                    item_incomplete = True
                    incomplete_reads.append(
                        {
                            "scope": "project_item_field",
                            "reason": "missing_field_read",
                            "key": _bound_text(key),
                            "issue": number,
                            "field": field_name,
                        }
                    )

        if item_incomplete:
            continue

        assert isinstance(fields, dict)
        observed_status = fields.get("Status")
        observed_priority = fields.get("Priority")

        if observed_status not in (None, "") and (
            not isinstance(observed_status, str) or observed_status not in STATUS_MIRRORS
        ):
            incomplete_reads.append(
                {
                    "scope": "project_item_field",
                    "reason": "unrecognized_field_value",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": "Status",
                }
            )
            continue
        if observed_priority not in (None, "") and (
            not isinstance(observed_priority, str) or observed_priority not in PRIORITY_MIRRORS
        ):
            incomplete_reads.append(
                {
                    "scope": "project_item_field",
                    "reason": "unrecognized_field_value",
                    "key": _bound_text(key),
                    "issue": number,
                    "field": "Priority",
                }
            )
            continue

        expected_mirrors = set(mirror_labels(observed_status, observed_priority))
        observed_mirrors = {
            label
            for label in issue["labels"]
            if isinstance(label, str) and label.startswith(MIRROR_PREFIXES)
        }
        missing_mirrors = sorted(expected_mirrors - observed_mirrors)
        surplus_mirrors = sorted(observed_mirrors - expected_mirrors)

        if missing_mirrors or surplus_mirrors:
            label_mirror_drift.append(
                {
                    "key": _bound_text(key),
                    "issue": number,
                    "observed_status": _bound_text(observed_status) if isinstance(observed_status, str) else None,
                    "observed_priority": _bound_text(observed_priority) if isinstance(observed_priority, str) else None,
                    "missing_mirror_labels": [_bound_text(lbl) for lbl in missing_mirrors],
                    "surplus_mirror_labels": [_bound_text(lbl) for lbl in surplus_mirrors],
                }
            )
        else:
            matched_items += 1

    # Deterministic sorting across all diagnostic collections.
    sorted_incomplete = sorted(
        incomplete_reads,
        key=lambda e: (
            e["scope"],
            e["reason"],
            e["key"] or "",
            e["issue"] if e["issue"] is not None else -1,
            e["field"] or "",
        ),
    )
    sorted_project_mismatch = sorted(
        project_mismatch,
        key=lambda e: (
            e["scope"],
            e["field"],
            e["item_id"] or "",
            e["observed"],
        ),
    )
    sorted_wrong_repo = sorted(
        wrong_repository,
        key=lambda e: (
            e["scope"],
            e["key"] or "",
            e["issue"] if e["issue"] is not None else -1,
            e["item_id"] or "",
            e["repository"],
        ),
    )
    sorted_duplicates = sorted(
        duplicate_bindings,
        key=lambda e: (
            e["kind"],
            e["key"] or "",
            e["issue"] if e["issue"] is not None else -1,
            tuple(e["issues"]),
            tuple(e["item_ids"]),
        ),
    )
    sorted_missing_membership = sorted(
        missing_project_membership,
        key=lambda e: (e["key"], e["issue"]),
    )
    sorted_label_drift = sorted(
        label_mirror_drift,
        key=lambda e: (e["key"], e["issue"]),
    )

    has_uncertainty = bool(
        sorted_incomplete
        or sorted_project_mismatch
        or sorted_wrong_repo
        or sorted_duplicates
        or unmapped_manifest_keys
    )
    has_drift = bool(sorted_missing_membership or sorted_label_drift)
    status = "unverified" if has_uncertainty else "drift" if has_drift else "verified"

    truncated: dict[str, bool] = {}
    return {
        "status": status,
        "acceptance_inferred": False,
        "missing_project_membership": _bound_list(
            sorted_missing_membership, "missing_project_membership", truncated
        ),
        "duplicate_bindings": _bound_list(
            sorted_duplicates, "duplicate_bindings", truncated
        ),
        "wrong_repository": _bound_list(
            sorted_wrong_repo, "wrong_repository", truncated
        ),
        "label_mirror_drift": _bound_list(
            sorted_label_drift, "label_mirror_drift", truncated
        ),
        "incomplete_reads": _bound_list(
            sorted_incomplete, "incomplete_reads", truncated
        ),
        "project_mismatch": _bound_list(
            sorted_project_mismatch, "project_mismatch", truncated
        ),
        "unmapped_manifest_keys": _bound_str_list(
            unmapped_manifest_keys, "unmapped_manifest_keys", truncated
        ),
        "truncated": truncated,
        "summary": {
            "expected_manifest_items": len(manifest_keys),
            "matched_items": matched_items,
            "missing_project_membership_count": len(sorted_missing_membership),
            "duplicate_binding_count": len(sorted_duplicates),
            "wrong_repository_count": len(sorted_wrong_repo),
            "label_mirror_drift_count": len(sorted_label_drift),
            "incomplete_read_count": len(sorted_incomplete),
            "project_mismatch_count": len(sorted_project_mismatch),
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
    parser.add_argument("manifest", type=Path, help="approved manifest YAML or JSON")
    parser.add_argument("trusted_project", type=Path, help="trusted Project identity JSON")
    parser.add_argument("capture", type=Path, help="synthetic issue and Project item capture JSON")
    args = parser.parse_args(argv)
    try:
        manifest = load_manifest(args.manifest)
        trusted_project = json.loads(
            args.trusted_project.read_text(encoding="utf-8"),
            object_pairs_hook=_unique_object,
        )
        capture = json.loads(
            args.capture.read_text(encoding="utf-8"),
            object_pairs_hook=_unique_object,
        )
        result = compare_item_mirror_drift(manifest, trusted_project, capture)
        output = json.dumps(result, indent=2, ensure_ascii=True, allow_nan=False)
    except (ManifestError, OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(output)
    return 0 if result["status"] == "verified" else 1


if __name__ == "__main__":
    sys.exit(main())
