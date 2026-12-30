import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertGrouping } from '../src/prometheus-alert-for-grouping.js';

const alert = (patch: object = {}) => ({
  group: 'api',
  alert: 'HighLatency',
  file: 'rules/api.yml',
  line: 8,
  expression: {
    kind: 'aggregate',
    operator: 'sum',
    input: 'http_requests',
    grouping: ['service', 'region'],
  },
  ...patch,
});
const inventory = (rules: unknown[], complete = true) => ({ complete, rules });
const compare = (
  before: unknown[],
  after: unknown[],
  beforeComplete = true,
  afterComplete = true,
) =>
  comparePrometheusAlertGrouping({
    before: inventory(before, beforeComplete),
    after: inventory(after, afterComplete),
  } as never);

describe('prometheus alert grouping comparison', () => {
  it('ignores unchanged and added dimensions independent of label order', () => {
    expect(
      compare(
        [alert()],
        [
          alert({
            expression: {
              kind: 'aggregate',
              operator: 'sum',
              input: 'http_requests',
              grouping: ['region', 'service'],
            },
          }),
        ],
      ).changes,
    ).toEqual([]);
    expect(
      compare(
        [alert()],
        [
          alert({
            expression: {
              kind: 'aggregate',
              operator: 'sum',
              input: 'http_requests',
              grouping: ['service', 'region', 'cluster'],
            },
          }),
        ],
      ).changes,
    ).toEqual([]);
  });

  it('reports removed dimensions with before and after locations', () => {
    expect(
      compare(
        [alert()],
        [
          alert({
            file: 'rules/new.yml',
            line: 17,
            expression: {
              kind: 'aggregate',
              operator: 'sum',
              input: 'http_requests',
              grouping: ['service'],
            },
          }),
        ],
      ),
    ).toMatchObject({
      status: 'compared',
      changes: [
        {
          code: 'grouping-labels-removed',
          group: 'api',
          alert: 'HighLatency',
          removedLabels: ['region'],
          before: { file: 'rules/api.yml', line: 8 },
          after: { file: 'rules/new.yml', line: 17 },
        },
      ],
    });
  });

  it('matches same alert names by group', () => {
    const result = compare(
      [alert({ group: 'api' }), alert({ group: 'worker', file: 'rules/worker.yml' })],
      [
        alert({
          group: 'api',
          expression: {
            kind: 'aggregate',
            operator: 'sum',
            input: 'http_requests',
            grouping: ['service'],
          },
        }),
        alert({ group: 'worker', file: 'rules/worker.yml' }),
      ],
    );
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({ group: 'api', removedLabels: ['region'] });
  });

  it('returns inconclusive for nested, without, changed operator or input, incomplete and ambiguous extraction', () => {
    const unsupported = [
      { kind: 'nested' },
      { kind: 'without', operator: 'sum', input: 'http_requests', grouping: ['service'] },
      { kind: 'aggregate', operator: 'avg', input: 'http_requests', grouping: ['service'] },
      { kind: 'aggregate', operator: 'sum', input: 'other_metric', grouping: ['service'] },
    ];
    for (const expression of unsupported) {
      expect(compare([alert()], [alert({ expression })]).status).toBe('inconclusive');
    }
    expect(compare([alert()], [alert()], true, false).status).toBe('inconclusive');
    expect(compare([alert(), alert({ line: 9 })], [alert()]).status).toBe('inconclusive');
  });

  it('rejects malformed and duplicate grouping labels and malformed locations', () => {
    for (const grouping of [['service', 'service'], ['bad label']]) {
      expect(() =>
        compare(
          [alert()],
          [
            alert({
              expression: { kind: 'aggregate', operator: 'sum', input: 'http_requests', grouping },
            }),
          ],
        ),
      ).toThrow('invalid normalized input');
    }
    expect(() => compare([alert({ line: 0 })], [alert()])).toThrow('invalid normalized input');
    expect(() => compare([alert()], [alert(), alert()])).toThrow('invalid normalized input');
  });
});
