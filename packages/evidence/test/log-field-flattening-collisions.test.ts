import { describe, expect, it } from 'vitest';
import {
  compareLogFieldFlatteningCollisions,
  type LogFieldFlatteningInventory,
} from '../src/log-field-flattening-collisions.js';

const inventory = (
  version: string,
  consumers: LogFieldFlatteningInventory['consumers'],
  sourceId = `schema-${version}`,
): LogFieldFlatteningInventory => ({ complete: true, version, sourceId, consumers });

const consumer = (
  id: string,
  separator: string,
  events: LogFieldFlatteningInventory['consumers'][number]['events'],
) => ({ id, separator, joinSemantics: 'unescaped' as const, events });

describe('log field flattening collisions', () => {
  it('reports only newly colliding canonical paths and retains attribution', () => {
    const before = inventory(
      '1',
      [
        consumer('warehouse', '.', [
          {
            name: 'request',
            paths: [['a.b'], ['a', 'c']],
            mapping: 'resolved',
          },
        ]),
      ],
      'schema-old',
    );
    const after = inventory(
      '2',
      [
        consumer('warehouse', '.', [
          {
            name: 'request',
            paths: [['a.b'], ['a', 'b'], ['a', 'c']],
            mapping: 'resolved',
          },
        ]),
      ],
      'schema-new',
    );
    expect(compareLogFieldFlatteningCollisions({ before, after })).toMatchObject({
      beforeVersion: '1',
      afterVersion: '2',
      beforeSourceId: 'schema-old',
      afterSourceId: 'schema-new',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'new-flattened-field-collision',
          consumer: 'warehouse',
          event: 'request',
          flattenedName: 'a.b',
          paths: [['a', 'b'], ['a.b']],
        },
      ],
    });
  });

  it('keeps pre-existing collisions out of new diagnostics', () => {
    const paths = [['x.y'], ['x', 'y']];
    const source = inventory('1', [
      consumer('c', '.', [{ name: 'e', paths, mapping: 'resolved' }]),
    ]);
    const after = inventory('2', [
      consumer('c', '.', [{ name: 'e', paths: [...paths, ['z']], mapping: 'resolved' }]),
    ]);
    expect(compareLogFieldFlatteningCollisions({ before: source, after }).diagnostics).toEqual([]);
  });

  it('reports a collision group when a pre-existing group gains a new path', () => {
    const before = inventory('1', [
      consumer('c', '.', [{ name: 'e', paths: [['x.y.z'], ['x.y', 'z']], mapping: 'resolved' }]),
    ]);
    const added = ['x', 'y.z'];
    const after = inventory('2', [
      consumer('c', '.', [
        { name: 'e', paths: [['x.y.z'], ['x.y', 'z'], added], mapping: 'resolved' },
      ]),
    ]);
    expect(compareLogFieldFlatteningCollisions({ before, after }).diagnostics).toEqual([
      {
        code: 'new-flattened-field-collision',
        consumer: 'c',
        event: 'e',
        flattenedName: 'x.y.z',
        paths: [['x', 'y.z'], ['x.y', 'z'], ['x.y.z']],
      },
    ]);
  });

  it('uses consumer separators and does not collide identical leaves under different parents', () => {
    const before = inventory('1', [
      consumer('slash', '/', [
        {
          name: 'e',
          paths: [
            ['left', 'id'],
            ['right', 'id'],
          ],
          mapping: 'resolved',
        },
      ]),
    ]);
    const after = inventory('2', [
      consumer('slash', '/', [
        {
          name: 'e',
          paths: [
            ['left', 'id'],
            ['right', 'id'],
            ['left/right', 'id'],
            ['left', 'right', 'id'],
          ],
          mapping: 'resolved',
        },
      ]),
    ]);
    expect(compareLogFieldFlatteningCollisions({ before, after }).diagnostics).toEqual([
      {
        code: 'new-flattened-field-collision',
        consumer: 'slash',
        event: 'e',
        flattenedName: 'left/right/id',
        paths: [
          ['left', 'right', 'id'],
          ['left/right', 'id'],
        ],
      },
    ]);
  });

  it('reports one stable group for a three-way collision and ignores declaration order', () => {
    const paths = [['a.b.c'], ['a.b', 'c'], ['a', 'b.c']];
    const before = inventory('1', [
      consumer('c', '.', [{ name: 'e', paths: [['other']], mapping: 'resolved' }]),
    ]);
    const after = inventory('2', [consumer('c', '.', [{ name: 'e', paths, mapping: 'resolved' }])]);
    const expected = [
      {
        code: 'new-flattened-field-collision',
        consumer: 'c',
        event: 'e',
        flattenedName: 'a.b.c',
        paths: [['a', 'b.c'], ['a.b', 'c'], ['a.b.c']],
      },
    ];
    expect(compareLogFieldFlatteningCollisions({ before, after }).diagnostics).toEqual(expected);
    expect(
      compareLogFieldFlatteningCollisions({
        before,
        after: inventory('2', [
          consumer('c', '.', [{ name: 'e', paths: [...paths].reverse(), mapping: 'resolved' }]),
        ]),
      }).diagnostics,
    ).toEqual(expected);
  });

  it('isolates event and consumer collision groups', () => {
    const before = inventory('1', []);
    const after = inventory('2', [
      consumer('dot', '.', [{ name: 'one', paths: [['a.b'], ['a', 'b']], mapping: 'resolved' }]),
      consumer('dash', '-', [{ name: 'two', paths: [['a-b'], ['a', 'b']], mapping: 'resolved' }]),
    ]);
    expect(compareLogFieldFlatteningCollisions({ before, after }).diagnostics).toHaveLength(2);
  });

  it('returns inconclusive for incomplete inventories or escaped and unresolved mappings', () => {
    const resolved = inventory('1', [
      consumer('c', '.', [{ name: 'e', paths: [['a']], mapping: 'resolved' }]),
    ]);
    for (const mapping of ['escaped', 'unresolved'] as const) {
      const uncertain = inventory('2', [
        consumer('c', '.', [{ name: 'e', paths: [['a']], mapping }]),
      ]);
      expect(
        compareLogFieldFlatteningCollisions({ before: resolved, after: uncertain }),
      ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    }
    expect(
      compareLogFieldFlatteningCollisions({
        before: { ...resolved, complete: false },
        after: resolved,
      }).status,
    ).toBe('inconclusive');
  });

  it('rejects malformed and oversized plain inputs', () => {
    const bad = inventory('1', [
      consumer('c', '.', [{ name: 'e', paths: [['']], mapping: 'resolved' }]),
    ]);
    expect(() => compareLogFieldFlatteningCollisions({ before: bad, after: bad })).toThrow(
      'invalid input',
    );
    const duplicate = inventory('1', [
      consumer('c', '.', [
        { name: 'e', paths: [['a']], mapping: 'resolved' },
        { name: 'e', paths: [['b']], mapping: 'resolved' },
      ]),
    ]);
    expect(() =>
      compareLogFieldFlatteningCollisions({ before: duplicate, after: duplicate }),
    ).toThrow('invalid input');
  });
});
