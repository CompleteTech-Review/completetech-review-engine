# TestPilot pack line replay

The Vitest replay captures the actual coverage ingestion input produced by
`runToolPackReport` for LCOV and Cobertura. The runner receives bounded bytes
from an inert executor and passes those bytes, the selected format, changed
files, provenance and the executor supplied checkout root to ingestion. The
fixture assigns each report its test ID and repository/head binding from the
admitted invocation independently of report contents, then feeds the captured
bytes and trusted root to `buildTestpilotLineMap`.

The local replay demonstrates deterministic overlap attribution, an explicit
zero-hit line, a changed line without instrumentation, a file omitted from one
report, and a file omitted from both. Replaying the same per-test reports for a
second admitted head with shifted changed lines produces a different contextual
map. Mismatched head bindings, a report claiming aggregate attribution, and an
absolute source path outside the trusted checkout are rejected, so they receive
no coverage credit.

This proves only the offline handoff and normalizer behavior represented by the
fixture. The executor does not run coverage tools or a sandbox, and the replay
does not prove that test identities, per-test isolation, report completeness,
repository/head admission or checkout roots are authoritative in production.
Live GitHub Checks API reads, sandbox execution and policy integration remain
unverified and require their respective trusted integrations.
