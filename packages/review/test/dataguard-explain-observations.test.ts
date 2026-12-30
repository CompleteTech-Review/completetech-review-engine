import { describe, expect, it } from 'vitest';
import { assessDataGuardExplainObservations } from '../src/dataguard-explain-observations.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const observation = {
  evidenceRef: 'plan-1',
  queryIdentity: 'query-1',
  migrationRevision: 'b'.repeat(40),
  fixtureId: 'fixture-1',
  headSha: scope.headSha,
  plan: 'estimated' as 'estimated' | 'executed',
  signals: ['sequential-scan'] as const,
};
const binding = {
  queryIdentity: observation.queryIdentity,
  migrationRevision: observation.migrationRevision,
  fixtureId: observation.fixtureId,
  findingId: finding.id,
  headSha: scope.headSha,
  outcome: 'reproduced' as 'reproduced' | 'passed' | 'inconclusive',
  executionVerified: false,
};
const assess = (observations = [observation], bindings = [binding], complete = true) =>
  assessDataGuardExplainObservations({ scope, finding, complete, observations, bindings });

describe('DataGuard EXPLAIN observations', () => {
  it('accepts a matched estimate as test evidence, never runtime evidence', () => {
    expect(assess()).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['plan-1'] });
    expect(
      assess([{ ...observation, plan: 'executed' }], [{ ...binding, executionVerified: true }])
        .evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('does not bind a different query merely because its migration is the same', () => {
    expect(assess([{ ...observation, queryIdentity: 'different-query' }]).evidenceLevel).toBe(
      'static_tool',
    );
  });

  it('requires exact current head scope for observations and bindings', () => {
    for (const change of [
      { observations: [{ ...observation, headSha: 'c'.repeat(40) }] },
      { bindings: [{ ...binding, headSha: 'c'.repeat(40) }] },
    ]) {
      expect(() =>
        assessDataGuardExplainObservations({
          scope,
          finding,
          complete: true,
          observations: change.observations ?? [observation],
          bindings: change.bindings ?? [binding],
        }),
      ).toThrow('DataGuard EXPLAIN scope mismatch');
    }
  });

  it('requires explicit execution confirmation and a reproducing outcome for runtime level', () => {
    for (const candidate of [
      { observation: { ...observation, plan: 'executed' as const }, binding },
      {
        observation: { ...observation, plan: 'executed' as const },
        binding: { ...binding, executionVerified: true, outcome: 'inconclusive' as const },
      },
      {
        observation: { ...observation, plan: 'estimated' as const },
        binding: { ...binding, executionVerified: true },
      },
    ]) {
      expect(assess([candidate.observation], [candidate.binding]).evidenceLevel).toBe(
        candidate.binding.outcome === 'reproduced' ? 'test_reproduced' : 'static_tool',
      );
    }
  });

  it('does not bind a finding mismatch and reports incomplete collection', () => {
    expect(assess([observation], [{ ...binding, findingId: 'other-finding' }]).evidenceLevel).toBe(
      'static_tool',
    );
    const partial = assess([], [], false);
    expect(partial.card).toContain('availability is unknown');
    expect(partial.summary).toContain('snapshot is incomplete');
  });

  it('rejects SQL, bind values, unrestricted plan text and unknown observation fields', () => {
    for (const unsafe of [
      { ...observation, sql: 'select secret from accounts' },
      { ...observation, bindValues: ['sensitive'] },
      { ...observation, planText: 'Seq Scan on accounts' },
      { ...observation, plan: 'Seq Scan on accounts' },
      { ...observation, signals: ['select * from accounts'] },
    ]) {
      expect(() => assess([unsafe as typeof observation])).toThrow();
    }
  });
});
