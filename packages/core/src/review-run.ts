import { z } from 'zod';

/** Lifecycle of a single review run, from admission to a terminal outcome. */
export const ReviewRunStateSchema = z.enum([
  'admitted',
  'queued',
  'running',
  'verifying',
  'awaiting_developer',
  'completed',
  'skipped',
  'failed',
  'blocked',
  'cancelled',
]);
export type ReviewRunState = z.infer<typeof ReviewRunStateSchema>;

const TERMINAL_STATES = new Set<ReviewRunState>([
  'completed',
  'skipped',
  'failed',
  'blocked',
  'cancelled',
]);

export function isTerminalReviewState(state: ReviewRunState): boolean {
  return TERMINAL_STATES.has(state);
}
