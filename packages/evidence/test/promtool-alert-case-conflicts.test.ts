import { describe, expect, it } from 'vitest';
import {
  findPromtoolAlertCaseConflicts,
  type PromtoolAlertCase,
} from '../src/promtool-alert-case-conflicts.js';

const scope = {
  ruleInventoryId: 'snapshot-a',
  ruleFile: 'rules/api.yml',
  testFile: 'tests/api.yml',
  scenarioId: 'slow-requests',
  evaluationTimeMs: 0,
  group: 'api',
  alert: 'HighLatency',
};
const absent = { ...scope, location: { line: 4, column: 2 }, expectation: 'no_alert' } as const;
const firing = (
  line: number,
  finalLabels: Record<string, string> = {},
  expectedAnnotations: Record<string, string> = {},
) => ({
  ...scope,
  location: { line },
  expectation: 'firing' as const,
  finalLabels,
  expectedAnnotations,
});
const find = (...cases: PromtoolAlertCase[]) => findPromtoolAlertCaseConflicts({ cases });

describe('promtool alert case conflicts', () => {
  it('reports explicit absence against any firing instance once with both source locations', () => {
    const first = firing(8, { zone: 'east' });
    const later = firing(12, { zone: 'west' });
    const result = find(later, absent, first, absent, first);
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      omittedCount: 0,
      unresolvedGroupCount: 0,
      truncated: false,
      conflicts: [
        { ...scope, kind: 'no_alert_vs_firing', noAlert: absent.location, firing: first.location },
      ],
    });
    expect(find(first, absent, later)).toEqual(result);
  });

  it('distinguishes an omitted expectation from explicit absence and empty firing labels', () => {
    const omitted = { ...scope, location: { line: 1 } };
    expect(find(omitted, firing(2))).toMatchObject({ conflicts: [], omittedCount: 1 });
    expect(find(omitted, absent, absent).conflicts).toEqual([]);
    expect(find(absent, firing(2)).conflicts).toHaveLength(1);
    expect(find().conflicts).toEqual([]);
  });

  it('compares only shared annotation keys for exactly equal final labels in any order', () => {
    const labels = { zone: 'east', team: 'api' };
    const reordered = { team: 'api', zone: 'east' };
    const a = firing(7, labels, { summary: '', owner: 'api' });
    const b = firing(8, reordered, { owner: 'api', summary: '' });
    const other = [
      firing(9, { zone: 'west', team: 'api' }, { summary: 'west' }),
      firing(10, { zone: 'east' }, { summary: 'partial' }),
      firing(11, labels, { detail: 'extra' }),
      { ...scope, location: { line: 12 }, expectation: 'firing' as const, finalLabels: labels },
    ];
    expect(find(a, a, b, ...other).conflicts).toEqual([]);
    const c = firing(13, reordered, { summary: 'different', owner: 'api' });
    const result = find(c, b, ...other, a, c);
    expect(result.conflicts).toEqual([
      {
        ...scope,
        kind: 'annotation_mismatch',
        finalLabels: labels,
        annotation: 'summary',
        locations: [a.location, c.location],
      },
    ]);
    expect(JSON.stringify(result)).toEqual(JSON.stringify(find(a, c, b, ...other)));
  });

  it('keeps both conflict kinds and orders keys and witnesses deterministically', () => {
    const a = firing(8, {}, { z: 'one', a: 'one' });
    const b = { ...firing(8, {}, { a: 'two', z: 'two' }), location: { line: 8, column: 3 } };
    const c = firing(10, {}, { z: 'three' });
    const cases = [c, b, absent, a];
    const result = find(...cases);
    expect(result.conflicts).toMatchObject([
      { kind: 'no_alert_vs_firing', firing: a.location },
      { annotation: 'a', locations: [a.location, b.location] },
      { annotation: 'z', locations: [a.location, b.location] },
    ]);
    expect(find(...cases.reverse())).toEqual(result);
  });

  it('preserves own prototype-like keys and label values containing separators', () => {
    const labels = { ['__proto__']: 'x', instance: 'a,b=c' };
    const a = firing(3, labels, { ['__proto__']: 'one' });
    const b = firing(4, { instance: 'a,b=c' }, { ['__proto__']: 'two' });
    const c = firing(5, { ['__proto__']: 'x', instance: 'a', b: 'c' }, b.expectedAnnotations);
    expect(find(a, b, c).conflicts).toEqual([]);
    const result = find(a, firing(6, labels, b.expectedAnnotations));
    expect(result.conflicts).toEqual([
      {
        ...scope,
        kind: 'annotation_mismatch',
        finalLabels: labels,
        annotation: '__proto__',
        locations: [{ line: 3 }, { line: 6 }],
      },
    ]);
  });

  it.each([
    { ruleInventoryId: 'snapshot-b' },
    { ruleFile: 'other/api.yml' },
    { testFile: 'other/api.yml' },
    { scenarioId: 'fast-requests' },
    { evaluationTimeMs: 60_000 },
    { group: 'worker' },
    { alert: 'LowLatency' },
  ])('isolates both comparisons across %o', (change) => {
    const a = firing(7, {}, { summary: 'one' });
    const b = { ...firing(9, {}, { summary: 'two' }), ...change };
    expect(find(absent, b).conflicts).toEqual([]);
    expect(find(a, b).conflicts).toEqual([]);
  });

  it('keeps independent conflicts in the same batch without changing caller data', () => {
    const cases = ['west', 'east'].flatMap((zone) =>
      ['slow', 'fast'].flatMap((scenarioId) =>
        ['one', 'two'].map((summary, i) => ({
          ...firing(8 - i, { zone }, { summary }),
          scenarioId,
        })),
      ),
    );
    const original = structuredClone(cases);
    const result = findPromtoolAlertCaseConflicts({ cases });
    expect(cases).toEqual(original);
    expect(
      result.conflicts.map((conflict) => [
        conflict.scenarioId,
        conflict.kind === 'annotation_mismatch' && conflict.finalLabels.zone,
      ]),
    ).toEqual([
      ['fast', 'east'],
      ['fast', 'west'],
      ['slow', 'east'],
      ['slow', 'west'],
    ]);
    cases[0]!.location.line = 99;
    cases[0]!.finalLabels.zone = 'changed';
    expect(result).toEqual(find(...original));
  });

  it('never joins unresolved groups with one another or with known groups', () => {
    const { group: _group, ...unknown } = absent;
    const { group: _other, ...instance } = firing(2);
    expect(find(unknown, instance, firing(3))).toMatchObject({
      unresolvedGroupCount: 2,
      conflicts: [],
    });
    expect(find(unknown, absent, firing(3)).conflicts).toHaveLength(1);
  });

  it('bounds diagnostics after deterministic ordering and still validates every input', () => {
    const cases = Array.from({ length: 1001 }, (_, i) => {
      const scenarioId = String(i).padStart(4, '0');
      return [
        { ...absent, scenarioId },
        { ...firing(6), scenarioId },
      ];
    }).flat();
    const result = find(...cases);
    expect(result.truncated).toBe(true);
    expect(result.conflicts).toHaveLength(1000);
    expect(result.conflicts.at(-1)?.scenarioId).toBe('0999');
    expect(find(...cases.reverse())).toEqual(result);
    expect(() => find(...cases, { ...absent, ruleFile: '../bad' })).toThrow();
  });

  it('limits aggregate fields and text even for duplicate instances', () => {
    const fields = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['k' + i, 'v']));
    const item = firing(1, fields, fields);
    expect(find(...Array(500).fill(item)).conflicts).toEqual([]);
    expect(() => find(...Array(501).fill(item))).toThrow();
    const long = firing(2, {}, { detail: 'x'.repeat(1024) });
    expect(() => find(...Array(8000).fill(long))).toThrow();
  });

  it('rejects malformed, unsafe and oversized observations with a generic error', () => {
    const tooMany = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ['k' + i, 'v']));
    for (const invalid of [
      null,
      { ...absent, ruleInventoryId: '' },
      { ...absent, scenarioId: 'a'.repeat(1025) },
      { ...absent, group: ' ' },
      { ...absent, alert: 'bad\nname' },
      { ...absent, ruleFile: '/rules/api.yml' },
      { ...absent, testFile: '../api.yml' },
      { ...absent, location: { line: 0 } },
      { ...absent, location: { line: 1, column: -1 } },
      { ...absent, evaluationTimeMs: -1 },
      { ...absent, evaluationTimeMs: 1.5 },
      { ...absent, evaluationTimeMs: Number.MAX_SAFE_INTEGER + 1 },
      { ...absent, expectation: 'failed' },
      { ...absent, finalLabels: {} },
      { ...absent, expectedAnnotations: {} },
      { ...absent, expectation: 'firing' },
      { ...firing(2), finalLabels: [] },
      { ...firing(2), expectedAnnotations: { detail: 1 } },
      firing(2, tooMany),
      firing(2, {}, tooMany),
      firing(2, { zone: 'x'.repeat(1025) }),
    ]) {
      expect(() => find(absent, firing(1), invalid as PromtoolAlertCase)).toThrow(
        /^invalid promtool alert case input$/,
      );
    }
    expect(() => findPromtoolAlertCaseConflicts({ cases: Array(20_001).fill(absent) })).toThrow();
  });
});
