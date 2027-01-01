# RaceWatch mixed evidence composition

`assessRaceWatchMixedEvidence` composes the two existing offline RaceWatch
assessments for a single head-bound finding roster:

- `assessDetectorPairFindings` from `racewatch-detector-pairs.ts` for normalized
  Go race detector and ThreadSanitizer reports matched by mapped access pairs.
- `assessFingerprintFindings` from `racewatch-finding-projection.ts` for
  normalized Tier 1–2 observations (including Loom and jcstress) matched by
  trusted finding fingerprint.

## Join and promotion semantics

The caller provides an explicit `AnnotationScope`, the finding roster, a
detector-pair snapshot (`complete`, `reports`), and a fingerprint-observation
snapshot (`complete`, `items`). Findings that carry `accesses` are evaluated by
the detector-pair assessor; every finding in the roster is evaluated by the
fingerprint assessor. Results are joined by stable finding fingerprint while
preserving the original roster order and unrelated finding fields.

For each finding, the composed `evidenceLevel` is the highest rank among the
baseline level, `detectorPairLevel` (when assessed), and `fingerprintLevel`.
Existing stronger evidence is never downgraded, and non-supporting, unattested,
failed, or incomplete-source evidence does not promote a finding.

## Retained source-specific results

Each returned finding keeps both source-specific levels:

- `detectorPairLevel`: the level returned by the detector-pair assessor, or
  `null` if the finding had no `accesses` pair to assess.
- `fingerprintLevel`: the level returned by the fingerprint assessor.

The top-level result also retains per-source completeness and availability under
`sources.detectorPairs` and `sources.fingerprintObservations`, each with
`complete`, `status` (`available`, `none`, or `unknown`), `card`, and `summary`.
Combined `complete`, `status`, `card`, and `summary` are explicit across empty,
complete, partially unknown, and fully unknown combinations. If one source is
incomplete and the other is complete with observations, supported promotions
from the complete source are still applied and the combined message states that
availability is unknown for at least one source.

## Bounds and scope

Both underlying assessors continue to enforce scope provenance, duplicate
fingerprint rejection, head SHA matching, and existing workload limits (2,000
findings, 100 detector reports, 2,000 observations, and 20,000 comparisons per
assessor). Explicitly invalid `accesses` values are forwarded to the
detector-pair assessor and rejected.

This module stays offline and pure. It excludes raw log parsing, live ingestion,
caller authentication/authorization, execution attestation, source mapping, and
changes to review policy.
