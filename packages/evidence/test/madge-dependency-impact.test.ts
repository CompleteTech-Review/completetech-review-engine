import { describe, expect, it } from 'vitest';
import {
  compareMadgeDependencyImpact,
  type MadgeDependencyImpactInput,
} from '../src/madge-dependency-impact.js';
import { normalizeMadgeImportGraph } from '../src/madge-import-graph.js';

const baseRevision = 'a'.repeat(40);
const headRevision = 'b'.repeat(40);
const toolVersion = 'madge@8.0.0';
const snapshot = (adjacency: Record<string, string[]>, revision: string, complete = true) =>
  normalizeMadgeImportGraph({ adjacency, toolVersion, revision, complete });
const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  target = 'src/target.ts',
) =>
  compareMadgeDependencyImpact({
    target,
    base: snapshot(base, baseRevision),
    head: snapshot(head, headRevision),
    expected: { baseRevision, headRevision, toolVersion },
  });

describe('Madge dependency impact integration', () => {
  it('compares decoded fixtures and preserves pins with direct and indirect witnesses', () => {
    const result = compare(
      {
        'src/target.ts': [],
        'src/new-direct.ts': [],
        'src/relay.ts': [],
        'src/caller.ts': ['src/relay.ts'],
        'src/removed-path.ts': ['src/target.ts'],
        'src/unchanged.ts': ['src/target.ts'],
        'src/isolated.ts': [],
      },
      {
        'src/isolated.ts': [],
        'src/unchanged.ts': ['src/target.ts'],
        'src/removed-path.ts': [],
        'src/caller.ts': ['src/relay.ts'],
        'src/relay.ts': ['src/target.ts'],
        'src/new-direct.ts': ['src/target.ts'],
        'src/target.ts': [],
      },
    );

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      target: 'src/target.ts',
      sourceRevisions: { base: baseRevision, head: headRevision },
      dependencies: [
        {
          module: 'src/caller.ts',
          kind: 'indirect',
          chain: ['src/caller.ts', 'src/relay.ts', 'src/target.ts'],
        },
        {
          module: 'src/new-direct.ts',
          kind: 'direct',
          chain: ['src/new-direct.ts', 'src/target.ts'],
        },
        { module: 'src/relay.ts', kind: 'direct', chain: ['src/relay.ts', 'src/target.ts'] },
      ],
    });
  });

  it('chooses the same witness for alternate routes and reordered adjacency keys', () => {
    const first = compare(
      { 'src/target.ts': [], 'src/a.ts': [], 'src/b.ts': [], 'src/caller.ts': [] },
      {
        'src/target.ts': [],
        'src/a.ts': ['src/target.ts'],
        'src/b.ts': ['src/target.ts'],
        'src/caller.ts': ['src/b.ts', 'src/a.ts'],
      },
    );
    const second = compare(
      { 'src/caller.ts': [], 'src/b.ts': [], 'src/a.ts': [], 'src/target.ts': [] },
      {
        'src/caller.ts': ['src/a.ts', 'src/b.ts'],
        'src/b.ts': ['src/target.ts'],
        'src/a.ts': ['src/target.ts'],
        'src/target.ts': [],
      },
    );
    expect(second).toEqual(first);
    expect(first.dependencies.find(({ module }) => module === 'src/caller.ts')?.chain).toEqual([
      'src/caller.ts',
      'src/a.ts',
      'src/target.ts',
    ]);
  });

  it('does not report impact from cycles when no new route to the target exists', () => {
    expect(
      compare(
        { 'src/target.ts': [], 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] },
        { 'src/target.ts': [], 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] },
      ).dependencies,
    ).toEqual([]);
  });

  it('refuses incomplete graphs, revision or version pin mismatches, and unsupported targets', () => {
    const base = snapshot({ 'src/target.ts': [], 'src/a.ts': [] }, baseRevision);
    const head = snapshot({ 'src/target.ts': [], 'src/a.ts': [] }, headRevision);
    const input: MadgeDependencyImpactInput = {
      target: 'src/target.ts',
      base,
      head,
      expected: { baseRevision, headRevision, toolVersion },
    };
    const partial = {
      ...head,
      modules: [{ module: 'src/target.ts', imports: ['src/missing.ts'] }],
    };
    const unsupported = { ...input, target: 'src/missing.ts' };
    const duplicateModules = {
      ...input,
      head: { ...head, modules: [...head.modules, head.modules[0]!] },
    };

    expect(() =>
      normalizeMadgeImportGraph({
        adjacency: { 'src/target.ts': [], 'src/a.ts': [] },
        toolVersion,
        revision: headRevision,
        complete: false,
      }),
    ).toThrow('invalid Madge import graph');
    expect(() => compareMadgeDependencyImpact({ ...input, head: partial })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compareMadgeDependencyImpact({
        ...input,
        expected: { ...input.expected, baseRevision: headRevision },
      }),
    ).toThrow('invalid Madge dependency impact input');
    expect(() =>
      compareMadgeDependencyImpact({
        ...input,
        expected: { ...input.expected, toolVersion: 'madge@7.0.0' },
      }),
    ).toThrow('invalid Madge dependency impact input');
    expect(() => compareMadgeDependencyImpact(unsupported)).toThrow('invalid normalized input');
    expect(() => compareMadgeDependencyImpact(duplicateModules)).toThrow(
      'invalid normalized input',
    );
  });
});
