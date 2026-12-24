import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scoreHoldout } from '../src/synthetic-feedback-replay.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const recordId = 'synthetic-expiry-1';
const agentId = 'synthetic-agent-a';
const fingerprint = 'synthetic-noise-fingerprint';
const baseline = {
  truePositives: 2,
  falsePositives: 2,
  falseNegatives: 0,
  precision: 0.5,
  recall: 1,
};

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: packageRoot,
    env: {},
    encoding: 'utf8',
    timeout: 5_000,
  });
}

it('counts an excluded expected finding as a false negative and reduces recall', () => {
  expect(
    scoreHoldout([
      { expectedFinding: true, simulatedExclusion: null },
      { expectedFinding: true, simulatedExclusion: recordId },
    ]),
  ).toEqual({
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 1,
    precision: 1,
    recall: 0.5,
  });
});

describe('synthetic feedback replay CLI', () => {
  it('reports the audit and simulates exclusion only inside the record window', () => {
    const result = runCli('--feedback-replay');

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/^\{[^\n]*\}\n$/);

    expect(JSON.parse(result.stdout)).toMatchObject({
      profile: 'synthetic-feedback-replay-v1',
      historicalPrecision: [
        { findings: 2, accepted: 1, rejected: 1, undetermined: 0, precision: 0.5 },
      ],
      audit: {
        recordId,
        findingId: 'synthetic-prior-noise',
        reviewRunId: 'synthetic-prior-review',
        feedbackKey: 'synthetic-reaction-down',
        occurredAt: '2026-01-01T09:00:00.000Z',
        startsAt: '2026-01-01T10:00:00.000Z',
        expiresAt: '2026-01-02T10:00:00.000Z',
        agentId,
        fingerprint,
      },
      baseline,
      snapshots: [
        { asOf: '2026-01-01T09:59:59.999Z', status: 'pending' },
        { asOf: '2026-01-01T10:00:00.000Z', status: 'active' },
        { asOf: '2026-01-02T09:59:59.999Z', status: 'active' },
        { asOf: '2026-01-02T10:00:00.000Z', status: 'expired' },
      ].map(({ asOf, status }) => ({
        asOf,
        status,
        findings: [
          {
            findingId: 'synthetic-repeat-noise',
            agentId,
            fingerprint,
            expectedFinding: false,
            simulatedExclusion: status === 'active' ? recordId : null,
          },
          {
            findingId: 'synthetic-other-agent',
            agentId: 'synthetic-agent-b',
            fingerprint,
            expectedFinding: true,
            simulatedExclusion: null,
          },
          {
            findingId: 'synthetic-other-fingerprint',
            agentId,
            fingerprint: 'synthetic-valid-fingerprint',
            expectedFinding: true,
            simulatedExclusion: null,
          },
          {
            findingId: 'synthetic-unrelated-noise',
            agentId,
            fingerprint: 'synthetic-unrelated-fingerprint',
            expectedFinding: false,
            simulatedExclusion: null,
          },
        ],
        metrics:
          status === 'active' ? { ...baseline, falsePositives: 1, precision: 2 / 3 } : baseline,
      })),
    });
  });

  it('rejects a path argument without echoing it or writing a report', () => {
    const result = runCli('--feedback-replay', '--root', './synthetic-external-fixture');

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('Evaluation invalid_input\n');
  });

  it('lists the replay mode in CLI help', () => {
    const result = runCli('--help');

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('--feedback-replay');
  });
});
