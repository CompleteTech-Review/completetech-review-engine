import { describe, expect, it } from 'vitest';
import { importCleanCodeCi, type CleanCodeCiReport } from '../src/clean-code-ci.js';
import {
  projectCleanCodeResultLocationBindings,
  type CleanCodeResultLocationAssociation,
} from '../src/clean-code-result-location-binding.js';

const scope = { installationId: 17, repositoryId: 29, headSha: 'a'.repeat(40) };

type SarifEntry = {
  ruleId: string;
  path: string;
  startLine: number;
  endLine?: number;
  level?: 'error' | 'warning' | 'note' | 'none';
  message?: string;
};

function makeSarif(tool: string, version: string, entries: readonly SarifEntry[]): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: tool, version } },
          results: entries.map((entry) => ({
            ruleId: entry.ruleId,
            level: entry.level ?? 'error',
            message: { text: entry.message ?? 'private report canary' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: entry.path },
                  region:
                    entry.endLine === undefined
                      ? { startLine: entry.startLine }
                      : { startLine: entry.startLine, endLine: entry.endLine },
                },
              },
            ],
          })),
        },
      ],
    }),
  );
}

function makeReport(
  reportId: string,
  tool: 'clippy' | 'golangci-lint' | 'sonarqube-import' | 'sonarcloud-import',
  entries: readonly SarifEntry[],
  version = '1.2.3',
) {
  const ciReport: CleanCodeCiReport = {
    ...scope,
    provenance: { toolName: tool, toolVersion: version, tier: 1 },
    content: makeSarif(tool, version, entries),
  };
  return {
    ...scope,
    reportId,
    evidence: importCleanCodeCi({ scope, reports: [ciReport] }).reports[0]!,
  };
}

const baseFinding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

describe('CleanCode result location binding', () => {
  it('accepts an exact match including pinned driver and preserves message redaction', () => {
    const report = makeReport('clippy-run-1', 'clippy', [
      {
        ruleId: 'clippy::unwrap_used',
        path: 'src/lib.rs',
        startLine: 12,
        endLine: 15,
        level: 'error',
        message: 'secret diagnostic canary',
      },
    ]);
    const association: CleanCodeResultLocationAssociation = {
      findingId: baseFinding.id,
      reportId: 'clippy-run-1',
      resultIndex: 0,
      ruleId: 'clippy::unwrap_used',
      path: 'src/lib.rs',
      startLine: 12,
      endLine: 15,
      tool: { name: 'clippy', version: '1.2.3' },
    };

    const result = projectCleanCodeResultLocationBindings({
      scope,
      complete: true,
      reports: [report],
      findings: [baseFinding],
      associations: [association],
    });

    expect(result.availability).toBe('available');
    expect(result.findings[0]?.correlation).toBe('matched');
    expect(result.findings[0]?.finding.evidenceLevel).toBe('static_tool');
    expect(result.findings[0]?.evidence).toMatchObject({
      reportId: 'clippy-run-1',
      resultIndex: 0,
      tool: { name: 'clippy', version: '1.2.3' },
      ruleId: 'clippy::unwrap_used',
      severity: 'high',
      path: 'src/lib.rs',
      startLine: 12,
      endLine: 15,
      evidenceLevel: 'static_tool',
    });
    expect(JSON.stringify(result)).not.toContain('secret diagnostic canary');
  });

  it('rejects an in-range index after report reordering instead of searching for a similar result', () => {
    const firstEntry: SarifEntry = {
      ruleId: 'clippy::unwrap_used',
      path: 'src/alpha.rs',
      startLine: 10,
      endLine: 10,
    };
    const secondEntry: SarifEntry = {
      ruleId: 'clippy::expect_used',
      path: 'src/beta.rs',
      startLine: 20,
      endLine: 22,
    };
    const reordered = makeReport('clippy-run-reordered', 'clippy', [secondEntry, firstEntry]);

    expect(() =>
      projectCleanCodeResultLocationBindings({
        scope,
        complete: true,
        reports: [reordered],
        findings: [baseFinding],
        associations: [
          {
            findingId: baseFinding.id,
            reportId: 'clippy-run-reordered',
            resultIndex: 0,
            ruleId: firstEntry.ruleId,
            path: firstEntry.path,
            startLine: firstEntry.startLine,
            endLine: firstEntry.startLine,
          },
        ],
      }),
    ).toThrow(/invalid_input/u);
  });

  it('rejects duplicate rule IDs on adjacent lines when resultIndex points to the neighboring line', () => {
    const report = makeReport('go-adjacent', 'golangci-lint', [
      { ruleId: 'errcheck', path: 'pkg/service.go', startLine: 40, endLine: 40 },
      { ruleId: 'errcheck', path: 'pkg/service.go', startLine: 41, endLine: 41 },
    ]);

    expect(() =>
      projectCleanCodeResultLocationBindings({
        scope,
        complete: true,
        reports: [report],
        findings: [baseFinding],
        associations: [
          {
            findingId: baseFinding.id,
            reportId: 'go-adjacent',
            resultIndex: 0,
            ruleId: 'errcheck',
            path: 'pkg/service.go',
            startLine: 41,
            endLine: 41,
          },
        ],
      }),
    ).toThrow(/invalid_input/u);

    const exact = projectCleanCodeResultLocationBindings({
      scope,
      complete: true,
      reports: [report],
      findings: [baseFinding],
      associations: [
        {
          findingId: baseFinding.id,
          reportId: 'go-adjacent',
          resultIndex: 1,
          ruleId: 'errcheck',
          path: 'pkg/service.go',
          startLine: 41,
          endLine: 41,
        },
      ],
    });
    expect(exact.findings[0]?.evidence).toMatchObject({
      resultIndex: 1,
      startLine: 41,
      endLine: 41,
    });
  });

  it('rejects changed path, changed line range, changed rule ID, or mismatched pinned driver', () => {
    const report = makeReport(
      'sonar-run-1',
      'sonarqube-import',
      [{ ruleId: 'squid:S100', path: 'src/app.ts', startLine: 5, endLine: 9 }],
      '9.9.0',
    );
    const valid: CleanCodeResultLocationAssociation = {
      findingId: baseFinding.id,
      reportId: 'sonar-run-1',
      resultIndex: 0,
      ruleId: 'squid:S100',
      path: 'src/app.ts',
      startLine: 5,
      endLine: 9,
      tool: { name: 'sonarqube-import', version: '9.9.0' },
    };

    const invalidCases: CleanCodeResultLocationAssociation[] = [
      { ...valid, path: 'src/other.ts' },
      { ...valid, startLine: 6, endLine: 9 },
      { ...valid, startLine: 5, endLine: 8 },
      { ...valid, startLine: 10, endLine: 5 },
      { ...valid, ruleId: 'squid:S101' },
      { ...valid, tool: { name: 'sonarcloud-import', version: '9.9.0' } },
      { ...valid, tool: { name: 'sonarqube-import', version: '9.8.0' } },
      { ...valid, tool: { name: 'clippy' } },
      { ...valid, tool: { name: 'sonarqube-import', version: '' } },
    ];

    for (const association of invalidCases) {
      expect(() =>
        projectCleanCodeResultLocationBindings({
          scope,
          complete: true,
          reports: [report],
          findings: [baseFinding],
          associations: [association],
        }),
      ).toThrow(/invalid_input/u);
    }
  });

  it('binds associations across different supported tools and supports driver name pinning without version', () => {
    const clippy = makeReport('r-clippy', 'clippy', [
      { ruleId: 'same-rule', path: 'src/a.rs', startLine: 3, endLine: 3 },
    ]);
    const golangci = makeReport(
      'r-go',
      'golangci-lint',
      [{ ruleId: 'same-rule', path: 'src/a.go', startLine: 3, endLine: 3 }],
      '2.0.1',
    );

    const result = projectCleanCodeResultLocationBindings({
      scope,
      complete: true,
      reports: [clippy, golangci],
      findings: [
        { id: 'f-clippy', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
        { id: 'f-go', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      ],
      associations: [
        {
          findingId: 'f-clippy',
          reportId: 'r-clippy',
          resultIndex: 0,
          ruleId: 'same-rule',
          path: 'src/a.rs',
          startLine: 3,
          endLine: 3,
          tool: { name: 'clippy' },
        },
        {
          findingId: 'f-go',
          reportId: 'r-go',
          resultIndex: 0,
          ruleId: 'same-rule',
          path: 'src/a.go',
          startLine: 3,
          endLine: 3,
          tool: { name: 'golangci-lint', version: '2.0.1' },
        },
      ],
    });

    expect(result.findings.map((item) => item.evidence?.tool)).toEqual([
      { name: 'clippy', version: '1.2.3' },
      { name: 'golangci-lint', version: '2.0.1' },
    ]);
  });

  it('preserves stronger existing evidence levels and enforces the static_tool ceiling for SARIF', () => {
    const report = makeReport('clippy-high', 'clippy', [
      { ruleId: 'clippy::panic', path: 'src/main.rs', startLine: 7, endLine: 7, level: 'error' },
    ]);
    const result = projectCleanCodeResultLocationBindings({
      scope,
      complete: true,
      reports: [report],
      findings: [
        { id: 'f-model', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
        { id: 'f-test', headSha: scope.headSha, evidenceLevel: 'test_reproduced' },
        { id: 'f-runtime', headSha: scope.headSha, evidenceLevel: 'runtime_verified' },
      ],
      associations: [
        {
          findingId: 'f-model',
          reportId: 'clippy-high',
          resultIndex: 0,
          ruleId: 'clippy::panic',
          path: 'src/main.rs',
          startLine: 7,
          endLine: 7,
        },
        {
          findingId: 'f-test',
          reportId: 'clippy-high',
          resultIndex: 0,
          ruleId: 'clippy::panic',
          path: 'src/main.rs',
          startLine: 7,
          endLine: 7,
        },
        {
          findingId: 'f-runtime',
          reportId: 'clippy-high',
          resultIndex: 0,
          ruleId: 'clippy::panic',
          path: 'src/main.rs',
          startLine: 7,
          endLine: 7,
        },
      ],
    });

    expect(result.findings.map((item) => item.finding.evidenceLevel)).toEqual([
      'static_tool',
      'test_reproduced',
      'runtime_verified',
    ]);
    expect(result.findings.map((item) => item.evidence?.evidenceLevel)).toEqual([
      'static_tool',
      'static_tool',
      'static_tool',
    ]);
  });

  it('handles missing reports, incomplete snapshots, and conflicting valid associations safely', () => {
    const emptyIncomplete = projectCleanCodeResultLocationBindings({
      scope,
      complete: false,
      reports: [],
      findings: [baseFinding],
      associations: [],
    });
    expect(emptyIncomplete.availability).toBe('incomplete');
    expect(emptyIncomplete.findings[0]?.correlation).toBe('unknown');

    const emptyAbsent = projectCleanCodeResultLocationBindings({
      scope,
      complete: true,
      reports: [],
      findings: [baseFinding],
      associations: [],
    });
    expect(emptyAbsent.availability).toBe('absent');
    expect(emptyAbsent.findings[0]?.correlation).toBe('absent');

    const report = makeReport('clippy-1', 'clippy', [
      { ruleId: 'rule-a', path: 'src/a.rs', startLine: 1, endLine: 1 },
    ]);
    const partialSnapshot = projectCleanCodeResultLocationBindings({
      scope,
      complete: false,
      reports: [report],
      findings: [baseFinding],
      associations: [
        {
          findingId: baseFinding.id,
          reportId: 'clippy-1',
          resultIndex: 0,
          ruleId: 'rule-a',
          path: 'src/a.rs',
          startLine: 1,
          endLine: 1,
        },
      ],
    });
    expect(partialSnapshot.availability).toBe('incomplete');
    expect(partialSnapshot.findings[0]?.correlation).toBe('unknown');
    expect(partialSnapshot.findings[0]?.evidence).toBeUndefined();

    expect(() =>
      projectCleanCodeResultLocationBindings({
        scope,
        complete: true,
        reports: [],
        findings: [baseFinding],
        associations: [
          {
            findingId: baseFinding.id,
            reportId: 'missing-report',
            resultIndex: 0,
            ruleId: 'rule-a',
            path: 'src/a.rs',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
    ).toThrow(/invalid_input/u);

    const reportTwo = makeReport('go-1', 'golangci-lint', [
      { ruleId: 'rule-b', path: 'src/b.go', startLine: 2, endLine: 2 },
    ]);
    const conflicting = projectCleanCodeResultLocationBindings({
      scope,
      complete: true,
      reports: [report, reportTwo],
      findings: [baseFinding],
      associations: [
        {
          findingId: baseFinding.id,
          reportId: 'clippy-1',
          resultIndex: 0,
          ruleId: 'rule-a',
          path: 'src/a.rs',
          startLine: 1,
          endLine: 1,
        },
        {
          findingId: baseFinding.id,
          reportId: 'go-1',
          resultIndex: 0,
          ruleId: 'rule-b',
          path: 'src/b.go',
          startLine: 2,
          endLine: 2,
        },
      ],
    });
    expect(conflicting.findings[0]?.correlation).toBe('conflicting_association');
    expect(conflicting.findings[0]?.evidence).toBeUndefined();
  });

  it('rejects duplicate report IDs and out-of-range indexes', () => {
    const first = makeReport('dup', 'clippy', [
      { ruleId: 'rule-a', path: 'src/a.rs', startLine: 1, endLine: 1 },
    ]);
    const second = makeReport('dup', 'golangci-lint', [
      { ruleId: 'rule-a', path: 'src/a.rs', startLine: 1, endLine: 1 },
    ]);
    expect(() =>
      projectCleanCodeResultLocationBindings({
        scope,
        complete: true,
        reports: [first, second],
        findings: [baseFinding],
        associations: [],
      }),
    ).toThrow(/invalid_provenance/u);

    expect(() =>
      projectCleanCodeResultLocationBindings({
        scope,
        complete: true,
        reports: [first],
        findings: [baseFinding],
        associations: [
          {
            findingId: baseFinding.id,
            reportId: 'dup',
            resultIndex: 1,
            ruleId: 'rule-a',
            path: 'src/a.rs',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
    ).toThrow(/invalid_input/u);
  });
});
