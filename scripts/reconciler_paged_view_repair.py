"""Compose paginated local observations with the narrow view repair port."""

from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import Any, Callable

from planning_view_pages import collect_view_pages
from reconciler_view_repair import RepairAuthorization, ViewRepairPorts, repair_view_setting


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
    max_pages: int = 50,
    max_views: int = 500,
) -> dict[str, Any]:
    """Collect bound page sets before and after a narrow repair.

    Observation identifiers and capture times are supplied by the caller as
    trusted metadata. They are attached verbatim to collected inventories;
    this adapter never derives a timestamp from the clock.
    """
    if pre_observation_id == readback_observation_id:
        return {
            'status': 'denied', 'applied': False, 'reason': 'observation_id_reused',
            'unresolved': [], 'receipt': None,
        }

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
