import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION,
  comparePrometheusAlertTestAnnotations,
  type PrometheusAlertTestAnnotation,
  type PrometheusAlertTestExpectation,
  type PrometheusAlertTestExpectations,
} from '../src/prometheus-alert-test-annotations.js';

const annotation = (
  value: string,
  line: number,
  column = 11,
  file = 'tests/api_alerts_test.yml',
): PrometheusAlertTestAnnotation => ({
  value,
  location: { file, line, column },
});

const expectation = (
  overrides: Partial<PrometheusAlertTestExpectation> = {},
): PrometheusAlertTestExpectation => ({
  suite: 'api-suite',
  group: 'latency',
  evalTime: '5m',
  alert: 'HighLatency',
  labels: { severity: 'page', team: 'api' },
  annotations: {
    summary: annotation('SECRET_SUMMARY_BODY', 12),
    runbook_url: annotation('SECRET_RUNBOOK_BODY', 13),
  },
  ...overrides,
});

const complete = (
  expectations: readonly PrometheusAlertTestExpectation[],
  revision = 'base-rev',
): PrometheusAlertTestExpectations => ({
  status: 'complete',
  revision,
  expectations,
});

describe('prometheus alert test annotation expectation comparison', () => {
  it('reports removed expected annotation keys and source locations without leaking bodies or label values', () => {
    const result = comparePrometheusAlertTestAnnotations({
      before: complete([
        expectation({
          labels: { severity: 'SECRET_LABEL_VALUE_1', team: 'SECRET_LABEL_VALUE_2' },
        }),
      ]),
      after: complete(
        [
          expectation({
            labels: { team: 'SECRET_LABEL_VALUE_2', severity: 'SECRET_LABEL_VALUE_1' },
            annotations: {
              summary: annotation('CHANGED_SUMMARY_BODY', 12),
            },
          }),
        ],
        'head-rev',
      ),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      truncated: false,
      diagnostics: [
        {
          code: 'removed_expected_annotation',
          suite: 'api-suite',
          group: 'latency',
          evalTime: '5m',
          alert: 'HighLatency',
          labelKeys: ['severity', 'team'],
          annotationKey: 'runbook_url',
          beforeLocation: { file: 'tests/api_alerts_test.yml', line: 13, column: 11 },
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SECRET_SUMMARY_BODY');
    expect(serialized).not.toContain('SECRET_RUNBOOK_BODY');
    expect(serialized).not.toContain('CHANGED_SUMMARY_BODY');
    expect(serialized).not.toContain('SECRET_LABEL_VALUE_1');
    expect(serialized).not.toContain('SECRET_LABEL_VALUE_2');
  });

  it('matches two instances of the same alert with different label sets independently', () => {
    const pageInstance = expectation({
      labels: { severity: 'page', env: 'prod' },
      annotations: {
        summary: annotation('page summary', 10),
        runbook_url: annotation('page runbook', 11),
      },
    });
    const ticketInstance = expectation({
      labels: { severity: 'ticket', env: 'staging' },
      annotations: {
        summary: annotation('ticket summary', 30),
        runbook_url: annotation('ticket runbook', 31),
      },
    });

    const result = comparePrometheusAlertTestAnnotations({
      before: complete([pageInstance, ticketInstance]),
      after: complete(
        [
          expectation({
            labels: { env: 'prod', severity: 'page' },
            annotations: { summary: annotation('page summary', 10) },
          }),
          ticketInstance,
        ],
        'head-rev',
      ),
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'removed_expected_annotation',
        suite: 'api-suite',
        group: 'latency',
        evalTime: '5m',
        alert: 'HighLatency',
        labelKeys: ['env', 'severity'],
        annotationKey: 'runbook_url',
        beforeLocation: { file: 'tests/api_alerts_test.yml', line: 11, column: 11 },
      },
    ]);
  });

  it('ignores moved evaluation times, added annotations and changed annotation text', () => {
    const result = comparePrometheusAlertTestAnnotations({
      before: complete([
        expectation({ evalTime: '5m' }),
        expectation({
          evalTime: '10m',
          annotations: { summary: annotation('old text', 40) },
        }),
      ]),
      after: complete(
        [
          expectation({
            evalTime: '15m',
            annotations: { summary: annotation('moved time', 12) },
          }),
          expectation({
            evalTime: '10m',
            annotations: {
              summary: annotation('new text', 40),
              dashboard_url: annotation('added annotation', 41),
            },
          }),
        ],
        'head-rev',
      ),
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      truncated: false,
      diagnostics: [],
    });
  });

  it('produces identical deterministically sorted diagnostics for reordered inputs and maps', () => {
    const a = expectation({
      suite: 'b-suite',
      group: 'z-group',
      evalTime: '10m',
      alert: 'AlertOne',
      labels: { z: '1', a: '2' },
      annotations: {
        summary: annotation('s1', 20),
        description: annotation('d1', 21),
      },
    });
    const b = expectation({
      suite: 'a-suite',
      group: 'a-group',
      evalTime: '5m',
      alert: 'AlertTwo',
      labels: { b: '3', a: '4' },
      annotations: {
        runbook: annotation('r2', 5),
        dashboard: annotation('db2', 6),
      },
    });

    const first = comparePrometheusAlertTestAnnotations({
      before: complete([a, b]),
      after: complete(
        [
          expectation({ ...a, labels: { a: '2', z: '1' }, annotations: {} }),
          expectation({ ...b, labels: { a: '4', b: '3' }, annotations: {} }),
        ],
        'head-rev',
      ),
    });

    const second = comparePrometheusAlertTestAnnotations({
      before: complete([
        {
          ...b,
          labels: { a: '4', b: '3' },
          annotations: {
            dashboard: annotation('db2', 6),
            runbook: annotation('r2', 5),
          },
        },
        {
          ...a,
          labels: { a: '2', z: '1' },
          annotations: {
            description: annotation('d1', 21),
            summary: annotation('s1', 20),
          },
        },
      ]),
      after: complete(
        [expectation({ ...b, annotations: {} }), expectation({ ...a, annotations: {} })],
        'head-rev',
      ),
    });

    expect(first).toEqual(second);
    expect(
      first.diagnostics.map((d) => [d.suite, d.group, d.evalTime, d.alert, d.annotationKey]),
    ).toEqual([
      ['a-suite', 'a-group', '5m', 'AlertTwo', 'dashboard'],
      ['a-suite', 'a-group', '5m', 'AlertTwo', 'runbook'],
      ['b-suite', 'z-group', '10m', 'AlertOne', 'description'],
      ['b-suite', 'z-group', '10m', 'AlertOne', 'summary'],
    ]);
  });

  it('handles duplicate alert names in distinct suites or groups and rejects duplicate identities', () => {
    const first = expectation({ suite: 'suite-a', group: 'group-1' });
    const second = expectation({ suite: 'suite-b', group: 'group-1' });

    const distinct = comparePrometheusAlertTestAnnotations({
      before: complete([first, second]),
      after: complete([{ ...first, annotations: {} }, second], 'head-rev'),
    });
    expect(distinct.diagnostics.map((d) => d.suite)).toEqual(['suite-a', 'suite-a']);

    expect(() =>
      comparePrometheusAlertTestAnnotations({
        before: complete([first, expectation({ suite: 'suite-a', group: 'group-1' })]),
        after: complete([first], 'head-rev'),
      }),
    ).toThrow();

    expect(() =>
      comparePrometheusAlertTestAnnotations({
        before: complete([first]),
        after: complete(
          [
            expectation({
              suite: 'suite-a',
              group: 'group-1',
              labels: { team: 'api', severity: 'page' },
            }),
            expectation({
              suite: 'suite-a',
              group: 'group-1',
              labels: { severity: 'page', team: 'api' },
            }),
          ],
          'head-rev',
        ),
      }),
    ).toThrow();
  });

  it('treats unavailable inputs as incomplete without reporting removed expectations', () => {
    const unavailableBefore = comparePrometheusAlertTestAnnotations({
      before: { status: 'unavailable' },
      after: complete([expectation()], 'head-rev'),
    });
    const unavailableAfter = comparePrometheusAlertTestAnnotations({
      before: complete([expectation()]),
      after: { status: 'unavailable' },
    });

    for (const result of [unavailableBefore, unavailableAfter]) {
      expect(result).toEqual({
        validatorVersion: PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'unavailable',
        reason: 'incomplete_input',
        diagnostics: [],
        truncated: false,
      });
    }

    expect(() =>
      comparePrometheusAlertTestAnnotations({
        before: {
          status: 'unavailable',
          extra: true,
        } as unknown as PrometheusAlertTestExpectations,
        after: complete([expectation()], 'head-rev'),
      }),
    ).toThrow();

    expect(() =>
      comparePrometheusAlertTestAnnotations({
        before: { status: 'unavailable' },
        after: complete([expectation({ suite: '' })], 'head-rev'),
      }),
    ).toThrow();
  });

  it('handles own __proto__ keys in labels and annotations safely', () => {
    const protoLabels = Object.fromEntries([['__proto__', 'v1']]);
    const protoAnnotations = Object.fromEntries([
      ['__proto__', annotation('secret proto body', 7)],
    ]);

    const result = comparePrometheusAlertTestAnnotations({
      before: complete([expectation({ labels: protoLabels, annotations: protoAnnotations })]),
      after: complete([expectation({ labels: protoLabels, annotations: {} })], 'head-rev'),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'removed_expected_annotation',
        suite: 'api-suite',
        group: 'latency',
        evalTime: '5m',
        alert: 'HighLatency',
        labelKeys: ['__proto__'],
        annotationKey: '__proto__',
        beforeLocation: { file: 'tests/api_alerts_test.yml', line: 7, column: 11 },
      },
    ]);
  });

  it('rejects malformed data and oversized collections', () => {
    const bad = (before: unknown, after: unknown = complete([expectation()], 'head-rev')) =>
      expect(() =>
        comparePrometheusAlertTestAnnotations({
          before: before as PrometheusAlertTestExpectations,
          after: after as PrometheusAlertTestExpectations,
        }),
      ).toThrow();

    bad(null);
    bad({ status: 'unknown' });
    bad({ status: 'complete', revision: '', expectations: [] });
    bad(complete([expectation({ alert: '' })]));
    bad(complete([expectation({ evalTime: 'x'.repeat(1_025) })]));
    bad(
      complete([
        expectation({
          annotations: { summary: annotation('ok', 1, 1, '../escape.yml') },
        }),
      ]),
    );
    bad(
      complete([
        expectation({
          annotations: { summary: annotation('ok', 1, 1, '/abs/path.yml') },
        }),
      ]),
    );
    bad(
      complete([
        expectation({
          annotations: { summary: annotation('ok', 0, 1) },
        }),
      ]),
    );
    bad(
      complete([
        expectation({
          annotations: { summary: annotation('ok', 1, 1.5) },
        }),
      ]),
    );
    bad(
      complete([
        expectation({
          labels: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, 'v'])),
        }),
      ]),
    );
    bad(
      complete([
        expectation({
          annotations: Object.fromEntries(
            Array.from({ length: 101 }, (_, i) => [`a${i}`, annotation('v', i + 1)]),
          ),
        }),
      ]),
    );
  });

  it('bounds output diagnostics deterministically when more than 20,000 annotations are removed', () => {
    const fullAnnotations = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        `ann_${String(i).padStart(3, '0')}`,
        annotation('x', i + 1),
      ]),
    );
    const beforeItems = Array.from({ length: 201 }, (_, i) =>
      expectation({
        alert: `Alert_${String(i).padStart(3, '0')}`,
        annotations: fullAnnotations,
      }),
    );
    const afterItems = beforeItems.map((item) => ({ ...item, annotations: {} }));

    const result = comparePrometheusAlertTestAnnotations({
      before: complete(beforeItems),
      after: complete(afterItems, 'head-rev'),
    });

    expect(result.status).toBe('compared');
    expect(result.truncated).toBe(true);
    expect(result.diagnostics).toHaveLength(20_000);
    expect(result.diagnostics[0]?.alert).toBe('Alert_000');
    expect(result.diagnostics[0]?.annotationKey).toBe('ann_000');
    expect(result.diagnostics[19_999]?.alert).toBe('Alert_199');
    expect(result.diagnostics[19_999]?.annotationKey).toBe('ann_099');
  });
});
