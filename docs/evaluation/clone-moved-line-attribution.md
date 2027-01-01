# Clone moved-line attribution v1

`attributeMovedClonePairs` in `packages/evidence/src/clone-moved-line-attribution.ts` attributes normalized `jscpd` clone pairs across base and head revisions using caller-supplied explicit unchanged line segment mappings and changed-line ranges. It separates proven retained duplicates (including shifted lines, deleted intervals outside the clone, file moves, reversed pair orientations, and contiguous split segments) from new changed-line pairs (including newly added copies and changed content inside an existing endpoint) and ambiguous partial or non-contiguous mappings. It never infers unchanged content from equal block lengths alone and returns stable source witnesses with `static_tool` provenance only.

`fixtures/evaluation/clone-moved-line-attribution-v1/corpus.json` is the local synthetic replay fixture. It contains independently authored clean, defect, unknown, and rejected control cases replayed directly through `attributeMovedClonePairs` without invoking `jscpd` or parsing source text.

## Replay command

Run the focused unit and corpus replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-moved-line-attribution.test.ts --maxWorkers=1
```

## Input bounds and validation

- Both snapshots require `origin: 'executed'`, `provenance.toolName === 'jscpd'`, `provenance.tier === 0`, and identical `toolVersion`. Non-executed origins, other tools, non-zero tiers, or version mismatches are rejected with `invalid_provenance`.
- Each revision accepts at most 2,000 clone pairs (`CLONE_MOVED_LINE_MAX_PAIRS`). Self-identical pairs are rejected; reversed duplicates are canonicalized and deduplicated.
- At most 10,000 explicit unchanged line segments (`CLONE_MOVED_LINE_MAX_SEGMENTS`) are accepted. Every segment must have identical base and head line counts and must not overlap any other segment on either the base or head side (including cross-file fan-out).
- `changedFiles` is validated by `indexChangedLines` (at most 5,000 files and 200,000 changed lines).
- If `base.complete` or `head.complete` is `false` after validation, attribution returns `{ status: 'incomplete', reason: 'incomplete_scan' }` with `static_tool` provenance and empty witness lists.

## Local corpus scores

Across the 10 fixture cases:

- **Scored clean cases (4):** `inserted-header-shifted-retained-clean`, `deleted-interval-above-clone-retained-clean`, `file-move-and-reversed-orientation-retained-clean`, and `contiguous-split-segments-retained-clean`. All 4 emit 0 defect witnesses, 0 ambiguous witnesses, and exact expected retained witnesses.
- **Scored defect cases (3):** `two-matching-copies-shifted-and-third-introduced-defect`, `changed-content-inside-one-endpoint-defect`, and `new-copy-in-changed-file-with-shifted-peer-defect`. Matching `newPairs` one to one by exact witness (case ID, code, both endpoint paths/line ranges, and `overlapsChangedLines` flags) yields 4 true positives, 0 false positives, and 0 misses: precision `4 / (4 + 0) = 1` and recall `4 / (4 + 0) = 1`, alongside 5 total proven retained witnesses across the scored cases.
- **Unknown cases kept separate (2):** `partial-mapping-and-deleted-interior-ambiguous-unknown` produces 2 exact ambiguous witnesses (`partial_endpoint_mapping` and `non_contiguous_segment_mapping`) and 0 defect witnesses; `incomplete-head-scan-unknown` returns `status: 'incomplete'`. Both are excluded from precision and recall.
- **Rejected control (1):** `invalid-overlapping-segments-rejected-control` throws `Evidence normalization invalid_input` and is excluded from scoring.
- **Negative controls:** Deliberately altering a witness line number or `overlapsChangedLines` flag yields 0 true positives, 1 false positive, and 1 miss (precision `0`, recall `0`). Reversing pair, segment, and changed-file order and flipping pair orientation produces identical outputs.

## Limits

This evaluation covers only the offline TypeScript attribution helper against synthetic local inputs. It does not run `jscpd` in a Tier 0 sandbox, parse source code, generate line segment maps from git diffs, wire runtime package exports (`packages/evidence/src/index.ts` is unchanged), update `completetech-review-evals`, establish a production per-agent quality floor, or configure CI regression gates. Sandbox integration, external golden-corpus additions, and release-floor decisions remain open for the repository owner.
