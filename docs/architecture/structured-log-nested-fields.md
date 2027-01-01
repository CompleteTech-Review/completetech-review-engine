# Structured log nested fields

`compareStructuredLogNestedFields` compares two caller-normalized inventories
for matching event identities. Each event has named fields with `required` and
either a primitive type (`string`, `number` or `boolean`) or `object` with an
explicit `properties` array. Object children are compared recursively to a
maximum of eight field levels. Object containers may themselves be optional;
their declared child requirements are still compared.

Diagnostics identify a field with `path`, an array of field-name segments.
This keeps a literal name such as `a.b` distinct from nested fields `a` then
`b`. A required field removed from the new contract is reported once at its
own path, and its descendants are not traversed. Required-to-optional changes
and primitive-to-primitive type changes are reported. A field that changes
between a primitive and an object produces `changed-container-type` at that
field's exact segment path, including both declared types and both source
contract versions. Its children are not compared, avoiding removal diagnostics
caused only by the container replacement. A required-to-optional diagnostic
can still accompany a container change. Reordering declarations does not
change results; diagnostics are sorted by event and path segments. The original
contract versions are returned as `beforeVersion` and `afterVersion` and are
also attached to container-change diagnostics.

## Input bounds

The comparator accepts only plain object declarations, unique event names and
unique sibling field names, valid ASCII identifiers and versions up to 128
characters, and explicit boolean `required` flags. Every object must declare a
`properties` array; primitive fields cannot declare children. It accepts at
most 1,000 events, 10,000 fields across all nesting levels and eight levels of
fields per event. Invalid or oversized input throws `invalid input`. If either
valid inventory is incomplete, the result is `inconclusive` and retains both
source versions.

This is an offline declaration comparison. It does not collect or inspect log
payloads, interpret arbitrary schema expressions, execute promtool or other
tools, or emit runtime telemetry. Its evidence ceiling is `static_tool`; that
label does not claim a tool executed. The issue's sandbox/normalizer integration
and any model-only or Tier 0 baseline decision remain open with their owners.
