"""Offline single-item planning mirror write and readback step.

This adapter composes the planner desired-state/diff functions with the pure
reconciler write-scope guard. All I/O is injected; it has no live API path.
"""
from __future__ import annotations

import copy
import math
import re
from dataclasses import dataclass
from typing import Any, Callable

from ctr_plan import HUMAN_STATUSES, compute_desired_state, desired_labels, desired_note, diff_item
from reconciler_write_scope import evaluate_write_scope

ALLOWED_FIELDS = frozenset({"Readiness", "Readiness Note", "Status"})
COMPUTED_STATUSES = frozenset({"Backlog", "Ready", "Needs triage"})
MAX_RECEIPT_TEXT = 160
MAX_RECEIPT_CHANGES = 32
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


@dataclass(frozen=True)
class MirrorReadbackPorts:
    """Injected one-operation writer and target-bound complete readback.

    ``readback(op)`` must return a mapping with ``complete: True`` and the
    independently observed identity of the affected target:

    - For ``kind == "labels"``: ``org``, ``repo``, and ``issue`` (positive
      int) matching ``op``, plus ``labels`` as a list of unique non-empty
      strings.
    - For ``kind == "field"``: ``project_id``, ``project_number`` (positive
      int), and ``project_item_id`` matching ``op``, plus ``fields`` mapping
      containing the written field name with its observed string value.

    Optional corroborating identity keys (``key``, ``org``, ``repo``,
    ``issue``, ``number``, ``project_id``, ``project_number``,
    ``project_item_id``, ``project_title``, or a nested ``target`` mapping)
    must agree with ``op`` when present. Responses with ``ambiguous: True``
    or multi-item envelopes (``items``, ``issues``, ``results``, ``matches``)
    are rejected without recording a receipt.
    """
    write: Callable[[dict[str, Any]], None]
    readback: Callable[[dict[str, Any]], dict[str, Any]]


_LABEL_REQUIRED_IDENTITY = ("org", "repo", "issue")
_FIELD_REQUIRED_IDENTITY = ("project_id", "project_number", "project_item_id")
_INT_IDENTITY_KEYS = frozenset({"issue", "number", "project_number"})
_OPTIONAL_IDENTITY_KEYS = (
    "key",
    "org",
    "repo",
    "issue",
    "number",
    "project_id",
    "project_number",
    "project_item_id",
    "project_title",
)
_AMBIGUOUS_ENVELOPE_KEYS = ("items", "issues", "results", "matches")


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_positive_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _is_valid_labels(value: Any) -> bool:
    if not isinstance(value, list):
        return False
    if any(not _is_nonempty_str(label) for label in value):
        return False
    return len(value) == len(set(value))


def _check_identity_mapping(op: dict[str, Any], mapping: dict[str, Any], required: tuple[str, ...]) -> str | None:
    for name in required:
        if name not in mapping or mapping.get(name) is None:
            return "readback_uncertain"
        observed = mapping.get(name)
        expected = op.get(name)
        if name in _INT_IDENTITY_KEYS:
            if not _is_positive_int(observed):
                return "readback_uncertain"
            if observed != expected:
                return "readback_target_mismatch"
        else:
            if not _is_nonempty_str(observed):
                return "readback_uncertain"
            if observed != expected:
                return "readback_target_mismatch"
    for name in _OPTIONAL_IDENTITY_KEYS:
        if name in required or name not in mapping or mapping.get(name) is None:
            continue
        expected_key = "issue" if name == "number" else name
        if expected_key not in op:
            continue
        observed = mapping.get(name)
        expected = op.get(expected_key)
        if name in _INT_IDENTITY_KEYS:
            if not _is_positive_int(observed):
                return "readback_uncertain"
            if observed != expected:
                return "readback_target_mismatch"
        else:
            if not _is_nonempty_str(observed):
                return "readback_uncertain"
            if observed != expected:
                return "readback_target_mismatch"
    return None


def _confirm_readback_target(op: dict[str, Any], after: Any) -> str | None:
    """Confirm that ``after`` unambiguously identifies the scoped operation target."""
    if not isinstance(after, dict) or after.get("complete") is not True:
        return "readback_uncertain"
    if after.get("ambiguous") is True:
        return "readback_uncertain"
    if any(key in after for key in _AMBIGUOUS_ENVELOPE_KEYS):
        return "readback_uncertain"
    required = _LABEL_REQUIRED_IDENTITY if op["kind"] == "labels" else _FIELD_REQUIRED_IDENTITY
    reason = _check_identity_mapping(op, after, required)
    if reason is not None:
        return reason
    if "target" in after:
        nested = after.get("target")
        if not isinstance(nested, dict):
            return "readback_uncertain"
        return _check_identity_mapping(op, nested, ())
    return None


def _bound(value: Any) -> Any:
    if isinstance(value, str):
        value = _CONTROL.sub(" ", value).strip()
        return value[:MAX_RECEIPT_TEXT]
    if isinstance(value, list):
        return sorted(_bound(v) for v in value if isinstance(v, str))[:32]
    return value if value is None or type(value) in (bool, int, float) else None


def _out(status: str, reason: str | None = None, receipt: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"status": status, "reason": reason, "receipt": receipt}


def _receipt_target(op: dict[str, Any]) -> dict[str, Any]:
    """Return the bounded identity of the issue or project item being changed."""
    names = ("key", "org", "repo", "issue", "project_id", "project_number", "project_item_id")
    target: dict[str, Any] = {}
    for name in names:
        value = op.get(name)
        if name in ("issue", "project_number") and type(value) is int and value >= 0:
            target[name] = value
        elif isinstance(value, str):
            target[name] = _bound(value)
    return target


def reconcile_dependent(
    manifest: dict[str, Any], item: dict[str, Any], blocker_states: dict[str, str],
    window: set[str], milestone_title_by_key: dict[str, str],
    observed_issue: dict[str, Any], project: dict[str, Any], project_item: dict[str, Any],
    trusted_project: dict[str, Any], ports: MirrorReadbackPorts,
    *, now: int | float, max_age_seconds: int | float,
) -> dict[str, Any]:
    """Reconcile readiness, its note, computed status and mirror labels for one item.

    Observations must be complete and bound. A refused scope, uncertain planner
    result, write exception, incomplete/ambiguous/mismatched readback, or
    readback identifying a different target stops the sequence without a receipt.
    """
    if not isinstance(item, dict) or not isinstance(observed_issue, dict) or not isinstance(project_item, dict):
        return _out("unresolved", "invalid_observation")
    if observed_issue.get("complete") is not True or observed_issue.get("project_complete") is not True:
        return _out("unresolved", "incomplete_observation")
    if type(now) not in (int, float) or not math.isfinite(now) or type(max_age_seconds) not in (int, float) or not math.isfinite(max_age_seconds) or max_age_seconds < 0:
        return _out("denied", "invalid_freshness_window")
    for stamp in (observed_issue.get("observed_at"), observed_issue.get("project_observed_at")):
        if type(stamp) not in (int, float) or not math.isfinite(stamp) or not 0 <= now - stamp <= max_age_seconds:
            return _out("unresolved", "stale_observation")
    if not isinstance(observed_issue.get("labels"), list) or not isinstance(project_item.get("fields"), dict):
        return _out("unresolved", "incomplete_observation")
    if observed_issue.get("org") != manifest.get("defaults", {}).get("org") or observed_issue.get("repo") != manifest.get("defaults", {}).get("repo"):
        return _out("denied", "wrong_target")
    if not isinstance(project, dict) or project.get("id") != trusted_project.get("node_id"):
        return _out("denied", "project_mismatch")
    desired = compute_desired_state(item, blocker_states, window, milestone_title_by_key)
    if desired.get("uncertain"):
        return _out("unresolved", "uncertain_desired_state")
    fields = project_item["fields"]
    note = desired_note(fields.get("Readiness Note", ""), desired["readiness"], desired["readiness_note"])
    desired["readiness_note"] = fields.get("Readiness Note", "") if note is None else note
    taxonomy = manifest.get("taxonomy", {})
    known_labels = {r.get("name") for r in taxonomy.get("labels", []) if isinstance(r, dict) and isinstance(r.get("name"), str)}
    live_status = fields.get("Status")
    if live_status not in COMPUTED_STATUSES and live_status not in HUMAN_STATUSES and live_status not in (None, ""):
        return _out("unresolved", "unrecognized_human_status")
    effective_status = live_status if live_status in HUMAN_STATUSES else desired["status"]
    desired["labels"] = desired_labels(item, effective_status, desired["priority"], known_labels)
    ops = diff_item(desired, live_labels=copy.deepcopy(observed_issue["labels"]), live_milestone_title=None, project=project, project_item=project_item)
    # Never infer permission to replace an unrecognized human status.
    if live_status not in COMPUTED_STATUSES and live_status not in (None, ""):
        ops = [op for op in ops if not (op.get("kind") == "field" and op.get("field") == "Status")]
    ops = [op for op in ops if op.get("kind") == "labels" or (op.get("kind") == "field" and op.get("field") in ALLOWED_FIELDS)]
    enriched = []
    for raw in ops:
        op = {"key": item.get("key"), "org": observed_issue.get("org"), "repo": observed_issue.get("repo"), "issue": observed_issue.get("number"), **raw}
        if raw.get("kind") == "field":
            op.update({"project_id": trusted_project.get("node_id"), "project_number": trusted_project.get("number"), "project_title": trusted_project.get("title"), "project_item_id": observed_issue.get("project_item_id")})
        decision = evaluate_write_scope(manifest, trusted_project, {item.get("key"): observed_issue}, op)
        if not decision.allowed or decision.operation is None:
            return _out("denied", decision.reason_code)
        enriched.append(decision.operation)
    if not enriched:
        values = {"labels": _bound(observed_issue["labels"]), "fields": {k: _bound(fields.get(k)) for k in sorted(ALLOWED_FIELDS)}}
        return _out("already_aligned", receipt={"key": _bound(item.get("key")), "result": values, "changes": [], "verified": True})
    changes = []
    for op in enriched:
        try:
            ports.write(copy.deepcopy(op))
        except Exception:
            return _out("unresolved", "write_acknowledgement_lost")
        try:
            after = ports.readback(copy.deepcopy(op))
        except Exception:
            return _out("unresolved", "readback_uncertain")
        target_error = _confirm_readback_target(op, after)
        if target_error is not None:
            return _out("unresolved", target_error)
        if op["kind"] == "labels":
            got = after.get("labels")
            expected = op["labels"]
            if not _is_valid_labels(got):
                return _out("unresolved", "readback_uncertain")
            if set(got) != set(expected):
                return _out("unresolved", "readback_mismatch")
            result_value: Any = sorted(got)
            field_name = "labels"
        else:
            field_name = op["field"]
            fields_after = after.get("fields")
            if not isinstance(fields_after, dict) or field_name not in fields_after:
                return _out("unresolved", "readback_uncertain")
            got = fields_after[field_name]
            expected = op["to"]
            if not isinstance(got, str):
                return _out("unresolved", "readback_uncertain")
            if got != expected:
                return _out("unresolved", "readback_mismatch")
            result_value = got
        changes.append({"field": field_name, "target": _receipt_target(op), "result": _bound(result_value)})
    return _out("verified", receipt={"key": _bound(item.get("key")), "field": field_name, "result": _bound(result_value), "changes": changes[:MAX_RECEIPT_CHANGES], "verified": True})
