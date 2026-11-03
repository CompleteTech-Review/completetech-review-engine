import { describe, expect, it } from 'vitest';
import {
  IdempotencyKeySchema,
  deriveIdempotencyKey,
  type IdempotencyKeyInput,
} from '../src/index.js';

const sourceSha = 'a'.repeat(40);

function input(overrides: Partial<IdempotencyKeyInput> = {}): IdempotencyKeyInput {
  return {
    tenantId: 'tenant-1',
    runId: 'run-1',
    deliveryId: 'delivery-1',
    sourceSha,
    ...overrides,
  };
}

describe('idempotency keys', () => {
  it('derives a stable versioned key for the same inputs', () => {
    const first = deriveIdempotencyKey(input());
    const second = deriveIdempotencyKey(input());
    expect(first).toBe(second);
    expect(IdempotencyKeySchema.parse(first)).toBe(first);
    expect(first).toMatch(/^ctr:1:[0-9a-f]{64}$/);
  });

  it.each([
    ['tenantId', 'tenant-2'],
    ['runId', 'run-2'],
    ['deliveryId', 'delivery-2'],
    ['sourceSha', 'b'.repeat(40)],
  ] as const)('changes when %s changes', (field, value) => {
    expect(deriveIdempotencyKey(input({ [field]: value }))).not.toBe(deriveIdempotencyKey(input()));
  });

  it('does not collide when identifiers contain delimiters', () => {
    const left = deriveIdempotencyKey(input({ tenantId: 'a:b', runId: 'c' }));
    const right = deriveIdempotencyKey(input({ tenantId: 'a', runId: 'b:c' }));
    expect(left).not.toBe(right);
  });

  it('rejects malformed and oversized identifiers', () => {
    expect(() => deriveIdempotencyKey(input({ tenantId: '' }))).toThrow();
    expect(() => deriveIdempotencyKey(input({ runId: 'x'.repeat(201) }))).toThrow();
    expect(() => deriveIdempotencyKey(input({ sourceSha: 'main' }))).toThrow();
    expect(() => deriveIdempotencyKey({ ...input(), extra: true } as never)).toThrow();
  });
});
