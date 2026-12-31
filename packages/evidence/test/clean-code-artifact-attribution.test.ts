import { describe, expect, it } from 'vitest';
import {
  checkCleanCodeReportCoverageWithArtifacts,
  checkCleanCodeReportCoverage,
  projectCleanCodeArtifactResultLinks,
  type CleanCodeCiDelivery,
  type CleanCodeCiExpectation,
} from '../src/clean-code-report-coverage.js';

const scope = { installationId: 7, repositoryId: 19, headSha: 'a'.repeat(40) };
const expectations: CleanCodeCiExpectation[] = [
  { artifactId: 'shard-a', toolName: 'clippy', toolVersion: '1' },
  { artifactId: 'shard-b', toolName: 'clippy', toolVersion: '1' },
];
const content = (path?: string) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'clippy', version: '1' } },
          results: path
            ? [
                {
                  ruleId: 'same-rule',
                  level: 'error',
                  message: { text: 'private report message' },
                  locations: [
                    {
                      physicalLocation: {
                        artifactLocation: { uri: path },
                        region: { startLine: 3 },
                      },
                    },
                  ],
                },
              ]
            : [],
        },
      ],
    }),
  );
const delivery = (artifactId: string, path?: string): CleanCodeCiDelivery => ({
  artifactId,
  report: {
    ...scope,
    provenance: { toolName: 'clippy', toolVersion: '1', tier: 1 },
    content: content(path),
  },
});
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const };

describe('CleanCode keyed artifact attribution', () => {
  it('keeps reordered same-pinned reports bound to their explicit artifact links', () => {
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope,
      expectations,
      deliveries: [delivery('shard-b', 'src/b.rs'), delivery('shard-a', 'src/a.rs')],
    });
    const result = projectCleanCodeArtifactResultLinks({
      scope,
      coverage,
      findings: [finding, { ...finding, id: 'other' }],
      associations: [
        { findingId: 'finding', artifactId: 'shard-a', resultIndex: 0 },
        { findingId: 'other', artifactId: 'shard-b', resultIndex: 0 },
      ],
    });
    expect(coverage.admittedReports.map(({ artifactId }) => artifactId)).toEqual([
      'shard-b',
      'shard-a',
    ]);
    expect(result.findings.map((item) => item.evidence?.path)).toEqual(['src/a.rs', 'src/b.rs']);
    expect(result.findings.map((item) => item.finding.evidenceLevel)).toEqual([
      'static_tool',
      'static_tool',
    ]);
    expect(JSON.stringify(result)).not.toContain('private report message');
  });

  it.each([
    ['installationId', { ...scope, installationId: scope.installationId + 1 }],
    ['repositoryId', { ...scope, repositoryId: scope.repositoryId + 1 }],
    ['headSha', { ...scope, headSha: 'b'.repeat(40) }],
  ] as const)('rejects projection under a different validated %s', (_field, otherScope) => {
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope,
      expectations: [expectations[0]!],
      deliveries: [delivery('shard-a', 'src/a.rs')],
    });
    expect(coverage.scope).toEqual(scope);
    expect(Object.isFrozen(coverage.scope)).toBe(true);
    expect(() =>
      projectCleanCodeArtifactResultLinks({
        scope: otherScope,
        coverage,
        findings: [{ ...finding, headSha: otherScope.headSha }],
        associations: [{ findingId: 'finding', artifactId: 'shard-a', resultIndex: 0 }],
      }),
    ).toThrow(
      expect.objectContaining({ name: 'NormalizationError', reason: 'invalid_provenance' }),
    );
  });

  it('excludes duplicate valid deliveries from attribution', () => {
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope,
      expectations: [expectations[0]!],
      deliveries: [delivery('shard-a', 'src/one.rs'), delivery('shard-a', 'src/two.rs')],
    });
    expect(coverage.admittedReports).toEqual([]);
    expect(() =>
      projectCleanCodeArtifactResultLinks({
        scope,
        coverage,
        findings: [finding],
        associations: [{ findingId: 'finding', artifactId: 'shard-a', resultIndex: 0 }],
      }),
    ).toThrow();
  });

  it('accepts a corrected mismatch and preserves the coverage result shape for existing callers', () => {
    const corrected: CleanCodeCiDelivery = {
      ...delivery('shard-a', 'src/current.rs'),
      report: {
        ...delivery('shard-a').report,
        headSha: 'b'.repeat(40),
        content: content('src/current.rs'),
      },
    };
    const valid = delivery('shard-a', 'src/current.rs');
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope,
      expectations: [expectations[0]!],
      deliveries: [corrected, valid],
    });
    expect(coverage.complete).toBe(true);
    expect(coverage.issues).toEqual([{ code: 'mismatched', artifactId: 'shard-a' }]);
    expect(coverage.admittedReports[0]?.artifactId).toBe('shard-a');
    const legacy = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [valid],
    });
    expect(Object.keys(legacy).sort()).toEqual([
      'admittedCount',
      'complete',
      'expectedCount',
      'issues',
      'missingArtifactIds',
      'reports',
    ]);
  });

  it('keeps absent expected artifacts incomplete and prevents partial coverage lending evidence', () => {
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope,
      expectations,
      deliveries: [delivery('shard-a', 'src/a.rs')],
    });
    const result = projectCleanCodeArtifactResultLinks({
      scope,
      coverage,
      findings: [finding],
      associations: [{ findingId: 'finding', artifactId: 'shard-a', resultIndex: 0 }],
    });
    expect(coverage.missingArtifactIds).toEqual(['shard-b']);
    expect(result.availability).toBe('incomplete');
    expect(result.card).toContain('incomplete');
    expect(result.findings[0]).toMatchObject({
      correlation: 'unknown',
      finding: { evidenceLevel: 'model_inferred' },
    });
    expect(result.findings[0]?.evidence).toBeUndefined();
  });

  it('treats a clean empty report as covered while preserving the static evidence ceiling', () => {
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope,
      expectations: [expectations[0]!],
      deliveries: [delivery('shard-a')],
    });
    expect(coverage.complete).toBe(true);
    expect(coverage.admittedReports[0]?.report.results).toEqual([]);
    const result = projectCleanCodeArtifactResultLinks({
      scope,
      coverage,
      findings: [finding],
      associations: [],
    });
    expect(result.availability).toBe('available');
    expect(result.findings[0]).toMatchObject({
      correlation: 'unrelated',
      finding: { evidenceLevel: 'model_inferred' },
    });
  });
});
