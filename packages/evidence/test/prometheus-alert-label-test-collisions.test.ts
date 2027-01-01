import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_LABEL_TEST_COLLISIONS_VERSION,
  comparePrometheusAlertLabelTestCollisions,
  type PrometheusAlertLabelTestCase,
} from '../src/prometheus-alert-label-test-collisions.js';
import type {
  PrometheusAlertInventory,
  PrometheusAlertLabel,
  PrometheusAlertRule,
} from '../src/prometheus-alert-labels.js';
import { NormalizationError } from '../src/sarif.js';

const loc = (line: number, column = 1) => ({ line, column });

const label = (
  name: string,
  value: string,
  options: { dynamic?: boolean; line?: number } = {},
): PrometheusAlertLabel => ({
  name,
  value,
  dynamic: options.dynamic ?? false,
  location: loc(options.line ?? 10),
});

const rule = (
  labels: readonly PrometheusAlertLabel[],
  overrides: Partial<PrometheusAlertRule> = {},
): PrometheusAlertRule => ({
  file: 'alerts/api.yml',
  group: 'api',
  alert: 'HighErrorRate',
  location: loc(1),
  complete: true,
  labels,
  ...overrides,
});

const inventory = (
  rules: readonly PrometheusAlertRule[],
  complete = true,
): PrometheusAlertInventory => ({
  complete,
  rules,
});

const testCase = (
  overrides: Partial<PrometheusAlertLabelTestCase> = {},
): PrometheusAlertLabelTestCase => ({
  id: 'case-high-error-rate',
  file: 'alerts/api.yml',
  group: 'api',
  alert: 'HighErrorRate',
  evalTime: '5m',
  expectation: 'firing',
  outcome: 'passed',
  series: [
    { seriesId: 's1', labels: { service: 'api', region: 'us-east' }, complete: true },
    { seriesId: 's2', labels: { service: 'api', region: 'eu-west' }, complete: true },
  ],
  ...overrides,
});

const validProvenance = {
  toolName: 'promtool',
  toolVersion: '2.55.1',
  tier: 0 as const,
};

describe('comparePrometheusAlertLabelTestCollisions', () => {
  it('exports the module version and reports a two-series collision with static_tool attribution only when provenance is supplied', () => {
    expect(PROMETHEUS_ALERT_LABEL_TEST_COLLISIONS_VERSION).toBe('1.0.0');

    const input = {
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [testCase()],
    };

    const withoutProvenance = comparePrometheusAlertLabelTestCollisions(input);
    expect(withoutProvenance.validatorVersion).toBe('1.0.0');
    expect(withoutProvenance.status).toBe('complete');
    expect(withoutProvenance.evidenceLevel).toBeUndefined();
    expect(withoutProvenance.truncated).toBe(false);
    expect(withoutProvenance.diagnostics).toEqual([]);
    expect(withoutProvenance.collisions).toEqual([
      {
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesIds: ['s1', 's2'],
        changedLabels: ['region'],
      },
    ]);

    const withProvenance = comparePrometheusAlertLabelTestCollisions({
      ...input,
      provenance: validProvenance,
    });
    expect(withProvenance.evidenceLevel).toBe('static_tool');
    expect(withProvenance.collisions).toEqual(withoutProvenance.collisions);
  });

  it('rejects invalid provenance with NormalizationError', () => {
    expect(() =>
      comparePrometheusAlertLabelTestCollisions({
        before: inventory([rule([])]),
        after: inventory([rule([])]),
        cases: [],
        provenance: { toolName: '', toolVersion: '2.55.1', tier: 0 },
      }),
    ).toThrow(NormalizationError);
  });

  it('does not report a collision when another label still discriminates the series', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [
        testCase({
          series: [
            {
              seriesId: 's1',
              labels: { service: 'api', region: 'us-east', cluster: 'east-1' },
              complete: true,
            },
            {
              seriesId: 's2',
              labels: { service: 'api', region: 'eu-west', cluster: 'west-1' },
              complete: true,
            },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores an existing collision that was already indistinguishable before the change', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([label('region', 'global')])]),
      after: inventory([rule([label('region', 'worldwide')])]),
      cases: [testCase()],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a three-way collapse when three previously distinct series collapse together', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [
        testCase({
          series: [
            { seriesId: 's3', labels: { service: 'api', region: 'ap-south' }, complete: true },
            { seriesId: 's1', labels: { service: 'api', region: 'us-east' }, complete: true },
            { seriesId: 's2', labels: { service: 'api', region: 'eu-west' }, complete: true },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([
      {
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesIds: ['s1', 's2', 's3'],
        changedLabels: ['region'],
      },
    ]);
  });

  it('reports a three-way collapse when a third series joins two that already collided', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [
        testCase({
          series: [
            { seriesId: 's1', labels: { service: 'api', region: 'us-east' }, complete: true },
            { seriesId: 's2', labels: { service: 'api', region: 'us-east' }, complete: true },
            { seriesId: 's3', labels: { service: 'api', region: 'eu-west' }, complete: true },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([
      {
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesIds: ['s1', 's2', 's3'],
        changedLabels: ['region'],
      },
    ]);
  });

  it('treats equivalent label orders as identical', () => {
    const beforeSameOrder = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('severity', 'page')])]),
      cases: [
        testCase({
          series: [
            {
              seriesId: 's1',
              labels: { a: '1', b: '2', c: '3' },
              complete: true,
            },
            {
              seriesId: 's2',
              labels: { c: '3', a: '1', b: '2' },
              complete: true,
            },
          ],
        }),
      ],
    });

    expect(beforeSameOrder.status).toBe('complete');
    expect(beforeSameOrder.collisions).toEqual([]);

    const collapsed = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('a', 'x')])]),
      cases: [
        testCase({
          series: [
            {
              seriesId: 's1',
              labels: { a: '1', b: '2', c: '3' },
              complete: true,
            },
            {
              seriesId: 's2',
              labels: { c: '3', b: '2', a: '9' },
              complete: true,
            },
          ],
        }),
      ],
    });

    expect(collapsed.status).toBe('complete');
    expect(collapsed.collisions).toEqual([
      {
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesIds: ['s1', 's2'],
        changedLabels: ['a'],
      },
    ]);
  });

  it('isolates distinct evaluation instants and different rules', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([], { alert: 'AlertA' }), rule([], { alert: 'AlertB' })]),
      after: inventory([
        rule([label('region', 'global')], { alert: 'AlertA' }),
        rule([label('region', 'global')], { alert: 'AlertB' }),
      ]),
      cases: [
        testCase({
          id: 'case-1',
          alert: 'AlertA',
          evalTime: '5m',
          series: [{ seriesId: 's1', labels: { region: 'us-east' }, complete: true }],
        }),
        testCase({
          id: 'case-1',
          alert: 'AlertA',
          evalTime: '10m',
          series: [{ seriesId: 's2', labels: { region: 'eu-west' }, complete: true }],
        }),
        testCase({
          id: 'case-1',
          alert: 'AlertB',
          evalTime: '5m',
          series: [{ seriesId: 's3', labels: { region: 'us-east' }, complete: true }],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
  });

  it('resolves simple $labels templates against original series labels and detects retarget collisions', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([label('team', '{{ $labels.team }}', { dynamic: true })])]),
      after: inventory([rule([label('team', '{{ $labels.org }}', { dynamic: true })])]),
      cases: [
        testCase({
          series: [
            {
              seriesId: 's1',
              labels: { team: 'payments', org: 'core' },
              complete: true,
            },
            {
              seriesId: 's2',
              labels: { team: 'checkout', org: 'core' },
              complete: true,
            },
          ],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([
      {
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesIds: ['s1', 's2'],
        changedLabels: ['team'],
      },
    ]);
  });

  it('marks unresolved templates as inconclusive without leaking template bodies', () => {
    const unsupported = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([
        rule([label('region', '{{ $labels.region | toLower }}', { dynamic: true })]),
      ]),
      cases: [testCase()],
    });

    expect(unsupported.status).toBe('inconclusive');
    expect(unsupported.collisions).toEqual([]);
    expect(unsupported.diagnostics).toEqual([
      {
        code: 'unresolved-template',
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        label: 'region',
        side: 'after',
      },
    ]);
    expect(JSON.stringify(unsupported)).not.toContain('toLower');

    const missingSource = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('owner', '{{ $labels.team }}', { dynamic: true })])]),
      cases: [testCase()],
    });

    expect(missingSource.status).toBe('inconclusive');
    expect(missingSource.collisions).toEqual([]);
    expect(missingSource.diagnostics[0]).toMatchObject({
      code: 'unresolved-template',
      label: 'owner',
      side: 'after',
    });

    const templatedSeries = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [
        testCase({
          series: [
            { seriesId: 's1', labels: { region: '{{ $value }}' }, complete: true },
            { seriesId: 's2', labels: { region: 'eu-west' }, complete: true },
          ],
        }),
      ],
    });

    expect(templatedSeries.status).toBe('inconclusive');
    expect(templatedSeries.diagnostics).toEqual([
      {
        code: 'unresolved-template',
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        label: 'region',
        seriesId: 's1',
        side: 'series',
      },
    ]);
  });

  it('marks ambiguous rule matches as inconclusive', () => {
    const omittedFile = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([], { file: 'alerts/a.yml' }), rule([], { file: 'alerts/b.yml' })]),
      after: inventory([
        rule([label('region', 'global')], { file: 'alerts/a.yml' }),
        rule([label('region', 'global')], { file: 'alerts/b.yml' }),
      ]),
      cases: [testCase({ file: undefined, group: undefined })],
    });

    expect(omittedFile.status).toBe('inconclusive');
    expect(omittedFile.collisions).toEqual([]);
    expect(omittedFile.diagnostics).toEqual([
      {
        code: 'ambiguous-rule-match',
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        alert: 'HighErrorRate',
      },
    ]);

    const duplicateRule = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([]), rule([], { location: loc(20) })]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [testCase()],
    });

    expect(duplicateRule.status).toBe('inconclusive');
    expect(duplicateRule.diagnostics).toEqual([
      {
        code: 'ambiguous-rule-match',
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
      },
    ]);
  });

  it('marks incomplete inventories, rules, and series label sets as inconclusive', () => {
    const incompleteInventory = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])], false),
      after: inventory([rule([])]),
      cases: [testCase()],
    });
    expect(incompleteInventory.status).toBe('inconclusive');
    expect(incompleteInventory.diagnostics).toEqual([
      { code: 'incomplete-label-set', side: 'before' },
    ]);

    const incompleteRule = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([], { complete: false })]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [testCase()],
    });
    expect(incompleteRule.status).toBe('inconclusive');
    expect(incompleteRule.diagnostics).toEqual([
      {
        code: 'incomplete-label-set',
        side: 'before',
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
      },
    ]);

    const incompleteSeries = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [
        testCase({
          series: [
            { seriesId: 's1', labels: { service: 'api' }, complete: false },
            { seriesId: 's2', labels: { service: 'api', region: 'eu-west' }, complete: true },
          ],
        }),
      ],
    });
    expect(incompleteSeries.status).toBe('inconclusive');
    expect(incompleteSeries.diagnostics).toEqual([
      {
        code: 'incomplete-label-set',
        side: 'series',
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesId: 's1',
      },
    ]);
  });

  it('ignores non-firing and failed expectations', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([])]),
      after: inventory([rule([label('region', 'global')])]),
      cases: [
        testCase({ id: 'no-alert-case', expectation: 'no_alert' }),
        testCase({ id: 'failed-case', outcome: 'failed' }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports only the labels that actually collapsed the group, not unrelated edits', () => {
    const result = comparePrometheusAlertLabelTestCollisions({
      before: inventory([rule([label('severity', 'warning')])]),
      after: inventory([rule([label('severity', 'critical'), label('region', 'global')])]),
      cases: [testCase()],
    });

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([
      {
        caseId: 'case-high-error-rate',
        evalTime: '5m',
        file: 'alerts/api.yml',
        group: 'api',
        alert: 'HighErrorRate',
        seriesIds: ['s1', 's2'],
        changedLabels: ['region'],
      },
    ]);
  });

  it('rejects invalid paths, duplicate series ids, control characters, and oversized inputs', () => {
    expect(() =>
      comparePrometheusAlertLabelTestCollisions({
        before: inventory([rule([], { file: '../escape.yml' })]),
        after: inventory([]),
        cases: [],
      }),
    ).toThrow();

    expect(() =>
      comparePrometheusAlertLabelTestCollisions({
        before: inventory([rule([])]),
        after: inventory([rule([])]),
        cases: [
          testCase({
            series: [
              { seriesId: 'dup', labels: { a: '1' }, complete: true },
              { seriesId: 'dup', labels: { a: '2' }, complete: true },
            ],
          }),
        ],
      }),
    ).toThrow();

    expect(() =>
      comparePrometheusAlertLabelTestCollisions({
        before: inventory([rule([])]),
        after: inventory([rule([])]),
        cases: [
          testCase({
            series: [{ seriesId: 's1', labels: { a: 'bad\nvalue' }, complete: true }],
          }),
        ],
      }),
    ).toThrow();

    expect(() =>
      comparePrometheusAlertLabelTestCollisions({
        before: inventory([rule([])]),
        after: inventory([rule([])]),
        cases: Array.from({ length: 20_001 }, (_, i) => testCase({ id: `c-${i}`, series: [] })),
      }),
    ).toThrow();
  });
});
