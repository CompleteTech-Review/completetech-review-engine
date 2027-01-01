import { describe, expect, it } from 'vitest';
import { evaluatePipelineDeploymentBinding } from '../src/pipeline-deployment-binding.js';

const scope = { installationId: 4, repositoryId: 9, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};
const expected = {
  deploymentId: 'deploy-current',
  environment: 'production',
  artifactIdentity: 'sha256:artifact-a',
  fingerprint: finding.fingerprint,
  scope,
};
const observation = {
  ...expected,
  tier: 1 as const,
  source: 'test' as const,
  reproduced: true,
};
const run = (overrides: Record<string, unknown> = {}) =>
  evaluatePipelineDeploymentBinding({
    scope,
    finding,
    expected,
    complete: true,
    observations: [observation],
    ...overrides,
  });

describe('PipelineGuard deployment binding', () => {
  it('promotes only an exact independently bound reproduction', () => {
    expect(run()).toEqual({
      evidenceLevel: 'test_reproduced',
      ciEvidence: 'available',
      card: 'PipelineGuard deployment smoke evidence is available.',
      summary: 'PipelineGuard deployment smoke evidence is available.',
    });
    expect(
      run({ observations: [{ ...observation, source: 'runtime', tier: 2 }] }).evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('distinguishes environments that share a head and artifacts reused by redeployments', () => {
    const otherEnvironment = {
      ...observation,
      deploymentId: 'deploy-stage',
      environment: 'staging',
    };
    const redeploy = { ...observation, deploymentId: 'deploy-next' };
    expect(run({ observations: [otherEnvironment, redeploy] }).evidenceLevel).toBe('static_tool');
    expect(run({ observations: [otherEnvironment, redeploy] }).ciEvidence).toBe('none');
  });

  it('ignores an earlier deployment, passing checks and unmatched fingerprints for promotion', () => {
    const earlier = { ...observation, deploymentId: 'deploy-earlier' };
    const passed = { ...observation, reproduced: false };
    const unmatched = { ...observation, fingerprint: 'another-finding' };
    for (const item of [earlier, passed, unmatched]) {
      expect(run({ observations: [item] }).evidenceLevel).toBe('static_tool');
    }
    expect(run({ observations: [earlier] }).ciEvidence).toBe('none');
  });

  it('reports confirmed absence in both card and summary and preserves unknown availability', () => {
    const absent = run({ observations: [] });
    expect(absent.ciEvidence).toBe('none');
    expect(absent.card).toBe('No PipelineGuard deployment smoke evidence is available.');
    expect(absent.summary).toBe(absent.card);
    const unknown = run({ complete: false, observations: [] });
    expect(unknown.ciEvidence).toBe('unknown');
    expect(unknown.card).toBe('PipelineGuard deployment smoke evidence availability is unknown.');
    expect(unknown.summary).toBe(unknown.card);
  });

  it('rejects scope and finding mismatches, ambiguous duplicate identities and oversized input', () => {
    expect(() => run({ expected: { ...expected, deploymentId: ' ' } })).toThrow();
    expect(() => run({ expected: { ...expected, scope: { ...scope, repositoryId: 10 } } })).toThrow(
      'scope or finding mismatch',
    );
    expect(() => run({ finding: { ...finding, fingerprint: 'other' } })).toThrow(
      'scope or finding mismatch',
    );
    expect(() => run({ observations: [observation, observation] })).toThrow(
      'Ambiguous duplicate deployment smoke identity',
    );
    expect(() =>
      run({
        observations: Array.from({ length: 2001 }, (_, i) => ({
          ...observation,
          deploymentId: `deployment-${i}`,
        })),
      }),
    ).toThrow();
  });

  it('produces stable results when observations are reordered', () => {
    const records = [
      observation,
      { ...observation, deploymentId: 'other-deployment' },
      { ...observation, fingerprint: 'unmatched' },
    ];
    expect(run({ observations: records })).toEqual(run({ observations: [...records].reverse() }));
  });
});
