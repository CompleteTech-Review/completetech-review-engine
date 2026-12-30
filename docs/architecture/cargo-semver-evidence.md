# ReleaseGuard Cargo semver evidence

`evaluateCargoSemverEvidence` assesses bounded normalized observations from
`cargo-semver-checks`. Each report is bound to the requested installation,
repository and head, and carries a separately supplied Tier 1 execution binding
with tool, execution ID, crate, baseline version and candidate version. Every
observation must name that exact candidate crate and version and an exact public
item identity. Cross-scope reports, unsupported bindings and crate-version
mismatches are rejected.

The caller supplies authorized finding links as explicit finding, report and
observation indexes. A Cargo observation alone is static compatibility evidence;
it does not prove a runtime failure and cannot raise a finding to
`test_reproduced`. That level is available only when the caller independently
identifies the finding as reproduced by a test. Stronger existing evidence is
preserved. Duplicate links are rejected, while multiple linked outcomes do not
produce a unique match. Report text is bounded diagnostic content and is never
used as proof.

The card and summary distinguish an incomplete snapshot, no reports, a linked
breaking observation, linked passing checks (including duplicate compatible
observations), ambiguous linked outcomes (including inconclusive observations),
and available but unrelated checks. Incomplete snapshots cannot promote findings
to `test_reproduced`. The evaluator is offline: it does not authenticate the execution binding,
authorize links, establish snapshot completeness, or verify independent test
reproduction. Trusted adapters must provide those facts. It does not run Cargo,
activate sandboxing, ingest manifests, change the JUnit migration evaluator, or
wire results into the product UI.
