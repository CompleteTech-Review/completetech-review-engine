import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_BRANCH_REQUIREMENTS_VERSION,
  compareModelOutputBranchRequirements,
} from '../src/model-output-branch-requirements.js';

const path = (...segments: string[]) => segments;
const branch = (
  id: string,
  value: string,
  requiredPaths: string[][],
  declaredPaths = requiredPaths,
) => ({
  id,
  discriminatorValue: value,
  requiredPaths,
  declaredPaths,
});
const contract = (
  unconditionalRequiredPaths: string[][],
  branches: ReturnType<typeof branch>[],
) => ({ discriminatorPath: path('kind'), unconditionalRequiredPaths, branches });
const consumer = (...segments: string[]) => path(...segments);

const loss = (branchId: string, discriminatorValue: string, consumerPath: string[]) => ({
  code: 'lost-consumer-requiredness',
  branchId,
  discriminatorPath: ['kind'],
  discriminatorValue,
  consumerPath,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard output branch requirements', () => {
  it('reports a retained branch that stops requiring a consumer field', () => {
    expect(
      compareModelOutputBranchRequirements(
        contract([], [branch('invoice', 'invoice', [path('invoiceId')])]),
        contract([], [branch('invoice', 'invoice', [])]),
        [consumer('invoiceId')],
      ),
    ).toEqual({
      validatorVersion: MODEL_OUTPUT_BRANCH_REQUIREMENTS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [loss('invoice', 'invoice', ['invoiceId'])],
    });
  });

  it('combines shared and selected branch requirements in both revisions', () => {
    const before = contract([], [branch('invoice', 'invoice', [path('id')])]);
    const movedToShared = contract([path('id')], [branch('invoice', 'invoice', [])]);
    expect(
      compareModelOutputBranchRequirements(before, movedToShared, [consumer('id')]).diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputBranchRequirements(movedToShared, before, [consumer('id')]).diagnostics,
    ).toEqual([]);
  });

  it('reports a field that remains declared but becomes optional', () => {
    expect(
      compareModelOutputBranchRequirements(
        contract([], [branch('invoice', 'invoice', [path('details'), path('details', 'code')])]),
        contract(
          [],
          [branch('invoice', 'invoice', [], [path('details'), path('details', 'code')])],
        ),
        [consumer('details', 'code')],
      ).diagnostics,
    ).toEqual([loss('invoice', 'invoice', ['details', 'code'])]);
  });

  it('does not report a path still required by another branch value', () => {
    expect(
      compareModelOutputBranchRequirements(
        contract(
          [],
          [branch('invoice', 'invoice', [path('id')]), branch('credit', 'credit', [path('id')])],
        ),
        contract([], [branch('invoice', 'invoice', []), branch('credit', 'credit', [path('id')])]),
        [consumer('id')],
      ).diagnostics,
    ).toEqual([loss('invoice', 'invoice', ['id'])]);
  });

  it('does not claim a nested consumer field required when its parent is optional', () => {
    expect(
      compareModelOutputBranchRequirements(
        contract([], [branch('invoice', 'invoice', [path('details'), path('details', 'code')])]),
        contract(
          [],
          [branch('invoice', 'invoice', [], [path('details'), path('details', 'code')])],
        ),
        [consumer('details', 'code')],
      ).diagnostics,
    ).toEqual([loss('invoice', 'invoice', ['details', 'code'])]);
    expect(
      compareModelOutputBranchRequirements(
        contract([], [branch('invoice', 'invoice', [path('details'), path('details', 'code')])]),
        contract(
          [],
          [
            branch(
              'invoice',
              'invoice',
              [path('details')],
              [path('details'), path('details', 'code')],
            ),
          ],
        ),
        [consumer('details', 'code')],
      ).diagnostics,
    ).toEqual([loss('invoice', 'invoice', ['details', 'code'])]);
  });

  it('matches explicit branch identities despite reordered alternatives', () => {
    const before = contract([], [branch('a', 'a', [path('x')]), branch('b', 'b', [path('y')])]);
    const after = contract([], [branch('b', 'b', [path('y')]), branch('a', 'a', [])]);
    expect(
      compareModelOutputBranchRequirements(before, after, [consumer('x'), consumer('y')])
        .diagnostics,
    ).toEqual([loss('a', 'a', ['x'])]);
  });

  it('orders losses by discriminator value and then consumer path', () => {
    const before = contract(
      [],
      [branch('zeta', 'zeta', [path('z'), path('a')]), branch('alpha', 'alpha', [path('z')])],
    );
    const after = contract([], [branch('alpha', 'alpha', []), branch('zeta', 'zeta', [])]);
    expect(
      compareModelOutputBranchRequirements(before, after, [consumer('z'), consumer('a')])
        .diagnostics,
    ).toEqual([
      loss('alpha', 'alpha', ['z']),
      loss('zeta', 'zeta', ['a']),
      loss('zeta', 'zeta', ['z']),
    ]);
  });

  it('ignores consumer paths absent from the before contract and rejects unknown selections', () => {
    expect(
      compareModelOutputBranchRequirements(
        contract([], [branch('a', 'a', [])]),
        contract([], [branch('a', 'a', [path('x')])]),
        [consumer('x')],
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputBranchRequirements(
        contract([], [branch('a', 'a', [path('x')])]),
        contract([], [branch('a', 'a', [])]),
        [consumer('x')],
        ['unknown'],
      ).status,
    ).toBe('inconclusive');
  });

  it('rejects overlapping discriminator values and duplicate branch identities', () => {
    const overlapping = contract([], [branch('a', 'same', [path('x')]), branch('b', 'same', [])]);
    expect(
      compareModelOutputBranchRequirements(overlapping, overlapping, [consumer('x')]),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
    const duplicate = contract([], [branch('a', 'a', []), branch('a', 'b', [])]);
    expect(compareModelOutputBranchRequirements(duplicate, duplicate, []).status).toBe(
      'inconclusive',
    );
  });
});
