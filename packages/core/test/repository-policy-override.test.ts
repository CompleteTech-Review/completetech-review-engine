import { describe, expect, it } from 'vitest';
import { resolveRepositoryPolicyOverride } from '../src/repository-policy-override.js';

const file = {
  schemaVersion: 1,
  agents: ['security'],
  thresholds: {
    minimumConfidence: 0.8,
    maxInlineComments: 5,
    requireVerifier: true,
    allowedProviders: ['a', 'b'],
    maxReviewUnits: 10,
  },
};
const resolve = (override: unknown, base: unknown = file) =>
  resolveRepositoryPolicyOverride(base, 'base-1', [], override, 'server-1');

describe('file and server override composition', () => {
  it('applies tightening and equal values and adds mandatory agents', () => {
    const result = resolve({
      agents: ['reliability'],
      thresholds: { minimumConfidence: 0.9, maxInlineComments: 5, allowedProviders: ['a'] },
    });
    expect(result.values.minimumConfidence).toBe(0.9);
    expect(result.values.allowedProviders).toEqual(['a']);
    expect(result.values.mandatoryAgents).toEqual(['security', 'reliability']);
    expect(result.conflicts).toEqual([]);
  });

  it('reports each rejected relaxation and retains the file value while applying safe fields', () => {
    const result = resolve({
      thresholds: {
        minimumConfidence: 0.7,
        maxInlineComments: 7,
        requireVerifier: false,
        allowedProviders: ['a', 'c'],
        maxReviewUnits: 11,
        requireDataIsolation: true,
      },
    });
    expect(result.values).toMatchObject({ ...file.thresholds, requireDataIsolation: true });
    expect(result.conflicts).toEqual([
      { field: 'minimumConfidence', baseValue: 0.8, serverValue: 0.7, effectiveValue: 0.8 },
      { field: 'maxInlineComments', baseValue: 5, serverValue: 7, effectiveValue: 5 },
      { field: 'requireVerifier', baseValue: true, serverValue: false, effectiveValue: true },
      { field: 'maxReviewUnits', baseValue: 10, serverValue: 11, effectiveValue: 10 },
      {
        field: 'allowedProviders',
        baseValue: ['a', 'b'],
        serverValue: ['a', 'c'],
        effectiveValue: ['a', 'b'],
      },
    ]);
  });

  it('checks evidence and severity against the effective inherited floor', () => {
    const result = resolveRepositoryPolicyOverride(
      { schemaVersion: 1 },
      'base',
      [
        {
          scope: 'organization',
          version: 'org',
          values: { minimumEvidenceLevel: 'test_reproduced', minimumSeverity: 'blocker' },
        },
      ],
      { thresholds: { minimumEvidenceLevel: 'static_tool', minimumSeverity: 'high' } },
      'server',
    );
    expect(result.conflicts.map((conflict) => conflict.field)).toEqual([
      'minimumEvidenceLevel',
      'minimumSeverity',
    ]);
    expect(result.values.minimumEvidenceLevel).toBe('test_reproduced');
    expect(result.values.minimumSeverity).toBe('blocker');
  });

  it('re-evaluates an override when the base file becomes stricter', () => {
    expect(resolve({ thresholds: { minimumConfidence: 0.9 } }).conflicts).toEqual([]);
    const next = resolve(
      { thresholds: { minimumConfidence: 0.9 } },
      { ...file, thresholds: { ...file.thresholds, minimumConfidence: 0.95 } },
    );
    expect(next.values.minimumConfidence).toBe(0.95);
    expect(next.conflicts).toHaveLength(1);
  });

  it('rejects unsupported fields, malformed inputs and invalid provenance', () => {
    for (const override of [
      { paths: { include: ['**'], exclude: [] } },
      { thresholds: { maxReviewUnits: null } },
      { thresholds: { missing: true } },
      null,
    ]) {
      expect(() => resolve(override)).toThrow();
    }
    expect(() => resolveRepositoryPolicyOverride(file, 'base', [], {}, '')).toThrow();
    expect(() => resolve({}, { schemaVersion: 2 })).toThrow();
  });
});
