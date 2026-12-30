import { checkProviderRequest, evaluateSpendGate, type SpendHeadroom } from '@ctr/core';
import { z } from 'zod';

const identifier = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (s) =>
      s === s.trim() && !Array.from(s).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
  );
const selectionSchema = z.strictObject({
  tenantId: identifier,
  connectionId: identifier,
  connectionVersion: z.number().int().positive(),
  providerId: z.enum(['mock', 'openai', 'anthropic']),
  modelId: identifier,
  modelVersion: z.number().int().positive(),
  modelAlias: identifier,
  region: identifier,
});
export type PreflightSelection = z.infer<typeof selectionSchema>;
export interface PreflightRequest {
  readonly selection: PreflightSelection;
  readonly operation: 'invoke' | 'stream';
  readonly maxCostMicros: number;
  readonly requireStructuredOutput?: boolean | undefined;
}
interface Evidence<T> {
  selection: PreflightSelection;
  checkedAt: number;
  validUntil: number;
  value: T;
}
export interface PreflightEvidence {
  authorization: Evidence<boolean>;
  capabilities: Evidence<{ streaming: boolean; structuredOutput: boolean }>;
  region: Evidence<string[]>;
  spend: Evidence<SpendHeadroom>;
  health: Evidence<'healthy' | 'unhealthy' | 'unknown'>;
}
export interface PreflightDependencies<T> {
  /** Trusted server-side source, never request-supplied assertions. */
  readEvidence: (
    request: Readonly<PreflightRequest>,
    signal: AbortSignal,
  ) => Promise<PreflightEvidence>;
  /** Must enforce atomic spend admission; a thrown result can be ambiguous. */
  reserve: (request: Readonly<PreflightRequest>, signal: AbortSignal) => Promise<T>;
}
export type PreflightReason =
  | 'invalid_request'
  | 'authorization'
  | 'capabilities'
  | 'region'
  | 'spend'
  | 'health'
  | 'cancelled'
  | 'unavailable';
export type PreflightResult<T> =
  { allowed: true; reservation: T } | { allowed: false; reason: PreflightReason };

const requestSchema = z.strictObject({
  selection: selectionSchema,
  operation: z.enum(['invoke', 'stream']),
  maxCostMicros: z.number().int().nonnegative(),
  requireStructuredOutput: z.boolean().optional(),
});
const bound = <T extends z.ZodType>(value: T) =>
  z.strictObject({
    selection: selectionSchema,
    checkedAt: z.number().int().nonnegative(),
    validUntil: z.number().int().nonnegative(),
    value,
  });
const schemas = {
  authorization: bound(z.boolean()),
  capabilities: bound(z.strictObject({ streaming: z.boolean(), structuredOutput: z.boolean() })),
  region: bound(z.array(identifier).max(128)),
  spend: bound(z.unknown()),
  health: bound(z.enum(['healthy', 'unhealthy', 'unknown'])),
};
const sameSelection = (a: PreflightSelection, b: PreflightSelection) =>
  a.tenantId === b.tenantId &&
  a.connectionId === b.connectionId &&
  a.connectionVersion === b.connectionVersion &&
  a.providerId === b.providerId &&
  a.modelId === b.modelId &&
  a.modelVersion === b.modelVersion &&
  a.modelAlias === b.modelAlias &&
  a.region === b.region;

/** Offline point-in-time admission. Neither this check nor its result authorizes provider dispatch. */
export async function admitReservation<T>(
  input: PreflightRequest,
  deps: PreflightDependencies<T>,
  signal?: AbortSignal,
): Promise<PreflightResult<T>> {
  const deny = (reason: PreflightReason): PreflightResult<T> => ({ allowed: false, reason });
  if (signal?.aborted) return deny('cancelled');
  let request: Readonly<PreflightRequest>;
  try {
    const parsed = requestSchema.parse(input);
    request = Object.freeze({ ...parsed, selection: Object.freeze(parsed.selection) });
  } catch {
    return deny('invalid_request');
  }
  const deadline = performance.now() + 5000;
  const timeout = AbortSignal.timeout(5000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let evidence: PreflightEvidence;
  try {
    evidence = await Promise.race([
      Promise.resolve().then(() => deps.readEvidence(request, combined)),
      new Promise<never>((_, reject) => {
        if (combined.aborted) reject(new Error('aborted'));
        else combined.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    ]);
  } catch {
    return deny(signal?.aborted ? 'cancelled' : 'unavailable');
  }
  if (combined.aborted || performance.now() >= deadline)
    return deny(signal?.aborted ? 'cancelled' : 'unavailable');
  const now = Date.now();
  let latest: { kind: PreflightReason; checkedAt: number } | undefined;
  let earliest: { kind: PreflightReason; validUntil: number } | undefined;
  try {
    for (const kind of ['authorization', 'capabilities', 'region', 'spend', 'health'] as const) {
      const parsed = schemas[kind].safeParse(evidence?.[kind]);
      if (!parsed.success) return deny(kind);
      const item = parsed.data;
      if (
        !sameSelection(item.selection, request.selection) ||
        item.checkedAt > now ||
        item.validUntil <= now ||
        item.validUntil <= item.checkedAt ||
        item.validUntil - item.checkedAt > 30_000
      )
        return deny(kind);
      if (!latest || item.checkedAt > latest.checkedAt)
        latest = { kind, checkedAt: item.checkedAt };
      if (!earliest || item.validUntil < earliest.validUntil)
        earliest = { kind, validUntil: item.validUntil };
      if (kind === 'authorization' && item.value !== true) return deny(kind);
      if (kind === 'capabilities') {
        const capabilities = item.value as { streaming: boolean; structuredOutput: boolean };
        try {
          checkProviderRequest(
            request.selection.providerId,
            capabilities,
            {
              model: request.selection.modelAlias,
              messages: [{ role: 'user', content: 'preflight' }],
              ...(request.requireStructuredOutput
                ? { structuredOutput: { name: 'preflight', schema: z.object({}) } }
                : {}),
            },
            request.operation,
          );
        } catch {
          return deny(kind);
        }
      }
      if (kind === 'region' && !(item.value as string[]).includes(request.selection.region))
        return deny(kind);
      if (kind === 'spend') {
        try {
          if (!evaluateSpendGate(item.value, request.maxCostMicros).allowed) return deny(kind);
        } catch {
          return deny(kind);
        }
      }
      if (kind === 'health' && item.value !== 'healthy') return deny(kind);
    }
  } catch {
    return deny('unavailable');
  }
  if (combined.aborted) return deny(signal?.aborted ? 'cancelled' : 'unavailable');
  // No await between the final freshness check and the reservation call.
  const finalNow = Date.now();
  if (latest && latest.checkedAt > finalNow) return deny(latest.kind);
  if (earliest && earliest.validUntil <= finalNow) return deny(earliest.kind);
  if (combined.aborted || performance.now() >= deadline)
    return deny(signal?.aborted ? 'cancelled' : 'unavailable');
  try {
    return { allowed: true, reservation: await deps.reserve(request, combined) };
  } catch {
    return deny('unavailable');
  }
}
