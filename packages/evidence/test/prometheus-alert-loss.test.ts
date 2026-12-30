import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertLoss } from '../src/prometheus-alert-loss.js';

const alert = (overrides: Partial<RuleDeclaration> = {}): RuleDeclaration => ({
  ruleset: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  file: 'rules/api.yml',
  line: 12,
  ...overrides,
});

type RuleDeclaration = {
  ruleset: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  file: string;
  line: number;
};
const complete = (rules: readonly RuleDeclaration[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly RuleDeclaration[], head: readonly RuleDeclaration[]) =>
  comparePrometheusAlertLoss({ base: complete(base), head: complete(head) });

describe('offline Prometheus alert loss comparison', () => {
  it('reports an alert only after its last declaration disappears and preserves prior locations', () => {
    const base = [alert(), alert({ file: 'rules/api-extra.yml', line: 31 })];
    expect(compare(base, [alert({ file: 'rules/api-extra.yml', line: 8 })]).disappeared).toEqual(
      [],
    );
    const result = compare(base, []);
    expect(result.disappeared).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        alert: 'HighLatency',
        previousLocations: [
          { file: 'rules/api-extra.yml', line: 31 },
          { file: 'rules/api.yml', line: 12 },
        ],
      },
    ]);
  });

  it('keeps recording rules separate from alerts and treats file movement within a ruleset as retained', () => {
    expect(
      compare(
        [alert(), alert({ kind: 'recording', name: 'RequestRate' })],
        [
          alert({ file: 'moved/api.yml', line: 4 }),
          alert({ kind: 'recording', name: 'HighLatency', file: 'recordings.yml', line: 3 }),
        ],
      ).disappeared,
    ).toEqual([]);
  });

  it('treats distinct groups as distinct logical alert identities', () => {
    expect(compare([alert(), alert({ group: 'worker' })], [alert()]).disappeared).toEqual([
      {
        ruleset: 'production',
        group: 'worker',
        alert: 'HighLatency',
        previousLocations: [{ file: 'rules/api.yml', line: 12 }],
      },
    ]);
  });

  it('returns an incomplete result when either inventory is omitted or parsing failed', () => {
    const head = complete([]);
    for (const base of [{ status: 'omitted' as const }, { status: 'parse_failed' as const }]) {
      expect(comparePrometheusAlertLoss({ base, head })).toMatchObject({
        status: 'incomplete',
        disappeared: [],
      });
    }
    expect(
      comparePrometheusAlertLoss({ base: complete([alert()]), head: { status: 'omitted' } }),
    ).toMatchObject({ status: 'incomplete', disappeared: [] });
  });

  it('is deterministic under input reordering and rejects malformed normalized inventories', () => {
    const a = alert();
    const b = alert({ group: 'worker', name: 'QueueStalled', file: 'worker.yml', line: 2 });
    expect(compare([a, b], [])).toEqual(compare([b, a], []));
    expect(() =>
      comparePrometheusAlertLoss({ base: complete([a, a]), head: complete([]) }),
    ).toThrow('invalid normalized input');
    expect(() =>
      comparePrometheusAlertLoss({
        base: complete([{ ...a, file: '../private.yml' }]),
        head: complete([]),
      }),
    ).toThrow('invalid normalized input');
  });
});
