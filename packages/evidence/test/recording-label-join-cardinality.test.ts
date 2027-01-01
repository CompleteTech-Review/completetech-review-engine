import { describe, expect, it } from 'vitest';
import {
  compareRecordingLabelJoinCardinality,
  type JoinMatch,
  type JoinOperand,
  type JoinRule,
  type JoinSeries,
} from '../src/recording-label-join-cardinality.js';

const source = (line: number) => ({ file: 'rules/ratios.yml', line });
const series = (id: string, instance = id, service = 'private-value'): JoinSeries => ({
  id,
  labels: { service, instance },
});
const operand = (line: number, ...series: JoinSeries[]): JoinOperand => ({
  comparable: true,
  source: source(line),
  inventory: { status: 'complete', series },
});
const match = (changes: Partial<JoinMatch> = {}): JoinMatch => ({
  id: 'ratio',
  operator: '/',
  mode: 'one_to_one',
  modifier: { kind: 'on', labels: ['service', 'instance'] },
  source: source(2),
  left: operand(3, series('b'), series('a')),
  right: operand(4, series('y', 'a'), series('x', 'b')),
  ...changes,
});
const collapsed = (changes: Partial<JoinMatch> = {}) =>
  match({ modifier: { kind: 'on', labels: ['service'] }, ...changes });
const rule = (matches: JoinMatch[], changes: Partial<JoinRule> = {}): JoinRule => ({
  ruleset: 'main',
  group: 'api',
  kind: 'recording',
  name: 'service:ratio',
  source: source(1),
  matches,
  ...changes,
});
const complete = (...rules: JoinRule[]) => ({ status: 'complete' as const, rules });
const compare = (before: JoinMatch, after: JoinMatch) =>
  compareRecordingLabelJoinCardinality({
    base: complete(rule([before])),
    head: complete(rule([after])),
  });

describe('offline recording label join cardinality', () => {
  it('witnesses both unique sides after dropping a distinguishing label from on()', () => {
    const result = compareRecordingLabelJoinCardinality({
      base: complete(rule([match()])),
      head: complete(rule([collapsed()], { source: source(10) })),
    });
    const common = {
      ruleset: 'main',
      group: 'api',
      kind: 'recording',
      name: 'service:ratio',
      matchId: 'ratio',
      operator: '/',
      mode: 'one_to_one',
      matchingLabels: ['service'],
      ruleSource: source(10),
      matchSource: source(2),
      evidenceLevel: 'static_tool',
    };
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [
        {
          ...common,
          side: 'left',
          source: source(3),
          seriesIds: ['a', 'b'],
          oppositeSeriesId: 'x',
        },
        {
          ...common,
          side: 'right',
          source: source(4),
          seriesIds: ['x', 'y'],
          oppositeSeriesId: 'a',
        },
      ],
      unassessed: [],
      diagnosticsTruncated: false,
      unassessedTruncated: false,
    });
    expect(JSON.stringify(result)).not.toContain('private-value');
  });

  it.each([
    ['group_left', 'right', 'left'],
    ['group_right', 'left', 'right'],
  ] as const)('requires only the %s single side to be unique', (mode, unique, many) => {
    const after = collapsed({ mode, operator: '>=' });
    expect(compare(match(), after).diagnostics).toMatchObject([{ side: unique }]);
    expect(compare(match(), { ...after, [unique]: operand(7, series('one')) }).diagnostics).toEqual(
      [],
    );
    expect(compare(after, collapsed()).diagnostics).toMatchObject([{ side: many }]);
  });

  it('requires an opposite key and notices when one arrives for an existing duplicate', () => {
    const disjoint = collapsed({ right: operand(4, series('c', 'a', 'other')) });
    expect(compare(match(), disjoint).diagnostics).toEqual([]);
    expect(
      compare(disjoint, collapsed({ right: operand(4, series('c')) })).diagnostics,
    ).toMatchObject([{ side: 'left', oppositeSeriesId: 'c' }]);
    expect(compare(match(), collapsed({ right: operand(4) })).diagnostics).toEqual([]);
  });

  it('handles missing and empty labels alike when an operand loses a discriminator', () => {
    const after = match({
      left: operand(3, { id: 'b', labels: { service: 's' } }, series('a', '', 's')),
      right: operand(4, series('c', '', 's')),
    });
    expect(compare(match(), after).diagnostics).toMatchObject([{ seriesIds: ['a', 'b'] }]);
    expect(
      compare(match(), match({ modifier: { kind: 'on', labels: [] } })).diagnostics,
    ).toHaveLength(2);
  });

  it('keeps tuple boundaries and ignores inherited object properties', () => {
    const after = match({
      left: operand(3, series('a', 'a,b', 'c'), series('b', 'a', 'b,c')),
      right: operand(4, series('x', 'a', 'b,c')),
    });
    expect(compare(match(), after).diagnostics).toEqual([]);
    expect(
      compare(
        match(),
        match({
          modifier: { kind: 'on', labels: ['constructor'] },
          right: operand(4, { id: 'z', labels: { constructor: '' } }),
        }),
      ).diagnostics,
    ).toMatchObject([{ side: 'left' }]);
  });

  it('collapses repeated observations of one ID but rejects conflicting data for that ID', () => {
    const left = operand(3, series('a'), {
      id: 'a',
      labels: { instance: 'a', service: 'private-value' },
    });
    expect(
      compare(match(), collapsed({ left, right: operand(4, series('x')) })).diagnostics,
    ).toEqual([]);
    const conflict = collapsed({ left: operand(3, series('a'), series('a', 'changed')) });
    expect(() => compare(conflict, match())).toThrow(/^invalid normalized input$/);
  });

  it('suppresses old pairs, but supplies a genuinely new pair if a group grows', () => {
    const before = collapsed();
    expect(compare(before, collapsed({ source: source(8) })).diagnostics).toEqual([]);
    expect(
      compare(before, collapsed({ left: operand(3, series('a'), series('b'), series('c')) }))
        .diagnostics,
    ).toMatchObject([{ side: 'left', seriesIds: ['a', 'c'] }]);
    expect(compare(before, match()).diagnostics).toEqual([]);
  });

  it('compares only retained expressions under the same full logical identity', () => {
    const base = complete(rule([match()]));
    const head = complete(
      rule([collapsed()], { group: 'other' }),
      rule([collapsed()], { ruleset: 'other' }),
      rule([collapsed()], { kind: 'alert' }),
      rule([collapsed()], { name: 'other' }),
      rule([collapsed({ id: 'new' })]),
    );
    expect(compareRecordingLabelJoinCardinality({ base, head })).toMatchObject({
      status: 'compared',
      diagnostics: [],
      unassessed: [],
    });
  });

  it.each(['and', 'or', 'unless', 'unknown'])('leaves operator %s unassessed', (operator) => {
    expect(compare(match(), collapsed({ operator }))).toMatchObject({
      status: 'partial',
      diagnostics: [],
      unassessed: [{ reason: 'unsupported_operator', snapshot: 'head', source: source(2) }],
    });
  });

  it.each([
    [{ mode: 'unsupported' }, 'unsupported_mode'],
    [{ modifier: { kind: 'implicit' } }, 'implicit_matching'],
    [{ modifier: { kind: 'ignoring' } }, 'unsupported_modifier'],
    [{ modifier: { kind: 'on', labels: [], dynamicLabels: true } }, 'dynamic_labels'],
    [{ left: { ...operand(3), comparable: false } }, 'non_comparable_operands'],
    [{ right: { ...operand(4), inventory: { status: 'dynamic' } } }, 'dynamic_labels'],
  ] as const)('does not infer a clean base from %o', (changes, reason) => {
    expect(compare(match(changes), collapsed())).toMatchObject({
      status: 'partial',
      diagnostics: [],
      unassessed: [{ reason, snapshot: 'base' }],
    });
  });

  it('preserves assessable siblings and locates incomplete operands in either snapshot', () => {
    const incomplete = { status: 'incomplete' } as const;
    const result = compareRecordingLabelJoinCardinality({
      base: complete(
        rule([match(), match({ id: 'unknown', left: { ...operand(6), inventory: incomplete } })]),
      ),
      head: complete(
        rule([
          collapsed({ id: 'unknown', right: { ...operand(8), inventory: incomplete } }),
          collapsed(),
        ]),
      ),
    });
    expect(result).toMatchObject({
      status: 'partial',
      diagnostics: [{ matchId: 'ratio' }, { matchId: 'ratio' }],
      unassessed: [
        {
          matchId: 'unknown',
          snapshot: 'base',
          side: 'left',
          source: source(6),
          reason: 'incomplete_series',
        },
        {
          matchId: 'unknown',
          snapshot: 'head',
          side: 'right',
          source: source(8),
          reason: 'incomplete_series',
        },
      ],
    });
  });

  it('declines comparison when whole inventories are unavailable', () => {
    expect(
      compareRecordingLabelJoinCardinality({
        base: { status: 'omitted' },
        head: { status: 'parse_failed' },
      }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['base', 'head'],
      diagnostics: [],
      unassessed: [],
    });
    expect(
      compareRecordingLabelJoinCardinality({ base: complete(), head: { status: 'incomplete' } }),
    ).toMatchObject({ status: 'incomplete', unavailable: ['head'] });
  });

  it('bounds witnesses deterministically across permutations without enumerating pairs', () => {
    const ids = Array.from({ length: 1001 }, (_, i) => String(i).padStart(4, '0'));
    const run = (order: string[]) =>
      compare(
        match(),
        collapsed({
          left: operand(
            3,
            ...order.flatMap((key) => [series('b' + key, 'b', key), series('a' + key, 'a', key)]),
          ),
          right: operand(4, ...order.map((key) => series('x' + key, 'x', key))),
        }),
      );
    const result = run(ids);
    expect(result.diagnostics).toHaveLength(1000);
    expect(result.diagnosticsTruncated).toBe(true);
    expect(result.diagnostics.at(-1)?.seriesIds).toEqual(['a0999', 'b0999']);
    expect(run(ids.toReversed())).toEqual(result);
  });

  it('returns one pair for a large group even when only the last ID is new', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => series('s' + String(i).padStart(4, '0')));
    const before = collapsed({ left: operand(3, ...rows.slice(0, -1)) });
    const after = collapsed({ left: operand(3, ...rows.toReversed()) });
    expect(compare(before, after)).toMatchObject({
      diagnostics: [{ side: 'left', seriesIds: ['s0000', 's9999'], oppositeSeriesId: 'x' }],
      diagnosticsTruncated: false,
    });
  });

  it('caps unassessed entries separately and retains a later assessable match', () => {
    const unknown = Array.from({ length: 501 }, (_, i) =>
      rule([match({ operator: 'or' })], { name: 'a' + String(i).padStart(3, '0') }),
    );
    const result = compareRecordingLabelJoinCardinality({
      base: complete(...unknown, rule([match()])),
      head: complete(rule([collapsed()]), ...unknown.toReversed()),
    });
    expect(result.status).toBe('partial');
    expect(result.unassessed).toHaveLength(1000);
    expect(result.unassessed.at(-1)).toMatchObject({ name: 'a499', snapshot: 'head' });
    expect(result.unassessedTruncated).toBe(true);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnosticsTruncated).toBe(false);
  });

  it('sorts by rule, match and side regardless of input and label order', () => {
    const run = (reverse: boolean) => {
      const names = reverse ? ['b', 'a'] : ['a', 'b'];
      const rules = (head: boolean) =>
        names.map((name) =>
          rule(
            names.map((id) =>
              head
                ? match({
                    id,
                    modifier: {
                      kind: 'on',
                      labels: reverse ? ['service', 'zone'] : ['zone', 'service'],
                    },
                  })
                : match({ id }),
            ),
            { name },
          ),
        );
      return compareRecordingLabelJoinCardinality({
        base: complete(...rules(false)),
        head: complete(...rules(true)),
      });
    };
    expect(run(true)).toEqual(run(false));
    expect(run(true).diagnostics).toHaveLength(8);
  });

  it('rejects ambiguous identities and malformed or excessive input even on added rules', () => {
    const bad = [
      complete(rule([]), rule([])),
      complete(rule([match(), match()])),
      complete(rule([], { name: 'a/../b' })),
      complete(rule([], { source: source(0) })),
      complete(rule([], { source: { file: '../bad', line: 1 } })),
      complete(rule([], { source: { file: 'rules/\nfile', line: 1 } })),
      complete(rule([], { source: { file: 'rules\\..\\file', line: 1 } })),
      complete(rule(Array.from({ length: 65 }, (_, i) => match({ id: String(i) })))),
      complete(...Array.from({ length: 10_001 }, (_, i) => rule([], { name: String(i) }))),
      ...[
        match({ id: 'x'.repeat(129) }),
        match({ modifier: { kind: 'on', labels: ['a', 'a'] } }),
        match({ modifier: { kind: 'on', labels: Array.from({ length: 257 }, (_, i) => 'l' + i) } }),
        match({ left: operand(3, series('bad id')) }),
        match({ left: operand(3, series('x', 'a'.repeat(2049))) }),
        match({ left: operand(3, { id: 'x', labels: { 'bad key': 'v' } }) }),
        match({ left: operand(3, { id: 'x', labels: Object.create({ region: 'a' }) }) }),
        match({
          left: operand(3, {
            id: 'x',
            labels: Object.fromEntries(Array.from({ length: 257 }, (_, i) => ['l' + i, 'v'])),
          }),
        }),
        match({ left: operand(3, ...Array(10001).fill(series('a'))) }),
      ].map((item) => complete(rule([item]))),
    ];
    for (const head of bad) {
      expect(() => compareRecordingLabelJoinCardinality({ base: complete(), head })).toThrow(
        /^invalid normalized input$/,
      );
    }
  });
});
