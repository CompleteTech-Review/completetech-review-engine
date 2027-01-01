import { describe, expect, it } from 'vitest';
import { reviewCacheEntrySizeCoverage } from '../src/cache-entry-size-coverage.js';

const ceiling = (bytes: unknown, overrides: Record<string, unknown> = {}) => ({
  environment: 'prod',
  namespace: 'review',
  cache: 'entries',
  bound: { state: 'known', bytes },
  unit: 'bytes',
  accounting: 'encoded-entry',
  source: { file: 'cache.yaml', line: 4 },
  ...overrides,
});
const producer = (name: string, bytes: unknown, overrides: Record<string, unknown> = {}) => ({
  environment: 'prod',
  namespace: 'review',
  cache: 'entries',
  producer: name,
  configuration: `${name}-config`,
  maximumEncodedBytes: { state: 'known', bytes },
  unit: 'bytes',
  accounting: 'encoded-entry',
  source: { file: 'producer.yaml', line: 9 },
  ...overrides,
});
const run = (ceilings: unknown[], producers: unknown[]) =>
  reviewCacheEntrySizeCoverage({ ceilings, producers }).observations;

describe('offline cache entry size coverage', () => {
  it('reports equality and newly exceeded producer maxima with coordinates', () => {
    expect(run([ceiling(128)], [producer('encoder', 128)])[0]).toMatchObject({
      code: 'at-limit',
      producer: 'encoder',
      configuration: 'encoder-config',
      producerMaximumBytes: 128,
      ceilingBytes: 128,
      evidenceLevel: 'model_inferred',
      sources: [
        { role: 'ceiling', file: 'cache.yaml', line: 4 },
        { role: 'producer', file: 'producer.yaml', line: 9 },
      ],
    });
    expect(run([ceiling(128)], [producer('encoder', 129)])[0]).toMatchObject({
      code: 'exceeded-limit',
      producerTotalBytes: 129,
      ceilingTotalBytes: 128,
    });
    expect(run([ceiling(128)], [producer('encoder', 127)])).toEqual([]);
  });

  it('includes supplied overhead in both totals and detects an overhead tipping point', () => {
    const shared = { accounting: 'encoded-entry-plus-overhead' };
    expect(
      run(
        [ceiling(100, { ...shared, overheadBytes: 10 })],
        [producer('encoder', 100, { ...shared, overheadBytes: 10 })],
      )[0],
    ).toMatchObject({ code: 'at-limit', producerTotalBytes: 110, ceilingTotalBytes: 110 });
    expect(
      run(
        [ceiling(100, { ...shared, overheadBytes: 10 })],
        [producer('encoder', 101, { ...shared, overheadBytes: 10 })],
      )[0],
    ).toMatchObject({ code: 'exceeded-limit', producerTotalBytes: 111, ceilingTotalBytes: 110 });
  });

  it('keeps namespace identities separate and evaluates each producer sharing a cache', () => {
    const observations = run(
      [ceiling(10), ceiling(100, { namespace: 'other' })],
      [producer('small', 10), producer('large', 11), producer('other', 99, { namespace: 'other' })],
    );
    expect(observations.map(({ producer: name, code }) => [name, code])).toEqual([
      ['large', 'exceeded-limit'],
      ['small', 'at-limit'],
    ]);
  });

  it('leaves absent, unset, unknown and dynamic bounds unresolved', () => {
    expect(run([], [producer('missing', 1)])[0]).toMatchObject({
      code: 'unresolved',
      reason: 'missing-ceiling',
      producer: 'missing',
    });
    expect(
      run([ceiling(undefined, { bound: { state: 'unset' } })], [producer('unset', 1)])[0],
    ).toMatchObject({ code: 'unresolved', reason: 'missing-ceiling' });
    expect(
      run([ceiling(undefined, { bound: { state: 'unknown' } })], [producer('unknown', 1)])[0],
    ).toMatchObject({ code: 'unresolved', reason: 'unknown-ceiling' });
    expect(
      run(
        [ceiling(10)],
        [producer('dynamic', undefined, { maximumEncodedBytes: { state: 'dynamic' } })],
      )[0],
    ).toMatchObject({ code: 'unresolved', reason: 'dynamic-encoding' });
  });

  it('marks incompatible units and accounting conventions unresolved', () => {
    expect(run([ceiling(10, { unit: 'KiB' })], [producer('unit', 10)])[0]).toMatchObject({
      code: 'unresolved',
      reason: 'incompatible-unit',
    });
    expect(
      run(
        [ceiling(10)],
        [producer('accounting', 10, { accounting: 'encoded-entry-plus-overhead' })],
      )[0],
    ).toMatchObject({
      code: 'unresolved',
      reason: 'incompatible-accounting',
    });
  });

  it('does not compare invalid values or overflowing sums', () => {
    expect(run([ceiling(10)], [producer('bad', -1)])[0]).toMatchObject({
      code: 'unresolved',
      reason: 'unknown-producer-bound',
    });
    expect(
      run(
        [
          ceiling(Number.MAX_SAFE_INTEGER, {
            accounting: 'encoded-entry-plus-overhead',
            overheadBytes: 1,
          }),
        ],
        [producer('overflow', 1, { accounting: 'encoded-entry-plus-overhead' })],
      )[0],
    ).toMatchObject({ code: 'unresolved', reason: 'arithmetic-overflow' });
  });

  it('rejects oversized inventories, malformed identities, and unexpected keys', () => {
    expect(() =>
      run(
        [],
        Array.from({ length: 1001 }, (_, i) => producer(`p${i}`, 1)),
      ),
    ).toThrow('invalid normalized cache entry size input');
    expect(() => run([ceiling(1, { namespace: 'bad namespace' })], [])).toThrow();
    expect(() =>
      reviewCacheEntrySizeCoverage({ ceilings: [], producers: [], extra: true }),
    ).toThrow();
  });
});
