# Offline cache key invalidation fanout

`compareCacheKeyInvalidationFanout` compares the entries affected by one invocation
of each retained invalidation operation. It is internal to `@ctr/evidence` and
returns `model_inferred` evidence for [ScaleArchitect](scale-architect-review.md).

## Caller contract

Supply a normalized object with `base`, `head` and `limits`. Each revision must
declare `complete: true` for both inventories together.

- Each row in `memberships` contains `namespace`, `tag` and an array of
  `logicalKeys`. Use stable opaque identifiers in place of raw cache keys.
  Repeated declarations for the same namespace and tag contribute to one set.
- Each row in `operations` contains `namespace`, `operationId` and an array of
  `tags`. An operation targets only its own namespace. A namespace and operation
  ID pair must be unique within a revision. Only pairs present in both revisions
  are compared, even when their tag lists change.
- Each row in `limits` contains `namespace`, `operationId` and `maxEvictions`,
  a nonnegative safe integer. Supply one limit per retained pair. The same
  limit applies to both revisions. Limits for other pairs have no effect.

## Reading the result

Operations are sorted by namespace and then operation ID in code unit order.
Each side counts one `tagMatches` contribution per distinct tag and logical key
pair, and one `distinctEvictions` contribution per key in the union. For example,
if two tags each have two members and share one member, invalidating both
yields four matches and three distinct evictions. Repeating a tag has no effect.
Only the namespace, operation ID, limit, counts and comparison leave the helper.

An empty tag list affects zero entries. A declared tag with an empty member set
also contributes zero. Each distinct tag without a declaration in the operation's
namespace increments `unknownTagCount`. In that case the counts cover only known
members and are lower bounds. If either side has unresolved tags,
`newlyExceeded` is `null` for that operation. Otherwise it is true only when
base distinct evictions are at or below the limit and head distinct evictions
are strictly above it.

## Bounds and limits

Supply plain data with dense arrays. Identifiers are case-sensitive and match
`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`. Each collection permits up to 1,000 rows.
Each revision permits up to 1,000 logical key references and 1,000 operation tag
references in total, counting repetitions before deduplication. This bounds
member visits at one million per revision. Malformed inputs, incomplete snapshots,
duplicate operations or limits, missing required limits and exceeded input bounds
raise a constant error without including input values.

The caller must authorize the inputs, establish completeness, bind revisions
and limits, and supply non-sensitive identities. The helper cannot verify those
claims. It does no I/O, parses no vendor configuration and makes no estimate of
traffic, hit rate or live eviction behavior. It does not run a sandbox, cache,
load test or CI tool.
