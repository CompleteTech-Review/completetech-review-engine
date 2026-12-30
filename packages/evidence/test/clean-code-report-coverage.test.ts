import { describe, expect, it } from 'vitest';
import {
  checkCleanCodeReportCoverage,
  type CleanCodeCiDelivery,
  type CleanCodeCiExpectation,
} from '../src/clean-code-report-coverage.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const tools = [
  ['clippy-a', 'clippy'],
  ['clippy-b', 'clippy'],
  ['golangci', 'golangci-lint'],
  ['sonar-q', 'sonarqube-import'],
] as const;
const expectations: CleanCodeCiExpectation[] = tools.map(([artifactId, toolName]) => ({
  artifactId,
  toolName,
  toolVersion: '1',
}));
const sarif = (toolName: string, results: unknown[] = []) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: toolName, version: '1' } }, results }],
    }),
  );
const delivery = (
  artifactId: string,
  toolName: string,
  overrides: Partial<CleanCodeCiDelivery> = {},
): CleanCodeCiDelivery => ({
  artifactId,
  report: {
    ...scope,
    provenance: { toolName, toolVersion: '1', tier: 1 },
    content: sarif(toolName),
  },
  ...overrides,
});
const allDeliveries = () => tools.map(([id, tool]) => delivery(id, tool));

describe('CleanCode report coverage', () => {
  it('imports two Clippy shards and independent golangci and Sonar reports', () => {
    const result = checkCleanCodeReportCoverage({
      scope,
      expectations,
      deliveries: allDeliveries(),
    });
    expect(result).toMatchObject({
      complete: true,
      expectedCount: 4,
      admittedCount: 4,
      issues: [],
    });
    expect(result.reports).toHaveLength(4);
    expect(result.reports.map((report) => report.tool.name)).toEqual([
      'clippy',
      'clippy',
      'golangci-lint',
      'sonarqube-import',
    ]);
  });

  it('counts a valid empty SARIF report as delivered coverage', () => {
    const deliveries = allDeliveries();
    deliveries[0] = {
      ...deliveries[0]!,
      report: { ...deliveries[0]!.report, content: sarif('clippy') },
    };
    const result = checkCleanCodeReportCoverage({ scope, expectations, deliveries });
    expect(result.complete).toBe(true);
    expect(result.reports[0]!.results).toEqual([]);
  });

  it('accepts a corrected replay after reporting a mismatched delivery', () => {
    const result = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [
        delivery('clippy-a', 'clippy', {
          report: { ...delivery('clippy-a', 'clippy').report, headSha: 'b'.repeat(40) },
        }),
        delivery('clippy-a', 'clippy'),
      ],
    });
    expect(result.complete).toBe(true);
    expect(result.admittedCount).toBe(1);
    expect(result.issues.map((issue) => issue.code)).toEqual(['mismatched']);
  });

  it('leaves an incomplete final shard uncovered', () => {
    const result = checkCleanCodeReportCoverage({
      scope,
      expectations,
      deliveries: allDeliveries().filter((item) => item.artifactId !== 'clippy-b'),
    });
    expect(result.complete).toBe(false);
    expect(result.missingArtifactIds).toEqual(['clippy-b']);
    expect(result.admittedCount).toBe(3);
  });

  it('does not admit stale reports and keeps summaries free of report text', () => {
    const stale = delivery('clippy-a', 'clippy', {
      report: {
        ...delivery('clippy-a', 'clippy').report,
        headSha: 'b'.repeat(40),
        content: Buffer.from('private report payload'),
      },
    });
    const result = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [stale],
    });
    expect(result.complete).toBe(false);
    expect(result.admittedCount).toBe(0);
    expect(result.issues).toEqual([{ code: 'mismatched', artifactId: 'clippy-a' }]);
    expect(JSON.stringify(result)).not.toContain('private report payload');
  });

  it.each([
    ['installationId', { installationId: 9 }],
    ['repositoryId', { repositoryId: 9 }],
    [
      'tool name',
      { provenance: { toolName: 'golangci-lint', toolVersion: '1', tier: 1 as const } },
    ],
    ['tool version', { provenance: { toolName: 'clippy', toolVersion: '2', tier: 1 as const } }],
  ])('does not admit a delivery with mismatched %s', (_label, difference) => {
    const original = delivery('clippy-a', 'clippy');
    const changed = { ...original.report, ...difference };
    const result = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [{ artifactId: original.artifactId, report: changed }],
    });
    expect(result.complete).toBe(false);
    expect(result.admittedCount).toBe(0);
    expect(result.issues[0]?.code).toBe('mismatched');
  });

  it('surfaces duplicate and unexpected artifacts without counting them as covered', () => {
    const result = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [
        delivery('clippy-a', 'clippy'),
        delivery('clippy-a', 'clippy'),
        delivery('extra', 'clippy'),
      ],
    });
    expect(result.complete).toBe(false);
    expect(result.admittedCount).toBe(0);
    expect(result.issues.map((issue) => issue.code).sort()).toEqual(['duplicate', 'unexpected']);
  });
});
