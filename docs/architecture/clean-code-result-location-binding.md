# CleanCode result location binding

`projectCleanCodeResultLocationBindings` is a pure internal adapter in front of
`projectCleanCodeResultLinks` (`packages/evidence/src/clean-code-result-links.ts`).
It validates independently authorized associations that carry expected rule and
location metadata in addition to `reportId` and `resultIndex`.

## Why it exists

An in-range zero-based `resultIndex` can silently point at a different finding
after a SARIF report is reordered or regenerated. Duplicate rule IDs on adjacent
lines in the same file are especially easy to misbind if only `(reportId,
resultIndex)` is checked.

## Validation rules

Before delegating to `projectCleanCodeResultLinks`, every association is
checked directly against `reports[reportId].evidence.results[resultIndex]`:

- `reportId` must exist uniquely in `reports`, and `resultIndex` must be an
  in-range safe non-negative integer.
- `ruleId`, `path`, `startLine`, and `endLine` must match the normalized SARIF
  result exactly (`endLine >= startLine >= 1`).
- If optional `tool` is supplied, `tool.name` must match the report's normalized
  driver name, and `tool.version` (when supplied) must match its version.
- Any mismatch throws `NormalizationError('invalid_input')`. The adapter never
  searches the report or other reports for a similar result as a substitute.

After validation, the adapter strips associations down to
`{ findingId, reportId, resultIndex }` and delegates to
`projectCleanCodeResultLinks`, preserving:

- scope checks and duplicate report ID rejection (`invalid_provenance`);
- incomplete (`unknown`) and empty-complete (`absent`) availability reporting;
- conflict handling when multiple valid associations target the same finding;
- the `static_tool` ceiling for SARIF evidence and preservation of stronger
  existing evidence levels (`test_reproduced`, `runtime_verified`);
- exclusion of SARIF message text from the returned projection.

## Trusted inputs and limits

The caller must authenticate the source, establish `scope` (`installationId`,
`repositoryId`, `headSha`), supply a consistent `complete` flag and bounded
`reports` already normalized by `importCleanCodeCi`, and independently authorize
every association (including its expected rule, path, line range, and optional
driver pin). This adapter does not execute scanners, fetch CI data, accept
uploads, or wire product UI cards.
