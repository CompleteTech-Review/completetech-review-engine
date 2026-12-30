import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecks,
  type BaseBranchRulesProjection,
  type CheckInventory,
} from '../src/required-checks.js';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
} from '../src/shipready-rule-revalidation.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';

type Requirement = BaseBranchRulesProjection['requirements'][number];
type Run = CheckInventory['runs'][number];
type CheckStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unknown';
type OverallStatus = 'ready' | 'blocked' | 'pending' | 'unknown';

type ExpectedCheck = Readonly<{
  requirement: Requirement;
  status: CheckStatus;
}>;

type CorpusCase = Readonly<{
  id: string;
  description: string;
  requirementsBefore: readonly Requirement[];
  requirementsAfter: readonly Requirement[];
  runs: readonly Run[];
  expected: Readonly<{
    status: OverallStatus;
    checks: readonly ExpectedCheck[];
  }>;
}>;

type Corpus = Readonly<{
  schemaVersion: 1;
  corpus: string;
  description: string;
  binding: ShipReadyCheckBinding;
  cases: readonly CorpusCase[];
}>;

const corpusPath = new URL(
  '../../../fixtures/evaluation/shipready-overlapping-rules-v1/corpus.json',
  import.meta.url,
);

function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

const corpus = loadCorpus();

function requirementProvenanceKey(entry: Requirement): string {
  return JSON.stringify([
    entry.context,
    entry.integrationId,
    entry.rulesetId,
    entry.rulesetSourceType,
    entry.rulesetSource,
  ]);
}

function normalizeChecks(checks: readonly ExpectedCheck[]) {
  return checks
    .map(({ requirement, status }) => ({
      provenance: requirementProvenanceKey(requirement),
      requirement,
      status,
    }))
    .sort((left, right) => left.provenance.localeCompare(right.provenance));
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += 1) {
    const head = items[index]!;
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
}

function createReaders(
  binding: ShipReadyCheckBinding,
  requirementsBefore: readonly Requirement[],
  requirementsAfter: readonly Requirement[],
  runs: readonly Run[],
): ShipReadyRuleRevalidationReaders {
  let rulesReads = 0;
  return {
    readBinding: vi.fn(async () => ({ ...binding })),
    readRules: vi.fn(async () => {
      rulesReads += 1;
      return {
        complete: true as const,
        value: {
          repositoryId: binding.repositoryId,
          baseBranch: binding.baseBranch,
          requirements: rulesReads === 1 ? requirementsBefore : requirementsAfter,
        },
      };
    }),
    readChecks: vi.fn(async () => ({
      installationId: binding.installationId,
      repositoryId: binding.repositoryId,
      headSha: binding.headSha,
      runs,
    })),
  };
}

describe('ShipReady overlapping rules golden corpus', () => {
  it('defines unique overlapping cases combining one wildcard and two pinned requirements on the same context', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.cases.length).toBeGreaterThanOrEqual(6);
    expect(new Set(corpus.cases.map((entry) => entry.id)).size).toBe(corpus.cases.length);

    for (const entry of corpus.cases) {
      expect(entry.requirementsBefore).toHaveLength(3);
      const contexts = new Set(entry.requirementsBefore.map((req) => req.context));
      expect(contexts.size).toBe(1);
      const wildcards = entry.requirementsBefore.filter((req) => req.integrationId === null);
      const pinned = entry.requirementsBefore.filter((req) => req.integrationId !== null);
      expect(wildcards).toHaveLength(1);
      expect(pinned).toHaveLength(2);
      expect(new Set(pinned.map((req) => req.integrationId)).size).toBe(2);
      expect(new Set(entry.requirementsBefore.map((req) => req.rulesetId)).size).toBe(3);
    }
  });

  it.each(corpus.cases)(
    '$id matches expected overall status, per-requirement labels, and ruleset provenance',
    async (entry) => {
      const readers = createReaders(
        corpus.binding,
        entry.requirementsBefore,
        entry.requirementsAfter,
        entry.runs,
      );

      const revalidated = await assessRequiredChecksWithRuleRevalidation(corpus.binding, readers);

      const rulesStable =
        entry.requirementsBefore.length === entry.requirementsAfter.length &&
        entry.requirementsBefore.every((req) =>
          entry.requirementsAfter.some(
            (other) => requirementProvenanceKey(req) === requirementProvenanceKey(other),
          ),
        );

      expect(revalidated.status).toBe(entry.expected.status);
      expect(normalizeChecks(revalidated.checks)).toEqual(normalizeChecks(entry.expected.checks));
      expect(readers.readBinding).toHaveBeenCalledTimes(rulesStable ? 2 : 1);
      expect(readers.readRules).toHaveBeenCalledTimes(2);
      expect(readers.readChecks).toHaveBeenCalledTimes(1);

      if (rulesStable) {
        const direct = assessRequiredChecks(
          corpus.binding,
          {
            complete: true,
            value: {
              repositoryId: corpus.binding.repositoryId,
              baseBranch: corpus.binding.baseBranch,
              requirements: entry.requirementsBefore,
            },
          },
          {
            complete: true,
            value: {
              installationId: corpus.binding.installationId,
              repositoryId: corpus.binding.repositoryId,
              headSha: corpus.binding.headSha,
              runs: entry.runs,
            },
          },
        );
        expect(direct.status).toBe(entry.expected.status);
        expect(normalizeChecks(direct.checks)).toEqual(normalizeChecks(entry.expected.checks));
      } else {
        expect(revalidated.status).toBe('unknown');
        expect(revalidated.status).not.toBe('ready');
        expect(revalidated.checks).toEqual([]);
      }
    },
  );

  it('keeps every requirement and overall assessment identical across all permutations of rules and runs', async () => {
    for (const entry of corpus.cases) {
      const expectedNormalized = normalizeChecks(entry.expected.checks);
      const beforePermutations = permutations(entry.requirementsBefore);
      const afterPermutations = permutations(entry.requirementsAfter);
      const runPermutations = permutations(entry.runs);

      for (const reqBefore of beforePermutations) {
        for (const runOrder of runPermutations) {
          const reqAfter =
            entry.requirementsBefore.length === entry.requirementsAfter.length &&
            entry.requirementsBefore.every((req) =>
              entry.requirementsAfter.some(
                (other) => requirementProvenanceKey(req) === requirementProvenanceKey(other),
              ),
            )
              ? afterPermutations[0]!
              : entry.requirementsAfter;

          const readers = createReaders(corpus.binding, reqBefore, reqAfter, runOrder);
          const result = await assessRequiredChecksWithRuleRevalidation(corpus.binding, readers);
          expect(result.status).toBe(entry.expected.status);
          expect(normalizeChecks(result.checks)).toEqual(expectedNormalized);
        }
      }
    }
  });

  it('keeps unknown assessments distinct from success even when every producer succeeds before drift', async () => {
    const passingControl = corpus.cases.find((entry) => entry.id === 'all-producers-pass-control')!;
    const wildcardDrift = corpus.cases.find(
      (entry) => entry.id === 'wildcard-ruleset-disappears-when-runs-pass',
    )!;
    const mixedAmbiguity = corpus.cases.find(
      (entry) => entry.id === 'wildcard-ambiguous-pinned-determinate',
    )!;

    const controlResult = await assessRequiredChecksWithRuleRevalidation(
      corpus.binding,
      createReaders(
        corpus.binding,
        passingControl.requirementsBefore,
        passingControl.requirementsAfter,
        passingControl.runs,
      ),
    );
    const driftResult = await assessRequiredChecksWithRuleRevalidation(
      corpus.binding,
      createReaders(
        corpus.binding,
        wildcardDrift.requirementsBefore,
        wildcardDrift.requirementsAfter,
        wildcardDrift.runs,
      ),
    );
    const ambiguityResult = await assessRequiredChecksWithRuleRevalidation(
      corpus.binding,
      createReaders(
        corpus.binding,
        mixedAmbiguity.requirementsBefore,
        mixedAmbiguity.requirementsAfter,
        mixedAmbiguity.runs,
      ),
    );

    expect(controlResult.status).toBe('ready');
    expect(controlResult.checks.every((check) => check.status === 'passed')).toBe(true);

    expect(driftResult.status).toBe('unknown');
    expect(driftResult.status).not.toBe('ready');
    expect(driftResult.checks).toEqual([]);

    expect(ambiguityResult.status).toBe('unknown');
    expect(ambiguityResult.status).not.toBe('ready');
    expect(ambiguityResult.checks.some((check) => check.status === 'unknown')).toBe(true);
  });
});
