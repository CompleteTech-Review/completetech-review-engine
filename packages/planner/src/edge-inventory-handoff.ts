import {
  projectPartialWriteReceipt,
  type PartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from './partial-write-receipt.js';
import {
  planPartialEdgeOrdering,
  type EdgeInventory,
  type IssueIdentity,
  type ObservedEdge,
  type PlannedEdge,
} from './plan-edge-ordering.js';
import type { DiffEntry } from './plan-object-diff.js';

export type UnresolvedEdge = Readonly<{
  edge: PlannedEdge;
  missingEndpoints: readonly string[];
}>;

export type EdgeInventoryHandoffResult = Readonly<{
  status: 'ready' | 'unresolved';
  binding: ReceiptBinding;
  receipt: PartialWriteReceipt;
  identities: readonly IssueIdentity[];
  readyEdges: readonly ObservedEdge[];
  unresolvedEdges: readonly UnresolvedEdge[];
}>;

const isIssueKey = (value: unknown): value is string =>
  typeof value === 'string' && /^issue:\s*\S/.test(value);

const plannedSignature = (edge: PlannedEdge): string =>
  JSON.stringify([edge.kind, edge.from, edge.to]);

/**
 * Prepare the edge phase from verified issue-phase readbacks without performing writes.
 * Approval must be established by the caller before supplying the binding, issue diff,
 * readback evidence, approved edges, and complete observed edge inventory.
 */
export function prepareEdgeInventoryHandoff(
  binding: ReceiptBinding,
  issuePlan: readonly DiffEntry[],
  evidence: readonly ReceiptEvidence[],
  approvedEdges: readonly PlannedEdge[],
  inventory: EdgeInventory,
): EdgeInventoryHandoffResult {
  const receipt = projectPartialWriteReceipt(binding, issuePlan, evidence);
  if (!Array.isArray(approvedEdges)) throw new Error('Invalid input');

  const identities: IssueIdentity[] = [];
  const verifiedKeys = new Set<string>();
  for (const object of receipt.verified) {
    if (isIssueKey(object.key)) {
      identities.push({ key: object.key, id: object.id });
      verifiedKeys.add(object.key);
    }
  }

  const pendingIssueKeys = new Set<string>();
  for (const entry of [...receipt.pending, ...receipt.remaining]) {
    if (isIssueKey(entry.key)) pendingIssueKeys.add(entry.key);
  }

  const seenProposed = new Set<string>();
  const normalizedEdges: PlannedEdge[] = [];
  const unresolvedEdges: UnresolvedEdge[] = [];
  for (const edge of approvedEdges) {
    if (
      !edge ||
      (edge.kind !== 'sub_issue' && edge.kind !== 'blocked_by') ||
      !isIssueKey(edge.from) ||
      !isIssueKey(edge.to)
    )
      throw new Error('Invalid edge');
    if (edge.from === edge.to) throw new Error('Self-link');

    const normalized: PlannedEdge = { kind: edge.kind, from: edge.from, to: edge.to };
    const signature = plannedSignature(normalized);
    if (seenProposed.has(signature)) throw new Error('Duplicate proposed edge');
    seenProposed.add(signature);
    normalizedEdges.push(normalized);

    const missingEndpoints = [normalized.from, normalized.to].filter(
      (endpoint) => !verifiedKeys.has(endpoint),
    );
    if (missingEndpoints.some((endpoint) => !pendingIssueKeys.has(endpoint)))
      throw new Error('Missing issue endpoint');

    if (missingEndpoints.length > 0) {
      unresolvedEdges.push({ edge: normalized, missingEndpoints });
    }
  }

  const readyEdges = planPartialEdgeOrdering(
    receipt.binding.repository,
    identities,
    pendingIssueKeys,
    normalizedEdges,
    inventory,
  );

  return {
    status: unresolvedEdges.length > 0 ? 'unresolved' : 'ready',
    binding: receipt.binding,
    receipt,
    identities,
    readyEdges,
    unresolvedEdges,
  };
}
