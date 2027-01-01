# Offline OpenAPI response status shadow evaluation

`compareOpenApiResponseStatusShadow` compares caller-decoded OpenAPI `3.0.x` and
`3.1.x` documents across revisions to detect previously offered concrete media
types lost when a newly selected higher-precedence success response overrides a
retained range (`2XX`) or `default` response.

## Effective precedence and witness coalescing

For each retained `(path, method)` operation and each concrete success status
code `200` through `299`, the effective response entry is resolved by exact
status code first, then `2XX`, then `default`. When the `after` revision selects
a strictly more specific entry than `before`, any canonical lowercase media type
offered by the `before` entry and absent from the `after` entry is emitted as a
`shadowed-response-media-type` witness carrying `path`, `method`, `firstStatus`,
`lastStatus`, `beforeResponseKey`, `afterResponseKey`, `mediaType`, and
`evidenceLevel: 'static_tool'`.

Equivalent adjacent concrete codes sharing the same `(beforeResponseKey,
afterResponseKey, mediaType)` are coalesced into one contiguous
`[firstStatus, lastStatus]` witness without ever crossing an unaffected code or
a code matched by a different response key.

## Local corpus replay

`fixtures/evaluation/openapi-response-status-shadow-v1/corpus.json` contains
eight hand-authored synthetic comparisons with independent labels:

- **3 seeded defect cases** (4 exact witnesses total): a new `201` overriding
  `2XX`; a new `2XX` shadowing `default` while an explicit `200` remains
  unaffected (`201..299`); and a new `2XX` shadowing `default` while an explicit
  `204` splits the coalesced witnesses into `200..203` and `205..299`.
- **3 clean cases** (0 expected witnesses): a new `201` overriding `2XX` with
  case-insensitively equivalent and additive media (with differing schemas); an
  unaffected explicit `200` plus a non-success `4XX` addition; and a corrected
  `201` restoring the previously offered media type.
- **2 unknown cases** (kept separate from precision and recall): an unresolved
  response `$ref` that suppresses a visible defect on a sibling operation, and
  an incomplete operation missing `responses`.

From the repository root, with Node 24 and workspace dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/openapi-response-status-shadow.test.ts --maxWorkers=1 --reporter=verbose
```

The replay scores determinate cases by exact witness identity and keeps unknown
cases separate:

- Determinate cases: 4 true positives, 0 false positives, 0 misses — local
  precision **1.00** and local recall **1.00**.
- Unknown cases: **2** (`inconclusive`), excluded from precision and recall.
- Scorer sanity check: mutating any witness field (`firstStatus`, `lastStatus`,
  `beforeResponseKey`, `afterResponseKey`, or `mediaType`) on one label produces
  3 true positives, 1 false positive, and 1 miss (precision **0.75**, recall
  **0.75**).

## Limits and non-goals

- These results cover only eight local synthetic fixtures against this narrow
  offline comparator. They are not external `completetech-review-evals` corpus
  results, specialist or model quality estimates, production evaluation floors,
  or a CI regression gate.
- Only the documented OpenAPI `3.0.x`/`3.1.x` inline subset is compared: bare
  concrete `type/subtype` media keys (no wildcards or parameters), inline
  responses (no `$ref` resolution, no `components`, no external fetches), and
  non-empty `responses` objects.
- Schema compatibility is not guessed: `schema`, `example`, `examples`, and
  `encoding` objects are bounded for safety but uninterpreted and never echoed.
- Direct media removals on unchanged response keys, removed operations or
  explicit statuses, and non-success (`1xx`/`3xx`/`4xx`/`5xx`) shadowing are out
  of scope for this helper.
- Inputs are bounded to plain JSON graphs with at most 20,000 visited values,
  depth 12, 1,000 keys/elements per container, and 512 UTF-16 units per string
  or key; oversized or non-JSON graphs throw `invalid or oversized input`.
- Callers remain responsible for trustworthy complete decoded inputs, duplicate
  JSON key detection during parsing, and revision provenance. No live Spectral,
  OpenAPI diff, test suite, drill, or load test ran.
