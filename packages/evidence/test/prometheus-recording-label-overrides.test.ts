import { describe, expect, it } from 'vitest';
import {
  comparePrometheusRecordingRuleLabelOverrides,
  type PrometheusRecordingRuleInventory,
  type PrometheusRecordingRuleInventoryEntry,
} from '../src/prometheus-recording-label-overrides.js';

const rule = (
  overrides: Partial<PrometheusRecordingRuleInventoryEntry> = {},
): PrometheusRecordingRuleInventoryEntry => ({
  file: 'rules/api.yml',
  group: 'api',
  record: 'requests:rate5m',
  line: 12,
  labels: {},
  expressionLabels: { status: 'complete', labels: ['job', 'instance'] },
  ...overrides,
});

const inventory = (
  rules: readonly PrometheusRecordingRuleInventoryEntry[],
): PrometheusRecordingRuleInventory => ({
  status: 'complete',
  rules,
});

const compare = (
  before: readonly PrometheusRecordingRuleInventoryEntry[],
  after: readonly PrometheusRecordingRuleInventoryEntry[],
) =>
  comparePrometheusRecordingRuleLabelOverrides({
    before: inventory(before),
    after: inventory(after),
  });

describe('Prometheus recording rule label overrides', () => {
  it('distinguishes a newly added constant label from a constant overriding an emitted label', () => {
    const result = compare(
      [rule()],
      [rule({ labels: { region: 'secret-region', job: 'secret-job' } })],
    );
    expect(result).toMatchObject({ status: 'compared', evidenceCeiling: 'static_tool' });
    expect(result.diagnostics).toEqual([
      {
        code: 'overridden-expression-label',
        file: 'rules/api.yml',
        group: 'api',
        record: 'requests:rate5m',
        key: 'job',
        line: 12,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'added-constant-label',
        file: 'rules/api.yml',
        group: 'api',
        record: 'requests:rate5m',
        key: 'region',
        line: 12,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('reports changes to an existing constant override and does not report label reordering', () => {
    const before = rule({
      labels: { job: 'base-value', zone: 'fixed' },
      expressionLabels: { status: 'complete', labels: ['job', 'instance'] },
    });
    const same = rule({
      labels: { zone: 'fixed', job: 'base-value' },
      expressionLabels: { status: 'complete', labels: ['instance', 'job'] },
    });
    expect(compare([before], [same]).diagnostics).toEqual([]);
    const changed = rule({
      labels: { job: 'head-value', zone: 'fixed' },
      expressionLabels: { status: 'complete', labels: ['job', 'instance'] },
    });
    expect(compare([before], [changed]).diagnostics).toEqual([
      {
        code: 'changed-constant-override',
        file: 'rules/api.yml',
        group: 'api',
        record: 'requests:rate5m',
        key: 'job',
        line: 12,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('classifies a newly emitted label as an override when the expression starts emitting it', () => {
    const before = rule();
    const after = rule({
      labels: { zone: 'fixed' },
      expressionLabels: { status: 'complete', labels: ['job', 'instance', 'zone'] },
    });
    expect(compare([before], [after]).diagnostics).toEqual([
      {
        code: 'overridden-expression-label',
        file: 'rules/api.yml',
        group: 'api',
        record: 'requests:rate5m',
        key: 'zone',
        line: 12,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('tracks identities by normalized file, group and record, including shared record names', () => {
    const before = [rule({ group: 'api' }), rule({ group: 'worker' })];
    const after = [
      rule({ group: 'api', labels: { job: 'a' } }),
      rule({ group: 'worker', labels: { region: 'b' } }),
    ];
    expect(compare(before, after).diagnostics.map(({ group, key }) => [group, key])).toEqual([
      ['api', 'job'],
      ['worker', 'region'],
    ]);
  });

  it('reports removal of a prior override and ignores newly emitted labels with no explicit constant', () => {
    const before = rule({ labels: { job: 'fixed' } });
    const after = rule({
      expressionLabels: { status: 'complete', labels: ['job', 'instance', 'zone'] },
    });
    expect(compare([before], [after]).diagnostics).toEqual([
      {
        code: 'removed-constant-override',
        file: 'rules/api.yml',
        group: 'api',
        record: 'requests:rate5m',
        key: 'job',
        line: 12,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('makes retained identities inconclusive when either expression inventory is missing or dynamic', () => {
    const complete = rule({ labels: { job: 'fixed' } });
    for (const expressionLabels of [{ status: 'omitted' }, { status: 'dynamic' }] as const) {
      expect(compare([complete], [rule({ ...complete, expressionLabels })])).toMatchObject({
        status: 'inconclusive',
        diagnostics: [],
      });
    }
  });

  it('rejects ambiguous identities, malformed names and oversized inventories', () => {
    const duplicate = rule();
    expect(() => compare([duplicate, duplicate], [duplicate])).toThrow('invalid normalized input');
    expect(() => compare([rule({ file: '../rules.yml' })], [])).toThrow('invalid normalized input');
    expect(() => compare([rule({ labels: { 'bad-key': 'x' } })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare([rule({ expressionLabels: { status: 'complete', labels: ['job', 'job'] } })], []),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        Array.from({ length: 10_001 }, (_, line) => rule({ line: line + 1 })),
        [],
      ),
    ).toThrow('invalid normalized input');
  });

  it('sorts diagnostics independently of inventory and label order', () => {
    const a = rule({ group: 'a', labels: { z: '1', b: '2' } });
    const b = rule({ group: 'b', labels: { x: '3' } });
    expect(compare([a, b], [b, a]).diagnostics).toEqual(compare([b, a], [a, b]).diagnostics);
  });
});
