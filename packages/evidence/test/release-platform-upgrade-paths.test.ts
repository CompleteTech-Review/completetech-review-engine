import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleasePlatformUpgradePaths } from '../src/release-platform-upgrade-paths.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const makeReport = (status: string) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="upgrade" classname="migration" file="tests/migration.rs">${status}</testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
    [],
  );
const report = (
  platform: string,
  artifactId: string,
  sourceRelease: string,
  destinationRelease: string,
  status: string,
) => ({
  ...scope,
  platform,
  artifactId,
  sourceRelease,
  destinationRelease,
  report: makeReport(status),
});
const finding = (
  sourceRelease: string,
  destinationRelease: string,
  expectedPlatform = 'linux-x64',
) => ({
  sourceRelease,
  destinationRelease,
  expectedPlatform,
  evidenceLevel: 'model_inferred' as const,
  test: { name: 'upgrade', classname: 'migration', path: 'tests/migration.rs' },
});

describe('ReleaseGuard directed platform upgrade paths', () => {
  it('selects exact directed paths, including reversed paths and overlapping platforms', () => {
    const result = evaluateReleasePlatformUpgradePaths({
      scope,
      complete: true,
      reports: [
        report('linux-x64', 'forward', '1.0', '2.0', '<failure/>'),
        report('linux-x64', 'reverse', '2.0', '1.0', '<failure/>'),
        report('windows-x64', 'other-platform', '1.0', '2.0', '<failure/>'),
      ],
      findings: [
        finding('1.0', '2.0'),
        finding('2.0', '1.0'),
        finding('1.0', '2.0', 'windows-x64'),
      ],
    });
    expect(result.findings).toEqual([
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 0, testIndex: 0 }] },
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 1, testIndex: 0 }] },
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 2, testIndex: 0 }] },
    ]);
  });

  it('does not borrow a passing intended transition or a failing unrelated transition', () => {
    const result = evaluateReleasePlatformUpgradePaths({
      scope,
      complete: true,
      reports: [
        report('linux-x64', 'intended', '1.0', '2.0', ''),
        report('linux-x64', 'unrelated', '1.0', '3.0', '<failure/>'),
      ],
      findings: [finding('1.0', '2.0')],
    });
    expect(result.findings[0]).toEqual({ evidenceLevel: 'model_inferred', matches: [] });
  });

  it('retains original report indexes and matching JUnit test indexes', () => {
    const twoTests = normalizeJunit(
      Buffer.from(
        '<testsuite><testcase name="other" classname="migration" file="tests/migration.rs"/><testcase name="upgrade" classname="migration" file="tests/migration.rs"><failure/></testcase></testsuite>',
      ),
      { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
      [],
    );
    const result = evaluateReleasePlatformUpgradePaths({
      scope,
      complete: true,
      reports: [
        report('linux-x64', 'unrelated', '1.0', '3.0', '<failure/>'),
        { ...report('linux-x64', 'intended', '1.0', '2.0', ''), report: twoTests },
      ],
      findings: [finding('1.0', '2.0')],
    });
    expect(result.findings[0]?.matches).toEqual([{ reportIndex: 1, testIndex: 1 }]);
  });

  it('validates filtered records, rejects stale heads and conflicting artifact ownership', () => {
    expect(() =>
      evaluateReleasePlatformUpgradePaths({
        scope,
        complete: true,
        reports: [
          report('linux-x64', 'ok', '1.0', '2.0', ''),
          {
            ...report('windows-x64', 'stale', '1.0', '3.0', '<failure/>'),
            headSha: 'b'.repeat(40),
          },
        ],
        findings: [finding('1.0', '2.0')],
      }),
    ).toThrow('invalid_provenance');
    expect(() =>
      evaluateReleasePlatformUpgradePaths({
        scope,
        complete: true,
        reports: [
          report('linux-x64', 'shared', '1.0', '2.0', ''),
          report('linux-x64', 'shared', '1.0', '3.0', '<failure/>'),
        ],
        findings: [finding('1.0', '2.0')],
      }),
    ).toThrow('invalid_provenance');
  });

  it('rejects oversized finding inventories', () => {
    expect(() =>
      evaluateReleasePlatformUpgradePaths({
        scope,
        complete: true,
        reports: [],
        findings: Array.from({ length: 2001 }, () => finding('1.0', '2.0')),
      }),
    ).toThrow('invalid_input');
  });

  it('preserves unknown availability, missing inventories, and stronger evidence', () => {
    const missing = evaluateReleasePlatformUpgradePaths({
      scope,
      complete: true,
      reports: [],
      findings: [finding('1.0', '2.0')],
    });
    expect(missing.card).toBe('No ReleaseGuard CI evidence available.');
    const incomplete = evaluateReleasePlatformUpgradePaths({
      scope,
      complete: false,
      reports: [report('linux-x64', 'artifact', '1.0', '2.0', '<failure/>')],
      findings: [finding('1.0', '2.0')],
    });
    expect(incomplete.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    expect(incomplete.findings[0]?.evidenceLevel).toBe('model_inferred');
    const stronger = evaluateReleasePlatformUpgradePaths({
      scope,
      complete: true,
      reports: [report('linux-x64', 'artifact', '1.0', '2.0', '<failure/>')],
      findings: [{ ...finding('1.0', '2.0'), evidenceLevel: 'runtime_verified' }],
    });
    expect(stronger.findings[0]?.evidenceLevel).toBe('runtime_verified');
  });
});
