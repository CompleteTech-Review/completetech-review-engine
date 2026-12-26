# SupplyShield customer CI evidence

The specialist manifest already declares Cosign verification and built-image
scans at tier 1. Upload admission already checks installation, repository and
head binding, subject to the activation limits in [evidence uploads](evidence-uploads.md).
Neither establishes that a tool ran or connects its results to a finding.

`evaluateSupplyShieldCi` is an offline projection over a trusted, complete
snapshot of normalized observations. Each observation identifies its scope,
tier 1 or 2, Cosign verification or built-image scan, test or runtime source,
outcome and explicitly correlated finding ID. It rejects mismatched scopes and
invalid inputs, preserves stronger levels, and promotes only a matching
reproduced observation. A complete empty snapshot produces a plain no-evidence
message for both card and summary; an incomplete snapshot reports unknown
availability and cannot promote. A scan or signature result does not by itself
prove that an arbitrary finding was reproduced, and an image scan does not by
itself establish runtime verification.

The caller must independently authorize sources, establish the current head,
verify execution provenance and outcome, and establish the finding correlation
and snapshot completeness. Uploader-supplied IDs and report metadata are not
proof. This pure function does not fetch, ingest or verify reports, persist
results, or render a card. The existing upload endpoint accepts SARIF only;
existing alerts and check runs have not been adapted into this contract. The
companion Action and trusted adapters, current-head storage race, and production
review and presentation integration remain work for their maintainers. Live
customer CI and end-to-end acceptance cannot be established offline.
