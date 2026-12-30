# SupplyShield artifact correlation fixture

`fixtures/evidence/supply-artifact-correlation.json` contains sanitized,
synthetic artifact references and normalized observations for the test-only
adapter in `packages/review/test/supply-artifact-correlation.test.ts`. The
references are supplied independently from the observations. The adapter
requires an exact artifact digest, repository, head SHA, and finding association
before it passes a record to `evaluateSupplyShieldCi`.

The fixture includes two distinct built images at one head, matching controls,
a stale attestation, and a scan associated with the other image and finding.
Mismatched or incomplete input marks the snapshot incomplete, which preserves
the existing finding level and reports unknown evidence availability. An
unrelated scan cannot raise the target finding.

These are fixture assertions about the adapter's correlation behavior. They do
not verify signatures, establish producer identity or execution provenance,
collect scans, or approve producers. Verified provenance still requires a
trusted upstream producer and independently verified inputs; synthetic fixture
matches are not provenance evidence.
