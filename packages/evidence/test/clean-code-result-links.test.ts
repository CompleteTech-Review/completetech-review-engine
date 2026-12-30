import { describe, expect, it } from 'vitest';
import { importCleanCodeCi, type CleanCodeCiReport } from '../src/clean-code-ci.js';
import { projectCleanCodeResultLinks } from '../src/clean-code-result-links.js';

const scope = { installationId: 17, repositoryId: 29, headSha: 'a'.repeat(40) };
const sarif = (tool: string, messages: readonly string[] = ['secret report canary']) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: tool, version: '1.2.3' } },
          results: messages.map((message, index) => ({
            ruleId: 'same-rule',
            level: 'error',
            message: { text: message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: `src/file-${index}.rs` },
                  region: { startLine: index + 3 },
                },
              },
            ],
          })),
        },
      ],
    }),
  );

function imported(tool: 'clippy' | 'golangci-lint' | 'sonarqube-import', content = sarif(tool)) {
  const report: CleanCodeCiReport = {
    ...scope,
    provenance: { toolName: tool, toolVersion: '1.2.3', tier: 1 },
    content,
  };
  return importCleanCodeCi({ scope, reports: [report] }).reports[0]!;
}

const findings = [
  { id: 'finding-clippy', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const },
  { id: 'finding-go', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
  { id: 'finding-sonar', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const },
];

describe('CleanCode exact result links', () => {
  it('binds identical rule names to exact report IDs and result indexes without exposing messages', () => {
    const reports = [
      {
        ...scope,
        reportId: 'clippy-run-1',
        evidence: imported('clippy', sarif('clippy', ['clippy private canary'])),
      },
      {
        ...scope,
        reportId: 'go-run-1',
        evidence: imported(
          'golangci-lint',
          sarif('golangci-lint', ['go private canary', 'go second private canary']),
        ),
      },
      {
        ...scope,
        reportId: 'sonar-run-1',
        evidence: imported('sonarqube-import', sarif('sonarqube-import', ['sonar private canary'])),
      },
    ];
    const result = projectCleanCodeResultLinks({
      scope,
      complete: true,
      reports,
      findings,
      associations: [
        { findingId: 'finding-clippy', reportId: 'clippy-run-1', resultIndex: 0 },
        { findingId: 'finding-go', reportId: 'go-run-1', resultIndex: 1 },
        { findingId: 'finding-sonar', reportId: 'sonar-run-1', resultIndex: 0 },
      ],
    });
    expect(result.availability).toBe('available');
    expect(result.findings.map((item) => item.evidence?.tool.name)).toEqual([
      'clippy',
      'golangci-lint',
      'sonarqube-import',
    ]);
    expect(result.findings.map((item) => item.evidence?.ruleId)).toEqual([
      'same-rule',
      'same-rule',
      'same-rule',
    ]);
    expect(result.findings[1]?.evidence).toMatchObject({
      resultIndex: 1,
      path: 'src/file-1.rs',
      startLine: 4,
    });
    expect(result.findings.map((item) => item.finding.evidenceLevel)).toEqual([
      'static_tool',
      'static_tool',
      'static_tool',
    ]);
    expect(JSON.stringify(result)).not.toContain('private canary');
  });

  it('keeps static_tool as the ceiling even for high severity results', () => {
    const report = {
      ...scope,
      reportId: 'high',
      evidence: imported('clippy', sarif('clippy', ['hidden'])),
    };
    const result = projectCleanCodeResultLinks({
      scope,
      complete: true,
      reports: [report],
      findings: [{ ...findings[0]!, evidenceLevel: 'model_inferred' }],
      associations: [{ findingId: findings[0]!.id, reportId: 'high', resultIndex: 0 }],
    });
    expect(result.findings[0]?.evidence?.severity).toBe('high');
    expect(result.findings[0]?.finding.evidenceLevel).toBe('static_tool');
    expect(result.findings[0]?.evidence?.evidenceLevel).toBe('static_tool');
  });

  it('distinguishes incomplete collection, complete absence, and present unrelated results', () => {
    const base = { scope, findings: [findings[0]!], associations: [] };
    const incomplete = projectCleanCodeResultLinks({ ...base, complete: false, reports: [] });
    const absent = projectCleanCodeResultLinks({ ...base, complete: true, reports: [] });
    const unrelated = projectCleanCodeResultLinks({
      ...base,
      complete: true,
      reports: [{ ...scope, reportId: 'present', evidence: imported('clippy') }],
    });
    expect([incomplete.availability, incomplete.findings[0]?.correlation]).toEqual([
      'incomplete',
      'unknown',
    ]);
    expect([absent.availability, absent.findings[0]?.correlation]).toEqual(['absent', 'absent']);
    expect([unrelated.availability, unrelated.findings[0]?.correlation]).toEqual([
      'available',
      'unrelated',
    ]);
    expect(new Set([incomplete.card, absent.card, unrelated.card]).size).toBe(3);
  });

  it('rejects duplicate report identities and associations that point to another or missing report result', () => {
    const first = { ...scope, reportId: 'duplicate', evidence: imported('clippy') };
    const second = { ...scope, reportId: 'duplicate', evidence: imported('golangci-lint') };
    expect(() =>
      projectCleanCodeResultLinks({
        scope,
        complete: true,
        reports: [first, second],
        findings,
        associations: [],
      }),
    ).toThrow();
    expect(() =>
      projectCleanCodeResultLinks({
        scope,
        complete: true,
        reports: [first],
        findings: [findings[0]!],
        associations: [{ findingId: findings[0]!.id, reportId: 'missing', resultIndex: 0 }],
      }),
    ).toThrow();
    expect(() =>
      projectCleanCodeResultLinks({
        scope,
        complete: true,
        reports: [first],
        findings: [findings[0]!],
        associations: [{ findingId: findings[0]!.id, reportId: 'duplicate', resultIndex: 1 }],
      }),
    ).toThrow();
  });

  it('rejects conflicting report links and stale report or finding heads', () => {
    const report = { ...scope, reportId: 'one', evidence: imported('clippy') };
    const reportTwo = { ...scope, reportId: 'two', evidence: imported('golangci-lint') };
    const conflicting = projectCleanCodeResultLinks({
      scope,
      complete: true,
      reports: [report, reportTwo],
      findings: [findings[0]!],
      associations: [
        { findingId: findings[0]!.id, reportId: 'one', resultIndex: 0 },
        { findingId: findings[0]!.id, reportId: 'two', resultIndex: 0 },
      ],
    });
    expect(conflicting.findings[0]?.correlation).toBe('conflicting_association');
    expect(conflicting.findings[0]?.evidence).toBeUndefined();
    expect(() =>
      projectCleanCodeResultLinks({
        scope,
        complete: true,
        reports: [{ ...report, headSha: 'b'.repeat(40) }],
        findings: [findings[0]!],
        associations: [],
      }),
    ).toThrow();
    expect(() =>
      projectCleanCodeResultLinks({
        scope,
        complete: true,
        reports: [report],
        findings: [{ ...findings[0]!, headSha: 'b'.repeat(40) }],
        associations: [],
      }),
    ).toThrow();
  });
});
