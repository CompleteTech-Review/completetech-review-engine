import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleasePlatformShardCoverage } from '../src/release-platform-shard-coverage.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const makeReport = (status: string) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="upgrade" classname="migration" file="tests/migration.rs">${status}</testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
    [],
  );
const makeEmptyReport = () => ({
  ...makeReport(''),
  testCases: [],
});
const report = (platform: string, artifactId: string, status: string) => ({
  ...scope,
  platform,
  artifactId,
  report: makeReport(status),
});
const emptyReport = (platform: string, artifactId: string) => ({
  ...scope,
  platform,
  artifactId,
  report: makeEmptyReport(),
});
const finding = (expectedPlatform: string) => ({
  expectedPlatform,
  evidenceLevel: 'model_inferred' as const,
  test: { name: 'upgrade', classname: 'migration', path: 'tests/migration.rs' },
});

describe('ReleaseGuard platform shard coverage', () => {
  it('evaluates two platforms with identical test names without cross-platform borrowing', () => {
    const result = evaluateReleasePlatformShardCoverage({
      scope,
      expectedArtifacts: [
        { platform: 'linux-x64', artifactId: 'linux-shard-1' },
        { platform: 'windows-x64', artifactId: 'windows-shard-1' },
      ],
      reports: [
        report('windows-x64', 'windows-shard-1', ''),
        report('linux-x64', 'linux-shard-1', '<failure/>'),
      ],
      findings: [finding('linux-x64'), finding('windows-x64')],
    });
    expect(result.complete).toBe(true);
    expect(result.missingArtifacts).toEqual([]);
    expect(result.card).toBe('ReleaseGuard CI evidence is available.');
    expect(result.findings).toEqual([
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 1, testIndex: 0 }] },
      { evidenceLevel: 'model_inferred', matches: [] },
    ]);
  });

  it('feeds an omitted shard through the incomplete policy while preserving complete platforms', () => {
    const result = evaluateReleasePlatformShardCoverage({
      scope,
      expectedArtifacts: [
        { platform: 'linux-x64', artifactId: 'linux-shard-1' },
        { platform: 'linux-x64', artifactId: 'linux-shard-2' },
        { platform: 'windows-x64', artifactId: 'windows-shard-1' },
      ],
      reports: [
        report('linux-x64', 'linux-shard-1', '<failure/>'),
        report('windows-x64', 'windows-shard-1', '<failure/>'),
      ],
      findings: [finding('linux-x64'), finding('windows-x64')],
    });
    expect(result.complete).toBe(false);
    expect(result.missingArtifacts).toEqual([
      { platform: 'linux-x64', artifactId: 'linux-shard-2' },
    ]);
    expect(result.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    expect(result.summary).toBe(result.card);
    expect(result.findings).toEqual([
      { evidenceLevel: 'model_inferred', matches: [] },
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 1, testIndex: 0 }] },
    ]);
  });

  it('distinguishes multiple report records from one artifact from missing artifacts', () => {
    const result = evaluateReleasePlatformShardCoverage({
      scope,
      expectedArtifacts: [
        { platform: 'linux-x64', artifactId: 'linux-shard-1' },
        { platform: 'linux-x64', artifactId: 'linux-shard-2' },
      ],
      reports: [
        report('linux-x64', 'linux-shard-1', '<failure/>'),
        emptyReport('linux-x64', 'linux-shard-1'),
      ],
      findings: [finding('linux-x64')],
    });
    expect(result.complete).toBe(false);
    expect(result.missingArtifacts).toEqual([
      { platform: 'linux-x64', artifactId: 'linux-shard-2' },
    ]);
    expect(result.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    expect(result.findings).toEqual([{ evidenceLevel: 'model_inferred', matches: [] }]);
  });

  it('handles an empty report as present coverage without promoting findings', () => {
    const result = evaluateReleasePlatformShardCoverage({
      scope,
      expectedArtifacts: [{ platform: 'linux-x64', artifactId: 'linux-shard-1' }],
      reports: [emptyReport('linux-x64', 'linux-shard-1')],
      findings: [finding('linux-x64')],
    });
    expect(result.complete).toBe(true);
    expect(result.missingArtifacts).toEqual([]);
    expect(result.card).toBe('ReleaseGuard CI evidence is available.');
    expect(result.findings).toEqual([{ evidenceLevel: 'model_inferred', matches: [] }]);
  });

  it('preserves original match indices and stronger evidence levels with mixed success and failure', () => {
    const result = evaluateReleasePlatformShardCoverage({
      scope,
      expectedArtifacts: [
        { platform: 'linux-x64', artifactId: 'linux-shard-1' },
        { platform: 'macos-arm64', artifactId: 'mac-shard-1' },
        { platform: 'windows-x64', artifactId: 'windows-shard-1' },
      ],
      reports: [
        report('windows-x64', 'windows-shard-1', ''),
        report('macos-arm64', 'mac-shard-1', '<failure/>'),
        report('linux-x64', 'linux-shard-1', '<failure/>'),
      ],
      findings: [
        { ...finding('linux-x64'), evidenceLevel: 'static_tool' },
        { ...finding('macos-arm64'), evidenceLevel: 'runtime_verified' },
        finding('windows-x64'),
      ],
    });
    expect(result.complete).toBe(true);
    expect(result.findings).toEqual([
      { evidenceLevel: 'test_reproduced', matches: [{ reportIndex: 2, testIndex: 0 }] },
      { evidenceLevel: 'runtime_verified', matches: [{ reportIndex: 1, testIndex: 0 }] },
      { evidenceLevel: 'model_inferred', matches: [] },
    ]);
  });

  it('rejects duplicate artifact ownership across reports', () => {
    expect(() =>
      evaluateReleasePlatformShardCoverage({
        scope,
        expectedArtifacts: [
          { platform: 'linux-x64', artifactId: 'shared' },
          { platform: 'windows-x64', artifactId: 'windows-shard-1' },
        ],
        reports: [report('linux-x64', 'shared', ''), report('windows-x64', 'shared', '<failure/>')],
        findings: [finding('linux-x64')],
      }),
    ).toThrow('invalid_provenance');
  });

  it('rejects unexpected artifact IDs and mismatched expected owners', () => {
    expect(() =>
      evaluateReleasePlatformShardCoverage({
        scope,
        expectedArtifacts: [{ platform: 'linux-x64', artifactId: 'linux-shard-1' }],
        reports: [
          report('linux-x64', 'linux-shard-1', ''),
          report('linux-x64', 'linux-shard-unexpected', '<failure/>'),
        ],
        findings: [finding('linux-x64')],
      }),
    ).toThrow('invalid_provenance');

    expect(() =>
      evaluateReleasePlatformShardCoverage({
        scope,
        expectedArtifacts: [{ platform: 'linux-x64', artifactId: 'linux-shard-1' }],
        reports: [report('windows-x64', 'linux-shard-1', '<failure/>')],
        findings: [finding('linux-x64')],
      }),
    ).toThrow('invalid_provenance');
  });

  it('rejects ambiguous expected entries', () => {
    expect(() =>
      evaluateReleasePlatformShardCoverage({
        scope,
        expectedArtifacts: [
          { platform: 'linux-x64', artifactId: 'shared' },
          { platform: 'windows-x64', artifactId: 'shared' },
        ],
        reports: [],
        findings: [],
      }),
    ).toThrow('invalid_provenance');

    expect(() =>
      evaluateReleasePlatformShardCoverage({
        scope,
        expectedArtifacts: [
          { platform: 'linux-x64', artifactId: 'linux-shard-1' },
          { platform: 'linux-x64', artifactId: 'linux-shard-1' },
        ],
        reports: [],
        findings: [],
      }),
    ).toThrow('invalid_provenance');
  });

  it('rejects a stale head in a nonmatching report', () => {
    expect(() =>
      evaluateReleasePlatformShardCoverage({
        scope,
        expectedArtifacts: [
          { platform: 'linux-x64', artifactId: 'linux-shard-1' },
          { platform: 'windows-x64', artifactId: 'windows-shard-1' },
        ],
        reports: [
          report('linux-x64', 'linux-shard-1', '<failure/>'),
          { ...report('windows-x64', 'windows-shard-1', ''), headSha: 'b'.repeat(40) },
        ],
        findings: [finding('linux-x64')],
      }),
    ).toThrow('invalid_provenance');
  });

  it('preserves existing empty-complete wording when no artifacts are expected or reported', () => {
    const result = evaluateReleasePlatformShardCoverage({
      scope,
      expectedArtifacts: [],
      reports: [],
      findings: [finding('linux-x64')],
    });
    expect(result.complete).toBe(true);
    expect(result.missingArtifacts).toEqual([]);
    expect(result.card).toBe('No ReleaseGuard CI evidence available.');
    expect(result.summary).toBe(result.card);
    expect(result.findings).toEqual([{ evidenceLevel: 'model_inferred', matches: [] }]);
  });
});
