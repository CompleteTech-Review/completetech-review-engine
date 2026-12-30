# Shared state lock coverage

`compareSharedStateLockCoverage` compares two caller-normalized snapshots of shared-state access sites. It is an offline comparison contract: it does not parse source, infer aliases, contact GitHub, run a detector, or establish that a race occurred.

Each access has a stable `siteId` across snapshots, a caller-supplied `stateId` for the shared storage, a context, an explicit mutual potential-concurrency declaration, a read or write mode, a known held-lock set, and a source location. State identities are authoritative; matching variable names do not join accesses. The caller must use consistent lock identities and context identities in both snapshots.

A pair is reported only when both sites persist with the same state identity and concurrent contexts, at least one site writes, all four observations have complete ordinary-operation lock sets, the before sites share a lock, and the after sites do not. Pair ordering and output ordering follow stable site IDs, so acquisition order does not affect the comparison. Read-only pairs, pairs that were already unprotected, and pairs that retain a common lock produce no finding.

Incomplete snapshots, unknown lock coverage, and unsupported atomic operations are inconclusive. Incomplete snapshots suppress pair findings because absence cannot be established from a partial inventory. Invalid or over-limit normalized inputs are rejected. Findings and the report remain `model_inferred`; locations and caller assertions are preserved as supplied. No detector execution or reproduced-race claim is implied.
