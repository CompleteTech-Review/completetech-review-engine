import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertLabelAggregation } from '../src/prometheus-alert-label-aggregation.js';

const alert = (
  name: string,
  inputLabels: string[],
  requiredLabels: string[],
  options: {
    file?: string;
    group?: string;
    grouping?: string[][];
    finalLabels?: string[];
  } = {},
) => ({
  file: options.file ?? 'alerts/web.yml',
  group: options.group ?? 'web',
  alert: name,
  inputLabels,
  requiredLabels,
  ...(options.grouping === undefined ? {} : { grouping: options.grouping }),
  finalLabels: options.finalLabels ?? [],
});

const compare = (before: ReturnType<typeof alert>[], after: ReturnType<typeof alert>[]) =>
  comparePrometheusAlertLabelAggregation({ before, after });

describe('Prometheus alert label aggregation', () => {
  it('finds the first loss in a chain of grouping steps', () => {
    const result = compare(
      [alert('Latency', ['team', 'severity'], ['team', 'severity'])],
      [
        alert('Latency', ['team', 'severity'], ['team', 'severity'], {
          grouping: [['team'], ['cluster']],
        }),
      ],
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'static_tool',
      diagnostics: [
        { code: 'missing-routing-label', label: 'severity', firstLosingStep: 1 },
        { code: 'missing-routing-label', label: 'team', firstLosingStep: 2 },
      ],
    });
  });

  it('treats no grouping as preserving labels and marks final static restoration', () => {
    const result = compare(
      [alert('Latency', ['team'], ['team'])],
      [alert('Latency', ['team'], ['team'], { grouping: [], finalLabels: ['team'] })],
    );
    expect(result.diagnostics).toEqual([]);
    const restored = compare(
      [alert('Latency', ['team'], ['team'])],
      [alert('Latency', ['team'], ['team'], { grouping: [[]], finalLabels: ['team'] })],
    );
    expect(restored.diagnostics).toMatchObject([
      { code: 'restored-routing-label', label: 'team', firstLosingStep: 1 },
    ]);
  });

  it('does not report labels that were already missing in the previous revision', () => {
    const result = compare(
      [alert('Latency', ['severity'], ['severity', 'team'])],
      [alert('Latency', ['severity'], ['severity', 'team'], { grouping: [[]] })],
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'missing-routing-label', label: 'severity', firstLosingStep: 1 },
    ]);
  });

  it('matches same named alerts by file and group', () => {
    const before = [
      alert('InstanceDown', ['team'], ['team'], { group: 'platform' }),
      alert('InstanceDown', ['team'], ['team'], { group: 'database' }),
    ];
    const after = [
      alert('InstanceDown', ['team'], ['team'], { group: 'database', grouping: [[]] }),
      alert('InstanceDown', ['team'], ['team'], { group: 'platform' }),
    ];
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'missing-routing-label', group: 'database', label: 'team' },
    ]);
  });

  it('accepts unknown input labels and deterministic explicit grouping selections', () => {
    const result = compare(
      [alert('A', ['team'], ['team'])],
      [alert('A', ['team', 'unrecognized'], ['team'], { grouping: [['unknown', 'team']] })],
    );
    expect(result.diagnostics).toEqual([]);
    expect(
      compare(
        [alert('A', ['team'], ['team'])],
        [alert('A', ['team'], ['team'], { grouping: [['unknown']] })],
      ).diagnostics,
    ).toMatchObject([{ code: 'missing-routing-label', label: 'team', firstLosingStep: 1 }]);
  });

  it('rejects malformed and oversized bounded inputs', () => {
    expect(() => compare([alert('A', ['team', 'team'], ['team'])], [])).toThrow('duplicate label');
    expect(() =>
      compare(
        [alert('A', ['team'], ['team'])],
        [
          alert('A', ['team'], ['team'], {
            grouping: Array.from({ length: 101 }, () => []),
          }),
        ],
      ),
    ).toThrow('invalid alert aggregation rule');
  });
});
