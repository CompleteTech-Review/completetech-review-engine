import { describe, expect, it } from 'vitest';
import {
  compareEntrypointSpecificImportLoss,
  ENTRYPOINT_SPECIFIC_IMPORT_LOSS_VERSION,
} from '../src/entrypoint-specific-import-loss.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));

const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  entrypoints: string[],
) => compareEntrypointSpecificImportLoss({ base: graph(base), head: graph(head), entrypoints });

describe('offline entrypoint-specific import loss', () => {
  it('reports a retained dependency lost from one root while another root still reaches it', () => {
    expect(
      compare(
        { alpha: ['shared'], beta: ['shared'], shared: ['leaf'], leaf: [] },
        { alpha: [], beta: ['shared'], shared: ['leaf'], leaf: [] },
        ['beta', 'alpha'],
      ),
    ).toEqual({
      validatorVersion: ENTRYPOINT_SPECIFIC_IMPORT_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      losses: [
        {
          entrypoint: 'alpha',
          module: 'leaf',
          previousWitness: ['alpha', 'shared', 'leaf'],
          firstRemovedEdge: { source: 'alpha', target: 'shared' },
        },
        {
          entrypoint: 'alpha',
          module: 'shared',
          previousWitness: ['alpha', 'shared'],
          firstRemovedEdge: { source: 'alpha', target: 'shared' },
        },
      ],
    });
  });

  it('keeps a module reachable through another route from the same root', () => {
    expect(
      compare(
        { entry: ['left', 'right'], left: ['target'], right: ['target'], target: [] },
        { entry: ['right'], left: ['target'], right: ['target'], target: [] },
        ['entry'],
      ).losses,
    ).toEqual([
      {
        entrypoint: 'entry',
        module: 'left',
        previousWitness: ['entry', 'left'],
        firstRemovedEdge: { source: 'entry', target: 'left' },
      },
    ]);
  });

  it('uses deterministic witnesses across cycles, reordered edges, and duplicate roots', () => {
    const first = compare(
      { entry: ['z', 'a'], a: ['b'], b: ['a', 'leaf'], z: ['leaf'], leaf: [] },
      { entry: ['z'], a: ['b'], b: ['a', 'leaf'], z: [], leaf: [] },
      ['entry', 'entry'],
    );
    const reordered = compare(
      { leaf: [], z: ['leaf'], b: ['leaf', 'a'], a: ['b'], entry: ['a', 'z'] },
      { leaf: [], z: [], b: ['leaf', 'a'], a: ['b'], entry: ['z'] },
      ['entry'],
    );
    expect(reordered).toEqual(first);
    expect(first.losses.find((loss) => loss.module === 'leaf')).toEqual({
      entrypoint: 'entry',
      module: 'leaf',
      previousWitness: ['entry', 'z', 'leaf'],
      firstRemovedEdge: { source: 'z', target: 'leaf' },
    });
  });

  it('reports a removed intermediate edge for all retained descendants', () => {
    expect(
      compare({ entry: ['mid'], mid: ['leaf'], leaf: [] }, { entry: [], leaf: [] }, ['entry'])
        .losses,
    ).toEqual([
      {
        entrypoint: 'entry',
        module: 'leaf',
        previousWitness: ['entry', 'mid', 'leaf'],
        firstRemovedEdge: { source: 'entry', target: 'mid' },
      },
    ]);
  });

  it('rejects incomplete references and bounded traversal overflow', () => {
    expect(() => compare({ entry: ['missing'] }, { entry: [] }, ['entry'])).toThrow(
      'invalid normalized input',
    );
    const shared: Record<string, string[]> = {};
    for (let index = 0; index < 90; index++) shared[`entry${index}`] = ['node0'];
    for (let index = 0; index < 910; index++)
      shared[`node${index}`] = index === 909 ? [] : [`node${index + 1}`];
    expect(() =>
      compare(
        shared,
        shared,
        Object.keys(shared).filter((name) => name.startsWith('entry')),
      ),
    ).toThrow('invalid normalized input');
  });
});
