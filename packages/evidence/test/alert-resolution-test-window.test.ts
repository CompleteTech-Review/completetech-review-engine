import { describe, expect, it } from 'vitest';
import { compareAlertResolutionTestWindow } from '../src/alert-resolution-test-window.js';

const rule = (overrides: Partial<Rule> = {}): Rule => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  previousKeepFiringForMs: 10_000,
  currentKeepFiringForMs: 15_000,
  ...overrides,
});
type Rule = {
  file: string;
  group: string;
  alert: string;
  previousKeepFiringForMs: number;
  currentKeepFiringForMs: number;
};
const testCase = (overrides: Partial<Case> = {}): Case => ({
  id: 'case-1',
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  outcome: 'passed',
  expectation: 'no_alert',
  priorFiringAtMs: 5_000,
  firstInactiveAtMs: 10_000,
  evaluationIntervalMs: 5_000,
  expectedAtMs: 20_000,
  inactiveEvaluationTimesMs: [10_000, 15_000, 20_000],
  ...overrides,
});
type Case = {
  id: string;
  file?: string | undefined;
  group?: string | undefined;
  alert: string;
  outcome: 'passed' | 'failed';
  expectation: 'no_alert' | 'firing';
  priorFiringAtMs?: number | undefined;
  firstInactiveAtMs?: number | undefined;
  evaluationIntervalMs?: number | undefined;
  expectedAtMs?: number | undefined;
  inactiveEvaluationTimesMs?: readonly number[] | undefined;
};
const compare = (rules = [rule()], cases = [testCase()]) =>
  compareAlertResolutionTestWindow({ rules, cases });

describe('Prometheus alert resolution test window', () => {
  it('reports only no-alert expectations newly covered by a longer keep_firing_for window', () => {
    expect(compare().alerts[0]).toMatchObject({
      conflictingExpectations: ['case-1'],
      inconclusiveExpectations: [],
    });
  });

  it('respects exact expiry, one-tick extensions, and zero duration', () => {
    expect(
      compare([rule({ previousKeepFiringForMs: 10_000, currentKeepFiringForMs: 10_000 })]).alerts[0]
        ?.conflictingExpectations,
    ).toEqual([]);
    expect(
      compare(
        [rule({ previousKeepFiringForMs: 10_000, currentKeepFiringForMs: 10_001 })],
        [testCase({ expectedAtMs: 20_000, inactiveEvaluationTimesMs: [10_000, 15_000, 20_000] })],
      ).alerts[0]?.conflictingExpectations,
    ).toEqual(['case-1']);
    expect(
      compare(
        [rule({ previousKeepFiringForMs: 0, currentKeepFiringForMs: 0 })],
        [
          testCase({
            firstInactiveAtMs: 10_000,
            expectedAtMs: 10_000,
            inactiveEvaluationTimesMs: [10_000],
          }),
        ],
      ).alerts[0]?.conflictingExpectations,
    ).toEqual([]);
  });

  it('rounds expiry to evaluation ticks and does not include the new expiry tick', () => {
    expect(
      compare(
        [rule({ previousKeepFiringForMs: 6_000, currentKeepFiringForMs: 11_000 })],
        [testCase({ expectedAtMs: 20_000, inactiveEvaluationTimesMs: [10_000, 15_000, 20_000] })],
      ).alerts[0]?.conflictingExpectations,
    ).toEqual(['case-1']);
    expect(
      compare(
        [rule({ previousKeepFiringForMs: 6_000, currentKeepFiringForMs: 11_000 })],
        [
          testCase({
            expectedAtMs: 25_000,
            inactiveEvaluationTimesMs: [10_000, 15_000, 20_000, 25_000],
          }),
        ],
      ).alerts[0]?.conflictingExpectations,
    ).toEqual([]);
  });

  it('separates missing history, phase, and interrupted inactivity from conflicts', () => {
    expect(compare([rule()], [testCase({ priorFiringAtMs: undefined })]).alerts[0]).toMatchObject({
      conflictingExpectations: [],
      inconclusiveExpectations: ['case-1'],
    });
    expect(
      compare([rule()], [testCase({ inactiveEvaluationTimesMs: [10_000, 20_000] })]).alerts[0]
        ?.inconclusiveExpectations,
    ).toEqual(['case-1']);
    expect(
      compare([rule()], [testCase({ expectedAtMs: 21_000 })]).alerts[0]?.inconclusiveExpectations,
    ).toEqual(['case-1']);
  });

  it('requires unambiguous rule identity and ignores expectations before inactivity', () => {
    const other = rule({ file: 'rules/worker.yml', group: 'worker' });
    expect(
      compare([rule(), other], [testCase({ file: undefined, group: undefined })]).alerts.map(
        (item) => item.inconclusiveExpectations,
      ),
    ).toEqual([['case-1'], ['case-1']]);
    expect(
      compare(
        [rule()],
        [
          testCase({
            expectedAtMs: 5_000,
            firstInactiveAtMs: 10_000,
            inactiveEvaluationTimesMs: [10_000],
          }),
        ],
      ).alerts[0]?.conflictingExpectations,
    ).toEqual([]);
  });

  it('ignores failed and firing expectations and produces deterministic bounded output', () => {
    expect(
      compare(
        [rule()],
        [testCase({ outcome: 'failed' }), testCase({ id: 'other', expectation: 'firing' })],
      ).alerts[0]?.conflictingExpectations,
    ).toEqual([]);
    expect(compare([rule()], [testCase()])).toEqual(compare([rule()], [testCase()]));
    expect(() => compare([rule(), rule()], [])).toThrow();
  });
});
