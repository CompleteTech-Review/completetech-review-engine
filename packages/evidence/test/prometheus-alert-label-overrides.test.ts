import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertLabelOverrides } from '../src/prometheus-alert-label-overrides.js';

const label = (name: string, value: string, line: number, dynamic = false) => ({
  name,
  value,
  dynamic,
  location: { line, column: 3 },
});
const group = (
  file: string,
  name: string,
  labels: ReturnType<typeof label>[],
  complete = true,
) => ({
  file,
  group: name,
  complete,
  labels,
});
const alert = (
  file: string,
  groupName: string,
  name: string,
  labels: ReturnType<typeof label>[] = [],
  complete = true,
) => ({ file, group: groupName, alert: name, complete, labels });
const inventory = (
  groups: ReturnType<typeof group>[],
  alerts: ReturnType<typeof alert>[],
  complete = true,
) => ({ complete, groups, alerts });
const compare = (before: unknown, after: unknown, routingKeys = ['team', 'severity']) =>
  comparePrometheusAlertLabelOverrides({
    before: before as never,
    after: after as never,
    routingKeys,
  });

describe('Prometheus alert label overrides', () => {
  it('separates a changed group declaration masked by a stable alert override', () => {
    const before = inventory(
      [group('rules.yml', 'web', [label('team', 'secret-one', 2)])],
      [alert('rules.yml', 'web', 'Latency', [label('team', 'stable-secret', 8)])],
    );
    const after = inventory(
      [group('rules.yml', 'web', [label('team', 'secret-two', 2)])],
      [alert('rules.yml', 'web', 'Latency', [label('team', 'stable-secret', 8)])],
    );
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      changes: [
        {
          code: 'shadowed-group-change',
          alert: 'Latency',
          label: 'team',
          beforeWinner: { level: 'alert', location: { line: 8 } },
          afterWinner: { level: 'alert', location: { line: 8 } },
          groupBefore: { location: { line: 2 } },
          groupAfter: { location: { line: 2 } },
        },
      ],
    });
    expect(JSON.stringify(compare(before, after))).not.toContain('secret');
  });

  it('reports removal of an override when the changed inherited value is revealed', () => {
    const result = compare(
      inventory(
        [group('rules.yml', 'web', [label('team', 'old-secret', 2)])],
        [alert('rules.yml', 'web', 'Latency', [label('team', 'override-secret', 8)])],
      ),
      inventory(
        [group('rules.yml', 'web', [label('team', 'new-secret', 2)])],
        [alert('rules.yml', 'web', 'Latency')],
      ),
    );
    expect(result.changes).toMatchObject([
      {
        code: 'routing-change',
        label: 'team',
        beforeWinner: { level: 'alert', location: { line: 8 } },
        afterWinner: { level: 'group', location: { line: 2 } },
      },
    ]);
  });

  it('does not report a routing change when equal values come from different levels', () => {
    const result = compare(
      inventory(
        [group('rules.yml', 'web', [label('severity', 'warning', 2)])],
        [alert('rules.yml', 'web', 'Latency', [label('severity', 'warning', 8)])],
      ),
      inventory(
        [group('rules.yml', 'web', [label('severity', 'warning', 2)])],
        [alert('rules.yml', 'web', 'Latency')],
      ),
    );
    expect(result.changes).toEqual([]);
  });

  it('keeps identical alert names in different groups distinct and deterministic', () => {
    const before = inventory(
      [group('rules.yml', 'db', []), group('rules.yml', 'web', [])],
      [
        alert('rules.yml', 'web', 'Down', [label('team', 'ops', 8)]),
        alert('rules.yml', 'db', 'Down', [label('team', 'db', 9)]),
      ],
    );
    const after = inventory(
      [group('rules.yml', 'web', []), group('rules.yml', 'db', [])],
      [
        alert('rules.yml', 'db', 'Down', [label('team', 'storage', 9)]),
        alert('rules.yml', 'web', 'Down', [label('team', 'ops', 8)]),
      ],
    );
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(compare(before, after).changes).toMatchObject([
      { code: 'routing-change', group: 'db', alert: 'Down', label: 'team' },
    ]);
  });

  it('marks unresolved winning templates inconclusive without exposing template contents', () => {
    const result = compare(
      inventory([group('rules.yml', 'web', [])], [alert('rules.yml', 'web', 'Latency')]),
      inventory(
        [group('rules.yml', 'web', [])],
        [alert('rules.yml', 'web', 'Latency', [label('team', '{{ $labels.owner }}', 8, true)])],
      ),
    );
    expect(result).toMatchObject({ status: 'inconclusive', changes: [] });
    expect(JSON.stringify(result)).not.toContain('$labels.owner');
  });

  it('rejects malformed and oversized inputs and handles incomplete inventories', () => {
    expect(() =>
      compare(
        inventory([], [alert('rules.yml', 'web', 'A', [label('bad key', 'x', 2)])]),
        inventory([], []),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([], []),
        inventory([], []),
        Array.from({ length: 101 }, (_, i) => `k${i}`),
      ),
    ).toThrow();
    expect(
      compare(inventory([], [alert('rules.yml', 'web', 'A')], false), inventory([], [])),
    ).toMatchObject({ status: 'inconclusive', changes: [] });
    expect(() =>
      compare(
        inventory(
          [group('rules.yml', 'web', [label('team', 'x', 2)])],
          [alert('rules.yml', 'web', 'A')],
        ),
        inventory(
          [group('rules.yml', 'web', [label('team', 'x', 2), label('team', 'y', 3)])],
          [alert('rules.yml', 'web', 'A')],
        ),
      ),
    ).toThrow();
  });
});
