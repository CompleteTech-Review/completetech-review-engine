import { createPlannerCommentClientInternal } from './planner-client.js';
import type { PlannerBinding } from './planner-client.js';

export { PlannerTransportError } from './planner-client.js';
export type {
  PlannerBinding,
  PlannerComment,
  PlannerCommentClient,
  PlannerIssue,
  PlannerPermission,
} from './planner-client.js';

/** Server/operator binding only. Neither headers nor queue bodies grant this authority. */
export function createPlannerCommentClient(binding: PlannerBinding) {
  return createPlannerCommentClientInternal(binding, process.env, fetch);
}
