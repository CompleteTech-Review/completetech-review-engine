import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const recordId = 'synthetic-expiry-1';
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

describe('synthetic feedback replay CLI', () => {
  it('reports the audit and simulates exclusion only inside the record window', () => {
    const result = runCli('--feedback-replay');

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/^\{[^\n]*\}\n$/);

    const report = JSON.parse(result.stdout) as {
      snapshots: {
        asOf: string;
        status: string;
        findings: { findingId: string; simulatedExclusion: string | null }[];
        metrics: typeof baseline;
      }[];
    };
    expect(report).toMatchObject({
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
        agentId: 'synthetic-agent-a',
        fingerprint: 'synthetic-noise-fingerprint',
      },
      baseline,
    });

    expect(
      report.snapshots.map(({ asOf, status, findings, metrics }) => ({
        asOf,
        status,
        findingCount: findings.length,
        exclusions: Object.fromEntries(
          findings.map(({ findingId, simulatedExclusion }) => [findingId, simulatedExclusion]),
        ),
        metrics,
      })),
    ).toEqual(
      [
        { asOf: '2026-01-01T09:59:59.999Z', status: 'pending' },
        { asOf: '2026-01-01T10:00:00.000Z', status: 'active' },
        { asOf: '2026-01-02T09:59:59.999Z', status: 'active' },
        { asOf: '2026-01-02T10:00:00.000Z', status: 'expired' },
      ].map(({ asOf, status }) => ({
        asOf,
        status,
        findingCount: 4,
        exclusions: {
          'synthetic-repeat-noise': status === 'active' ? recordId : null,
          'synthetic-other-agent': null,
          'synthetic-other-fingerprint': null,
          'synthetic-unrelated-noise': null,
        },
        metrics:
          status === 'active' ? { ...baseline, falsePositives: 1, precision: 2 / 3 } : baseline,
      })),
    );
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
