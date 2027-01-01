import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroHookFailurePolicy,
  type VeleroFailurePolicyHook,
  type VeleroHookFailurePolicyInput,
  type VeleroHookFailurePolicyWitness,
} from '../src/velero-hook-failure-policy.js';

const hook = (overrides: Partial<VeleroFailurePolicyHook> = {}): VeleroFailurePolicyHook => ({
  hookId: 'flush',
  phase: 'pre',
  namespace: 'team-a',
  resourceKind: 'Deployment',
  resourceName: 'api',
  containerName: 'app',
  failurePolicy: 'fail',
  selectorCoverage: 'complete',
  ...overrides,
});
const compare = (
  baseHooks: VeleroFailurePolicyHook[],
  headHooks: VeleroFailurePolicyHook[],
  complete = true,
) =>
  reviewVeleroHookFailurePolicy({
    base: { revision: 'r1', complete, hooks: baseHooks },
    head: { revision: 'r2', complete, hooks: headHooks },
  });

type CorpusCase = VeleroHookFailurePolicyInput & {
  id: string;
  expected: VeleroHookFailurePolicyWitness[];
  unscored?: string;
};
type Corpus = { schemaVersion: number; corpusId: string; cases: CorpusCase[] };
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/velero-hook-failure-policy-v1/corpus.json',
    import.meta.url,
  ),
);
const witnessKey = (w: VeleroHookFailurePolicyWitness) =>
  JSON.stringify([
    w.hookId,
    w.phase,
    w.namespace,
    w.resourceKind,
    w.resourceName,
    w.containerName,
    w.before,
    w.after,
  ]);
function score(
  expected: readonly VeleroHookFailurePolicyWitness[],
  actual: readonly VeleroHookFailurePolicyWitness[],
) {
  const remaining = expected.map(witnessKey);
  let truePositives = 0;
  for (const item of actual) {
    const i = remaining.indexOf(witnessKey(item));
    if (i >= 0) {
      truePositives++;
      remaining.splice(i, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}

describe('reviewVeleroHookFailurePolicy', () => {
  it('attributes a changed policy to each selected container with stable bindings', () => {
    const report = compare(
      [hook(), hook({ containerName: 'sidecar' }), hook({ namespace: 'team-b' })],
      [
        hook({ failurePolicy: 'continue' }),
        hook({ containerName: 'sidecar', failurePolicy: 'continue' }),
        hook({ namespace: 'team-b' }),
      ],
    );
    expect(report.assessments.map(({ witness }) => witness?.containerName)).toEqual([
      'app',
      'sidecar',
    ]);
    expect(report.assessments[0]).toMatchObject({
      status: 'changed',
      evidenceLevel: 'model_inferred',
      witness: {
        namespace: 'team-a',
        resourceKind: 'Deployment',
        resourceName: 'api',
        before: 'fail',
        after: 'continue',
      },
    });
    expect(report.agentId).toBe('recovery-guard');
  });

  it('is namespace scoped, order independent, and ignores an unaffected post hook', () => {
    const post = hook({ hookId: 'cleanup', phase: 'post' });
    const changed = hook({ failurePolicy: 'continue' });
    expect(compare([hook(), post], [post, changed]).assessments).toHaveLength(1);
    expect(
      compare(
        [hook(), hook({ namespace: 'team-b' })],
        [hook({ failurePolicy: 'continue' }), hook({ namespace: 'team-b' })],
      ).assessments,
    ).toHaveLength(1);
  });

  it('separates vanished hooks, incomplete selector coverage, unknown defaults, and changed bindings', () => {
    expect(compare([hook()], []).assessments[0]).toMatchObject({ status: 'vanished' });
    expect(
      compare([hook()], [hook({ failurePolicy: 'continue', selectorCoverage: 'partial' })])
        .assessments[0],
    ).toMatchObject({ status: 'unknown', reason: 'incomplete-selector-coverage' });
    expect(
      compare([hook({ failurePolicy: 'unknown' })], [hook({ failurePolicy: 'continue' })])
        .assessments[0],
    ).toMatchObject({ status: 'unknown', reason: 'unknown-default' });
    expect(
      compare([hook()], [hook({ containerName: 'renamed', failurePolicy: 'continue' })])
        .assessments[0],
    ).toMatchObject({ status: 'unknown', reason: 'binding-changed' });
    expect(
      compare([hook()], [hook({ failurePolicy: 'continue' })], false).assessments[0],
    ).toMatchObject({ status: 'unknown', reason: 'incomplete-inventory' });
  });

  it('marks duplicate hook identities ambiguous and validates bounds and normalized input', () => {
    expect(
      compare([hook(), hook()], [hook({ failurePolicy: 'continue' })]).assessments[0],
    ).toMatchObject({ status: 'unknown', reason: 'ambiguous-identity' });
    expect(() => compare([hook({ namespace: 'bad namespace' })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        Array.from({ length: 1001 }, () => hook()),
        [],
      ),
    ).toThrow('invalid normalized input');
  });

  it('replays independently labeled corpus cases and keeps unknowns outside exact-witness scores', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('velero-hook-failure-policy-v1');
    const scored = corpus.cases.filter((item) => !item.unscored);
    const expected = scored.flatMap((item) => item.expected);
    const actual = scored.flatMap((item) =>
      reviewVeleroHookFailurePolicy(item).assessments.flatMap((assessment) =>
        assessment.witness ? [assessment.witness] : [],
      ),
    );
    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    for (const item of corpus.cases.filter((entry) => entry.unscored)) {
      expect(reviewVeleroHookFailurePolicy(item).assessments).toMatchObject([
        { status: 'unknown', reason: item.unscored },
      ]);
    }
    expect(score([], [])).toMatchObject({ precision: null, recall: null });
  });
});
