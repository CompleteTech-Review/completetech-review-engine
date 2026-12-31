import { describe, expect, it } from 'vitest';
import {
  ARIA_COMBOBOX_ACTIVE_POPUP_RULE,
  inspectAriaComboboxActivePopup as inspect,
  type AriaComboboxActivePopupNode as Node,
} from '../src/aria-combobox-active-popup.js';

const location = (line: number) => ({ path: 'src/filters.tsx', line, column: 3 });
const node = (line: number, id: string, role: string, extra: Partial<Node> = {}): Node => ({
  location: location(line),
  treeScope: 'main',
  id,
  role,
  ...extra,
});
const combo = node(1, 'city', 'combobox', {
  ariaExpanded: 'true',
  ariaControls: 'cities',
  ariaActiveDescendant: 'fr',
});
const cities = node(2, 'cities', 'listbox');
const paris = node(3, 'paris', 'option', { ownerId: 'cities' });
const countries = node(5, 'countries', 'listbox');
const france = node(6, 'fr', 'option', { ownerId: 'countries' });
const doc = (nodes: readonly Node[], id = 'form') => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
});
const input = (nodes: readonly Node[]) => ({ documents: [doc(nodes)] });
const provenance = { status: 'executed', tool: 'fixture', toolVersion: '1.2.3+local' } as const;
const mappings = {
  version: 'example.2',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: ARIA_COMBOBOX_ACTIVE_POPUP_RULE,
      findingType: 'aria',
      wcag: ['4.1.2', '1.3.1'],
    },
  ],
} as const;

describe('combobox active option ownership', () => {
  it('locates both swapped options and maps only the combobox observations in snapshot order', () => {
    const country = node(4, 'country', 'combobox', {
      ariaExpanded: ' TRUE ',
      ariaControls: '\tcountries\r',
      ariaHaspopup: ' ListBox ',
      ariaActiveDescendant: ' paris\n',
    });
    const snapshot = input([combo, cities, paris, country, countries, france]);
    const report = inspect(snapshot, provenance, mappings);
    expect(report).toEqual(inspect(snapshot, provenance, mappings));
    expect(report.evidenceCeiling).toBe('static_tool');
    expect(report.mappingVersion).toBe('example.2');
    expect(report.results).toMatchObject([
      {
        document: 'form',
        treeScope: 'main',
        status: 'mismatch',
        comboboxId: 'city',
        location: location(1),
        popupId: 'cities',
        popupLocation: location(2),
        optionId: 'fr',
        optionLocation: location(6),
        listboxId: 'countries',
        listboxLocation: location(5),
      },
      {
        status: 'mismatch',
        comboboxId: 'country',
        location: location(4),
        popupId: 'countries',
        optionId: 'paris',
        listboxId: 'cities',
      },
    ]);
    const observations = [1, 4].map((line) => ({
      rule: 'aria/combobox-active-popup',
      location: location(line),
    }));
    expect(report.observations).toEqual(observations);
    expect(report.diagnostics).toEqual(
      observations.map((observation) => ({
        ...observation,
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2', '1.3.1'],
        evidence: { source: 'static_tool', tier: 0 },
        evidenceLevel: 'static_tool',
      })),
    );
    expect(inspect(snapshot).diagnostics).toEqual([]);
    expect(inspect(snapshot, provenance, { ...mappings, rules: [] }).diagnostics[0]).toMatchObject({
      mapping: 'unmapped',
      wcag: [],
    });
  });

  it('follows nested groups to the nearest listbox and accepts direct membership', () => {
    const groups = [
      node(7, 'outer', 'group', { ownerId: 'countries' }),
      node(8, 'inner', ' GROUP ', { ownerId: 'outer' }),
    ];
    const nodes = [
      cities,
      paris,
      { ...countries, ownerId: 'cities' },
      { ...france, ownerId: 'inner' },
      ...groups,
    ];
    const report = inspect(input([combo, ...nodes]));
    expect(report.results).toMatchObject([{ status: 'mismatch', listboxId: 'countries' }]);
    for (const [ariaControls, ariaActiveDescendant] of [
      ['countries', 'fr'],
      ['cities', 'paris'],
    ] as const) {
      const match = inspect(input([{ ...combo, ariaControls, ariaActiveDescendant }, ...nodes]));
      expect(match.results).toMatchObject([{ status: 'match', listboxId: ariaControls }]);
      expect(match.observations).toEqual([]);
    }
  });

  it('isolates reused IDs across scopes and documents, including missing local owners', () => {
    const other = [combo, cities, countries, { ...france, ownerId: 'cities' }];
    const report = inspect({
      documents: [
        doc([combo, cities, france, ...other.map((n) => ({ ...n, treeScope: 'shadow' }))]),
        doc([combo, cities, france, countries], 'second'),
      ],
    });
    expect(report.results).toMatchObject([
      { status: 'unavailable', reason: 'missing-owner' },
      { treeScope: 'shadow', status: 'match' },
      { document: 'second', status: 'mismatch' },
    ]);
    expect(report.observations).toHaveLength(1);
  });

  it.each([
    { ariaExpanded: 'false' },
    { ariaExpanded: 'unknown' },
    { ariaControls: '' },
    { ariaControls: 'cities countries' },
    { ariaControls: 'cities cities' },
    { ariaControls: 'Cities' },
    { ariaHaspopup: 'true' },
    { ariaHaspopup: 'false' },
    { ariaHaspopup: 'tree' },
    { ariaHaspopup: 'invalid' },
    { ariaActiveDescendant: '' },
    { ariaActiveDescendant: 'FR' },
    { ariaActiveDescendant: 'fr paris' },
    { dynamic: true },
  ])('withholds findings for %o', (extra) => {
    const report = inspect(
      input([{ ...combo, ...extra }, cities, countries, france, paris]),
      provenance,
      mappings,
    );
    expect(report.results).toMatchObject([{ status: 'unavailable' }]);
    expect(report.observations).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('keeps controls aligned after multiple or absent references at the same location', () => {
    const report = inspect(
      input([
        { ...combo, id: 'many', ariaControls: 'countries cities', ariaExpanded: 'false' },
        { ...combo, id: 'empty', ariaControls: ' ' },
        combo,
        cities,
        countries,
        france,
      ]),
    );
    expect(report.results).toMatchObject([
      { status: 'unavailable' },
      { status: 'unavailable' },
      { status: 'mismatch', comboboxId: 'city', popupId: 'cities', optionId: 'fr' },
    ]);
    expect(report.observations).toHaveLength(1);
  });

  it('requires explicit relationships, a unique combobox ID and the right target roles', () => {
    const { id: _id, ...anonymous } = combo;
    const { ariaControls: _controls, ...uncontrolled } = combo;
    const { ariaActiveDescendant: _active, ...inactive } = combo;
    for (const nodes of [
      [anonymous, cities, countries, france],
      [uncontrolled, cities, countries, france],
      [inactive, cities, countries, france],
      [combo, cities, countries, { ...france, ownerId: null }],
      [combo, cities, countries, { ...france, treeScope: 'shadow' }],
      [combo, { ...cities, treeScope: 'shadow' }, countries, france],
      [combo, { ...cities, role: 'tree' }, countries, france],
      [combo, cities, countries, { ...france, role: 'option button' }],
      ...['city', 'cities', 'fr', 'countries'].map((id) => [
        combo,
        cities,
        countries,
        france,
        node(9, id, 'button'),
      ]),
    ]) {
      const report = inspect(input(nodes));
      expect(report.results).toMatchObject([{ status: 'unavailable' }]);
      expect(report.observations).toEqual([]);
    }
    expect(
      inspect(input([{ ...combo, role: 'searchbox' }, cities, countries, france])).results,
    ).toEqual([]);
  });

  it('distinguishes missing, ambiguous, dynamic and cyclic ownership from another listbox', () => {
    const group = node(7, 'group', 'group', { ownerId: 'countries' });
    const cases: [Node[], string][] = [
      [[], 'missing-owner'],
      [[{ ...group, ownerId: null }], 'missing-owner'],
      [[group, group], 'ambiguous-owner'],
      [[{ ...group, dynamic: true }], 'dynamic-ownership'],
      [[{ ...group, role: 'tree' }], 'unknown-owner-role'],
      [[{ ...group, ownerId: 'group' }], 'cyclic-ownership'],
      [[{ ...group, ownerId: 'fr' }], 'cyclic-ownership'],
      [
        [{ ...group, ownerId: 'loop' }, node(8, 'loop', 'group', { ownerId: 'group' })],
        'cyclic-ownership',
      ],
    ];
    for (const [owners, reason] of cases) {
      const report = inspect(
        input([combo, cities, countries, { ...france, ownerId: 'group' }, ...owners]),
      );
      expect(report.results).toMatchObject([{ status: 'unavailable', reason }]);
      expect(report.observations).toEqual([]);
    }
    for (const target of [cities, france, countries]) {
      const nodes = [combo, cities, france, countries].map((n) =>
        n === target ? { ...n, dynamic: true } : n,
      );
      expect(inspect(input(nodes)).results).toMatchObject([{ status: 'unavailable' }]);
    }
    expect(
      inspect(input([combo, cities, france, { ...countries, ownerId: 'fr' }])).results,
    ).toMatchObject([{ status: 'unavailable', reason: 'cyclic-ownership' }]);
  });

  it('withholds even fully linked results in incomplete or dynamic documents', () => {
    const snapshot = doc([combo, cities, france, countries]);
    const report = inspect({
      documents: [
        { ...snapshot, complete: false },
        { ...snapshot, id: 'other', dynamicContent: true },
      ],
    });
    expect(report.results.map((r) => r.status)).toEqual(['unavailable', 'unavailable']);
    expect(report.observations).toEqual([]);
  });

  it('handles deep shared ownership iteratively and caps observations without dropping results', () => {
    const groups = Array.from({ length: 10000 }, (_, i) =>
      node(10 + i, 'g' + i, 'group', { ownerId: i ? 'g' + (i - 1) : 'countries' }),
    );
    const controls = Array.from({ length: 1001 }, (_, i) => ({
      ...combo,
      id: 'c' + i,
      location: location(20000 + i),
    }));
    const report = inspect(
      input([...controls, cities, countries, { ...france, ownerId: 'g9999' }, ...groups]),
      provenance,
      mappings,
    );
    expect(report.results).toHaveLength(1001);
    expect(report.results.every((r) => r.status === 'mismatch')).toBe(true);
    expect(report.observations).toHaveLength(1000);
    expect(report.diagnostics).toHaveLength(1000);
    expect(report.diagnostics.at(-1)?.location).toEqual(location(20999));
  });

  it('rejects malformed snapshots, excessive input and unpaired mappings with a fixed error', () => {
    for (const snapshot of [
      { documents: [doc([]), doc([])] },
      { documents: Array.from({ length: 201 }, (_, i) => doc([], String(i))) },
      input(Array(20001).fill(france)),
      input([{ ...combo, location: { path: '../bad', line: 1 } }]),
      input([{ ...combo, ariaActiveDescendant: 'x\u0000y' }]),
      input([{ ...combo, ariaActiveDescendant: 'x'.repeat(513) }]),
      input([{ ...combo, ariaActiveDescendant: 'x '.repeat(20000) }]),
      input(Array(11).fill({ ...combo, ariaActiveDescendant: ' '.repeat(100000) })),
      input([{ ...france, ownerId: 'bad owner' }]),
      input([{ ...france, dynamic: 1 } as unknown as Node]),
    ])
      expect(() => inspect(snapshot)).toThrow(/^invalid normalized input$/);
    expect(() => inspect(input([]), provenance)).toThrow(/^invalid normalized input$/);
    expect(() => inspect(input([]), undefined, mappings)).toThrow(/^invalid normalized input$/);
  });
});
