# Recorded tool update gate roundtrip

`packages/evaluation/test/recorded-tool-gate-roundtrip.test.ts` sends synthetic clean and expected finding recordings through `runRecordedEvaluation`, then passes the completed receipts into `evaluateToolUpdate`. A local in-memory evaluation store implements begin and finish and returns receipts with canonical result ordering and evidence digests. Bindings are built from the before and after inventory digests and each completed receipt digest.

The test covers unchanged precision at the zero decline tolerance, a false positive on the clean case that exceeds that tolerance, and rejection. It also checks per-tool comparisons and overall failure when an improving tool is paired with a regressing tool. Swapped inventory bindings and an unrelated receipt pair do not pass.

This is offline synthetic evidence for the recorded scoring to tool comparison handoff. It does not execute external tools or providers, authenticate inventory or receipt provenance, access GitHub, persist to PostgreSQL, select production tolerances, or establish update enforcement. A trusted caller still has to establish that each receipt represents execution of the relevant tool against the indicated inventory.
