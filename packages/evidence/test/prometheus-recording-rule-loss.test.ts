import { describe, expect, it } from 'vitest';
import { comparePrometheusRecordingRuleLoss } from '../src/prometheus-recording-rule-loss.js';

type Recording = {
  ruleset: string;
  group: string;
  series: string;
  labels: readonly { name: string; value: string }[];
  file: string;
  line: number;
};

const recording = (overrides: Partial<Recording> = {}): Recording => ({
  ruleset: 'production',
  group: 'api',
  series: 'http_requests:rate5m',
  labels: [
    { name: 'method', value: 'GET' },
    { name: 'code', value: '200' },
  ],
  file: 'rules/api.yml',
  line: 12,
  ...overrides,
});
const complete = (rules: readonly Recording[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly Recording[], head: readonly Recording[]) =>
  comparePrometheusRecordingRuleLoss({ base: complete(base), head: complete(head) });

describe('offline Prometheus recording rule loss comparison', () => {
  it('treats reordered explicit labels as the same recorded series', () => {
    const prior = recording();
    expect(
      compare([prior], [recording({ labels: [...prior.labels].reverse(), file: 'moved.yml' })]),
    ).toMatchObject({ status: 'compared', removed: [], labelSetChanges: [], ambiguous: [] });
  });

  it('does not report a lost series while a differently labeled sibling survives', () => {
    const sibling = recording({ labels: [{ name: 'method', value: 'POST' }] });
    expect(compare([recording(), sibling], [sibling])).toMatchObject({
      removed: [{ series: 'http_requests:rate5m' }],
      labelSetChanges: [],
    });
  });

  it('reports a unique label-set change with old and new source locations', () => {
    expect(
      compare(
        [recording()],
        [recording({ labels: [{ name: 'method', value: 'GET' }], file: 'new.yml', line: 8 })],
      ),
    ).toMatchObject({
      removed: [],
      labelSetChanges: [
        {
          series: 'http_requests:rate5m',
          previousLocations: [{ file: 'rules/api.yml', line: 12 }],
          currentLocations: [{ file: 'new.yml', line: 8 }],
        },
      ],
      ambiguous: [],
    });
  });

  it('marks a replacement ambiguous when multiple new label sets could correspond', () => {
    expect(
      compare(
        [recording()],
        [
          recording({ labels: [{ name: 'method', value: 'GET' }], file: 'new-a.yml', line: 2 }),
          recording({ labels: [{ name: 'method', value: 'POST' }], file: 'new-b.yml', line: 3 }),
        ],
      ),
    ).toMatchObject({
      removed: [],
      labelSetChanges: [],
      ambiguous: [{ series: 'http_requests:rate5m' }],
    });
  });

  it('reports definitions from a removed group and ignores recording rules added only in head', () => {
    expect(compare([recording()], [recording({ group: 'worker' })])).toMatchObject({
      removed: [{ group: 'api', previousLocations: [{ file: 'rules/api.yml', line: 12 }] }],
    });
  });

  it('returns no loss when either normalized inventory is partial', () => {
    expect(
      comparePrometheusRecordingRuleLoss({
        base: { status: 'omitted' },
        head: complete([recording()]),
      }),
    ).toMatchObject({ status: 'incomplete', unavailable: ['base'], removed: [] });
  });

  it('rejects duplicate records and produces deterministic results independent of input order', () => {
    const a = recording();
    const b = recording({ group: 'worker', series: 'worker:jobs' });
    expect(compare([a, b], [])).toEqual(compare([b, a], []));
    expect(() => compare([a, a], [])).toThrow('invalid normalized input');
  });
});
