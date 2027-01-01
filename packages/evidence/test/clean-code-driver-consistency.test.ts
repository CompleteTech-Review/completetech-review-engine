import { describe, expect, it } from 'vitest';
import {
  checkCleanCodeReportCoverage,
  type CleanCodeCiDelivery,
  type CleanCodeCiExpectation,
} from '../src/clean-code-report-coverage.js';
import {
  projectCleanCodeResultLinks,
  type CleanCodeResultFinding,
} from '../src/clean-code-result-links.js';
import { NormalizationError } from '../src/sarif.js';

const scope = {
  installationId: 42,
  repositoryId: 84,
  headSha: '1'.repeat(40),
} as const;
const wrongHeadSha = '2'.repeat(40);

const TOOL_SPECS = [
  {
    artifactId: 'clippy-main',
    reportId: 'report-clippy',
    toolName: 'clippy',
    toolVersion: '1.82.0',
    path: 'crates/engine/src/scheduler.rs',
    startLine: 42,
    endLine: 48,
    ruleId: 'clippy::needless_clone',
  },
  {
    artifactId: 'golangci-main',
    reportId: 'report-golangci',
    toolName: 'golangci-lint',
    toolVersion: '1.61.0',
    path: 'internal/worker/retry.go',
    startLine: 118,
    endLine: 124,
    ruleId: 'errcheck',
  },
  {
    artifactId: 'sonarqube-main',
    reportId: 'report-sonarqube',
    toolName: 'sonarqube-import',
    toolVersion: '10.7.0',
    path: 'packages/core/src/policy.ts',
    startLine: 73,
    endLine: 77,
    ruleId: 'typescript:S3776',
  },
  {
    artifactId: 'sonarcloud-main',
    reportId: 'report-sonarcloud',
    toolName: 'sonarcloud-import',
    toolVersion: '2026.1.0',
    path: 'apps/api/src/routes/webhooks.ts',
    startLine: 205,
    endLine: 212,
    ruleId: 'typescript:S1854',
  },
] as const;

type ToolSpec = (typeof TOOL_SPECS)[number];

const expectations: CleanCodeCiExpectation[] = TOOL_SPECS.map(
  ({ artifactId, toolName, toolVersion }) => ({ artifactId, toolName, toolVersion }),
);

function encodeSarif(document: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(document));
}

function makeResult(input: {
  ruleId: string;
  level: 'error' | 'warning' | 'note' | 'none';
  message: string;
  path: string;
  startLine: number;
  endLine?: number | undefined;
  extra?: Record<string, unknown> | undefined;
}) {
  return {
    ruleId: input.ruleId,
    level: input.level,
    message: { text: input.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: {
            uri: input.path,
            description: { text: 'ignored-location-description-canary' },
          },
          region: {
            startLine: input.startLine,
            ...(input.endLine === undefined ? {} : { endLine: input.endLine }),
            startColumn: 5,
            endColumn: 27,
            snippet: { text: 'ignored-snippet-canary' },
          },
        },
      },
    ],
    ...input.extra,
  };
}

function makeRun(input: {
  toolName: string;
  toolVersion: string;
  results: readonly Record<string, unknown>[];
  driverExtra?: Record<string, unknown>;
  toolExtra?: Record<string, unknown>;
  runExtra?: Record<string, unknown>;
}) {
  return {
    tool: {
      driver: {
        name: input.toolName,
        version: input.toolVersion,
        ...input.driverExtra,
      },
      ...input.toolExtra,
    },
    results: input.results,
    ...input.runExtra,
  };
}

function makeDelivery(
  spec: ToolSpec,
  document: unknown,
  overrides: {
    artifactId?: string;
    headSha?: string;
    installationId?: number;
    repositoryId?: number;
    toolName?: string;
    toolVersion?: string;
    tier?: 0 | 1 | 2;
  } = {},
): CleanCodeCiDelivery {
  return {
    artifactId: overrides.artifactId ?? spec.artifactId,
    report: {
      installationId: overrides.installationId ?? scope.installationId,
      repositoryId: overrides.repositoryId ?? scope.repositoryId,
      headSha: overrides.headSha ?? scope.headSha,
      provenance: {
        toolName: overrides.toolName ?? spec.toolName,
        toolVersion: overrides.toolVersion ?? spec.toolVersion,
        tier: overrides.tier ?? 1,
      },
      content: encodeSarif(document),
    },
  };
}

function makeStandardDocument(
  spec: ToolSpec,
  messageCanary: string,
  extra?: Record<string, unknown>,
) {
  return {
    $schema: 'https://example.invalid/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      makeRun({
        toolName: spec.toolName,
        toolVersion: spec.toolVersion,
        results: [
          makeResult({
            ruleId: spec.ruleId,
            level: 'error',
            message: messageCanary,
            path: spec.path,
            startLine: spec.startLine,
            endLine: spec.endLine,
            extra,
          }),
        ],
      }),
    ],
  };
}

function expectNormalizationReason(fn: () => unknown, reason: NormalizationError['reason']) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(NormalizationError);
  expect((caught as NormalizationError).reason).toBe(reason);
}

describe('CleanCode driver consistency and normalizer boundaries', () => {
  it('replays Clippy, golangci-lint, SonarQube and SonarCloud synthetic exports end-to-end with sanitized presentation and static ceilings', () => {
    const deliveries = TOOL_SPECS.map((spec) =>
      makeDelivery(
        spec,
        makeStandardDocument(spec, `private-message-canary-${spec.toolName}`, {
          properties: {
            evidenceLevel: 'runtime_verified',
            findingId: 'finding-hijack',
            reportId: 'report-hijack',
            resultIndex: 99,
            toolName: 'spoofed-tool',
            toolVersion: '9.9.9',
            headSha: wrongHeadSha,
            secretCanary: `private-properties-canary-${spec.toolName}`,
          },
          partialFingerprints: { primary: `fp-${spec.toolName}` },
        }),
      ),
    );

    const coverage = checkCleanCodeReportCoverage({ scope, expectations, deliveries });
    expect(coverage.complete).toBe(true);
    expect(coverage.expectedCount).toBe(4);
    expect(coverage.admittedCount).toBe(4);
    expect(coverage.missingArtifactIds).toEqual([]);
    expect(coverage.issues).toEqual([]);
    expect(coverage.reports.map((report) => report.tool)).toEqual(
      TOOL_SPECS.map(({ toolName, toolVersion }) => ({ name: toolName, version: toolVersion })),
    );

    const findings: CleanCodeResultFinding[] = [
      { id: 'finding-clippy', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      { id: 'finding-golangci', headSha: scope.headSha, evidenceLevel: 'static_tool' },
      { id: 'finding-sonarqube', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      { id: 'finding-sonarcloud', headSha: scope.headSha, evidenceLevel: 'test_reproduced' },
    ];
    const reports = coverage.reports.map((evidence, index) => ({
      ...scope,
      reportId: TOOL_SPECS[index]!.reportId,
      evidence,
    }));

    const projection = projectCleanCodeResultLinks({
      scope,
      complete: coverage.complete,
      reports,
      findings,
      associations: TOOL_SPECS.map((spec, index) => ({
        findingId: findings[index]!.id,
        reportId: spec.reportId,
        resultIndex: 0,
      })),
    });

    expect(projection.availability).toBe('available');
    expect(projection.findings.map((item) => item.correlation)).toEqual([
      'matched',
      'matched',
      'matched',
      'matched',
    ]);
    expect(projection.findings.map((item) => item.finding.evidenceLevel)).toEqual([
      'static_tool',
      'static_tool',
      'static_tool',
      'test_reproduced',
    ]);
    for (const [index, spec] of TOOL_SPECS.entries()) {
      expect(projection.findings[index]?.evidence).toEqual({
        reportId: spec.reportId,
        resultIndex: 0,
        tool: { name: spec.toolName, version: spec.toolVersion },
        ruleId: spec.ruleId,
        severity: 'high',
        path: spec.path,
        startLine: spec.startLine,
        endLine: spec.endLine,
        evidenceLevel: 'static_tool',
      });
    }

    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain('private-message-canary');
    expect(serialized).not.toContain('private-properties-canary');
    expect(serialized).not.toContain('ignored-snippet-canary');
    expect(serialized).not.toContain('ignored-location-description-canary');
    expect(serialized).not.toContain('spoofed-tool');
    expect(serialized).not.toContain('finding-hijack');
    expect(serialized).not.toContain('report-hijack');
  });

  it('ignores contradictory embedded driver, extension, invocation and provenance fields while keeping trusted tool metadata', () => {
    const clippy = TOOL_SPECS[0]!;
    const document = {
      $schema: 'https://example.invalid/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        makeRun({
          toolName: clippy.toolName,
          toolVersion: clippy.toolVersion,
          driverExtra: {
            fullName: 'sonarcloud-import full-name-canary',
            semanticVersion: '99.0.0-spoofed',
            informationUri: 'https://example.invalid/spoofed',
            organization: 'spoofed-org',
          },
          toolExtra: {
            extensions: [
              { name: 'golangci-lint', version: '2.0.0-spoofed', semanticVersion: '2.0.0' },
            ],
          },
          runExtra: {
            versionControlProvenance: [
              { repositoryUri: 'https://example.invalid/other', revisionId: wrongHeadSha },
            ],
            invocations: [{ executionSuccessful: false, commandLine: 'spoofed-cmd' }],
            properties: {
              toolName: 'sonarqube-import',
              toolVersion: '0.0.1',
              headSha: wrongHeadSha,
              evidenceLevel: 'runtime_verified',
            },
          },
          results: [
            makeResult({
              ruleId: clippy.ruleId,
              level: 'warning',
              message: 'run-zero-private-canary',
              path: 'crates/engine/src/scheduler.rs',
              startLine: 19,
              extra: {
                properties: {
                  findingId: 'finding-other',
                  reportId: 'report-other',
                  resultIndex: 1,
                  evidenceLevel: 'runtime_verified',
                },
              },
            }),
          ],
        }),
        makeRun({
          toolName: clippy.toolName,
          toolVersion: clippy.toolVersion,
          results: [
            makeResult({
              ruleId: 'clippy::unwrap_used',
              level: 'error',
              message: 'run-one-private-canary',
              path: 'crates/engine/src/dispatcher.rs',
              startLine: 88,
              endLine: 91,
            }),
          ],
        }),
      ],
    };

    const coverage = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [makeDelivery(clippy, document)],
    });
    expect(coverage.complete).toBe(true);
    expect(coverage.admittedCount).toBe(1);
    expect(coverage.reports[0]).toMatchObject({
      format: 'sarif-2.1.0',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 1,
      tool: { name: 'clippy', version: '1.82.0' },
    });
    expect(coverage.reports[0]?.results).toHaveLength(2);
    expect(coverage.reports[0]?.results.map((item) => item.ruleId)).toEqual([
      'clippy::needless_clone',
      'clippy::unwrap_used',
    ]);

    const projection = projectCleanCodeResultLinks({
      scope,
      complete: true,
      reports: [{ ...scope, reportId: clippy.reportId, evidence: coverage.reports[0]! }],
      findings: [
        { id: 'finding-primary', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
        { id: 'finding-other', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      ],
      associations: [{ findingId: 'finding-primary', reportId: clippy.reportId, resultIndex: 1 }],
    });

    expect(projection.findings[0]).toMatchObject({
      finding: { id: 'finding-primary', evidenceLevel: 'static_tool' },
      correlation: 'matched',
      evidence: {
        reportId: clippy.reportId,
        resultIndex: 1,
        tool: { name: 'clippy', version: '1.82.0' },
        ruleId: 'clippy::unwrap_used',
        severity: 'high',
        path: 'crates/engine/src/dispatcher.rs',
        startLine: 88,
        endLine: 91,
        evidenceLevel: 'static_tool',
      },
    });
    expect(projection.findings[1]?.correlation).toBe('unrelated');
    expect(projection.findings[1]?.finding.evidenceLevel).toBe('model_inferred');
    expect(projection.findings[1]?.evidence).toBeUndefined();

    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain('full-name-canary');
    expect(serialized).not.toContain('run-zero-private-canary');
    expect(serialized).not.toContain('run-one-private-canary');
    expect(serialized).not.toContain('spoofed');
  });

  it('rejects contradictory tool.driver.name or tool.driver.version on any run in a multi-run export', () => {
    const clippy = TOOL_SPECS[0]!;
    const mismatchedRunName = {
      version: '2.1.0',
      runs: [
        makeRun({
          toolName: clippy.toolName,
          toolVersion: clippy.toolVersion,
          results: [],
        }),
        makeRun({
          toolName: 'golangci-lint',
          toolVersion: clippy.toolVersion,
          results: [],
        }),
      ],
    };
    const mismatchedRunVersion = {
      version: '2.1.0',
      runs: [
        makeRun({
          toolName: clippy.toolName,
          toolVersion: clippy.toolVersion,
          results: [],
        }),
        makeRun({
          toolName: clippy.toolName,
          toolVersion: '1.81.0',
          results: [],
        }),
      ],
    };

    expectNormalizationReason(
      () =>
        checkCleanCodeReportCoverage({
          scope,
          expectations: [expectations[0]!],
          deliveries: [makeDelivery(clippy, mismatchedRunName)],
        }),
      'invalid_provenance',
    );
    expectNormalizationReason(
      () =>
        checkCleanCodeReportCoverage({
          scope,
          expectations: [expectations[0]!],
          deliveries: [makeDelivery(clippy, mismatchedRunVersion)],
        }),
      'invalid_provenance',
    );
  });

  it('surfaces missing artifact, unexpected tool and wrong head while admitting one valid sibling report', () => {
    const [clippy, golangci, sonarqube, sonarcloud] = TOOL_SPECS;
    const deliveries: CleanCodeCiDelivery[] = [
      // Valid sibling report
      makeDelivery(clippy, makeStandardDocument(clippy, 'valid-sibling-canary')),
      // Wrong head for golangci-lint (payload must not leak)
      makeDelivery(golangci, makeStandardDocument(golangci, 'wrong-head-private-canary'), {
        headSha: wrongHeadSha,
      }),
      // Unexpected artifact ID carrying an unexpected tool name
      makeDelivery(sonarqube, makeStandardDocument(sonarqube, 'unexpected-tool-private-canary'), {
        artifactId: 'semgrep-extra',
        toolName: 'semgrep',
        toolVersion: '1.90.0',
      }),
      // sonarcloud is intentionally omitted (missing artifact)
      // sonarqube is also missing because only the unexpected artifactId was delivered
    ];

    const coverage = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!, expectations[1]!, expectations[2]!, expectations[3]!],
      deliveries,
    });

    expect(coverage.complete).toBe(false);
    expect(coverage.expectedCount).toBe(4);
    expect(coverage.admittedCount).toBe(1);
    expect(coverage.missingArtifactIds).toEqual([
      golangci.artifactId,
      sonarqube.artifactId,
      sonarcloud.artifactId,
    ]);
    expect(coverage.issues).toEqual([
      { code: 'mismatched', artifactId: golangci.artifactId },
      { code: 'unexpected', artifactId: 'semgrep-extra' },
    ]);
    expect(coverage.reports).toHaveLength(1);
    expect(coverage.reports[0]?.tool).toEqual({
      name: clippy.toolName,
      version: clippy.toolVersion,
    });

    const coverageText = JSON.stringify(coverage);
    expect(coverageText).not.toContain('wrong-head-private-canary');
    expect(coverageText).not.toContain('unexpected-tool-private-canary');

    const projection = projectCleanCodeResultLinks({
      scope,
      complete: coverage.complete,
      reports: [{ ...scope, reportId: clippy.reportId, evidence: coverage.reports[0]! }],
      findings: [{ id: 'finding-clippy', headSha: scope.headSha, evidenceLevel: 'model_inferred' }],
      associations: [{ findingId: 'finding-clippy', reportId: clippy.reportId, resultIndex: 0 }],
    });

    expect(projection.availability).toBe('incomplete');
    expect(projection.findings[0]).toEqual({
      finding: { id: 'finding-clippy', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      correlation: 'unknown',
    });
    expect(projection.card).toBe('CleanCode CI evidence collection is incomplete.');
    expect(projection.summary).toBe('CleanCode CI evidence collection is incomplete.');
    expect(JSON.stringify(projection)).not.toContain('valid-sibling-canary');
  });

  it('rejects an unexpected tool provenance on an expected artifact ID', () => {
    const clippy = TOOL_SPECS[0]!;
    const coverage = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [
        makeDelivery(
          clippy,
          {
            version: '2.1.0',
            runs: [makeRun({ toolName: 'semgrep', toolVersion: '1.90.0', results: [] })],
          },
          { toolName: 'semgrep', toolVersion: '1.90.0' },
        ),
      ],
    });
    expect(coverage.complete).toBe(false);
    expect(coverage.admittedCount).toBe(0);
    expect(coverage.missingArtifactIds).toEqual([clippy.artifactId]);
    expect(coverage.issues).toEqual([{ code: 'mismatched', artifactId: clippy.artifactId }]);
  });

  it('reports absent and unrelated states cleanly when coverage is complete', () => {
    const clippy = TOOL_SPECS[0]!;
    const absentCoverage = checkCleanCodeReportCoverage({
      scope,
      expectations: [],
      deliveries: [],
    });
    expect(absentCoverage.complete).toBe(true);
    expect(absentCoverage.reports).toHaveLength(0);

    const absent = projectCleanCodeResultLinks({
      scope,
      complete: absentCoverage.complete,
      reports: [],
      findings: [{ id: 'finding-none', headSha: scope.headSha, evidenceLevel: 'model_inferred' }],
      associations: [],
    });
    expect(absent.availability).toBe('absent');
    expect(absent.findings[0]?.correlation).toBe('absent');
    expect(absent.card).toBe('No CleanCode CI evidence is available.');

    const siblingCoverage = checkCleanCodeReportCoverage({
      scope,
      expectations: [expectations[0]!],
      deliveries: [makeDelivery(clippy, makeStandardDocument(clippy, 'unrelated-canary'))],
    });
    const unrelated = projectCleanCodeResultLinks({
      scope,
      complete: siblingCoverage.complete,
      reports: [{ ...scope, reportId: clippy.reportId, evidence: siblingCoverage.reports[0]! }],
      findings: [
        { id: 'finding-unrelated', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
      ],
      associations: [],
    });
    expect(unrelated.availability).toBe('available');
    expect(unrelated.findings[0]?.correlation).toBe('unrelated');
    expect(unrelated.findings[0]?.finding.evidenceLevel).toBe('model_inferred');
    expect(unrelated.card).toBe(
      'CleanCode CI evidence is available: 0 matched and 1 unrelated finding(s).',
    );
    expect(JSON.stringify(unrelated)).not.toContain('unrelated-canary');
  });

  it('enforces the normalizer checks on SARIF version, suppressions, kind and relative diagnostic paths', () => {
    const sonarcloud = TOOL_SPECS[3]!;
    const baseRun = (result: Record<string, unknown>) => ({
      version: '2.1.0',
      runs: [
        makeRun({
          toolName: sonarcloud.toolName,
          toolVersion: sonarcloud.toolVersion,
          results: [result],
        }),
      ],
    });

    const cases: readonly [string, unknown, NormalizationError['reason']][] = [
      [
        'unsupported SARIF version',
        {
          version: '2.0.0',
          runs: [
            makeRun({
              toolName: sonarcloud.toolName,
              toolVersion: sonarcloud.toolVersion,
              results: [],
            }),
          ],
        },
        'unsupported_format',
      ],
      [
        'non-fail result kind',
        baseRun(
          makeResult({
            ruleId: sonarcloud.ruleId,
            level: 'warning',
            message: 'ignored',
            path: sonarcloud.path,
            startLine: 10,
            extra: { kind: 'informational' },
          }),
        ),
        'invalid_sarif',
      ],
      [
        'non-empty suppressions',
        baseRun(
          makeResult({
            ruleId: sonarcloud.ruleId,
            level: 'warning',
            message: 'ignored',
            path: sonarcloud.path,
            startLine: 10,
            extra: { suppressions: [{ kind: 'inSource' }] },
          }),
        ),
        'invalid_sarif',
      ],
      [
        'path traversal URI',
        baseRun(
          makeResult({
            ruleId: sonarcloud.ruleId,
            level: 'warning',
            message: 'ignored',
            path: '../outside/secret.ts',
            startLine: 10,
          }),
        ),
        'invalid_sarif',
      ],
      [
        'uriBaseId on artifactLocation',
        baseRun({
          ruleId: sonarcloud.ruleId,
          level: 'warning',
          message: { text: 'ignored' },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: sonarcloud.path, uriBaseId: '%SRCROOT%' },
                region: { startLine: 10 },
              },
            },
          ],
        }),
        'invalid_sarif',
      ],
    ];

    for (const [_label, document, reason] of cases) {
      expectNormalizationReason(
        () =>
          checkCleanCodeReportCoverage({
            scope,
            expectations: [expectations[3]!],
            deliveries: [makeDelivery(sonarcloud, document)],
          }),
        reason,
      );
    }
  });
});
