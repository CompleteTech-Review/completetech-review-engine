# Public benchmark adapter contract sketch

This is an offline inventory and test-local interface sketch for issue #414. It
selects no source, ingests or distributes no benchmark data, and adds no
production adapter. Candidate names below are leads from general/local knowledge;
this repository contains no candidate source artifacts or review of their current
revisions. Revision, rights, labels, snapshot availability and suitability must be
verified against the exact source before any use.

## Candidate inventory

| Candidate                                                       | Task shape                                                                                             | Before and after snapshots                                                                                                                                 | Labels                                                                                                                            | Reproducibility and open evidence                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| CodeReviewBench                                                 | Public code review examples or review comments; exact scope and release need verification              | Not established here; PR-oriented material may reference repository states, but availability and pinning are unverified                                    | Review comments may offer finding-like text; whether comments are adjudicated findings, clean labels, or discussion is unverified | Pin exact revision, repository commit pair, diff, comment identity, changed-line mapping, and label policy. Rights and suitability unverified. |
| SWE-bench                                                       | Issue-to-patch software engineering tasks, commonly evaluated through repository tests                 | Task repositories and patches are central to the task shape; exact paired snapshots and immutable availability for a candidate release are unverified here | Resolution/test outcomes are not code-review finding labels or reviewed clean cases                                               | Reproduction depends on environment, dependencies, test commands, and task revision. Review-label conversion and suitability unverified.       |
| BugsInPy                                                        | Python bug-fix tasks                                                                                   | Buggy and fixed revisions are part of the familiar task shape; exact source revision and availability are unverified here                                  | Bug/test outcomes do not directly label review findings or clean diffs                                                            | Reproduction depends on Python environment and project tests. Review-label conversion, rights and suitability unverified.                      |
| CodeReview datasets (the name covers multiple research corpora) | Review comments associated with code changes; identity of the particular corpus must be resolved first | Snapshot pairing and changed-line availability vary by corpus and are unverified                                                                           | Comments can include questions, suggestions, praise, and actionable defects; labels and adjudication are unverified               | Must identify one exact corpus and revision before evaluating reproducibility, rights, or suitability.                                         |

No candidate is recommended by this inventory. A source decision requires an
identified corpus and revision, checked license and usage terms, permitted
handling boundary, and an independently reviewed label mapping. Public
availability alone establishes none of those.

## Adapter boundary

A future adapter should map a pinned source record into a small, explicit
contract:

- source identity and revision, license/rights evidence, record identity, and
  provenance status;
- base and head snapshot identities/content plus a diff identity, with paths and
  changed-line coordinates when supplied by the source;
- original label and the adapter's mapping decision;
- either supported expected labels or an explicit exclusion reason.

The test-local TypeScript sketch in
`packages/evaluation/test/benchmark-adapter-contract.test.ts` uses fictional
records to check these distinctions. A finding is scoreable only when it has a
changed-line location; a clean label is explicit; discussion without a changed
line and missing provenance are excluded. Unsupported labels are excluded from
the denominator, never converted to an empty expected-finding list. These tests
exercise only the sketch, not a source dataset or a production adapter.

## Limits of the current evaluation case

`LoadedEvaluationCase` is a synthetic execution input: it has one repository
path, head content, base/head/diff digests, and an array of expected findings.
Each expected finding has a file, one of three internal severities, a title, and
an optional line. It has no public source identity or rights record, no source
revision or original label, no paired snapshot content (only digests for base and
diff), no comment/thread identity or body, no changed-line range, no explicit
unsupported/excluded state, and no provenance verification status. Its
`expected: []` means a clean case, so mapping an unknown or unsupported public
label to that value would silently score it as clean.

The scorer requires exact equality on file, severity, title, and optional line.
It cannot faithfully assess paraphrased comments, duplicate or threaded
discussion, semantic equivalents, ranges or context locations, suggestions
without a changed line, source-specific severity taxonomies, or uncertainty in
adjudication. The existing synthetic exact matcher remains useful for its
authored cases; this sketch does not claim equivalence to public benchmark
labels.

## What this establishes

The focused offline contract test can establish that the fictional adapter shape
distinguishes locatable findings, explicit clean cases, unsupported discussion,
and absent provenance, and that unsupported labels cannot enter scoring as clean.
It does not establish a candidate's current revision, license, data access,
snapshot completeness, label quality, reproducibility, benchmark suitability, or
performance of any model or review pipeline. Those remain open for the evaluation
owner before source selection or ingestion.
