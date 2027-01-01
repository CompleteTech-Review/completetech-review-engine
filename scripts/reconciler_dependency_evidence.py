#!/usr/bin/env python3
"""Offline helper that binds blocker state evidence after graph comparison.

Calls ``compare_issue_graph`` on a synthetic native issue graph capture, then
binds supplied open/closed state observations to the exact manifest
``blocked_by`` keys of one dependent item using the same unambiguous issue
identities (repository, issue number, and optional observation identifier).

This module is strictly offline and read-only: it performs no live reads,
acceptance inference, write operations, snapshot aggregation, or CLI changes,
and never copies issue bodies into diagnostics.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from typing import Any

from ctr_plan import marker_key, marker_keys
from reconciler_graph_drift import _expected_repository, compare_issue_graph

MAX_DIAGNOSTICS = 64
MAX_TEXT = 160
VALID_STATES = frozenset({"open", "closed"})
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_positive_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _is_finite_number(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _bound_text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = _CONTROL.sub(" ", value).strip()
    return cleaned[:MAX_TEXT] if cleaned else None


def _page_has_next(info: Any) -> bool:
    if not isinstance(info, dict):
        return False
    return info.get("hasNextPage") is True or info.get("has_next_page") is True


def _resolve_unambiguous_identities(
    manifest_keys: set[str],
    issues: list[dict[str, Any]],
) -> tuple[dict[str, int], set[str]]:
    """Return unambiguous ``manifest_key -> issue_number`` and ambiguous keys.

    Mirrors ``compare_issue_graph``'s identity rules so state evidence can only
    bind to the exact same issue numbers accepted by the graph comparison.
    """
    issues_by_number: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for raw_issue in issues:
        issues_by_number[raw_issue["number"]].append(raw_issue)

    ambiguous_keys: set[str] = set()
    key_to_numbers: dict[str, list[int]] = defaultdict(list)

    for number in sorted(issues_by_number):
        entries = issues_by_number[number]
        if len(entries) > 1:
            for issue in entries:
                for key in marker_keys(issue.get("body")):
                    if key in manifest_keys:
                        ambiguous_keys.add(key)
            continue

        body = entries[0].get("body")
        keys = marker_keys(body)
        if len(keys) > 1:
            for key in keys:
                if key in manifest_keys:
                    ambiguous_keys.add(key)
            continue

        single = marker_key(body)
        if single is not None and single in manifest_keys:
            key_to_numbers[single].append(number)

    unambiguous: dict[str, int] = {}
    for key, numbers in sorted(key_to_numbers.items()):
        if key in ambiguous_keys:
            continue
        if len(numbers) > 1:
            ambiguous_keys.add(key)
        else:
            unambiguous[key] = numbers[0]

    return unambiguous, ambiguous_keys


def _diag(
    reason: str,
    *,
    blocker_key: str | None = None,
    issue: int | None = None,
    repository: str | None = None,
    observation_id: str | None = None,
) -> dict[str, Any]:
    return {
        "reason": reason,
        "blocker_key": _bound_text(blocker_key),
        "issue": issue if _is_positive_int(issue) else None,
        "repository": _bound_text(repository),
        "observation_id": _bound_text(observation_id),
    }


def _row_issue_number(row: dict[str, Any]) -> Any:
    if "issue" in row:
        return row["issue"]
    return row.get("number")


def _row_repository(row: dict[str, Any]) -> str | None:
    raw = row.get("repository", row.get("repo"))
    if _is_nonempty_str(raw):
        return raw.strip()
    return None


def _row_observation_id(row: dict[str, Any]) -> str | None:
    raw = row.get("observation_id")
    if _is_nonempty_str(raw):
        return raw.strip()
    return None


def _row_state(row: dict[str, Any]) -> str | None:
    raw = row.get("state")
    if not isinstance(raw, str):
        return None
    normalized = raw.strip().lower()
    return normalized if normalized in VALID_STATES else None


def bind_dependency_evidence(
    manifest: dict[str, Any],
    capture: dict[str, Any],
    dependent_key: str,
    state_observations: list[dict[str, Any]],
    *,
    now: int | float,
    max_age_seconds: int | float,
    expected_observation_id: str | None = None,
    max_diagnostics: int = MAX_DIAGNOSTICS,
) -> dict[str, Any]:
    """Compare the native issue graph and bind blocker states for one dependent.

    Returns a bounded, deterministic result that keeps confirmed graph
    differences (from ``compare_issue_graph``) separate from unknown or
    mismatched blocker state evidence. Never infers acceptance and never
    includes issue bodies in diagnostics.
    """
    if not _is_nonempty_str(dependent_key):
        raise ValueError("dependent_key must be a nonempty string")
    if not isinstance(state_observations, list):
        raise ValueError("state_observations must be a list")
    if not _is_finite_number(now):
        raise ValueError("now must be a finite number")
    if not _is_finite_number(max_age_seconds) or max_age_seconds < 0:
        raise ValueError("max_age_seconds must be a non-negative finite number")
    if expected_observation_id is not None and not _is_nonempty_str(expected_observation_id):
        raise ValueError("expected_observation_id must be null or a nonempty string")
    if not _is_positive_int(max_diagnostics):
        raise ValueError("max_diagnostics must be a positive integer")

    graph_report = compare_issue_graph(manifest, capture)

    items_by_key = {item["key"]: item for item in manifest["items"]}
    if dependent_key not in items_by_key:
        raise ValueError(f"unknown dependent_key: {dependent_key!r}")

    dependent_item = items_by_key[dependent_key]
    blocker_keys = sorted(set(dependent_item.get("blocked_by", [])))
    blocker_key_set = set(blocker_keys)

    expected_repo = _expected_repository(manifest, capture)
    expected_obs = (
        expected_observation_id.strip()
        if isinstance(expected_observation_id, str)
        else (
            capture["observation_id"].strip()
            if _is_nonempty_str(capture.get("observation_id"))
            else None
        )
    )

    unambiguous_key_to_number, ambiguous_keys = _resolve_unambiguous_identities(
        set(items_by_key), capture["issues"]
    )
    blocker_number_to_key: dict[int, str] = {
        unambiguous_key_to_number[key]: key
        for key in blocker_keys
        if key in unambiguous_key_to_number
    }

    diagnostics: list[dict[str, Any]] = []
    capture_incomplete = any(
        entry["scope"] == "capture" for entry in graph_report["incomplete_reads"]
    )
    dependent_blocked_by_incomplete = any(
        entry["scope"] == "blocked_by" and entry["key"] == dependent_key
        for entry in graph_report["incomplete_reads"]
    )

    # Index candidate state rows per manifest blocker key. A row is attached to
    # a blocker if it names that blocker's key OR its unambiguous issue number,
    # so swapped key/issue rows cannot silently evade validation.
    rows_by_blocker: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in state_observations:
        if not isinstance(row, dict):
            diagnostics.append(_diag("invalid_state_row"))
            continue
        raw_key = row.get("key")
        row_key = raw_key.strip() if _is_nonempty_str(raw_key) else None
        raw_issue = _row_issue_number(row)
        row_issue = raw_issue if _is_positive_int(raw_issue) else None

        targets: set[str] = set()
        if row_key is not None and row_key in blocker_key_set:
            targets.add(row_key)
        if row_issue is not None and row_issue in blocker_number_to_key:
            targets.add(blocker_number_to_key[row_issue])

        for target in sorted(targets):
            rows_by_blocker[target].append(row)

    blocker_states: dict[str, str] = {}
    blocker_evidence: dict[str, dict[str, Any]] = {}

    for blocker_key in blocker_keys:
        if capture_incomplete:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": unambiguous_key_to_number.get(blocker_key),
                "state": "unknown",
                "reason": "incomplete_capture",
            }
            diagnostics.append(
                _diag(
                    "incomplete_capture",
                    blocker_key=blocker_key,
                    issue=unambiguous_key_to_number.get(blocker_key),
                )
            )
            continue

        if dependent_blocked_by_incomplete:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": unambiguous_key_to_number.get(blocker_key),
                "state": "unknown",
                "reason": "incomplete_dependency_read",
            }
            diagnostics.append(
                _diag(
                    "incomplete_dependency_read",
                    blocker_key=blocker_key,
                    issue=unambiguous_key_to_number.get(blocker_key),
                )
            )
            continue

        if blocker_key in ambiguous_keys:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": None,
                "state": "unknown",
                "reason": "ambiguous_issue_identity",
            }
            diagnostics.append(_diag("ambiguous_issue_identity", blocker_key=blocker_key))
            continue

        expected_issue = unambiguous_key_to_number.get(blocker_key)
        if expected_issue is None:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": None,
                "state": "unknown",
                "reason": "unmapped_blocker_key",
            }
            diagnostics.append(_diag("unmapped_blocker_key", blocker_key=blocker_key))
            continue

        if expected_repo is None:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": expected_issue,
                "state": "unknown",
                "reason": "unknown_expected_repository",
            }
            diagnostics.append(
                _diag("unknown_expected_repository", blocker_key=blocker_key, issue=expected_issue)
            )
            continue

        rows = rows_by_blocker.get(blocker_key, [])
        if not rows:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": expected_issue,
                "state": "unknown",
                "reason": "missing_state",
            }
            diagnostics.append(
                _diag("missing_state", blocker_key=blocker_key, issue=expected_issue)
            )
            continue

        valid_states: set[str] = set()
        row_reasons: list[str] = []

        for row in rows:
            raw_key = row.get("key")
            row_key = raw_key.strip() if _is_nonempty_str(raw_key) else None
            raw_issue = _row_issue_number(row)
            row_issue = raw_issue if _is_positive_int(raw_issue) else None
            row_repo = _row_repository(row)
            row_obs = _row_observation_id(row)
            state = _row_state(row)
            observed_at = row.get("observed_at")

            if raw_key is not None and row_key is None:
                row_reasons.append("issue_identity_mismatch")
                diagnostics.append(
                    _diag("issue_identity_mismatch", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if row_key is not None and row_key != blocker_key:
                row_reasons.append("issue_identity_mismatch")
                diagnostics.append(
                    _diag("issue_identity_mismatch", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if row_issue != expected_issue:
                row_reasons.append("issue_identity_mismatch")
                diagnostics.append(
                    _diag("issue_identity_mismatch", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if row_repo is None:
                row_reasons.append("missing_repository")
                diagnostics.append(
                    _diag("missing_repository", blocker_key=blocker_key, issue=row_issue, observation_id=row_obs)
                )
                continue
            if row_repo != expected_repo:
                row_reasons.append("repository_mismatch")
                diagnostics.append(
                    _diag("repository_mismatch", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if expected_obs is not None:
                if row_obs is None:
                    row_reasons.append("missing_observation_id")
                    diagnostics.append(
                        _diag("missing_observation_id", blocker_key=blocker_key, issue=row_issue, repository=row_repo)
                    )
                    continue
                if row_obs != expected_obs:
                    row_reasons.append("observation_mismatch")
                    diagnostics.append(
                        _diag("observation_mismatch", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                    )
                    continue
            if "complete" in row and row["complete"] is not True:
                row_reasons.append("incomplete_state")
                diagnostics.append(
                    _diag("incomplete_state", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if _page_has_next(row.get("page_info")) or _page_has_next(row.get("pagination")):
                row_reasons.append("incomplete_state")
                diagnostics.append(
                    _diag("incomplete_state", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if not _is_finite_number(observed_at):
                row_reasons.append("invalid_timestamp")
                diagnostics.append(
                    _diag("invalid_timestamp", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            age = now - observed_at
            if age < 0 or age > max_age_seconds:
                reason = "future_state" if age < 0 else "stale_state"
                row_reasons.append(reason)
                diagnostics.append(
                    _diag(reason, blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue
            if state is None:
                row_reasons.append("invalid_state")
                diagnostics.append(
                    _diag("invalid_state", blocker_key=blocker_key, issue=row_issue, repository=row_repo, observation_id=row_obs)
                )
                continue

            valid_states.add(state)

        if row_reasons:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": expected_issue,
                "state": "unknown",
                "reason": sorted(set(row_reasons))[0],
            }
        elif len(valid_states) > 1:
            blocker_states[blocker_key] = "unknown"
            blocker_evidence[blocker_key] = {
                "issue": expected_issue,
                "state": "unknown",
                "reason": "contradictory_state",
            }
            diagnostics.append(
                _diag(
                    "contradictory_state",
                    blocker_key=blocker_key,
                    issue=expected_issue,
                    repository=expected_repo,
                    observation_id=expected_obs,
                )
            )
        else:
            bound_state = next(iter(valid_states))
            blocker_states[blocker_key] = bound_state
            blocker_evidence[blocker_key] = {
                "issue": expected_issue,
                "state": bound_state,
                "reason": None,
            }

    sorted_diagnostics = sorted(
        diagnostics,
        key=lambda entry: (
            entry["reason"],
            entry["blocker_key"] or "",
            entry["issue"] if entry["issue"] is not None else -1,
            entry["repository"] or "",
            entry["observation_id"] or "",
        ),
    )
    bounded_diagnostics = sorted_diagnostics[:max_diagnostics]

    graph_differences = {
        "hierarchy": {
            "missing": graph_report["hierarchy"]["missing"][:max_diagnostics],
            "unexpected": graph_report["hierarchy"]["unexpected"][:max_diagnostics],
        },
        "dependencies": {
            "missing": graph_report["dependencies"]["missing"][:max_diagnostics],
            "unexpected": graph_report["dependencies"]["unexpected"][:max_diagnostics],
        },
    }
    graph_differences_truncated = any(
        len(graph_report[section][bucket]) > max_diagnostics
        for section in ("hierarchy", "dependencies")
        for bucket in ("missing", "unexpected")
    )

    has_unknown_state = any(state == "unknown" for state in blocker_states.values())
    state_status = "unknown" if has_unknown_state else "bound"
    graph_status = graph_report["status"]
    usable = graph_status == "verified" and state_status == "bound"

    return {
        "dependent_key": dependent_key,
        "graph_status": graph_status,
        "graph_differences": graph_differences,
        "graph_differences_truncated": graph_differences_truncated,
        "graph_summary": graph_report["summary"],
        "state_status": state_status,
        "blocker_states": blocker_states,
        "blocker_evidence": blocker_evidence,
        "usable": usable,
        "acceptance": "unknown",
        "diagnostics": bounded_diagnostics,
        "diagnostic_count": len(sorted_diagnostics),
        "diagnostics_truncated": len(sorted_diagnostics) > max_diagnostics,
    }
