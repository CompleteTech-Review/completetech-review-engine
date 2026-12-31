import { describe, expect, it } from 'vitest';
import { comparePromtoolRecordingTestCoverage } from '../src/promtool-recording-test-coverage.js';

const revision = 'a'.repeat(40);
const rule = (overrides: Partial<RecordingRule> = {}): RecordingRule => ({
  file: 'rules/api.yml',
  group: 'api',
  recordedSeries: 'api:http_requests:rate5m',
  ...overrides,
});
type RecordingRule = { file: string; group: string; recordedSeries: string };
const ref = (overrides: Partial<RecordingRule> = {}) => rule(overrides);
const sample = (
  overrides: Partial<Extract<Case, { resolution: 'resolved' }>> = {},
): Extract<Case, { resolution: 'resolved' }> => ({
  id: 'case-1',
  resolution: 'resolved',
  rule: ref(),
  outcome: 'passed',
  expectation: 'sample',
  ...overrides,
});
type Case =
  | {
      id: string;
      resolution: 'resolved';
      rule: RecordingRule;
      outcome: 'passed' | 'failed';
      expectation: 'sample' | 'empty';
    }
  | { id: string; resolution: 'ambiguous'; candidates: RecordingRule[] }
  | { id: string; resolution: 'unresolved' };
const input = (
  rules = [rule()],
  cases: Case[] = [sample()],
  options: {
    revision?: string;
    complete?: boolean;
    files?: string[];
    status?: 'available' | 'unavailable';
  } = {},
) =>
  comparePromtoolRecordingTestCoverage({
    changed: { status: 'complete', revision, rules },
    tests:
      options.status === 'unavailable'
        ? { status: 'unavailable' }
        : {
            status: 'available',
            revision: options.revision ?? revision,
            inventoryComplete: options.complete ?? true,
            ruleFiles: options.files ?? [...new Set(rules.map((item) => item.file))],
            cases,
          },
  });

describe('promtool recording test coverage projection', () => {
  it('attributes only explicit normalized sample assertions to same-file, group and recorded-series rules', () => {
    const result = input(
      [rule(), rule({ file: 'rules/worker.yml', group: 'worker' })],
      [
        sample(),
        sample({ id: 'other-file', rule: ref({ file: 'rules/worker.yml', group: 'worker' }) }),
      ],
      { files: ['rules/api.yml', 'rules/worker.yml'] },
    );
    expect(result.rules.map(({ status }) => status)).toEqual(['sample_covered', 'sample_covered']);
  });

  it('keeps repeated series names across files and label-specific sibling series separate', () => {
    const result = input(
      [
        rule(),
        rule({ file: 'rules/worker.yml', group: 'worker' }),
        rule({ recordedSeries: 'api:http_requests:rate5m{method="GET"}' }),
      ],
      [sample()],
      { files: ['rules/api.yml', 'rules/worker.yml'] },
    );
    expect(result.rules.map(({ status }) => status)).toEqual([
      'sample_covered',
      'missing',
      'missing',
    ]);
  });

  it('distinguishes empty expectations, failures, absent cases and ambiguous references', () => {
    const result = input(
      [rule(), rule({ recordedSeries: 'api:errors:rate5m' })],
      [
        sample({ id: 'empty', expectation: 'empty' }),
        {
          id: 'failed',
          resolution: 'resolved',
          rule: ref({ recordedSeries: 'api:errors:rate5m' }),
          outcome: 'failed',
          expectation: 'sample',
        },
        {
          id: 'ambiguous',
          resolution: 'ambiguous',
          candidates: [ref(), ref({ recordedSeries: 'api:errors:rate5m' })],
        },
      ],
    );
    expect(
      result.rules.map(({ status, passingEmpty, failedCases, ambiguousCases }) => ({
        status,
        passingEmpty,
        failedCases,
        ambiguousCases,
      })),
    ).toEqual([
      {
        status: 'empty_only',
        passingEmpty: ['empty'],
        failedCases: [],
        ambiguousCases: ['ambiguous'],
      },
      {
        status: 'failed',
        passingEmpty: [],
        failedCases: ['failed'],
        ambiguousCases: ['ambiguous'],
      },
    ]);
  });

  it('supports multiple cases for one rule and marks missing observations explicitly', () => {
    const result = input(
      [rule(), rule({ recordedSeries: 'api:errors:rate5m' })],
      [sample(), sample({ id: 'case-2' })],
    );
    expect(result.rules[0]).toMatchObject({
      passingSamples: ['case-1', 'case-2'],
      status: 'sample_covered',
    });
    expect(result.rules[1]?.status).toBe('missing');
  });

  it('preserves incomplete inventories and makes stale or unavailable evidence unavailable', () => {
    expect(input([rule()], [sample()], { complete: false }).inventoryComplete).toBe(false);
    expect(input([rule()], [sample()], { complete: false }).status).toBe('incomplete');
    expect(input([rule()], [sample()], { revision: 'b'.repeat(40) }).rules[0]?.status).toBe(
      'unavailable',
    );
    expect(input([rule()], [], { files: [] }).rules[0]?.status).toBe('unavailable');
    expect(input([rule()], [], { status: 'unavailable' }).rules[0]?.status).toBe('unavailable');
  });

  it('rejects duplicate case IDs and duplicate rule identities', () => {
    expect(() => input([rule()], [sample(), sample()])).toThrow();
    expect(() => input([rule(), rule()])).toThrow();
  });
});
