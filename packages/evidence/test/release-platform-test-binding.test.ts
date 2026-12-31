import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleasePlatformTestBinding } from '../src/release-platform-test-binding.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const makeReport = (status: string) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="upgrade" classname="migration" file="tests/migration.rs">${status}</testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
    [],
  );
const report = (platform: string, artifactId: string, status: string) => ({
  ...scope,
  platform,
  artifactId,
  report: makeReport(status),
});
const finding = (expectedPlatform: string) => ({
  expectedPlatform,
  evidenceLevel: 'model_inferred' as const,
  test: { name: 'upgrade', classname: 'migration', path: 'tests/migration.rs' },
});

describe('ReleaseGuard platform test binding', () => {
  it('does not borrow failures or passes from another platform', () => {
    const result = evaluateReleasePlatformTestBinding({
      scope,
      complete: true,
      reports: [report('linux-x64', 'linux', '<failure/>'), report('windows-x64', 'windows', '')],
      findings: [finding('linux-x64'), finding('windows-x64')],
    });
    expect(result.findings).toEqual([
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 0, testIndex: 0 }] },
      { evidenceLevel: 'model_inferred', matches: [] },
    ]);
  });

  it('keeps mixed platform findings and original indices when reports are reordered', () => {
    const result = evaluateReleasePlatformTestBinding({
      scope,
      complete: true,
      reports: [
        report('macos-arm64', 'mac', '<failure/>'),
        report('linux-x64', 'linux', '<failure/>'),
      ],
      findings: [finding('linux-x64'), finding('macos-arm64')],
    });
    expect(result.findings.map((entry) => entry.matches)).toEqual([
      [{ reportIndex: 1, testIndex: 0 }],
      [{ reportIndex: 0, testIndex: 0 }],
    ]);
  });

  it('does not promote skipped tests, and preserves ambiguity within one platform', () => {
    const skipped = evaluateReleasePlatformTestBinding({
      scope,
      complete: true,
      reports: [report('linux-x64', 'linux', '<skipped/>')],
      findings: [finding('linux-x64')],
    });
    expect(skipped.findings[0]?.evidenceLevel).toBe('model_inferred');
    const duplicate = evaluateReleasePlatformTestBinding({
      scope,
      complete: true,
      reports: [report('linux-x64', 'a', '<failure/>'), report('linux-x64', 'b', '<failure/>')],
      findings: [finding('linux-x64')],
    });
    expect(duplicate.findings[0]).toEqual({ evidenceLevel: 'model_inferred', matches: [] });
  });

  it('does not promote incomplete discovery and distinguishes an empty snapshot', () => {
    const incomplete = evaluateReleasePlatformTestBinding({
      scope,
      complete: false,
      reports: [report('linux-x64', 'linux', '<failure/>')],
      findings: [finding('linux-x64')],
    });
    expect(incomplete.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(incomplete.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    const empty = evaluateReleasePlatformTestBinding({
      scope,
      complete: true,
      reports: [],
      findings: [finding('linux-x64')],
    });
    expect(empty.card).toBe('No ReleaseGuard CI evidence available.');
    expect(empty.summary).toBe(empty.card);
  });

  it('validates all scopes before grouping and rejects stale heads', () => {
    expect(() =>
      evaluateReleasePlatformTestBinding({
        scope,
        complete: true,
        reports: [
          report('linux-x64', 'linux', ''),
          { ...report('windows-x64', 'windows', '<failure/>'), headSha: 'b'.repeat(40) },
        ],
        findings: [finding('linux-x64')],
      }),
    ).toThrow('invalid_provenance');
  });

  it('rejects contradictory artifact ownership even when one owner is not selected', () => {
    expect(() =>
      evaluateReleasePlatformTestBinding({
        scope,
        complete: true,
        reports: [report('linux-x64', 'shared', ''), report('windows-x64', 'shared', '<failure/>')],
        findings: [finding('linux-x64')],
      }),
    ).toThrow('invalid_provenance');
  });

  it('preserves stronger evidence levels', () => {
    const result = evaluateReleasePlatformTestBinding({
      scope,
      complete: true,
      reports: [report('linux-x64', 'linux', '<failure/>')],
      findings: [{ ...finding('linux-x64'), evidenceLevel: 'runtime_verified' }],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('runtime_verified');
  });

  it('rejects more than 2000 findings', () => {
    expect(() =>
      evaluateReleasePlatformTestBinding({
        scope,
        complete: true,
        reports: [],
        findings: Array.from({ length: 2001 }, () => finding('linux-x64')),
      }),
    ).toThrow('invalid_input');
  });
});
