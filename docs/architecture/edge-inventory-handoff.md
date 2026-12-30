# Offline edge inventory handoff

`prepareEdgeInventoryHandoff` bridges the verified issue phase and the edge ordering phase for an offline approved plan.

## Behavior

1. Calls `projectPartialWriteReceipt` with the caller-supplied `ReceiptBinding`, `planObjectDiff` entries (`issuePlan`), and issue-phase `ReceiptEvidence`. Wrong-draft, wrong-repository, wrong-session, wrong-version, out-of-order, or conflicting evidence is rejected before any edge is scheduled.
2. Collects verified `issue:*` key-to-ID mappings from `receipt.verified` and unresolved `issue:*` keys from `receipt.pending` and `receipt.remaining`.
3. Validates every approved edge (`sub_issue` or `blocked_by`, valid `issue:*` keys, no self-links, no duplicate proposed edges). An edge endpoint that is absent from both verified and pending/remaining issue entries throws `'Missing issue endpoint'`.
4. Partitions edges whose endpoints are all verified into `resolvableEdges` and edges with any pending/remaining endpoint into `unresolvedEdges` (with `missingEndpoints`), without scheduling unresolved edges.
5. Calls `planEdgeOrdering` with `receipt.binding.repository`, the verified `identities`, `resolvableEdges`, and the observed `EdgeInventory`. Repository mismatch, incomplete inventory (`complete !== true`), duplicate or invalid observed edges, conflicting parents, and cycles involving existing or proposed edges are always rejected, even when no edges are resolvable.
6. Returns `{ status, binding, receipt, identities, readyEdges, unresolvedEdges }`, where `status` is `'unresolved'` if any edge is waiting on a pending/remaining issue endpoint and `'ready'` otherwise. On replay after planned edges appear in `inventory.edges`, `readyEdges` is empty.

## Where approval is supplied

This helper does not authenticate approval or verify plan authority. The caller must establish approval before invoking `prepareEdgeInventoryHandoff` and supply:

- The approved `ReceiptBinding` (`repository`, `session`, `version`, and draft `digest`).
- The approved `planObjectDiff` entries (`issuePlan`) for that binding.
- Authentic, ordered issue-phase readback `ReceiptEvidence` matching that binding.
- The approved `PlannedEdge` list for the same draft.
- A complete, repository-matched observed `EdgeInventory` snapshot.

## Non-goals

This module performs no GitHub writes, no label changes, no retry scheduling, and no live inventory calls.
