# APIShield customer CI evidence boundary

Issue #510. The APIShield inventory on main already lists Schemathesis, Pact and
Newman as enhanced tools. Generic JUnit normalization and head-scoped upload
admission and check-annotation reconciliation also exist, but do not themselves
establish an APIShield finding match or a deployed customer CI flow.

`evaluateApiShieldCi` is a pure offline consumer of a complete, normalized
snapshot. The trusted caller supplies the installation, repository and immutable
head, and independently verifies tool execution, outcome, source and the explicit
finding match. The function checks that every record has exactly that scope,
comes from one of the three tools, and belongs to tier 1 or 2. It rejects
incomplete snapshots and duplicate IDs. A failed test or runtime record with an
attested finding ID can raise that finding to `test_reproduced` or
`runtime_verified` respectively; passed, skipped and unmatched records cannot.
Existing levels are preserved, so the caller must also validate the provenance
of existing finding levels. Neither tool names, test names, paths, nor check
annotations by themselves prove that a finding was reproduced. The returned card
and summary strings distinguish no CI evidence from no matching CI evidence.
They are presentation data, not a published review or a merge decision.

This component does not authenticate inputs, fetch or normalize reports, match
findings, persist results, or publish cards. Only a trusted integration may
assert snapshot completeness and matching; it must recheck the current head and
installation authorization at consumption time. The existing upload endpoint
accepts SARIF only, and its admission-to-storage head-change race remains an
activation prerequisite (see [upload boundary](evidence-uploads.md)). Check
annotations are static evidence and cannot be treated as reproduced tests merely
because their check run has a tool name. The companion Action, trusted tool
provenance and matching, source adapters for these tools, and product card and
summary wiring need implementation and end-to-end verification by their
maintainers. The owner must supply the missing authoritative spec where it is
needed to confirm tool and tier policy; the offline contract does not decide it.
