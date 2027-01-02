import { describe, expect, it } from 'vitest';
import {
  compareAriaDescribedbyOrderDrift,
  type AriaDescribedbyOrderDocument,
  type AriaDescribedbyOrderNode,
} from '../src/aria-describedby-order-drift.js';

const location = (line: number) => ({ path: 'src/form.tsx', line });
const owner = (ariaDescribedby: string, sourceId = 'email', treeScope = 'root') => ({
  sourceId,
  treeScope,
  ariaDescribedby,
  location: location(8),
});
const target = (id: string, line: number, treeScope = 'root') => ({
  id,
  treeScope,
  location: location(line),
});
const targets = [target('hint', 2), target('error', 3)];
const doc = (
  nodes: readonly AriaDescribedbyOrderNode[],
  id = 'form',
): AriaDescribedbyOrderDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
});
const compare = (before: AriaDescribedbyOrderDocument[], after: AriaDescribedbyOrderDocument[]) =>
  compareAriaDescribedbyOrderDrift({ before: { documents: before }, after: { documents: after } });
const original = doc([owner('hint error'), ...targets]);
const swapped = doc([owner('error hint'), ...targets]);

describe('static aria-describedby order drift', () => {
  it('records only the located static witnesses for a retained hint and error swap', () => {
    const moved = { path: 'src/field.tsx', line: 17, column: 3 };
    const ownerLocation = { ...moved, extra: 'discard' };
    const hintLocation = { ...location(11), column: 5, extra: 'discard' };
    const report = compare(
      [original],
      [
        doc([
          { ...owner(' \terror\nhint '), location: ownerLocation },
          target('error', 10),
          { ...target('hint', 11), location: hintLocation },
        ]),
      ],
    );
    expect(report).toEqual({
      validatorVersion: '1.0.0',
      relationshipValidatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      findings: [
        {
          document: 'form',
          treeScope: 'root',
          sourceId: 'email',
          firstChangedPosition: 1,
          before: {
            location: location(8),
            targets: [
              { id: 'hint', location: location(2) },
              { id: 'error', location: location(3) },
            ],
          },
          after: {
            location: moved,
            targets: [
              { id: 'error', location: location(10) },
              { id: 'hint', location: { ...location(11), column: 5 } },
            ],
          },
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('keeps a shared prefix and distinguishes case while ignoring unrelated labels', () => {
    const form = (refs: string) =>
      doc([
        { ...owner(refs), ariaLabelledby: 'absent' },
        owner('hint absent', 'unresolved'),
        target('Hint', 4),
        ...targets,
      ]);
    const { findings } = compare([form('error hint Hint')], [form('error Hint hint')]);
    expect(findings).toMatchObject([
      {
        firstChangedPosition: 2,
        before: { targets: [{ id: 'error' }, { id: 'hint' }, { id: 'Hint' }] },
        after: { targets: [{ id: 'error' }, { id: 'Hint' }, { id: 'hint' }] },
      },
    ]);
  });

  it('ignores a label swap and shifted locations when description order stays the same', () => {
    const form = (ariaLabelledby: string, line: number) =>
      doc([{ ...owner('hint error'), location: location(line), ariaLabelledby }, ...targets]);
    expect(compare([form('hint error', 8)], [form('error hint', 9)]).findings).toEqual([]);
  });

  it.each([
    ['whitespace only', 'hint error', ' \r\nhint\t\ferror  '],
    ['unchanged', 'hint error', 'hint error'],
    ['empty', '', '  '],
    ['one target', 'hint', 'hint'],
    ['addition', 'hint error', 'error hint note'],
    ['removal', 'hint error note', 'error hint'],
    ['substitution', 'hint error', 'error note'],
    ['repetition', 'hint error hint', 'error hint hint'],
    ['repetition on one side', 'hint error note', 'error hint hint'],
    ['dangling ID', 'hint missing', 'missing hint'],
  ])('ignores %s', (_, before, after) => {
    const nodes = [...targets, target('note', 4)];
    expect(
      compare([doc([owner(before), ...nodes])], [doc([owner(after), ...nodes])]).findings,
    ).toEqual([]);
  });

  it.each([
    ['incomplete inventory', { ...original, complete: false }],
    ['dynamic content', { ...original, dynamicContent: true }],
    ['repeated token with equal membership', doc([owner('hint hint error'), ...targets])],
    ['duplicate target', doc([...original.nodes, target('hint', 9)])],
    [
      'missing local target',
      doc([owner('hint error'), target('error', 3), target('hint', 2, 'shadow')]),
    ],
    ['different document', { ...original, id: 'other' }],
    ['different scope', doc(original.nodes.map((node) => ({ ...node, treeScope: 'shadow' })))],
    ['different owner at the same location', doc([owner('hint error', 'phone'), ...targets])],
    [
      'absent attribute',
      doc([
        {
          sourceId: 'email',
          treeScope: 'root',
          location: location(8),
          ariaLabelledby: 'hint error',
        },
        ...targets,
      ]),
    ],
  ] as const)('skips a pair with %s on either side', (_, other) => {
    expect(compare([other], [swapped]).findings).toEqual([]);
    expect(compare([swapped], [other]).findings).toEqual([]);
  });

  it('isolates reused local identities and sorts findings independently of document and node order', () => {
    const snapshot = (order: string) => [
      doc([owner(order), ...targets], 'z'),
      doc(
        [
          owner(order, 'phone'),
          owner(order),
          ...targets,
          owner('hint error', 'email', 'shadow'),
          owner(order, 'phone', 'shadow'),
          target('hint', 12, 'shadow'),
          target('error', 13, 'shadow'),
        ],
        'a',
      ),
    ];
    const before = snapshot('hint error');
    const after = snapshot('error hint');
    const reversed = (docs: AriaDescribedbyOrderDocument[]) =>
      docs.toReversed().map((d) => ({ ...d, nodes: d.nodes.toReversed() }));
    const report = compare(before, after);
    expect(compare(reversed(before), after)).toEqual(report);
    expect(compare(before, reversed(after))).toEqual(report);
    expect(
      report.findings.map((f) => [
        f.document,
        f.treeScope,
        f.sourceId,
        f.after.targets[0]?.location.line,
      ]),
    ).toEqual([
      ['a', 'root', 'email', 3],
      ['a', 'root', 'phone', 3],
      ['a', 'shadow', 'phone', 13],
      ['z', 'root', 'email', 3],
    ]);
  });

  it.each([
    [
      'missing identity',
      doc([{ treeScope: 'root', location: location(8), ariaDescribedby: 'hint error' }]),
    ],
    ['empty identity', doc([owner('hint error', '')])],
    ['control in identity', doc([owner('hint error', 'name\n')])],
    ['oversized identity', doc([owner('hint error', 'a'.repeat(513))])],
    ['duplicate owner', doc([...original.nodes, owner('')])],
    ['invalid path', doc([{ ...owner('hint error'), location: { path: '../form.tsx', line: 8 } }])],
    ['invalid target position', doc([target('hint', 0)])],
    ['too many references', doc([owner('a '.repeat(20_001))])],
    [
      'aggregate size including identities',
      doc(Array.from({ length: 2000 }, (_, i) => owner('hint', 'x'.repeat(500) + i))),
    ],
  ] as const)('rejects %s even in an unmatched document', (_, invalid) => {
    expect(() => compare([original], [swapped, { ...invalid, id: 'other' }])).toThrow(
      /^invalid normalized input$/,
    );
  });

  it('rejects malformed revisions and duplicate document identities', () => {
    expect(() => compareAriaDescribedbyOrderDrift(null as never)).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(null as never, [])).toThrow('invalid normalized input');
    expect(() => compare([original, original], [])).toThrow('invalid normalized input');
    expect(() =>
      compare(
        Array.from({ length: 201 }, (_, i) => doc([], String(i))),
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(compare([], []).findings).toEqual([]);
  });
});
