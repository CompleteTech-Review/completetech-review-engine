import { describe, expect, it } from 'vitest';
import {
  projectPipelineSmokeAttempts,
  type PipelineSmokeAttempt,
} from '../src/pipeline-smoke-attempts.js';

const headSha = 'a'.repeat(40);
const scope = { installationId: 1, repositoryId: 2, headSha };
const finding = { fingerprint: 'finding-1', headSha, evidenceLevel: 'static_tool' as const };
const expected = {
  deploymentIdentity: 'preview-app',
  environment: 'preview-east',
  headSha,
  findingFingerprint: finding.fingerprint,
};
const attempt = {
  attemptId: 'run-1',
  attempt: 1,
  deploymentIdentity: expected.deploymentIdentity,
  environment: expected.environment,
  headSha,
  findingFingerprint: finding.fingerprint,
  outcome: 'test_failed' as const,
  verified: true,
};

const project = (attempts: PipelineSmokeAttempt[], complete = true) =>
  projectPipelineSmokeAttempts({ scope, finding, expected, attempts, complete });

describe('PipelineGuard disposable deployment smoke attempts', () => {
  it('does not let a failed attempt attest after a successful rerun', () => {
    expect(project([attempt, { ...attempt, attempt: 2, outcome: 'test_passed' }])).toMatchObject({
      status: 'current',
      latestAttempt: 2,
      evidenceLevel: 'static_tool',
    });
  });

  it('keeps attempts for another environment independent when heads match', () => {
    expect(project([{ ...attempt, environment: 'preview-west' }])).toMatchObject({
      status: 'missing',
      evidenceLevel: 'static_tool',
    });
    expect(
      project([attempt, { ...attempt, attemptId: 'run-2', environment: 'preview-west' }]),
    ).toMatchObject({ status: 'current', evidenceLevel: 'test_reproduced' });
  });

  it('does not correlate a different finding fingerprint', () => {
    expect(project([{ ...attempt, findingFingerprint: 'other-finding' }])).toMatchObject({
      status: 'stale',
      evidenceLevel: 'static_tool',
    });
    expect(
      project([attempt, { ...attempt, attempt: 2, findingFingerprint: 'other-finding' }]),
    ).toMatchObject({ status: 'stale', latestAttempt: 2, evidenceLevel: 'static_tool' });
  });

  it('promotes a separately verified failing test only', () => {
    expect(project([attempt])).toMatchObject({
      status: 'current',
      evidenceLevel: 'test_reproduced',
    });
    for (const outcome of [
      'test_passed',
      'deployment_succeeded',
      'skipped',
      'environment_setup_failed',
    ] as const) {
      expect(project([{ ...attempt, outcome }])).toMatchObject({
        status: 'current',
        evidenceLevel: 'static_tool',
      });
    }
    expect(project([{ ...attempt, verified: false }])).toMatchObject({
      status: 'current',
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes stale attempts, missing current attempts, and incomplete snapshots', () => {
    expect(project([{ ...attempt, headSha: 'b'.repeat(40) }])).toMatchObject({ status: 'stale' });
    expect(project([])).toMatchObject({ status: 'missing' });
    expect(project([], false)).toMatchObject({ status: 'unknown' });
    expect(project([attempt], false)).toMatchObject({
      status: 'unknown',
      evidenceLevel: 'static_tool',
    });
  });

  it('reports complete and partial empty snapshots distinctly', () => {
    expect(project([])).toMatchObject({ status: 'missing', ciEvidence: 'none' });
    expect(project([], false)).toMatchObject({ status: 'unknown', ciEvidence: 'unknown' });
  });

  it('rejects unsafe deployment identity and mismatched expected review scope', () => {
    expect(() => project([{ ...attempt, deploymentIdentity: '  ' }])).toThrow();
    expect(() =>
      projectPipelineSmokeAttempts({
        scope,
        finding,
        expected: { ...expected, headSha: 'b'.repeat(40) },
        attempts: [],
        complete: true,
      }),
    ).toThrow('CI evidence scope mismatch');
  });
});
