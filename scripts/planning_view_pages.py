#!/usr/bin/env python3
"""Collect normalized Project view pages offline and hand complete inventories to compare_views.

All I/O is injected via a local page reader callable. This module performs no
GitHub access, label writes, view repairs, or manifest changes.
"""

from __future__ import annotations

import copy
from typing import Any, Callable

from planning_view_drift import OBSERVABLE_FIELDS, _validate_setting, compare_views

DEFAULT_MAX_PAGES = 50
DEFAULT_MAX_VIEWS = 500


def _inventory(
    *,
    project_id: str,
    observation_id: str,
    complete: bool,
    reason: str | None,
    pages_read: int,
    views: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        'project_id': project_id,
        'observation_id': observation_id,
        'complete': complete,
        'reason': reason,
        'pages_read': pages_read,
        'view_count': len(views),
        'views': views,
    }


def _unverified_report(inventory: dict[str, Any]) -> dict[str, Any]:
    return {
        'status': 'unverified',
        'reason': inventory['reason'],
        'project_id': inventory['project_id'],
        'observation_id': inventory['observation_id'],
        'complete': False,
        'pages_read': inventory['pages_read'],
        'view_count': inventory['view_count'],
        'missing_views': [],
        'divergent_settings': [],
        'unobserved_fields': [],
        'ambiguous_names': [],
    }


def _validate_caller_args(
    reader: Any,
    project_id: Any,
    observation_id: Any,
    max_pages: Any,
    max_views: Any,
) -> None:
    if not callable(reader):
        raise ValueError('reader must be callable')
    if type(project_id) is not str or not project_id.strip():
        raise ValueError('project_id must be a nonempty string')
    if type(observation_id) is not str or not observation_id.strip():
        raise ValueError('observation_id must be a nonempty string')
    if type(max_pages) is not int or max_pages < 1:
        raise ValueError('max_pages must be a positive integer')
    if type(max_views) is not int or max_views < 1:
        raise ValueError('max_views must be a positive integer')


def _copy_normalized_view(raw_view: Any) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(raw_view, dict):
        return None, 'invalid_view'
    name = raw_view.get('name')
    if type(name) is not str or not name.strip():
        return None, 'invalid_view'
    for field in OBSERVABLE_FIELDS:
        if field in raw_view:
            try:
                _validate_setting(raw_view[field])
            except ValueError:
                return None, 'invalid_view_setting'
    # Preserve key order, list order, and explicit nulls without inventing defaults.
    return copy.deepcopy(raw_view), None


def collect_view_pages(
    reader: Callable[[str | None], Any],
    *,
    project_id: str,
    observation_id: str,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_views: int = DEFAULT_MAX_VIEWS,
) -> dict[str, Any]:
    """Read normalized Project view pages bound to one Project and observation.

    The reader receives ``None`` for the first page and the previous page's
    ``end_cursor`` for each subsequent page. Completeness is ``True`` only when
    every page passes binding, schema, cursor continuity, and limit checks and
    the final page reports ``has_next_page is False``.
    """
    _validate_caller_args(reader, project_id, observation_id, max_pages, max_views)

    views: list[dict[str, Any]] = []
    pages_read = 0
    request_cursor: str | None = None
    seen_cursors: set[str] = set()

    while True:
        if pages_read >= max_pages:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='page_limit_exceeded',
                pages_read=pages_read,
                views=views,
            )

        try:
            page = reader(request_cursor)
        except Exception:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='reader_error',
                pages_read=pages_read,
                views=views,
            )

        pages_read += 1

        if not isinstance(page, dict):
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='invalid_page',
                pages_read=pages_read,
                views=views,
            )

        if page.get('project_id') != project_id:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='project_mismatch',
                pages_read=pages_read,
                views=views,
            )

        if page.get('observation_id') != observation_id:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='observation_mismatch',
                pages_read=pages_read,
                views=views,
            )

        if 'start_cursor' in page and page['start_cursor'] != request_cursor:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='cursor_mismatch',
                pages_read=pages_read,
                views=views,
            )

        has_next_page = page.get('has_next_page')
        if type(has_next_page) is not bool:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='invalid_page_info',
                pages_read=pages_read,
                views=views,
            )

        end_cursor = page.get('end_cursor')
        if has_next_page:
            if type(end_cursor) is not str or not end_cursor.strip():
                return _inventory(
                    project_id=project_id,
                    observation_id=observation_id,
                    complete=False,
                    reason='invalid_page_info',
                    pages_read=pages_read,
                    views=views,
                )
            if end_cursor in seen_cursors:
                return _inventory(
                    project_id=project_id,
                    observation_id=observation_id,
                    complete=False,
                    reason='cursor_loop',
                    pages_read=pages_read,
                    views=views,
                )
        elif end_cursor is not None and type(end_cursor) is not str:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='invalid_page_info',
                pages_read=pages_read,
                views=views,
            )

        raw_views = page.get('views')
        if not isinstance(raw_views, list):
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='invalid_page',
                pages_read=pages_read,
                views=views,
            )

        if len(views) + len(raw_views) > max_views:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=False,
                reason='item_limit_exceeded',
                pages_read=pages_read,
                views=views,
            )

        page_views: list[dict[str, Any]] = []
        for raw_view in raw_views:
            copied_view, error = _copy_normalized_view(raw_view)
            if error is not None or copied_view is None:
                return _inventory(
                    project_id=project_id,
                    observation_id=observation_id,
                    complete=False,
                    reason=error or 'invalid_view',
                    pages_read=pages_read,
                    views=views,
                )
            page_views.append(copied_view)

        views.extend(page_views)

        if not has_next_page:
            return _inventory(
                project_id=project_id,
                observation_id=observation_id,
                complete=True,
                reason=None,
                pages_read=pages_read,
                views=views,
            )

        seen_cursors.add(end_cursor)
        request_cursor = end_cursor


def collect_and_compare_views(
    registry: dict[str, Any],
    reader: Callable[[str | None], Any],
    *,
    project_id: str,
    observation_id: str,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_views: int = DEFAULT_MAX_VIEWS,
) -> dict[str, Any]:
    """Collect view pages and call compare_views only when completeness is justified."""
    inventory = collect_view_pages(
        reader,
        project_id=project_id,
        observation_id=observation_id,
        max_pages=max_pages,
        max_views=max_views,
    )
    if inventory['complete'] is not True:
        return _unverified_report(inventory)

    result = compare_views(registry, inventory)
    return {
        **result,
        'project_id': inventory['project_id'],
        'observation_id': inventory['observation_id'],
        'complete': True,
        'reason': None,
        'pages_read': inventory['pages_read'],
        'view_count': inventory['view_count'],
    }
