import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleaseJunitRetries } from '../src/release-junit-retry-selection.js';

const scope = { installationId: 7, repositoryId: 8, headSha: 'c'.repeat(40) };
const upgradePath = 'postgres-14-to-15';
const finding = {
  evidenceLevel: 'model_inferred' as const,
  test: { name: 'upgrade', classname: 'migration', path: 'tests/migration.rs' },
};
const report = (status: string) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="upgrade" classname="migration" file="tests/migration.rs">${status}</testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
    [],
  );
const shard = (attempt: number, reportId: string, status: string) => ({
  ...scope,
  attempt,
  upgradePath,
  reportId,
  report: report(status),
});
const evaluate = (
  reports: ReturnType<typeof shard>[],
  expectedReportIds = ['linux'],
  collectionComplete = true,
) =>
  evaluateReleaseJunitRetries({
    scope,
    upgradePath,
    collectionComplete,
    expectedReportIds,
    reports,
    findings: [finding],
  });

describe('ReleaseGuard JUnit retry selection', () => {
  it('uses the final attempt as a unit when a failed test later passes', () => {
    const result = evaluate([shard(1, 'linux', '<failure/>'), shard(2, 'linux', '')]);
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.matches).toEqual([]);
  });

  it('promotes from a failure in the final attempt after an earlier pass', () => {
    const result = evaluate([shard(1, 'linux', ''), shard(2, 'linux', '<failure/>')]);
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.findings[0]?.matches).toEqual([{ reportIndex: 0, testIndex: 0 }]);
  });

  it('does not fill a missing final shard from an earlier attempt', () => {
    const result = evaluate(
      [shard(1, 'linux', '<failure/>'), shard(2, 'linux', ''), shard(2, 'windows', '<failure/>')],
      ['linux', 'windows', 'macos'],
    );
    expect(result.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    expect(result.summary).toBe(result.card);
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('preserves duplicate final test identity protection across report identities', () => {
    const result = evaluate(
      [shard(3, 'linux', '<failure/>'), shard(3, 'windows', '<failure/>')],
      ['linux', 'windows'],
    );
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.matches).toEqual([]);
  });

  it('rejects a report bound to a different head', () => {
    expect(() =>
      evaluate([{ ...shard(1, 'linux', '<failure/>'), headSha: 'd'.repeat(40) }]),
    ).toThrow('invalid_provenance');
  });

  it('does not mix an equal test identity from another upgrade path', () => {
    expect(() =>
      evaluate([{ ...shard(1, 'linux', '<failure/>'), upgradePath: 'postgres-15-to-16' }]),
    ).toThrow('invalid_provenance');
  });

  it('preserves the evaluator absent and unknown availability messages', () => {
    const absent = evaluate([], [], true);
    expect(absent.card).toBe('No ReleaseGuard CI evidence available.');
    expect(absent.summary).toBe(absent.card);
    const unknown = evaluate(
      [shard(1, 'linux', '<failure/>'), shard(2, 'windows', '')],
      ['linux', 'windows'],
      false,
    );
    expect(unknown.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    expect(unknown.summary).toBe(unknown.card);
  });
});
