import { describe, expect, it } from 'vitest';
import { observeIngressDatabase } from '../src/ingress-observer.js';

describe('optional fixed-label ingress observation', () => {
  it('ignores absent, throwing and asynchronously rejecting observers', async () => {
    const observed: unknown[] = [];
    expect(() =>
      observeIngressDatabase(undefined, 'tenant_checkout', 'ok', performance.now()),
    ).not.toThrow();
    observeIngressDatabase(
      () => {
        throw new Error('private');
      },
      'tenant_checkout',
      'unavailable',
      performance.now(),
    );
    observeIngressDatabase(
      () => Promise.reject(new Error('private')),
      'metadata_query',
      'unavailable',
      performance.now(),
    );
    observeIngressDatabase(
      (event) => {
        observed.push(event);
      },
      'tenant_transaction',
      'ok',
      performance.now(),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(observed).toHaveLength(1);
    expect(observed[0]).toEqual({
      stage: 'tenant_transaction',
      outcome: 'ok',
      durationMs: expect.any(Number),
    });
  });
});
