"""Pure write-scope guard for planning reconciler proposed operations.

Validates proposed operations produced in the ``ctr_plan.py`` diff vocabulary
against:

- the approved manifest's ``defaults`` (org, repo, project_title), ``items``
  and ``taxonomy``,
- an explicit trusted ProjectsV2 identity (org, number, node_id, title), and
- an observed ``ctr-key`` -> issue binding map.

The guard is deliberately offline and pure: it performs no network calls, reads
no environment variables or credentials, touches no files, and does not mutate
caller inputs. It is separate from the live sync CLI.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass
from typing import Any

from ctr_plan import FIELD_TO_DESIRED, MIRROR_PREFIXES

ALLOWED_OPERATION_KINDS = frozenset({"labels", "milestone", "add-to-project", "field"})
ALLOWED_PROJECT_FIELDS = frozenset(FIELD_TO_DESIRED.keys())

STATE_OR_ACCEPTANCE_KINDS = frozenset(
    {
        "state",
        "issue-state",
        "issue_state",
        "close",
        "reopen",
        "acceptance",
        "accept",
        "approve",
        "approval",
    }
)
STATE_OR_ACCEPTANCE_KEYS = frozenset(
    {
        "state",
        "issue_state",
        "close",
        "reopen",
        "acceptance",
        "accepted",
        "approve",
        "approved",
        "approval",
        "claim_status",
        "verified",
    }
)
STATE_OR_ACCEPTANCE_FIELDS = frozenset(
    {
        "state",
        "issue state",
        "acceptance",
        "accepted",
        "approval",
        "approved",
        "claim status",
        "verified",
    }
)

BASE_OP_KEYS = frozenset({"key", "org", "repo", "issue", "kind"})
ALLOWED_OP_KEYS: dict[str, frozenset[str]] = {
    "labels": BASE_OP_KEYS | {"add", "remove", "labels"},
    "milestone": BASE_OP_KEYS | {"from", "to"},
    "add-to-project": BASE_OP_KEYS
    | {"project_id", "project_number", "project_title", "issue_node_id"},
    "field": BASE_OP_KEYS
    | {
        "project_id",
        "project_number",
        "project_title",
        "project_item_id",
        "field",
        "from",
        "to",
    },
}

MAX_REASON_LENGTH = 200
MAX_AUDIT_ID_LENGTH = 160
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_positive_int(value: Any) -> bool:
    return type(value) is int and value > 0


def _bound_text(value: Any, limit: int = MAX_REASON_LENGTH) -> str | None:
    """Return a single-line, control-free, length-bounded string for audit."""
    if value is None:
        return None
    if type(value) is int:
        return str(value)
    if isinstance(value, bool):
        return "true" if value else "false"
    text = str(value)
    cleaned = _CONTROL_CHARS_RE.sub(" ", text).strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: max(0, limit - 3)] + "..."


def _affected_identity(operation: Any) -> dict[str, Any]:
    """Extract bounded affected identity fields suitable for audit logs."""
    op = operation if isinstance(operation, dict) else {}

    def _id_or_int(name: str) -> Any:
        val = op.get(name)
        if type(val) is int and val >= 0:
            return val
        return _bound_text(val, MAX_AUDIT_ID_LENGTH)

    return {
        "key": _bound_text(op.get("key"), MAX_AUDIT_ID_LENGTH),
        "org": _bound_text(op.get("org"), MAX_AUDIT_ID_LENGTH),
        "repo": _bound_text(op.get("repo"), MAX_AUDIT_ID_LENGTH),
        "issue": _id_or_int("issue"),
        "project_id": _bound_text(op.get("project_id"), MAX_AUDIT_ID_LENGTH),
        "project_number": _id_or_int("project_number"),
        "project_item_id": _bound_text(op.get("project_item_id"), MAX_AUDIT_ID_LENGTH),
        "kind": _bound_text(op.get("kind"), MAX_AUDIT_ID_LENGTH),
        "field": _bound_text(op.get("field"), MAX_AUDIT_ID_LENGTH),
    }


@dataclass(frozen=True)
class TrustedProjectIdentity:
    """Explicitly configured, trusted unified ProjectsV2 identity."""

    org: str
    number: int
    node_id: str
    title: str


@dataclass(frozen=True)
class ScopeDecision:
    """Outcome of evaluating one proposed reconciler write operation."""

    allowed: bool
    reason_code: str
    reason: str
    affected: dict[str, Any]
    operation: dict[str, Any] | None = None

    def to_audit_record(self) -> dict[str, Any]:
        """Return a bounded, JSON-serializable audit record for this decision."""
        return {
            "allowed": self.allowed,
            "reason_code": self.reason_code,
            "reason": self.reason,
            "affected": dict(self.affected),
        }


def _refuse(reason_code: str, message: str, operation: Any) -> ScopeDecision:
    return ScopeDecision(
        allowed=False,
        reason_code=_bound_text(reason_code, 64) or "refused",
        reason=_bound_text(message, MAX_REASON_LENGTH) or "operation refused",
        affected=_affected_identity(operation),
        operation=None,
    )


def _normalize_trusted_project(
    trusted_project: TrustedProjectIdentity | dict[str, Any],
) -> TrustedProjectIdentity | None:
    if isinstance(trusted_project, TrustedProjectIdentity):
        candidate = trusted_project
    elif isinstance(trusted_project, dict):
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
            return None
        candidate = TrustedProjectIdentity(
            org=org, number=number, node_id=node_id, title=title
        )
    else:
        return None

    if (
        not _is_nonempty_str(candidate.org)
        or not _is_positive_int(candidate.number)
        or not _is_nonempty_str(candidate.node_id)
        or not _is_nonempty_str(candidate.title)
    ):
        return None
    return candidate


def _extract_manifest_context(manifest: Any) -> tuple[dict[str, Any] | None, str | None, str | None]:
    """Extract defaults, item keys and taxonomy allowlists from manifest."""
    if not isinstance(manifest, dict):
        return None, "invalid_manifest", "manifest must be a mapping"

    defaults = manifest.get("defaults")
    if not isinstance(defaults, dict):
        return None, "invalid_manifest", "manifest defaults must be a mapping"

    org = defaults.get("org")
    repo = defaults.get("repo")
    project_title = defaults.get("project_title")
    if (
        not _is_nonempty_str(org)
        or not _is_nonempty_str(repo)
        or not _is_nonempty_str(project_title)
    ):
        return (
            None,
            "invalid_manifest",
            "manifest defaults must define non-empty org, repo and project_title",
        )

    raw_items = manifest.get("items")
    if not isinstance(raw_items, list):
        return None, "invalid_manifest", "manifest items must be a list"
    item_keys: set[str] = set()
    for entry in raw_items:
        if not isinstance(entry, dict) or not _is_nonempty_str(entry.get("key")):
            return None, "invalid_manifest", "manifest items must contain mapping entries with key"
        key = entry["key"]
        if key in item_keys:
            return None, "duplicate_manifest_key", f"duplicate manifest item key: {key}"
        item_keys.add(key)

    taxonomy = manifest.get("taxonomy")
    if not isinstance(taxonomy, dict):
        return None, "invalid_manifest", "manifest taxonomy must be a mapping"

    known_labels = {
        row["name"]
        for row in taxonomy.get("labels") or []
        if isinstance(row, dict) and _is_nonempty_str(row.get("name"))
    }
    milestone_titles = {
        row["title"]
        for row in taxonomy.get("milestones") or []
        if isinstance(row, dict) and _is_nonempty_str(row.get("title"))
    }
    field_defs: dict[str, dict[str, Any]] = {}
    for row in taxonomy.get("fields") or []:
        if not isinstance(row, dict) or not _is_nonempty_str(row.get("name")):
            continue
        options = {
            opt["name"]
            for opt in row.get("options") or []
            if isinstance(opt, dict) and _is_nonempty_str(opt.get("name"))
        }
        field_defs[row["name"]] = {
            "type": row.get("type"),
            "options": options,
        }

    return (
        {
            "org": org,
            "repo": repo,
            "project_title": project_title,
            "item_keys": item_keys,
            "known_labels": known_labels,
            "milestone_titles": milestone_titles,
            "field_defs": field_defs,
        },
        None,
        None,
    )


def _check_string_list(value: Any) -> list[str] | None:
    if not isinstance(value, list):
        return None
    if any(not _is_nonempty_str(item) for item in value):
        return None
    return value


def _validate_labels_op(
    operation: dict[str, Any],
    context: dict[str, Any],
    observed_issue: dict[str, Any],
) -> ScopeDecision | None:
    add = _check_string_list(operation.get("add"))
    remove = _check_string_list(operation.get("remove"))
    final_labels = _check_string_list(operation.get("labels"))
    if add is None or remove is None or final_labels is None:
        return _refuse(
            "invalid_label",
            "labels operation requires string lists for add, remove and labels",
            operation,
        )

    known_labels: set[str] = context["known_labels"]
    add_set = set(add)
    remove_set = set(remove)
    final_set = set(final_labels)

    if add_set & remove_set:
        return _refuse(
            "invalid_label",
            "labels operation cannot both add and remove the same label",
            operation,
        )
    if not add_set.issubset(final_set) or (remove_set & final_set):
        return _refuse(
            "invalid_label",
            "labels operation final list is inconsistent with add and remove",
            operation,
        )

    unknown_added = sorted(add_set - known_labels)
    if unknown_added:
        return _refuse(
            "invalid_label",
            f"cannot add unknown manifest label: {unknown_added[0]}",
            operation,
        )

    disallowed_removed = sorted(
        label for label in remove_set if not label.startswith(MIRROR_PREFIXES)
    )
    if disallowed_removed:
        return _refuse(
            "invalid_label",
            f"cannot remove non-mirror label: {disallowed_removed[0]}",
            operation,
        )

    observed_labels = _check_string_list(observed_issue.get("labels"))
    if observed_labels is None:
        return _refuse(
            "invalid_label",
            "observed issue labels must be an explicit list of non-empty strings",
            operation,
        )
    expected_final = (set(observed_labels) | add_set) - remove_set
    if final_set != expected_final:
        return _refuse(
            "invalid_label",
            "labels operation final list is inconsistent with observed labels, add and remove",
            operation,
        )
    unknown_final = sorted(final_set - set(observed_labels) - known_labels)
    if unknown_final:
        return _refuse(
            "invalid_label",
            f"labels operation includes unknown label: {unknown_final[0]}",
            operation,
        )
    return None


def _validate_milestone_op(
    operation: dict[str, Any],
    context: dict[str, Any],
) -> ScopeDecision | None:
    if "from" in operation and operation["from"] is not None and not isinstance(operation["from"], str):
        return _refuse("invalid_milestone", "milestone 'from' must be a string or None", operation)
    to_value = operation.get("to")
    if not _is_nonempty_str(to_value):
        return _refuse(
            "invalid_milestone",
            "milestone operation requires a non-empty target milestone title",
            operation,
        )
    if to_value not in context["milestone_titles"]:
        return _refuse(
            "invalid_milestone",
            f"milestone target is not declared in manifest taxonomy: {to_value}",
            operation,
        )
    return None


def _validate_project_identity_on_op(
    operation: dict[str, Any],
    project: TrustedProjectIdentity,
) -> ScopeDecision | None:
    project_id = operation.get("project_id")
    project_number = operation.get("project_number")
    if project_id != project.node_id:
        return _refuse(
            "project_mismatch",
            "operation project_id does not match trusted Project identity",
            operation,
        )
    if not _is_positive_int(project_number) or project_number != project.number:
        return _refuse(
            "project_mismatch",
            "operation project_number does not match trusted Project identity",
            operation,
        )
    if "project_title" in operation and operation["project_title"] != project.title:
        return _refuse(
            "project_mismatch",
            "operation project_title does not match trusted Project identity",
            operation,
        )
    return None


def _validate_add_to_project_op(
    operation: dict[str, Any],
    project: TrustedProjectIdentity,
    observed_issue: dict[str, Any],
) -> ScopeDecision | None:
    mismatch = _validate_project_identity_on_op(operation, project)
    if mismatch is not None:
        return mismatch

    observed_node_id = observed_issue.get("node_id")
    if "issue_node_id" in operation:
        if not _is_nonempty_str(observed_node_id) or operation["issue_node_id"] != observed_node_id:
            return _refuse(
                "issue_mismatch",
                "operation issue_node_id does not match observed issue node_id",
                operation,
            )
    elif not _is_nonempty_str(observed_node_id):
        return _refuse(
            "unbound_issue",
            "observed issue is missing node_id required for add-to-project",
            operation,
        )
    return None


def _validate_field_op(
    operation: dict[str, Any],
    context: dict[str, Any],
    project: TrustedProjectIdentity,
    observed_issue: dict[str, Any],
) -> ScopeDecision | None:
    mismatch = _validate_project_identity_on_op(operation, project)
    if mismatch is not None:
        return mismatch

    observed_item_id = observed_issue.get("project_item_id")
    op_item_id = operation.get("project_item_id")
    if not _is_nonempty_str(observed_item_id):
        return _refuse(
            "unbound_issue",
            "observed issue is not bound to a Project item id",
            operation,
        )
    if not _is_nonempty_str(op_item_id) or op_item_id != observed_item_id:
        return _refuse(
            "project_item_mismatch",
            "operation project_item_id does not match observed Project item binding",
            operation,
        )

    field_name = operation.get("field")
    if not _is_nonempty_str(field_name):
        return _refuse("unrelated_field", "field operation is missing a field name", operation)
    if field_name.strip().lower() in STATE_OR_ACCEPTANCE_FIELDS:
        return _refuse(
            "state_or_acceptance_write",
            f"state or acceptance field write is refused: {field_name}",
            operation,
        )
    if field_name not in ALLOWED_PROJECT_FIELDS:
        return _refuse(
            "unrelated_field",
            f"field is outside the reconciler write allowlist: {field_name}",
            operation,
        )

    field_def = context["field_defs"].get(field_name)
    if field_def is None:
        return _refuse(
            "unrelated_field",
            f"allowed field is missing from manifest taxonomy: {field_name}",
            operation,
        )

    to_value = operation.get("to")
    if to_value is None:
        return _refuse(
            "invalid_field_value",
            f"field operation cannot write null value to {field_name}",
            operation,
        )
    if field_def["type"] == "single_select":
        if not isinstance(to_value, str) or to_value not in field_def["options"]:
            return _refuse(
                "invalid_field_value",
                f"value is not declared in manifest options for {field_name}",
                operation,
            )
    elif not isinstance(to_value, str):
        return _refuse(
            "invalid_field_value",
            f"text field {field_name} requires a string value",
            operation,
        )
    return None


def evaluate_write_scope(
    manifest: dict[str, Any],
    trusted_project: TrustedProjectIdentity | dict[str, Any],
    observed_issues: dict[str, dict[str, Any]],
    operation: dict[str, Any],
) -> ScopeDecision:
    """Evaluate one proposed reconciler write operation and fail closed."""
    if not isinstance(operation, dict):
        return _refuse("invalid_operation", "proposed operation must be a mapping", operation)

    context, err_code, err_msg = _extract_manifest_context(manifest)
    if context is None:
        return _refuse(err_code or "invalid_manifest", err_msg or "invalid manifest", operation)

    project = _normalize_trusted_project(trusted_project)
    if project is None:
        return _refuse(
            "invalid_project_identity",
            "trusted Project identity must include non-empty org, positive number, node_id and title",
            operation,
        )
    if project.org != context["org"] or project.title != context["project_title"]:
        return _refuse(
            "invalid_project_identity",
            "trusted Project identity does not match manifest defaults",
            operation,
        )

    if not isinstance(observed_issues, dict):
        return _refuse("unbound_issue", "observed issue mapping must be a mapping", operation)

    org = operation.get("org")
    if org != context["org"]:
        return _refuse(
            "org_mismatch",
            "operation target organization does not match manifest defaults.org",
            operation,
        )

    repo = operation.get("repo")
    if repo != context["repo"]:
        return _refuse(
            "repo_mismatch",
            "operation target repository does not match manifest defaults.repo",
            operation,
        )

    kind = operation.get("kind")
    if not _is_nonempty_str(kind):
        return _refuse("unknown_operation", "operation kind must be a non-empty string", operation)
    if kind.strip().lower() in STATE_OR_ACCEPTANCE_KINDS:
        return _refuse(
            "state_or_acceptance_write",
            f"state or acceptance operation is refused: {kind}",
            operation,
        )
    if kind not in ALLOWED_OPERATION_KINDS:
        return _refuse(
            "unknown_operation",
            f"unsupported operation kind: {kind}",
            operation,
        )

    allowed_keys = ALLOWED_OP_KEYS[kind]
    extra_keys = sorted(key for key in operation if not isinstance(key, str) or key not in allowed_keys)
    if extra_keys:
        first = extra_keys[0]
        if isinstance(first, str) and first.strip().lower() in STATE_OR_ACCEPTANCE_KEYS:
            return _refuse(
                "state_or_acceptance_write",
                f"state or acceptance key is refused on operation: {first}",
                operation,
            )
        return _refuse(
            "unexpected_operation_field",
            f"unexpected key on {kind} operation: {first}",
            operation,
        )

    key = operation.get("key")
    if not _is_nonempty_str(key) or key not in context["item_keys"]:
        return _refuse(
            "unknown_manifest_key",
            "operation key is not declared in the approved manifest items",
            operation,
        )

    issue_number = operation.get("issue")
    if not _is_positive_int(issue_number):
        return _refuse(
            "issue_mismatch",
            "operation issue number must be a positive integer",
            operation,
        )

    # Check that no other manifest key claims the same observed issue number.
    claimants = [
        obs_key
        for obs_key, obs in observed_issues.items()
        if isinstance(obs, dict)
        and obs.get("org") == context["org"]
        and obs.get("repo") == context["repo"]
        and _is_positive_int(obs.get("number"))
        and obs.get("number") == issue_number
    ]
    if len(claimants) > 1:
        return _refuse(
            "ambiguous_issue_binding",
            "observed issue number is bound to multiple manifest keys",
            operation,
        )

    observed_issue = observed_issues.get(key)
    if not isinstance(observed_issue, dict):
        return _refuse(
            "unbound_issue",
            "manifest key has no observed issue binding",
            operation,
        )
    if observed_issue.get("org") != context["org"] or observed_issue.get("repo") != context["repo"]:
        return _refuse(
            "unbound_issue",
            "observed issue binding does not match designated org and repo",
            operation,
        )
    observed_number = observed_issue.get("number")
    if not _is_positive_int(observed_number):
        return _refuse(
            "unbound_issue",
            "observed issue binding is missing a valid issue number",
            operation,
        )
    if observed_number != issue_number:
        return _refuse(
            "issue_mismatch",
            "operation issue number does not match observed binding for manifest key",
            operation,
        )

    # Project mutations target these identities directly, so each must bind to
    # exactly one observed issue in the designated repository. Issue-number
    # uniqueness alone does not protect two different rows sharing a target.
    target_field = {
        "add-to-project": "node_id",
        "field": "project_item_id",
    }.get(kind)
    if target_field is not None:
        target_id = observed_issue.get(target_field)
        if _is_nonempty_str(target_id):
            target_claimants = [
                obs_key
                for obs_key, obs in observed_issues.items()
                if isinstance(obs, dict)
                and obs.get("org") == context["org"]
                and obs.get("repo") == context["repo"]
                and _is_positive_int(obs.get("number"))
                and _is_nonempty_str(obs.get(target_field))
                and obs.get(target_field) == target_id
            ]
            if len(target_claimants) > 1:
                return _refuse(
                    "ambiguous_project_target",
                    f"observed {target_field} is bound to multiple issue keys",
                    operation,
                )

    refusal: ScopeDecision | None
    if kind == "labels":
        refusal = _validate_labels_op(operation, context, observed_issue)
    elif kind == "milestone":
        refusal = _validate_milestone_op(operation, context)
    elif kind == "add-to-project":
        refusal = _validate_add_to_project_op(operation, project, observed_issue)
    else:
        refusal = _validate_field_op(operation, context, project, observed_issue)

    if refusal is not None:
        return refusal

    return ScopeDecision(
        allowed=True,
        reason_code="allowed",
        reason="allowed",
        affected=_affected_identity(operation),
        operation=copy.deepcopy(operation),
    )


def filter_proposed_operations(
    manifest: dict[str, Any],
    trusted_project: TrustedProjectIdentity | dict[str, Any],
    observed_issues: dict[str, dict[str, Any]],
    operations: list[dict[str, Any]],
) -> dict[str, Any]:
    """Evaluate a sequence of proposed operations without mutating inputs."""
    allowed: list[dict[str, Any]] = []
    refused: list[dict[str, Any]] = []
    decisions: list[ScopeDecision] = []

    for operation in operations:
        decision = evaluate_write_scope(
            manifest, trusted_project, observed_issues, operation
        )
        decisions.append(decision)
        if decision.allowed and decision.operation is not None:
            allowed.append(decision.operation)
        else:
            refused.append(decision.to_audit_record())

    return {
        "allowed": allowed,
        "refused": refused,
        "decisions": decisions,
    }
