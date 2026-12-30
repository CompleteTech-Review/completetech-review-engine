import type { EdgeInventory, ObservedEdge, PlannedEdge } from './plan-edge-ordering.js';
import { planEdgeOrdering } from './plan-edge-ordering.js';
import type { EdgeInventoryHandoffResult, UnresolvedEdge } from './edge-inventory-handoff.js';

export type PlannerEdgeReadbackResult = Readonly<{
  status: 'ready' | 'unresolved';
  presentEdges: readonly ObservedEdge[];
  outstandingEdges: readonly ObservedEdge[];
  unresolvedEdges: readonly UnresolvedEdge[];
}>;

const signature = (edge: ObservedEdge): string => JSON.stringify([edge.kind, edge.from, edge.to]);

/** Compare approved relationships with a fresh inventory after issue readbacks. */
export function readbackPlannerEdges(
  handoff: EdgeInventoryHandoffResult,
  approvedEdges: readonly PlannedEdge[],
  inventory: EdgeInventory,
): PlannerEdgeReadbackResult {
  if (!handoff || !Array.isArray(approvedEdges)) throw new Error('Invalid input');
  const unresolvedKeys = new Set(handoff.unresolvedEdges.map(({ edge }) => signature(edge)));
  const resolvedEdges = approvedEdges.filter((edge) => !unresolvedKeys.has(signature(edge)));

  // planEdgeOrdering validates identity uniqueness, direction, parents, cycles and the
  // complete repository-bound snapshot. Its result is precisely the outstanding subset.
  const outstandingEdges = planEdgeOrdering(
    handoff.binding.repository,
    handoff.identities,
    resolvedEdges,
    inventory,
  );
  const outstanding = new Set(outstandingEdges.map(signature));
  const byKey = new Map(handoff.identities.map(({ key, id }) => [key, id]));
  const presentEdges: ObservedEdge[] = [];
  for (const planned of resolvedEdges) {
    const from = byKey.get(planned.from);
    const to = byKey.get(planned.to);
    if (from === undefined || to === undefined) throw new Error('Missing issue endpoint');
    const edge = { kind: planned.kind, from, to };
    if (!outstanding.has(signature(edge))) presentEdges.push(edge);
  }

  return {
    status: handoff.unresolvedEdges.length > 0 ? 'unresolved' : 'ready',
    presentEdges,
    outstandingEdges,
    unresolvedEdges: handoff.unresolvedEdges,
  };
}
