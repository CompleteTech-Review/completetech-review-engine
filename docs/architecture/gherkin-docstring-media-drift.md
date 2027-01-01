# SpecTrace Gherkin doc string media drift

`analyzeGherkinDocStringMediaDrift` is a package-private offline helper in
`@ctr/evidence` that detects changes to the declared content-type (media) label
on caller-parsed Gherkin step `DocString` attachments across traced steps, even
when every placeholder and DocString body is unchanged.

It reuses the `DocString` attachment status and unavailable-reason conventions
from `gherkin-docstring-bindings.ts` and the authorized requirement correlation
from `requirement-trace-links.ts` without modifying package exports, live
execution, or policy.

## Input model

The caller supplies two revision snapshots (`before` and `after`) and explicit
stable step correspondences:

- `before` / `after`: each contains `scenarios`, `authorizedTargets`,
  `inventoryComplete`, and optional `parseComplete`.
- `scenarios`: each contains a stable `id`, `path`, `line`, `name`, optional
  `rule` label (for disambiguating identical step text across `Rule:` blocks),
  `references`, `steps`, and optional `stepInventoryComplete` / `parseComplete`
  flags.
- `steps`: each contains a stable `id`, `line`, and optional `docString`:
  - `status: 'parsed'`: opening `line`, optional `endLine`, optional exact
    `mediaType` (`string | null`), and optional `placeholders` locations.
  - `status: 'unavailable'`: optional `line` and optional `reason`.
- `correspondences`: explicit `{ beforeScenarioId, beforeStepId, afterScenarioId, afterStepId }`
  pairs. No fallback matching by step text, line number, or position is used.

Raw feature files are not parsed or executed. Step text, DocString body content,
and extra fields on requirement targets are stripped and never emitted.

## Media label comparison

- Declared media labels are compared with exact string equality (no case
  folding, trimming, or alias normalization).
- `undefined`, `null`, and `""` represent no declared media label (`null`).
- A complete pair (`status: 'parsed'` on both sides) produces:
  - `'added'` when `beforeMediaType === null` and `afterMediaType !== null`,
  - `'removed'` when `beforeMediaType !== null` and `afterMediaType === null`,
  - `'changed'` when both are non-null and unequal,
  - no drift (counted in `unchangedPairCount`) when equal.
- An unavailable attachment (`status: 'unavailable'`) produces an `unassessed`
  record with `reason: 'doc_string_unavailable'` and sets `comparisonStatus` to
  `'incomplete'`, keeping missing parse information distinct from a removed
  declaration.

## Ambiguity, authorization, and bounds

- Conflicting correspondences (one-to-many or many-to-one) emit
  `ambiguous_correspondence` instead of guessing.
- Duplicate scenario or step identities, missing scenarios/steps/attachments,
  incomplete parses, and partial step inventories emit `unassessed` records.
- Ambiguous requirement trace targets (conflicting authorized sources for the
  same identifier) emit `ambiguous_trace_target` with bounded sorted
  `candidates` and are excluded from `affectedRequirements`.
- Unauthorized or missing targets are never emitted; when
  `inventoryComplete` is `false`, unresolved references emit
  `incomplete_inventory`.
- All input and output collections are bounded by
  `GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS` and sorted deterministically.

## Evidence limits

All outputs remain capped at `model_inferred` with
`representsTestExecution: false`. They reflect only caller-supplied metadata
and never imply that feature files were parsed, executed, passed, or verified.
