# Baseline roster reconciliation

`reconcileBaselineRoster` is a local completeness check for an independently
maintained expected roster and the output of `baselineCostEvidenceReport`. Each
roster entry identifies a corpus digest and the complete agent, preset, and model
identity, including all three version strings. This check does not select or
publish the roster and does not set quality targets.

The result lists missing expected groups, expected groups with incomplete runs,
groups whose precision is undefined, expected groups without complete cost
evidence, and observed groups absent from the roster. It includes completed run
and case counts, incomplete run counts, precision when defined, and cost coverage
and measured cost summaries where available. An entirely absent group has zero
observed counts. A reported `0` precision or cost remains measured zero; `null`
precision is reported as undefined when a group has completed cases but no
predicted positives. Duplicate roster identities are rejected, and changing any
version creates a distinct identity.

Receipt validation, replay deduplication, case mapping, and cost evidence remain
the responsibility of `baselineCostEvidenceReport`. Supply its result to the
reconciliation function for an offline comparison; no storage, provider, or
network access occurs. The caller remains responsible for trusting the roster,
receipt source, and associated cost inputs.
