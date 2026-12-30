import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
  compareDesignTokenNameCollisions,
  type DesignTokenNameCollisionInput,
  type DesignTokenNameDeclaration,
} from '../src/design-token-name-collisions.js';

const declaration = (
  key: string,
  emittedName: string,
  file: string,
  line: number,
  theme = 'light',
  scope = 'components',
): DesignTokenNameDeclaration => ({ theme, scope, key, emittedName, file, line });

const compare = (before: DesignTokenNameDeclaration[], after: DesignTokenNameDeclaration[]) =>
  compareDesignTokenNameCollisions({
    before: { complete: true, declarations: before },
    after: { complete: true, declarations: after },
  });

describe('design token name collisions', () => {
  it('reports a new conflict after a key rename with both source locations', () => {
    const result = compare(
      [
        declaration('brand', '--color-brand', 'tokens.css', 2),
        declaration('accent', '--accent', 'tokens.css', 3),
      ],
      [
        declaration('brand-primary', '--accent', 'tokens.css', 2),
        declaration('accent', '--accent', 'tokens.css', 3),
      ],
    );
    expect(result).toEqual({
      comparatorVersion: DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
      conclusive: true,
      diagnostics: [
        {
          theme: 'light',
          scope: 'components',
          emittedName: '--accent',
          key: 'accent',
          conflictsWith: 'brand-primary',
          locations: [{ file: 'tokens.css', line: 3 }],
          conflictsWithLocations: [{ file: 'tokens.css', line: 2 }],
        },
      ],
    });
  });

  it('does not repeat a pre-existing collision, and finds a new pair added beside it', () => {
    const old = [
      declaration('a', '--shared', 'old.css', 1),
      declaration('b', '--shared', 'old.css', 2),
    ];
    const result = compare(old, [...old, declaration('c', '--shared', 'new.css', 7)]);
    expect(result.diagnostics.map(({ key, conflictsWith }) => [key, conflictsWith])).toEqual([
      ['a', 'c'],
      ['b', 'c'],
    ]);
  });

  it('isolates exact themes and export scopes and preserves CSS name case', () => {
    expect(
      compare(
        [declaration('a', '--Color', 'x.css', 1)],
        [
          declaration('a', '--Color', 'x.css', 1),
          declaration('b', '--color', 'x.css', 2),
          declaration('b', '--Color', 'x.css', 3, 'dark'),
          declaration('b', '--Color', 'x.css', 4, 'light', 'global'),
        ],
      ).diagnostics,
    ).toEqual([]);
  });

  it('has no conflict when a later revision restores a unique emitted name', () => {
    const once = compare(
      [declaration('a', '--a', 'x.css', 1), declaration('b', '--b', 'x.css', 2)],
      [declaration('a', '--shared', 'x.css', 1), declaration('b', '--shared', 'x.css', 2)],
    );
    expect(once.diagnostics).toHaveLength(1);
    expect(
      compare(
        [declaration('a', '--shared', 'x.css', 1), declaration('b', '--shared', 'x.css', 2)],
        [declaration('a', '--a', 'x.css', 1), declaration('b', '--b', 'x.css', 2)],
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps repeated copies of one declaration from becoming competing keys', () => {
    const repeated = [
      declaration('a', '--same', 'x.css', 1),
      declaration('a', '--same', 'x.css', 1),
      declaration('a', '--same', 'x.css', 4),
    ];
    expect(compare([], repeated).diagnostics).toEqual([]);
  });

  it('returns inconclusive with no findings when either inventory is incomplete', () => {
    const input: DesignTokenNameCollisionInput = {
      before: { complete: true, declarations: [] },
      after: {
        complete: false,
        declarations: [
          declaration('a', '--shared', 'x.css', 1),
          declaration('b', '--shared', 'x.css', 2),
        ],
      },
    };
    expect(compareDesignTokenNameCollisions(input)).toEqual({
      comparatorVersion: DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
      conclusive: false,
      diagnostics: [],
    });
  });

  it('rejects malformed and oversized normalized inventories', () => {
    expect(() => compareDesignTokenNameCollisions({ before: null, after: null } as never)).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([], [declaration('a', '--x', 'x.css', 0)])).toThrow(
      'invalid normalized input',
    );
    const tooMany = Array.from({ length: 20_001 }, (_, i) =>
      declaration(`k${i}`, `--${i}`, 'x.css', i + 1),
    );
    expect(() => compare([], tooMany)).toThrow('invalid normalized input');
  });
  it('returns inconclusive before expanding excessive collision pairs or locations', () => {
    const manyKeys = Array.from({ length: 143 }, (_, i) =>
      declaration(`k${i}`, '--same', 'x', i + 1),
    );
    expect(compare([], manyKeys)).toMatchObject({ conclusive: false, diagnostics: [] });
    const manyLocations = Array.from({ length: 1100 }, (_, i) =>
      declaration('a', '--same', 'x', i + 1),
    );
    const otherKeys = Array.from({ length: 100 }, (_, i) => declaration(`b${i}`, '--same', 'x', 1));
    expect(compare([], [...manyLocations, ...otherKeys])).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
  });
});
