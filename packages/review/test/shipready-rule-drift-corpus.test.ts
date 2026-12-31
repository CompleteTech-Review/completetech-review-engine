import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
} from '../src/shipready-rule-revalidation.js';
import type { BaseBranchRulesProjection } from '../src/required-checks.js';

type Requirement = BaseBranchRulesProjection['requirements'][number];
type AssessmentStatus = 'ready' | 'blocked' | 'pending' | 'unknown';
type CheckStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unknown';

type Assessment = Readonly<{
  status: AssessmentStatus;
  checks: readonly Readonly<{
    requirement: Requirement;
    status: CheckStatus;
  }>[];
}>;

const bindingSchema = z.object({
  installationId: z.number().int().positive(),
  repositoryId: z.number().int().positive(),
  baseBranch: z.string().min(1),
  headSha: z.string().regex(/^[0-9a-f]{40}$/u),
});

const requirementSchema = z.object({
  context: z.string().min(1),
  integrationId: z.number().int().positive().nullable(),
  rulesetId: z.number().int().positive(),
  rulesetSourceType: z.string().min(1),
  rulesetSource: z.string().min(1),
});

const rulesSnapshotSchema = z.discriminatedUnion('complete', [
  z.object({
    complete: z.literal(true),
    value: z.object({
      repositoryId: z.number().int().positive(),
      baseBranch: z.string().min(1),
      requirements: z.array(requirementSchema),
    }),
  }),
  z.object({
    complete: z.literal(false),
  }),
]);

const runSchema = z.object({
  id: z.number().int().positive(),
  appId: z.number().int().positive(),
  name: z.string().min(1),
  headSha: z.string().regex(/^[0-9a-f]{40}$/u),
  status: z.enum(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']),
  conclusion: z.string().min(1).nullable(),
});

const checksSchema = z.object({
  installationId: z.number().int().positive(),
  repositoryId: z.number().int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/u),
  runs: z.array(runSchema),
});

const expectedSchema = z.object({
  status: z.enum(['ready', 'blocked', 'pending', 'unknown']),
  checks: z.array(
    z.object({
      requirement: requirementSchema,
      status: z.enum(['passed', 'failed', 'pending', 'missing', 'unknown']),
    }),
  ),
});

const corpusCaseSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  binding: bindingSchema,
  bindingAfter: bindingSchema.optional(),
  beforeRules: rulesSnapshotSchema,
  afterRules: rulesSnapshotSchema,
  checks: checksSchema,
  expected: expectedSchema,
});

const corpusSchema = z.object({
  schemaVersion: z.literal(1),
  corpusId: z.literal('shipready-rule-drift-corpus-v1'),
  scope: z.string().min(1),
  cases: z.array(corpusCaseSchema).min(1),
});

type CorpusCase = z.infer<typeof corpusCaseSchema>;
type CorpusLabel = Readonly<{ caseId: string; expected: Assessment }>;

type ScoreSummary = Readonly<{
  total: number;
  matched: number;
  mismatched: number;
  falseReadyCount: number;
  falseReadyCaseIds: readonly string[];
  mismatchedCaseIds: readonly string[];
}>;

const corpusPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/evaluation/shipready-rule-drift-corpus-v1/corpus.json',
);

const corpus = corpusSchema.parse(JSON.parse(readFileSync(corpusPath, 'utf8')));

function requirementIdentity(entry: Requirement): string {
  return JSON.stringify([
    entry.context,
    entry.integrationId,
    entry.rulesetId,
    entry.rulesetSourceType,
    entry.rulesetSource,
  ]);
}

function normalizedChecks(assessment: Assessment): string[] {
  return assessment.checks
    .map(({ requirement, status }) => JSON.stringify([requirementIdentity(requirement), status]))
    .sort((left, right) => left.localeCompare(right));
}

function assessmentsEqual(expected: Assessment, actual: Assessment): boolean {
  if (expected.status !== actual.status) return false;
  const expectedChecks = normalizedChecks(expected);
  const actualChecks = normalizedChecks(actual);
  if (expectedChecks.length !== actualChecks.length) return false;
  return expectedChecks.every((entry, index) => entry === actualChecks[index]);
}

function scoreRuleDriftCorpus(
  caseIds: readonly string[],
  labels: readonly CorpusLabel[],
  actualById: ReadonlyMap<string, Assessment>,
): ScoreSummary {
  const uniqueCaseIds = new Set<string>();
  for (const caseId of caseIds) {
    if (uniqueCaseIds.has(caseId)) {
      throw new Error(`Duplicate corpus case id: ${caseId}`);
    }
    uniqueCaseIds.add(caseId);
  }

  const labelById = new Map<string, Assessment>();
  for (const label of labels) {
    if (labelById.has(label.caseId)) {
      throw new Error(`Duplicate label for case id: ${label.caseId}`);
    }
    labelById.set(label.caseId, label.expected);
  }

  const missingLabels = [...uniqueCaseIds].filter((caseId) => !labelById.has(caseId));
  if (missingLabels.length > 0) {
    throw new Error(`Missing labels for corpus cases: ${missingLabels.join(', ')}`);
  }

  const unusedLabels = [...labelById.keys()].filter((caseId) => !uniqueCaseIds.has(caseId));
  if (unusedLabels.length > 0) {
    throw new Error(`Unused labels with no matching corpus case: ${unusedLabels.join(', ')}`);
  }

  let matched = 0;
  const mismatchedCaseIds: string[] = [];
  const falseReadyCaseIds: string[] = [];

  for (const caseId of uniqueCaseIds) {
    const expected = labelById.get(caseId)!;
    const actual = actualById.get(caseId);
    if (!actual) {
      throw new Error(`Missing actual assessment for corpus case: ${caseId}`);
    }
    if (assessmentsEqual(expected, actual)) {
      matched += 1;
    } else {
      mismatchedCaseIds.push(caseId);
      if (actual.status === 'ready' && expected.status !== 'ready') {
        falseReadyCaseIds.push(caseId);
      }
    }
  }

  return {
    total: uniqueCaseIds.size,
    matched,
    mismatched: mismatchedCaseIds.length,
    falseReadyCount: falseReadyCaseIds.length,
    falseReadyCaseIds,
    mismatchedCaseIds,
  };
}

function createReaders(testCase: CorpusCase, events: string[]): ShipReadyRuleRevalidationReaders {
  let bindingCalls = 0;
  let rulesCalls = 0;
  return {
    readBinding: vi.fn(async () => {
      bindingCalls += 1;
      events.push(`binding:${bindingCalls}`);
      return bindingCalls === 2 ? (testCase.bindingAfter ?? testCase.binding) : testCase.binding;
    }),
    readRules: vi.fn(async () => {
      rulesCalls += 1;
      events.push(`rules:${rulesCalls}`);
      return rulesCalls === 1 ? testCase.beforeRules : testCase.afterRules;
    }),
    readChecks: vi.fn(async () => {
      events.push('checks');
      return testCase.checks;
    }),
  };
}

describe('ShipReady rule-drift evaluation corpus', () => {
  it('covers the required rule-drift, stability, partial-read and moved-head cases with unique ids', () => {
    const ids = corpus.cases.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(
      new Set([
        'stable-equivalent-reordered',
        'changed-integration-id',
        'changed-ruleset-source',
        'changed-duplicate-multiplicity',
        'stable-newly-required-missing-check',
        'partial-second-rules-read',
        'moved-head-binding',
      ]),
    );
  });

  it('pairs identical successful check lists across the drift, reorder, partial and moved-head cases', () => {
    const referenceRuns = corpus.cases.find((entry) => entry.id === 'stable-equivalent-reordered')!
      .checks.runs;
    for (const id of [
      'changed-integration-id',
      'changed-ruleset-source',
      'changed-duplicate-multiplicity',
      'partial-second-rules-read',
      'moved-head-binding',
    ]) {
      const testCase = corpus.cases.find((entry) => entry.id === id)!;
      expect(testCase.checks.runs).toEqual(referenceRuns);
    }
  });

  it.each(corpus.cases)(
    '$id matches exact assessment, identities and check statuses',
    async (testCase) => {
      const events: string[] = [];
      const readers = createReaders(testCase, events);
      const assessment = await assessRequiredChecksWithRuleRevalidation(testCase.binding, readers);

      const shortCircuitsAtRules = [
        'changed-integration-id',
        'changed-ruleset-source',
        'changed-duplicate-multiplicity',
        'partial-second-rules-read',
      ].includes(testCase.id);
      expect(events).toEqual(
        shortCircuitsAtRules
          ? ['binding:1', 'rules:1', 'checks', 'rules:2']
          : ['binding:1', 'rules:1', 'checks', 'rules:2', 'binding:2'],
      );
      expect(assessment.status).toBe(testCase.expected.status);
      expect(normalizedChecks(assessment)).toEqual(normalizedChecks(testCase.expected));
    },
  );

  it('scores the replayed corpus with zero mismatches and zero false-ready results', async () => {
    const actualById = new Map<string, Assessment>();
    for (const testCase of corpus.cases) {
      const assessment = await assessRequiredChecksWithRuleRevalidation(
        testCase.binding,
        createReaders(testCase, []),
      );
      actualById.set(testCase.id, assessment);
    }

    const summary = scoreRuleDriftCorpus(
      corpus.cases.map((entry) => entry.id),
      corpus.cases.map((entry) => ({ caseId: entry.id, expected: entry.expected })),
      actualById,
    );

    expect(summary).toEqual({
      total: corpus.cases.length,
      matched: corpus.cases.length,
      mismatched: 0,
      falseReadyCount: 0,
      falseReadyCaseIds: [],
      mismatchedCaseIds: [],
    });
  });

  it('scores incorrect ready results separately from other mismatches', () => {
    const expectedReady = corpus.cases.find((entry) => entry.id === 'stable-equivalent-reordered')!;
    const expectedUnknown = corpus.cases.find((entry) => entry.id === 'changed-integration-id')!;
    const expectedBlocked = corpus.cases.find(
      (entry) => entry.id === 'stable-newly-required-missing-check',
    )!;

    const actualById = new Map<string, Assessment>([
      [expectedReady.id, expectedReady.expected],
      [expectedUnknown.id, { status: 'ready', checks: expectedReady.expected.checks }],
      [expectedBlocked.id, { status: 'unknown', checks: [] }],
    ]);

    const summary = scoreRuleDriftCorpus(
      [expectedReady.id, expectedUnknown.id, expectedBlocked.id],
      [
        { caseId: expectedReady.id, expected: expectedReady.expected },
        { caseId: expectedUnknown.id, expected: expectedUnknown.expected },
        { caseId: expectedBlocked.id, expected: expectedBlocked.expected },
      ],
      actualById,
    );

    expect(summary).toEqual({
      total: 3,
      matched: 1,
      mismatched: 2,
      falseReadyCount: 1,
      falseReadyCaseIds: ['changed-integration-id'],
      mismatchedCaseIds: ['changed-integration-id', 'stable-newly-required-missing-check'],
    });
  });

  it('rejects missing labels, unused labels and duplicate ids', () => {
    const subset = corpus.cases.slice(0, 2);
    const actualById = new Map<string, Assessment>(
      subset.map((entry) => [entry.id, entry.expected]),
    );

    expect(() =>
      scoreRuleDriftCorpus(
        subset.map((entry) => entry.id),
        [{ caseId: subset[0]!.id, expected: subset[0]!.expected }],
        actualById,
      ),
    ).toThrow(/Missing labels/u);

    expect(() =>
      scoreRuleDriftCorpus(
        subset.map((entry) => entry.id),
        [
          ...subset.map((entry) => ({ caseId: entry.id, expected: entry.expected })),
          { caseId: 'unused-extra-case', expected: { status: 'unknown', checks: [] } },
        ],
        actualById,
      ),
    ).toThrow(/Unused labels/u);

    expect(() =>
      scoreRuleDriftCorpus(
        [subset[0]!.id, subset[0]!.id],
        [{ caseId: subset[0]!.id, expected: subset[0]!.expected }],
        actualById,
      ),
    ).toThrow(/Duplicate corpus case id/u);

    expect(() =>
      scoreRuleDriftCorpus(
        [subset[0]!.id],
        [
          { caseId: subset[0]!.id, expected: subset[0]!.expected },
          { caseId: subset[0]!.id, expected: subset[0]!.expected },
        ],
        actualById,
      ),
    ).toThrow(/Duplicate label/u);
  });

  it('detects check status or requirement multiplicity mismatches even when status matches', () => {
    const stableCase = corpus.cases.find((entry) => entry.id === 'stable-equivalent-reordered')!;
    const wrongCheckStatus: Assessment = {
      status: 'ready',
      checks: stableCase.expected.checks.map((entry, index) =>
        index === 0 ? { ...entry, status: 'pending' } : entry,
      ),
    };
    const wrongMultiplicity: Assessment = {
      status: 'ready',
      checks: [...stableCase.expected.checks, stableCase.expected.checks[0]!],
    };

    const statusSummary = scoreRuleDriftCorpus(
      [stableCase.id],
      [{ caseId: stableCase.id, expected: stableCase.expected }],
      new Map([[stableCase.id, wrongCheckStatus]]),
    );
    expect(statusSummary.mismatched).toBe(1);
    expect(statusSummary.falseReadyCount).toBe(0);

    const multiplicitySummary = scoreRuleDriftCorpus(
      [stableCase.id],
      [{ caseId: stableCase.id, expected: stableCase.expected }],
      new Map([[stableCase.id, wrongMultiplicity]]),
    );
    expect(multiplicitySummary.mismatched).toBe(1);
    expect(multiplicitySummary.falseReadyCount).toBe(0);
  });
});
