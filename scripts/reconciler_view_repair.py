"""Offline narrow, authorized view setting repair with read-back verification.

Reuses ``compare_views`` from ``planning_view_drift`` to isolate a single
explicitly authorized divergent view setting in a complete captured inventory,
applies only that setting through injected local ports, and confirms both the
repaired setting and preservation of all other views and unmanaged settings
before emitting a verified receipt.

No GitHub calls, view creation, authority grants or registry mutations exist
in this module.
"""

from __future__ import annotations

import copy
import json
import math
from dataclasses import dataclass
from typing import Any, Callable

from planning_view_drift import MAX_SETTING_DEPTH, OBSERVABLE_FIELDS, compare_views


@dataclass(frozen=True)
class RepairAuthorization:
    """Explicit authorization for repairing one divergent setting on one view."""

    authorization_id: str
    authorized_by: str
    project_id: str
    view_name: str
    field: str
    expected_value: Any
    prior_observed_value: Any
    observed_at: int | float
    max_age_seconds: int | float


@dataclass(frozen=True)
class ViewRepairPorts:
    """Injected local I/O ports for capturing and updating a single view setting."""

    read_inventory: Callable[[], dict[str, Any]]
    apply_setting: Callable[[str, str, str, Any, Any], None]
    supported_fields: frozenset[str] = frozenset(OBSERVABLE_FIELDS)


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_finite_number(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, allow_nan=False)


def _is_fresh(observed_at: Any, now: int | float, max_age_seconds: int | float) -> bool:
    if not _is_finite_number(observed_at):
        return False
    age = now - observed_at
    return 0 <= age <= max_age_seconds


def _result(
    status: str,
    *,
    applied: bool = False,
    reason: str | None = None,
    unresolved: list[dict[str, Any]] | None = None,
    receipt: dict[str, Any] | None = None,
    drift_report: dict[str, Any] | None = None,
    post_drift_report: dict[str, Any] | None = None,
    error: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        'status': status,
        'applied': applied,
        'reason': reason,
        'unresolved': [] if unresolved is None else unresolved,
        'receipt': receipt,
    }
    if drift_report is not None:
        out['drift_report'] = drift_report
    if post_drift_report is not None:
        out['post_drift_report'] = post_drift_report
    if error is not None:
        out['error'] = error
    return out


def _expected_post_views_snapshot(
    pre_views: list[dict[str, Any]],
    view_name: str,
    field: str,
    new_value: Any,
) -> list[str]:
    expected: list[str] = []
    updated = False
    for view in pre_views:
        candidate = copy.deepcopy(view)
        if view.get('name') == view_name and not updated:
            candidate[field] = copy.deepcopy(new_value)
            updated = True
        expected.append(_canonical(candidate))
    expected.sort()
    return expected


def _views_snapshot(views: list[dict[str, Any]]) -> list[str]:
    return sorted(_canonical(view) for view in views)


def _snapshot_json_value(value: Any, active: set[int] | None = None) -> Any:
    """Validate and copy a value conforming to the planning_view_drift JSON model."""
    if value is None or type(value) in (str, bool, int):
        return value
    if type(value) is float and math.isfinite(value):
        return value
    if type(value) in (list, dict):
        active = set() if active is None else active
        if id(value) in active:
            raise ValueError('cyclic view setting')
        if len(active) >= MAX_SETTING_DEPTH:
            raise ValueError('view setting is too deeply nested')
        active.add(id(value))
        try:
            if type(value) is dict:
                result: dict[str, Any] = {}
                for key, item in value.items():
                    if type(key) is not str:
                        raise ValueError('view setting keys must be strings')
                    result[key] = _snapshot_json_value(item, active)
                return result
            return [_snapshot_json_value(item, active) for item in value]
        finally:
            active.remove(id(value))
    raise ValueError('view setting must be a JSON value')


def _snapshot_registry(registry: Any) -> dict[str, Any]:
    """Capture supported observable JSON values from a registry once."""
    if not isinstance(registry, dict) or not isinstance(registry.get('views'), list):
        raise ValueError('registry must contain a views list')
    views: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for view in registry['views']:
        if not isinstance(view, dict):
            raise ValueError('registry views must have nonempty string names')
        name = view.get('name')
        if not isinstance(name, str) or not name.strip():
            raise ValueError('registry views must have nonempty string names')
        if name in seen_names:
            raise ValueError('registry contains duplicate view names')
        seen_names.add(name)
        entry: dict[str, Any] = {'name': name}
        for observable in OBSERVABLE_FIELDS:
            if observable in view:
                entry[observable] = _snapshot_json_value(view[observable])
        views.append(entry)
    return {'views': views}


def _find_registry_view(registry: dict[str, Any], view_name: str) -> dict[str, Any] | None:
    views = registry.get('views')
    if not isinstance(views, list):
        raise ValueError('registry must contain a views list')
    matches = [v for v in views if isinstance(v, dict) and v.get('name') == view_name]
    if len(matches) > 1:
        raise ValueError('registry contains duplicate view names')
    return matches[0] if matches else None


def repair_view_setting(
    registry: dict[str, Any],
    project_id: str,
    authorization: RepairAuthorization,
    ports: ViewRepairPorts,
    *,
    now: int | float,
) -> dict[str, Any]:
    """Repair one authorized divergent view setting and confirm via read-back.

    Returns a structured outcome dict with ``status`` in:
    - ``verified``: write applied, read-back matched, and unrelated state preserved.
    - ``already_aligned``: setting already matches the registry; no write performed.
    - ``denied``: authorization, scope, freshness or precondition rejected; no write.
    - ``unresolved``: incomplete/ambiguous/missing/unobserved/unsupported; no write.
    - ``failed_apply``: apply port raised an error; no receipt emitted.
    - ``failed_confirmation``: read-back failed or detected unexpected state; no receipt.
    """
    if not _is_nonempty_str(project_id):
        return _result('denied', reason='invalid_project_id')

    if (
        not isinstance(authorization, RepairAuthorization)
        or not _is_nonempty_str(authorization.authorization_id)
        or not _is_nonempty_str(authorization.authorized_by)
        or not _is_nonempty_str(authorization.project_id)
        or not _is_nonempty_str(authorization.view_name)
        or not _is_nonempty_str(authorization.field)
        or not _is_finite_number(authorization.max_age_seconds)
        or authorization.max_age_seconds < 0
        or not _is_finite_number(now)
    ):
        return _result('denied', reason='invalid_authorization')

    if authorization.project_id != project_id:
        return _result('denied', reason='project_mismatch')

    authorization_id = authorization.authorization_id
    authorized_by = authorization.authorized_by
    view_name = authorization.view_name
    field = authorization.field
    auth_observed_at = authorization.observed_at
    max_age_seconds = authorization.max_age_seconds

    if field not in OBSERVABLE_FIELDS or field not in ports.supported_fields:
        return _result(
            'unresolved',
            reason='unsupported_field',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'unsupported_field'}],
        )

    try:
        registry_snapshot = _snapshot_registry(registry)
    except (TypeError, ValueError) as exc:
        return _result('denied', reason='invalid_registry', error=str(exc))

    try:
        registry_view = _find_registry_view(registry_snapshot, view_name)
    except ValueError as exc:
        return _result('denied', reason='invalid_registry', error=str(exc))

    if registry_view is None:
        return _result('denied', reason='unknown_view')

    if field not in registry_view:
        return _result(
            'unresolved',
            reason='undeclared_field',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'undeclared_field'}],
        )

    registry_value = registry_view[field]
    try:
        registry_canonical = _canonical(registry_value)
        expected_value = _snapshot_json_value(authorization.expected_value)
        prior_observed_value = _snapshot_json_value(authorization.prior_observed_value)
        expected_canonical = _canonical(expected_value)
        prior_canonical = _canonical(prior_observed_value)
    except (TypeError, ValueError) as exc:
        return _result('denied', reason='invalid_value', error=str(exc))

    if expected_canonical != registry_canonical:
        return _result('denied', reason='registry_value_mismatch')

    if prior_canonical == registry_canonical:
        return _result('denied', reason='no_divergence_authorized')

    if not _is_fresh(auth_observed_at, now, max_age_seconds):
        return _result('denied', reason='stale_prior_observation')

    try:
        pre_inventory = copy.deepcopy(ports.read_inventory())
    except Exception as exc:  # noqa: BLE001 - port failure must fail closed
        return _result('unresolved', reason='read_error', error=str(exc))

    if not isinstance(pre_inventory, dict):
        return _result('denied', reason='invalid_inventory')

    if pre_inventory.get('project_id') != project_id:
        return _result('denied', reason='project_mismatch')

    if pre_inventory.get('complete') is not True:
        return _result(
            'unresolved',
            reason='incomplete_inventory',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'incomplete_inventory'}],
        )

    pre_observed_at = pre_inventory.get('observed_at')
    if not _is_fresh(pre_observed_at, now, max_age_seconds):
        return _result('denied', reason='stale_inventory')

    try:
        drift_report = compare_views(registry_snapshot, pre_inventory)
    except ValueError as exc:
        return _result('denied', reason='invalid_inventory', error=str(exc))

    if view_name in drift_report['ambiguous_names']:
        return _result(
            'unresolved',
            reason='ambiguous_view',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'ambiguous_view'}],
            drift_report=drift_report,
        )

    if view_name in drift_report['missing_views']:
        return _result(
            'unresolved',
            reason='missing_view',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'missing_view'}],
            drift_report=drift_report,
        )

    pre_matches = [v for v in pre_inventory['views'] if v.get('name') == view_name]
    if len(pre_matches) == 0:
        return _result(
            'unresolved',
            reason='missing_view',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'missing_view'}],
            drift_report=drift_report,
        )
    if len(pre_matches) > 1:
        return _result(
            'unresolved',
            reason='ambiguous_view',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'ambiguous_view'}],
            drift_report=drift_report,
        )

    unobserved_target = {'view': view_name, 'field': field}
    if unobserved_target in drift_report['unobserved_fields']:
        return _result(
            'unresolved',
            reason='unobserved_field',
            unresolved=[{'view': view_name, 'field': field, 'reason': 'unobserved_field'}],
            drift_report=drift_report,
        )

    divergent_entry = next(
        (
            entry
            for entry in drift_report['divergent_settings']
            if entry['view'] == view_name and entry['field'] == field
        ),
        None,
    )
    if divergent_entry is None:
        return _result(
            'already_aligned',
            applied=False,
            reason='already_matches_registry',
            drift_report=drift_report,
        )

    if _canonical(divergent_entry['expected']) != registry_canonical:
        return _result('denied', reason='registry_value_mismatch', drift_report=drift_report)

    if _canonical(divergent_entry['observed']) != prior_canonical:
        return _result('denied', reason='drift_since_authorization', drift_report=drift_report)

    previous_value = copy.deepcopy(divergent_entry['observed'])
    new_value = copy.deepcopy(registry_value)

    try:
        ports.apply_setting(
            project_id,
            view_name,
            field,
            copy.deepcopy(previous_value),
            copy.deepcopy(new_value),
        )
    except Exception as exc:  # noqa: BLE001 - port failure must emit no receipt
        return _result(
            'failed_apply',
            applied=False,
            reason='apply_error',
            drift_report=drift_report,
            error=str(exc),
        )

    try:
        post_inventory = copy.deepcopy(ports.read_inventory())
    except Exception as exc:  # noqa: BLE001 - read-back failure must emit no receipt
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_error',
            drift_report=drift_report,
            error=str(exc),
        )

    if not isinstance(post_inventory, dict):
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_invalid',
            drift_report=drift_report,
        )

    if post_inventory.get('project_id') != project_id:
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_project_mismatch',
            drift_report=drift_report,
        )

    if post_inventory.get('complete') is not True:
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_incomplete',
            drift_report=drift_report,
        )

    post_observed_at = post_inventory.get('observed_at')
    if not _is_finite_number(post_observed_at) or post_observed_at < pre_observed_at:
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_stale',
            drift_report=drift_report,
        )

    if not _is_fresh(post_observed_at, now, max_age_seconds):
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_stale',
            drift_report=drift_report,
        )

    try:
        post_report = compare_views(registry_snapshot, post_inventory)
    except ValueError as exc:
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_invalid',
            drift_report=drift_report,
            error=str(exc),
        )

    if (
        view_name in post_report['ambiguous_names']
        or view_name in post_report['missing_views']
        or unobserved_target in post_report['unobserved_fields']
    ):
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_unverified',
            drift_report=drift_report,
            post_drift_report=post_report,
        )

    post_divergent = next(
        (
            entry
            for entry in post_report['divergent_settings']
            if entry['view'] == view_name and entry['field'] == field
        ),
        None,
    )
    if post_divergent is not None:
        return _result(
            'failed_confirmation',
            applied=True,
            reason='readback_mismatch',
            drift_report=drift_report,
            post_drift_report=post_report,
        )

    expected_snapshot = _expected_post_views_snapshot(
        pre_inventory['views'], view_name, field, new_value
    )
    actual_snapshot = _views_snapshot(post_inventory['views'])
    if actual_snapshot != expected_snapshot:
        return _result(
            'failed_confirmation',
            applied=True,
            reason='unexpected_mutation',
            drift_report=drift_report,
            post_drift_report=post_report,
        )

    receipt = {
        'status': 'verified',
        'project_id': project_id,
        'view_name': view_name,
        'field': field,
        'previous_value': copy.deepcopy(previous_value),
        'new_value': copy.deepcopy(new_value),
        'authorization_id': authorization_id,
        'authorized_by': authorized_by,
        'pre_observed_at': pre_observed_at,
        'post_observed_at': post_observed_at,
        'verified_at': now,
        'preserved_other_views': True,
        'preserved_unmanaged_settings': True,
    }
    return _result(
        'verified',
        applied=True,
        receipt=receipt,
        drift_report=drift_report,
        post_drift_report=post_report,
    )
