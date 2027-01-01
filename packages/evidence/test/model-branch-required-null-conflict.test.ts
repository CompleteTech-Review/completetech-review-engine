import { describe, expect, it } from 'vitest';
import {
  compareModelBranchRequiredNullConflicts,
  MODEL_BRANCH_REQUIRED_NULL_CONFLICT_VERSION,
} from '../src/model-branch-required-null-conflict.js';

const field = (type: unknown) => ({ type });
const branch = (
  tag: string,
  properties: Record<string, unknown>,
  required: readonly string[] = ['kind'],
) => ({
  type: 'object',
  properties: { kind: { type: 'string', const: tag }, ...properties },
  required,
});
const schema = (
  properties: Record<string, unknown>,
  branches: ReturnType<typeof branch>[],
  required: readonly string[] = ['kind'],
) => ({ type: 'object', properties, required, oneOf: branches });
const conflict = (code: string, branchTag = 'alpha', path = ['value']) => ({
  code,
  branchTag,
  path,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard required branch null conflicts', () => {
  it('reports a newly required branch constraint that demands null outside the parent type', () => {
    const before = schema({ kind: field('string'), value: field('string') }, [
      branch('alpha', { value: field('string') }, ['kind', 'value']),
    ]);
    const after = schema({ kind: field('string'), value: field('string') }, [
      branch('alpha', { value: field('null') }, ['kind', 'value']),
    ]);
    expect(compareModelBranchRequiredNullConflicts(before, after)).toEqual({
      validatorVersion: MODEL_BRANCH_REQUIRED_NULL_CONFLICT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [conflict('parent-excludes-null')],
    });
  });

  it('detects the reverse conflict when the parent requires null and the branch excludes it', () => {
    const before = schema({ kind: field('string'), value: field('null') }, [
      branch('alpha', { value: field('null') }, ['kind', 'value']),
    ]);
    const after = schema({ kind: field('string'), value: field('null') }, [
      branch('alpha', { value: field('string') }, ['kind', 'value']),
    ]);
    expect(compareModelBranchRequiredNullConflicts(before, after).diagnostics).toEqual([
      conflict('parent-requires-null'),
    ]);
  });

  it('treats a field required by the parent as required in every branch', () => {
    const before = schema(
      { kind: field('string'), value: field('string') },
      [branch('alpha', { value: field('string') })],
      ['kind', 'value'],
    );
    const after = schema(
      { kind: field('string'), value: field('string') },
      [branch('alpha', { value: field('null') })],
      ['kind', 'value'],
    );
    expect(compareModelBranchRequiredNullConflicts(before, after).diagnostics).toEqual([
      conflict('parent-excludes-null'),
    ]);
  });

  it('counts parent-required fields and preserves satisfiable nullable unions', () => {
    const before = schema(
      { kind: field('string'), value: field('string') },
      [branch('alpha', { value: field('string') }, ['kind', 'value'])],
      ['kind', 'value'],
    );
    const after = schema(
      { kind: field('string'), value: field(['string', 'null']) },
      [branch('alpha', { value: field('null') }, ['kind', 'value'])],
      ['kind', 'value'],
    );
    expect(compareModelBranchRequiredNullConflicts(before, after).diagnostics).toEqual([]);
  });

  it('keeps optional omissions satisfiable even when their declared types conflict', () => {
    const before = schema({ kind: field('string'), value: field('string') }, [
      branch('alpha', { value: field('string') }),
    ]);
    const after = schema({ kind: field('string'), value: field('string') }, [
      branch('alpha', { value: field('null') }),
    ]);
    expect(compareModelBranchRequiredNullConflicts(before, after).diagnostics).toEqual([]);
  });

  it('does not repeat an unchanged impossibility', () => {
    const impossible = schema({ kind: field('string'), value: field('string') }, [
      branch('alpha', { value: field('null') }),
    ]);
    expect(compareModelBranchRequiredNullConflicts(impossible, impossible).diagnostics).toEqual([]);
  });

  it('matches tags independent of branch order and sorts diagnostics deterministically', () => {
    const before = schema({ kind: field('string'), a: field('string'), z: field('string') }, [
      branch('alpha', { a: field('string') }, ['kind', 'a']),
      branch('beta', { z: field('string') }, ['kind', 'z']),
    ]);
    const after = schema({ kind: field('string'), a: field('string'), z: field('string') }, [
      branch('beta', { z: field('null') }, ['kind', 'z']),
      branch('alpha', { a: field('null') }, ['kind', 'a']),
    ]);
    expect(compareModelBranchRequiredNullConflicts(before, after).diagnostics).toEqual([
      conflict('parent-excludes-null', 'alpha', ['a']),
      conflict('parent-excludes-null', 'beta', ['z']),
    ]);
  });

  it.each([
    ['duplicate tags', schema({ kind: field('string') }, [branch('same', {}), branch('same', {})])],
    [
      'unresolved composition',
      { type: 'object', properties: {}, required: [], oneOf: [], allOf: [{ $ref: '#/$defs/x' }] },
    ],
  ])('returns inconclusive for %s', (_label, input) => {
    expect(compareModelBranchRequiredNullConflicts(input, input)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
