import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from '../src/discipline-corpus-metrics.js';
import {
  disciplineLatencyDistribution,
  type DisciplineLatencyDistributionInput,
} from '../src/discipline-latency-distribution.js';
import { firstReviewPrDistribution } from '../src/first-review-pr-distribution.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (value: string) => evaluationDocumentDigest(value);

const baseConfig = {
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'preset-a',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const result = (caseId: string, head = `head:${caseId}`): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
  resultDigest: hash(`result:${caseId}`),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 99999,
  inputTokens: 0,
  outputTokens: 0,
});

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  options: {
    configuration?: typeof baseConfig;
    corpusName?: string;
    status?: 'completed' | 'failed';
  } = {},
): EvaluationReceipt {
  const configuration = options.configuration ?? baseConfig;
  const status = options.status ?? 'completed';
  const outcome =
    status === 'completed'
      ? { status, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpusName ?? 'corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  } as EvaluationReceipt;
}

const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as typeof baseConfig,
});

const admission = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs = 100,
  failedAtMs: number | null = null,
) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const publication = (
  a: ReturnType<typeof admission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

const mapping = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  repository: string,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: r.runId,
  caseId: item.caseId,
  repository,
  pullRequestNumber,
  preset: (r.configuration as typeof baseConfig).preset,
});

const assignment = (caseId: string, discipline: string): DisciplineCaseAssignment => ({
  caseId,
  discipline,
});

function buildRankedInput(count: number, discipline = 'api'): DisciplineLatencyDistributionInput {
  const chunkSize = 32;
  const receipts: GroupedReceiptInput[] = [];
  const admissions: ReturnType<typeof admission>[] = [];
  const publications: ReturnType<typeof publication>[] = [];
  const mappings: EvaluationCasePullRequestMapping[] = [];
  const assignments: DisciplineCaseAssignment[] = [];

  for (let start = 0; start < count; start += chunkSize) {
    const end = Math.min(count, start + chunkSize);
    const cases: EvaluationCaseResult[] = [];
    for (let i = start; i < end; i++) {
      cases.push(result(`case-${String(i + 1).padStart(3, '0')}`, `head-${i + 1}`));
    }
    const r = receipt(100 + Math.floor(start / chunkSize), cases);
    receipts.push(entry(r));

    for (let offset = 0; offset < cases.length; offset++) {
      const index = start + offset;
      const item = cases[offset]!;
      // Assign durations in reverse PR order to verify sorting.
      const durationMs = (count - index) * 10;
      const adm = admission(r, item, 100);
      admissions.push(adm);
      publications.push(publication(adm, `pub-${index + 1}`, 100 + durationMs));
      mappings.push(mapping(r, item, 'org/repo', index + 1));
      assignments.push(assignment(item.caseId, discipline));
    }
  }

  return {
    receipts,
    admissions,
    publications,
    mappings,
    assignments,
    asOfMs: 100 + count * 10 + 1000,
    deadlineMs: 500,
  };
}

describe('discipline latency distribution', () => {
  it('cross-checks a single discipline against firstReviewPrDistribution across versioned groups', () => {
    const casesV1 = [
      result('instant', 'head-instant'),
      result('on-time', 'head-on-time'),
      result('at-deadline', 'head-at-deadline'),
      result('late-measured', 'head-late'),
      result('pending-after-cutoff', 'head-pending'),
      result('failed-case', 'head-failed'),
      result('missing-admission', 'head-missing-adm'),
      result('unmapped-admitted', 'head-unmapped-adm'),
      result('unmapped-silent', 'head-unmapped-silent'),
    ];
    const r1 = receipt(1, casesV1, { configuration: baseConfig, corpusName: 'corpus-a' });
    const [
      instant,
      onTime,
      atDeadline,
      lateMeasured,
      pendingAfterCutoff,
      failedCase,
      missingAdm,
      unmappedAdm,
      unmappedSilent,
    ] = r1.results;

    const admInstant = admission(r1, instant!, 100);
    const admOnTime = admission(r1, onTime!, 100);
    const admAtDeadline = admission(r1, atDeadline!, 100);
    const admLate = admission(r1, lateMeasured!, 100);
    const admPending = admission(r1, pendingAfterCutoff!, 120);
    const admFailed = admission(r1, failedCase!, 100, 180);
    const admUnmapped = admission(r1, unmappedAdm!, 100);

    const configV2 = {
      ...baseConfig,
      agentVersion: '2',
      presetVersion: '2',
      modelVersion: '2',
    };
    const caseV2 = result('v2-case', 'head-v2');
    const r2 = receipt(2, [caseV2], { configuration: configV2, corpusName: 'corpus-b' });
    const admV2 = admission(r2, caseV2, 200);

    const sharedBase = {
      receipts: [entry(r1), entry(r2)],
      admissions: [
        admInstant,
        admOnTime,
        admAtDeadline,
        admLate,
        admPending,
        admFailed,
        admUnmapped,
        admV2,
      ],
      publications: [
        publication(admInstant, 'pub-instant', 100),
        publication(admOnTime, 'pub-on-time', 175),
        publication(admOnTime, 'pub-on-time', 175),
        publication(admAtDeadline, 'pub-deadline', 300),
        publication(admLate, 'pub-late', 500),
        publication(admPending, 'pub-after-cutoff', 501),
        publication(admUnmapped, 'pub-unmapped', 150),
        publication(admV2, 'pub-v2', 290),
      ],
      mappings: [
        mapping(r1, instant!, 'org/repo', 1),
        mapping(r1, onTime!, 'org/repo', 2),
        mapping(r1, atDeadline!, 'org/repo', 3),
        mapping(r1, lateMeasured!, 'org/repo', 4),
        mapping(r1, pendingAfterCutoff!, 'org/repo', 5),
        mapping(r1, failedCase!, 'org/repo', 6),
        mapping(r1, missingAdm!, 'org/repo', 7),
        mapping(r2, caseV2, 'org/repo', 1),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    };

    const presetReport = firstReviewPrDistribution(sharedBase);
    const disciplineReport = disciplineLatencyDistribution({
      ...sharedBase,
      assignments: [...casesV1, caseV2].map((c) => assignment(c.caseId, 'backend')),
    });

    expect(disciplineReport.version).toBe(1);
    expect(disciplineReport.groups).toHaveLength(2);

    for (const presetGroup of presetReport.groups) {
      const matched = disciplineReport.groups.find(
        (g) =>
          g.corpusDigest === presetGroup.corpusDigest &&
          g.configuration.agentVersion === presetGroup.configuration.agentVersion &&
          g.configuration.presetVersion === presetGroup.configuration.presetVersion &&
          g.configuration.modelVersion === presetGroup.configuration.modelVersion,
      );
      expect(matched).toBeDefined();
      expect(matched!.discipline).toBe('backend');
      expect(matched!.pullRequestDistribution).toEqual(presetGroup.pullRequestDistribution);
      expect(matched!.pullRequestLatency).toEqual(presetGroup.pullRequestLatency);
      expect(matched!.unresolvedMappingCount).toBe(presetGroup.unresolvedMappingCount);
      expect(matched!.unresolvedMappings).toEqual(presetGroup.unresolvedMappings);
    }

    const v1Group = disciplineReport.groups.find((g) => g.configuration.presetVersion === '1')!;
    const v2Group = disciplineReport.groups.find((g) => g.configuration.presetVersion === '2')!;
    expect(v1Group.caseCount).toBe(9);
    expect(v1Group.missingMappingCount).toBe(2);
    expect(unmappedSilent).toBeDefined();
    expect(v1Group.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 7,
      measuredPullRequests: 4,
      unobservedPullRequests: 3,
      pendingPullRequests: 1,
      failedPullRequests: 1,
      latePullRequests: 3,
      missingAdmissionPullRequests: 1,
      unresolvedMappingCount: 1,
      durationsMs: [0, 75, 200, 400],
      percentilesMs: {
        p50Ms: 75,
        p95Ms: 400,
        p99Ms: 400,
        minMs: 0,
        maxMs: 400,
      },
    });
    expect(v2Group.caseCount).toBe(1);
    expect(v2Group.missingMappingCount).toBe(0);
    expect(v2Group.pullRequestDistribution.percentilesMs).toEqual({
      p50Ms: 90,
      p95Ms: 90,
      p99Ms: 90,
      minMs: 90,
      maxMs: 90,
    });
  });

  it('keeps overlapping discipline assignments isolated and deterministic under input reordering', () => {
    const r = receipt(3, [
      result('shared', 'head-shared'),
      result('api-earlier', 'head-api-earlier'),
      result('web-pending', 'head-web-pending'),
      result('api-unmapped', 'head-api-unmapped'),
    ]);
    const [shared, apiEarlier, webPending, apiUnmapped] = r.results;
    const admShared = admission(r, shared!, 100);
    const admApiEarlier = admission(r, apiEarlier!, 100);
    const admWebPending = admission(r, webPending!, 100);
    const admApiUnmapped = admission(r, apiUnmapped!, 100);

    const input: DisciplineLatencyDistributionInput = {
      receipts: [entry(r)],
      assignments: [
        assignment('shared', 'api'),
        assignment('shared', 'web'),
        assignment('api-earlier', 'api'),
        assignment('web-pending', 'web'),
        assignment('api-unmapped', 'api'),
      ],
      mappings: [
        mapping(r, shared!, 'org/repo', 9),
        mapping(r, apiEarlier!, 'org/repo', 9),
        mapping(r, webPending!, 'org/repo', 10),
      ],
      admissions: [admShared, admApiEarlier, admWebPending, admApiUnmapped],
      publications: [
        publication(admShared, 'pub-shared', 320),
        publication(admApiEarlier, 'pub-api-earlier', 220),
        publication(admApiUnmapped, 'pub-unmapped', 140),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    };

    const report = disciplineLatencyDistribution(input);
    expect(report.groups.map((g) => g.discipline)).toEqual(['api', 'web']);

    const api = report.groups[0]!;
    const web = report.groups[1]!;

    // api sees both 'api-earlier' (120ms) and 'shared' (220ms) on PR #9: counted once using earliest (120ms).
    expect(api.caseCount).toBe(3);
    expect(api.missingMappingCount).toBe(1);
    expect(api.unresolvedMappingCount).toBe(1);
    expect(api.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 1,
      measuredPullRequests: 1,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 1,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 1,
      durationsMs: [120],
      percentilesMs: {
        p50Ms: 120,
        p95Ms: 120,
        p99Ms: 120,
        minMs: 120,
        maxMs: 120,
      },
    });

    // web sees only 'shared' (220ms, late) on PR #9 and 'web-pending' (pending, late) on PR #10.
    expect(web.caseCount).toBe(2);
    expect(web.missingMappingCount).toBe(0);
    expect(web.unresolvedMappingCount).toBe(0);
    expect(web.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 2,
      measuredPullRequests: 1,
      unobservedPullRequests: 1,
      pendingPullRequests: 1,
      failedPullRequests: 0,
      latePullRequests: 2,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [220],
      percentilesMs: {
        p50Ms: 220,
        p95Ms: 220,
        p99Ms: 220,
        minMs: 220,
        maxMs: 220,
      },
    });

    expect(
      disciplineLatencyDistribution({
        ...input,
        assignments: [...input.assignments].reverse(),
        mappings: [...input.mappings].reverse(),
        admissions: [...input.admissions].reverse(),
        publications: [...input.publications].reverse(),
      }),
    ).toEqual(report);
  });

  it('counts a mapped repository and PR once across repeated completed runs, deduplicates replayed receipts, and excludes incomplete runs', () => {
    const r1 = receipt(10, [result('case-1', 'head-r1-c1')]);
    const r2 = receipt(11, [
      result('case-1', 'head-r2-c1'),
      result('case-2', 'head-r2-c2'),
      result('case-3', 'head-r2-c3'),
      result('case-4', 'head-r2-c4'),
    ]);
    const incomplete = receipt(12, [result('incomplete-only', 'head-inc')], { status: 'failed' });

    const r1c1 = r1.results[0]!;
    const [r2c1, r2c2, r2c3, r2c4] = r2.results;

    const admR1C1 = admission(r1, r1c1, 100);
    const admR2C1 = admission(r2, r2c1!, 400);
    const admR2C2 = admission(r2, r2c2!, 450);
    const admR2C3 = admission(r2, r2c3!, 100, 180);

    const report = disciplineLatencyDistribution({
      // Repeat r1 to verify replay deduplication alongside a second completed run r2 and an incomplete run.
      receipts: [entry(r1), entry(r1), entry(r2), entry(incomplete)],
      assignments: [
        assignment('case-1', 'security'),
        assignment('case-2', 'security'),
        assignment('case-3', 'security'),
        assignment('case-4', 'security'),
      ],
      mappings: [
        mapping(r1, r1c1, 'Org/Repo', 42),
        mapping(r2, r2c1!, 'org/repo', 42),
        mapping(r2, r2c2!, 'org/repo', 42),
        mapping(r2, r2c3!, 'org/repo', 43),
      ],
      admissions: [admR1C1, admR2C1, admR2C2, admR2C3],
      publications: [
        // Slower earlier publication from r1 (250ms) must win over faster later rerun in r2 (20ms).
        publication(admR1C1, 'pub-r1-first', 350),
        publication(admR2C1, 'pub-r2-rerun', 420),
      ],
      asOfMs: 600,
      deadlineMs: 200,
    });

    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(r2c4).toBeDefined();
    expect(group.discipline).toBe('security');
    expect(group.caseCount).toBe(5);
    expect(group.missingMappingCount).toBe(1);
    expect(group.pullRequestLatency).toHaveLength(2);
    expect(group.pullRequestLatency[0]?.earliestVerifiedReview).toEqual({
      runId: r1.runId,
      caseId: 'case-1',
      headDigest: r1c1.headDigest,
      receiptId: 'pub-r1-first',
      admittedAtMs: 100,
      publishedAtMs: 350,
      durationMs: 250,
      late: true,
    });
    expect(group.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 2,
      measuredPullRequests: 1,
      unobservedPullRequests: 1,
      pendingPullRequests: 1,
      failedPullRequests: 1,
      latePullRequests: 2,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [250],
      percentilesMs: {
        p50Ms: 250,
        p95Ms: 250,
        p99Ms: 250,
        minMs: 250,
        maxMs: 250,
      },
    });
  });

  it('keeps equal PR numbers in different repositories distinct while merging repository casing', () => {
    const r = receipt(20, [
      result('alpha-a', 'head-a1'),
      result('alpha-b', 'head-a2'),
      result('beta-10', 'head-b10'),
      result('gamma-10', 'head-g10'),
    ]);
    const [alphaA, alphaB, beta, gamma] = r.results;
    const admAlphaA = admission(r, alphaA!, 100);
    const admAlphaB = admission(r, alphaB!, 120);
    const admBeta = admission(r, beta!, 100);
    const admGamma = admission(r, gamma!, 100);

    const report = disciplineLatencyDistribution({
      receipts: [entry(r)],
      assignments: r.results.map((item) => assignment(item.caseId, 'infra')),
      mappings: [
        mapping(r, beta!, 'org/beta', 10),
        mapping(r, gamma!, 'org/gamma', 10),
        mapping(r, alphaA!, 'org/alpha', 10),
        mapping(r, alphaB!, 'ORG/ALPHA', 10),
      ],
      admissions: [admAlphaA, admAlphaB, admBeta, admGamma],
      publications: [
        publication(admAlphaA, 'pub-a1', 150),
        publication(admAlphaB, 'pub-a2', 160),
        publication(admBeta, 'pub-b', 250),
        publication(admGamma, 'pub-g', 400),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    });

    const group = report.groups[0]!;
    expect(
      group.pullRequestLatency.map((pr) => `${pr.repository}#${pr.pullRequestNumber}`),
    ).toEqual(['org/alpha#10', 'org/beta#10', 'org/gamma#10']);
    expect(group.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 3,
      measuredPullRequests: 3,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 1,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [50, 150, 300],
      percentilesMs: {
        p50Ms: 150,
        p95Ms: 300,
        p99Ms: 300,
        minMs: 50,
        maxMs: 300,
      },
    });
  });

  it('breaks tied simultaneous publications deterministically across admission time, run, case, and receipt IDs', () => {
    const rEarly = receipt(30, [
      result('case-b', 'head-b'),
      result('case-a', 'head-a'),
      result('tie-2', 'head-t2'),
      result('tie-1', 'head-t1'),
      result('run-tie', 'head-run-early'),
    ]);
    const rLate = receipt(31, [result('run-tie', 'head-run-late')]);
    const [caseB, caseA, tie2, tie1, runTieEarly] = rEarly.results;
    const runTieLate = rLate.results[0]!;
    const admB = admission(rEarly, caseB!, 100);
    const admA = admission(rEarly, caseA!, 120);
    const admTie2 = admission(rEarly, tie2!, 100);
    const admTie1 = admission(rEarly, tie1!, 100);
    const admRunEarly = admission(rEarly, runTieEarly!, 100);
    const admRunLate = admission(rLate, runTieLate, 100);

    const input: DisciplineLatencyDistributionInput = {
      receipts: [entry(rLate), entry(rEarly)],
      assignments: rEarly.results.map((item) => assignment(item.caseId, 'api')),
      mappings: [
        mapping(rEarly, caseB!, 'org/repo', 15),
        mapping(rEarly, caseA!, 'org/repo', 15),
        mapping(rEarly, tie2!, 'org/repo', 16),
        mapping(rEarly, tie1!, 'org/repo', 16),
        mapping(rLate, runTieLate, 'org/repo', 17),
        mapping(rEarly, runTieEarly!, 'org/repo', 17),
      ],
      admissions: [admB, admA, admTie2, admTie1, admRunLate, admRunEarly],
      publications: [
        // Same publishedAtMs (250): earlier admittedAtMs (100, duration 150) wins over admittedAtMs (120, duration 130).
        publication(admA, 'pub-a', 250),
        publication(admB, 'pub-z', 250),
        publication(admB, 'pub-a', 250),
        publication(admB, 'pub-a', 250),
        // Same publishedAtMs (300) and same admittedAtMs (100): lexicographically smaller caseId/receiptId wins.
        publication(admTie2, 'pub-0', 300),
        publication(admTie1, 'pub-9', 300),
        publication(admTie1, 'pub-1', 300),
        // Same publishedAtMs (360) and admittedAtMs (100) across runs: smaller runId wins.
        publication(admRunLate, 'pub-0', 360),
        publication(admRunEarly, 'pub-9', 360),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    };

    const report = disciplineLatencyDistribution(input);
    const group = report.groups[0]!;

    expect(group.pullRequestLatency[0]?.earliestVerifiedReview).toEqual({
      runId: rEarly.runId,
      caseId: 'case-b',
      headDigest: caseB!.headDigest,
      receiptId: 'pub-a',
      admittedAtMs: 100,
      publishedAtMs: 250,
      durationMs: 150,
      late: false,
    });
    expect(group.pullRequestLatency[1]?.earliestVerifiedReview).toEqual({
      runId: rEarly.runId,
      caseId: 'tie-1',
      headDigest: tie1!.headDigest,
      receiptId: 'pub-1',
      admittedAtMs: 100,
      publishedAtMs: 300,
      durationMs: 200,
      late: false,
    });
    expect(group.pullRequestLatency[2]?.earliestVerifiedReview).toEqual({
      runId: rEarly.runId,
      caseId: 'run-tie',
      headDigest: runTieEarly!.headDigest,
      receiptId: 'pub-9',
      admittedAtMs: 100,
      publishedAtMs: 360,
      durationMs: 260,
      late: true,
    });
    expect(group.pullRequestDistribution.durationsMs).toEqual([150, 200, 260]);
    expect(group.pullRequestDistribution.percentilesMs).toEqual({
      p50Ms: 200,
      p95Ms: 260,
      p99Ms: 260,
      minMs: 150,
      maxMs: 260,
    });

    expect(
      disciplineLatencyDistribution({
        ...input,
        receipts: [...input.receipts].reverse(),
        admissions: [...input.admissions].reverse(),
        publications: [...input.publications].reverse(),
        mappings: [...input.mappings].reverse(),
      }),
    ).toEqual(report);
  });

  it('handles empty observations, wholly unmapped disciplines, empty assignments, and zero-ms reviews without inventing fast latency', () => {
    const r = receipt(40, [
      result('pending-only', 'head-p'),
      result('failed-only', 'head-f'),
      result('missing-adm-only', 'head-m'),
      result('unmapped-admitted', 'head-ua'),
      result('unmapped-bare', 'head-ub'),
      result('zero-ms', 'head-z'),
    ]);
    const [pendingOnly, failedOnly, missingAdmOnly, unmappedAdmitted, unmappedBare, zeroMs] =
      r.results;
    const admP = admission(r, pendingOnly!, 100);
    const admF = admission(r, failedOnly!, 100, 150);
    const admUA = admission(r, unmappedAdmitted!, 100);
    const admZero = admission(r, zeroMs!, 250);

    const report = disciplineLatencyDistribution({
      receipts: [entry(r)],
      assignments: [
        assignment('pending-only', 'unobserved'),
        assignment('failed-only', 'unobserved'),
        assignment('missing-adm-only', 'unobserved'),
        assignment('unmapped-admitted', 'unmapped'),
        assignment('unmapped-bare', 'unmapped'),
        assignment('zero-ms', 'instant'),
      ],
      mappings: [
        mapping(r, pendingOnly!, 'org/repo', 1),
        mapping(r, failedOnly!, 'org/repo', 2),
        mapping(r, missingAdmOnly!, 'org/repo', 3),
        mapping(r, zeroMs!, 'org/repo', 4),
      ],
      admissions: [admP, admF, admUA, admZero],
      publications: [
        publication(admP, 'pub-after-cutoff', 501),
        publication(admZero, 'pub-zero', 250),
      ],
      asOfMs: 500,
      deadlineMs: 200,
    });

    const instantGroup = report.groups.find((g) => g.discipline === 'instant')!;
    const unmappedGroup = report.groups.find((g) => g.discipline === 'unmapped')!;
    const unobservedGroup = report.groups.find((g) => g.discipline === 'unobserved')!;

    expect(unobservedGroup.caseCount).toBe(3);
    expect(unobservedGroup.missingMappingCount).toBe(0);
    expect(unobservedGroup.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 3,
      measuredPullRequests: 0,
      unobservedPullRequests: 3,
      pendingPullRequests: 1,
      failedPullRequests: 1,
      latePullRequests: 2,
      missingAdmissionPullRequests: 1,
      unresolvedMappingCount: 0,
      durationsMs: [],
      percentilesMs: null,
    });

    expect(unmappedGroup.caseCount).toBe(2);
    expect(unmappedGroup.missingMappingCount).toBe(2);
    expect(unmappedGroup.unresolvedMappingCount).toBe(1);
    expect(unmappedGroup.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 0,
      measuredPullRequests: 0,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 0,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 1,
      durationsMs: [],
      percentilesMs: null,
    });

    expect(instantGroup.pullRequestDistribution).toEqual({
      rankConvention: 'nearest-rank',
      totalPullRequests: 1,
      measuredPullRequests: 1,
      unobservedPullRequests: 0,
      pendingPullRequests: 0,
      failedPullRequests: 0,
      latePullRequests: 0,
      missingAdmissionPullRequests: 0,
      unresolvedMappingCount: 0,
      durationsMs: [0],
      percentilesMs: {
        p50Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
        minMs: 0,
        maxMs: 0,
      },
    });

    // Empty assignments produce an empty group list after validating base evidence.
    expect(
      disciplineLatencyDistribution({
        receipts: [entry(r)],
        assignments: [],
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 200,
      }),
    ).toEqual({ version: 1, groups: [] });
    expect(unmappedBare).toBeDefined();
  });

  it.each([
    { n: 1, p50Ms: 10, p95Ms: 10, p99Ms: 10, minMs: 10, maxMs: 10 },
    { n: 2, p50Ms: 10, p95Ms: 20, p99Ms: 20, minMs: 10, maxMs: 20 },
    { n: 3, p50Ms: 20, p95Ms: 30, p99Ms: 30, minMs: 10, maxMs: 30 },
    { n: 19, p50Ms: 100, p95Ms: 190, p99Ms: 190, minMs: 10, maxMs: 190 },
    { n: 20, p50Ms: 100, p95Ms: 190, p99Ms: 200, minMs: 10, maxMs: 200 },
    { n: 21, p50Ms: 110, p95Ms: 200, p99Ms: 210, minMs: 10, maxMs: 210 },
    { n: 99, p50Ms: 500, p95Ms: 950, p99Ms: 990, minMs: 10, maxMs: 990 },
    { n: 100, p50Ms: 500, p95Ms: 950, p99Ms: 990, minMs: 10, maxMs: 1000 },
    { n: 101, p50Ms: 510, p95Ms: 960, p99Ms: 1000, minMs: 10, maxMs: 1010 },
  ])(
    'computes exact nearest-rank percentiles at rank boundary n=$n and matches firstReviewPrDistribution',
    ({ n, p50Ms, p95Ms, p99Ms, minMs, maxMs }) => {
      const input = buildRankedInput(n);
      const disciplineReport = disciplineLatencyDistribution(input);
      const presetReport = firstReviewPrDistribution({
        receipts: input.receipts,
        admissions: input.admissions,
        publications: input.publications,
        mappings: input.mappings,
        asOfMs: input.asOfMs,
        deadlineMs: input.deadlineMs,
      });

      expect(disciplineReport.groups).toHaveLength(1);
      const dist = disciplineReport.groups[0]!.pullRequestDistribution;
      expect(dist.rankConvention).toBe('nearest-rank');
      expect(dist.totalPullRequests).toBe(n);
      expect(dist.measuredPullRequests).toBe(n);
      expect(dist.unobservedPullRequests).toBe(0);
      expect(dist.percentilesMs).toEqual({ p50Ms, p95Ms, p99Ms, minMs, maxMs });
      expect(dist).toEqual(presetReport.groups[0]!.pullRequestDistribution);
    },
  );

  it('rejects duplicate, unknown, and incomplete-only assignments, preset-mismatched mappings, and unbound publications', () => {
    const r = receipt(50, [result('case-1', 'head-1')]);
    const c1 = r.results[0]!;
    const adm1 = admission(r, c1, 100);
    const failedRun = receipt(51, [result('only-failed', 'head-f')], { status: 'failed' });

    expect(() =>
      disciplineLatencyDistribution({
        receipts: [entry(r)],
        assignments: [assignment('case-1', 'api'), assignment('case-1', 'api')],
        mappings: [mapping(r, c1, 'org/repo', 1)],
        admissions: [adm1],
        publications: [],
        asOfMs: 500,
        deadlineMs: 200,
      }),
    ).toThrow(/Duplicate discipline first-review assignment/);

    expect(() =>
      disciplineLatencyDistribution({
        receipts: [entry(r)],
        assignments: [assignment('unknown-case', 'api')],
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 200,
      }),
    ).toThrow(/completed recorded case/);

    expect(() =>
      disciplineLatencyDistribution({
        receipts: [entry(failedRun)],
        assignments: [assignment('only-failed', 'api')],
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 200,
      }),
    ).toThrow(/completed recorded case/);

    expect(() =>
      disciplineLatencyDistribution({
        receipts: [entry(r)],
        assignments: [assignment('case-1', 'api')],
        mappings: [{ ...mapping(r, c1, 'org/repo', 1), preset: 'wrong-preset' }],
        admissions: [adm1],
        publications: [],
        asOfMs: 500,
        deadlineMs: 200,
      }),
    ).toThrow(/Invalid evaluation case pull-request mapping/);

    expect(() =>
      disciplineLatencyDistribution({
        receipts: [entry(r)],
        assignments: [assignment('case-1', 'api')],
        mappings: [mapping(r, c1, 'org/repo', 1)],
        admissions: [],
        publications: [publication(adm1, 'unbound', 200)],
        asOfMs: 500,
        deadlineMs: 200,
      }),
    ).toThrow(/Invalid or unbound verified publication/);
  });
});
