import { describe, expect, it } from 'vitest';
import { joinPromtoolRuleTestEvidence } from '../src/promtool-rule-test-join.js';

const headSha = 'a'.repeat(40);
const changed = {
  status: 'complete' as const,
  revision: headSha,
  rules: [
    { file: 'rules/api.yml', group: 'api', alert: 'Latency', labels: { severity: 'page' } },
    { file: 'rules/worker.yml', group: 'worker', alert: 'Latency', labels: { severity: 'ticket' } },
  ],
};
const tests = {
  status: 'available' as const,
  revision: headSha,
  ruleFiles: ['rules/api.yml', 'rules/worker.yml'],
  cases: [
    {
      id: 'api-fires',
      file: 'rules/api.yml',
      group: 'api',
      alert: 'Latency',
      outcome: 'passed' as const,
      expectation: 'firing' as const,
      expectedLabels: { severity: 'page' },
    },
    {
      id: 'api-none',
      file: 'rules/api.yml',
      group: 'api',
      alert: 'Latency',
      outcome: 'passed' as const,
      expectation: 'no_alert' as const,
    },
    {
      id: 'worker-wrong-label',
      file: 'rules/worker.yml',
      group: 'worker',
      alert: 'Latency',
      outcome: 'passed' as const,
      expectation: 'firing' as const,
      expectedLabels: { severity: 'page' },
    },
  ],
};
const ruleEvidence = (patch: Record<string, unknown> = {}) => ({
  headSha,
  inventory: { headSha, complete: true, paths: ['rules/api.yml', 'rules/worker.yml'] },
  invocation: {
    headSha,
    status: 'executed' as const,
    toolVersion: '2.54.0',
    files: [
      {
        path: 'rules/api.yml',
        diagnostics: [{ rule: 'BadExpr', message: 'synthetic parse error' }],
      },
      { path: 'rules/worker.yml', diagnostics: [] },
    ],
  },
  ...patch,
});
const join = (
  rulePatch: Record<string, unknown> = {},
  changedPatch: Record<string, unknown> = {},
  testsPatch: Record<string, unknown> = {},
) => {
  const observations =
    testsPatch.status === 'unavailable' ? testsPatch : { ...tests, ...testsPatch };
  return joinPromtoolRuleTestEvidence({
    ruleEvidence: ruleEvidence(rulePatch) as never,
    changed: { ...changed, ...changedPatch } as never,
    observations: observations as never,
  });
};

describe('promtool rule and alert test evidence join', () => {
  it('joins per-alert cases to file status while retaining file diagnostics once', () => {
    const result = join();
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.ruleFiles).toEqual([
      {
        path: 'rules/api.yml',
        status: 'checked',
        diagnostics: [{ rule: 'BadExpr', message: 'synthetic parse error' }],
        evidenceLevel: 'static_tool',
      },
      {
        path: 'rules/worker.yml',
        status: 'checked',
        diagnostics: [],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      result.alerts.map((row) => ({
        file: row.file,
        group: row.group,
        alert: row.alert,
        ruleFileChecked: row.ruleFileChecked,
        ruleFileStatus: row.ruleFileStatus,
        testStatus: row.testStatus,
        passingFiring: row.passingFiring,
        passingNoAlert: row.passingNoAlert,
        diagnosticFile: row.diagnosticFile,
      })),
    ).toEqual([
      {
        file: 'rules/api.yml',
        group: 'api',
        alert: 'Latency',
        ruleFileChecked: true,
        ruleFileStatus: 'checked',
        testStatus: 'covered',
        passingFiring: ['api-fires'],
        passingNoAlert: ['api-none'],
        diagnosticFile: 'rules/api.yml',
      },
      {
        file: 'rules/worker.yml',
        group: 'worker',
        alert: 'Latency',
        ruleFileChecked: true,
        ruleFileStatus: 'checked',
        testStatus: 'label_mismatch',
        passingFiring: [],
        passingNoAlert: [],
        diagnosticFile: 'rules/worker.yml',
      },
    ]);
    expect(result.ruleFiles[0]?.diagnostics).toHaveLength(1);
    expect(result.alerts[0]?.testStatus).toBe('covered');
  });

  it('keeps passing cases visible when the owning rule file has diagnostics', () => {
    const result = join();
    expect(result.ruleFiles[0]).toMatchObject({
      status: 'checked',
      diagnostics: [{ rule: 'BadExpr' }],
    });
    expect(result.alerts[0]).toMatchObject({
      ruleFileChecked: true,
      testStatus: 'covered',
      passingFiring: ['api-fires'],
    });
  });

  it('distinguishes untested alerts from unavailable test inventory', () => {
    const untested = join({}, {}, { cases: [] });
    expect(untested.alerts[0]?.testStatus).toBe('untested');
    const unavailable = join({}, {}, { status: 'unavailable' });
    expect(unavailable.alerts[0]?.testStatus).toBe('unavailable');
  });

  it('retains firing and no-alert results with a failed rule invocation', () => {
    const result = join({ invocation: { headSha, status: 'failed', files: [] } });
    expect(result.ruleFiles.every((file) => file.status === 'not-run')).toBe(true);
    expect(result.alerts[0]).toMatchObject({
      ruleFileChecked: false,
      ruleFileStatus: 'not-run',
      testStatus: 'covered',
      passingFiring: ['api-fires'],
      passingNoAlert: ['api-none'],
    });
  });

  it('shows missing rule output and partial file inventory without calling either clean', () => {
    const missing = join({ invocation: { ...ruleEvidence().invocation, files: [] } });
    expect(missing.ruleFiles[0]?.status).toBe('missing-output');
    expect(missing.alerts[0]).toMatchObject({
      ruleFileChecked: false,
      ruleFileStatus: 'missing-output',
    });
    const partial = join({
      inventory: { headSha, complete: false, paths: ['rules/api.yml'] },
      invocation: {
        headSha,
        status: 'executed',
        toolVersion: '2.54.0',
        files: [
          {
            path: 'rules/api.yml',
            diagnostics: [{ rule: 'BadExpr', message: 'synthetic parse error' }],
          },
        ],
      },
    });
    expect(partial.status).toBe('incomplete');
    expect(partial.ruleFiles).toHaveLength(1);
    expect(partial.alerts[0]).toMatchObject({ ruleFileChecked: true, ruleFileStatus: 'checked' });
    expect(partial.alerts[1]).toMatchObject({
      ruleFileChecked: false,
      ruleFileStatus: 'not-in-inventory',
    });
  });

  it('marks mismatched revisions unavailable while preserving alert rows', () => {
    const result = join({}, {}, { revision: 'b'.repeat(40) });
    expect(result.status).toBe('revision-mismatch');
    expect(result.alerts.every((row) => row.testStatus === 'unavailable')).toBe(true);
    const ruleRevision = join({
      headSha: 'b'.repeat(40),
      inventory: {
        headSha: 'b'.repeat(40),
        complete: true,
        paths: ['rules/api.yml', 'rules/worker.yml'],
      },
      invocation: { headSha: 'b'.repeat(40), status: 'executed', toolVersion: '2.54.0', files: [] },
    });
    expect(ruleRevision.status).toBe('revision-mismatch');
    expect(ruleRevision.alerts.every((row) => row.testStatus === 'unavailable')).toBe(true);
  });

  it('rejects excessive joined alert rows', () => {
    const rules = Array.from({ length: 10_001 }, (_, index) => ({
      file: 'rules/api.yml',
      group: `g-${index}`,
      alert: 'A',
      labels: {},
    }));
    expect(() => join({}, { rules })).toThrow();
  });
});
