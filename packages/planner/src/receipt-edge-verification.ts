import { readbackPlannerEdges } from './planner-edge-readback.js';
import type { EdgeInventoryHandoffResult } from './edge-inventory-handoff.js';
import type { CommentInput } from './verified-receipt-comment.js';
import { renderVerifiedReceiptComment } from './verified-receipt-comment.js';
import type { EdgeInventory, PlannedEdge } from './plan-edge-ordering.js';
import type { ObjectKey } from './plan-object-diff.js';

export type ReceiptEdgeMapping = Readonly<{ key: ObjectKey; edge: PlannedEdge }>;

export type ReceiptEdgeVerificationInput = Readonly<{
  comment: CommentInput;
  handoff: EdgeInventoryHandoffResult;
  approvedEdges: readonly PlannedEdge[];
  edgeMappings: readonly ReceiptEdgeMapping[];
  inventory: EdgeInventory;
}>;

const edgeSignature = (edge: PlannedEdge): string =>
  JSON.stringify([edge.kind, edge.from, edge.to]);

/** Render a verified receipt only after fresh inventory confirms every approved directed edge. */
export function renderReceiptEdgeVerificationComment(input: ReceiptEdgeVerificationInput): string {
  if (!input || !Array.isArray(input.approvedEdges) || !Array.isArray(input.edgeMappings))
    throw new Error('Invalid edge verification input');

  const readback = readbackPlannerEdges(input.handoff, input.approvedEdges, input.inventory);
  if (readback.status !== 'ready' || readback.outstandingEdges.length !== 0)
    throw new Error('Edge readback incomplete');

  const approvedBySignature = new Map<string, PlannedEdge>();
  for (const edge of input.approvedEdges) {
    const signature = edgeSignature(edge);
    if (approvedBySignature.has(signature)) throw new Error('Duplicate approved edge');
    approvedBySignature.set(signature, edge);
  }

  const edgePlanKeys = new Set(
    input.comment.plan
      .filter(({ key }) => key.startsWith('sub_issue:') || key.startsWith('blocked_by:'))
      .map(({ key }) => key),
  );
  const mappedKeys = new Set<ObjectKey>();
  const mappedSignatures = new Set<string>();
  const identities = new Map(input.handoff.identities.map(({ key, id }) => [key, id]));
  for (const mapping of input.edgeMappings) {
    if (!mapping || !edgePlanKeys.has(mapping.key) || mappedKeys.has(mapping.key))
      throw new Error('Invalid edge key mapping');
    const signature = edgeSignature(mapping.edge);
    if (!approvedBySignature.has(signature) || mappedSignatures.has(signature))
      throw new Error('Edge mapping does not match approved edges');
    if (!mapping.key.startsWith(`${mapping.edge.kind}:`)) throw new Error('Edge key kind mismatch');
    if (!identities.has(mapping.edge.from) || !identities.has(mapping.edge.to))
      throw new Error('Missing confirmed issue identity');
    mappedKeys.add(mapping.key);
    mappedSignatures.add(signature);
  }
  if (
    mappedKeys.size !== edgePlanKeys.size ||
    mappedSignatures.size !== approvedBySignature.size ||
    input.edgeMappings.length !== input.approvedEdges.length
  )
    throw new Error('Edge inventory coverage mismatch');

  return renderVerifiedReceiptComment(input.comment);
}
