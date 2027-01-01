# Gherkin Examples block tag loss evidence

`detectGherkinExamplesTagLoss` is an internal helper in `@ctr/evidence` that
compares two outputs of `correlateScenarioTagTrace` across caller-paired
Gherkin `Examples` blocks. It identifies requirement references lost when an
individual `Examples` block loses its only effective requirement tag, even when
another `Examples` block under the same outline still covers that requirement
and total requirement coverage remains constant.

## Supported input

- `previous` and `current`: outputs from `correlateScenarioTagTrace` for the
  baseline and head revisions. Inherited tags from features, rules, and
  scenarios are already resolved in those outputs, and equivalent
  `(kind, identifier)` references are deduplicated per group.
- `pairs`: caller-supplied stable identities linking each `Examples` block
  between revisions via `outlineKey`, `groupKey`, and explicit `previous` and/or
  `current` source locations (`path`, `line`, and optional `scenario` title for
  disambiguation). A pair with only `previous` represents a removed group; a
  pair with only `current` represents an added group.

The helper follows `scenario-tag-trace.ts` input validation and limits:
collection sizes and total ambiguous candidate counts are bounded to `10,000`,
relative paths are validated against traversal, line numbers must be positive
safe integers, and reference identifiers must be fully scoped.

## Output and evidence semantics

- `losses`: requirements resolved for a paired group in `previous` that are no
  longer resolved in `current` and are not currently unresolved. Each entry
  records `outlineKey`, `groupKey`, `previousLocation`, `currentLocation`,
  `stillCoveredByOutline`, and any `otherCoveringGroups` under the same
  `outlineKey`.
- `removedGroups`: paired groups present only in `previous`, with their
  deduplicated lost references.
- `unresolved`: `missing`, `unknown`, `ambiguous_target`, `ambiguous_mapping`,
  and `unmapped` entries attached to paired groups. References that are
  unresolved in `current` are withheld from `losses`.
- `ambiguousIdentities`: duplicate `outlineKey`/`groupKey` pairs, duplicate
  `previous` or `current` locations, or trace locations shared by multiple
  distinct scenario titles without a `scenario` filter. Ambiguous pairs are
  excluded from loss and removal reporting.

All reported results are deterministic across input reordering and remain at
`evidenceLevel: 'model_inferred'`.

## Limitations

- The helper does not parse Gherkin, infer row or group identity from position
  or title, fetch GitHub or project data, or execute tests.
- Callers must supply accurate, snapshot-bound `correlateScenarioTagTrace`
  outputs and stable `outlineKey`/`groupKey` pairings.
- Tag-based coverage is structural evidence only; it does not prove that a
  requirement is implemented, tested, or satisfied.
