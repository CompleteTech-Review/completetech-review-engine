import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertTemplateLabelLoss as compare,
  type PrometheusAlertTemplateLabelRule as Rule,
} from '../src/prometheus-alert-template-label-loss.js';
import { NormalizationError } from '../src/sarif.js';

const identity = { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' };
const location = { line: 8, column: 3 };
const annotation = (key: string, value: string, line = 8) => ({
  key,
  value,
  location: { line, column: 3 },
});
const instance = '{{ $labels.instance }}';
const summary = annotation('summary', instance);
const rule = (labels: string[], overrides: Partial<Rule> = {}): Rule => ({
  ...identity,
  complete: true,
  outputLabels: { status: 'complete', labels },
  annotations: [summary],
  ...overrides,
});
const inventory = (...rules: Rule[]) => ({ complete: true, rules });
const before = inventory(rule(['instance']));
const after = inventory(rule([]));
const loss = {
  ...identity,
  code: 'lost-template-label',
  annotation: 'summary',
  label: 'instance',
  beforeLocation: location,
  afterLocation: location,
};

describe('Prometheus alert annotation output label loss', () => {
  it('reports each retained reference once per key, independent of ordering and surrounding edits', () => {
    const old = [
      annotation(
        'summary',
        'private text ' + instance + '{{ $labels.zone }}{{ $labels.job }}' + instance,
      ),
      annotation('detail', instance),
    ];
    const next = [
      annotation('detail', 'now {{$labels.instance}}', 15),
      annotation(
        'summary',
        '{{ $value }} {{ $labels.job }} {{$labels.zone}} {{\t$labels.instance\n}}',
        20,
      ),
    ];
    const result = compare({
      before: inventory(rule(['instance', 'job', 'zone'], { annotations: old })),
      after: inventory(rule(['job'], { annotations: next })),
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      { ...loss, annotation: 'detail', afterLocation: { ...location, line: 15 } },
      { ...loss, afterLocation: { ...location, line: 20 } },
      { ...loss, label: 'zone', afterLocation: { ...location, line: 20 } },
    ]);
    expect(
      compare({
        before: inventory(rule(['zone', 'instance', 'job'], { annotations: old.toReversed() })),
        after: inventory(rule(['job'], { annotations: next.toReversed() })),
      }),
    ).toEqual(result);
  });

  it('ignores changed references, added or removed keys, bare text, values and pre-existing absences', () => {
    const shared = [
      annotation('value', '{{ $value }} $labels.instance $value'),
      annotation('missing', '{{ $labels.zone }}'),
    ];
    const result = compare({
      before: inventory(
        rule(['instance', 'job', 'value'], {
          annotations: [...shared, summary, annotation('removed', instance)],
        }),
      ),
      after: inventory(
        rule([], {
          annotations: [
            ...shared,
            annotation('summary', '{{ $labels.job }}'),
            annotation('added', instance),
          ],
        }),
      ),
    });
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('uses only expression outputs even when configured labels supply the missing name', () => {
    const configured = {
      ...rule([]),
      labels: [{ name: 'instance', value: 'private', dynamic: false, location }],
    };
    expect(compare({ before, after: inventory(configured) }).diagnostics).toEqual([loss]);
    expect(compare({ before: inventory(configured), after }).diagnostics).toEqual([]);
  });

  it('matches retained rules by file, group and alert and keeps their results independent', () => {
    const otherGroup = { group: 'db' };
    const otherFile = { file: 'rules/web.yml' };
    const old = [
      rule(['instance'], otherFile),
      rule(['instance'], otherGroup),
      rule(['instance']),
      rule(['instance'], { alert: 'Removed' }),
    ];
    const next = [
      rule([], otherFile),
      rule(['instance']),
      rule([], { alert: 'Added' }),
      rule([], otherGroup),
    ];
    const result = compare({ before: inventory(...old), after: inventory(...next) });
    expect(result.diagnostics).toEqual([
      { ...loss, ...otherGroup },
      { ...loss, ...otherFile },
    ]);
    expect(
      compare({ before: inventory(...old.toReversed()), after: inventory(...next.toReversed()) }),
    ).toEqual(result);
  });

  it.each(['before', 'after'] as const)(
    'isolates unsupported pipelines in %s and omits template contents',
    (side) => {
      const pipeline = instance + ' private {{ $labels.instance | toUpper }}';
      const extraLocation = { ...location, value: pipeline };
      const pair = (labels: string[], value: string) =>
        inventory(
          rule(labels, {
            annotations: [summary, { ...annotation('detail', value), location: extraLocation }],
          }),
        );
      const result = compare({
        before: pair(['instance'], side === 'before' ? pipeline : instance),
        after: pair([], side === 'after' ? pipeline : instance),
      });
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toEqual([
        { ...identity, code: 'unsupported-template', annotation: 'detail', side, location },
        loss,
      ]);
      expect(JSON.stringify(result)).not.toContain('private');
    },
  );

  it.each([
    '{{ $labels.instance.extra }}',
    '{{ index $labels "instance" }}',
    '{{- $labels.instance -}}',
    '{{ $labels.instance',
  ])('does not infer references from %s', (value) => {
    const result = compare({
      before,
      after: inventory(rule([], { annotations: [annotation('summary', value)] })),
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unsupported-template' }],
    });
  });

  it.each(['before', 'after'] as const)('requires explicit complete inventories in %s', (side) => {
    const input = { before, after };
    expect(compare({ ...input, [side]: { ...input[side], complete: false } })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-inventory' }],
    });
    for (const status of ['incomplete', 'dynamic'] as const) {
      expect(
        compare({ ...input, [side]: inventory(rule([], { outputLabels: { status } })) }),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ ...identity, code: 'incomplete-output-labels' }],
      });
    }
    expect(compare({ ...input, [side]: inventory(rule([], { complete: false })) })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ ...identity, code: 'incomplete-extraction' }],
    });
  });

  it('preserves valid losses for other rules when output labels are unknown', () => {
    const partial = rule([], { group: 'db', outputLabels: { status: 'incomplete' } });
    expect(
      compare({
        before: inventory(partial, rule(['instance'])),
        after: inventory(partial, rule([])),
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [loss, { group: 'db', code: 'incomplete-output-labels' }],
    });
  });

  it('caps attribution at static_tool and only trusts separately supplied provenance', () => {
    const provenance = { toolName: 'promtool', toolVersion: '3.2.1', tier: 2 } as const;
    const claimed = { ...after, provenance };
    const result = compare({ before, after: claimed });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result).not.toHaveProperty('evidenceLevel');
    expect(compare({ before, after, provenance })).toEqual({
      ...result,
      evidenceLevel: 'static_tool',
    });
    expect(() =>
      compare({
        before: { ...before, complete: false },
        after,
        provenance: { ...provenance, toolVersion: '' },
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));
  });

  it('bounds the number of diagnostics even for short repeated templates', () => {
    const labels = Array.from({ length: 100 }, (_, i) => 'l' + i);
    const value = labels.map((name) => '{{ $labels.' + name + ' }}').join('');
    const input = (count: number) => {
      const annotations = Array.from({ length: count }, (_, i) => annotation('key' + i, value));
      return {
        before: inventory(rule(labels, { annotations })),
        after: inventory(rule([], { annotations })),
      };
    };
    expect(compare(input(100)).diagnostics).toHaveLength(10000);
    expect(() => compare(input(101))).toThrow('invalid Prometheus alert template label loss input');
  });

  it('rejects ambiguous, malformed and oversized inputs without copying supplied text into errors', () => {
    for (const invalid of [
      inventory(rule([]), rule([])),
      inventory(rule(['job', 'job'])),
      inventory(rule(['bad-name'])),
      inventory(rule([], { file: '../rules.yml' })),
      inventory(rule([], { file: '/rules.yml' })),
      inventory(rule([], { annotations: [summary, summary] })),
      inventory(rule([], { annotations: [annotation('summary', 'private', 0)] })),
      inventory(rule([], { annotations: [annotation('summary', 'private'.repeat(1000))] })),
      inventory({ ...rule([]), outputLabels: undefined as never }),
      inventory(rule(Array.from({ length: 257 }, (_, i) => 'label' + i))),
      inventory(...Array.from({ length: 2001 }, (_, i) => rule([], { alert: 'A' + i }))),
      inventory(
        rule([], {
          annotations: Array.from({ length: 20001 }, (_, i) => annotation('key' + i, '')),
        }),
      ),
    ]) {
      expect(() => compare({ before, after: invalid })).toThrow(
        /^invalid Prometheus alert template label loss input$/,
      );
    }
  });
});
