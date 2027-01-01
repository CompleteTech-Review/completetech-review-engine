import { describe, expect, it } from 'vitest';
import { compareArchitectureBypassPaths } from '../src/architecture-bypass-paths.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  allowedIntermediaries = ['gate'],
) =>
  compareArchitectureBypassPaths({
    source: 'source',
    destination: 'destination',
    allowedIntermediaries,
    base: graph(base),
    head: graph(head),
  });

describe('offline architecture bypass paths', () => {
  it('returns a shortest deterministic witness for a newly introduced bypass', () => {
    expect(
      compare(
        { source: ['gate'], gate: ['destination'], destination: [], a: [], b: [] },
        {
          source: ['gate', 'b', 'a'],
          gate: ['destination'],
          destination: [],
          a: ['destination'],
          b: ['destination'],
        },
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      source: 'source',
      destination: 'destination',
      witness: ['source', 'a', 'destination'],
    });
  });

  it('only considers routes bypassing every approved intermediary', () => {
    expect(
      compare(
        { source: ['approvedA'], approvedA: ['destination'], approvedB: [], destination: [] },
        {
          source: ['approvedA', 'bypass'],
          approvedA: ['destination'],
          approvedB: ['destination'],
          bypass: ['destination'],
          destination: [],
        },
        ['approvedA', 'approvedB'],
      ).witness,
    ).toEqual(['source', 'bypass', 'destination']);
  });

  it('detects a bypass even when ordinary reachability stays through a compliant route', () => {
    expect(
      compare(
        { source: ['gate'], gate: ['destination'], destination: [] },
        { source: ['gate', 'destination'], gate: ['destination'], destination: [] },
      ).witness,
    ).toEqual(['source', 'destination']);
  });

  it('recognizes direct bypasses and ignores cycles', () => {
    expect(
      compare(
        { source: ['gate'], gate: ['destination'], destination: [], cycle: [] },
        {
          source: ['gate', 'destination', 'cycle'],
          gate: ['destination'],
          destination: [],
          cycle: ['source'],
        },
      ).witness,
    ).toEqual(['source', 'destination']);
  });

  it('returns null when the bypass was already present', () => {
    expect(
      compare(
        {
          source: ['gate', 'direct'],
          gate: ['destination'],
          direct: ['destination'],
          destination: [],
        },
        {
          source: ['gate', 'direct'],
          gate: ['destination'],
          direct: ['destination'],
          destination: [],
        },
      ).witness,
    ).toBeNull();
  });

  it('rejects missing endpoints, missing edge targets and invalid or duplicate intermediaries', () => {
    const base = graph({ source: ['gate'], gate: ['destination'], destination: [] });
    const invalidInputs = [
      {
        source: 'missing',
        destination: 'destination',
        allowedIntermediaries: ['gate'],
        base,
        head: base,
      },
      {
        source: 'source',
        destination: 'destination',
        allowedIntermediaries: ['gate'],
        base,
        head: graph({ source: ['missing'], gate: ['destination'], destination: [] }),
      },
      {
        source: 'source',
        destination: 'destination',
        allowedIntermediaries: ['gate', 'gate'],
        base,
        head: base,
      },
      {
        source: 'source',
        destination: 'destination',
        allowedIntermediaries: ['../gate'],
        base,
        head: base,
      },
      { source: 'source', destination: 'source', allowedIntermediaries: [], base, head: base },
    ];
    for (const input of invalidInputs)
      expect(() => compareArchitectureBypassPaths(input as never)).toThrow(
        'invalid normalized input',
      );
  });

  it('is stable under reordered records and edges without mutating inputs', () => {
    const input = {
      source: 'source',
      destination: 'destination',
      allowedIntermediaries: ['gate'],
      base: graph({ source: ['gate'], gate: ['destination'], destination: [], a: [], b: [] }),
      head: graph({
        source: ['gate', 'b', 'a'],
        gate: ['destination'],
        destination: [],
        a: ['destination'],
        b: ['destination'],
      }),
    };
    const before = structuredClone(input);
    const expected = compareArchitectureBypassPaths(input);
    expect(
      compareArchitectureBypassPaths({
        ...input,
        base: [...input.base].reverse(),
        head: [...input.head]
          .reverse()
          .map((record) => ({ ...record, imports: [...record.imports].reverse() })),
      }),
    ).toEqual(expected);
    expect(input).toEqual(before);
  });
});
