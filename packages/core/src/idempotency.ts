import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Version prefix for derived keys. Bump only with a coordinated migration: the prefix is
 * part of the persisted value, so changing it changes every key.
 */
export const IDEMPOTENCY_KEY_VERSION = 1 as const;

const IdentifierSchema = z.string().min(1).max(200);

/**
 * The inputs every state-changing write must provide. `deliveryId` is the stable
 * identifier of the logical write/transition: a provider delivery ID when one exists,
 * otherwise a caller-generated ID that is persisted before the first attempt and reused
 * on every retry. `sourceSha` pins the key to the reviewed commit.
 */
export const IdempotencyKeyInputSchema = z
  .object({
    tenantId: IdentifierSchema,
    runId: IdentifierSchema,
    deliveryId: IdentifierSchema,
    sourceSha: z.string().regex(/^[0-9a-f]{40}$/),
  })
  .strict();
export type IdempotencyKeyInput = z.infer<typeof IdempotencyKeyInputSchema>;

export const IdempotencyKeySchema = z
  .string()
  .regex(new RegExp(`^ctr:${IDEMPOTENCY_KEY_VERSION}:[0-9a-f]{64}$`));

/**
 * Derive a deterministic, tenant-scoped idempotency key for one logical write. The
 * canonical JSON array prevents delimiter collisions between identifiers. Retrying the
 * same transition with the same inputs yields the same key; changing the tenant, run,
 * delivery or source SHA yields a different key.
 *
 * Keys are identifiers, not authentication tokens: they are not secret and must never
 * include credentials or customer content.
 */
export function deriveIdempotencyKey(input: unknown): string {
  const parsed = IdempotencyKeyInputSchema.parse(input);
  const canonical = JSON.stringify([
    IDEMPOTENCY_KEY_VERSION,
    parsed.tenantId,
    parsed.runId,
    parsed.deliveryId,
    parsed.sourceSha,
  ]);
  const digest = createHash('sha256').update(canonical).digest('hex');
  return `ctr:${IDEMPOTENCY_KEY_VERSION}:${digest}`;
}
