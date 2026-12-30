import { describe, expect, it } from 'vitest';
import { projectHelmLintCoverage, type HelmLintObservation } from '../src/helm-lint-coverage.js';

type Fixture = {
  chart: { name: string; version: string };
  revision: string;
  toolVersion: string;
  expectedChecks: { id: string; templatePath: string }[];
  report: {
    chart: { name: string; version: string };
    revision: string;
    toolVersion: string;
    checkedCheckIds: string[];
    status: 'completed' | 'failed';
    truncated: boolean;
    observations: HelmLintObservation[];
  };
};

const base = (): Fixture => ({
  chart: { name: 'shop', version: '2.1.0' },
  revision: 'render-42',
  toolVersion: '3.16.4',
  expectedChecks: [
    { id: 'templates/deployment.yaml', templatePath: 'templates/deployment.yaml' },
    { id: 'templates/service.yaml', templatePath: 'templates/service.yaml' },
  ],
  report: {
    chart: { name: 'shop', version: '2.1.0' },
    revision: 'render-42',
    toolVersion: '3.16.4',
    checkedCheckIds: ['templates/deployment.yaml', 'templates/service.yaml'],
    status: 'completed' as 'completed' | 'failed',
    truncated: false,
    observations: [],
  },
});

describe('Helm lint coverage projection', () => {
  it('returns clean static_tool evidence only for a completed exact inventory', () => {
    const result = projectHelmLintCoverage(base());
    expect(result).toMatchObject({
      status: 'clean',
      evidenceLevel: 'static_tool',
      source: 'static_tool',
      checkedCount: 2,
      findings: [],
    });
  });

  it('rejects an empty expected inventory instead of returning clean evidence', () => {
    const value = base();
    value.expectedChecks = [];
    value.report.checkedCheckIds = [];
    expect(() => projectHelmLintCoverage(value)).toThrow();
  });

  it('keeps warnings and errors located and deduplicates identical observations', () => {
    const value = base();
    value.report.observations = [
      {
        checkId: 'templates/deployment.yaml',
        severity: 'warning',
        code: 'chart-metadata',
        line: 4,
      },
      {
        checkId: 'templates/deployment.yaml',
        severity: 'warning',
        code: 'chart-metadata',
        line: 4,
      },
      { checkId: 'templates/service.yaml', severity: 'error', code: 'service-port', line: 12 },
    ];
    const result = projectHelmLintCoverage(value);
    expect(result.status).toBe('findings');
    expect(result.findings).toEqual([
      {
        checkId: 'templates/deployment.yaml',
        severity: 'warning',
        code: 'chart-metadata',
        source: { templatePath: 'templates/deployment.yaml', line: 4, column: null },
        evidenceLevel: 'static_tool',
      },
      {
        checkId: 'templates/service.yaml',
        severity: 'error',
        code: 'service-port',
        source: { templatePath: 'templates/service.yaml', line: 12, column: null },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.duplicatesRemoved).toBe(1);
  });

  it('keeps charts sharing template names isolated by chart identity', () => {
    const first = base();
    const second = base();
    first.report.observations = [
      { checkId: 'templates/deployment.yaml', severity: 'warning', code: 'shop-rule', line: 4 },
    ];
    second.chart = { name: 'billing', version: '2.1.0' };
    second.report = { ...second.report, chart: second.chart };
    second.report.observations = [
      { checkId: 'templates/deployment.yaml', severity: 'error', code: 'billing-rule', line: 4 },
    ];
    expect(projectHelmLintCoverage(first)).toMatchObject({
      chart: { name: 'shop' },
      findings: [{ code: 'shop-rule' }],
    });
    expect(projectHelmLintCoverage(second)).toMatchObject({
      chart: { name: 'billing' },
      findings: [{ code: 'billing-rule' }],
    });
  });

  it('rejects stale chart revisions and tool versions', () => {
    const value = base();
    expect(() =>
      projectHelmLintCoverage({
        ...value,
        report: { ...value.report, revision: 'render-41' },
      }),
    ).toThrow();
    expect(() =>
      projectHelmLintCoverage({
        ...value,
        report: { ...value.report, toolVersion: '3.15.0' },
      }),
    ).toThrow();
  });

  it('does not infer success from a failed invocation without findings', () => {
    const value = base();
    value.report.status = 'failed';
    expect(projectHelmLintCoverage(value)).toMatchObject({ status: 'failed', evidenceLevel: null });
  });

  it('marks a truncated report incomplete even when it claims completion', () => {
    const value = base();
    value.report.truncated = true;
    expect(projectHelmLintCoverage(value)).toMatchObject({
      status: 'incomplete',
      evidenceLevel: null,
    });
  });

  it('marks an absent report unavailable and missing expected checks incomplete', () => {
    const value = base();
    expect(
      projectHelmLintCoverage({
        chart: value.chart,
        revision: value.revision,
        toolVersion: value.toolVersion,
        expectedChecks: value.expectedChecks,
      }),
    ).toMatchObject({
      status: 'unavailable',
      evidenceLevel: null,
    });
    value.report.observations = [];
    value.report.checkedCheckIds = value.report.checkedCheckIds.slice(0, 1);
    expect(projectHelmLintCoverage(value)).toMatchObject({
      status: 'incomplete',
      evidenceLevel: null,
    });
  });

  it('rejects conflicting identities and unsafe or out of inventory locations', () => {
    const value = base();
    value.expectedChecks = [
      ...value.expectedChecks,
      { id: 'other', templatePath: 'templates/deployment.yaml' },
    ];
    expect(() => projectHelmLintCoverage(value)).toThrow();
    const next = base();
    next.report.observations = [
      { checkId: 'templates/missing.yaml', severity: 'error', code: 'bad', line: 1 },
    ];
    expect(() => projectHelmLintCoverage(next)).toThrow();
  });

  it('distinguishes conflicting observations at one source location', () => {
    const value = base();
    value.report.observations = [
      { checkId: 'templates/service.yaml', severity: 'warning', code: 'port', line: 8 },
      { checkId: 'templates/service.yaml', severity: 'error', code: 'port', line: 8 },
    ];
    expect(projectHelmLintCoverage(value)).toMatchObject({
      status: 'conflicting',
      evidenceLevel: null,
      findings: [],
    });
  });

  it('omits arbitrary input fields and bounds inventories and observations', () => {
    const value = base();
    const result = projectHelmLintCoverage({
      ...value,
      chart: { ...value.chart, privateNote: 'do not return' },
      report: { ...value.report!, console: 'raw console output' },
    } as unknown as Parameters<typeof projectHelmLintCoverage>[0]);
    expect(JSON.stringify(result)).not.toMatch(/do not return|raw console output/);
    expect(() =>
      projectHelmLintCoverage({
        ...value,
        expectedChecks: Array(10001).fill(value.expectedChecks[0]),
      }),
    ).toThrow();
  });
});
