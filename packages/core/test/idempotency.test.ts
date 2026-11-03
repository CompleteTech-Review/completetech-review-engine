import { describe, expect, it } from 'vitest';
import {
  IdempotencyKeySchema,
  PersistedIdempotencyKeySchema,
  deriveIdempotencyKey,
  parseIdempotencyKey,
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

  it('matches the fixed golden vector', () => {
    expect(
      deriveIdempotencyKey({
        tenantId: 't',
        runId: 'r',
        deliveryId: 'd',
        sourceSha: 'a'.repeat(40),
      }),
    ).toBe('ctr:1:7fe98eed53d320348d155cf7f6658a8219a792ae5384466b3f8469d758c79883');
  });

  it('reads persisted keys from any derivation version', () => {
    const v1 = `ctr:1:${'a'.repeat(64)}`;
    const v2 = `ctr:2:${'b'.repeat(64)}`;
    expect(parseIdempotencyKey(v1)).toEqual({ version: 1, digest: 'a'.repeat(64) });
    expect(parseIdempotencyKey(v2)).toEqual({ version: 2, digest: 'b'.repeat(64) });
    expect(PersistedIdempotencyKeySchema.parse(v2)).toBe(v2);
    expect(() => IdempotencyKeySchema.parse(v2)).toThrow();
    expect(() => parseIdempotencyKey(`ctr:0:${'a'.repeat(64)}`)).toThrow();
    expect(() => parseIdempotencyKey('ctr:1:short')).toThrow();
    expect(() => parseIdempotencyKey(`ctr:1234567890:${'a'.repeat(64)}`)).toThrow();
  });
});
