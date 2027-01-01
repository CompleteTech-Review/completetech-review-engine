import { describe, expect, it } from 'vitest';
import { reportRetryClassificationCoverage } from '../src/retry-classification-coverage.js';

const policySource = (revision: string, path: string, line: number) => ({
  repository: 'repo',
  revision,
  path,
  line,
});
const taxonomySource = (revision: string, line: number) =>
  policySource(revision, 'src/errors.ts', line);
const project = (input: object) => reportRetryClassificationCoverage(input as never);

describe('retry classification coverage', () => {
  it('reports an absent entry only for a complete matching repository revision', () => {
    const result = project({
      policies: [
        { source: policySource('r1', 'src/a.ts', 3), retryOn: ['SHARED'] },
        { source: policySource('r2', 'src/b.ts', 7), retryOn: ['SHARED'] },
      ],
      classifications: [{ source: taxonomySource('r2', 9), error: 'SHARED', kind: 'retryable' }],
      taxonomies: [
        { repository: 'repo', revision: 'r1', complete: true },
        { repository: 'repo', revision: 'r2', complete: true },
      ],
    });
    expect(result.observations).toEqual([
      {
        repository: 'repo',
        revision: 'r1',
        error: 'SHARED',
        policySource: policySource('r1', 'src/a.ts', 3),
        status: 'missing-taxonomy-entry',
        classificationSources: [],
      },
      {
        repository: 'repo',
        revision: 'r2',
        error: 'SHARED',
        policySource: policySource('r2', 'src/b.ts', 7),
        status: 'classified-retryable',
        classificationSources: [taxonomySource('r2', 9)],
      },
    ]);
  });

  it('retains repeated references and their policy locations', () => {
    const result = project({
      policies: [
        { source: policySource('r1', 'src/z.ts', 8), retryOn: ['GAP'] },
        { source: policySource('r1', 'src/a.ts', 4), retryOn: ['GAP', 'GAP'] },
      ],
      classifications: [],
      taxonomies: [{ repository: 'repo', revision: 'r1', complete: true }],
    });
    expect(result.observations.map((item) => [item.error, item.policySource, item.status])).toEqual(
      [
        ['GAP', policySource('r1', 'src/a.ts', 4), 'missing-taxonomy-entry'],
        ['GAP', policySource('r1', 'src/a.ts', 4), 'missing-taxonomy-entry'],
        ['GAP', policySource('r1', 'src/z.ts', 8), 'missing-taxonomy-entry'],
      ],
    );
  });

  it('distinguishes incomplete evidence, absent coordinates and explicit unknown', () => {
    const result = project({
      policies: [
        { source: policySource('r1', 'src/partial.ts', 2), retryOn: ['PARTIAL'] },
        { retryOn: ['NO_SOURCE'] },
        { source: policySource('r1', 'src/unknown.ts', 5), retryOn: ['UNKNOWN'] },
      ],
      classifications: [
        { source: taxonomySource('r1', 10), error: 'UNKNOWN', kind: 'unknown' },
        { error: 'NO_SOURCE', kind: 'retryable' },
      ],
      taxonomies: [{ repository: 'repo', revision: 'r1', complete: false }],
    });
    expect(result.observations.map((item) => [item.error, item.status])).toEqual([
      ['NO_SOURCE', 'incomplete-evidence'],
      ['PARTIAL', 'incomplete-evidence'],
      ['UNKNOWN', 'incomplete-evidence'],
    ]);
    const explicitUnknown = project({
      policies: [{ source: policySource('r1', 'src/unknown.ts', 5), retryOn: ['UNKNOWN'] }],
      classifications: [{ source: taxonomySource('r1', 10), error: 'UNKNOWN', kind: 'unknown' }],
      taxonomies: [{ repository: 'repo', revision: 'r1', complete: true }],
    });
    expect(explicitUnknown.observations[0]?.status).toBe('unknown-classification');
  });

  it('reports contradictory declarations and keeps terminal classifications visible', () => {
    const result = project({
      policies: [{ source: policySource('r1', 'src/policy.ts', 6), retryOn: ['MIXED', 'STOP'] }],
      classifications: [
        { source: taxonomySource('r1', 11), error: 'MIXED', kind: 'retryable' },
        { source: taxonomySource('r1', 12), error: 'MIXED', kind: 'terminal' },
        { source: taxonomySource('r1', 13), error: 'STOP', kind: 'terminal' },
      ],
      taxonomies: [{ repository: 'repo', revision: 'r1', complete: true }],
    });
    expect(result.observations.map((item) => item.status)).toEqual([
      'contradictory-classifications',
      'classified-terminal',
    ]);
    expect(result.observations[0]?.classificationSources).toEqual([
      taxonomySource('r1', 11),
      taxonomySource('r1', 12),
    ]);
  });

  it('is deterministic across policy order and does not mutate normalized inputs', () => {
    const policies = [
      { source: policySource('r1', 'src/z.ts', 8), retryOn: ['B', 'A'] },
      { source: policySource('r1', 'src/a.ts', 4), retryOn: ['C'] },
    ];
    const input = {
      policies,
      classifications: [{ source: taxonomySource('r1', 9), error: 'A', kind: 'retryable' }],
      taxonomies: [{ repository: 'repo', revision: 'r1', complete: true }],
    };
    const before = structuredClone(input);
    expect(project(input)).toEqual(project({ ...input, policies: [...policies].reverse() }));
    expect(input).toEqual(before);
  });

  it('rejects malformed and oversized inputs', () => {
    expect(() =>
      project({
        policies: [{ source: policySource('r1', '../secret', 1), retryOn: ['A'] }],
        classifications: [],
        taxonomies: [],
      }),
    ).toThrow('invalid retry classification coverage input');
    expect(() =>
      project({
        policies: [{ source: policySource('r1', 'src/a.ts', 1), retryOn: Array(1001).fill('A') }],
        classifications: [],
        taxonomies: [],
      }),
    ).toThrow();
  });
});
