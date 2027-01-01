import { describe, expect, it } from 'vitest';
import {
  evaluateFrontendCompilerProjectRetries,
  type AttemptDiagnosticLink,
  type CompilerProjectAttemptReport,
  type ExpectedCompilerProject,
} from '../src/frontend-compiler-project-retries.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const otherHead = { ...scope, headSha: 'b'.repeat(40) };
const otherRepo = { ...scope, repositoryId: 99 };
const otherInstall = { ...scope, installationId: 88 };

const errorDiagnostic = {
  code: 2304,
  category: 'error' as const,
  path: 'src/shared.ts',
  span: { startLine: 7, startColumn: 3, endLine: 7, endColumn: 10 },
};

const warningDiagnostic = {
  code: 6133,
  category: 'warning' as const,
  path: 'src/shared.ts',
  span: { startLine: 7, startColumn: 3, endLine: 7, endColumn: 10 },
};

const expected = (
  projectId: string,
  attemptId: string,
  overrides: Partial<ExpectedCompilerProject> = {},
): ExpectedCompilerProject => ({
  projectId,
  attemptId,
  configPath: `packages/${projectId}/tsconfig.json`,
  pinnedVersion: '5.9.3',
  ...overrides,
});

const report = (
  projectId: string,
  attemptId: string,
  overrides: Partial<CompilerProjectAttemptReport> = {},
): CompilerProjectAttemptReport => ({
  ...scope,
  projectId,
  attemptId,
  configPath: `packages/${projectId}/tsconfig.json`,
  status: 'succeeded',
  pinnedVersion: '5.9.3',
  executedVersion: '5.9.3',
  diagnostics: [errorDiagnostic],
  ...overrides,
});

const link = (
  findingId: string,
  projectId: string,
  attemptId: string,
  diagnosticIndex = 0,
  overrides: Partial<AttemptDiagnosticLink> = {},
): AttemptDiagnosticLink => ({
  ...scope,
  findingId,
  projectId,
  attemptId,
  diagnosticIndex,
  verified: true,
  ...overrides,
});

const findings = [
  { id: 'f-retried', evidenceLevel: 'model_inferred' as const },
  { id: 'f-unaffected', evidenceLevel: 'model_inferred' as const },
  { id: 'f-strong', evidenceLevel: 'runtime_verified' as const },
];

describe('FrontendForge compiler project retry selection', () => {
  it('prevents a stale error at the same diagnostic index from upgrading a finding after a successful retry', () => {
    const result = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2'), expected('admin', 'attempt-1')],
      reports: [
        report('web', 'attempt-1', { status: 'succeeded', diagnostics: [errorDiagnostic] }),
        report('web', 'attempt-2', { status: 'succeeded', diagnostics: [warningDiagnostic] }),
        report('admin', 'attempt-1', { status: 'succeeded', diagnostics: [errorDiagnostic] }),
      ],
      findings,
      links: [
        link('f-retried', 'web', 'attempt-1', 0),
        link('f-unaffected', 'admin', 'attempt-1', 0),
      ],
    });

    expect(result.findings).toEqual([
      { id: 'f-retried', evidenceLevel: 'model_inferred' },
      { id: 'f-unaffected', evidenceLevel: 'static_tool' },
      { id: 'f-strong', evidenceLevel: 'runtime_verified' },
    ]);
    expect(result.selectedProjects).toEqual([
      {
        projectId: 'web',
        attemptId: 'attempt-2',
        configPath: 'packages/web/tsconfig.json',
        status: 'succeeded',
        missingReport: false,
      },
      {
        projectId: 'admin',
        attemptId: 'attempt-1',
        configPath: 'packages/admin/tsconfig.json',
        status: 'succeeded',
        missingReport: false,
      },
    ]);
    expect(result.card).toBe('TypeScript diagnostics available.');
    expect(result.summary).toBe(result.card);
  });

  it('produces identical results when retried reports and links arrive out of order', () => {
    const baseInput = {
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2'), expected('admin', 'attempt-1')],
      findings,
    };

    const forward = evaluateFrontendCompilerProjectRetries({
      ...baseInput,
      reports: [
        report('web', 'attempt-1', { diagnostics: [errorDiagnostic] }),
        report('web', 'attempt-2', { diagnostics: [] }),
        report('admin', 'attempt-1', { diagnostics: [errorDiagnostic] }),
      ],
      links: [link('f-retried', 'web', 'attempt-1', 0), link('f-unaffected', 'admin', 'attempt-1')],
    });

    const reordered = evaluateFrontendCompilerProjectRetries({
      ...baseInput,
      reports: [
        report('admin', 'attempt-1', { diagnostics: [errorDiagnostic] }),
        report('web', 'attempt-2', { diagnostics: [] }),
        report('web', 'attempt-1', { diagnostics: [errorDiagnostic] }),
      ],
      links: [link('f-unaffected', 'admin', 'attempt-1'), link('f-retried', 'web', 'attempt-1', 0)],
    });

    expect(reordered).toEqual(forward);
  });

  it('ignores reused project names and attempt identities from separate scopes', () => {
    const result = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2')],
      reports: [
        report('web', 'attempt-2', { ...otherHead, diagnostics: [errorDiagnostic] }),
        report('web', 'attempt-2', { ...otherRepo, diagnostics: [errorDiagnostic] }),
        report('web', 'attempt-2', { ...otherInstall, diagnostics: [errorDiagnostic] }),
        report('web', 'attempt-2', { diagnostics: [] }),
      ],
      findings: [{ id: 'f-retried', evidenceLevel: 'model_inferred' }],
      links: [
        link('f-retried', 'web', 'attempt-2', 0, otherHead),
        link('f-retried', 'web', 'attempt-2', 0, otherRepo),
        link('f-retried', 'web', 'attempt-2', 0, otherInstall),
      ],
    });

    expect(result.findings).toEqual([{ id: 'f-retried', evidenceLevel: 'model_inferred' }]);
    expect(result.card).toBe('TypeScript compilation succeeded with no diagnostics.');
    expect(result.summary).toBe(result.card);
  });

  it('treats missing selected reports as unavailable when none succeed and incomplete when unaffected projects remain current', () => {
    const allMissing = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2')],
      reports: [report('web', 'attempt-1', { diagnostics: [errorDiagnostic] })],
      findings: [{ id: 'f-retried', evidenceLevel: 'model_inferred' }],
      links: [link('f-retried', 'web', 'attempt-1', 0)],
    });

    expect(allMissing.findings).toEqual([{ id: 'f-retried', evidenceLevel: 'model_inferred' }]);
    expect(allMissing.selectedProjects[0]?.missingReport).toBe(true);
    expect(allMissing.card).toBe('TypeScript diagnostics unavailable: compiler output missing.');
    expect(allMissing.summary).toBe(allMissing.card);

    const partialMissing = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2'), expected('admin', 'attempt-1')],
      reports: [
        report('web', 'attempt-1', { diagnostics: [errorDiagnostic] }),
        report('admin', 'attempt-1', { diagnostics: [errorDiagnostic] }),
      ],
      findings,
      links: [
        link('f-retried', 'web', 'attempt-1', 0),
        link('f-unaffected', 'admin', 'attempt-1', 0),
      ],
    });

    expect(partialMissing.findings).toEqual([
      { id: 'f-retried', evidenceLevel: 'model_inferred' },
      { id: 'f-unaffected', evidenceLevel: 'static_tool' },
      { id: 'f-strong', evidenceLevel: 'runtime_verified' },
    ]);
    expect(partialMissing.card).toBe('TypeScript diagnostics availability is incomplete.');
    expect(partialMissing.selectedProjects).toEqual([
      {
        projectId: 'web',
        attemptId: 'attempt-2',
        configPath: 'packages/web/tsconfig.json',
        status: 'missing',
        missingReport: true,
      },
      {
        projectId: 'admin',
        attemptId: 'attempt-1',
        configPath: 'packages/admin/tsconfig.json',
        status: 'succeeded',
        missingReport: false,
      },
    ]);
  });

  it('keeps partial execution incomplete and never upgrades findings from partial projects', () => {
    const result = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2'), expected('admin', 'attempt-1')],
      reports: [
        report('web', 'attempt-2', { status: 'partial', diagnostics: [errorDiagnostic] }),
        report('admin', 'attempt-1', { status: 'succeeded', diagnostics: [errorDiagnostic] }),
      ],
      findings,
      links: [
        link('f-retried', 'web', 'attempt-2', 0),
        link('f-unaffected', 'admin', 'attempt-1', 0),
      ],
    });

    expect(result.findings).toEqual([
      { id: 'f-retried', evidenceLevel: 'model_inferred' },
      { id: 'f-unaffected', evidenceLevel: 'static_tool' },
      { id: 'f-strong', evidenceLevel: 'runtime_verified' },
    ]);
    expect(result.card).toBe('TypeScript diagnostics availability is incomplete.');
  });

  it('rejects mismatched compiler pins, config drift, duplicate selected attempts, unknown projects and unverified links', () => {
    const run = (overrides: Record<string, unknown>) => () =>
      evaluateFrontendCompilerProjectRetries({
        scope,
        complete: true,
        otherCiEvidencePresent: false,
        expectedProjects: [expected('web', 'attempt-2')],
        reports: [report('web', 'attempt-2')],
        findings: [{ id: 'f-retried', evidenceLevel: 'model_inferred' }],
        links: [link('f-retried', 'web', 'attempt-2', 0)],
        ...overrides,
      });

    expect(run({ reports: [report('web', 'attempt-2', { executedVersion: '5.8.4' })] })).toThrow(
      NormalizationError,
    );
    expect(run({ reports: [report('web', 'attempt-2', { pinnedVersion: '5.8.4' })] })).toThrow(
      NormalizationError,
    );
    expect(
      run({
        reports: [report('web', 'attempt-2', { configPath: 'packages/other/tsconfig.json' })],
      }),
    ).toThrow(NormalizationError);
    expect(run({ reports: [report('web', 'attempt-2'), report('web', 'attempt-2')] })).toThrow(
      NormalizationError,
    );
    expect(run({ links: [link('f-retried', 'unknown', 'attempt-2', 0)] })).toThrow(
      NormalizationError,
    );
    expect(
      run({ links: [{ ...link('f-retried', 'web', 'attempt-2', 0), verified: false }] }),
    ).toThrow(NormalizationError);
    expect(run({ complete: false })).toThrow(NormalizationError);
  });

  it('allows stale attempts to have older compiler pins or configs when the current attempt matches', () => {
    const result = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [expected('web', 'attempt-2')],
      reports: [
        report('web', 'attempt-1', {
          pinnedVersion: '5.8.4',
          executedVersion: '5.8.4',
          configPath: 'packages/web/tsconfig.old.json',
          diagnostics: [errorDiagnostic],
        }),
        report('web', 'attempt-2', { diagnostics: [] }),
      ],
      findings: [{ id: 'f-retried', evidenceLevel: 'model_inferred' }],
      links: [link('f-retried', 'web', 'attempt-1', 0)],
    });

    expect(result.findings).toEqual([{ id: 'f-retried', evidenceLevel: 'model_inferred' }]);
    expect(result.card).toBe('TypeScript compilation succeeded with no diagnostics.');
  });

  it('reports no CI evidence wording plainly when no projects are expected', () => {
    const none = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: false,
      expectedProjects: [],
      reports: [],
      findings: [],
      links: [],
    });
    expect(none.card).toBe('No CI evidence available.');
    expect(none.summary).toBe(none.card);

    const other = evaluateFrontendCompilerProjectRetries({
      scope,
      complete: true,
      otherCiEvidencePresent: true,
      expectedProjects: [],
      reports: [],
      findings: [],
      links: [],
    });
    expect(other.card).toBe('CI evidence available.');
    expect(other.summary).toBe(other.card);
  });
});
