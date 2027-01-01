import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_BRANCH_TYPE_DRIFT_VERSION,
  compareModelOutputBranchTypeDrift,
} from '../src/model-output-branch-type-drift.js';

const path = (...segments: string[]) => segments;
const branch = (
  id: string,
  discriminatorValue: string,
  requiredPaths: string[][],
  declaredTypes: { path: string[]; types: string[] }[],
) => ({ id, discriminatorValue, requiredPaths, declaredTypes });
const contract = (
  unconditionalRequiredPaths: string[][],
  branches: ReturnType<typeof branch>[],
) => ({ discriminatorPath: path('kind'), unconditionalRequiredPaths, branches });
type ScalarType = 'string' | 'number' | 'integer' | 'boolean';
const consumer = (segments: string[], acceptedTypes: ScalarType[]) => ({
  path: segments,
  acceptedTypes,
});
const drift = (
  branchId: string,
  discriminatorValue: string,
  consumerPath: string[],
  type: string,
) => ({
  code: 'newly-admitted-incompatible-type',
  branchId,
  discriminatorPath: ['kind'],
  discriminatorValue,
  consumerPath,
  type,
  evidenceLevel: 'model_inferred',
});
const declared = (segments: string[], ...types: string[]) => ({ path: segments, types });

describe('ModelGuard output branch type drift', () => {
  it('finds a branch-local added incompatible type when the overall union is unchanged', () => {
    const before = contract(
      [],
      [
        branch('alpha', 'alpha', [path('payload')], [declared(path('payload'), 'string')]),
        branch('beta', 'beta', [path('payload')], [declared(path('payload'), 'number')]),
      ],
    );
    const after = contract(
      [],
      [
        branch(
          'alpha',
          'alpha',
          [path('payload')],
          [declared(path('payload'), 'string', 'number')],
        ),
        branch('beta', 'beta', [path('payload')], [declared(path('payload'), 'number')]),
      ],
    );
    expect(
      compareModelOutputBranchTypeDrift(before, after, [consumer(path('payload'), ['string'])]),
    ).toEqual({
      validatorVersion: MODEL_OUTPUT_BRANCH_TYPE_DRIFT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [drift('alpha', 'alpha', ['payload'], 'number')],
    });
  });

  it('does not report safe narrowing and ignores incompatibility already present in the baseline', () => {
    const old = contract(
      [],
      [branch('item', 'item', [path('value')], [declared(path('value'), 'string', 'number')])],
    );
    const narrowed = contract(
      [],
      [branch('item', 'item', [path('value')], [declared(path('value'), 'string')])],
    );
    expect(
      compareModelOutputBranchTypeDrift(old, narrowed, [consumer(path('value'), ['string'])])
        .diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputBranchTypeDrift(
        contract(
          [],
          [branch('item', 'item', [path('value')], [declared(path('value'), 'number')])],
        ),
        contract(
          [],
          [branch('item', 'item', [path('value')], [declared(path('value'), 'number', 'boolean')])],
        ),
        [consumer(path('value'), ['string'])],
      ).diagnostics,
    ).toEqual([drift('item', 'item', ['value'], 'boolean')]);
  });

  it('compares integer and number expectations in the assignable direction', () => {
    const compare = (accepted: ScalarType[], newlyAdded: string) =>
      compareModelOutputBranchTypeDrift(
        contract(
          [],
          [branch('item', 'item', [path('count')], [declared(path('count'), 'integer')])],
        ),
        contract(
          [],
          [
            branch(
              'item',
              'item',
              [path('count')],
              [declared(path('count'), 'integer', newlyAdded)],
            ),
          ],
        ),
        [consumer(path('count'), accepted)],
      ).diagnostics;
    expect(compare(['number'], 'number')).toEqual([]);
    expect(compare(['integer'], 'number')).toEqual([drift('item', 'item', ['count'], 'number')]);
    expect(compare(['integer'], 'boolean')).toEqual([drift('item', 'item', ['count'], 'boolean')]);
    expect(
      compareModelOutputBranchTypeDrift(
        contract(
          [],
          [branch('item', 'item', [path('count')], [declared(path('count'), 'number')])],
        ),
        contract(
          [],
          [branch('item', 'item', [path('count')], [declared(path('count'), 'number', 'integer')])],
        ),
        [consumer(path('count'), ['number'])],
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps dotted property names distinct from nested segment paths', () => {
    const before = contract(
      [],
      [
        branch(
          'item',
          'item',
          [path('metrics.latency'), path('metrics'), path('metrics', 'latency')],
          [
            declared(path('metrics.latency'), 'string'),
            declared(path('metrics', 'latency'), 'string'),
          ],
        ),
      ],
    );
    const after = contract(
      [],
      [
        branch(
          'item',
          'item',
          [path('metrics.latency'), path('metrics'), path('metrics', 'latency')],
          [
            declared(path('metrics.latency'), 'string', 'number'),
            declared(path('metrics', 'latency'), 'string', 'boolean'),
          ],
        ),
      ],
    );
    expect(
      compareModelOutputBranchTypeDrift(before, after, [
        consumer(path('metrics.latency'), ['string']),
        consumer(path('metrics', 'latency'), ['string']),
      ]).diagnostics,
    ).toEqual([
      drift('item', 'item', ['metrics', 'latency'], 'boolean'),
      drift('item', 'item', ['metrics.latency'], 'number'),
    ]);
  });

  it('matches branch identities after reordering alternatives', () => {
    const before = contract(
      [],
      [
        branch('alpha', 'alpha', [path('value')], [declared(path('value'), 'string')]),
        branch('beta', 'beta', [path('value')], [declared(path('value'), 'number')]),
      ],
    );
    const after = contract(
      [],
      [
        branch('beta', 'beta', [path('value')], [declared(path('value'), 'number')]),
        branch('alpha', 'alpha', [path('value')], [declared(path('value'), 'string', 'boolean')]),
      ],
    );
    expect(
      compareModelOutputBranchTypeDrift(before, after, [consumer(path('value'), ['string'])])
        .diagnostics,
    ).toEqual([drift('alpha', 'alpha', ['value'], 'boolean')]);
  });

  it('is inconclusive when a required retained path lacks declarations or discriminator mapping is ambiguous', () => {
    const complete = contract(
      [],
      [branch('item', 'item', [path('value')], [declared(path('value'), 'string')])],
    );
    expect(
      compareModelOutputBranchTypeDrift(
        complete,
        contract([], [branch('item', 'item', [path('value')], [])]),
        [consumer(path('value'), ['string'])],
      ).status,
    ).toBe('inconclusive');
    const ambiguous = contract(
      [],
      [
        branch('one', 'same', [path('value')], [declared(path('value'), 'string')]),
        branch('two', 'same', [path('value')], [declared(path('value'), 'string')]),
      ],
    );
    expect(
      compareModelOutputBranchTypeDrift(ambiguous, complete, [consumer(path('value'), ['string'])]),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
