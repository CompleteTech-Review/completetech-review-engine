# CleanCode customer CI evidence

The CleanCode manifest already declares Clippy, golangci-lint and SonarQube and
SonarCloud imports. The existing evidence package normalizes bounded SARIF and
check annotations, and reconciles check annotations against upload snapshots.
Those generic adapters do not establish tool execution or authenticate scope.

`importCleanCodeCi` adds a bounded offline SARIF adapter for those four trusted
tool identities at tiers 1 and 2. Its caller must authenticate the installation,
repository, head and tool provenance independently; values in a customer report
are not authorization. The adapter rejects mismatched scope and tool metadata.
A report with zero results is available evidence, whereas an empty supplied list
is unavailable. Neither status establishes whether discovery was complete. SARIF
findings are static evidence, never proof of test reproduction or runtime
verification, and the adapter does not upgrade findings.

The companion Action and runtime owners must connect authenticated uploads and
existing alerts and check runs to CleanCode, supply a complete current view, and
implement finding-specific matching and verified test or runtime provenance before
raising evidence levels. The product/runtime owners must connect that availability
to the actual card and summary, distinguishing absent evidence from unavailable or
incomplete discovery. Native tool formats and live CI execution are not exercised by
this SARIF adapter. End-to-end acceptance needs the external integration and customer
CI; no live access or execution is claimed here.
