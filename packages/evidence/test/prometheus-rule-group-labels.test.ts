import { describe, expect, it } from 'vitest';
import { comparePrometheusRuleGroupLabels } from '../src/prometheus-rule-group-labels.js';

const loc = (line: number) => ({ line, column: 1 });
const label = (name: string, value: string, line: number, dynamic = false) => ({
  name,
  value,
  dynamic,
  location: loc(line),
});
const alert = (name: string, labels: ReturnType<typeof label>[] = [], complete = true) => ({
  alert: name,
  location: loc(10),
  complete,
  labels,
});
const group = (
  alerts: ReturnType<typeof alert>[],
  labels: ReturnType<typeof label>[] = [],
  opts: { file?: string; name?: string; complete?: boolean } = {},
) => ({
  file: opts.file ?? 'rules/alerts.yml',
  group: opts.name ?? 'web',
  location: loc(1),
  complete: opts.complete ?? true,
  labels,
  alerts,
});
const inventory = (...groups: ReturnType<typeof group>[]) => ({
  profile: 'prometheus-3.0',
  complete: true,
  groups,
});
const compare = (before: unknown, after: unknown) =>
  comparePrometheusRuleGroupLabels({ before: before as never, after: after as never });

describe('Prometheus rule group label comparison', () => {
  it('reports an inherited label removed for every retained alert without returning its value', () => {
    const result = compare(
      inventory(group([alert('A'), alert('B'), alert('C')], [label('team', 'private-team', 2)])),
      inventory(group([alert('A'), alert('B'), alert('C')])),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'removed-effective-label',
        alert: 'A',
        label: 'team',
        beforeOrigin: { scope: 'group', location: loc(2) },
      },
      { code: 'removed-effective-label', alert: 'B', label: 'team' },
      { code: 'removed-effective-label', alert: 'C', label: 'team' },
    ]);
    expect(JSON.stringify(result)).not.toContain('private-team');
  });

  it('lets a stable rule override shield that alert from a changed group value', () => {
    const result = compare(
      inventory(
        group(
          [alert('Inherited'), alert('Shielded', [label('team', 'fixed', 4)])],
          [label('team', 'old', 2)],
        ),
      ),
      inventory(
        group(
          [alert('Inherited'), alert('Shielded', [label('team', 'fixed', 4)])],
          [label('team', 'new', 2)],
        ),
      ),
    );
    expect(result).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-effective-label',
          alert: 'Inherited',
          label: 'team',
          beforeOrigin: { scope: 'group' },
          afterOrigin: { scope: 'group' },
        },
      ],
    });
  });

  it('reports the effective value change when removing an override reveals a group label', () => {
    const result = compare(
      inventory(
        group([alert('A', [label('team', 'override', 4)])], [label('team', 'inherited', 2)]),
      ),
      inventory(group([alert('A')], [label('team', 'inherited', 2)])),
    );
    expect(result).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-effective-label',
          label: 'team',
          beforeOrigin: { scope: 'rule' },
          afterOrigin: { scope: 'group' },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('override');
  });

  it('ignores unchanged effective values moved between group and rule scope', () => {
    const result = compare(
      inventory(group([alert('A')], [label('team', 'same', 2)])),
      inventory(group([alert('A', [label('team', 'same', 4)])])),
    );
    expect(result).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('marks duplicate file/group and alert identities inconclusive', () => {
    const duplicateGroup = inventory(group([alert('A')]), group([alert('A')]));
    expect(compare(duplicateGroup, inventory(group([alert('A')])))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'conflicting-identity', file: 'rules/alerts.yml', group: 'web' }],
    });
    const duplicateAlert = inventory(group([alert('A'), alert('A')]));
    expect(compare(duplicateAlert, inventory(group([alert('A')])))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'conflicting-identity', alert: 'A' }],
    });
  });

  it('does not evaluate templates and keeps dynamic effective labels inconclusive', () => {
    const result = compare(
      inventory(group([alert('A')], [label('team', '{{ $labels.owner }}', 2, true)])),
      inventory(group([alert('A')], [label('team', 'static', 2)])),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'dynamic-effective-label',
          label: 'team',
          side: 'before',
          origin: { scope: 'group' },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('$labels.owner');
  });

  it('keeps unsupported profiles inconclusive and rejects oversized decoded inventories', () => {
    expect(compare({ ...inventory(), profile: 'prometheus-2.0' }, inventory())).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unsupported-profile', profile: 'prometheus-2.0' }],
    });
    expect(() =>
      compare(inventory(...Array.from({ length: 2_001 }, () => group([]))), inventory()),
    ).toThrow('invalid or oversized input');
    expect(compare({ ...inventory(), complete: false }, inventory())).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-extraction' }],
    });
  });
});
