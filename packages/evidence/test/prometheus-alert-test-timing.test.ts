import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertTestTiming } from '../src/prometheus-alert-test-timing.js';

const rule = (overrides: Partial<Rule> = {}): Rule => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  previousHoldMs: 5_000,
  currentHoldMs: 10_000,
  ...overrides,
});
type Rule = {
  file: string;
  group: string;
  alert: string;
  previousHoldMs: number;
  currentHoldMs: number;
};
const testCase = (overrides: Partial<Case> = {}): Case => ({
  id: 'case-1',
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  outcome: 'passed',
  expectation: 'firing',
  activeFromMs: 0,
  evaluationIntervalMs: 5_000,
  expectedAtMs: 5_000,
  ...overrides,
});
type Case = {
  id: string;
  file?: string | undefined;
  group?: string | undefined;
  alert: string;
  outcome: 'passed' | 'failed';
  expectation: 'firing' | 'no_alert';
  activeFromMs?: number | undefined;
  evaluationIntervalMs?: number;
  expectedAtMs?: number;
};
const compare = (rules = [rule()], cases = [testCase()]) =>
  comparePrometheusAlertTestTiming({ rules, cases });

describe('Prometheus alert test timing', () => {
  it('reports a formerly reachable expectation before the new eligible tick, including equality at the old hold', () => {
    expect(compare().alerts[0]).toMatchObject({
      unreachableExpectations: ['case-1'],
      status: 'complete',
    });
    expect(
      compare(
        [rule({ previousHoldMs: 10_000, currentHoldMs: 15_000 })],
        [testCase({ expectedAtMs: 10_000 })],
      ).alerts[0]?.unreachableExpectations,
    ).toEqual(['case-1']);
  });

  it('rounds a hold between evaluation ticks up using integer tick counts', () => {
    const result = compare(
      [rule({ previousHoldMs: 4_000, currentHoldMs: 6_000 })],
      [testCase({ evaluationIntervalMs: 5_000, expectedAtMs: 5_000 })],
    );
    expect(result.alerts[0]?.unreachableExpectations).toEqual(['case-1']);
    expect(
      compare(
        [rule({ previousHoldMs: 4_000, currentHoldMs: 6_000 })],
        [testCase({ evaluationIntervalMs: 5_000, expectedAtMs: 10_000 })],
      ).alerts[0]?.unreachableExpectations,
    ).toEqual([]);
  });

  it('starts the true interval at the known post-reset evaluation', () => {
    const result = compare(
      [rule({ previousHoldMs: 5_000, currentHoldMs: 10_000 })],
      [testCase({ activeFromMs: 20_000, expectedAtMs: 25_000 })],
    );
    expect(result.alerts[0]?.unreachableExpectations).toEqual(['case-1']);
  });

  it('keeps unknown or misaligned evaluation phase inconclusive', () => {
    expect(compare([rule()], [testCase({ activeFromMs: undefined })]).alerts[0]).toMatchObject({
      unreachableExpectations: [],
      status: 'inconclusive',
    });
    expect(compare([rule()], [testCase({ expectedAtMs: 6_000 })]).alerts[0]?.status).toBe(
      'inconclusive',
    );
  });

  it('marks underspecified duplicate alert names inconclusive and ignores failed or no-alert cases', () => {
    const duplicate = rule({ file: 'rules/worker.yml', group: 'worker' });
    const result = compare([rule(), duplicate], [testCase({ file: undefined, group: undefined })]);
    expect(
      result.alerts.map(({ status, unreachableExpectations }) => [status, unreachableExpectations]),
    ).toEqual([
      ['inconclusive', []],
      ['inconclusive', []],
    ]);
    expect(
      compare(
        [rule()],
        [testCase({ outcome: 'failed' }), testCase({ id: 'negative', expectation: 'no_alert' })],
      ).alerts[0]?.unreachableExpectations,
    ).toEqual([]);
  });

  it('is deterministic under input reordering and enforces collection limits', () => {
    const secondRule = rule({ file: 'rules/worker.yml', group: 'worker', alert: 'QueueStalled' });
    const secondCase = testCase({
      id: 'case-2',
      file: secondRule.file,
      group: secondRule.group,
      alert: secondRule.alert,
    });
    expect(compare([rule(), secondRule], [testCase(), secondCase])).toEqual(
      compare([secondRule, rule()], [secondCase, testCase()]),
    );
    expect(() =>
      compare(
        Array.from({ length: 10_001 }, (_, index) => rule({ alert: `Alert${index}` })),
        [],
      ),
    ).toThrow();
    expect(() =>
      compare(
        [rule()],
        Array.from({ length: 20_001 }, (_, index) => testCase({ id: `case-${index}` })),
      ),
    ).toThrow();
    expect(() => compare([rule(), rule()], [])).toThrow();
  });
});
