# dbt snapshot strategy comparison

`compareDbtSnapshotStrategy` compares caller-resolved change detection settings on retained dbt snapshots. Records match only by their qualified `snapshot.<package>.<name>` `unique_id`, so same-named snapshots in different packages remain independent. Added and removed snapshots are ignored, and duplicate IDs are rejected.

## Supported comparisons

- A resolved change from `timestamp`, `check`, or `all` to a different strategy produces `strategy-changed`.
- Timestamp strategies compare the caller-resolved `updatedAtIdentity`; replacing it produces `timestamp-column-changed`.
- Check strategies compare column identity sets, independent of ordering. Columns present in `base` and absent from `head` produce `check-column-removed`.
- When `base` uses `all` and `head` uses `check`, the caller must provide a complete base column inventory to identify removed monitored columns. An incomplete or absent inventory produces a diagnostic and no inferred column losses. Switching strategy is still reported from the explicit resolved strategy values.
- Dynamic or unavailable strategy metadata produces an `uncomparable-snapshot-strategy` diagnostic for the affected side.

Findings and diagnostics are `model_inferred` and contain snapshot and column identities only. The helper does not render Jinja, inspect SQL, infer runtime values for dynamic settings, evaluate hard-delete behavior, or connect to a warehouse. It is internal to `@ctr/evidence`; package exports are unchanged.
