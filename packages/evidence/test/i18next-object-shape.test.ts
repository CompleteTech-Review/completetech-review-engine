import { describe, expect, it } from 'vitest';
import {
  I18NEXT_OBJECT_SHAPE_LIMITS,
  I18NEXT_OBJECT_SHAPE_VERSION,
  compareI18nextObjectShapes,
  type I18nextLookupObservation,
  type I18nextObjectShapeInput,
} from '../src/i18next-object-shape.js';

function makeInput(overrides: Partial<I18nextObjectShapeInput> = {}): I18nextObjectShapeInput {
  return {
    file: 'locales/fr/common.json',
    source: {},
    target: {},
    sourceComplete: true,
    targetComplete: true,
    observations: [],
    ...overrides,
  };
}

describe('compareI18nextObjectShapes', () => {
  it('accepts matching string, object, array, and joined-array resources', () => {
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          title: 'Welcome',
          menu: { home: 'Home', about: 'About' },
          items: ['First', { label: 'Second' }],
          lines: ['Line 1', 'Line 2'],
        },
        target: {
          title: 'Bienvenue',
          menu: { home: 'Accueil', about: 'A propos' },
          items: ['Premier', { label: 'Deuxieme' }],
          lines: ['Ligne 1', 'Ligne 2'],
        },
        observations: [
          { path: ['title'], expectation: 'string' },
          { path: ['menu'], expectation: 'object' },
          { path: ['items'], expectation: 'array' },
          { path: ['lines'], expectation: 'joined-array' },
        ],
      }),
    );

    expect(result).toEqual({
      file: 'locales/fr/common.json',
      validatorVersion: I18NEXT_OBJECT_SHAPE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('keeps dotted literal keys distinct from nested keys', () => {
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          'a.b': 'Literal',
          a: { b: 'Nested' },
        },
        target: {
          'a.b': 'Litteral',
        },
        observations: [
          { path: ['a.b'], expectation: 'string' },
          { path: ['a', 'b'], expectation: 'string' },
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'missing-key',
        path: ['a', 'b'],
        side: 'target',
      },
    ]);
  });

  it('detects direct scalar-to-object and object-to-scalar replacement without leaking text', () => {
    const secretSource = 'SECRET_SOURCE_COPY_DO_NOT_LEAK';
    const secretTarget = 'SECRET_TARGET_COPY_DO_NOT_LEAK';
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          greeting: secretSource,
          card: { title: secretSource },
        },
        target: {
          greeting: { text: secretTarget },
          card: secretTarget,
        },
        observations: [
          { path: ['greeting'], expectation: 'string' },
          { path: ['card'], expectation: 'object' },
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'shape-mismatch',
        path: ['card'],
        side: 'target',
        expected: 'object',
        actual: 'string',
      },
      {
        code: 'shape-mismatch',
        path: ['greeting'],
        side: 'target',
        expected: 'string',
        actual: 'object',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretSource);
    expect(serialized).not.toContain(secretTarget);
  });

  it('reports scalar replacement blocking nested path traversal distinctly from missing keys', () => {
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          card: { title: 'Title' },
          other: { title: 'Other' },
        },
        target: {
          card: 'Flattened scalar',
          other: {},
        },
        observations: [
          { path: ['card', 'title'], expectation: 'string' },
          { path: ['other', 'title'], expectation: 'string' },
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'shape-mismatch',
        path: ['card', 'title'],
        side: 'target',
        expected: 'object',
        actual: 'string',
        blockingPath: ['card'],
      },
      {
        code: 'missing-key',
        path: ['other', 'title'],
        side: 'target',
      },
    ]);
  });

  it('detects non-string members in joined arrays without omitting other valid members', () => {
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          lines: ['one', 'two', 'three'],
        },
        target: {
          lines: ['un', 2, { nested: 'trois' }, null, true],
        },
        observations: [{ path: ['lines'], expectation: 'joined-array' }],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'non-string-array-member',
        path: ['lines'],
        side: 'target',
        memberIndex: 1,
        actual: 'number',
      },
      {
        code: 'non-string-array-member',
        path: ['lines'],
        side: 'target',
        memberIndex: 2,
        actual: 'object',
      },
      {
        code: 'non-string-array-member',
        path: ['lines'],
        side: 'target',
        memberIndex: 3,
        actual: 'null',
      },
      {
        code: 'non-string-array-member',
        path: ['lines'],
        side: 'target',
        memberIndex: 4,
        actual: 'boolean',
      },
    ]);
  });

  it('flags empty arrays for array and joined-array expectations', () => {
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          tags: [],
          lines: ['a'],
        },
        target: {
          tags: ['alpha'],
          lines: [],
        },
        observations: [
          { path: ['tags'], expectation: 'array' },
          { path: ['lines'], expectation: 'joined-array' },
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      { code: 'empty-array', path: ['lines'], side: 'target' },
      { code: 'empty-array', path: ['tags'], side: 'source' },
    ]);
  });

  it('reports conflicting consumer expectations and still checks missing keys and pair shape parity', () => {
    const result = compareI18nextObjectShapes(
      makeInput({
        source: {
          shared: 'scalar',
          missingInTarget: { a: '1' },
        },
        target: {
          shared: { a: '1' },
        },
        observations: [
          { path: ['shared'], expectation: 'string' },
          { path: ['shared'], expectation: 'object' },
          { path: ['missingInTarget'], expectation: 'object' },
          { path: ['missingInTarget'], expectation: 'string' },
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'conflicting-expectation',
        path: ['missingInTarget'],
        expectations: ['object', 'string'],
      },
      {
        code: 'missing-key',
        path: ['missingInTarget'],
        side: 'target',
      },
      {
        code: 'conflicting-expectation',
        path: ['shared'],
        expectations: ['object', 'string'],
      },
      {
        code: 'shape-mismatch',
        path: ['shared'],
        side: 'pair',
        expected: 'string',
        actual: 'object',
      },
    ]);
  });

  it('separates missing keys in complete bundles from unknown keys in incomplete bundles', () => {
    const incomplete = compareI18nextObjectShapes(
      makeInput({
        source: { present: 'ok' },
        target: {},
        sourceComplete: false,
        targetComplete: false,
        observations: [
          { path: ['absentInSource'], expectation: 'string' },
          { path: ['present'], expectation: 'string' },
        ],
      }),
    );

    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics).toEqual([
      { code: 'unknown-key', path: ['absentInSource'], side: 'source' },
      { code: 'unknown-key', path: ['absentInSource'], side: 'target' },
      { code: 'unknown-key', path: ['present'], side: 'target' },
    ]);

    const complete = compareI18nextObjectShapes(
      makeInput({
        source: { present: 'ok' },
        target: {},
        sourceComplete: true,
        targetComplete: true,
        observations: [
          { path: ['absentInSource'], expectation: 'string' },
          { path: ['present'], expectation: 'string' },
        ],
      }),
    );

    expect(complete.status).toBe('checked');
    expect(complete.diagnostics).toEqual([
      { code: 'missing-source-key', path: ['absentInSource'], side: 'source' },
      { code: 'missing-key', path: ['present'], side: 'target' },
    ]);
  });

  it('produces identical diagnostics regardless of observation ordering and deduplicates repeats', () => {
    const observations: I18nextLookupObservation[] = [
      { path: ['z'], expectation: 'string' },
      { path: ['a'], expectation: 'object' },
      { path: ['a'], expectation: 'object' },
      { path: ['m'], expectation: 'joined-array' },
    ];
    const source = { z: 1, a: 'str', m: ['ok', 2] };
    const target = { z: 1, a: 'str', m: ['ok', 2] };

    const first = compareI18nextObjectShapes(makeInput({ source, target, observations }));
    const reversed = compareI18nextObjectShapes(
      makeInput({ source, target, observations: [...observations].reverse() }),
    );

    expect(first).toEqual(reversed);
    expect(first.evidenceLevel).toBe('static_tool');
  });

  it('rejects malformed trees, sparse arrays, cycles, and inputs exceeding resource limits', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(() => compareI18nextObjectShapes(makeInput({ source: cyclic }))).toThrow(
      'invalid resource tree',
    );

    const sparse = Array.from({ length: 2 });
    delete sparse[0];
    expect(() => compareI18nextObjectShapes(makeInput({ source: { arr: sparse } }))).toThrow(
      'invalid resource tree',
    );

    const withGetter = {};
    Object.defineProperty(withGetter, 'k', { enumerable: true, get: () => 'v' });
    expect(() => compareI18nextObjectShapes(makeInput({ source: withGetter }))).toThrow(
      'invalid resource tree',
    );

    expect(() => compareI18nextObjectShapes(makeInput({ source: { bad: Number.NaN } }))).toThrow(
      'invalid resource tree',
    );

    const tooManyObservations = Array.from(
      { length: I18NEXT_OBJECT_SHAPE_LIMITS.maxObservations + 1 },
      (_, i) => ({ path: [`k${i}`], expectation: 'string' as const }),
    );
    expect(() =>
      compareI18nextObjectShapes(makeInput({ observations: tooManyObservations })),
    ).toThrow('invalid input');

    let deep: Record<string, unknown> = { leaf: 'ok' };
    for (let i = 0; i < I18NEXT_OBJECT_SHAPE_LIMITS.maxTreeDepth + 1; i++) {
      deep = { nest: deep };
    }
    expect(() => compareI18nextObjectShapes(makeInput({ source: deep }))).toThrow('resource limit');
  });
});
