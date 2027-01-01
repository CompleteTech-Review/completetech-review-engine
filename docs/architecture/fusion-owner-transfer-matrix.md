# Fusion owner transfer matrix

`fusion-owner-transfer-matrix.ts` is a package-private offline helper that summarizes reassigned findings from `comparePairedFusionInputs` as a deterministic directional matrix. It groups each reassignment by `dedicatedAgentId` and `fusedAgentId`, attaching case-qualified `{ caseId, findingId }` witnesses so repeated finding IDs in different cases remain distinct.

Balanced ownership errors such as reciprocal swaps or multi-agent rotations leave per-agent finding totals unchanged (`net: 0` in `byAgent`), even though attribution failed. The matrix surfaces both directional cells and per-agent `outgoing`, `incoming`, and `net` counts, and reconciles `outgoingTotal`, `incomingTotal`, and `cellCountTotal` against `reassigned.length` (`matchesReassigned`).

Only `reassigned` entries populate the matrix. `lost` and `extra` findings are cloned separately and are excluded from transfer counts; the scorer's `withinTolerance`, `ownershipMatches`, and `passed` decisions are preserved unchanged. Ordering of agents, cells, and witnesses uses deterministic code-unit sorting independent of input or reassignment order.

When the input comparison is `unavailable` or `incomplete`, that status is propagated directly without emitting a zero-error matrix. Malformed complete comparisons (missing fields, empty IDs, self-transfers, or duplicate case-qualified witnesses) are rejected.

Synthetic tests cover exact parity, reciprocal swaps, a three-agent rotation, repeated finding IDs across cases, simultaneous losses and extras across tolerance boundaries, digest mismatch, missing evidence, incomplete runs, input and reassignment permutations, and malformed inputs. This helper leaves the production fusion splitter, quality thresholds, and package public exports unchanged; real paired replay, approved corpus inputs, tolerance selection, and release decisions remain with their owners.
