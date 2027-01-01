#!/usr/bin/env python3
"""Collect normalized repository issue and blocked-by pages offline for compare_issue_graph.

All I/O is injected via local reader callables. This module performs no GitHub
API calls, label writes, comments, repairs, or manifest changes, and never
copies issue bodies or raw exception messages into diagnostics.
"""

from __future__ import annotations

import copy
from typing import Any, Callable

from reconciler_graph_drift import _is_nonempty_str, _is_positive_int, _parse_target, compare_issue_graph

DEFAULT_MAX_PAGES = 50
DEFAULT_MAX_ISSUES = 500
DEFAULT_MAX_BLOCKED_BY = 500


def _capture(
    *,
    repository: str,
    observation_id: str,
    complete: bool,
    reason: str | None,
    failure: dict[str, Any] | None,
    issue_pages_read: int,
    blocked_by_pages_read: int,
    issues: list[dict[str, Any]],
) -> dict[str, Any]:
    pages_read = issue_pages_read + blocked_by_pages_read
    return {
        "repository": repository,
        "observation_id": observation_id,
        "complete": complete,
        "page_info": {"has_next_page": not complete},
        "issues": issues,
        "reason": reason,
        "failure": failure,
        "pages_read": pages_read,
        "issue_pages_read": issue_pages_read,
        "blocked_by_pages_read": blocked_by_pages_read,
        "issue_count": len(issues),
    }


def _failure(scope: str, reason: str, issue: int | None = None) -> dict[str, Any]:
    return {"scope": scope, "reason": reason, "issue": issue}


def _validate_caller_args(
    issue_reader: Any,
    blocked_by_reader: Any,
    repository: Any,
    observation_id: Any,
    max_pages: Any,
    max_issues: Any,
    max_blocked_by: Any,
) -> None:
    if not callable(issue_reader):
        raise ValueError("issue_reader must be callable")
    if not callable(blocked_by_reader):
        raise ValueError("blocked_by_reader must be callable")
    if type(repository) is not str or not repository.strip():
        raise ValueError("repository must be a nonempty string")
    if type(observation_id) is not str or not observation_id.strip():
        raise ValueError("observation_id must be a nonempty string")
    if type(max_pages) is not int or max_pages < 1:
        raise ValueError("max_pages must be a positive integer")
    if type(max_issues) is not int or max_issues < 1:
        raise ValueError("max_issues must be a positive integer")
    if type(max_blocked_by) is not int or max_blocked_by < 1:
        raise ValueError("max_blocked_by must be a positive integer")


def _validate_page_envelope(
    page: Any,
    *,
    repository: str,
    observation_id: str,
    request_cursor: str | None,
    seen_cursors: set[str],
    expected_issue_number: int | None = None,
) -> tuple[bool | None, str | None, str | None]:
    if not isinstance(page, dict):
        return None, None, "invalid_page" if expected_issue_number is None else "invalid_blocked_by_page"

    if page.get("repository") != repository:
        return None, None, "repository_mismatch"

    if page.get("observation_id") != observation_id:
        return None, None, "observation_mismatch"

    if expected_issue_number is not None:
        observed_issue = page.get("issue_number")
        if type(observed_issue) is not int or observed_issue != expected_issue_number:
            return None, None, "issue_identity_mismatch"

    if "start_cursor" in page and page["start_cursor"] != request_cursor:
        return None, None, "cursor_mismatch"

    has_next_page = page.get("has_next_page")
    if type(has_next_page) is not bool:
        return None, None, "invalid_page_info"

    end_cursor = page.get("end_cursor")
    if has_next_page:
        if type(end_cursor) is not str or not end_cursor.strip():
            return None, None, "invalid_page_info"
        if end_cursor in seen_cursors:
            return None, None, "cursor_loop"
    elif end_cursor is not None and type(end_cursor) is not str:
        return None, None, "invalid_page_info"

    return has_next_page, end_cursor, None


def _copy_target(raw_target: Any) -> tuple[int | dict[str, Any] | None, str | None]:
    try:
        _parse_target(raw_target)
    except ValueError:
        return None, "invalid_blocked_by_target"
    return copy.deepcopy(raw_target), None


def _copy_issue_shell(
    raw_issue: Any,
    *,
    repository: str,
    observation_id: str,
) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(raw_issue, dict):
        return None, "invalid_issue"
    number = raw_issue.get("number")
    if not _is_positive_int(number):
        return None, "invalid_issue"
    if "repository" in raw_issue and raw_issue["repository"] != repository:
        return None, "repository_mismatch"
    if "observation_id" in raw_issue and raw_issue["observation_id"] != observation_id:
        return None, "observation_mismatch"

    shell: dict[str, Any] = {"number": number}

    if "body" in raw_issue:
        body = raw_issue["body"]
        if body is not None and type(body) is not str:
            return None, "invalid_issue"
        shell["body"] = body

    if "parent" in raw_issue:
        parent = raw_issue["parent"]
        if parent is not None:
            try:
                _parse_target(parent)
            except ValueError:
                return None, "invalid_parent"
        shell["parent"] = copy.deepcopy(parent)

    if "parent_complete" in raw_issue:
        if type(raw_issue["parent_complete"]) is not bool:
            return None, "invalid_issue"
        shell["parent_complete"] = raw_issue["parent_complete"]

    if "parent_page_info" in raw_issue:
        if not isinstance(raw_issue["parent_page_info"], dict):
            return None, "invalid_issue"
        shell["parent_page_info"] = copy.deepcopy(raw_issue["parent_page_info"])

    return shell, None


def collect_issue_graph_pages(
    issue_reader: Callable[[str | None], Any],
    blocked_by_reader: Callable[[int, str | None], Any],
    *,
    repository: str,
    observation_id: str,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_issues: int = DEFAULT_MAX_ISSUES,
    max_blocked_by: int = DEFAULT_MAX_BLOCKED_BY,
) -> dict[str, Any]:
    """Read normalized issue pages and each issue's blocked-by pages offline.

    Each collection tracks its own pagination cursors independently so separate
    issues may reuse identical cursor strings while a repeated cursor within the
    same collection stops collection with ``cursor_loop``. The total page count
    across issue pages and all nested blocked-by pages is bounded by
    ``max_pages``.
    """
    _validate_caller_args(
        issue_reader,
        blocked_by_reader,
        repository,
        observation_id,
        max_pages,
        max_issues,
        max_blocked_by,
    )

    issues: list[dict[str, Any]] = []
    issue_pages_read = 0
    blocked_by_pages_read = 0
    total_blocked_by = 0
    issue_cursor: str | None = None
    seen_issue_cursors: set[str] = set()

    def _stop(scope: str, reason: str, issue: int | None = None) -> dict[str, Any]:
        return _capture(
            repository=repository,
            observation_id=observation_id,
            complete=False,
            reason=reason,
            failure=_failure(scope, reason, issue),
            issue_pages_read=issue_pages_read,
            blocked_by_pages_read=blocked_by_pages_read,
            issues=issues,
        )

    while True:
        if issue_pages_read + blocked_by_pages_read >= max_pages:
            return _stop("issues", "page_limit_exceeded")

        try:
            page = issue_reader(issue_cursor)
        except Exception:
            return _stop("issues", "issue_reader_error")

        issue_pages_read += 1

        has_next_page, end_cursor, error = _validate_page_envelope(
            page,
            repository=repository,
            observation_id=observation_id,
            request_cursor=issue_cursor,
            seen_cursors=seen_issue_cursors,
        )
        if error is not None or has_next_page is None:
            return _stop("issues", error or "invalid_page")

        raw_issues = page.get("issues")
        if not isinstance(raw_issues, list):
            return _stop("issues", "invalid_page")

        if len(issues) + len(raw_issues) > max_issues:
            return _stop("issues", "issue_limit_exceeded")

        for raw_issue in raw_issues:
            shell, issue_error = _copy_issue_shell(
                raw_issue,
                repository=repository,
                observation_id=observation_id,
            )
            if issue_error is not None or shell is None:
                number = raw_issue.get("number") if isinstance(raw_issue, dict) and _is_positive_int(raw_issue.get("number")) else None
                return _stop("issues", issue_error or "invalid_issue", number)

            issue_number: int = shell["number"]
            blocked_by_targets: list[int | dict[str, Any]] = []
            blocked_cursor: str | None = None
            seen_blocked_cursors: set[str] = set()

            while True:
                if issue_pages_read + blocked_by_pages_read >= max_pages:
                    shell["blocked_by"] = blocked_by_targets
                    shell["blocked_by_complete"] = False
                    shell["blocked_by_page_info"] = {"has_next_page": True}
                    issues.append(shell)
                    return _stop("blocked_by", "page_limit_exceeded", issue_number)

                try:
                    blocked_page = blocked_by_reader(issue_number, blocked_cursor)
                except Exception:
                    shell["blocked_by"] = blocked_by_targets
                    shell["blocked_by_complete"] = False
                    shell["blocked_by_page_info"] = {"has_next_page": True}
                    issues.append(shell)
                    return _stop("blocked_by", "blocked_by_reader_error", issue_number)

                blocked_by_pages_read += 1

                b_has_next, b_end_cursor, b_error = _validate_page_envelope(
                    blocked_page,
                    repository=repository,
                    observation_id=observation_id,
                    request_cursor=blocked_cursor,
                    seen_cursors=seen_blocked_cursors,
                    expected_issue_number=issue_number,
                )
                if b_error is not None or b_has_next is None:
                    shell["blocked_by"] = blocked_by_targets
                    shell["blocked_by_complete"] = False
                    shell["blocked_by_page_info"] = {"has_next_page": True}
                    issues.append(shell)
                    return _stop("blocked_by", b_error or "invalid_blocked_by_page", issue_number)

                raw_blocked = blocked_page.get("blocked_by")
                if not isinstance(raw_blocked, list):
                    shell["blocked_by"] = blocked_by_targets
                    shell["blocked_by_complete"] = False
                    shell["blocked_by_page_info"] = {"has_next_page": True}
                    issues.append(shell)
                    return _stop("blocked_by", "invalid_blocked_by_page", issue_number)

                if total_blocked_by + len(raw_blocked) > max_blocked_by:
                    shell["blocked_by"] = blocked_by_targets
                    shell["blocked_by_complete"] = False
                    shell["blocked_by_page_info"] = {"has_next_page": True}
                    issues.append(shell)
                    return _stop("blocked_by", "blocked_by_limit_exceeded", issue_number)

                page_targets: list[int | dict[str, Any]] = []
                for raw_target in raw_blocked:
                    copied_target, target_error = _copy_target(raw_target)
                    if target_error is not None or copied_target is None:
                        shell["blocked_by"] = blocked_by_targets
                        shell["blocked_by_complete"] = False
                        shell["blocked_by_page_info"] = {"has_next_page": True}
                        issues.append(shell)
                        return _stop("blocked_by", target_error or "invalid_blocked_by_target", issue_number)
                    page_targets.append(copied_target)

                blocked_by_targets.extend(page_targets)
                total_blocked_by += len(page_targets)

                if not b_has_next:
                    shell["blocked_by"] = blocked_by_targets
                    shell["blocked_by_complete"] = True
                    shell["blocked_by_page_info"] = {"has_next_page": False}
                    issues.append(shell)
                    break

                assert _is_nonempty_str(b_end_cursor)
                seen_blocked_cursors.add(b_end_cursor)
                blocked_cursor = b_end_cursor

        if not has_next_page:
            return _capture(
                repository=repository,
                observation_id=observation_id,
                complete=True,
                reason=None,
                failure=None,
                issue_pages_read=issue_pages_read,
                blocked_by_pages_read=blocked_by_pages_read,
                issues=issues,
            )

        assert _is_nonempty_str(end_cursor)
        seen_issue_cursors.add(end_cursor)
        issue_cursor = end_cursor


def collect_and_compare_issue_graph(
    manifest: dict[str, Any],
    issue_reader: Callable[[str | None], Any],
    blocked_by_reader: Callable[[int, str | None], Any],
    *,
    repository: str,
    observation_id: str,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_issues: int = DEFAULT_MAX_ISSUES,
    max_blocked_by: int = DEFAULT_MAX_BLOCKED_BY,
) -> dict[str, Any]:
    """Assemble issue graph pages and delegate all drift decisions to compare_issue_graph."""
    capture = collect_issue_graph_pages(
        issue_reader,
        blocked_by_reader,
        repository=repository,
        observation_id=observation_id,
        max_pages=max_pages,
        max_issues=max_issues,
        max_blocked_by=max_blocked_by,
    )
    report = compare_issue_graph(manifest, capture)
    return {
        **report,
        "repository": capture["repository"],
        "observation_id": capture["observation_id"],
        "complete": capture["complete"],
        "reason": capture["reason"],
        "failure": capture["failure"],
        "pages_read": capture["pages_read"],
        "issue_pages_read": capture["issue_pages_read"],
        "blocked_by_pages_read": capture["blocked_by_pages_read"],
        "issue_count": capture["issue_count"],
    }
