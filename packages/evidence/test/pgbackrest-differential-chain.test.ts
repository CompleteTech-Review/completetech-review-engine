import { describe, expect, it } from 'vitest';
import {
  reviewPgBackRestDifferentialChains,
  type PgBackRestDifferentialChainInput,
} from '../src/pgbackrest-differential-chain.js';

const src = (line: number) => ({ file: 'conf/pgbackrest.conf', line });
const full = (id: string, ruleId: string, line: number, repository = 'repo1') => ({
  stanza: 'main',
  repository,
  id,
  ruleId,
  source: src(line),
});
const diff = (id: string, parentFullId: string, ruleId: string, line: number) => ({
  stanza: 'main',
  repository: 'repo1',
  id,
  parentFullId,
  ruleId,
  source: src(line),
});
const run = (overrides: Partial<PgBackRestDifferentialChainInput> = {}) =>
  reviewPgBackRestDifferentialChains({
    stanza: 'main',
    repository: 'repo1',
    inventoryPresent: true,
    inventoryComplete: true,
    retainedFulls: [full('F1', 'keep-full', 2)],
    retainedDifferentials: [diff('D1', 'F1', 'keep-diff', 8)],
    ...overrides,
  });

describe('reviewPgBackRestDifferentialChains', () => {
  it('binds several retained children to one retained parent and preserves rule/source references', () => {
    const report = run({
      retainedDifferentials: [diff('D1', 'F1', 'diff-a', 8), diff('D2', 'F1', 'diff-b', 9)],
    });
    expect(report.assessments).toMatchObject([
      {
        differentialId: 'D1',
        parentFullId: 'F1',
        status: 'parent-retained',
        policyRuleIds: ['diff-a', 'keep-full'],
      },
      {
        differentialId: 'D2',
        parentFullId: 'F1',
        status: 'parent-retained',
        policyRuleIds: ['diff-b', 'keep-full'],
      },
    ]);
    expect(report.assessments[0]?.sources).toEqual([src(2), src(8)]);
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(run()).toEqual(run());
  });

  it('does not match a same-named full in another repository', () => {
    const report = run({
      retainedFulls: [full('F1', 'other-repository-rule', 4, 'repo2')],
      retainedDifferentials: [diff('D1', 'F1', 'diff-rule', 8)],
    });
    expect(report.assessments[0]).toMatchObject({ status: 'parent-absent', parentFullId: 'F1' });
  });

  it('distinguishes an absent parent from a parent missing in incomplete inventory', () => {
    expect(run({ retainedFulls: [], inventoryComplete: true }).assessments[0]?.status).toBe(
      'parent-absent',
    );
    expect(run({ retainedFulls: [], inventoryComplete: false }).assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-inventory', 'parent-not-observed'],
    });
  });

  it('recognizes a parent retained by a different explicit policy rule', () => {
    const report = run({
      retainedFulls: [full('F1', 'other-rule', 20)],
      retainedDifferentials: [diff('D1', 'F1', 'diff-rule', 8)],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'parent-retained',
      policyRuleIds: ['diff-rule', 'other-rule'],
      sources: [src(8), src(20)],
    });
  });

  it('marks missing inventory unknown without claiming the parent is absent', () => {
    expect(
      run({
        inventoryPresent: false,
        inventoryComplete: false,
        retainedFulls: [],
        retainedDifferentials: [],
      }),
    ).toMatchObject({
      assessments: [],
      inventoryStatus: 'missing',
      uncertaintyReasons: ['missing-inventory'],
    });
  });

  it('reports contradictory parent declarations as unknown and preserves their policy refs and locations', () => {
    const report = run({
      retainedFulls: [full('F1', 'full-rule', 2), full('F2', 'full-rule-2', 3)],
      retainedDifferentials: [diff('D1', 'F1', 'diff-rule', 8), diff('D1', 'F2', 'diff-rule-2', 9)],
    });
    expect(report.assessments).toHaveLength(1);
    expect(report.assessments[0]).toMatchObject({
      differentialId: 'D1',
      status: 'unknown',
      uncertaintyReasons: ['contradictory-ancestry'],
      parentFullIds: ['F1', 'F2'],
      policyRuleIds: ['diff-rule', 'diff-rule-2'],
      sources: [src(8), src(9)],
    });
  });

  it('rejects malformed and over-limit normalized inputs without mutation', () => {
    const input = {
      stanza: 'main',
      repository: 'repo1',
      inventoryPresent: true,
      inventoryComplete: true,
      retainedFulls: [full('F1', 'rule', 2)],
      retainedDifferentials: [diff('D1', 'F1', 'rule', 8)],
    } satisfies PgBackRestDifferentialChainInput;
    const snapshot = structuredClone(input);
    expect(() => run({ stanza: '../bad' })).toThrow(/^invalid normalized input$/);
    expect(() =>
      reviewPgBackRestDifferentialChains({
        ...input,
        retainedDifferentials: Array(10001).fill(input.retainedDifferentials[0]),
      }),
    ).toThrow(/^invalid normalized input$/);
    expect(input).toEqual(snapshot);
  });
});
