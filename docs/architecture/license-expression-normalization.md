# Offline license expression normalization

`normalizeLicenseObservations` interprets supplied package name, version and license
expression observations. It preserves each observation and its order, including
multiple versions of a package; it neither merges nor selects licenses. Callers
supply exact, case-sensitive known license and exception identifiers. The helper
does not ship an SPDX list or establish that the caller's list is correct or complete.
Identifiers consist of ASCII letters, digits, periods and hyphens, starting with an
alphanumeric character. `LicenseRef`, `DocumentRef`, `+`, `NONE`, `NOASSERTION`,
and other SPDX forms outside this subset are unsupported. Operators are uppercase.
`WITH` attaches only to a single unparenthesized license identifier; `AND` binds more
strongly than `OR`. Parentheses group expressions. Normalized output includes the
parentheses needed to preserve the parsed binary tree, including right grouping.
It is not a complete SPDX grammar or an SPDX validity certification.

A parsed expression with identifiers absent from the relevant caller list has status
`unknown`, retains its tree and normalized text, and lists distinct unknown identifiers
in first occurrence order. An invalid, malformed or unsupported expression has status
`unsupported`, the original text, a fixed diagnostic, and no tree or normalized text.
No partial parse is returned as a valid interpretation. Duplicate observations are
preserved. Identifiers and observations can be sensitive and should be handled accordingly.

Inputs are limited to 2,000 observations, 8,192 UTF-16 units per expression, 1,024
per name or version, one million total observation units, 10,000 entries per inventory,
128 units per identifier, 512 tokens per expression, and 32 nested parentheses.
Observation and inventory array lengths must be nonnegative safe integers.
Invalid inputs or exceeded outer limits throw; excessive expression nesting or token
counts produce unsupported syntax. Inventories reject duplicates. Outputs are fresh
values and the input is not mutated. This pure function performs no I/O.

Callers supply provenance in the input's `provenance` field. The result keeps
a copy separate from package records.
Only caller-asserted `executed` origin maps to `static_tool`; `caller_claimed` and
`model_inferred` map to `model_inferred`. This is a ceiling, not verification of
execution. The caller must independently authorize the input and establish origin,
tool identity, version, and scope before relying on that assertion. Report data
cannot promote itself. No compliance decision, license selection, network lookup,
manifest edit, CI ingestion, tool execution or sandbox run is performed.

The existing PolicyAudit declaration already names SPDX normalization as Tier 0
and its rubric limits unverified findings; these declarations do not implement this
component or prove a sandbox baseline. Runtime and tool-pack maintainers must
integrate a pinned producer, verify provenance and execution, and establish the
remaining baseline and evidence mapping. Owner decisions and live integration are
outside this offline component. See [PolicyAudit CI evidence](policy-audit-ci-evidence.md)
and the [illustrative manifest](policyaudit-manifest-example.md).
