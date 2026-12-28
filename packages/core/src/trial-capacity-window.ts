import { z } from 'zod';

const instant = z.number().int().safe();
const quantity = z.number().int().safe().nonnegative();
const identity = z.string().trim().min(1);
const trialSchema = z
  .object({
    customerId: identity,
    productId: identity,
    installationId: identity,
    startedAt: instant,
    cancelledAt: instant.nullable(),
    convertedAt: instant.nullable(),
  })
  .strict();
const inputSchema = z
  .object({
    customerId: identity,
    productId: identity,
    installationId: identity,
    history: z
      .object({ complete: z.boolean(), verified: z.boolean(), trials: z.array(trialSchema) })
      .strict()
      .nullish(),
    planCap: quantity,
    usage: quantity,
    now: instant,
  })
  .strict();

export interface TrialCapacityWindow {
  readonly status:
    | 'history_unavailable'
    | 'eligible'
    | 'active'
    | 'exhausted'
    | 'expired'
    | 'cancelled'
    | 'converted';
  readonly eligible: boolean;
  readonly remaining: number;
  readonly endsAt: number | null;
}

const TRIAL_DURATION = 14 * 24 * 60 * 60 * 1000;

/** Pure snapshot calculation; it does not verify history, reserve capacity or grant access. */
export function calculateTrialCapacityWindow(input: unknown): TrialCapacityWindow {
  const { customerId, productId, history, planCap, usage, now } = inputSchema.parse(input);
  if (!history?.complete || !history.verified) {
    return { status: 'history_unavailable', eligible: false, remaining: 0, endsAt: null };
  }
  const matching = history.trials.filter(
    (trial) => trial.customerId === customerId && trial.productId === productId,
  );
  if (matching.length > 1) throw new Error('Ambiguous trial history');
  const trial = matching[0];
  if (!trial) return { status: 'eligible', eligible: true, remaining: 0, endsAt: null };
  const { startedAt, cancelledAt, convertedAt } = trial;
  const naturalEnd = startedAt + TRIAL_DURATION;
  if (
    !Number.isSafeInteger(naturalEnd) ||
    startedAt > now ||
    (cancelledAt !== null && cancelledAt < startedAt) ||
    (convertedAt !== null && convertedAt < startedAt) ||
    (cancelledAt !== null && convertedAt !== null)
  ) {
    throw new Error('Invalid trial history');
  }
  const terminalAt = cancelledAt ?? convertedAt;
  const endsAt = terminalAt === null ? naturalEnd : Math.min(naturalEnd, terminalAt);
  if (terminalAt !== null && terminalAt <= now) {
    return {
      status: cancelledAt !== null ? 'cancelled' : 'converted',
      eligible: false,
      remaining: 0,
      endsAt,
    };
  }
  if (now >= naturalEnd) return { status: 'expired', eligible: false, remaining: 0, endsAt };
  const remaining = Math.max(0, planCap - usage);
  return { status: remaining === 0 ? 'exhausted' : 'active', eligible: false, remaining, endsAt };
}
