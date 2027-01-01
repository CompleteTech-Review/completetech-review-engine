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
_BINDING_FIELDS = ("org", "repo", "number", "project_item_id", "node_id")
MAX_RECEIPT_TEXT = 160
MAX_RECEIPT_CHANGES = 32
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


@dataclass(frozen=True)
class MirrorReadbackPorts:
    """Injected one-operation writer and complete affected-value readback."""
    write: Callable[[dict[str, Any]], None]
    readback: Callable[[dict[str, Any]], dict[str, Any]]


def _bound(value: Any) -> Any:
    if isinstance(value, str):
        value = _CONTROL.sub(" ", value).strip()
        return value[:MAX_RECEIPT_TEXT]
    if isinstance(value, list):
        return sorted(_bound(v) for v in value if isinstance(v, str))[:32]
    return value if value is None or type(value) in (bool, int, float) else None


def _out(
    status: str,
    reason: str | None = None,
    receipt: dict[str, Any] | None = None,
    audit: dict[str, Any] | None = None,
) -> dict[str, Any]:
    result: dict[str, Any] = {"status": status, "reason": reason, "receipt": receipt}
    if audit is not None:
        result["audit"] = audit
    return result


def _denial_audit(
    reason_code: str,
    reason: str,
    item: dict[str, Any],
    observed_issue: dict[str, Any],
    trusted_project: dict[str, Any],
) -> dict[str, Any]:
    """Return bounded denial audit data matching ScopeDecision.to_audit_record()."""
    issue_number = observed_issue.get("number")
    project_number = trusted_project.get("number") if isinstance(trusted_project, dict) else None
    return {
        "allowed": False,
        "reason_code": _bound(reason_code),
        "reason": _bound(reason),
        "affected": {
            "key": _bound(item.get("key")),
            "org": _bound(observed_issue.get("org")),
            "repo": _bound(observed_issue.get("repo")),
            "issue": issue_number if type(issue_number) is int and issue_number >= 0 else None,
            "project_id": _bound(trusted_project.get("node_id")) if isinstance(trusted_project, dict) else None,
            "project_number": project_number if type(project_number) is int and project_number >= 0 else None,
            "project_item_id": _bound(observed_issue.get("project_item_id")),
            "kind": None,
            "field": None,
        },
    }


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
    observed_issues: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Reconcile readiness, its note, computed status and mirror labels for one item.

    Observations must be complete and bound. When ``observed_issues`` is supplied,
    the caller is responsible for providing a complete issue binding inventory; the
    adapter snapshots it, verifies the selected observation matches its entry, and
    passes the full captured mapping to ``evaluate_write_scope`` for every proposed
    operation. A refused scope, uncertain planner result, write exception or
    incomplete/mismatched readback stops the sequence.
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
    if observed_issues is None:
        scope_issues: dict[str, dict[str, Any]] = {item.get("key"): observed_issue}
    else:
        if not isinstance(observed_issues, dict):
            return _out(
                "denied",
                "invalid_binding_inventory",
                audit=_denial_audit(
                    "invalid_binding_inventory",
                    "observed issue binding inventory must be a mapping",
                    item,
                    observed_issue,
                    trusted_project,
                ),
            )
        scope_issues = copy.deepcopy(observed_issues)
        selected_key = item.get("key")
        entry = scope_issues.get(selected_key) if isinstance(selected_key, str) else None
        if not isinstance(entry, dict):
            return _out(
                "denied",
                "unbound_issue",
                audit=_denial_audit(
                    "unbound_issue",
                    "selected manifest key is missing from the observed issue binding inventory",
                    item,
                    observed_issue,
                    trusted_project,
                ),
            )
        for binding_field in _BINDING_FIELDS:
            obs_val = observed_issue.get(binding_field)
            inv_val = entry.get(binding_field)
            if type(obs_val) is not type(inv_val) or obs_val != inv_val:
                return _out(
                    "denied",
                    "binding_inventory_mismatch",
                    audit=_denial_audit(
                        "binding_inventory_mismatch",
                        f"selected observation {binding_field} does not match binding inventory entry",
                        item,
                        observed_issue,
                        trusted_project,
                    ),
                )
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
        decision = evaluate_write_scope(manifest, trusted_project, scope_issues, op)
        if not decision.allowed or decision.operation is None:
            return _out("denied", decision.reason_code, audit=decision.to_audit_record())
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
        if not isinstance(after, dict) or after.get("complete") is not True:
            return _out("unresolved", "readback_uncertain")
        if op["kind"] == "labels":
            got = after.get("labels")
            expected = op["labels"]
            if not isinstance(got, list) or set(got) != set(expected):
                return _out("unresolved", "readback_mismatch")
            result_value: Any = sorted(got)
            field_name = "labels"
        else:
            field_name = op["field"]
            got = after.get("fields", {}).get(field_name) if isinstance(after.get("fields"), dict) else object()
            expected = op["to"]
            if got != expected:
                return _out("unresolved", "readback_mismatch")
            result_value = got
        changes.append({"field": field_name, "target": _receipt_target(op), "result": _bound(result_value)})
    return _out("verified", receipt={"key": _bound(item.get("key")), "field": field_name, "result": _bound(result_value), "changes": changes[:MAX_RECEIPT_CHANGES], "verified": True})
