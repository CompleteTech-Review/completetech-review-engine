import { describe, expect, it } from 'vitest';
import {
  compareImportBoundaryWitnesses,
  type ImportModule,
} from '../src/import-boundary-witnesses.js';

const graph = (entries: Record<string, string[]>): ImportModule[] =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  origins = ['origin'],
  destinations = ['forbidden'],
) =>
  compareImportBoundaryWitnesses({
    origins,
    destinations,
    base: { complete: true, modules: graph(base) },
    head: { complete: true, modules: graph(head) },
  });

describe('offline import boundary witnesses', () => {
  it('reports newly reachable forbidden pairs with direct and indirect witnesses', () => {
    const result = compare(
      { origin: [], middle: [], forbidden: [] },
      { origin: ['middle'], middle: ['forbidden'], forbidden: [] },
    );
    expect(result.violations).toEqual([
      {
        status: 'new',
        kind: 'indirect',
        origin: 'origin',
        destination: 'forbidden',
        chain: ['origin', 'middle', 'forbidden'],
      },
    ]);
    expect(result).toMatchObject({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      complete: true,
    });
  });

  it('reports direct violations, ignores changed witnesses for existing reachability, and omits removed reachability', () => {
    const result = compare(
      { origin: ['old'], old: ['forbidden'], new: [], direct: [], forbidden: [] },
      {
        origin: ['new', 'direct'],
        old: [],
        new: ['forbidden'],
        direct: ['forbidden'],
        forbidden: [],
      },
      ['origin', 'direct'],
    );
    expect(result.violations).toEqual([
      {
        status: 'new',
        kind: 'direct',
        origin: 'direct',
        destination: 'forbidden',
        chain: ['direct', 'forbidden'],
      },
    ]);
  });

  it('handles cycles and picks the lexical route among tied shortest paths', () => {
    const result = compare(
      { origin: [], a: [], b: [], forbidden: [] },
      { origin: ['b', 'a'], a: ['forbidden'], b: ['forbidden'], forbidden: ['origin'] },
    );
    expect(result.violations[0]?.chain).toEqual(['origin', 'a', 'forbidden']);
  });

  it('sorts pairs and is stable under record and edge order without mutating input', () => {
    const input = {
      origins: ['z', 'a'],
      destinations: ['y', 'x'],
      base: { complete: true, modules: graph({ a: [], z: [], x: [], y: [] }) },
      head: { complete: true, modules: graph({ a: ['y', 'x'], z: ['y', 'x'], x: [], y: [] }) },
    };
    const before = structuredClone(input);
    const expected = compareImportBoundaryWitnesses(input);
    expect(
      compareImportBoundaryWitnesses({
        ...input,
        base: { ...input.base, modules: [...input.base.modules].reverse() },
        head: {
          ...input.head,
          modules: [...input.head.modules]
            .reverse()
            .map((m) => ({ ...m, imports: [...m.imports].reverse() })),
        },
      }),
    ).toEqual(expected);
    expect(input).toEqual(before);
    expect(
      expected.violations.map(({ origin, destination }) => `${origin}:${destination}`),
    ).toEqual(['a:x', 'a:y', 'z:x', 'z:y']);
  });

  it('returns incomplete evidence when either normalized graph is unresolved', () => {
    const result = compareImportBoundaryWitnesses({
      origins: ['origin'],
      destinations: ['forbidden'],
      base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
      head: { complete: false, modules: graph({ origin: ['external'], forbidden: [] }) },
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      complete: false,
      violations: [],
    });
  });

  it('rejects ambiguous identities, dangling edges in complete graphs, malformed sets and graph limits', () => {
    const invalid: unknown[] = [
      {
        origins: ['origin', 'origin'],
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
      },
      {
        origins: ['origin'],
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: {
          complete: true,
          modules: [...graph({ origin: [], forbidden: [] }), { module: 'origin', imports: [] }],
        },
      },
      {
        origins: ['../origin'],
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
      },
      {
        origins: ['origin'],
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: { complete: true, modules: graph({ origin: ['missing'], forbidden: [] }) },
      },
      {
        origins: ['origin'],
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: {
          complete: true,
          modules: graph(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`m${i}`, []]))),
        },
      },
      {
        origins: ['origin'],
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: {
          complete: true,
          modules: [{ module: 'origin', imports: Array(10001).fill('origin') }],
        },
      },
      {
        origins: new Array(1),
        destinations: ['forbidden'],
        base: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
        head: { complete: true, modules: graph({ origin: [], forbidden: [] }) },
      },
    ];
    for (const input of invalid)
      expect(() => compareImportBoundaryWitnesses(input as never)).toThrow(
        'invalid normalized input',
      );
  });
});
