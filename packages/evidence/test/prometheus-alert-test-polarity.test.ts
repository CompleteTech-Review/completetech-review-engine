import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertTestPolarity } from '../src/prometheus-alert-test-polarity.js';

const rule = (overrides: Record<string, unknown> = {}) => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  labels: { severity: 'page', team: 'api' },
  ...overrides,
});
const testCase = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  outcome: 'passed',
  expectation: 'no_alert',
  ...overrides,
});
const side = (
  revision: string,
  rules = [rule()],
  cases = [testCase('quiet')],
  extra: Record<string, unknown> = {},
) => ({
  changed: { status: 'complete' as const, revision, rules },
  observations: {
    status: 'available' as const,
    revision,
    ruleFiles: ['rules/api.yml'],
    cases,
    ...extra,
  },
});
const compare = (before: ReturnType<typeof side>, after: ReturnType<typeof side>) =>
  comparePrometheusAlertTestPolarity({ before: before as never, after: after as never });

describe('prometheus alert test polarity comparison', () => {
  it('recognizes equivalent negative coverage under a renamed test ID', () => {
    expect(
      compare(side('base'), side('head', [rule()], [testCase('quiet-renamed')])).alerts[0],
    ).toMatchObject({
      removedPassingNoAlert: ['quiet'],
      remainingPassingNoAlert: ['quiet-renamed'],
      status: 'retained',
    });
  });

  it('reports removed passing cases while preserving other negative cases and failed identities', () => {
    const result = compare(
      side('base', [rule()], [testCase('removed-a'), testCase('removed-b')]),
      side('head', [rule()], [testCase('removed-b', { outcome: 'failed' })]),
    );
    expect(result.alerts[0]).toMatchObject({
      removedPassingNoAlert: ['removed-a', 'removed-b'],
      remainingPassingNoAlert: [],
      retainedFailed: ['removed-b'],
      status: 'lost',
    });
  });

  it('keeps negative coverage when one of several cases remains passing', () => {
    const result = compare(
      side('base', [rule()], [testCase('removed-a'), testCase('removed-b'), testCase('retained')]),
      side('head', [rule()], [testCase('retained')]),
    );
    expect(result.alerts[0]).toMatchObject({
      removedPassingNoAlert: ['removed-a', 'removed-b'],
      remainingPassingNoAlert: ['retained'],
      status: 'retained',
    });
  });

  it('matches alerts by file, group and alert, even when names are similar', () => {
    const baseRules = [rule(), rule({ group: 'api-canary', alert: 'HighLatency' })];
    const baseCases = [
      testCase('api-negative'),
      testCase('canary-negative', { group: 'api-canary' }),
    ];
    const result = compare(
      side('base', baseRules, baseCases),
      side('head', baseRules, [baseCases[1]!]),
    );
    expect(result.alerts).toMatchObject([
      { group: 'api', removedPassingNoAlert: ['api-negative'], status: 'lost' },
      {
        group: 'api-canary',
        removedPassingNoAlert: [],
        remainingPassingNoAlert: ['canary-negative'],
        status: 'retained',
      },
    ]);
  });

  it('does not report loss for firing-only baselines or reorder changes', () => {
    const firing = {
      ...testCase('firing'),
      expectation: 'firing',
      expectedLabels: { severity: 'page', team: 'api' },
    };
    expect(compare(side('base', [rule()], [firing]), side('head', [rule()], [])).alerts).toEqual(
      [],
    );
    const first = compare(
      side('base', [rule()], [testCase('z'), testCase('a')]),
      side('head', [rule()], [testCase('z')]),
    );
    const reordered = compare(
      side('base', [rule()], [testCase('a'), testCase('z')]),
      side('head', [rule()], [testCase('z')]),
    );
    expect(reordered).toEqual(first);
  });

  it('does not infer removed cases from stale, unavailable or missing candidate evidence', () => {
    const stale = compare(side('base'), side('head', [rule()], [], { revision: 'stale' }));
    expect(stale.alerts[0]).toMatchObject({
      removedPassingNoAlert: [],
      remainingPassingNoAlert: [],
      status: 'unavailable',
    });

    const unavailable = compare(side('base'), {
      changed: { status: 'complete', revision: 'head', rules: [rule()] },
      observations: { status: 'unavailable' },
    } as never);
    expect(unavailable.alerts[0]).toMatchObject({
      removedPassingNoAlert: [],
      remainingPassingNoAlert: [],
      status: 'unavailable',
    });

    const missingRuleFile = compare(side('base'), side('head', [rule()], [], { ruleFiles: [] }));
    expect(missingRuleFile.alerts[0]).toMatchObject({
      removedPassingNoAlert: [],
      remainingPassingNoAlert: [],
      status: 'unavailable',
    });

    expect(
      compare(
        side('base'),
        side('head', [rule({ labels: { severity: 'ticket', team: 'api' } })], []),
      ).alerts[0]?.status,
    ).toBe('unavailable');
  });

  it('marks an unavailable baseline suite as unavailable without inferring missing negatives', () => {
    const result = compare(
      {
        changed: { status: 'complete', revision: 'base', rules: [rule()] },
        observations: { status: 'unavailable' },
      } as never,
      side('head', [rule()], []),
    );
    expect(result).toMatchObject({ status: 'unavailable', alerts: [] });
  });

  it('retains case identities and static_tool attribution', () => {
    const result = compare(side('base'), side('head', [rule()], [testCase('replacement')]));
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.alerts[0]).toMatchObject({
      file: 'rules/api.yml',
      group: 'api',
      alert: 'HighLatency',
      labels: { severity: 'page', team: 'api' },
    });
  });
});
