import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertLabelRetargets,
  PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
} from '../src/prometheus-alert-label-retarget.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const label = (name: string, value: string, dynamic = false, line = 2, column = 5) => ({
  name,
  value,
  dynamic,
  location: { line, column },
});

const rule = (
  alert: string,
  labels: ReturnType<typeof label>[],
  group = 'web',
  file = 'alerts/web.yml',
  complete = true,
) => ({ file, group, alert, location: { line: 1, column: 1 }, complete, labels });

const inventory = (...rules: ReturnType<typeof rule>[]) => ({ complete: true, rules });

const compare = (before: unknown, after: unknown, provenance?: TrustedToolProvenance) =>
  comparePrometheusAlertLabelRetargets({
    before: before as never,
    after: after as never,
    ...(provenance !== undefined ? { provenance } : {}),
  });

const validProvenance: TrustedToolProvenance = {
  toolName: 'promtool',
  toolVersion: '3.2.1',
  tier: 0,
};

describe('Prometheus alert label retarget comparison', () => {
  it('detects a retargeted source label without emitting template bodies or literal values', () => {
    const before = inventory(
      rule('HighLatency', [
        label('owner', '{{ $labels.team }}', true, 10),
        label('note', 'internal-secret-value', false, 11),
      ]),
    );
    const after = inventory(
      rule('HighLatency', [
        label('owner', '{{ $labels.service_owner }}', true, 20),
        label('note', 'other-secret-value', false, 21),
      ]),
    );

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'retargeted-alert-label',
          file: 'alerts/web.yml',
          group: 'web',
          alert: 'HighLatency',
          label: 'owner',
          beforeSource: 'team',
          afterSource: 'service_owner',
          beforeLocation: { line: 10, column: 5 },
          afterLocation: { line: 20, column: 5 },
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('{{');
    expect(serialized).not.toContain('$labels.');
    expect(serialized).not.toContain('internal-secret-value');
    expect(serialized).not.toContain('other-secret-value');
  });

  it('ignores whitespace changes inside a simple $labels.name expansion', () => {
    const before = inventory(rule('HighLatency', [label('owner', '{{$labels.team}}', true)]));
    const after = inventory(
      rule('HighLatency', [label('owner', '{{  \t $labels.team \n }}', true)]),
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports several retargets in deterministic order', () => {
    const before = inventory(
      rule('B', [
        label('z_owner', '{{ $labels.old_z }}', true, 5),
        label('a_owner', '{{ $labels.old_a }}', true, 4),
      ]),
      rule('A', [label('team', '{{ $labels.svc }}', true, 2)]),
    );
    const after = inventory(
      rule('A', [label('team', '{{ $labels.dept }}', true, 2)]),
      rule('B', [
        label('a_owner', '{{ $labels.new_a }}', true, 4),
        label('z_owner', '{{ $labels.new_z }}', true, 5),
      ]),
    );

    const first = compare(before, after);
    const second = compare(inventory(...before.rules.slice().reverse()), after);

    expect(first).toEqual(second);
    expect(first.status).toBe('complete');
    expect(first.diagnostics).toMatchObject([
      {
        code: 'retargeted-alert-label',
        alert: 'A',
        label: 'team',
        beforeSource: 'svc',
        afterSource: 'dept',
      },
      {
        code: 'retargeted-alert-label',
        alert: 'B',
        label: 'a_owner',
        beforeSource: 'old_a',
        afterSource: 'new_a',
      },
      {
        code: 'retargeted-alert-label',
        alert: 'B',
        label: 'z_owner',
        beforeSource: 'old_z',
        afterSource: 'new_z',
      },
    ]);
  });

  it('separates alerts with the same name in different groups or files', () => {
    const before = inventory(
      rule('InstanceDown', [label('owner', '{{ $labels.team }}', true)], 'platform', 'a.yml'),
      rule('InstanceDown', [label('owner', '{{ $labels.team }}', true)], 'database', 'a.yml'),
      rule('InstanceDown', [label('owner', '{{ $labels.team }}', true)], 'platform', 'b.yml'),
    );
    const after = inventory(
      rule('InstanceDown', [label('owner', '{{ $labels.team }}', true)], 'platform', 'a.yml'),
      rule('InstanceDown', [label('owner', '{{ $labels.dba }}', true)], 'database', 'a.yml'),
      rule('InstanceDown', [label('owner', '{{ $labels.sre }}', true)], 'platform', 'b.yml'),
    );

    expect(compare(before, after).diagnostics).toMatchObject([
      {
        code: 'retargeted-alert-label',
        file: 'a.yml',
        group: 'database',
        alert: 'InstanceDown',
        beforeSource: 'team',
        afterSource: 'dba',
      },
      {
        code: 'retargeted-alert-label',
        file: 'b.yml',
        group: 'platform',
        alert: 'InstanceDown',
        beforeSource: 'team',
        afterSource: 'sre',
      },
    ]);
  });

  it('ignores added labels, removed labels, literal changes, and added or removed alerts', () => {
    const before = inventory(
      rule('Kept', [
        label('removed', '{{ $labels.old_team }}', true),
        label('literal_only', 'warning', false),
        label('becomes_dynamic', 'payments', false),
        label('becomes_literal', '{{ $labels.owner }}', true),
      ]),
      rule('RemovedAlert', [label('owner', '{{ $labels.team }}', true)]),
    );
    const after = inventory(
      rule('Kept', [
        label('added', '{{ $labels.new_team }}', true),
        label('literal_only', 'critical', false),
        label('becomes_dynamic', '{{ $labels.owner }}', true),
        label('becomes_literal', 'payments', false),
      ]),
      rule('AddedAlert', [label('owner', '{{ $labels.other }}', true)]),
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('marks mixed literal templates and complex expansions inconclusive without leaking templates', () => {
    const before = inventory(
      rule('Mixed', [label('owner', '{{ $labels.team }}', true, 10)]),
      rule('Pipeline', [label('owner', '{{ $labels.team | toLower }}', true, 20)]),
      rule('SurroundingSpace', [label('owner', ' {{ $labels.team }} ', true, 30)]),
    );
    const after = inventory(
      rule('Mixed', [label('owner', 'team-{{ $labels.owner }}', true, 12)]),
      rule('Pipeline', [label('owner', '{{ $labels.owner }}', true, 22)]),
      rule('SurroundingSpace', [label('owner', '{{ $labels.owner }}', true, 32)]),
    );

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-label-template',
        file: 'alerts/web.yml',
        group: 'web',
        alert: 'Mixed',
        label: 'owner',
        location: { line: 12, column: 5 },
        side: 'after',
      },
      {
        code: 'unsupported-label-template',
        file: 'alerts/web.yml',
        group: 'web',
        alert: 'Pipeline',
        label: 'owner',
        location: { line: 20, column: 5 },
        side: 'before',
      },
      {
        code: 'unsupported-label-template',
        file: 'alerts/web.yml',
        group: 'web',
        alert: 'SurroundingSpace',
        label: 'owner',
        location: { line: 30, column: 5 },
        side: 'before',
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('team-');
    expect(serialized).not.toContain('toLower');
    expect(serialized).not.toContain('{{');
  });

  it('reports duplicate rules as conflicting-rules and incomplete rulesets as incomplete-extraction', () => {
    const duplicate = inventory(
      rule('Latency', [label('owner', '{{ $labels.a }}', true)]),
      rule('Latency', [label('owner', '{{ $labels.b }}', true)]),
    );
    const duplicateResult = compare(
      duplicate,
      inventory(
        rule('Latency', [label('owner', '{{ $labels.c }}', true)], 'web', 'alerts/web.yml', false),
      ),
    );
    expect(duplicateResult).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'conflicting-rules',
          file: 'alerts/web.yml',
          group: 'web',
          alert: 'Latency',
        },
      ],
    });

    const incompleteInventory = compare(
      { complete: false, rules: [rule('Latency', [label('owner', '{{ $labels.a }}', true)])] },
      inventory(rule('Latency', [label('owner', '{{ $labels.b }}', true)])),
    );
    expect(incompleteInventory).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-extraction' }],
    });

    const incompleteRule = compare(
      inventory(
        rule('Latency', [label('owner', '{{ $labels.a }}', true)], 'web', 'alerts/web.yml', false),
      ),
      inventory(rule('Latency', [label('owner', '{{ $labels.b }}', true)])),
    );
    expect(incompleteRule).toEqual({
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'incomplete-extraction',
          file: 'alerts/web.yml',
          group: 'web',
          alert: 'Latency',
        },
      ],
    });
  });

  it('assigns static_tool only when valid provenance is supplied and rejects invalid provenance', () => {
    const before = inventory(rule('HighLatency', [label('owner', '{{ $labels.a }}', true)]));
    const after = inventory(rule('HighLatency', [label('owner', '{{ $labels.b }}', true)]));

    const withoutProvenance = compare(before, after);
    expect('evidenceLevel' in withoutProvenance).toBe(false);

    const withProvenance = compare(before, after, validProvenance);
    expect(withProvenance.evidenceLevel).toBe('static_tool');

    expect(() => compare(before, after, { toolName: '  ', toolVersion: '1.0.0', tier: 0 })).toThrow(
      NormalizationError,
    );
    expect(() =>
      compare(before, after, { toolName: 'promtool', toolVersion: '1.0.0', tier: 9 as 0 }),
    ).toThrow(NormalizationError);
  });

  it('rejects malformed or oversized inputs', () => {
    expect(() =>
      compare(inventory(rule('A', [label('owner', 'x'), label('owner', 'y')])), inventory()),
    ).toThrow('duplicate alert label');

    expect(() =>
      compare(
        { complete: true, rules: Array.from({ length: 2001 }, (_, i) => rule(`Alert${i}`, [])) },
        inventory(),
      ),
    ).toThrow('invalid or oversized input');

    expect(() => compare(inventory(rule('A', [], 'web', '../secret.yml')), inventory())).toThrow(
      'invalid alert rule',
    );

    expect(() =>
      compare(
        inventory(
          rule('A', [
            { ...label('owner', '{{ $labels.a }}', true), location: { line: 0, column: 1 } },
          ]),
        ),
        inventory(),
      ),
    ).toThrow('invalid alert label');
  });
});
