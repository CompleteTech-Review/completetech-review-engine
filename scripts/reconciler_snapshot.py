"""Read a fresh, bounded decision snapshot for the planning reconciler.

Readers are injected so the contract can be exercised offline. This module never
writes, creates a network client, or treats webhook issue fields as current facts.
"""

from __future__ import annotations

import re
from typing import Any, Callable



CTR_KEY_MARKER = re.compile(r"<!--\s*ctr-key:\s*([^\s>]+)\s*-->")
PROJECT_QUERY = """
query($org: String!, $number: Int!, $cursor: String) {
  organization(login: $org) {
    projectV2(number: $number) {
      id number title
      fields(first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes { __typename ... on ProjectV2Field { id name }
          ... on ProjectV2SingleSelectField { id name options { id name } }
          ... on ProjectV2IterationField { id name } }
      }
      items(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id content { __typename ... on Issue { id number repository { id databaseId nameWithOwner } } }
          fieldValues(first: 20) {
            pageInfo { hasNextPage endCursor }
            nodes { __typename
              ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2Field { name } ... on ProjectV2SingleSelectField { name } ... on ProjectV2IterationField { name } } }
              ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2Field { name } ... on ProjectV2SingleSelectField { name } ... on ProjectV2IterationField { name } } }
            }
          }
        }
      }
    }
  }
}
"""


class SnapshotUnavailable(ValueError):
    pass


def _markers(body: Any) -> list[str]:
    if not isinstance(body, str):
        return []
    return list(dict.fromkeys(match.group(1) for match in CTR_KEY_MARKER.finditer(body)))


def _unavailable(reason: str) -> dict[str, Any]:
    return {"available": False, "reason": reason, "snapshot": None}


def _identity(webhook: dict, repository: dict) -> None:
    repo = webhook.get("repository") or {}
    owner = repo.get("owner") or {}
    if (
        repo.get("id") != repository.get("id")
        or owner.get("login") != repository.get("owner")
        or repo.get("name") != repository.get("name")
    ):
        raise SnapshotUnavailable("webhook repository identity does not match configured repository")
    issue = webhook.get("issue")
    if not isinstance(issue, dict) or not isinstance(issue.get("number"), int):
        raise SnapshotUnavailable("webhook does not identify an issue number")


def _rest_pages(reader: Callable, path: str) -> list:
    rows = []
    page = 1
    while True:
        batch = reader(path, {"per_page": 100, "page": page})
        if not isinstance(batch, list):
            raise SnapshotUnavailable("REST pagination returned a malformed page")
        if len(batch) > 100:
            raise SnapshotUnavailable("REST pagination returned more than 100 rows")
        rows.extend(batch)
        if len(batch) < 100:
            return rows
        page += 1
        if page > 1000:
            raise SnapshotUnavailable("REST pagination exceeded the safety bound")


def _normalize_issue(raw: Any, number: int, repository: dict) -> dict:
    if not isinstance(raw, dict) or raw.get("number") != number:
        raise SnapshotUnavailable("REST issue identity does not match requested issue")
    node_id = raw.get("node_id")
    if not isinstance(node_id, str) or not node_id.strip():
        raise SnapshotUnavailable("REST issue has no valid node identity")
    state = raw.get("state")
    if state not in {"open", "closed"}:
        raise SnapshotUnavailable("REST issue has no valid state")
    title = raw.get("title")
    if not isinstance(title, str) or not title.strip():
        raise SnapshotUnavailable("REST issue has no valid title")
    repo = raw.get("repository") or {}
    owner = repo.get("owner") or {}
    if repo.get("id") != repository.get("id") or owner.get("login") != repository.get("owner") or repo.get("name") != repository.get("name"):
        raise SnapshotUnavailable("REST issue belongs to a different repository")
    keys = _markers(raw.get("body"))
    if len(keys) > 1:
        raise SnapshotUnavailable("current issue body contains multiple ctr-key markers")
    milestone = raw.get("milestone")
    labels = raw.get("labels") or []
    if not isinstance(labels, list):
        raise SnapshotUnavailable("REST issue labels are malformed")
    return {
        "number": number, "node_id": node_id, "state": state,
        "title": title, "body": raw.get("body"),
        "labels": sorted(label["name"] for label in labels if isinstance(label, dict) and isinstance(label.get("name"), str)),
        "milestone": milestone.get("title") if isinstance(milestone, dict) else None,
        "key": keys[0] if keys else None,
    }


def _graphql_data(reader: Callable, query: str, variables: dict) -> dict:
    result = reader(query, variables)
    if not isinstance(result, dict):
        raise SnapshotUnavailable("GraphQL read returned a malformed response")
    if result.get("errors"):
        raise SnapshotUnavailable("GraphQL read failed")
    data = result.get("data", result)
    if not isinstance(data, dict):
        raise SnapshotUnavailable("GraphQL response has no data")
    return data


def _project(reader: Callable, config: dict, repository: dict, target_number: int, target_node_id: str) -> dict:
    cursor = None
    items = []
    fields = None
    board_identity = None
    for _ in range(1000):
        data = _graphql_data(reader, PROJECT_QUERY, {
            "org": repository["owner"], "number": config["number"], "cursor": cursor,
        })
        board = ((data.get("organization") or {}).get("projectV2"))
        if not isinstance(board, dict):
            raise SnapshotUnavailable("configured Project could not be read")
        identity = (board.get("id"), board.get("number"), board.get("title"))
        expected = (config.get("id"), config.get("number"), config.get("title"))
        if identity != expected:
            raise SnapshotUnavailable("GraphQL Project identity does not match configured Project")
        if board_identity is not None and identity != board_identity:
            raise SnapshotUnavailable("Project identity changed during pagination")
        board_identity = identity
        field_page = board.get("fields")
        if not isinstance(field_page, dict):
            raise SnapshotUnavailable("Project fields response is malformed")
        if fields is None:
            field_info = field_page.get("pageInfo")
            if not isinstance(field_info, dict) or not isinstance(field_info.get("hasNextPage"), bool):
                raise SnapshotUnavailable("Project field pagination metadata is malformed")
            if field_info["hasNextPage"]:
                raise SnapshotUnavailable("Project field pagination is incomplete")
            fields = {}
            for field in field_page.get("nodes") or []:
                if isinstance(field, dict) and field.get("name"):
                    if field["name"] in fields:
                        raise SnapshotUnavailable("Project has ambiguous duplicate field names")
                    fields[field["name"]] = {
                        "id": field.get("id"), "name": field["name"],
                        "type": "single_select" if field.get("__typename") == "ProjectV2SingleSelectField" else "text",
                        **({"options": field.get("options") or []} if field.get("__typename") == "ProjectV2SingleSelectField" else {}),
                    }
        page = board.get("items")
        if not isinstance(page, dict):
            raise SnapshotUnavailable("Project items response is malformed")
        for row in page.get("nodes") or []:
            if not isinstance(row, dict):
                raise SnapshotUnavailable("Project item page contains malformed item")
            items.append(row)
        info = page.get("pageInfo")
        if not isinstance(info, dict) or not isinstance(info.get("hasNextPage"), bool):
            raise SnapshotUnavailable("Project item pagination metadata is malformed")
        if not info["hasNextPage"]:
            break
        next_cursor = info.get("endCursor")
        if not isinstance(next_cursor, str) or not next_cursor or next_cursor == cursor:
            raise SnapshotUnavailable("Project item pagination has a missing or repeated cursor")
        cursor = next_cursor
    else:
        raise SnapshotUnavailable("Project pagination exceeded the safety bound")

    matches = []
    normalized_items = []
    for row in items:
        content = row.get("content") or {}
        if content.get("__typename") != "Issue":
            continue
        content_repo = content.get("repository")
        name_with_owner = f'{repository["owner"]}/{repository["name"]}'
        if (
            not isinstance(content_repo, dict)
            or content_repo.get("databaseId") != repository.get("id")
            or content_repo.get("nameWithOwner") != name_with_owner
        ):
            raise SnapshotUnavailable("Project contains an issue from a different repository")
        values = row.get("fieldValues")
        if not isinstance(values, dict):
            raise SnapshotUnavailable("Project field values response is malformed")
        value_info = values.get("pageInfo")
        if not isinstance(value_info, dict) or not isinstance(value_info.get("hasNextPage"), bool):
            raise SnapshotUnavailable("Project field value pagination metadata is malformed")
        if value_info["hasNextPage"]:
            raise SnapshotUnavailable("Project field value pagination is incomplete")
        mapped = {}
        for value in values.get("nodes") or []:
            field_name = ((value.get("field") or {}).get("name")) if isinstance(value, dict) else None
            if field_name:
                if value["__typename"] == "ProjectV2ItemFieldSingleSelectValue":
                    mapped[field_name] = value.get("name")
                elif value["__typename"] == "ProjectV2ItemFieldTextValue":
                    mapped[field_name] = value.get("text")
        normalized = {"id": row.get("id"), "number": content.get("number"), "fields": mapped}
        normalized_items.append(normalized)
        if content.get("number") == target_number:
            content_id = content.get("id")
            if not isinstance(content_id, str) or not content_id.strip():
                raise SnapshotUnavailable("Project item has no valid issue node identity")
            if content_id != target_node_id:
                raise SnapshotUnavailable("Project item issue identity does not match current REST issue")
            matches.append(normalized)
    if len(matches) != 1:
        raise SnapshotUnavailable("Project issue match is missing or ambiguous")
    return {"id": board_identity[0], "number": board_identity[1], "title": board_identity[2], "fields": fields, "items": normalized_items}


def read_snapshot(*, webhook: dict, rest_reader: Callable, graphql_reader: Callable,
                  repository: dict, project: dict) -> dict[str, Any]:
    """Return current issue, blockers, and Project facts, or explicit unavailability.

    ``rest_reader(path, params)`` returns a decoded GitHub REST response;
    ``graphql_reader(query, variables)`` returns a decoded GraphQL envelope or data.
    Each invocation performs fresh reads. ``webhook`` supplies only repo and issue
    identity; its issue contents are deliberately ignored.
    """
    try:
        _identity(webhook, repository)
        number = webhook["issue"]["number"]
        prefix = f'/repos/{repository["owner"]}/{repository["name"]}'
        raw = rest_reader(f"{prefix}/issues/{number}", {})
        issue = _normalize_issue(raw, number, repository)
        dependencies = _rest_pages(rest_reader, f"{prefix}/issues/{number}/dependencies/blocked_by")
        blocker_numbers = []
        for dep in dependencies:
            if not isinstance(dep, dict):
                raise SnapshotUnavailable("REST dependency response is malformed")
            dep_repo = dep.get("repository") or {}
            dep_owner = dep_repo.get("owner") or {}
            if (
                dep_repo.get("id") != repository.get("id")
                or dep_owner.get("login") != repository.get("owner")
                or dep_repo.get("name") != repository.get("name")
            ):
                raise SnapshotUnavailable("REST dependency belongs to a different repository")
            blocker = dep.get("number")
            if not isinstance(blocker, int) or blocker <= 0:
                raise SnapshotUnavailable("REST dependency response is malformed")
            blocker_numbers.append(blocker)
        if len(set(blocker_numbers)) != len(blocker_numbers):
            raise SnapshotUnavailable("REST dependency response contains duplicate blockers")
        blockers = []
        for blocker_number in blocker_numbers:
            blocker_raw = rest_reader(f"{prefix}/issues/{blocker_number}", {})
            blockers.append(_normalize_issue(blocker_raw, blocker_number, repository))
        board = _project(graphql_reader, project, repository, number, issue.get("node_id"))
        return {"available": True, "reason": None, "snapshot": {
            "issue": issue, "blockers": blockers, "project": board,
            # A closed issue is not evidence of acceptance.
            "acceptance": "unknown",
        }}
    except (SnapshotUnavailable, KeyError, TypeError, ValueError, OSError) as exc:
        return _unavailable(str(exc) or "authoritative read failed")
    except Exception:
        # Injected transports can fail with provider-specific exceptions.
        return _unavailable("authoritative read failed")
