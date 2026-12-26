import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleaseGuardCi } from '../src/releaseguard-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const report = (status = '<failure/>', tier: 0 | 1 | 2 = 1) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="upgrade" classname="migration" file="tests/migration.rs">${status}</testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier },
    [],
  );
const finding = {
  evidenceLevel: 'model_inferred' as const,
  test: { name: 'upgrade', classname: 'migration', path: 'tests/migration.rs' },
};
const entry = () => ({ ...scope, report: report() });

describe('ReleaseGuard CI evaluation', () => {
  it('matches a long normalized repository path without losing unrelated findings', () => {
    const path = 'module/'.repeat(150) + 'migration.rs';
    const normalized = normalizeJunit(
      Buffer.from(
        `<testsuite><testcase name="upgrade" classname="migration" file="${path}"><failure/></testcase></testsuite>`,
      ),
      { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
      [],
    );
    expect(normalized.testCases[0]?.path).toBe(path);
    const result = evaluateReleaseGuardCi({
      scope,
      complete: true,
      reports: [{ ...scope, report: normalized }],
      findings: [{ ...finding, test: { ...finding.test, path } }, finding],
    });
    expect(result.findings).toEqual([
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 0, testIndex: 0 }] },
      { evidenceLevel: 'model_inferred', matches: [] },
    ]);
  });

  it.each(['../migration.rs', '/migration.rs', 'a//b', 'a'.repeat(4097)])(
    'rejects invalid repository association paths: %s',
    (path) => {
      expect(() =>
        evaluateReleaseGuardCi({
          scope,
          complete: true,
          reports: [entry()],
          findings: [{ ...finding, test: { ...finding.test, path } }],
        }),
      ).toThrow('invalid_input');
    },
  );
  it('raises only a finding explicitly linked to one failed test', () => {
    const result = evaluateReleaseGuardCi({
      scope,
      complete: true,
      reports: [entry()],
      findings: [finding, { ...finding, test: { ...finding.test, name: 'other' } }],
    });
    expect(result.findings.map((f) => f.evidenceLevel)).toEqual([
      'test_reproduced',
      'model_inferred',
    ]);
    expect(result.findings[0]?.matches).toEqual([{ reportIndex: 0, testIndex: 0 }]);
  });
  it.each(['', '<skipped/>', '<error/>'])('does not raise for a non-failure: %s', (status) => {
    expect(
      evaluateReleaseGuardCi({
        scope,
        complete: true,
        reports: [{ ...scope, report: report(status) }],
        findings: [finding],
      }).findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
  });
  it('preserves a stronger existing level and never guesses ambiguous test identity', () => {
    const result = evaluateReleaseGuardCi({
      scope,
      complete: true,
      reports: [entry(), entry()],
      findings: [finding, { ...finding, evidenceLevel: 'runtime_verified' }],
    });
    expect(result.findings.map((f) => f.evidenceLevel)).toEqual([
      'model_inferred',
      'runtime_verified',
    ]);
    expect(result.findings[0]?.matches).toEqual([]);
  });
  it('distinguishes absent evidence from an incomplete view', () => {
    for (const complete of [true, false]) {
      const result = evaluateReleaseGuardCi({ scope, complete, reports: [], findings: [finding] });
      expect(result.card).toBe(
        complete
          ? 'No ReleaseGuard CI evidence available.'
          : 'ReleaseGuard CI evidence availability is unknown.',
      );
      expect(result.summary).toBe(result.card);
    }
  });
  it.each(['installationId', 'repositoryId', 'headSha'] as const)(
    'rejects a different %s',
    (key) => {
      const other = { ...entry(), [key]: key === 'headSha' ? 'b'.repeat(40) : 99 };
      expect(() =>
        evaluateReleaseGuardCi({ scope, complete: true, reports: [other], findings: [finding] }),
      ).toThrow();
    },
  );
  it('rejects tier zero and an incomplete view cannot promote', () => {
    expect(() =>
      evaluateReleaseGuardCi({
        scope,
        complete: true,
        reports: [{ ...scope, report: report('<failure/>', 0) }],
        findings: [finding],
      }),
    ).toThrow();
    expect(
      evaluateReleaseGuardCi({ scope, complete: false, reports: [entry()], findings: [finding] })
        .findings[0]?.evidenceLevel,
    ).toBe('model_inferred');
  });
});
