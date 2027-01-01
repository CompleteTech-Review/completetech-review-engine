# Structured log rollout report

`assessStructuredLogRollout` composes the bounded offline checks in
`structured-log-schema-delta.ts` and `log-producer-compatibility.ts`. Callers
provide the earlier and later normalized contract inventories and explicitly mark
whether each inventory is complete.

The result preserves two separate directions:

- `readerCompatibility` describes changes that can affect a reader expecting the
  earlier contract when it encounters later emissions. It includes removed events
  and required fields, requirements that became optional or nullable, and field
  type changes.
- `producerCompatibility` describes constraints on an earlier producer writing
  against the later contract. It includes newly required fields, optional fields
  that became required and nullable fields that became non-nullable.

Every concrete diagnostic carries its direction, event and field identity where
applicable, and the exact `beforeVersion` and `afterVersion`. Both arrays keep the
deterministic ordering of their underlying comparator. Contract changes can
therefore appear in one direction, both directions or neither; the report does
not merge away that distinction.

Each direction reports `inventoryCoverage` independently. If either supplied
inventory is incomplete, the affected sections return an `inconclusive`
diagnostic, and overall status is `inconclusive`; valid contract declarations
are still required. The report uses the existing limits of at most 1,000 events,
10,000 fields and 20,000 diagnostics per comparison.

This report only compares caller-supplied declarations. It never accepts or
inspects log payloads, runs external tools, contacts services or infers whether a
running service is healthy. `static_tool` is the evidence ceiling, not proof of
a live check. Inventory provenance and completeness are the caller's
responsibility.
