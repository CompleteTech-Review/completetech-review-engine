import { describe, expect, it } from 'vitest';
import { selectResilienceGuardCiAttemptEvidence } from '../src/resilience-selected-experiment-attempt.js';

const scope = { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const observation = (
  experimentId: string,
  attemptId: string,
  options: Record<string, unknown> = {},
) => ({
  ...scope,
  experimentId,
  checkId: 'shared-check',
  attemptId,
  checkName: 'network-resilience',
  tool: 'chaos-mesh' as const,
  origin: 'action' as const,
  tier: 1 as const,
  source: 'test' as const,
  status: 'reproduced' as const,
  evidenceRef: `opaque-${experimentId}-${attemptId}`,
  ...options,
});
const base = {
  scope,
  finding,
  discoveryComplete: true,
  links: [
    { experimentId: 'experiment-a', checkId: 'shared-check', findingId: finding.id },
    { experimentId: 'experiment-b', checkId: 'shared-check', findingId: finding.id },
  ],
};

describe('selected ResilienceGuard experiment attempts', () => {
  it('binds selections to experiment and check when check IDs are shared', () => {
    const result = selectResilienceGuardCiAttemptEvidence({
      ...base,
      selections: [
        { experimentId: 'experiment-a', checkId: 'shared-check', attemptId: 'a-pass' },
        { experimentId: 'experiment-b', checkId: 'shared-check', attemptId: 'b-fail' },
      ],
      observations: [
        observation('experiment-a', 'a-pass', { status: 'passed', evidenceRef: 'opaque-pass' }),
        observation('experiment-a', 'a-old-fail'),
        observation('experiment-b', 'b-fail', { evidenceRef: 'opaque-selected' }),
      ],
    });
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-selected'],
    });
  });

  it('does not let an earlier failure promote a selected passing or interrupted rerun', () => {
    for (const status of ['passed', 'interrupted'] as const) {
      const result = selectResilienceGuardCiAttemptEvidence({
        ...base,
        links: [base.links[0]],
        selections: [{ experimentId: 'experiment-a', checkId: 'shared-check', attemptId: 'new' }],
        observations: [
          observation('experiment-a', 'old'),
          observation('experiment-a', 'new', { status }),
        ],
      });
      expect(result).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
      expect(result.card).toMatch(/none supports this finding/i);
    }
  });

  it('is independent of observation arrival order', () => {
    const selections = [
      { experimentId: 'experiment-a', checkId: 'shared-check', attemptId: 'chosen' },
    ];
    const observations = [
      observation('experiment-a', 'prior', { evidenceRef: 'prior' }),
      observation('experiment-a', 'chosen', { evidenceRef: 'chosen' }),
    ];
    const forward = selectResilienceGuardCiAttemptEvidence({
      ...base,
      links: [base.links[0]],
      selections,
      observations,
    });
    const reverse = selectResilienceGuardCiAttemptEvidence({
      ...base,
      links: [base.links[0]],
      selections,
      observations: [...observations].reverse(),
    });
    expect(reverse).toEqual(forward);
    expect(forward.evidenceRefs).toEqual(['chosen']);
  });

  it('deduplicates identical selected observations and leaves conflicts inconclusive', () => {
    const selection = [
      { experimentId: 'experiment-a', checkId: 'shared-check', attemptId: 'chosen' },
    ];
    const selected = observation('experiment-a', 'chosen');
    const duplicate = selectResilienceGuardCiAttemptEvidence({
      ...base,
      links: [base.links[0]],
      selections: selection,
      observations: [selected, structuredClone(selected)],
    });
    expect(duplicate.evidenceLevel).toBe('test_reproduced');
    const conflict = selectResilienceGuardCiAttemptEvidence({
      ...base,
      links: [base.links[0]],
      selections: selection,
      observations: [selected, observation('experiment-a', 'chosen', { status: 'passed' })],
    });
    expect(conflict).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(conflict.card).toMatch(/discovery is incomplete/i);
  });

  it('keeps missing and stale selected evidence inconclusive', () => {
    const selection = [
      { experimentId: 'experiment-a', checkId: 'shared-check', attemptId: 'chosen' },
    ];
    const missing = selectResilienceGuardCiAttemptEvidence({
      ...base,
      links: [base.links[0]],
      selections: selection,
      observations: [],
    });
    const stale = selectResilienceGuardCiAttemptEvidence({
      ...base,
      links: [base.links[0]],
      selections: selection,
      observations: [observation('experiment-a', 'chosen', { headSha: 'b'.repeat(40) })],
    });
    expect(missing).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(stale).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(missing.card).toMatch(/discovery is incomplete/i);
    expect(stale.card).toMatch(/discovery is incomplete/i);
  });

  it('retains stronger prior evidence and keeps test/runtime status semantics', () => {
    const runtime = observation('experiment-a', 'chosen', {
      source: 'runtime',
      status: 'verified',
    });
    const result = selectResilienceGuardCiAttemptEvidence({
      ...base,
      finding: { ...finding, evidenceLevel: 'runtime_verified' },
      links: [base.links[0]],
      selections: [{ experimentId: 'experiment-a', checkId: 'shared-check', attemptId: 'chosen' }],
      observations: [runtime],
    });
    expect(result).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['opaque-experiment-a-chosen'],
    });
  });
});
