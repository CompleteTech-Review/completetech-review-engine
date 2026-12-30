# Regression change coverage

`regressionChangeCoverage` is an offline adapter around `receiptRegressionReport`. A caller supplies an independently trusted inventory of changed identities. Each entry pins distinct old and new revision labels and the SHA-256 canonical document digests of its expected baseline and candidate receipts. Each submitted candidate repeats those bindings; the adapter rejects duplicate inventory identities, duplicate candidates, unlisted identities, changed pins, and receipt digest mismatches.

Every inventory identity must have one candidate pair for full coverage. Missing pairs are listed in `missingChanges` and make the report `not_comparable`, even when every supplied comparison passes. Supplied pairs are passed to the existing receipt reporter, which continues to enforce receipt and configuration validity, completed evidence, case parity, comparability, and the versioned precision tolerance. A genuine regression remains `regressed` even if other inventory evidence is absent.

This module does not discover repository changes, establish the truth of the caller's inventory or receipt provenance, select tolerances, invoke evaluation, or enforce merge policy. A trusted caller must construct the inventory and expected digests; owners must separately wire the report into a required check and choose an approved tolerance.
