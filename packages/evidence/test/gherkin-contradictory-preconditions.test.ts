import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinContradictoryPreconditions,
  type GherkinPreconditionSnapshot,
} from '../src/gherkin-contradictory-preconditions.js';

const req = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-4' };
const row = (
  id: string,
  line: number,
  assignments: GherkinPreconditionSnapshot['rows'][number]['assignments'],
) => ({
  id,
  line,
  name: 'account state',
  substitutions: { account: 'acct-7', state: 'closed' },
  assignments,
  references: [req],
});
const assign = (
  scope: 'feature_background' | 'rule_background' | 'scenario',
  value: string,
  line: number,
  fact = 'account <account> status',
) => ({
  fact,
  value,
  scope,
  line,
  references: [req],
});
const snapshot = (
  rows: GherkinPreconditionSnapshot['rows'],
  complete = true,
): GherkinPreconditionSnapshot => ({ rows, complete });

describe('Gherkin contradictory preconditions', () => {
  it('reports a newly conflicting feature Background assignment on just the affected expanded row', () => {
    const before = snapshot([
      row('outline:examples:row-1', 20, [
        assign('feature_background', 'open', 3),
        assign('scenario', 'open', 12),
      ]),
    ]);
    const after = snapshot([
      row('outline:examples:row-1', 20, [
        assign('feature_background', 'open', 3),
        assign('scenario', 'open', 12),
      ]),
      row('outline:examples:row-2', 21, [
        assign('feature_background', 'open', 3),
        assign('scenario', '<state>', 13),
      ]),
    ]);
    const result = analyzeGherkinContradictoryPreconditions({
      path: 'features/accounts.feature',
      before,
      after,
      correspondenceComplete: true,
    });
    expect(result.conflicts).toEqual([
      {
        path: 'features/accounts.feature',
        rowId: 'outline:examples:row-2',
        line: 21,
        name: 'account state',
        fact: 'account acct-7 status',
        inherited: { scope: 'feature_background', value: 'open', line: 3, references: [req] },
        declared: { value: 'closed', line: 13, references: [req] },
        references: [req],
      },
    ]);
  });

  it('finds Rule Background conflicts, but ignores equal assignments and unrelated facts', () => {
    const result = analyzeGherkinContradictoryPreconditions({
      path: 'features/rules.feature',
      before: snapshot([]),
      after: snapshot([
        row('row-a', 40, [
          assign('rule_background', 'open', 8),
          assign('scenario', 'closed', 33),
          assign('scenario', 'blue', 34, 'account <account> color'),
        ]),
      ]),
      correspondenceComplete: true,
    });
    expect(
      result.conflicts.map((conflict) => [
        conflict.fact,
        conflict.inherited.scope,
        conflict.declared.value,
      ]),
    ).toEqual([['account acct-7 status', 'rule_background', 'closed']]);
  });

  it('treats missing substitutions as unknown and excludes ordered setup transitions', () => {
    const result = analyzeGherkinContradictoryPreconditions({
      path: 'features/unknown.feature',
      before: snapshot([]),
      after: snapshot([
        row('row-a', 8, [
          assign('feature_background', '<missing>', 2),
          assign('scenario', 'yes', 5),
          { ...assign('scenario', 'no', 6), fact: 'account status' },
        ]),
      ]),
      correspondenceComplete: true,
    });
    expect(result.conflicts).toEqual([]);
  });

  it('returns inconclusive when parsing or row correspondence is incomplete', () => {
    expect(
      analyzeGherkinContradictoryPreconditions({
        path: 'features/a.feature',
        before: snapshot([], false),
        after: snapshot([]),
        correspondenceComplete: true,
      }),
    ).toMatchObject({ status: 'inconclusive', conflicts: [] });
    expect(
      analyzeGherkinContradictoryPreconditions({
        path: 'features/a.feature',
        before: snapshot([]),
        after: snapshot([]),
        correspondenceComplete: false,
      }),
    ).toMatchObject({ status: 'inconclusive', conflicts: [] });
  });
});
