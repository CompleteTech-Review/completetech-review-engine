# ICU selector argument swaps

`compareIcuSelectorArgumentSwap` compares one source message with its translation
offline in `@ctr/evidence`. It detects a pair of selector sites that exchange
variables even when both names and kinds still occur in the message. For example,
a caller might identify two `select` sites in a notice.

| Site ID  | Enclosing branch  | Source variable | Target variable |
| -------- | ----------------- | --------------- | --------------- |
| `route`  | Message root      | `audience`      | `role`          |
| `detail` | `route` → `staff` | `role`          | `audience`      |

This produces one `selector-argument-swap` with both sites. Each site records its
ID, selector kind, full branch path, source and target variable names, and both
locations. A path is a list of `{ siteId, kind, selector }` steps, so changing the
outer variable still leaves the inner site identifiable. Diagnostics include
the message ID and both message locations. The existing
[nested selector scope check](icu-nested-selector-scope.md) handles moves and
kind changes under named selects separately.

## Correspondence and scope

Pass `{ source, target }` with matching message IDs and caller-parsed
[FormatJS observations](formatjs-placeholder-parity.md). Each `select`, `plural`
and `selectordinal` argument needs a stable `siteId` shared across the two trees
and unique among siblings. An optional argument `location` overrides the message
location for that site. The caller must establish IDs independently of argument
names, traversal order and prose positions. Omit an ID when correspondence is
unknown. The helper cannot verify the caller's mapping.

- Sites match by their entire enclosing path, ID and kind. Select branch keys
  and explicit numeric plural or ordinal keys must match exactly. Numeric keys
  use `/^=\d+(?:\.\d+)?$/`. The keys `=0`, `=0.0` and `zero` are distinct.
- An exchange requires two different names and both directions of the change.
  The sites may be siblings in one scope or an ancestor and its descendant.
  Across branches of the same selector, reuse a site ID only for the same
  structural role, such as `total` under both `staff` and `guest`. Only immediate
  children with that shared role and no existing local partner can pair across
  those branches. Independent subtrees are never searched by name alone.
- Traversal visits site IDs and branch labels in UTF-16 code unit order, with
  parents first. Reordering branches, moving equivalent siblings with their
  IDs, and reordering plain, number, date or time arguments have no effect.
  Copies, one-way renames and longer cycles alone produce no swap.

## Unsupported cases and evidence

Unavailable or unsupported parses, unknown argument kinds, or invalid branching
syntax return an inconclusive syntax diagnostic. Missing or duplicate IDs,
duplicate branch keys, mismatched structure or kinds, and ambiguous partners
make the whole comparison inconclusive with `uncertain-comparison`. No partial
swaps are reported. Named plural and ordinal categories may differ between
locales. Nested selectors behind those categories are inconclusive, even for
identical labels. The helper infers no CLDR mappings and does not interpret
offsets or normalize numbers.

Malformed data and exceeded [FormatJS limits](formatjs-placeholder-parity.md)
throw. Limits apply to both observations independently, including 50,000
argument nodes, depth 16 and 1,000,000 characters. Site IDs use the argument
name limit. Output is capped at 20,000 diagnostics.

The internal helper reports version `1.0.0` and an evidence ceiling of
`static_tool`. It copies only structural metadata and locations into findings.
It does not parse, translate or execute message text, judge translation quality,
or establish sandbox, CI or runtime provenance. It adds no package entry point.

Run the synthetic fixtures with
`pnpm --filter @ctr/evidence exec vitest run test/icu-selector-argument-swap.test.ts --maxWorkers=1`.
