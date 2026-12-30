import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksWithHeadRevalidation,
  type ShipReadyHeadRevalidationReaders,
} from '../src/shipready-head-revalidation.js';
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

function requirement(
  context: string,
  integrationId: number | null,
  rulesetId: number,
): Requirement {
  return {
    context,
    integrationId,
    rulesetId,
    rulesetSourceType: 'Repository',
    rulesetSource: 'example/project',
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

type Case = Readonly<{
  label: string;
  requirements: readonly Requirement[];
  runs: readonly Run[];
  status: 'ready' | 'blocked' | 'pending' | 'unknown';
  expected: Expected;
  bindingAfter?: ShipReadyCheckBinding;
  incomplete?: 'rules' | 'checks';
}>;

const integrationOne = requirement('Build', 101, 11);
const integrationTwo = requirement('Build', 202, 12);
const wildcard = requirement('Security', null, 13);
const sameRuleOne = requirement('Unit tests', 101, 21);
const sameRuleTwo = requirement('Unit tests', 101, 22);

const corpus: readonly Case[] = [
  {
    label: 'same context from two integrations is matched independently',
    requirements: [integrationOne, integrationTwo],
    runs: [run(1, 'Build', 101, 'success'), run(2, 'Build', 202, 'success')],
    status: 'ready',
    expected: [
      { requirement: integrationOne, status: 'passed' },
      { requirement: integrationTwo, status: 'passed' },
    ],
  },
  {
    label: 'wildcard integration requirement accepts a matching context',
    requirements: [wildcard],
    runs: [run(3, 'Security', 303, 'success')],
    status: 'ready',
    expected: [{ requirement: wildcard, status: 'passed' }],
  },
  {
    label: 'requirements from multiple rulesets retain provenance',
    requirements: [sameRuleOne, sameRuleTwo],
    runs: [run(4, 'Unit tests', 101, 'success')],
    status: 'ready',
    expected: [
      { requirement: sameRuleOne, status: 'passed' },
      { requirement: sameRuleTwo, status: 'passed' },
    ],
  },
  {
    label: 'an in-progress required run is pending',
    requirements: [integrationOne],
    runs: [run(5, 'Build', 101, 'pending')],
    status: 'pending',
    expected: [{ requirement: integrationOne, status: 'pending' }],
  },
  {
    label: 'contradictory matching runs make the requirement unknown',
    requirements: [integrationOne],
    runs: [run(6, 'Build', 101, 'success'), run(7, 'Build', 101, 'failure')],
    status: 'unknown',
    expected: [{ requirement: integrationOne, status: 'unknown' }],
  },
  {
    label: 'missing required check blocks despite unrelated success',
    requirements: [integrationOne],
    runs: [run(8, 'Docs', 101, 'success')],
    status: 'blocked',
    expected: [{ requirement: integrationOne, status: 'missing' }],
  },
  {
    label: 'a base branch change during collection makes the assessment unknown',
    requirements: [integrationOne],
    runs: [run(9, 'Build', 101, 'success')],
    status: 'unknown',
    expected: [],
    bindingAfter: { ...binding, baseBranch: 'release' },
  },
  {
    label: 'incomplete rules read remains unknown',
    requirements: [integrationOne],
    runs: [run(10, 'Build', 101, 'success')],
    status: 'unknown',
    expected: [],
    incomplete: 'rules',
  },
  {
    label: 'incomplete check inventory remains unknown',
    requirements: [integrationOne],
    runs: [run(11, 'Build', 101, 'success')],
    status: 'unknown',
    expected: [],
    incomplete: 'checks',
  },
];

function readers(testCase: Case): ShipReadyHeadRevalidationReaders {
  let bindingReads = 0;
  return {
    readBinding: vi.fn(async () => {
      bindingReads += 1;
      return bindingReads === 2 ? (testCase.bindingAfter ?? binding) : binding;
    }),
    readRules: vi.fn(async () => {
      if (testCase.incomplete === 'rules') throw new Error('incomplete synthetic rules read');
      return {
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: testCase.requirements,
      };
    }),
    readChecks: vi.fn(async () => {
      if (testCase.incomplete === 'checks') throw new Error('incomplete synthetic check read');
      return {
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs: testCase.runs,
      };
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

function byIdentity(checks: readonly { requirement: Requirement; status: string }[]) {
  return checks
    .map(({ requirement: item, status }) => [identity(item), status] as const)
    .sort(([left], [right]) => left.localeCompare(right));
}

describe('ShipReady required check reader corpus', () => {
  it.each(corpus)('$label', async (testCase) => {
    const assessment = await assessRequiredChecksWithHeadRevalidation(binding, readers(testCase));
    expect(assessment.status).toBe(testCase.status);
    expect(byIdentity(assessment.checks)).toEqual(byIdentity(testCase.expected));
  });

  it('preserves every requirement result across reader ordering permutations', async () => {
    const testCase = corpus[0]!;
    const permutations = [
      { requirements: testCase.requirements, runs: testCase.runs },
      { requirements: [...testCase.requirements].reverse(), runs: testCase.runs },
      { requirements: testCase.requirements, runs: [...testCase.runs].reverse() },
      {
        requirements: [...testCase.requirements].reverse(),
        runs: [...testCase.runs].reverse(),
      },
    ];
    const expected = byIdentity(testCase.expected);
    for (const permutation of permutations) {
      const result = await assessRequiredChecksWithHeadRevalidation(
        binding,
        readers({ ...testCase, ...permutation }),
      );
      expect(result.status).toBe(testCase.status);
      expect(byIdentity(result.checks)).toEqual(expected);
    }
  });
});
