"""Compose paginated local observations with the narrow view repair port."""

from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import Any, Callable

from planning_view_pages import DEFAULT_MAX_PAGES, DEFAULT_MAX_VIEWS, collect_view_pages
from reconciler_view_repair import (
    RepairAuthorization,
    ViewRepairPorts,
    _is_finite_number,
    _is_fresh,
    repair_view_setting,
)


def _denied(reason: str) -> dict[str, Any]:
    return {
        'status': 'denied',
        'applied': False,
        'reason': reason,
        'unresolved': [],
        'receipt': None,
    }


def _preflight(
    authorization: RepairAuthorization,
    *,
    pre_observation_id: Any,
    pre_observed_at: Any,
    readback_observation_id: Any,
    readback_observed_at: Any,
    now: Any,
    max_pages: Any,
    max_views: Any,
) -> dict[str, Any] | None:
    if (
        not isinstance(authorization, RepairAuthorization)
        or not _is_finite_number(authorization.max_age_seconds)
        or authorization.max_age_seconds < 0
        or not _is_finite_number(now)
    ):
        return _denied('invalid_authorization')

    if (
        type(max_pages) is not int
        or max_pages < 1
        or type(max_views) is not int
        or max_views < 1
    ):
        return _denied('invalid_pagination_bounds')

    if (
        type(pre_observation_id) is not str
        or not pre_observation_id.strip()
        or type(readback_observation_id) is not str
        or not readback_observation_id.strip()
    ):
        return _denied('invalid_observation_id')

    if pre_observation_id == readback_observation_id:
        return _denied('observation_id_reused')

    if not _is_finite_number(pre_observed_at) or not _is_finite_number(readback_observed_at):
        return _denied('invalid_observation_timestamp')

    if readback_observed_at < pre_observed_at:
        return _denied('readback_before_pre_observation')

    if not _is_fresh(pre_observed_at, now, authorization.max_age_seconds):
        return _denied('stale_inventory')

    if not _is_fresh(readback_observed_at, now, authorization.max_age_seconds):
        return _denied('readback_stale')

    return None


@dataclass(frozen=True)
class PagedViewRepairPorts:
    """Local page reader and authorized single-setting apply callback."""

    read_page: Callable[[str, str | None], Any]
    apply_setting: Callable[[str, str, str, Any, Any], None]


def repair_paged_view_setting(
    registry: dict[str, Any],
    project_id: str,
    authorization: RepairAuthorization,
    ports: PagedViewRepairPorts,
    *,
    pre_observation_id: str,
    pre_observed_at: int | float,
    readback_observation_id: str,
    readback_observed_at: int | float,
    now: int | float,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_views: int = DEFAULT_MAX_VIEWS,
) -> dict[str, Any]:
    """Collect bound page sets before and after a narrow repair.

    Observation identifiers and capture times are supplied by the caller as
    trusted metadata. Both identities and timestamps are validated against the
    collector and single-setting repair bounds before any read or write runs.
    They are attached verbatim to collected inventories; this adapter never
    derives a timestamp from the clock.
    """
    denial = _preflight(
        authorization,
        pre_observation_id=pre_observation_id,
        pre_observed_at=pre_observed_at,
        readback_observation_id=readback_observation_id,
        readback_observed_at=readback_observed_at,
        now=now,
        max_pages=max_pages,
        max_views=max_views,
    )
    if denial is not None:
        return denial

    reads = 0
    snapshots: list[dict[str, Any]] = []

    def read_inventory() -> dict[str, Any]:
        nonlocal reads
        index = reads
        reads += 1
        observation_id, observed_at = (
            (pre_observation_id, pre_observed_at)
            if index == 0
            else (readback_observation_id, readback_observed_at)
        )
        inventory = collect_view_pages(
            lambda cursor: ports.read_page(observation_id, cursor),
            project_id=project_id,
            observation_id=observation_id,
            max_pages=max_pages,
            max_views=max_views,
        )
        inventory['observed_at'] = observed_at
        snapshots.append(copy.deepcopy(inventory))
        return inventory

    return repair_view_setting(
        registry,
        project_id,
        authorization,
        ViewRepairPorts(read_inventory=read_inventory, apply_setting=ports.apply_setting),
        now=now,
    )
