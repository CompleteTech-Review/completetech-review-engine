import { describe, expect, it } from 'vitest';
import { evaluateCostWiseAggregateBinding } from '../src/costwise-aggregate-binding.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { ...scope, id: 'finding-a', evidenceLevel: 'static_tool' as const };
const observationBase = {
  ...scope,
  id: 'measurement-a',
  tool: 'opencost' as const,
  measurementScope: 'cluster/team-a',
  period: { start: '2026-01-01T00:00:00Z', end: '2026-01-02T00:00:00Z' },
  unit: 'USD',
  value: 12.5,
  findingId: 'finding-a',
  reviewedRevision: scope.headSha,
  outcome: 'confirmed' as const,
};
type Observation = Omit<typeof observationBase, 'tool' | 'findingId' | 'outcome'> & {
  tool: 'opencost' | 'resource-profiler';
  findingId: string | null;
  outcome: 'confirmed' | 'not-confirmed' | 'inconclusive';
};
const observation: Observation = observationBase;
const evaluate = (observations: Observation[]) =>
  evaluateCostWiseAggregateBinding({ scope, complete: true, findings: [finding], observations });

describe('CostWise aggregate binding', () => {
  it('promotes only an explicitly confirmed, bound observation', () => {
    expect(evaluate([observation]).findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(
      evaluate([{ ...observation, tool: 'resource-profiler' }]).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('keeps unassociated measurements contextual and never treats price movement as confirmation', () => {
    for (const item of [
      { ...observation, findingId: null },
      { ...observation, findingId: 'other' },
      { ...observation, outcome: 'not-confirmed' as const },
      { ...observation, outcome: 'inconclusive' as const },
    ]) {
      const result = evaluate([item]);
      expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
      expect(result.findings[0]?.card).toBe(
        item.findingId === null || item.findingId === 'other'
          ? 'No matching CI evidence for this finding.'
          : 'Matching CI evidence is available for this finding.',
      );
    }
  });

  it('keeps same-named resources in distinct measurement scopes separate', () => {
    const otherScope = { ...observation, id: 'measurement-b', measurementScope: 'cluster/team-b' };
    expect(evaluate([observation, otherScope]).findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(() =>
      evaluate([{ ...observation, id: observation.id } as typeof observation, observation]),
    ).toThrow();
  });

  it('rejects finding and measurement bindings to another installation, repository, or revision', () => {
    for (const badFinding of [
      { ...finding, installationId: 3 },
      { ...finding, repositoryId: 3 },
      { ...finding, headSha: 'b'.repeat(40) },
    ])
      expect(() =>
        evaluateCostWiseAggregateBinding({
          scope,
          complete: true,
          findings: [badFinding],
          observations: [],
        }),
      ).toThrow();

    for (const badObservation of [
      { ...observation, installationId: 3 },
      { ...observation, repositoryId: 3 },
      { ...observation, headSha: 'b'.repeat(40) },
      { ...observation, reviewedRevision: 'b'.repeat(40) },
    ])
      expect(() => evaluate([badObservation])).toThrow();
  });

  it('rejects invalid periods, mismatched units or periods, duplicate references, and raw billing fields', () => {
    for (const bad of [
      { ...observation, period: { start: observation.period.end, end: observation.period.start } },
      { ...observation, unit: '' },
      { ...observation, unit: 'USD', accountId: 'raw-account' },
      { ...observation, unit: 'USD', invoiceNumber: 'raw-invoice' },
    ])
      expect(() => evaluate([bad] as never)).toThrow();
    for (const mismatch of [
      { ...observation, id: 'measurement-b', unit: 'hours' },
      {
        ...observation,
        id: 'measurement-b',
        period: { start: '2026-01-02T00:00:00Z', end: '2026-01-03T00:00:00Z' },
      },
    ])
      expect(() => evaluate([observation, mismatch])).toThrow();
    expect(() => evaluate([observation, { ...observation }])).toThrow();
    expect(() =>
      evaluateCostWiseAggregateBinding({
        scope,
        complete: false,
        findings: [finding],
        observations: [],
      } as never),
    ).toThrow();
  });

  it('accepts a complete empty inventory and preserves negative and inconclusive outcomes', () => {
    expect(
      evaluateCostWiseAggregateBinding({
        scope,
        complete: true,
        findings: [finding],
        observations: [],
      }).summary,
    ).toContain('No CI evidence');
    expect(evaluate([{ ...observation, outcome: 'inconclusive' }]).findings[0]?.evidenceLevel).toBe(
      'static_tool',
    );
  });
});
