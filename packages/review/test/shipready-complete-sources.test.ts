import { describe, expect, it } from 'vitest';
import {
  assessRequiredChecks,
  type BaseBranchRulesProjection,
  type CheckInventory,
} from '../src/required-checks.js';

const scope = { installationId: 1, repositoryId: 2, baseBranch: 'main', headSha: 'a'.repeat(40) };
const requirement = {
  context: 'ci/test',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};
const otherRequirement = {
  context: 'ci/lint',
  integrationId: null,
  rulesetId: 4,
  rulesetSourceType: 'Organization',
  rulesetSource: 'org',
};
const rulesValue: BaseBranchRulesProjection = {
  repositoryId: 2,
  baseBranch: 'main',
  requirements: [requirement],
};
const emptyRulesValue: BaseBranchRulesProjection = {
  repositoryId: 2,
  baseBranch: 'main',
  requirements: [],
};
const matchingSuccessRun = {
  id: 1,
  appId: 10,
  name: 'ci/test',
  headSha: scope.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};
const inventoryValue = (runs: CheckInventory['runs']): CheckInventory => ({
  installationId: 1,
  repositoryId: 2,
  headSha: scope.headSha,
  runs,
});
const completeRules = (value: BaseBranchRulesProjection = rulesValue) => ({
  complete: true as const,
  value,
});
const completeChecks = (runs: CheckInventory['runs']) => ({
  complete: true as const,
  value: inventoryValue(runs),
});

const malformedCompleteness: readonly {
  label: string;
  apply: <T>(value: T) => unknown;
}[] = [
  { label: 'string "true"', apply: (value) => ({ complete: 'true', value }) },
  { label: 'string "false"', apply: (value) => ({ complete: 'false', value }) },
  { label: 'string "1"', apply: (value) => ({ complete: '1', value }) },
  { label: 'number 1', apply: (value) => ({ complete: 1, value }) },
  { label: 'number 0', apply: (value) => ({ complete: 0, value }) },
  { label: 'number 2', apply: (value) => ({ complete: 2, value }) },
  { label: 'absent complete flag', apply: (value) => ({ value }) },
  { label: 'boolean false', apply: (value) => ({ complete: false, value }) },
  { label: 'boolean false without value', apply: () => ({ complete: false }) },
];

type RulesInput = Parameters<typeof assessRequiredChecks>[1];
type ChecksInput = Parameters<typeof assessRequiredChecks>[2];

describe('assessRequiredChecks complete source envelopes', () => {
  describe('rejects non-true completeness flags for rulesSource', () => {
    it.each(
      malformedCompleteness.flatMap((entry) => [
        {
          caseLabel: `${entry.label} with matching successful run`,
          rules: entry.apply(rulesValue),
          checks: completeChecks([matchingSuccessRun]),
        },
        {
          caseLabel: `${entry.label} with empty rules projection and empty inventory`,
          rules: entry.apply(emptyRulesValue),
          checks: completeChecks([]),
        },
        {
          caseLabel: `${entry.label} with non-empty rules projection and empty inventory`,
          rules: entry.apply(rulesValue),
          checks: completeChecks([]),
        },
      ]),
    )('returns unknown with no checks for $caseLabel', ({ rules, checks }) => {
      expect(assessRequiredChecks(scope, rules as RulesInput, checks)).toEqual({
        status: 'unknown',
        checks: [],
      });
    });
  });

  describe('rejects non-true completeness flags for checksSource', () => {
    it.each(
      malformedCompleteness.flatMap((entry) => [
        {
          caseLabel: `${entry.label} with matching successful run`,
          rules: completeRules(rulesValue),
          checks: entry.apply(inventoryValue([matchingSuccessRun])),
        },
        {
          caseLabel: `${entry.label} with empty inventory and required check`,
          rules: completeRules(rulesValue),
          checks: entry.apply(inventoryValue([])),
        },
        {
          caseLabel: `${entry.label} with empty inventory and empty rules projection`,
          rules: completeRules(emptyRulesValue),
          checks: entry.apply(inventoryValue([])),
        },
      ]),
    )('returns unknown with no checks for $caseLabel', ({ rules, checks }) => {
      expect(assessRequiredChecks(scope, rules, checks as ChecksInput)).toEqual({
        status: 'unknown',
        checks: [],
      });
    });
  });

  it('preserves failed and missing checks, integration IDs and ruleset provenance for complete sources', () => {
    const failedRequirement = {
      context: 'ci/build',
      integrationId: 20,
      rulesetId: 7,
      rulesetSourceType: 'Repository',
      rulesetSource: 'org/repo',
    };
    const missingRequirement = {
      context: 'ci/security',
      integrationId: 30,
      rulesetId: 8,
      rulesetSourceType: 'Organization',
      rulesetSource: 'org',
    };

    const result = assessRequiredChecks(
      scope,
      completeRules({
        repositoryId: 2,
        baseBranch: 'main',
        requirements: [failedRequirement, missingRequirement, otherRequirement],
      }),
      completeChecks([
        { ...matchingSuccessRun, id: 1, name: 'ci/build', appId: 20, conclusion: 'failure' },
        { ...matchingSuccessRun, id: 2, name: 'ci/build', appId: 99, conclusion: 'success' },
        { ...matchingSuccessRun, id: 3, name: 'ci/security', appId: 99, conclusion: 'success' },
        { ...matchingSuccessRun, id: 4, name: 'ci/lint', appId: 55, conclusion: 'success' },
      ]),
    );

    expect(result).toEqual({
      status: 'blocked',
      checks: [
        { requirement: failedRequirement, status: 'failed' },
        { requirement: missingRequirement, status: 'missing' },
        { requirement: otherRequirement, status: 'passed' },
      ],
    });
  });

  it('reports overall unknown while preserving known blockers in a valid mixed set', () => {
    const unknownRequirement = {
      context: 'ci/custom',
      integrationId: 10,
      rulesetId: 5,
      rulesetSourceType: 'Repository',
      rulesetSource: 'org/repo',
    };
    const missingRequirement = {
      context: 'ci/missing',
      integrationId: 12,
      rulesetId: 6,
      rulesetSourceType: 'Organization',
      rulesetSource: 'org',
    };

    const result = assessRequiredChecks(
      scope,
      completeRules({
        repositoryId: 2,
        baseBranch: 'main',
        requirements: [unknownRequirement, missingRequirement, requirement],
      }),
      completeChecks([
        {
          ...matchingSuccessRun,
          id: 1,
          name: 'ci/custom',
          appId: 10,
          conclusion: 'unrecognized_conclusion',
        },
        { ...matchingSuccessRun, id: 2, name: 'ci/test', appId: 10, conclusion: 'failure' },
      ]),
    );

    expect(result).toEqual({
      status: 'unknown',
      checks: [
        { requirement: unknownRequirement, status: 'unknown' },
        { requirement: missingRequirement, status: 'missing' },
        { requirement, status: 'failed' },
      ],
    });
  });
});
