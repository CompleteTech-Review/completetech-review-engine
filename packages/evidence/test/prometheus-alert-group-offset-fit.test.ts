import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertGroupOffsetFit } from '../src/prometheus-alert-group-offset-fit.js';

type Group = {
  file: string;
  group: string;
  previousQueryOffsetMs?: number | undefined;
  currentQueryOffsetMs?: number | undefined;
};

type Rule = {
  file: string;
  group: string;
  alert: string;
};

type Case = {
  id: string;
  file?: string | undefined;
  group?: string | undefined;
  alert: string;
  selectorKind?: 'direct' | 'unsupported' | undefined;
  evalMs?: number | undefined;
  firstSampleMs?: number | undefined;
  lastSampleMs?: number | undefined;
};

const group = (overrides: Partial<Group> = {}): Group => ({
  file: 'rules/api.yml',
  group: 'api',
  previousQueryOffsetMs: 0,
  currentQueryOffsetMs: 60_000,
  ...overrides,
});

const rule = (overrides: Partial<Rule> = {}): Rule => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighErrorRate',
  ...overrides,
});

const testCase = (overrides: Partial<Case> = {}): Case => ({
  id: 'case-1',
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighErrorRate',
  selectorKind: 'direct',
  evalMs: 120_000,
  firstSampleMs: 120_000,
  lastSampleMs: 300_000,
  ...overrides,
});

const compare = (
  groups: Group[] = [group()],
  rules: Rule[] = [rule()],
  cases: Case[] = [testCase()],
) => comparePrometheusAlertGroupOffsetFit({ groups, rules, cases });

describe('Prometheus alert group offset fit', () => {
  it('flags a test sitting on the exact first sample when query offset increases', () => {
    const result = compare();
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.alerts).toEqual([
      {
        file: 'rules/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        previousQueryOffsetMs: 0,
        currentQueryOffsetMs: 60_000,
        newlyUncoveredCases: [
          {
            caseId: 'case-1',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighErrorRate',
            evalMs: 120_000,
            previousEffectiveQueryMs: 120_000,
            currentEffectiveQueryMs: 60_000,
            firstSampleMs: 120_000,
            lastSampleMs: 300_000,
          },
        ],
        status: 'complete',
        reasons: [],
      },
    ]);
    expect(result.newlyUncovered).toEqual([
      {
        caseId: 'case-1',
        file: 'rules/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        evalMs: 120_000,
        previousEffectiveQueryMs: 120_000,
        currentEffectiveQueryMs: 60_000,
        firstSampleMs: 120_000,
        lastSampleMs: 300_000,
      },
    ]);
  });

  it('detects a shift before coverage even when the new effective instant precedes epoch zero', () => {
    const result = compare(
      [group({ previousQueryOffsetMs: 10_000, currentQueryOffsetMs: 90_000 })],
      [rule()],
      [testCase({ evalMs: 60_000, firstSampleMs: 40_000, lastSampleMs: 120_000 })],
    );
    expect(result.alerts[0]?.status).toBe('complete');
    expect(result.newlyUncovered).toEqual([
      {
        caseId: 'case-1',
        file: 'rules/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        evalMs: 60_000,
        previousEffectiveQueryMs: 50_000,
        currentEffectiveQueryMs: -30_000,
        firstSampleMs: 40_000,
        lastSampleMs: 120_000,
      },
    ]);
  });

  it('does not flag a test whose observation time was corrected to stay within sample coverage', () => {
    const result = compare(
      [group({ previousQueryOffsetMs: 0, currentQueryOffsetMs: 60_000 })],
      [rule()],
      [testCase({ evalMs: 180_000, firstSampleMs: 120_000, lastSampleMs: 300_000 })],
    );
    expect(result.alerts[0]).toMatchObject({
      status: 'complete',
      reasons: [],
      newlyUncoveredCases: [],
    });
    expect(result.newlyUncovered).toEqual([]);
  });

  it('does not flag tests already uncovered before the offset change or when offset does not increase', () => {
    const alreadyUncovered = compare(
      [group({ previousQueryOffsetMs: 0, currentQueryOffsetMs: 60_000 })],
      [rule()],
      [testCase({ evalMs: 60_000, firstSampleMs: 120_000, lastSampleMs: 300_000 })],
    );
    expect(alreadyUncovered.newlyUncovered).toEqual([]);

    const unchanged = compare(
      [group({ previousQueryOffsetMs: 60_000, currentQueryOffsetMs: 60_000 })],
      [rule()],
      [testCase({ evalMs: 120_000, firstSampleMs: 120_000, lastSampleMs: 300_000 })],
    );
    expect(unchanged.newlyUncovered).toEqual([]);

    const decreased = compare(
      [group({ previousQueryOffsetMs: 60_000, currentQueryOffsetMs: 0 })],
      [rule()],
      [testCase({ evalMs: 180_000, firstSampleMs: 120_000, lastSampleMs: 300_000 })],
    );
    expect(decreased.newlyUncovered).toEqual([]);
  });

  it('attributes uncovered tests accurately across multiple groups and rules', () => {
    const apiGroup = group({
      file: 'rules/api.yml',
      group: 'api',
      previousQueryOffsetMs: 0,
      currentQueryOffsetMs: 60_000,
    });
    const workerGroup = group({
      file: 'rules/worker.yml',
      group: 'worker',
      previousQueryOffsetMs: 30_000,
      currentQueryOffsetMs: 30_000,
    });
    const billingGroup = group({
      file: 'rules/billing.yml',
      group: 'billing',
      previousQueryOffsetMs: 15_000,
      currentQueryOffsetMs: 90_000,
    });
    const apiRule = rule({ file: 'rules/api.yml', group: 'api', alert: 'HighErrorRate' });
    const workerRule = rule({ file: 'rules/worker.yml', group: 'worker', alert: 'HighErrorRate' });
    const billingRule = rule({
      file: 'rules/billing.yml',
      group: 'billing',
      alert: 'InvoiceDelay',
    });
    const apiCase = testCase({
      id: 'api-case',
      file: 'rules/api.yml',
      group: 'api',
      alert: 'HighErrorRate',
      evalMs: 150_000,
      firstSampleMs: 120_000,
      lastSampleMs: 300_000,
    });
    const workerCase = testCase({
      id: 'worker-case',
      file: 'rules/worker.yml',
      group: 'worker',
      alert: 'HighErrorRate',
      evalMs: 150_000,
      firstSampleMs: 120_000,
      lastSampleMs: 300_000,
    });
    const billingCase = testCase({
      id: 'billing-case',
      file: 'rules/billing.yml',
      group: 'billing',
      alert: 'InvoiceDelay',
      evalMs: 180_000,
      firstSampleMs: 120_000,
      lastSampleMs: 300_000,
    });

    const forward = compare(
      [apiGroup, workerGroup, billingGroup],
      [apiRule, workerRule, billingRule],
      [apiCase, workerCase, billingCase],
    );
    const reversed = compare(
      [billingGroup, workerGroup, apiGroup],
      [billingRule, workerRule, apiRule],
      [billingCase, workerCase, apiCase],
    );
    expect(forward).toEqual(reversed);
    expect(forward.newlyUncovered.map((item) => [item.group, item.alert, item.caseId])).toEqual([
      ['api', 'HighErrorRate', 'api-case'],
      ['billing', 'InvoiceDelay', 'billing-case'],
    ]);
    expect(forward.alerts.find((item) => item.group === 'worker')?.newlyUncoveredCases).toEqual([]);
  });

  it('marks absent timing facts, missing groups, ambiguous identities, and unsupported selectors inconclusive', () => {
    const missingGroup = compare([], [rule()], [testCase()]);
    expect(missingGroup.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['missing_group'],
      previousQueryOffsetMs: null,
      currentQueryOffsetMs: null,
      newlyUncoveredCases: [],
    });

    const missingOffset = compare(
      [group({ previousQueryOffsetMs: undefined })],
      [rule()],
      [testCase()],
    );
    expect(missingOffset.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['missing_query_offset'],
    });

    const missingTiming = compare([group()], [rule()], [testCase({ evalMs: undefined })]);
    expect(missingTiming.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['missing_timing'],
    });

    const missingSampleBounds = compare(
      [group()],
      [rule()],
      [testCase({ firstSampleMs: undefined })],
    );
    expect(missingSampleBounds.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['missing_timing'],
    });

    const unsupportedSelector = compare(
      [group()],
      [rule()],
      [testCase({ selectorKind: 'unsupported' })],
    );
    expect(unsupportedSelector.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['unsupported_selector'],
    });

    const omittedSelector = compare([group()], [rule()], [testCase({ selectorKind: undefined })]);
    expect(omittedSelector.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['unsupported_selector'],
    });

    const ambiguous = compare(
      [group(), group({ file: 'rules/worker.yml', group: 'worker' })],
      [rule(), rule({ file: 'rules/worker.yml', group: 'worker' })],
      [testCase({ file: undefined, group: undefined })],
    );
    expect(ambiguous.alerts.map((item) => [item.status, item.reasons])).toEqual([
      ['inconclusive', ['ambiguous_case_identity']],
      ['inconclusive', ['ambiguous_case_identity']],
    ]);

    const missingCaseIdentity = compare(
      [group()],
      [rule()],
      [testCase({ file: undefined, group: undefined })],
    );
    expect(missingCaseIdentity.alerts[0]).toMatchObject({
      status: 'inconclusive',
      reasons: ['missing_case_identity'],
    });
  });

  it('rejects malformed, duplicate, inverted-interval, and oversized inputs', () => {
    expect(() =>
      comparePrometheusAlertGroupOffsetFit(
        null as unknown as Parameters<typeof comparePrometheusAlertGroupOffsetFit>[0],
      ),
    ).toThrow();
    expect(() => compare([group({ file: '../escape.yml' })])).toThrow();
    expect(() => compare([group({ file: '/abs/api.yml' })])).toThrow();
    expect(() => compare([group({ currentQueryOffsetMs: -1 })])).toThrow();
    expect(() => compare([group({ currentQueryOffsetMs: 1.5 })])).toThrow();
    expect(() => compare([group(), group()])).toThrow();
    expect(() => compare([group()], [rule(), rule()])).toThrow();
    expect(() => compare([group()], [rule()], [testCase(), testCase()])).toThrow();
    expect(() =>
      compare([group()], [rule()], [testCase({ firstSampleMs: 300_000, lastSampleMs: 120_000 })]),
    ).toThrow();
    expect(() =>
      compare([group()], [rule()], [testCase({ selectorKind: 'range' as unknown as 'direct' })]),
    ).toThrow();
    expect(() =>
      compare(
        Array.from({ length: 10_001 }, (_, index) => group({ group: `group-${index}` })),
        [],
        [],
      ),
    ).toThrow();
    expect(() =>
      compare(
        [group()],
        Array.from({ length: 10_001 }, (_, index) => rule({ alert: `Alert${index}` })),
        [],
      ),
    ).toThrow();
    expect(() =>
      compare(
        [group()],
        [rule()],
        Array.from({ length: 20_001 }, (_, index) => testCase({ id: `case-${index}` })),
      ),
    ).toThrow();
  });
});
