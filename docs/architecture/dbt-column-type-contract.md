# dbt column type contract comparison

`compareDbtColumnTypeContract` compares two caller supplied inventories of
explicit dbt model contract column types. Inventories must have the same
project, target and adapter identifiers. Models match only by exact dbt
`uniqueId`, so models with the same name in different packages remain separate.
Only retained models with contract enforcement enabled on both revisions are
eligible for a type comparison.

Column names and type strings are canonicalized by the caller before invoking
the helper. Declaration order does not affect results. A changed type includes
the model ID, column name, and both declared types. Removed models, removed
columns, disabled enforcement on either revision, and missing type metadata are
reported separately and never represented as type changes. Duplicate model IDs
and column names, malformed identities, and inputs over the configured bounds
are rejected.

The helper accepts at most 5,000 models per inventory and 20,000 columns across
both inventories. Project, target, adapter and model IDs are limited to 512
characters and the supported dbt identifier syntax; canonical column names and
types are limited to 512 characters. Type strings are compared exactly after
caller normalization. The helper does not parse manifests or SQL, run dbt,
access a warehouse, infer warehouse coercions, or establish runtime
compatibility. Callers remain responsible for accurate extraction, complete
input coverage, and normalization. Results are bounded at `model_inferred` and
describe only the supplied metadata.

This is an internal offline helper in `@ctr/evidence`; package exports,
manifests and runtime activation are unchanged.
