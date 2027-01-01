import type { PlanningInterviewModel, PlanningInterviewScope } from './planning-interview.js';
import { renderSessionOpeningComment } from './session-opening-comment.js';
import { calculatePlanningQuote, renderPlanningSessionStartComment } from './planning-quote.js';

export type PlanningOpeningScope = PlanningInterviewScope;

/** Local boundary for an idempotent session opening comment recorder. */
export interface PlanningOpeningRecorder {
  read(scope: PlanningOpeningScope): Promise<string | undefined>;
  create(scope: PlanningOpeningScope, comment: string): Promise<void>;
}

export interface DeliverPlanningOpeningInput {
  readonly model: PlanningInterviewModel;
  readonly scope: PlanningOpeningScope;
  readonly answers: unknown;
  readonly plannedInterviewMinutes: number;
  readonly recorder: PlanningOpeningRecorder;
}

export type PlanningOpeningDeliveryResult =
  | {
      readonly status: 'delivered' | 'reused';
      readonly comment: string;
      readonly interviewMinutes: number;
      readonly planningUnits: number;
    }
  | {
      readonly status: 'unresolved';
      readonly reason: 'different-comment' | 'readback-unavailable';
      readonly comment: string;
      readonly interviewMinutes: number;
      readonly planningUnits: number;
    };

/** Compose and record the opening under the complete tenant/repository/session identity. */
export async function deliverPlanningOpening(
  input: DeliverPlanningOpeningInput,
): Promise<PlanningOpeningDeliveryResult> {
  const { model, scope, answers, plannedInterviewMinutes, recorder } = input;
  const quote = calculatePlanningQuote(plannedInterviewMinutes);
  const session = model.getSession(scope);
  if (!session) throw new Error('Planning session was not found');
  const comment = [
    renderSessionOpeningComment(answers, session),
    renderPlanningSessionStartComment(plannedInterviewMinutes),
  ].join('\n\n');
  const facts = {
    comment,
    interviewMinutes: quote.interviewMinutes,
    planningUnits: quote.planningUnits,
  } as const;

  let existing: string | undefined;
  try {
    existing = await recorder.read(scope);
  } catch {
    return { status: 'unresolved', reason: 'readback-unavailable', ...facts };
  }
  if (existing !== undefined) {
    return existing === comment
      ? { status: 'reused', ...facts }
      : { status: 'unresolved', reason: 'different-comment', ...facts };
  }

  try {
    await recorder.create(scope, comment);
  } catch {
    // A lost acknowledgment is ambiguous; read below before reporting an outcome.
  }

  try {
    const recorded = await recorder.read(scope);
    if (recorded === comment) return { status: 'delivered', ...facts };
    if (recorded !== undefined)
      return { status: 'unresolved', reason: 'different-comment', ...facts };
  } catch {
    // The write may have happened, so do not retry or duplicate it here.
  }
  return { status: 'unresolved', reason: 'readback-unavailable', ...facts };
}
