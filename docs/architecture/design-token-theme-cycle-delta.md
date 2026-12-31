# Design token theme cycle delta

`analyzeDesignTokenThemeCycleDelta` is an internal offline `@ctr/evidence`
helper that resolves effective alias graphs from a caller-normalized base token
inventory and disjoint per-theme overrides, then separates inherited cycles from
cycles that only close after applying a theme override.

## Input assumptions and identity conventions

- Inputs are already normalized and decoded. The helper never parses CSS, JSON,
  or raw style files and performs no I/O.
- Each theme is evaluated independently against a copy of the base token map.
  Overrides replace the base alias for a key, introduce a theme-local key, or
  clear an alias when `alias` is omitted.
- Unresolved alias targets (targets absent from the effective graph) terminate
  traversal and do not form cycles.
- Cycle detection follows the iterative single-out-degree traversal and identity
  convention (`JSON.stringify([themeName, memberKeys])`) from
  `token-alias-cycles.ts`. `memberKeys` contains only sorted cycle members;
  `downstreamAliases` lists defined tokens whose alias chains enter the cycle
  without mixing them into `memberKeys`.
- `contributingOverrideEdges` lists the overridden edges inside each newly
  introduced cycle, including `previousAlias` when the base token already had
  an alias. Base cycles absent after applying a theme's overrides appear in
  `repairedCycles`.
- Output arrays are sorted deterministically by theme and sorted member keys,
  independent of input order.

## Bounds and provenance limits

- At most 500 themes, 20,000 combined base and override entries, labels of at
  most 1,024 characters, and 1,000,000 total label characters are accepted.
  Malformed inputs, duplicates, invalid provenance objects, and oversized inputs
  throw without returning partial results.
- Incomplete base inventories mark the entire result inconclusive with empty
  cycle arrays. Incomplete themes are listed in `incompleteThemes` and excluded
  from cycle delta comparison.
- `evidenceLevel` is `'static_tool'` only when the result is conclusive and the
  caller supplies provenance with `source: 'static_tool'`,
  `evidenceLevel: 'static_tool'`, and `verified: true`. Otherwise it is `null`.
- This helper does not verify that a caller-supplied inventory is truly complete
  or authenticate provenance. Rendering, component usage, CSS syntax, cross-theme
  inheritance, and live repository access are outside scope.
