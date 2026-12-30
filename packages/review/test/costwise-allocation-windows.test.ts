import { describe, expect, it } from 'vitest';
import { evaluateCostWiseAllocationWindows } from '../src/costwise-allocation-windows.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const window = {
  cluster: 'cluster-a',
  namespace: 'payments',
  workload: 'worker',
  windowStart: '2026-01-01T00:00:00Z',
  windowEnd: '2026-01-01T01:00:00Z',
  costUnit: 'USD',
};
const finding = {
  ...scope,
  id: 'finding-1',
  evidenceLevel: 'static_tool' as const,
  ...window,
  source: 'test' as const,
  outcome: 'confirmed' as const,
};
const observation = { id: 'observation-1', ...window };
const input = (
  observations: (typeof observation)[],
  findings: Array<
    Omit<typeof finding, 'outcome'> & {
      outcome: 'confirmed' | 'not-confirmed' | 'inconclusive';
    }
  > = [finding],
) => ({
  scope,
  complete: true as const,
  findings,
  observations,
});

describe('CostWise OpenCost allocation windows', () => {
  it('matches only identical windows and resource scope', () => {
    expect(evaluateCostWiseAllocationWindows(input([observation])).findings[0]?.evidenceLevel).toBe(
      'test_reproduced',
    );
    for (const change of [
      { windowStart: '2026-01-01T00:30:00Z' },
      { windowEnd: '2026-01-01T01:30:00Z' },
      { cluster: 'cluster-b' },
      { namespace: 'other' },
      { workload: 'worker-other' },
      { costUnit: 'EUR' },
    ]) {
      const result = evaluateCostWiseAllocationWindows(input([{ ...observation, ...change }]));
      expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
      expect(result.findings[0]?.card).toContain('No matching CI evidence');
    }
  });

  it('does not correlate similarly named workloads in different namespaces', () => {
    const result = evaluateCostWiseAllocationWindows(
      input([{ ...observation, namespace: 'default' }]),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('preserves distinct observation IDs and rejects duplicate observations', () => {
    const result = evaluateCostWiseAllocationWindows(
      input([observation, { ...observation, id: 'observation-2' }]),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(() => evaluateCostWiseAllocationWindows(input([observation, observation]))).toThrow();
  });

  it('requires exact current review scope and rejects invalid windows without exposing data', () => {
    expect(() =>
      evaluateCostWiseAllocationWindows({
        ...input([observation]),
        scope: { ...scope, repositoryId: 3 },
      }),
    ).toThrow('Allocation comparison scope mismatch');
    expect(() =>
      evaluateCostWiseAllocationWindows(
        input([{ ...observation, windowEnd: '2025-12-31T23:00:00Z' }]),
      ),
    ).toThrow('Invalid allocation window');
    expect(() =>
      evaluateCostWiseAllocationWindows(input([{ ...observation, windowStart: 'not-a-date' }])),
    ).toThrow('Invalid CostWise allocation comparison input');
  });

  it('uses caller-attested outcomes and leaves amount thresholds to the caller', () => {
    const negative = evaluateCostWiseAllocationWindows(
      input([observation], [{ ...finding, outcome: 'not-confirmed' }]),
    );
    expect(negative.findings[0]?.evidenceLevel).toBe('static_tool');
    const inconclusive = evaluateCostWiseAllocationWindows(
      input([observation], [{ ...finding, outcome: 'inconclusive' }]),
    );
    expect(inconclusive.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('reports a complete empty snapshot through the existing evaluator', () => {
    const result = evaluateCostWiseAllocationWindows(input([]));
    expect(result.summary).toBe('No CI evidence is available for this head.');
    expect(result.findings[0]?.card).toBe('No CI evidence is available for this head.');
  });
});
