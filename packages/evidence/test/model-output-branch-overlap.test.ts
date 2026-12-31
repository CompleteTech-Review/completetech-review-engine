import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_BRANCH_OVERLAP_VERSION,
  inspectModelOutputBranchOverlaps,
} from '../src/model-output-branch-overlap.js';

const property = (type: string, values: readonly unknown[]) => ({ type, enum: values });
const objectBranch = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const schema = (...branches: ReturnType<typeof objectBranch>[]) => ({ oneOf: branches });
const overlap = (
  firstBranch: number,
  secondBranch: number,
  witnessProperties: string[],
  kind = 'partial-overlap',
) => ({
  code: 'overlapping-branches',
  firstBranch,
  secondBranch,
  kind,
  witnessProperties,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard output branch overlaps', () => {
  it('does not report disjoint discriminator enum domains', () => {
    expect(
      inspectModelOutputBranchOverlaps(
        schema(
          objectBranch({ kind: property('string', ['invoice']) }, ['kind']),
          objectBranch({ kind: property('string', ['credit']) }, ['kind']),
        ),
      ),
    ).toEqual({
      validatorVersion: MODEL_OUTPUT_BRANCH_OVERLAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('omits optional keys and reports the minimal required-key witness', () => {
    expect(
      inspectModelOutputBranchOverlaps(
        schema(
          objectBranch(
            { kind: property('string', ['invoice']), optional: property('boolean', [true]) },
            ['kind'],
          ),
          objectBranch({ kind: property('string', ['invoice']), other: property('null', [null]) }, [
            'kind',
          ]),
        ),
      ).diagnostics,
    ).toEqual([overlap(0, 1, ['kind'])]);
  });

  it('reports an empty-object witness when both branches have no required keys', () => {
    expect(
      inspectModelOutputBranchOverlaps(
        schema(objectBranch({ optional: property('string', ['a']) }), objectBranch({})),
      ).diagnostics,
    ).toEqual([overlap(0, 1, [])]);
  });

  it('rejects overlap when a required key is incompatible or absent in the other closed branch', () => {
    expect(
      inspectModelOutputBranchOverlaps(
        schema(
          objectBranch({ kind: property('string', ['invoice']) }, ['kind']),
          objectBranch({ kind: property('string', ['credit']) }, ['kind']),
        ),
      ).diagnostics,
    ).toEqual([]);
    expect(
      inspectModelOutputBranchOverlaps(
        schema(objectBranch({ a: property('string', ['x']) }, ['a']), objectBranch({})),
      ).diagnostics,
    ).toEqual([]);
  });

  it('marks complete duplicate branches separately and uses current branch indices', () => {
    const a = objectBranch({ kind: property('string', ['invoice']) }, ['kind']);
    const b = objectBranch({ kind: property('string', ['credit']) }, ['kind']);
    expect(inspectModelOutputBranchOverlaps(schema(b, a, a)).diagnostics).toEqual([
      overlap(1, 2, ['kind'], 'duplicate'),
    ]);
  });

  it.each([
    ['open object', { ...objectBranch({}), additionalProperties: true }],
    ['implicit required list', { type: 'object', properties: {}, additionalProperties: false }],
    ['non-enum property', objectBranch({ value: { type: 'string' } })],
    ['nested property', objectBranch({ value: { type: 'object', properties: {} } })],
    ['unsupported root keyword', { oneOf: [objectBranch({})], title: 'output' }],
  ])('returns inconclusive for unsupported %s schemas', (_label, branchOrRoot) => {
    const input =
      _label === 'unsupported root keyword' ? branchOrRoot : schema(branchOrRoot as never);
    expect(inspectModelOutputBranchOverlaps(input)).toEqual({
      validatorVersion: MODEL_OUTPUT_BRANCH_OVERLAP_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('rejects malformed and over-limit inputs without partial diagnostics', () => {
    const cyclic: Record<string, unknown> = { oneOf: [] };
    cyclic.self = cyclic;
    expect(inspectModelOutputBranchOverlaps(cyclic).status).toBe('inconclusive');
    expect(inspectModelOutputBranchOverlaps({ oneOf: [] })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
