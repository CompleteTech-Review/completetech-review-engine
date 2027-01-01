import { describe, expect, it } from 'vitest';
import type {
  PrometheusAlertInventory,
  PrometheusAlertLabel,
  PrometheusAlertRule,
} from '../src/prometheus-alert-labels.js';
import {
  comparePrometheusAlertTestLabels,
  PROMETHEUS_ALERT_TEST_LABELS_VERSION,
  type PrometheusAlertTestExpectation,
  type PrometheusAlertTestInventory,
} from '../src/prometheus-alert-test-labels.js';

const label = (name: string, value: string, dynamic = false, line = 10): PrometheusAlertLabel => ({
  name,
  value,
  dynamic,
  location: { line, column: 7 },
});

const rule = (
  alert: string,
  labels: readonly PrometheusAlertLabel[],
  overrides: Partial<Pick<PrometheusAlertRule, 'file' | 'group' | 'complete' | 'location'>> = {},
): PrometheusAlertRule => ({
  file: overrides.file ?? 'alerts/web.yml',
  group: overrides.group ?? 'web',
  alert,
  location: overrides.location ?? { line: 4, column: 3 },
  complete: overrides.complete ?? true,
  labels,
});

const ruleInventory = (
  rules: readonly PrometheusAlertRule[],
  complete = true,
): PrometheusAlertInventory => ({ complete, rules });

const expectation = (
  alertname: string,
  expLabels: Readonly<Record<string, string>>,
  overrides: Partial<
    Pick<
      PrometheusAlertTestExpectation,
      | 'testFile'
      | 'caseIndex'
      | 'evalTime'
      | 'ruleFiles'
      | 'expAlertIndex'
      | 'location'
      | 'complete'
    >
  > = {},
): PrometheusAlertTestExpectation => ({
  testFile: overrides.testFile ?? 'tests/web_test.yml',
  caseIndex: overrides.caseIndex ?? 0,
  evalTime: overrides.evalTime ?? '5m',
  alertname,
  ruleFiles: overrides.ruleFiles ?? ['alerts/web.yml'],
  expAlertIndex: overrides.expAlertIndex ?? 0,
  location: overrides.location ?? { line: 12, column: 9 },
  complete: overrides.complete ?? true,
  expLabels,
});

const testInventory = (
  cases: readonly PrometheusAlertTestExpectation[],
  complete = true,
): PrometheusAlertTestInventory => ({ complete, cases });

describe('Prometheus alert test label comparison', () => {
  it('reports an explicit contradiction when severity changes and the expected value stays stale', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('HighLatency', [label('severity', 'warning', false, 10)])]),
      after: ruleInventory([rule('HighLatency', [label('severity', 'critical', false, 11)])]),
      tests: testInventory([
        expectation('HighLatency', {
          alertname: 'HighLatency',
          severity: 'warning',
          instance: 'api-01',
        }),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_LABELS_VERSION,
      evidenceLevel: 'static_tool',
      evidenceCeiling: 'static_tool',
      status: 'complete',
      truncated: false,
      observations: [
        {
          evidenceLevel: 'static_tool',
          code: 'expected-label-contradiction',
          file: 'alerts/web.yml',
          group: 'web',
          alert: 'HighLatency',
          label: 'severity',
          testFile: 'tests/web_test.yml',
          caseIndex: 0,
          evalTime: '5m',
          expAlertIndex: 0,
          ruleLocation: { line: 11, column: 7 },
          testLocation: { line: 12, column: 9 },
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('warning');
    expect(serialized).not.toContain('critical');
    expect(serialized).not.toContain('api-01');
    expect(serialized.toLowerCase()).not.toContain('failed');
  });

  it('produces no observations for synchronized updates', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('HighLatency', [label('severity', 'warning')])]),
      after: ruleInventory([rule('HighLatency', [label('severity', 'critical')])]),
      tests: testInventory([
        expectation('HighLatency', {
          alertname: 'HighLatency',
          severity: 'critical',
          job: 'web',
        }),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_LABELS_VERSION,
      evidenceLevel: 'static_tool',
      evidenceCeiling: 'static_tool',
      status: 'complete',
      truncated: false,
      observations: [],
    });
  });

  it('reports a contradiction when a newly added literal rule label disagrees with an expectation', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('HighLatency', [])]),
      after: ruleInventory([rule('HighLatency', [label('severity', 'critical', false, 15)])]),
      tests: testInventory([expectation('HighLatency', { severity: 'warning' })]),
    });

    expect(result.status).toBe('complete');
    expect(result.observations).toMatchObject([
      {
        evidenceLevel: 'static_tool',
        code: 'expected-label-contradiction',
        label: 'severity',
        ruleLocation: { line: 15, column: 7 },
      },
    ]);
  });

  it('ignores input-series labels, removed labels, unchanged mismatches and non-retained alerts', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([
        rule('HighLatency', [label('severity', 'warning'), label('team', 'platform')]),
        rule('RemovedAlert', [label('severity', 'warning')]),
      ]),
      after: ruleInventory([
        rule('HighLatency', [label('severity', 'warning')]),
        rule('AddedAlert', [label('severity', 'critical')]),
      ]),
      tests: testInventory([
        expectation('HighLatency', {
          alertname: 'HighLatency',
          severity: 'info',
          team: 'platform',
          pod: 'web-123',
        }),
        expectation('RemovedAlert', { severity: 'warning' }, { caseIndex: 1 }),
        expectation('AddedAlert', { severity: 'warning' }, { caseIndex: 2 }),
      ]),
    });

    expect(result).toMatchObject({ status: 'complete', observations: [] });
  });

  it('marks repeated alert names within the same ruleFiles scope as ambiguous', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([
        rule('InstanceDown', [label('severity', 'warning')], { group: 'platform' }),
        rule('InstanceDown', [label('severity', 'warning')], { group: 'database' }),
      ]),
      after: ruleInventory([
        rule('InstanceDown', [label('severity', 'warning')], { group: 'platform' }),
        rule('InstanceDown', [label('severity', 'critical')], { group: 'database' }),
      ]),
      tests: testInventory([
        expectation('InstanceDown', { alertname: 'InstanceDown', severity: 'warning' }),
      ]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.observations).toEqual([
      {
        evidenceLevel: 'static_tool',
        code: 'ambiguous-alert-name',
        alert: 'InstanceDown',
        testFile: 'tests/web_test.yml',
        caseIndex: 0,
        evalTime: '5m',
        expAlertIndex: 0,
        testLocation: { line: 12, column: 9 },
        candidateCount: 2,
      },
    ]);
  });

  it('disambiguates repeated alert names when ruleFiles selects a single effective file', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([
        rule('InstanceDown', [label('severity', 'warning')], {
          file: 'alerts/platform.yml',
          group: 'platform',
        }),
        rule('InstanceDown', [label('severity', 'warning')], {
          file: 'alerts/database.yml',
          group: 'database',
        }),
      ]),
      after: ruleInventory([
        rule('InstanceDown', [label('severity', 'warning')], {
          file: 'alerts/platform.yml',
          group: 'platform',
        }),
        rule('InstanceDown', [label('severity', 'critical')], {
          file: 'alerts/database.yml',
          group: 'database',
        }),
      ]),
      tests: testInventory([
        expectation(
          'InstanceDown',
          { alertname: 'InstanceDown', severity: 'warning' },
          { ruleFiles: ['alerts/database.yml'] },
        ),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.observations).toMatchObject([
      {
        code: 'expected-label-contradiction',
        file: 'alerts/database.yml',
        group: 'database',
        alert: 'InstanceDown',
        label: 'severity',
      },
    ]);
  });

  it('marks dynamic flags and Go template delimiters as inconclusive without leaking template text', () => {
    const afterDynamic = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('Latency', [label('team', 'payments')])]),
      after: ruleInventory([rule('Latency', [label('team', '{{ $labels.owner }}', true, 20)])]),
      tests: testInventory([expectation('Latency', { team: 'payments' })]),
    });
    expect(afterDynamic.status).toBe('inconclusive');
    expect(afterDynamic.observations).toMatchObject([
      {
        evidenceLevel: 'static_tool',
        code: 'dynamic-label',
        side: 'after',
        label: 'team',
        location: { line: 20, column: 7 },
      },
    ]);
    expect(JSON.stringify(afterDynamic)).not.toContain('$labels.owner');

    const beforeDynamic = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('Latency', [label('team', '{{ $labels.owner }}', true, 8)])]),
      after: ruleInventory([rule('Latency', [label('team', 'payments', false, 9)])]),
      tests: testInventory([expectation('Latency', { team: 'ops' })]),
    });
    expect(beforeDynamic.status).toBe('inconclusive');
    expect(beforeDynamic.observations).toMatchObject([
      {
        code: 'dynamic-label',
        side: 'before',
        label: 'team',
        location: { line: 8, column: 7 },
      },
    ]);

    const expectedTemplate = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('Latency', [label('severity', 'warning')])]),
      after: ruleInventory([rule('Latency', [label('severity', 'critical')])]),
      tests: testInventory([expectation('Latency', { severity: '{{ $labels.sev }}' })]),
    });
    expect(expectedTemplate.status).toBe('inconclusive');
    expect(expectedTemplate.observations).toMatchObject([
      {
        code: 'dynamic-label',
        side: 'expected',
        label: 'severity',
        location: { line: 12, column: 9 },
      },
    ]);
    expect(JSON.stringify(expectedTemplate)).not.toContain('$labels.sev');
  });

  it('evaluates multiple evaluation times independently in deterministic order', () => {
    const result = comparePrometheusAlertTestLabels({
      before: ruleInventory([rule('HighLatency', [label('severity', 'warning')])]),
      after: ruleInventory([rule('HighLatency', [label('severity', 'critical')])]),
      tests: testInventory([
        expectation('HighLatency', { severity: 'warning' }, { evalTime: '15m', caseIndex: 1 }),
        expectation('HighLatency', { severity: 'critical' }, { evalTime: '10m', caseIndex: 0 }),
        expectation('HighLatency', { severity: 'warning' }, { evalTime: '5m', caseIndex: 2 }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(
      result.observations.map((obs) => ('evalTime' in obs ? obs.evalTime : undefined)),
    ).toEqual(['15m', '5m']);
  });

  it('returns inconclusive for incomplete inventories, incomplete extractions and conflicting rules', () => {
    const baseBefore = ruleInventory([rule('HighLatency', [label('severity', 'warning')])]);
    const baseAfter = ruleInventory([rule('HighLatency', [label('severity', 'critical')])]);
    const baseTests = testInventory([expectation('HighLatency', { severity: 'warning' })]);

    expect(
      comparePrometheusAlertTestLabels({
        before: ruleInventory(baseBefore.rules, false),
        after: baseAfter,
        tests: baseTests,
      }),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [
        { code: 'incomplete-inventory', evidenceLevel: 'static_tool', side: 'before' },
      ],
    });

    expect(
      comparePrometheusAlertTestLabels({
        before: baseBefore,
        after: ruleInventory(baseAfter.rules, false),
        tests: baseTests,
      }),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [{ code: 'incomplete-inventory', evidenceLevel: 'static_tool', side: 'after' }],
    });

    expect(
      comparePrometheusAlertTestLabels({
        before: baseBefore,
        after: baseAfter,
        tests: testInventory(baseTests.cases, false),
      }),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [{ code: 'incomplete-inventory', evidenceLevel: 'static_tool', side: 'tests' }],
    });

    expect(
      comparePrometheusAlertTestLabels({
        before: baseBefore,
        after: ruleInventory([
          rule('HighLatency', [label('severity', 'critical')], { complete: false }),
        ]),
        tests: baseTests,
      }),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [{ code: 'incomplete-extraction', file: 'alerts/web.yml', group: 'web' }],
    });

    expect(
      comparePrometheusAlertTestLabels({
        before: baseBefore,
        after: baseAfter,
        tests: testInventory([
          expectation('HighLatency', { severity: 'warning' }, { complete: false }),
        ]),
      }),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [{ code: 'incomplete-extraction', testFile: 'tests/web_test.yml' }],
    });

    expect(
      comparePrometheusAlertTestLabels({
        before: ruleInventory([
          rule('HighLatency', [label('severity', 'warning')]),
          rule('HighLatency', [label('severity', 'info')]),
        ]),
        after: baseAfter,
        tests: baseTests,
      }),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [{ code: 'conflicting-rules', file: 'alerts/web.yml', alert: 'HighLatency' }],
    });
  });

  it('produces identical output regardless of input ordering', () => {
    const beforeA = ruleInventory([
      rule('B', [label('severity', 'warning')]),
      rule('A', [label('severity', 'warning')]),
    ]);
    const afterA = ruleInventory([
      rule('A', [label('severity', 'critical')]),
      rule('B', [label('severity', 'page')]),
    ]);
    const testsA = testInventory([
      expectation('B', { team: 'ops', severity: 'warning' }, { caseIndex: 1 }),
      expectation('A', { severity: 'warning', team: 'ops' }, { caseIndex: 0 }),
    ]);

    const first = comparePrometheusAlertTestLabels({
      before: beforeA,
      after: afterA,
      tests: testsA,
    });
    const second = comparePrometheusAlertTestLabels({
      before: ruleInventory([...beforeA.rules].reverse()),
      after: ruleInventory([...afterA.rules].reverse()),
      tests: testInventory([...testsA.cases].reverse()),
    });

    expect(first).toEqual(second);
  });

  it('rejects malformed, duplicate or oversized inputs', () => {
    const empty = ruleInventory([]);
    const emptyTests = testInventory([]);

    expect(() =>
      comparePrometheusAlertTestLabels({
        before: empty,
        after: empty,
        tests: testInventory([
          expectation('A', { severity: 'warning' }),
          expectation('A', { severity: 'warning' }),
        ]),
      }),
    ).toThrow('duplicate test expectation');

    expect(() =>
      comparePrometheusAlertTestLabels({
        before: ruleInventory([rule('A', [label('severity', 'x'), label('severity', 'y')])]),
        after: empty,
        tests: emptyTests,
      }),
    ).toThrow('duplicate alert label');

    expect(() =>
      comparePrometheusAlertTestLabels({
        before: empty,
        after: empty,
        tests: testInventory([
          expectation('A', { severity: 'warning' }, { ruleFiles: ['../alerts/web.yml'] }),
        ]),
      }),
    ).toThrow('invalid test expectation');

    expect(() =>
      comparePrometheusAlertTestLabels({
        before: ruleInventory(Array.from({ length: 2001 }, (_, i) => rule(`Alert${i}`, []))),
        after: empty,
        tests: emptyTests,
      }),
    ).toThrow('invalid or oversized input');

    expect(() =>
      comparePrometheusAlertTestLabels({
        before: empty,
        after: empty,
        tests: testInventory(
          Array.from({ length: 2001 }, (_, i) => expectation(`Alert${i}`, {}, { caseIndex: i })),
        ),
      }),
    ).toThrow('invalid or oversized input');
  });
});
