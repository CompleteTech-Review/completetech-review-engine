import { describe, expect, it } from 'vitest';
import { assessResilienceGuardCi } from '../src/resilience-ci.js';
import { assessResilienceGuardCi as publicAssessment } from '../src/index.js';

const scope = { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const check = {
  checkId: 'check-1',
  checkName: 'network-resilience',
  tool: 'toxiproxy' as const,
  origin: 'action' as const,
  tier: 1 as const,
  source: 'test' as const,
  status: 'reproduced' as const,
  evidenceRef: 'ref-a',
};
const experiment = { ...scope, experimentId: 'experiment-1', checks: [check] };
const input = {
  scope,
  finding,
  discoveryComplete: true,
  experiments: [experiment],
  links: [{ experimentId: experiment.experimentId, checkId: check.checkId, findingId: finding.id }],
};

describe('ResilienceGuard CI evidence', () => {
  it('exports the assessment from the package entry point', () => {
    expect(publicAssessment(input)).toEqual(assessResilienceGuardCi(input));
  });

  it('correlates by experiment and check identity, even when check names are shared', () => {
    const secondExperiment = {
      ...experiment,
      experimentId: 'experiment-2',
      checks: [{ ...check, checkId: 'check-2', status: 'passed' as const, evidenceRef: 'ref-b' }],
    };
    const result = assessResilienceGuardCi({
      ...input,
      experiments: [experiment, secondExperiment],
      links: [
        ...input.links,
        { experimentId: 'experiment-2', checkId: 'check-2', findingId: 'other-finding' },
      ],
    });
    expect(result).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['ref-a'] });
    expect(result.card).toMatch(/matching CI evidence supports/i);
    expect(result.summary).toBe(result.card);
  });

  it('promotes reproduced tests and verified runtime observations only', () => {
    expect(assessResilienceGuardCi(input)).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['ref-a'],
    });
    expect(
      assessResilienceGuardCi({
        ...input,
        experiments: [
          { ...experiment, checks: [{ ...check, source: 'runtime', status: 'verified' }] },
        ],
      }),
    ).toMatchObject({ evidenceLevel: 'runtime_verified', evidenceRefs: ['ref-a'] });
    expect(
      assessResilienceGuardCi({
        ...input,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
      }).evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('keeps setup failures, interrupted runs and passing checks from promotion', () => {
    const statuses = [
      ['setup_failed', 'test'],
      ['interrupted', 'test'],
      ['passed', 'test'],
      ['inconclusive', 'test'],
      ['reproduced', 'runtime'],
      ['verified', 'test'],
    ] as const;
    const checks = statuses.map(([status, source], index) => ({
      ...check,
      checkId: `check-${index}`,
      status,
      source,
      evidenceRef: `ref-${index}`,
    }));
    const result = assessResilienceGuardCi({
      ...input,
      experiments: [{ ...experiment, checks }],
      links: checks.map((item) => ({
        experimentId: experiment.experimentId,
        checkId: item.checkId,
        findingId: finding.id,
      })),
    });
    expect(result).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(result.card).toMatch(/setup failure/i);
    expect(result.card).toMatch(/interrupted run/i);
    expect(result.card).toMatch(/passing check/i);
    expect(result.summary).toBe(result.card);
  });

  it("doesn't attribute another finding's setup failure to a supported finding", () => {
    const setupFailure = {
      ...check,
      checkId: 'check-setup-failure',
      status: 'setup_failed' as const,
      evidenceRef: 'ref-setup-failure',
    };
    const result = assessResilienceGuardCi({
      ...input,
      experiments: [{ ...experiment, checks: [check, setupFailure] }],
      links: [
        { experimentId: experiment.experimentId, checkId: check.checkId, findingId: finding.id },
        {
          experimentId: experiment.experimentId,
          checkId: setupFailure.checkId,
          findingId: 'another-finding',
        },
      ],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.card).toBe('Matching CI evidence supports this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('distinguishes an unlinked failure, incomplete discovery and an empty inventory', () => {
    const unlinked = assessResilienceGuardCi({ ...input, links: [] });
    expect(unlinked).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(unlinked.card).toMatch(/none supports this finding/i);
    const incomplete = assessResilienceGuardCi({ ...input, discoveryComplete: false });
    expect(incomplete).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    expect(incomplete.card).toMatch(/discovery is incomplete/i);
    const empty = assessResilienceGuardCi({ ...input, experiments: [], links: [] });
    expect(empty.card).toMatch(/no CI evidence/i);
    expect(empty.summary).toBe(empty.card);
  });

  it('rejects scope mismatches, invalid data and ambiguous mappings without mutating input', () => {
    for (const change of [
      { tenantId: 'other' },
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        assessResilienceGuardCi({
          ...input,
          experiments: [{ ...experiment, ...change }],
        }),
      ).toThrow();
    }
    expect(() =>
      assessResilienceGuardCi({
        ...input,
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
    expect(() =>
      assessResilienceGuardCi({ ...input, links: [...input.links, ...input.links] }),
    ).toThrow();
    expect(() =>
      assessResilienceGuardCi({
        ...input,
        links: [{ ...input.links[0]!, experimentId: 'unknown-experiment' }],
      }),
    ).toThrow();
    const badInput = structuredClone(input);
    expect(() =>
      assessResilienceGuardCi({
        ...badInput,
        experiments: [{ ...experiment, checks: [{ ...check, status: 'failed' }] }],
      }),
    ).toThrow();
    expect(badInput).toEqual(input);
  });
});
