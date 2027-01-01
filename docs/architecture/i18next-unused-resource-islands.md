# i18next unused resource island analysis

`analyzeI18nextUnusedResourceIslands` compares two bounded snapshots of
normalized i18next resource keys, explicit nesting edges, and caller-supplied
translation call-site roots. It reports retained keys that were reachable in
`before` but become disconnected from every root in `after` even though the
keys still exist in the `after` inventory.

It reuses the tuple identity (`locale`, `namespace`, `keyPath` serialized with
`JSON.stringify` so separator characters inside segments stay distinct) and
`I18NEXT_NESTING_CYCLE_LIMITS` from `i18next-nesting-cycles`. The helper stays
package-private in `@ctr/evidence` and never reads customer catalogs.

## Traversal and grouping

Reachability, component grouping, and witness construction are all iterative:

- BFS from the sorted caller-supplied roots computes reachability in `before`
  and `after`, handling cycles without recursion.
- Disconnected retained keys are grouped into undirected weakly connected
  components in `after`, so removing the sole inbound edge to a cycle reports
  one island instead of isolated nodes.
- Each island includes a deterministic shortest `priorRootWitness` path from a
  `before` root into the island. Keys deleted from `after` are not reported as
  retained islands.

## Uncertainty and safety

If either snapshot has dynamic nesting references, dynamic call-site roots,
fallback resolution (`usesFallbackResolution: true`), an incomplete inventory
(`complete: false`), or unresolved edge/root targets, the result is marked
`status: 'uncertain'` and definitive islands are suppressed (`islands: []`).

Results always carry `evidenceLevel: 'static_tool'` and
`automaticDeletionAllowed: false`. This helper never recommends automatic
deletion of translation keys.
