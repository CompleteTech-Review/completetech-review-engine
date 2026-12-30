# Coverage format equivalence

`coverage-format-equivalence.test.ts` compares Tier 1 LCOV and Cobertura
normalization through the public `normalizeCoverage` entry point. The two small reports are written by hand with matching synthetic observations.
Expected changed-line classifications are computed independently from a separate
synthetic line hit table. Keep the report observations and oracle table aligned when
editing this fixture.

The fixture covers a duplicate line observation split across records, an
absolute path under the trusted checkout root, a `./` path, gaps between
reported line ranges, a changed file omitted from both reports, and an unchanged
file present in both. It asserts the exact compressed ranges and summary counts,
including the distinction between an omitted file (`reported: false`) and a
reported file with an uninstrumented changed line. The normalized results must
also retain the trusted Tier 1 provenance and agree across formats.

Format-specific invalid line locations remain parser errors: LCOV rejects line
zero in `DA`, and Cobertura rejects line zero in a `line` element. The test does
not loosen either parser's validation. It uses only local synthetic bytes and
the ordinary evidence package unit runner; no Action run or external fixture is
needed.
