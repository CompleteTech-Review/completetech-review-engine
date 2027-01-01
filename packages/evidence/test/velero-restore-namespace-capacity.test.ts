import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreNamespaceCapacity as review,
  type VeleroRestoreNamespaceCapacityInput,
} from '../src/velero-restore-namespace-capacity.js';

const src = (line: number) => ({ file: 'restore/plan.yaml', line });
const claim = (
  sourceNamespace: string,
  claimName: string,
  requestedBytes?: number,
  storageClass = 'fast',
) => ({
  sourceNamespace,
  claimName,
  storageClass,
  ...(requestedBytes === undefined ? {} : { requestedBytes }),
  source: src(sourceNamespace === 'alpha' ? 1 : 2),
});
const mapping = (sourceNamespace: string, restoreNamespace = 'target') => ({
  sourceNamespace,
  restoreNamespace,
  source: src(10),
});
const quota = (namespace = 'target', storageClass = 'fast', remainingBytes = 100) => ({
  namespace,
  storageClass,
  remainingBytes,
  source: src(20),
});
const input = (
  patch: Partial<VeleroRestoreNamespaceCapacityInput> = {},
): VeleroRestoreNamespaceCapacityInput => ({
  claims: [claim('alpha', 'data', 60), claim('beta', 'data', 60)],
  mappings: [mapping('alpha'), mapping('beta')],
  quotas: [quota()],
  ...patch,
});

describe('reviewVeleroRestoreNamespaceCapacity', () => {
  it('detects aggregate excess for individually fitting claims remapped to one namespace', () => {
    expect(review(input()).checks[0]).toMatchObject({
      status: 'exceeds',
      requestedBytes: 120,
      remainingBytes: 100,
      shortfallBytes: 20,
      claims: [
        { sourceNamespace: 'alpha', claimName: 'data' },
        { sourceNamespace: 'beta', claimName: 'data' },
      ],
      evidenceLevel: 'model_inferred',
    });
  });
  it('keeps separate destinations separate and exact quota fits', () => {
    const separate = input({
      mappings: [mapping('alpha', 'one'), mapping('beta', 'two')],
      quotas: [quota('one'), quota('two')],
    });
    expect(review(separate).checks.map((c) => c.status)).toEqual(['fits', 'fits']);
    expect(
      review(input({ claims: [claim('alpha', 'data', 100)], mappings: [mapping('alpha')] }))
        .checks[0],
    ).toMatchObject({ status: 'fits', requestedBytes: 100 });
  });
  it('deduplicates shared references by source namespace and claim identity', () => {
    expect(
      review(
        input({
          claims: [
            claim('alpha', 'data', 60),
            claim('alpha', 'data', 60),
            claim('beta', 'data', 60),
          ],
        }),
      ).checks[0],
    ).toMatchObject({
      requestedBytes: 120,
      claims: [{ sourceNamespace: 'alpha' }, { sourceNamespace: 'beta' }],
    });
  });
  it('keeps incomplete sizes and conflicting claim records inconclusive', () => {
    expect(
      review(input({ claims: [claim('alpha', 'data'), claim('beta', 'data', 60)] })).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-size' });
    expect(
      review(
        input({
          claims: [
            claim('alpha', 'data', 60),
            claim('alpha', 'data', 70),
            claim('beta', 'data', 60),
          ],
        }),
      ).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'conflicting-claim' });
  });
  it('reports missing and conflicting quota evidence as unknown', () => {
    expect(review(input({ quotas: [] })).checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-quota',
    });
    expect(
      review(input({ quotas: [quota(), quota('target', 'fast', 90)] })).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'conflicting-quota' });
  });
  it('treats one source namespace mapped to multiple destinations as inconclusive', () => {
    expect(
      review(
        input({
          claims: [claim('alpha', 'data', 60)],
          mappings: [mapping('alpha', 'one'), mapping('alpha', 'two')],
          quotas: [quota('one'), quota('two')],
        }),
      ).checks,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'unknown', reason: 'destination-collision' }),
      ]),
    );
  });
});
