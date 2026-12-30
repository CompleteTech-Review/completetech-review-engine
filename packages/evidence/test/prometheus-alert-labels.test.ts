import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertLabels } from '../src/index.js';

const label = (name: string, value: string, dynamic = false, line = 2) => ({
  name,
  value,
  dynamic,
  location: { line, column: 5 },
});
const rule = (
  alert: string,
  labels: ReturnType<typeof label>[],
  group = 'web',
  file = 'alerts/web.yml',
  complete = true,
) => ({ file, group, alert, location: { line: 1, column: 1 }, complete, labels });
const inventory = (...rules: ReturnType<typeof rule>[]) => ({ complete: true, rules });
const compare = (before: unknown, after: unknown, routingKeys = ['severity', 'team']) =>
  comparePrometheusAlertLabels({ before: before as never, after: after as never, routingKeys });

describe('Prometheus alert label comparison', () => {
  it('reports changed severity and removed team without exposing label values', () => {
    const before = inventory(
      rule('HighLatency', [label('severity', 'warning'), label('team', 'payments-secret')]),
    );
    const after = inventory(rule('HighLatency', [label('severity', 'critical')]));
    const result = compare(before, after);
    expect(result).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'changed-routing-label', label: 'severity' },
        { code: 'removed-routing-label', label: 'team' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('payments-secret');
    expect(JSON.stringify(result)).not.toContain('critical');
  });

  it('ignores label order, unrelated annotations and added or removed alerts', () => {
    const before = inventory(
      rule('Kept', [label('severity', 'warning'), label('team', 'ops')]),
      rule('Removed', [label('severity', 'critical')]),
    );
    const after = inventory(
      rule('Kept', [
        label('team', 'ops'),
        label('summary', 'changed annotation'),
        label('severity', 'warning'),
      ]),
      rule('Added', [label('severity', 'critical')]),
    );
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('uses file and group as part of identity for same named alerts', () => {
    const before = inventory(
      rule('InstanceDown', [label('severity', 'warning')], 'platform'),
      rule('InstanceDown', [label('severity', 'warning')], 'database'),
    );
    const after = inventory(
      rule('InstanceDown', [label('severity', 'critical')], 'database'),
      rule('InstanceDown', [label('severity', 'warning')], 'platform'),
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'changed-routing-label', group: 'database', alert: 'InstanceDown' },
    ]);
  });

  it('accepts bounded Prometheus group and alert names with spaces', () => {
    const result = compare(
      inventory(rule('High latency', [label('severity', 'warning')], 'production alerts')),
      inventory(rule('High latency', [label('severity', 'critical')], 'production alerts')),
    );
    expect(result).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'changed-routing-label', group: 'production alerts', alert: 'High latency' },
      ],
    });
  });

  it('marks dynamic routing templates inconclusive without comparing template text', () => {
    const result = compare(
      inventory(rule('Latency', [label('team', 'payments')])),
      inventory(rule('Latency', [label('team', '{{ $labels.owner }}', true)])),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'dynamic-routing-label', label: 'team', side: 'after' }],
    });
    expect(JSON.stringify(result)).not.toContain('$labels.owner');
  });

  it('points a before-side dynamic diagnostic at the before declaration', () => {
    const result = compare(
      inventory(rule('Latency', [label('team', '{{ $labels.owner }}', true, 10)])),
      inventory(rule('Latency', [label('team', 'payments', false, 30)])),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'dynamic-routing-label',
          label: 'team',
          side: 'before',
          location: { line: 10, column: 5 },
        },
      ],
    });
  });

  it('reports conflicting identities and incomplete extraction distinctly', () => {
    const conflicted = inventory(
      rule('Latency', [label('severity', 'warning')]),
      rule('Latency', [label('severity', 'critical')]),
    );
    const result = compare(
      conflicted,
      inventory(rule('Latency', [label('severity', 'critical')], 'web', 'alerts/web.yml', false)),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toEqual(['conflicting-rules']);
    expect(
      compare(
        { complete: false, rules: [rule('Latency', [label('severity', 'warning')])] },
        inventory(rule('Latency', [label('severity', 'critical')])),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'incomplete-extraction' }] });
  });

  it('is deterministic and rejects malformed or oversized inventories', () => {
    const before = inventory(
      rule('B', [label('severity', 'warning')]),
      rule('A', [label('severity', 'warning')]),
    );
    const after = inventory(
      rule('A', [label('severity', 'critical')]),
      rule('B', [label('severity', 'warning')]),
    );
    expect(compare(before, after)).toEqual(
      compare(inventory(...before.rules.slice().reverse()), after),
    );
    expect(() =>
      compare(inventory(rule('A', [label('severity', 'x'), label('severity', 'y')])), inventory()),
    ).toThrow('duplicate alert label');
    expect(() =>
      compare(
        { complete: true, rules: Array.from({ length: 2001 }, (_, i) => rule(`Alert${i}`, [])) },
        inventory(),
      ),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        inventory(),
        inventory(),
        Array.from({ length: 101 }, (_, i) => `key${i}`),
      ),
    ).toThrow('invalid input');
  });
});
