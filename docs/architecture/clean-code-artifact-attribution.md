# CleanCode artifact keyed result attribution

Coverage validation admits a report only when its delivery artifact ID appears
once and its scope, tool name, pinned version and tier match the authenticated
expectation. The internal keyed admission result pairs each normalized report
with that artifact ID from the same validation pass. Existing coverage callers
continue to receive the original unkeyed result shape.

Finding associations supplied to the artifact projection name an artifact ID and
an exact zero-based result index. The projection resolves both through the keyed
admission snapshot; it never matches by delivery order or tool name. Unexpected,
mismatched, duplicated or missing artifacts cannot provide finding evidence. Any
incomplete collection keeps the existing incomplete/unknown messaging and
withholds per-finding evidence, even for an otherwise valid admitted artifact.
Complete reports with no SARIF results count toward coverage but cannot correlate
to a result.

An exact, independently supplied link can raise `model_inferred` only to
`static_tool`. Tier 1 static reports do not establish test reproduction or runtime
verification. Supported inputs are the bounded Clippy, golangci-lint, SonarQube
import and SonarCloud import report types already accepted by CleanCode coverage.
The integration that authenticates artifact inventories and verifies finding
associations remains outside this package; no live CI or customer configuration
is exercised here.
