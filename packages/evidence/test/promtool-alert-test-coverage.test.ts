import { describe, expect, it } from 'vitest';
import { comparePromtoolAlertTestCoverage } from '../src/promtool-alert-test-coverage.js';

const changed = (rules = [rule()]) => ({ status: 'complete' as const, revision: 'abc123', rules });
const rule = (overrides: Partial<AlertRule> = {}): AlertRule => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  labels: { severity: 'page', team: 'api' },
  ...overrides,
});
type AlertRule = { file: string; group: string; alert: string; labels: Record<string, string> };
const observation = (
  overrides: Partial<Omit<TestCase, 'expectedLabels'>> & {
    expectedLabels?: Record<string, string> | undefined;
  } = {},
): TestCase => {
  const { expectedLabels, ...rest } = overrides;
  return {
    id: 'case-1',
    file: 'rules/api.yml',
    group: 'api',
    alert: 'HighLatency',
    outcome: 'passed',
    expectation: 'firing',
    ...rest,
    ...(Object.hasOwn(overrides, 'expectedLabels')
      ? expectedLabels
        ? { expectedLabels }
        : {}
      : { expectedLabels: { team: 'api', severity: 'page' } }),
  };
};
type TestCase = {
  id: string;
  file: string;
  group: string;
  alert: string;
  outcome: 'passed' | 'failed';
  expectation: 'firing' | 'no_alert';
  expectedLabels?: Record<string, string>;
};
const observations = (
  cases: TestCase[] = [observation()],
  overrides: Record<string, unknown> = {},
) => ({
  status: 'available' as const,
  revision: 'abc123',
  ruleFiles: ['rules/api.yml'],
  cases,
  ...overrides,
});
const compare = (
  rules = [rule()],
  cases: TestCase[] = [observation()],
  overrides: Record<string, unknown> = {},
) =>
  comparePromtoolAlertTestCoverage({
    changed: changed(rules),
    observations: observations(cases, overrides),
  });

describe('promtool alert test coverage projection', () => {
  it('attributes passing firing expectations only to the exact file and group, including duplicate alert names', () => {
    const result = compare(
      [rule(), rule({ file: 'rules/worker.yml', group: 'worker' })],
      [observation(), observation({ id: 'unrelated', file: 'rules/worker.yml', group: 'other' })],
      { ruleFiles: ['rules/api.yml', 'rules/worker.yml'] },
    );
    expect(result.alerts.map(({ group, status }) => [group, status])).toEqual([
      ['api', 'covered'],
      ['worker', 'missing'],
    ]);
  });

  it('keeps explicit no-alert expectations, failed tests, missing cases and label mismatches distinct', () => {
    const result = compare(
      [rule()],
      [
        observation({ id: 'negative', expectation: 'no_alert', expectedLabels: undefined }),
        observation({ id: 'failed', outcome: 'failed' }),
        observation({ id: 'wrong-labels', expectedLabels: { severity: 'ticket', team: 'api' } }),
      ],
    );
    expect(result.alerts[0]).toMatchObject({
      passingFiring: [],
      passingNoAlert: ['negative'],
      failed: ['failed'],
      labelMismatches: ['wrong-labels'],
      status: 'negative_only',
    });
    expect(compare([rule()], []).alerts[0]?.status).toBe('missing');
  });

  it('reports a mismatch-only alert as label_mismatch', () => {
    expect(
      compare([rule()], [observation({ expectedLabels: { severity: 'ticket', team: 'api' } })])
        .alerts[0]?.status,
    ).toBe('label_mismatch');
  });

  it('preserves an own __proto__ label when comparing expected firing labels', () => {
    const ruleLabels = Object.fromEntries([['__proto__', 'a']]);
    const matchingLabels = Object.fromEntries([['__proto__', 'a']]);
    const mismatchingLabels = Object.fromEntries([['__proto__', 'b']]);
    const oneSidedLabels = Object.fromEntries([['team', 'api']]);

    expect(
      compare([rule({ labels: ruleLabels })], [observation({ expectedLabels: mismatchingLabels })])
        .alerts[0],
    ).toMatchObject({ labelMismatches: ['case-1'], status: 'label_mismatch' });
    expect(
      compare([rule({ labels: ruleLabels })], [observation({ expectedLabels: oneSidedLabels })])
        .alerts[0],
    ).toMatchObject({ labelMismatches: ['case-1'], status: 'label_mismatch' });
    expect(
      compare([rule({ labels: ruleLabels })], [observation({ expectedLabels: matchingLabels })])
        .alerts[0]?.status,
    ).toBe('covered');
  });

  it('preserves passing and failing observations together and reports positive coverage', () => {
    const alert = compare([rule()], [observation(), observation({ id: 'bad', outcome: 'failed' })])
      .alerts[0];
    expect(alert).toMatchObject({ passingFiring: ['case-1'], failed: ['bad'], status: 'covered' });
  });

  it('marks observations unavailable for a wrong revision or a missing rule file', () => {
    expect(compare([rule()], [observation()], { revision: 'wrong' }).alerts[0]?.status).toBe(
      'unavailable',
    );
    expect(compare([rule()], [], { ruleFiles: [] }).alerts[0]?.status).toBe('unavailable');
    expect(
      comparePromtoolAlertTestCoverage({
        changed: changed(),
        observations: { status: 'unavailable' },
      }).alerts[0]?.status,
    ).toBe('unavailable');
  });

  it('keeps evidence at static_tool and rejects duplicate identities, malformed cases and oversized collections', () => {
    expect(compare().evidenceCeiling).toBe('static_tool');
    expect(() => compare([rule(), rule()])).toThrow();
    expect(() => compare([rule()], [observation(), observation()])).toThrow();
    expect(() => compare([rule()], [observation({ file: '../escape.yml' })])).toThrow();
    expect(() =>
      compare([rule()], [observation({ expectation: 'firing', expectedLabels: undefined })]),
    ).toThrow();
    expect(() =>
      compare([rule()], [], { ruleFiles: Array(5_001).fill('rules/api.yml') }),
    ).toThrow();
  });
});
