# Pandera column identity preservation

`assessDataStewardPanderaChecks` separates column-name validation from the shared
trimmed `identity` schema used for `datasetId`, `schemaRevision`, and `checkId`.
Column names in both check scopes and attribution tuples now use a nonblank
untrimmed schema (`min(1).max(256).regex(/\S/)`).

## Identity semantics

- **Exact column names are preserved.** Leading and trailing whitespace is no
  longer stripped before validation, tuple-key construction, deduplication,
  attribution matching, or SHA-256 `evidenceRef` generation. Two columns such
  as `"amount"` and `"amount "` remain distinct tuples with distinct opaque
  evidence references.
- **Whitespace-only and empty column names are rejected.** Column names in
  either `scope.name` or `attribution.scope.name` must contain at least one
  non-whitespace character and stay within 256 characters.
- **Attribution requires an exact scope match.** A failed check on `"amount"`
  is not promoted when its attribution names `"amount "` or `" amount"`, and a
  dataframe check cannot match a column check even when the column is named
  `"dataframe"`.
- **Deduplication and conflict detection operate on exact tuples.** Identical
  observations for the same exact tuple collapse to one evidence reference;
  conflicting outcomes or counts for the same exact tuple throw
  `Conflicting Pandera validation observations`. Observations for columns that
  differ only by leading or trailing whitespace do not conflict with each other.
- **Existing constraints remain unchanged.** `datasetId`, `schemaRevision`, and
  `checkId` continue to use the trimmed `identity` schema, dataframe checks
  remain `{ kind: 'dataframe' }`, raw rows and failure values are rejected, and
  card/summary wording for empty and incomplete snapshots continues to come from
  `assessDataStewardCi`.

## Scope and open items

This note covers the offline normalization helper only. Source authentication,
CI freshness, dataset/schema provenance, retention policy, and owner sign-off
for DataSteward outcome fields remain outside this change.
