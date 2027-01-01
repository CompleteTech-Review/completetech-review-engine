import { describe, expect, it } from 'vitest';
import { assessAccessFirstPlaywrightProjectRetries } from '../src/accessfirst-project-retries.js';

const scope = { installationId: 41, repositoryId: 73, headSha: 'a'.repeat(40) };
const finding = {
  ...scope,
  rule: 'keyboard/no-trap',
  target: 'dialog',
  findingType: 'keyboard' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const report = (id: string, index: number, outcome: 'failed' | 'passed' = 'failed') => ({
  id,
  ...scope,
  cases: [{ index, outcome, failureText: 'failure text is not identity' }],
});
const attempt = (
  testId: string,
  id: string,
  number: number,
  count: number,
  reportId: string,
  caseIndex: number,
  project = 'chromium',
) => ({
  ...scope,
  testId,
  project,
  attemptId: id,
  attemptNumber: number,
  attemptCount: count,
  finalAttemptId: `a${count}`,
  reportId,
  caseIndex,
});
const association = (reportId: string, caseIndex: number) => ({
  reportId,
  caseIndex,
  rule: finding.rule,
  target: finding.target,
  verified: true as const,
});
const owner = (reportId: string, project = 'chromium') => ({
  reportId,
  project,
  ...scope,
  verified: true as const,
});
const setup = (
  reports: ReturnType<typeof report>[],
  attempts: ReturnType<typeof attempt>[],
  complete = true,
) => ({
  inventory: {
    scope,
    finding,
    complete,
    reports,
    associations: reports.map((item) => association(item.id, item.cases[0]!.index)),
  },
  attempts,
  attribution: { complete, reports: reports.map((item) => owner(item.id)) },
});
const assess = (value: ReturnType<typeof setup>, attribution = value.attribution) =>
  assessAccessFirstPlaywrightProjectRetries(value, 'chromium', attribution);

describe('AccessFirst Playwright project retries', () => {
  it('uses only the final case for failed-then-passed and passed-then-failed retries', () => {
    const failThenPass = setup(
      [report('r1', 4, 'failed'), report('r2', 4, 'passed')],
      [attempt('logical', 'a1', 1, 2, 'r1', 4), attempt('logical', 'a2', 2, 2, 'r2', 4)],
    );
    expect(assess(failThenPass).evidenceLevel).toBe('model_inferred');
    const passThenFail = setup(
      [report('r1', 4, 'passed'), report('r2', 4, 'failed')],
      [attempt('logical', 'a1', 1, 2, 'r1', 4), attempt('logical', 'a2', 2, 2, 'r2', 4)],
    );
    expect(assess(passThenFail).evidenceLevel).toBe('test_reproduced');
  });

  it('keeps a missing final report incomplete in both surfaces', () => {
    const value = setup(
      [report('r1', 4, 'failed')],
      [attempt('logical', 'a1', 1, 2, 'r1', 4), attempt('logical', 'a2', 2, 2, 'missing', 4)],
      false,
    );
    const result = assess(value);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.card).toContain('incomplete');
    expect(result.summary).toBe(result.card);
  });

  it('rejects duplicate report ownership and foreign heads', () => {
    const value = setup([report('r1', 4)], [attempt('logical', 'a1', 1, 1, 'r1', 4)]);
    expect(() =>
      assess(value, { ...value.attribution, complete: false, reports: [owner('r1'), owner('r1')] }),
    ).toThrow();
    const foreignHead = { ...attempt('logical', 'a1', 1, 1, 'r1', 4), headSha: 'b'.repeat(40) };
    expect(() => assess({ ...value, attempts: [foreignHead] })).toThrow();
  });

  it('keeps equal case indexes in distinct project reports associated independently', () => {
    const chromium = report('chromium-report', 4, 'failed');
    const firefox = report('firefox-report', 4, 'passed');
    const value = setup(
      [chromium, firefox],
      [attempt('same logical label', 'a1', 1, 1, chromium.id, 4)],
    );
    const attributed = {
      complete: true,
      reports: [owner(chromium.id), owner(firefox.id, 'firefox')],
    };
    expect(assess(value, attributed).evidenceLevel).toBe('test_reproduced');
  });
});
