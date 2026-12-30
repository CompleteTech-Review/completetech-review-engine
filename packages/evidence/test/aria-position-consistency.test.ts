import { describe, expect, it } from 'vitest';
import {
  ARIA_POSITION_CONSISTENCY_VERSION,
  evaluateAriaPositionConsistency,
  type AriaPositionObservation,
} from '../src/aria-position-consistency.js';

const provenance = { status: 'executed' as const, tool: 'axe-core', toolVersion: '4.10.3' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'axe-core',
      toolVersion: '4.10.3',
      rule: 'aria-posinset-consistency',
      findingType: 'aria' as const,
      wcag: ['1.3.1', '4.1.2'],
    },
    {
      tool: 'axe-core',
      toolVersion: '4.10.3',
      rule: 'aria-setsize-consistency',
      findingType: 'aria' as const,
      wcag: ['1.3.1'],
    },
  ],
};

function item(
  overrides: Omit<Partial<AriaPositionObservation>, 'setId'> & {
    itemId: string;
    line: number;
    setId?: string | undefined;
  },
): AriaPositionObservation {
  const { line, column, endLine, endColumn, setId, ...rest } = overrides as Omit<
    Partial<AriaPositionObservation>,
    'setId'
  > & {
    itemId: string;
    line: number;
    setId?: string | undefined;
    column?: number;
    endLine?: number;
    endColumn?: number;
  };
  return {
    rule: 'aria-posinset-consistency',
    ownership: 'resolved',
    ...('setId' in overrides ? (setId === undefined ? {} : { setId }) : { setId: 'list-main' }),
    location: {
      path: 'src/List.tsx',
      line,
      ...(column === undefined ? {} : { column }),
      ...(endLine === undefined ? {} : { endLine }),
      ...(endColumn === undefined ? {} : { endColumn }),
    },
    ...rest,
  };
}

describe('aria position consistency evidence', () => {
  it('detects duplicate explicit aria-posinset values within one set and preserves source locations', () => {
    const observations: AriaPositionObservation[] = [
      item({
        itemId: 'a',
        line: 10,
        posInSet: 2,
        setSize: 4,
        location: { path: 'src/List.tsx', line: 10, column: 5, endLine: 10, endColumn: 42 },
      }),
      item({
        itemId: 'b',
        line: 14,
        posInSet: 2,
        setSize: 4,
        location: { path: 'src/List.tsx', line: 14, column: 5, endLine: 14, endColumn: 42 },
      }),
      item({ itemId: 'c', line: 18, posInSet: 3, setSize: 4 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.validatorVersion).toBe(ARIA_POSITION_CONSISTENCY_VERSION);
    expect(result.mappingVersion).toBe('2026.1');
    expect(result.evaluatedSetCount).toBe(1);
    expect(result.unresolvedOwnership).toBe(0);
    expect(result.unknownSizeCount).toBe(0);
    expect(result.diagnostics).toEqual([
      {
        conflict: 'duplicate_posinset',
        setId: 'list-main',
        itemId: 'a',
        value: 2,
        conflictingValues: [2],
        rule: 'aria-posinset-consistency',
        location: { path: 'src/List.tsx', line: 10, column: 5, endLine: 10, endColumn: 42 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1', '4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        conflict: 'duplicate_posinset',
        setId: 'list-main',
        itemId: 'b',
        value: 2,
        conflictingValues: [2],
        rule: 'aria-posinset-consistency',
        location: { path: 'src/List.tsx', line: 14, column: 5, endLine: 14, endColumn: 42 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1', '4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('detects conflicting known aria-setsize values within one set', () => {
    const observations: AriaPositionObservation[] = [
      item({
        itemId: 'a',
        rule: 'aria-setsize-consistency',
        line: 5,
        posInSet: 1,
        setSize: 4,
      }),
      item({
        itemId: 'b',
        rule: 'aria-setsize-consistency',
        line: 9,
        posInSet: 2,
        setSize: 6,
      }),
      item({
        itemId: 'c',
        rule: 'aria-setsize-consistency',
        line: 13,
        posInSet: 3,
      }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({
      conflict: 'conflicting_set_size',
      setId: 'list-main',
      itemId: 'a',
      value: 4,
      conflictingValues: [4, 6],
      rule: 'aria-setsize-consistency',
      location: { path: 'src/List.tsx', line: 5 },
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['1.3.1'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.diagnostics[1]).toMatchObject({
      conflict: 'conflicting_set_size',
      setId: 'list-main',
      itemId: 'b',
      value: 6,
      conflictingValues: [4, 6],
      location: { path: 'src/List.tsx', line: 9 },
      evidenceLevel: 'static_tool',
    });
  });

  it('reports both duplicate position and conflicting size when both occur on the same items', () => {
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'a', line: 1, posInSet: 1, setSize: 3 }),
      item({ itemId: 'b', line: 2, posInSet: 1, setSize: 5 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics.map((d) => [d.itemId, d.conflict])).toEqual([
      ['a', 'duplicate_posinset'],
      ['a', 'conflicting_set_size'],
      ['b', 'duplicate_posinset'],
      ['b', 'conflicting_set_size'],
    ]);
  });

  it('allows the same positions and different sizes across distinct sets and nested groups', () => {
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'outer-1', setId: 'tree-root', line: 1, posInSet: 1, setSize: 2 }),
      item({ itemId: 'inner-1', setId: 'tree-group-a', line: 2, posInSet: 1, setSize: 3 }),
      item({ itemId: 'inner-2', setId: 'tree-group-a', line: 3, posInSet: 2, setSize: 3 }),
      item({ itemId: 'inner-3', setId: 'tree-group-a', line: 4, posInSet: 3, setSize: 3 }),
      item({ itemId: 'outer-2', setId: 'tree-root', line: 5, posInSet: 2, setSize: 2 }),
      item({ itemId: 'sibling-1', setId: 'tree-group-b', line: 6, posInSet: 1, setSize: 5 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics).toEqual([]);
    expect(result.evaluatedSetCount).toBe(3);
  });

  it('isolates conflicts inside a nested group without flagging its enclosing group', () => {
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'outer-1', setId: 'tree-root', line: 1, posInSet: 1, setSize: 2 }),
      item({ itemId: 'inner-1', setId: 'tree-group-a', line: 2, posInSet: 1, setSize: 2 }),
      item({ itemId: 'inner-2', setId: 'tree-group-a', line: 3, posInSet: 1, setSize: 2 }),
      item({ itemId: 'outer-2', setId: 'tree-root', line: 4, posInSet: 2, setSize: 2 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics.map((d) => [d.setId, d.itemId])).toEqual([
      ['tree-group-a', 'inner-1'],
      ['tree-group-a', 'inner-2'],
    ]);
  });

  it('accepts valid partial views from virtualized lists and non-contiguous positions', () => {
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'row-40', setId: 'virtual-grid', line: 10, posInSet: 40, setSize: 500 }),
      item({ itemId: 'row-41', setId: 'virtual-grid', line: 11, posInSet: 41, setSize: 500 }),
      item({ itemId: 'row-45', setId: 'virtual-grid', line: 12, posInSet: 45, setSize: 500 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics).toEqual([]);
    expect(result.evaluatedSetCount).toBe(1);
  });

  it('respects unknown aria-setsize (-1) without raising conflicts against known or unknown sizes', () => {
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'a', line: 1, posInSet: 1, setSize: -1 }),
      item({ itemId: 'b', line: 2, posInSet: 2, setSize: -1 }),
      item({ itemId: 'c', line: 3, posInSet: 3, setSize: 10 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics).toEqual([]);
    expect(result.unknownSizeCount).toBe(2);
  });

  it('counts unresolved ownership separately and never infers membership from order', () => {
    const observations: AriaPositionObservation[] = [
      item({
        itemId: 'u1',
        ownership: 'unresolved',
        setId: undefined,
        line: 1,
        posInSet: 1,
        setSize: 2,
      }),
      item({
        itemId: 'u2',
        ownership: 'unresolved',
        setId: undefined,
        line: 2,
        posInSet: 1,
        setSize: 9,
      }),
      item({
        itemId: 'r1',
        ownership: 'resolved',
        setId: 'list-a',
        line: 3,
        posInSet: 1,
        setSize: 2,
      }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolvedOwnership).toBe(2);
    expect(result.evaluatedSetCount).toBe(1);
  });

  it('keeps stale or mismatched WCAG mappings unmapped without inventing criteria', () => {
    const staleMappings = {
      version: '2025.9',
      rules: mappings.rules.map((rule) => ({ ...rule, toolVersion: '4.10.2' })),
    };
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'a', line: 1, posInSet: 1, setSize: 3 }),
      item({ itemId: 'b', line: 2, posInSet: 1, setSize: 3 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, staleMappings, observations);
    expect(result.mappingVersion).toBe('2025.9');
    expect(result.diagnostics).toHaveLength(2);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic).toMatchObject({
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      expect(diagnostic.findingType).toBeUndefined();
    }
  });

  it('rejects non-executed provenance, duplicate item ids, sparse arrays, and invalid attributes', () => {
    const valid = [item({ itemId: 'a', line: 1, posInSet: 1, setSize: 2 })];
    expect(() =>
      evaluateAriaPositionConsistency({ ...provenance, status: 'stale' } as never, mappings, valid),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaPositionConsistency(provenance, mappings, [
        item({ itemId: 'dup', line: 1, posInSet: 1, setSize: 2 }),
        item({ itemId: 'dup', line: 2, posInSet: 2, setSize: 2 }),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaPositionConsistency(provenance, mappings, [
        item({ itemId: 'a', ownership: 'resolved', setId: undefined, line: 1, posInSet: 1 }),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaPositionConsistency(provenance, mappings, [
        item({ itemId: 'a', line: 1, posInSet: 0 }),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaPositionConsistency(provenance, mappings, [
        item({ itemId: 'a', line: 1, setSize: -2 }),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaPositionConsistency(provenance, mappings, [
        item({ itemId: 'a', line: 1, setSize: 0 }),
      ]),
    ).toThrow('invalid normalized input');
    const sparse = new Array<AriaPositionObservation>(1);
    expect(() => evaluateAriaPositionConsistency(provenance, mappings, sparse)).toThrow(
      'invalid normalized input',
    );
  });

  it('does not flag single-item posInSet > setSize because individual value validation is separate', () => {
    const observations: AriaPositionObservation[] = [
      item({ itemId: 'only', line: 1, posInSet: 9, setSize: 3 }),
    ];

    const result = evaluateAriaPositionConsistency(provenance, mappings, observations);
    expect(result.diagnostics).toEqual([]);
  });

  it('returns empty diagnostics for empty observations without claiming conformance', () => {
    const result = evaluateAriaPositionConsistency(provenance, mappings, []);
    expect(result).toEqual({
      validatorVersion: ARIA_POSITION_CONSISTENCY_VERSION,
      mappingVersion: '2026.1',
      diagnostics: [],
      unresolvedOwnership: 0,
      unknownSizeCount: 0,
      evaluatedSetCount: 0,
    });
  });
});
