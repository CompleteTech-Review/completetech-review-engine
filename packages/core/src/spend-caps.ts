import { z } from 'zod';
import { SpendReservationStatusSchema } from './spend-telemetry.js';

const NonNegativeMicros = z.number().int().min(0);
const OptionalCap = NonNegativeMicros.nullable();

/**
 * A point-in-time spend snapshot for one reservation. This is not a claim or
 * authorization to execute a model or tool call. `null` means the bound is not
 * configured. Each figure is the remaining spend under that bound at read time.
 */
export const SpendHeadroomSchema = z
  .object({
    status: SpendReservationStatusSchema,
    reservationRemainingMicros: NonNegativeMicros,
    runRemainingMicros: OptionalCap,
    dailyRemainingMicros: OptionalCap,
    monthlyRemainingMicros: OptionalCap,
  })
  .strict();
export type SpendHeadroom = z.infer<typeof SpendHeadroomSchema>;

export const SpendStopReasonSchema = z.enum([
  'reservation_closed',
  'reservation_exhausted',
  'run_cap',
  'daily_cap',
  'monthly_cap',
]);
export type SpendStopReason = z.infer<typeof SpendStopReasonSchema>;

export const SpendGateDecisionSchema = z
  .object({
    allowed: z.boolean(),
    remainingMicros: NonNegativeMicros,
    reasons: z.array(SpendStopReasonSchema),
  })
  .strict()
  .refine((decision) => decision.allowed === (decision.reasons.length === 0), {
    message: 'an allowed gate names no stop reasons and a denied gate names its reasons',
  });
export type SpendGateDecision = z.infer<typeof SpendGateDecisionSchema>;

/**
 * The budget state an agent decision consumes. An exhausted budget means required
 * work stopped short, so the decision can never be non-blocking (an approval).
 */
export const BudgetStateSchema = z
  .object({
    exhausted: z.boolean(),
    reasons: z.array(SpendStopReasonSchema).default([]),
  })
  .strict()
  .refine((state) => state.exhausted === state.reasons.length > 0, {
    message: 'an exhausted budget names its reasons and a healthy one names none',
  });
export type BudgetState = z.infer<typeof BudgetStateSchema>;
export type BudgetStateInput = z.input<typeof BudgetStateSchema>;

/**
 * Evaluate whether a maximum cost fits a headroom snapshot. This pure function
 * does not reserve cost: concurrent callers can each pass against the same data.
 * Paid effects require an atomic, durable claim before execution. Every bound
 * that would be crossed is named, in a fixed order.
 */
export function evaluateSpendGate(
  headroom: unknown,
  nextCallMaxCostMicros: number,
): SpendGateDecision {
  const parsed = SpendHeadroomSchema.parse(headroom);
  const cost = NonNegativeMicros.parse(nextCallMaxCostMicros);
  if (parsed.status !== 'reserved') {
    return { allowed: false, remainingMicros: 0, reasons: ['reservation_closed'] };
  }
  const bounds: [SpendStopReason, number | null][] = [
    ['reservation_exhausted', parsed.reservationRemainingMicros],
    ['run_cap', parsed.runRemainingMicros],
    ['daily_cap', parsed.dailyRemainingMicros],
    ['monthly_cap', parsed.monthlyRemainingMicros],
  ];
  let remainingMicros = parsed.reservationRemainingMicros;
  const reasons: SpendStopReason[] = [];
  for (const [reason, remaining] of bounds) {
    if (remaining === null) continue;
    remainingMicros = Math.min(remainingMicros, remaining);
    if (cost > remaining) reasons.push(reason);
  }
  return SpendGateDecisionSchema.parse({ allowed: reasons.length === 0, remainingMicros, reasons });
}

/** The budget state to hand the agent decision after a stopped (or allowed) call. */
export function budgetStateFromGate(decision: SpendGateDecision): BudgetState {
  const parsed = SpendGateDecisionSchema.parse(decision);
  return BudgetStateSchema.parse({
    exhausted: !parsed.allowed,
    reasons: parsed.reasons,
  });
}
