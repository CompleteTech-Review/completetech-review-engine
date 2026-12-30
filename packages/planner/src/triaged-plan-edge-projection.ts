import { planEdgeOrdering } from './plan-edge-ordering.js';
import type {
  EdgeInventory,
  IssueIdentity,
  ObservedEdge,
  PlannedEdge,
} from './plan-edge-ordering.js';
import { buildTriagedPlan, type TriagedPlanInput } from './triaged-plan.js';

export interface TriagedPlanEdgeProjectionInput {
  readonly plan: TriagedPlanInput;
  readonly repository: string;
  readonly identities: readonly IssueIdentity[];
  readonly inventory: EdgeInventory;
}

/** Project validated triage and hierarchy into the remaining offline edge proposals. */
export function projectTriagedPlanEdges(input: TriagedPlanEdgeProjectionInput): ObservedEdge[] {
  const plan = buildTriagedPlan(input.plan);
  const planned: PlannedEdge[] = [];

  for (const issue of plan.hierarchy.issues) {
    if (issue.parent !== undefined) {
      planned.push({ kind: 'sub_issue', from: issue.parent, to: issue.key });
    }
  }
  for (const item of plan.triage) {
    for (const blocker of item.blockedBy) {
      planned.push({ kind: 'blocked_by', from: item.key, to: blocker });
    }
  }

  return planEdgeOrdering(input.repository, input.identities, planned, input.inventory);
}
