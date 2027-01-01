import { describe, expect, it } from 'vitest';
import {
  MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION,
  compareModelExclusiveEnumBranches,
} from '../src/model-exclusive-enum-branches.js';

const enumBranch = (type: string, values: readonly unknown[]) => ({ type, enum: values });
const constBranch = (type: string, value: unknown) => ({ type, const: value });
const schema = (...branches: readonly Record<string, unknown>[]) => ({ oneOf: branches });

describe('ModelGuard exclusive enum branches', () => {
  it('detects a previously selectable literal excluded by an added overlapping branch', () => {
    const base = schema(enumBranch('string', ['ok', 'warn']));
    const head = schema(enumBranch('string', ['ok', 'warn']), constBranch('string', 'warn'));
    expect(compareModelExclusiveEnumBranches(base, head)).toEqual({
      validatorVersion: MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      coverage: 'finite-scalar-subset',
      diagnostics: [
        {
          code: 'excluded-by-overlap',
          baseMatchCount: 1,
          headMatchCount: 2,
          baseBranches: [0],
          headBranches: [0, 1],
          basePointers: ['/oneOf/0/enum/1'],
          headPointers: ['/oneOf/0/enum/1', '/oneOf/1/const'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes exclusion by overlap from removal and newly admitted values', () => {
    const base = schema(enumBranch('string', ['kept', 'dropped', 'overlapped']));
    const head = schema(
      enumBranch('string', ['kept', 'overlapped', 'added']),
      constBranch('string', 'overlapped'),
    );
    const result = compareModelExclusiveEnumBranches(base, head);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-admitted',
        baseMatchCount: 0,
        headMatchCount: 1,
        baseBranches: [],
        headBranches: [0],
        basePointers: [],
        headPointers: ['/oneOf/0/enum/2'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed',
        baseMatchCount: 1,
        headMatchCount: 0,
        baseBranches: [0],
        headBranches: [],
        basePointers: ['/oneOf/0/enum/1'],
        headPointers: [],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'excluded-by-overlap',
        baseMatchCount: 1,
        headMatchCount: 2,
        baseBranches: [0],
        headBranches: [0, 1],
        basePointers: ['/oneOf/0/enum/2'],
        headPointers: ['/oneOf/0/enum/1', '/oneOf/1/const'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports identical branches added in head without leaking literal values', () => {
    const branch = enumBranch('string', ['secret-literal']);
    const result = compareModelExclusiveEnumBranches(schema(branch), schema(branch, branch));
    expect(result.diagnostics).toEqual([
      {
        code: 'excluded-by-overlap',
        baseMatchCount: 1,
        headMatchCount: 2,
        baseBranches: [0],
        headBranches: [0, 1],
        basePointers: ['/oneOf/0/enum/0'],
        headPointers: ['/oneOf/0/enum/0', '/oneOf/1/enum/0'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret-literal');
  });

  it('handles null literals across branches and distinct from strings', () => {
    const base = schema(constBranch('null', null), constBranch('string', 'null'));
    const head = schema(
      constBranch('null', null),
      constBranch('string', 'null'),
      enumBranch('null', [null]),
    );
    expect(compareModelExclusiveEnumBranches(base, head).diagnostics).toEqual([
      {
        code: 'excluded-by-overlap',
        baseMatchCount: 1,
        headMatchCount: 2,
        baseBranches: [0],
        headBranches: [0, 2],
        basePointers: ['/oneOf/0/const'],
        headPointers: ['/oneOf/0/const', '/oneOf/2/enum/0'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps booleans distinct from numbers while matching integer and number equality', () => {
    const disjointBase = schema(enumBranch('boolean', [true, false]));
    const disjointHead = schema(enumBranch('boolean', [true, false]), enumBranch('number', [1, 0]));
    expect(compareModelExclusiveEnumBranches(disjointBase, disjointHead).diagnostics).toEqual([
      {
        code: 'newly-admitted',
        baseMatchCount: 0,
        headMatchCount: 1,
        baseBranches: [],
        headBranches: [1],
        basePointers: [],
        headPointers: ['/oneOf/1/enum/1'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-admitted',
        baseMatchCount: 0,
        headMatchCount: 1,
        baseBranches: [],
        headBranches: [1],
        basePointers: [],
        headPointers: ['/oneOf/1/enum/0'],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const numOverlapBase = schema(constBranch('integer', 1), constBranch('number', 0));
    const numOverlapHead = schema(constBranch('number', 1), constBranch('integer', -0));
    expect(compareModelExclusiveEnumBranches(numOverlapBase, numOverlapHead).diagnostics).toEqual(
      [],
    );

    const crossTypeOverlap = compareModelExclusiveEnumBranches(
      schema(constBranch('integer', 1)),
      schema(constBranch('integer', 1), constBranch('number', 1)),
    );
    expect(crossTypeOverlap.diagnostics).toEqual([
      {
        code: 'excluded-by-overlap',
        baseMatchCount: 1,
        headMatchCount: 2,
        baseBranches: [0],
        headBranches: [0, 1],
        basePointers: ['/oneOf/0/const'],
        headPointers: ['/oneOf/0/const', '/oneOf/1/const'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('deduplicates literals within a single enum branch when counting matches', () => {
    const base = schema(enumBranch('string', ['a', 'a']));
    const head = schema(constBranch('string', 'a'));
    expect(compareModelExclusiveEnumBranches(base, head).diagnostics).toEqual([]);

    const overlapHead = schema(enumBranch('string', ['a', 'a']), constBranch('string', 'a'));
    expect(compareModelExclusiveEnumBranches(base, overlapHead).diagnostics).toEqual([
      {
        code: 'excluded-by-overlap',
        baseMatchCount: 1,
        headMatchCount: 2,
        baseBranches: [0],
        headBranches: [0, 1],
        basePointers: ['/oneOf/0/enum/0'],
        headPointers: ['/oneOf/0/enum/0', '/oneOf/1/const'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores reordered alternatives and reports newly admitted literal when overlap resolves', () => {
    const base = schema(constBranch('string', 'alpha'), constBranch('string', 'beta'));
    const head = schema(constBranch('string', 'beta'), constBranch('string', 'alpha'));
    expect(compareModelExclusiveEnumBranches(base, head).diagnostics).toEqual([]);

    const resolved = compareModelExclusiveEnumBranches(
      schema(constBranch('string', 'alpha'), constBranch('string', 'alpha')),
      schema(constBranch('string', 'alpha')),
    );
    expect(resolved.diagnostics).toEqual([
      {
        code: 'newly-admitted',
        baseMatchCount: 2,
        headMatchCount: 1,
        baseBranches: [0, 1],
        headBranches: [0],
        basePointers: ['/oneOf/0/const', '/oneOf/1/const'],
        headPointers: ['/oneOf/0/const'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for anyOf controls, nested constraints, and missing explicit types', () => {
    const valid = schema(constBranch('string', 'ok'));
    const cases: readonly [string, unknown][] = [
      ['anyOf root', { anyOf: [constBranch('string', 'ok'), constBranch('string', 'ok')] }],
      ['nested object branch', schema({ type: 'object', properties: {} })],
      ['nested constraint keyword', schema({ type: 'string', enum: ['ok'], pattern: '^[a-z]+$' })],
      ['missing type', schema({ enum: ['ok'] })],
      ['both enum and const', schema({ type: 'string', enum: ['ok'], const: 'ok' })],
      ['type mismatch', schema(enumBranch('integer', [1.5]))],
      ['empty enum', schema(enumBranch('string', []))],
      ['empty oneOf', { oneOf: [] }],
    ];
    for (const [, candidate] of cases) {
      expect(compareModelExclusiveEnumBranches(valid, candidate)).toEqual({
        validatorVersion: MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        coverage: 'finite-scalar-subset',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('caps branch count, literal count, and rejects malformed inputs without partial output', () => {
    const valid = schema(constBranch('string', 'ok'));
    const tooManyBranches = {
      oneOf: Array.from({ length: 129 }, (_, index) => constBranch('integer', index)),
    };
    const tooManyLiterals = schema(
      enumBranch(
        'integer',
        Array.from({ length: 257 }, (_, index) => index),
      ),
    );
    const tooManyTotalLiterals = {
      oneOf: Array.from({ length: 5 }, (_, branch) =>
        enumBranch(
          'integer',
          Array.from({ length: 201 }, (_, item) => branch * 1000 + item),
        ),
      ),
    };
    const cyclic: Record<string, unknown> = { oneOf: [] };
    cyclic.self = cyclic;

    for (const candidate of [tooManyBranches, tooManyLiterals, tooManyTotalLiterals, cyclic]) {
      expect(compareModelExclusiveEnumBranches(valid, candidate).status).toBe('inconclusive');
    }
  });
});
