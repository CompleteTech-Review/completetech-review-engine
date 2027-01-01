import { describe, expect, it } from 'vitest';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
  type ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const binding: ShipReadyCheckBinding = {
  installationId: 7,
  repositoryId: 42,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

type Requirement = BaseBranchRulesProjection['requirements'][number];
type Run = CheckInventory['runs'][number];
type Expected = Readonly<{ requirement: Requirement; status: string }>[];
type CorpusCase = Readonly<{
  label: string;
  requirements: readonly Requirement[];
  runs: readonly Run[];
  status: 'ready' | 'blocked' | 'pending' | 'unknown';
  expected: Expected;
  rulesAfter?: readonly Requirement[];
}>;

function requirement(
  context: string,
  integrationId: number | null,
  rulesetId: number,
): Requirement {
  return {
    context,
    integrationId,
    rulesetId,
    rulesetSourceType: rulesetId === 20 ? 'Organization' : 'Repository',
    rulesetSource: rulesetId === 20 ? 'example' : 'example/project',
  };
}

function run(
  id: number,
  name: string,
  appId: number,
  state: 'success' | 'failure' | 'pending',
): Run {
  return {
    id,
    name,
    appId,
    headSha: binding.headSha,
    status: state === 'pending' ? 'in_progress' : 'completed',
    conclusion: state === 'pending' ? null : state,
  };
}

const scopedBuild = requirement('Build', 101, 11);
const unrestrictedBuild = requirement('Build', null, 20);
const requiredLint = requirement('Lint', 202, 12);

const corpus: readonly CorpusCase[] = [
  {
    label: 'same name scoped and unrestricted requirements retain separate provenance',
    requirements: [scopedBuild, unrestrictedBuild],
    runs: [run(1, 'Build', 101, 'success')],
    status: 'ready',
    expected: [
      { requirement: scopedBuild, status: 'passed' },
      { requirement: unrestrictedBuild, status: 'passed' },
    ],
  },
  {
    label: 'two agreeing terminal reruns pass each matching requirement',
    requirements: [scopedBuild, unrestrictedBuild],
    runs: [run(2, 'Build', 101, 'success'), run(3, 'Build', 101, 'success')],
    status: 'ready',
    expected: [
      { requirement: scopedBuild, status: 'passed' },
      { requirement: unrestrictedBuild, status: 'passed' },
    ],
  },
  {
    label: 'pending rerun alongside success is unknown for both requirements',
    requirements: [scopedBuild, unrestrictedBuild],
    runs: [run(4, 'Build', 101, 'success'), run(5, 'Build', 101, 'pending')],
    status: 'unknown',
    expected: [
      { requirement: scopedBuild, status: 'unknown' },
      { requirement: unrestrictedBuild, status: 'unknown' },
    ],
  },
  {
    label: 'conflicting terminal reruns are unknown',
    requirements: [scopedBuild, unrestrictedBuild],
    runs: [run(6, 'Build', 101, 'success'), run(7, 'Build', 101, 'failure')],
    status: 'unknown',
    expected: [
      { requirement: scopedBuild, status: 'unknown' },
      { requirement: unrestrictedBuild, status: 'unknown' },
    ],
  },
  {
    label: 'missing required integration and a separate failed requirement both block',
    requirements: [scopedBuild, unrestrictedBuild, requiredLint],
    runs: [run(8, 'Build', 303, 'success'), run(9, 'Lint', 202, 'failure')],
    status: 'blocked',
    expected: [
      { requirement: scopedBuild, status: 'missing' },
      { requirement: unrestrictedBuild, status: 'passed' },
      { requirement: requiredLint, status: 'failed' },
    ],
  },
  {
    label: 'duplicate run IDs invalidate the inventory',
    requirements: [scopedBuild, unrestrictedBuild],
    runs: [run(10, 'Build', 101, 'success'), run(10, 'Build', 101, 'success')],
    status: 'unknown',
    expected: [],
  },
  {
    label: 'a mid-read rules change discards all collected evidence',
    requirements: [scopedBuild, unrestrictedBuild],
    runs: [run(11, 'Build', 101, 'success')],
    rulesAfter: [scopedBuild],
    status: 'unknown',
    expected: [],
  },
];

function rulesSnapshot(requirements: readonly Requirement[]): ShipReadyRuleSnapshot {
  return {
    complete: true,
    value: { repositoryId: binding.repositoryId, baseBranch: binding.baseBranch, requirements },
  };
}

function readers(testCase: CorpusCase): ShipReadyRuleRevalidationReaders {
  let rulesReads = 0;
  return {
    readBinding: async () => ({ ...binding }),
    readRules: async () => {
      rulesReads += 1;
      return rulesSnapshot(
        rulesReads === 2 ? (testCase.rulesAfter ?? testCase.requirements) : testCase.requirements,
      );
    },
    readChecks: async () => ({
      installationId: binding.installationId,
      repositoryId: binding.repositoryId,
      headSha: binding.headSha,
      runs: testCase.runs,
    }),
  };
}

function identity(entry: Requirement): string {
  return JSON.stringify([
    entry.context,
    entry.integrationId,
    entry.rulesetId,
    entry.rulesetSourceType,
    entry.rulesetSource,
  ]);
}

function byIdentity(checks: Expected) {
  return checks
    .map(({ requirement: item, status }) => [identity(item), status] as const)
    .sort(([left], [right]) => left.localeCompare(right));
}

describe('ShipReady required check rerun matrix', () => {
  it.each(corpus)('$label', async (testCase) => {
    const assessment = await assessRequiredChecksWithRuleRevalidation(binding, readers(testCase));
    expect(assessment.status).toBe(testCase.status);
    expect(byIdentity(assessment.checks)).toEqual(byIdentity(testCase.expected));
  });

  it('keeps the decision and each provenance classification stable across input order', async () => {
    const testCase = corpus[1]!;
    for (const requirements of [testCase.requirements, [...testCase.requirements].reverse()]) {
      for (const runs of [testCase.runs, [...testCase.runs].reverse()]) {
        const assessment = await assessRequiredChecksWithRuleRevalidation(
          binding,
          readers({ ...testCase, requirements, runs }),
        );
        expect(assessment.status).toBe(testCase.status);
        expect(byIdentity(assessment.checks)).toEqual(byIdentity(testCase.expected));
      }
    }
  });
});
