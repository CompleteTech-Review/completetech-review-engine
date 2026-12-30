import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertGroupMoves } from '../src/prometheus-alert-group-moves.js';

const alert = (overrides: Partial<AlertDeclaration> = {}): AlertDeclaration => ({
  ruleset: 'production',
  group: 'fast',
  name: 'HighLatency',
  labels: { team: 'api' },
  effectiveIntervalSeconds: 30,
  intervalSource: 'group',
  file: 'rules/api.yml',
  line: 12,
  ...overrides,
});

type AlertDeclaration = {
  ruleset: string;
  group: string;
  name: string;
  labels?: Readonly<Record<string, string>>;
  effectiveIntervalSeconds?: number;
  intervalSource?: string;
  file: string;
  line: number;
};
const complete = (rules: readonly AlertDeclaration[]) => ({ status: 'complete' as const, rules });
const compare = (before: readonly AlertDeclaration[], after: readonly AlertDeclaration[]) =>
  comparePrometheusAlertGroupMoves({ before: complete(before), after: complete(after) });

describe('offline Prometheus alert group moves', () => {
  it('reports a unique move to a slower effective interval with locations and sources', () => {
    expect(
      compare(
        [alert()],
        [alert({ group: 'slow', effectiveIntervalSeconds: 120, intervalSource: 'default' })],
      ),
    ).toMatchObject({
      status: 'compared',
      moves: [
        {
          ruleset: 'production',
          alert: 'HighLatency',
          labels: { team: 'api' },
          previous: {
            group: 'fast',
            intervalSeconds: 30,
            intervalSource: 'group',
            file: 'rules/api.yml',
            line: 12,
          },
          current: {
            group: 'slow',
            intervalSeconds: 120,
            intervalSource: 'default',
            file: 'rules/api.yml',
            line: 12,
          },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('omits moves at equal or faster cadence and keeps in-place group changes out of scope', () => {
    expect(
      compare([alert()], [alert({ group: 'slow', effectiveIntervalSeconds: 30 })]).moves,
    ).toEqual([]);
    expect(
      compare([alert()], [alert({ group: 'slow', effectiveIntervalSeconds: 10 })]).moves,
    ).toEqual([]);
    expect(compare([alert()], [alert({ effectiveIntervalSeconds: 120 })]).moves).toEqual([]);
  });

  it('matches only identical labels and does not pair duplicate candidates', () => {
    expect(
      compare(
        [alert()],
        [alert({ group: 'slow', labels: { team: 'worker' }, effectiveIntervalSeconds: 120 })],
      ).moves,
    ).toEqual([]);
    const ambiguous = compare(
      [alert()],
      [
        alert({ group: 'slow-a', effectiveIntervalSeconds: 120 }),
        alert({ group: 'slow-b', effectiveIntervalSeconds: 240 }),
      ],
    );
    expect(ambiguous.moves).toEqual([]);
  });

  it('does not infer cadence when an effective interval or its source is missing', () => {
    const { effectiveIntervalSeconds: _interval, intervalSource: _source, ...unresolved } = alert();
    expect(compare([alert()], [{ ...unresolved, group: 'slow' }]).moves).toEqual([]);
  });

  it('returns incomplete for unavailable inventories', () => {
    expect(
      comparePrometheusAlertGroupMoves({ before: { status: 'omitted' }, after: complete([]) }),
    ).toMatchObject({ status: 'incomplete', unavailable: ['before'], moves: [] });
    expect(
      comparePrometheusAlertGroupMoves({ before: complete([]), after: { status: 'parse_failed' } }),
    ).toMatchObject({ status: 'incomplete', unavailable: ['after'], moves: [] });
  });

  it('rejects duplicate identities and malformed or oversized input', () => {
    expect(() => compare([alert(), alert({ file: 'other.yml', line: 2 })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([alert({ effectiveIntervalSeconds: 0 })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        Array.from({ length: 10_001 }, (_, i) => alert({ name: `Alert${i}` })),
        [],
      ),
    ).toThrow('invalid normalized input');
  });

  it('is stable under reordered inputs', () => {
    const before = [
      alert(),
      alert({ name: 'QueueStalled', group: 'queue', labels: { team: 'worker' } }),
    ];
    const after = [
      alert({ group: 'slow', effectiveIntervalSeconds: 120 }),
      alert({
        name: 'QueueStalled',
        group: 'queue-slow',
        labels: { team: 'worker' },
        effectiveIntervalSeconds: 90,
      }),
    ];
    expect(compare(before, after)).toEqual(compare([...before].reverse(), [...after].reverse()));
  });
});
