# JourneyWise draft resume target comparison

`compareJourneyDraftResumeTargets` is an internal, offline comparator in
`packages/evidence/src/journey-draft-resume-target.ts` that compares retained
draft checkpoints across two bounded, caller-normalized journey snapshots. It
flags checkpoints that now restore into a step whose required earlier inputs
could not have been saved at that checkpoint and are not supplied by an explicit
migration.

## Behavior and assumptions

- **Scoping:** Checkpoints are matched across `previous` and `head` strictly by
  `(flowId, draftVersion, checkpointId)`. Saved fields and migrations from one
  flow or draft version never satisfy another.
- **Retained draft availability:** For a retained checkpoint, the fields that
  could have been saved come from `previousCheckpoint.savedFields` (the fields
  saved before the change), even if `headCheckpoint.savedFields` records new
  fields for newly created drafts. Explicit `headCheckpoint.migratedFields`
  count as supplied on restore.
- **Regressions only:** The comparator computes missing required fields in both
  `previous` and `head` and reports only fields newly missing in `head` under
  code `draft-resume-missing-required-inputs`.
- **Witnesses:** Each finding carries a `witness` identifying `saveStateId`,
  `restoredStateId`, and sorted `missingFields` names, with optional source
  metadata copied from the head checkpoint or destination state.
- **Incomplete or incomparable inputs:** Missing flows, non-`complete` flows,
  `inventoryStatus: 'unknown'`, missing `previousCheckpoint.savedFields`,
  missing referenced states, and changed `saveStateId` values are recorded under
  `inconclusive` and produce no false violation findings.
- **Deterministic output:** Findings and inconclusive entries are sorted
  lexicographically regardless of input order.

## Bounds and validation

Each revision is bounded to `1,000` flows, `10,000` states, `10,000`
checkpoints, and `50,000` field entries. Identifiers must match
`/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`, optional source locations must use a
safe relative path (no leading `/`, no `..` segments, at most 512 characters)
and positive safe integer line (and optional column), and duplicate flow IDs,
state IDs, `(draftVersion, checkpointId)` pairs, or field names are rejected.
Validation runs on all flows even when `status` is not `'complete'` or
`inventoryStatus` is `'unknown'`.

## Evidence ceiling and exclusions

Every finding and inconclusive entry carries `evidenceLevel: 'model_inferred'`.
The comparator accepts only structural identifiers, field names, and optional
source locations—never real user values. It performs no browser execution,
persistence, network calls, or sandbox runs, and is not exported from the
`@ctr/evidence` package entrypoint. Callers own normalization, completeness
declarations, draft version binding, and migration declarations.
