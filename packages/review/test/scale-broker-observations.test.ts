import { describe, expect, it } from 'vitest';
import { assessScaleArchitectBrokerObservations as assess } from '../src/scale-broker-observations.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const brokerScope = (name: string) => ({ broker: 'rabbit', queue: { namespace: 'orders', name } });
const observation = (queue: string, extra: Record<string, unknown> = {}) => ({
  ...scope,
  brokerScope: brokerScope(queue),
  diagnosticId: 'consumer-lag-high',
  tool: 'broker-diagnostics',
  tier: 1,
  source: 'test',
  outcome: 'reproduced',
  evidenceRef: `report-${queue}`,
  ...extra,
});
const link = (queue: string, findingId = finding.id, extra: Record<string, unknown> = {}) => ({
  ...scope,
  brokerScope: brokerScope(queue),
  diagnosticId: 'consumer-lag-high',
  findingId,
  ...extra,
});
const run = (observations: unknown[], findingLinks: unknown[], complete = true) =>
  assess({ scope, finding, observations, findingLinks, complete });

describe('ScaleArchitect broker observation adapter', () => {
  it('joins exact diagnostic identity within queue scope when queue labels match', () => {
    const result = run([observation('queue-a'), observation('queue-b')], [link('queue-b')]);
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['report-queue-b'],
    });
  });

  it('does not promote an observation with ambiguous independently verified links', () => {
    const result = run([observation('queue-a')], [link('queue-a'), link('queue-a', 'finding-2')]);
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(result.card).toContain('CI evidence is available, but none reproduces this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('rejects stale observation heads and does not match stale links', () => {
    expect(() =>
      run([observation('queue-a', { headSha: 'b'.repeat(40) })], [link('queue-a')]),
    ).toThrow('ScaleArchitect evidence scope mismatch');
    const staleLink = link('queue-a', finding.id, { headSha: 'b'.repeat(40) });
    const result = run([observation('queue-a')], [staleLink]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.card).toContain('none reproduces');
  });

  it('keeps unrelated observations from promoting the finding', () => {
    const result = run([observation('queue-a')], [link('queue-other')]);
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(result.summary).toContain('none reproduces');
  });

  it('binds runtime source and reproduced outcome from the observation', () => {
    const result = run(
      [observation('queue-a', { source: 'runtime', outcome: 'reproduced' })],
      [link('queue-a')],
    );
    expect(result).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['report-queue-a'],
    });
    const passed = run(
      [observation('queue-a', { source: 'runtime', outcome: 'passed' })],
      [link('queue-a')],
    );
    expect(passed.evidenceLevel).toBe('model_inferred');
  });

  it('reports complete absence plainly and keeps existing evidence-without-match wording', () => {
    const absent = run([], []);
    expect(absent.card).toBe('No CI evidence is available for this review.');
    expect(absent.summary).toBe(absent.card);
    const unmatched = run([observation('queue-a')], []);
    expect(unmatched.card).toContain('CI evidence is available, but none reproduces this finding.');
    expect(unmatched.summary).toBe(unmatched.card);
  });
});
