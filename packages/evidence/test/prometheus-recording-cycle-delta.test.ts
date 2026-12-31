import { describe, expect, it } from 'vitest';
import {
  comparePrometheusRecordingCycleDelta as compare,
  type RecordingOutput,
  type RecordingRead,
} from '../src/prometheus-recording-cycle-delta.js';

function output(ruleId: string, ruleIndex: number): RecordingOutput {
  return {
    ruleset: 'service',
    group: 'rates',
    ruleId,
    metric: `job:${ruleId}:rate5m`,
    file: 'rules/rates.yml',
    groupIndex: 0,
    ruleIndex,
    line: 4 + 3 * ruleIndex,
  };
}

const a = output('a', 0);
const b = output('b', 1);
const c = { ...output('c', 0), group: 'totals', file: 'rules/totals.yml', groupIndex: 1 };
const read = ({ ruleset, group, ruleId, metric }: RecordingOutput): RecordingRead => ({
  kind: 'recording',
  metric,
  producer: { ruleset, group, ruleId },
});
const raw = { kind: 'raw', metric: 'requests_total' } as const;
const rule = (record: RecordingOutput, ...reads: RecordingRead[]) => ({
  ...record,
  relations: { status: 'complete' as const, reads },
});
const inventory = (...rules: ReturnType<typeof rule>[]) => ({ status: 'complete' as const, rules });

describe('Prometheus recording cycle delta', () => {
  it('locates a closed directed witness across groups and excludes downstream readers', () => {
    const base = inventory(rule(a, read(c)), rule(c, raw), rule(b, read(a)));
    const head = inventory(rule(b, read(a)), rule(c, read(a)), rule(a, read(c)));
    expect(compare({ base, head })).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      cycles: [{ status: 'new', members: [a, c], witness: [a, c, a] }],
      unassessed: [],
    });
    expect(compare({ base: head, head: base }).cycles).toEqual([]);
  });

  it('retains a cycle through rule reordering, relocation and a new internal edge', () => {
    const base = inventory(rule(a, read(b)), rule(b, read(c)), rule(c, read(a)));
    const moved = { ...a, file: 'rules/moved.yml', ruleIndex: 2, line: 44 };
    const reordered = inventory(rule(c, read(moved)), rule(b, read(c)), rule(moved, read(b)));
    expect(compare({ base, head: reordered }).cycles).toEqual([
      { status: 'existing', members: [moved, b, c], witness: [moved, b, c, moved] },
    ]);
    const head = inventory(rule(a, read(c), read(b)), rule(b, read(c)), rule(c, read(a)));
    expect(compare({ base, head }).cycles).toEqual([
      { status: 'existing', members: [a, b, c], witness: [a, b, c, a] },
    ]);
  });

  it('ends a chain at a raw metric and distinguishes new and retained self-reads', () => {
    const base = inventory(rule(a, read(b)), rule(b, raw));
    expect(compare({ base: inventory(), head: base }).cycles).toEqual([]);
    const head = inventory(rule(a, read(b)), rule(b, read(b), raw));
    expect(compare({ base, head }).cycles).toEqual([
      { status: 'new', members: [b], witness: [b, b] },
    ]);
    expect(compare({ base: head, head }).cycles[0]?.status).toBe('existing');
  });

  it('witnesses expansion beyond a prior cycle in stable order without modifying inputs', () => {
    const base = inventory(rule(a, read(b)), rule(b, read(a)), rule(c));
    const head = inventory(rule(a, read(b), read(c), read(c)), rule(c, read(a)), rule(b, read(a)));
    const before = structuredClone(head);
    const result = compare({ base, head });
    expect(result.cycles).toEqual([{ status: 'new', members: [a, b, c], witness: [a, c, a] }]);
    expect(head).toEqual(before);
    const reversed = inventory(rule(b, read(a)), rule(c, read(a)), rule(a, read(c), read(b)));
    expect(compare({ base, head: reversed })).toEqual(result);
  });

  it('keeps identical names in other rulesets separate', () => {
    const other = { ...a, ruleset: 'other' };
    const head = inventory(rule(a, read(a)), rule(other, read(other)));
    expect(compare({ base: inventory(rule(other, read(other))), head }).cycles).toEqual([
      { status: 'existing', members: [other], witness: [other, other] },
      { status: 'new', members: [a], witness: [a, a] },
    ]);
  });

  it('never guesses a producer or accepts one of several producers as a confirmed read', () => {
    const sibling = { ...c, metric: a.metric };
    const unresolved = { kind: 'unresolved', metric: b.metric } as const;
    const d = output('d', 3);
    const head = inventory(
      rule(sibling),
      rule(b, unresolved, read(a)),
      rule(a, read(b)),
      rule(d, read(d)),
    );
    const result = compare({ base: inventory(), head });
    expect(result.status).toBe('partial');
    expect(result.cycles).toEqual([{ status: 'new', members: [d], witness: [d, d] }]);
    expect(result.unassessed).toEqual([
      { snapshot: 'head', reader: b, metric: a.metric, reason: 'multiple-producers' },
      { snapshot: 'head', reader: b, metric: b.metric, reason: 'unresolved' },
    ]);
    const reversed = inventory(
      rule(d, read(d)),
      rule(a, read(b)),
      rule(b, read(a), unresolved),
      rule(sibling),
    );
    expect(compare({ base: inventory(), head: reversed })).toEqual(result);
  });

  it('does not call improved base resolution a new cycle or obscure an independent change', () => {
    const base = inventory(
      rule(a, { kind: 'unresolved', metric: b.metric }),
      rule(b, read(a)),
      rule(c),
    );
    const head = inventory(rule(a, read(b)), rule(b, read(a)), rule(c, read(c)));
    const result = compare({ base, head });
    expect(result.unassessed).toEqual([
      { snapshot: 'base', reader: a, metric: b.metric, reason: 'unresolved' },
    ]);
    expect(result.cycles).toEqual([
      { status: 'uncertain', members: [a, b], witness: [a, b, a] },
      { status: 'new', members: [c], witness: [c, c] },
    ]);
  });

  it('keeps multiple prior producers out of confirmed edges and reports missing names', () => {
    const sibling = { ...c, metric: a.metric };
    const missing = { kind: 'unresolved', metric: 'absent' } as const;
    const base = inventory(rule(a, read(a)), rule(sibling));
    const head = inventory(rule(a, read(a), missing, missing));
    const result = compare({ base, head });
    expect(result.cycles).toEqual([{ status: 'uncertain', members: [a], witness: [a, a] }]);
    expect(result.unassessed).toEqual([
      { snapshot: 'base', reader: a, metric: a.metric, reason: 'multiple-producers' },
      { snapshot: 'head', reader: a, metric: 'absent', reason: 'unresolved' },
    ]);
  });

  it('tracks output names independently of stable IDs and returns coordinates only', () => {
    const renamed = { ...a, metric: 'new_metric' };
    const withExpression = { ...rule(renamed, read(renamed)), expression: 'private text' };
    const head = inventory(withExpression);
    const result = compare({ base: inventory(rule(a, read(a))), head });
    expect(result.cycles).toEqual([
      { status: 'new', members: [renamed], witness: [renamed, renamed] },
    ]);
  });

  it('requires complete inventories on both sides and complete reads even for leaves', () => {
    const partial = {
      status: 'complete',
      rules: [{ ...a, relations: { status: 'incomplete' } }],
    } as const;
    const complete = inventory(rule(a, read(a)));
    for (const [base, head, unavailable] of [
      [partial, complete, ['base']],
      [complete, partial, ['head']],
      [{ status: 'omitted' }, { status: 'parse_failed' }, ['base', 'head']],
    ] as const) {
      expect(compare({ base, head })).toMatchObject({
        status: 'incomplete',
        unavailable,
        evidenceCeiling: 'static_tool',
        cycles: [],
        unassessed: [],
      });
    }
  });

  it('rejects missing, dangling, cross-scope and mismatched identities without echoing input', () => {
    const other = { ...a, ruleset: 'other' };
    for (const relation of [
      { kind: 'recording', metric: a.metric },
      { kind: 'recording', metric: a.metric, producer: { group: a.group, ruleId: a.ruleId } },
      read(other),
      read(b),
      read({ ...a, group: 'absent' }),
      { ...read(a), metric: 'different' },
      { ...read(a), kind: 'raw' },
      { kind: 'unresolved', metric: 'invalid metric' },
      { kind: 'unknown', metric: a.metric },
      null,
    ]) {
      const head = inventory(rule(a, relation as RecordingRead), rule(other));
      expect(() => compare({ base: inventory(), head })).toThrow(/^invalid normalized input$/);
    }
  });

  it('accepts a long chain at the rule limit and bounds candidate expansion separately', () => {
    const outputs = Array.from({ length: 1000 }, (_, i) => output('m' + i, i));
    const head = inventory(
      ...outputs.map((item, i) => rule(item, read(outputs[(i + 1) % outputs.length]!))),
    );
    expect(compare({ base: inventory(), head }).cycles[0]?.witness).toHaveLength(1001);
    const ambiguous = outputs.slice(0, 101).map((item) => ({ ...item, metric: 'shared' }));
    const base = inventory(...ambiguous.map((item) => rule(item, read(item))));
    expect(() => compare({ base, head: inventory() })).toThrow(/^invalid normalized input$/);
  });

  it('bounds the whole snapshot and rejects malformed or duplicate records', () => {
    for (const rules of [
      [a],
      [{ ...rule(a), relations: { status: 'complete' } }],
      [rule(a), rule({ ...a, line: 12 })],
      [rule({ ...a, file: '../elsewhere.yml' })],
      [rule({ ...a, group: 'g'.repeat(513) })],
      [rule({ ...a, line: 0 })],
      [rule({ ...a, groupIndex: -1 })],
      [rule({ ...a, ruleIndex: 0.5 })],
      new Array(1),
      Array.from({ length: 1001 }, (_, i) => rule(output('m' + i, i))),
      [
        rule(a, ...Array<RecordingRead>(5001).fill(raw)),
        rule(b, ...Array<RecordingRead>(5000).fill(raw)),
      ],
    ]) {
      expect(() =>
        compare({ base: inventory(), head: { status: 'complete', rules } as never }),
      ).toThrow(/^invalid normalized input$/);
    }
  });
});
