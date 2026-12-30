import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import type { DisciplineCaseAssignment } from '../src/discipline-corpus-metrics.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';
import {
  disciplinePresetRates,
  type DisciplinePresetRatesReport,
} from '../src/discipline-preset-rates.js';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from '../src/grouped-receipt-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const digest = (value: unknown) => evaluationDocumentDigest(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const mixedCorpus = {
  id: 'clean-partition-mixed',
  revision: 'v1',
  digest: digest('clean-partition-mixed-v1'),
};

const seededOnlyCorpus = {
  id: 'clean-partition-seeded',
  revision: 'v1',
  digest: digest('clean-partition-seeded-v1'),
};

const mixedAssignments: readonly DisciplineCaseAssignment[] = [
  { caseId: 'api-c1', discipline: 'api' },
  { caseId: 'api-c2', discipline: 'api' },
  { caseId: 'api-c3', discipline: 'api' },
  { caseId: 'api-c4', discipline: 'api' },
  { caseId: 'web-c1', discipline: 'web' },
  { caseId: 'web-c2', discipline: 'web' },
  { caseId: 'web-c3', discipline: 'web' },
  { caseId: 'sec-c1', discipline: 'security' },
  { caseId: 'db-s1', discipline: 'db' },
  { caseId: 'db-s2', discipline: 'db' },
];

const seededOnlyAssignments: readonly DisciplineCaseAssignment[] = [
  { caseId: 'seed-api-1', discipline: 'api' },
  { caseId: 'seed-api-2', discipline: 'api' },
  { caseId: 'seed-db-1', discipline: 'db' },
];

const simpsonV1Config: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'simpson-agent',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synth-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const simpsonV2Config: RecordedConfiguration = {
  ...simpsonV1Config,
  agentVersion: '2',
  presetVersion: '2',
  modelVersion: '2',
  perCaseTimeoutMs: 1500,
  totalTimeoutMs: 6000,
};

const simpsonV2LongTimeoutConfig: RecordedConfiguration = {
  ...simpsonV2Config,
  perCaseTimeoutMs: 2500,
  totalTimeoutMs: 9000,
};

const seededConfig: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'seeded-agent',
  agentVersion: '1',
  preset: 'baseline',
  presetVersion: '1',
  model: 'synth-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const incompleteOnlyConfig: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'incomplete-agent',
  agentVersion: '1',
  preset: 'baseline',
  presetVersion: '2',
  model: 'synth-model',
  modelVersion: '2',
  perCaseTimeoutMs: 800,
  totalTimeoutMs: 4000,
};

function caseResult(
  caseId: string,
  options: {
    clean?: boolean;
    falseBlock?: boolean;
    advisoryFindings?: number;
  } = {},
): EvaluationCaseResult {
  const clean = options.clean ?? false;
  const falseBlock = options.falseBlock ?? false;
  const advisoryFindings = options.advisoryFindings ?? 0;
  const truePositives = clean ? 0 : 1;
  const falsePositives = advisoryFindings + (clean && falseBlock ? 1 : 0);
  const blockingFalsePositives = clean && falseBlock ? 1 : 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(`${caseId}-${clean}-${falseBlock}-${advisoryFindings}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives: 0,
    blockingTruePositives: truePositives,
    blockingFalsePositives,
    expectedFindings: truePositives,
    actualFindings: truePositives + falsePositives,
    clean,
    falseBlock,
    inlineComments: falsePositives,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function makeReceipt(
  id: string,
  corpusDigest: string,
  results: EvaluationCaseResult[],
  config: RecordedConfiguration,
  options: {
    status?: 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'incomplete';
    replayed?: boolean;
    preserveResultOrder?: boolean;
  } = {},
): EvaluationReceipt {
  const status = options.status ?? 'completed';
  const ordered = [...results].sort((a, b) => compareStrings(a.caseId, b.caseId));
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: digest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: options.preserveResultOrder ? results : ordered,
    evidenceDigest: digest({ outcome, results: ordered }),
    replayed: options.replayed ?? false,
  };
}

function groupIdentityKey(
  corpusDigest: string,
  group: {
    agent: string;
    agentVersion: string;
    preset: string;
    presetVersion: string;
    model: string;
    modelVersion: string;
  },
): string {
  return JSON.stringify([
    corpusDigest,
    group.agent,
    group.agentVersion,
    group.preset,
    group.presetVersion,
    group.model,
    group.modelVersion,
  ]);
}

interface IndependentCounts {
  completedRuns: number;
  cleanCases: number;
  falseBlocks: number;
  incompleteRunIds: string[];
  disciplines: Map<string, { cleanCases: number; falseBlocks: number }>;
}

/**
 * Counts clean cases and false blocks directly from deduplicated completed
 * receipts and trusted case-to-discipline assignments without calling either
 * report helper or aggregateEvaluationScores.
 */
function independentlyCountByGroup(
  batches: readonly DisciplineReceiptsInput[],
): Map<string, IndependentCounts> {
  const seenRunIds = new Set<string>();
  const totals = new Map<string, IndependentCounts>();

  for (const batch of batches) {
    const disciplineByCase = new Map<string, string>();
    for (const assignment of batch.assignments) {
      if (disciplineByCase.has(assignment.caseId)) {
        throw new Error(`Duplicate assignment for ${assignment.caseId}`);
      }
      disciplineByCase.set(assignment.caseId, assignment.discipline);
    }

    for (const run of batch.runs) {
      const { receipt, configuration } = run;
      if (seenRunIds.has(receipt.runId)) continue;
      seenRunIds.add(receipt.runId);

      const key = groupIdentityKey(receipt.corpusDigest, configuration);
      let entry = totals.get(key);
      if (!entry) {
        entry = {
          completedRuns: 0,
          cleanCases: 0,
          falseBlocks: 0,
          incompleteRunIds: [],
          disciplines: new Map(),
        };
        totals.set(key, entry);
      }

      if (receipt.outcome.status !== 'completed') {
        entry.incompleteRunIds.push(receipt.runId);
        continue;
      }

      entry.completedRuns += 1;
      for (const result of receipt.results) {
        const discipline = disciplineByCase.get(result.caseId);
        if (!discipline) {
          throw new Error(`Missing assignment for ${result.caseId}`);
        }
        const bucket = entry.disciplines.get(discipline) ?? { cleanCases: 0, falseBlocks: 0 };
        if (result.clean) {
          bucket.cleanCases += 1;
          entry.cleanCases += 1;
        }
        if (result.falseBlock) {
          bucket.falseBlocks += 1;
          entry.falseBlocks += 1;
        }
        entry.disciplines.set(discipline, bucket);
      }
    }
  }

  for (const entry of totals.values()) {
    entry.incompleteRunIds.sort(compareStrings);
  }
  return totals;
}

function buildMixedResults(options: {
  apiFalseBlocks: number;
  webFalseBlocks: number;
  securityFalseBlock: boolean;
  advisoryOnClean?: boolean;
}): EvaluationCaseResult[] {
  return [
    caseResult('api-c1', {
      clean: true,
      falseBlock: options.apiFalseBlocks >= 1,
      advisoryFindings: options.advisoryOnClean ? 2 : 0,
    }),
    caseResult('api-c2', { clean: true, falseBlock: options.apiFalseBlocks >= 2 }),
    caseResult('api-c3', { clean: true, falseBlock: options.apiFalseBlocks >= 3 }),
    caseResult('api-c4', { clean: true, falseBlock: options.apiFalseBlocks >= 4 }),
    caseResult('web-c1', { clean: true, falseBlock: options.webFalseBlocks >= 1 }),
    caseResult('web-c2', { clean: true, falseBlock: options.webFalseBlocks >= 2 }),
    caseResult('web-c3', { clean: true, falseBlock: options.webFalseBlocks >= 3 }),
    caseResult('sec-c1', { clean: true, falseBlock: options.securityFalseBlock }),
    caseResult('db-s1', { clean: false }),
    caseResult('db-s2', { clean: false }),
  ];
}

function buildSeededOnlyResults(): EvaluationCaseResult[] {
  return [
    caseResult('seed-api-1', { clean: false }),
    caseResult('seed-api-2', { clean: false }),
    caseResult('seed-db-1', { clean: false }),
  ];
}

function assertCrossReportAgreement(
  disciplineReport: DisciplinePresetRatesReport,
  groupedReport: GroupedReceiptReport,
  independent: Map<string, IndependentCounts>,
): void {
  expect(disciplineReport.groups).toHaveLength(groupedReport.groups.length);
  expect(disciplineReport.groups).toHaveLength(independent.size);

  const groupedByKey = new Map(
    groupedReport.groups.map((g) => [groupIdentityKey(g.corpusDigest, g.configuration), g]),
  );

  for (const dGroup of disciplineReport.groups) {
    const key = groupIdentityKey(dGroup.corpus.digest, dGroup.group);
    const gGroup = groupedByKey.get(key);
    const expected = independent.get(key);
    expect(gGroup).toBeDefined();
    expect(expected).toBeDefined();
    if (!gGroup || !expected) continue;

    expect(dGroup.completedRuns).toBe(gGroup.completedRuns);
    expect(dGroup.completedRuns).toBe(expected.completedRuns);
    expect(dGroup.configurationDigests).toEqual(gGroup.configurationDigests);
    expect(dGroup.incompleteRuns.map((r) => ({ runId: r.runId, status: r.status }))).toEqual(
      gGroup.incompleteRuns,
    );
    expect(dGroup.incompleteRuns.map((r) => r.runId)).toEqual(expected.incompleteRunIds);

    const sumClean = dGroup.disciplines.reduce((sum, row) => sum + row.cleanCases, 0);
    const sumFalseBlocks = dGroup.disciplines.reduce((sum, row) => sum + row.falseBlocks, 0);

    expect(sumClean).toBe(expected.cleanCases);
    expect(sumFalseBlocks).toBe(expected.falseBlocks);

    if (gGroup.completedRuns === 0) {
      expect(gGroup.metrics).toBeNull();
      expect(dGroup.disciplines).toEqual([]);
      expect(sumClean).toBe(0);
      expect(sumFalseBlocks).toBe(0);
      continue;
    }

    expect(gGroup.metrics).not.toBeNull();
    expect(sumClean).toBe(gGroup.metrics!.cleanCases);
    expect(sumFalseBlocks).toBe(gGroup.metrics!.falseBlocks);
    expect(gGroup.metrics!.falseBlockRate).toBe(sumClean > 0 ? sumFalseBlocks / sumClean : null);

    for (const row of dGroup.disciplines) {
      const bucket = expected.disciplines.get(row.discipline);
      expect(bucket).toBeDefined();
      expect(row.cleanCases).toBe(bucket!.cleanCases);
      expect(row.falseBlocks).toBe(bucket!.falseBlocks);
      expect(row.falseBlockRate).toBe(
        bucket!.cleanCases > 0 ? bucket!.falseBlocks / bucket!.cleanCases : null,
      );
    }
  }
}

function buildFixtures() {
  // simpson-agent v1: api 2/4 (0.5), web 1/3, security 0/1 (0), db 0/0 (null) => overall 3/8 (0.375)
  const simpsonV1Run1 = makeReceipt(
    '101',
    mixedCorpus.digest,
    buildMixedResults({
      apiFalseBlocks: 2,
      webFalseBlocks: 1,
      securityFalseBlock: false,
      advisoryOnClean: true,
    }),
    simpsonV1Config,
  );

  // simpson-agent v2: 2 completed runs with different timeout configs and 1 failed run
  // Run 201: api 0/4, web 0/3, security 1/1
  // Run 202: api 0/4, web 1/3, security 1/1
  // Pooled v2: api 0/8 (0), web 1/6, security 2/2 (1), db 0/0 (null) => overall 3/16 (0.1875)
  // Aggregate improves (0.375 -> 0.1875) while security worsens (0 -> 1.0).
  const simpsonV2Run1 = makeReceipt(
    '201',
    mixedCorpus.digest,
    buildMixedResults({
      apiFalseBlocks: 0,
      webFalseBlocks: 0,
      securityFalseBlock: true,
    }),
    simpsonV2Config,
  );
  const simpsonV2Run2 = makeReceipt(
    '202',
    mixedCorpus.digest,
    buildMixedResults({
      apiFalseBlocks: 0,
      webFalseBlocks: 1,
      securityFalseBlock: true,
    }),
    simpsonV2LongTimeoutConfig,
  );
  const simpsonV2Failed = makeReceipt(
    '203',
    mixedCorpus.digest,
    buildMixedResults({
      apiFalseBlocks: 4,
      webFalseBlocks: 3,
      securityFalseBlock: true,
    }),
    simpsonV2Config,
    { status: 'timed_out' },
  );

  // seeded-agent: only seeded cases (cleanCases: 0 everywhere, falseBlockRate: null)
  const seededRun = makeReceipt(
    '301',
    seededOnlyCorpus.digest,
    buildSeededOnlyResults(),
    seededConfig,
  );

  // incomplete-agent: only incomplete runs (metrics: null, disciplines: [])
  const incompleteOnlyRun = makeReceipt(
    '401',
    mixedCorpus.digest,
    buildMixedResults({
      apiFalseBlocks: 1,
      webFalseBlocks: 0,
      securityFalseBlock: false,
    }),
    incompleteOnlyConfig,
    { status: 'failed' },
  );

  // Deliberately vary replay counts:
  // - simpsonV1Run1: 0 replays
  // - simpsonV2Run1: 2 replays (one in primary batch, one in duplicate batch)
  // - simpsonV2Run2: 1 replay
  // - simpsonV2Failed: 1 replay
  // - seededRun: 1 replay
  // - incompleteOnlyRun: 0 replays
  const primaryMixedRuns = [
    { receipt: simpsonV1Run1, configuration: simpsonV1Config },
    { receipt: simpsonV2Run1, configuration: simpsonV2Config },
    { receipt: { ...simpsonV2Run1, replayed: true }, configuration: simpsonV2Config },
    { receipt: simpsonV2Run2, configuration: simpsonV2LongTimeoutConfig },
    { receipt: { ...simpsonV2Run2, replayed: true }, configuration: simpsonV2LongTimeoutConfig },
    { receipt: simpsonV2Failed, configuration: simpsonV2Config },
    { receipt: { ...simpsonV2Failed, replayed: true }, configuration: simpsonV2Config },
    { receipt: incompleteOnlyRun, configuration: incompleteOnlyConfig },
  ];

  const replayMixedBatch: DisciplineReceiptsInput = {
    corpus: mixedCorpus,
    assignments: mixedAssignments,
    runs: [{ receipt: { ...simpsonV2Run1, replayed: true }, configuration: simpsonV2Config }],
  };

  const seededBatch: DisciplineReceiptsInput = {
    corpus: seededOnlyCorpus,
    assignments: seededOnlyAssignments,
    runs: [
      { receipt: seededRun, configuration: seededConfig },
      { receipt: { ...seededRun, replayed: true }, configuration: seededConfig },
    ],
  };

  const batches: readonly DisciplineReceiptsInput[] = [
    { corpus: mixedCorpus, assignments: mixedAssignments, runs: primaryMixedRuns },
    replayMixedBatch,
    seededBatch,
  ];

  const flatRuns: readonly GroupedReceiptInput[] = batches.flatMap((batch) =>
    batch.runs.map((run) => ({ receipt: run.receipt, configuration: run.configuration })),
  );

  return {
    batches,
    flatRuns,
    simpsonV1Run1,
    simpsonV2Run1,
    simpsonV2Run2,
    simpsonV2Failed,
    seededRun,
    incompleteOnlyRun,
  };
}

describe('discipline clean-case denominators across reports', () => {
  it('recovers every groupedReceiptReport group by summing partitioned discipline counts', () => {
    const { batches, flatRuns } = buildFixtures();

    const disciplineReport = disciplinePresetRates(batches);
    const groupedReport = groupedReceiptReport(flatRuns);
    const independent = independentlyCountByGroup(batches);

    assertCrossReportAgreement(disciplineReport, groupedReport, independent);

    // Seeded-only group: zero clean cases and null false-block rates everywhere.
    const seededGroup = disciplineReport.groups.find(
      (g) => g.group.agent === 'seeded-agent' && g.corpus.digest === seededOnlyCorpus.digest,
    );
    expect(seededGroup?.disciplines).toEqual([
      { discipline: 'api', cleanCases: 0, falseBlocks: 0, falseBlockRate: null },
      { discipline: 'db', cleanCases: 0, falseBlocks: 0, falseBlockRate: null },
    ]);

    // Incomplete-only group: excluded from measured totals in both reports.
    const incompleteGroup = disciplineReport.groups.find(
      (g) => g.group.agent === 'incomplete-agent',
    );
    expect(incompleteGroup?.completedRuns).toBe(0);
    expect(incompleteGroup?.disciplines).toEqual([]);
    expect(incompleteGroup?.incompleteRuns).toHaveLength(1);
    const groupedIncomplete = groupedReport.groups.find(
      (g) => g.configuration.agent === 'incomplete-agent',
    );
    expect(groupedIncomplete?.completedRuns).toBe(0);
    expect(groupedIncomplete?.metrics).toBeNull();
    expect(groupedIncomplete?.incompleteRuns).toEqual([
      { runId: incompleteGroup!.incompleteRuns[0]!.runId, status: 'failed' },
    ]);

    // Mixed group with incomplete run: timeout variants share one group and keep failed run out.
    const v2Group = disciplineReport.groups.find(
      (g) => g.group.agent === 'simpson-agent' && g.group.agentVersion === '2',
    );
    expect(v2Group?.completedRuns).toBe(2);
    expect(v2Group?.configurationDigests).toHaveLength(2);
    expect(v2Group?.incompleteRuns).toHaveLength(1);
  });

  it('keeps a worsening discipline observable when aggregate false-block rate improves', () => {
    const { batches, flatRuns } = buildFixtures();

    const disciplineReport = disciplinePresetRates(batches);
    const groupedReport = groupedReceiptReport(flatRuns);

    const v1Grouped = groupedReport.groups.find(
      (g) => g.configuration.agent === 'simpson-agent' && g.configuration.agentVersion === '1',
    );
    const v2Grouped = groupedReport.groups.find(
      (g) => g.configuration.agent === 'simpson-agent' && g.configuration.agentVersion === '2',
    );
    expect(v1Grouped?.metrics?.falseBlockRate).toBe(3 / 8);
    expect(v2Grouped?.metrics?.falseBlockRate).toBe(3 / 16);
    expect(v2Grouped!.metrics!.falseBlockRate!).toBeLessThan(v1Grouped!.metrics!.falseBlockRate!);

    const v1Disc = disciplineReport.groups.find(
      (g) => g.group.agent === 'simpson-agent' && g.group.agentVersion === '1',
    )!;
    const v2Disc = disciplineReport.groups.find(
      (g) => g.group.agent === 'simpson-agent' && g.group.agentVersion === '2',
    )!;

    const rateOf = (group: typeof v1Disc, name: string) =>
      group.disciplines.find((d) => d.discipline === name)?.falseBlockRate;

    // api and web improve, db remains null (0 clean cases), security worsens 0 -> 1.
    expect(rateOf(v1Disc, 'api')).toBe(2 / 4);
    expect(rateOf(v2Disc, 'api')).toBe(0);
    expect(rateOf(v1Disc, 'web')).toBe(1 / 3);
    expect(rateOf(v2Disc, 'web')).toBe(1 / 6);
    expect(rateOf(v1Disc, 'db')).toBeNull();
    expect(rateOf(v2Disc, 'db')).toBeNull();
    expect(rateOf(v1Disc, 'security')).toBe(0);
    expect(rateOf(v2Disc, 'security')).toBe(1);
    expect(rateOf(v2Disc, 'security')!).toBeGreaterThan(rateOf(v1Disc, 'security')!);
  });

  it('produces identical reports under input permutations and exact receipt replays', () => {
    const { batches, flatRuns } = buildFixtures();

    const baselineDiscipline = disciplinePresetRates(batches);
    const baselineGrouped = groupedReceiptReport(flatRuns);

    // Reverse batches, runs, assignments, and per-receipt result ordering.
    const permutedBatches: DisciplineReceiptsInput[] = [...batches].reverse().map((batch) => ({
      corpus: batch.corpus,
      assignments: [...batch.assignments].reverse(),
      runs: [...batch.runs].reverse().map((run) => ({
        configuration: run.configuration,
        receipt: {
          ...run.receipt,
          results: [...run.receipt.results].reverse(),
        },
      })),
    }));
    const permutedFlatRuns: GroupedReceiptInput[] = [...flatRuns].reverse().map((entry) => ({
      configuration: entry.configuration,
      receipt: {
        ...entry.receipt,
        results: [...entry.receipt.results].reverse(),
      },
    }));

    expect(JSON.stringify(disciplinePresetRates(permutedBatches))).toBe(
      JSON.stringify(baselineDiscipline),
    );
    expect(JSON.stringify(groupedReceiptReport(permutedFlatRuns))).toBe(
      JSON.stringify(baselineGrouped),
    );

    // Strip all replayed entries and verify exact replays change neither report.
    const deduplicatedBatches = batches.map((batch) => ({
      ...batch,
      runs: batch.runs.filter((run) => !run.receipt.replayed),
    }));
    const deduplicatedFlatRuns = flatRuns.filter((entry) => !entry.receipt.replayed);

    expect(JSON.stringify(disciplinePresetRates(deduplicatedBatches))).toBe(
      JSON.stringify(baselineDiscipline),
    );
    expect(JSON.stringify(groupedReceiptReport(deduplicatedFlatRuns))).toBe(
      JSON.stringify(baselineGrouped),
    );
  });

  it('rejects duplicate discipline assignments and conflicting run receipts', () => {
    const { batches, flatRuns, simpsonV1Run1 } = buildFixtures();

    const duplicateAssignmentBatches: DisciplineReceiptsInput[] = [
      {
        corpus: mixedCorpus,
        assignments: [...mixedAssignments, { caseId: 'api-c1', discipline: 'security' }],
        runs: batches[0]!.runs,
      },
    ];
    expect(() => disciplinePresetRates(duplicateAssignmentBatches)).toThrow();

    const conflictingRun = makeReceipt(
      '101',
      mixedCorpus.digest,
      buildMixedResults({
        apiFalseBlocks: 4,
        webFalseBlocks: 1,
        securityFalseBlock: false,
      }),
      simpsonV1Config,
    );
    expect(conflictingRun.runId).toBe(simpsonV1Run1.runId);

    const conflictingBatches: DisciplineReceiptsInput[] = [
      batches[0]!,
      {
        corpus: mixedCorpus,
        assignments: mixedAssignments,
        runs: [{ receipt: conflictingRun, configuration: simpsonV1Config }],
      },
    ];
    const conflictingFlatRuns: GroupedReceiptInput[] = [
      ...flatRuns,
      { receipt: conflictingRun, configuration: simpsonV1Config },
    ];

    expect(() => disciplinePresetRates(conflictingBatches)).toThrow('Conflicting receipts');
    expect(() => groupedReceiptReport(conflictingFlatRuns)).toThrow('Conflicting receipts');
  });
});
