import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from '../src/discipline-corpus-metrics.js';
import { disciplineFirstReview } from '../src/discipline-first-review.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { reviewLatencyByPullRequest } from '../src/review-latency-by-pull-request.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (value: string) => evaluationDocumentDigest(value);

const baseConfiguration = {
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

const makeConfiguration = (overrides: Partial<typeof baseConfiguration> = {}) => ({
  ...baseConfiguration,
  ...overrides,
});

const makeResult = (caseId: string, head: string): EvaluationCaseResult => ({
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

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  options: {
    status?: 'completed' | 'failed';
    configuration?: typeof baseConfiguration;
  } = {},
): EvaluationReceipt {
  const status = options.status ?? 'completed';
  const configuration = options.configuration ?? baseConfiguration;
  const outcome =
    status === 'completed'
      ? { status, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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

const entry = (receipt: EvaluationReceipt): GroupedReceiptInput => ({
  receipt,
  configuration: receipt.configuration as typeof baseConfiguration,
});

const makeAdmission = (
  receipt: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs: number,
  failedAtMs: number | null = null,
) => ({
  runId: receipt.runId,
  caseId: item.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const makePublication = (
  admission: ReturnType<typeof makeAdmission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  ...admission,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

const makeMapping = (
  receipt: EvaluationReceipt,
  item: EvaluationCaseResult,
  pullRequestNumber: number,
  repository = 'org/repo',
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: receipt.runId,
  caseId: item.caseId,
  repository,
  pullRequestNumber,
  preset: (receipt.configuration as typeof baseConfiguration).preset,
});

const makeAssignment = (caseId: string, discipline: string): DisciplineCaseAssignment => ({
  caseId,
  discipline,
});

const groupKeyOf = (corpusDigest: string, configuration: typeof baseConfiguration) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

function findIndependentGroup(
  report: ReturnType<typeof reviewLatencyByPullRequest>,
  corpusDigest: string,
  configuration: typeof baseConfiguration,
) {
  const target = groupKeyOf(corpusDigest, configuration);
  const group = report.groups.find(
    (item) => groupKeyOf(item.corpusDigest, item.configuration) === target,
  );
  if (!group) throw new Error(`Missing independent group for ${target}`);
  return group;
}

describe('discipline latency index', () => {
  it('matches independent reviewLatencyByPullRequest calls for overlapping disciplines, mapped without admission, and admitted without mapping', () => {
    const r = makeReceipt(1, [
      makeResult('overlap', 'head-overlap'),
      makeResult('mapped-no-admission', 'head-mapped'),
      makeResult('admitted-no-mapping', 'head-admitted'),
      makeResult('unassigned-case', 'head-unassigned'),
    ]);
    const [overlap, mappedNoAdmission, admittedNoMapping, unassigned] = r.results;
    const overlapAdmission = makeAdmission(r, overlap!, 100);
    const admittedNoMappingAdmission = makeAdmission(r, admittedNoMapping!, 150);
    const unassignedAdmission = makeAdmission(r, unassigned!, 120);
    const overlapPublication = makePublication(overlapAdmission, 'pub-overlap', 180);
    const unassignedPublication = makePublication(unassignedAdmission, 'pub-unassigned', 140);

    const report = disciplineFirstReview({
      receipts: [entry(r)],
      assignments: [
        makeAssignment('overlap', 'api'),
        makeAssignment('overlap', 'web'),
        makeAssignment('mapped-no-admission', 'api'),
        makeAssignment('admitted-no-mapping', 'web'),
      ],
      mappings: [
        makeMapping(r, overlap!, 10),
        makeMapping(r, mappedNoAdmission!, 11),
        makeMapping(r, unassigned!, 99),
      ],
      admissions: [overlapAdmission, admittedNoMappingAdmission, unassignedAdmission],
      publications: [overlapPublication, unassignedPublication],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const apiIndependent = findIndependentGroup(
      reviewLatencyByPullRequest({
        receipts: [entry(r)],
        mappings: [makeMapping(r, overlap!, 10), makeMapping(r, mappedNoAdmission!, 11)],
        admissions: [overlapAdmission],
        publications: [overlapPublication],
        asOfMs: 500,
        deadlineMs: 100,
      }),
      r.corpusDigest,
      baseConfiguration,
    );
    const webIndependent = findIndependentGroup(
      reviewLatencyByPullRequest({
        receipts: [entry(r)],
        mappings: [makeMapping(r, overlap!, 10)],
        admissions: [overlapAdmission, admittedNoMappingAdmission],
        publications: [overlapPublication],
        asOfMs: 500,
        deadlineMs: 100,
      }),
      r.corpusDigest,
      baseConfiguration,
    );

    expect(report.groups).toHaveLength(2);
    const api = report.groups.find((group) => group.discipline === 'api')!;
    const web = report.groups.find((group) => group.discipline === 'web')!;

    expect(api).toEqual({
      corpusDigest: r.corpusDigest,
      configuration: baseConfiguration,
      discipline: 'api',
      caseCount: 2,
      missingMappingCount: 0,
      pullRequestLatency: apiIndependent.pullRequestLatency,
      unresolvedMappingCount: apiIndependent.unresolvedMappingCount,
      unresolvedMappings: apiIndependent.unresolvedMappings,
    });
    expect(api.pullRequestLatency).toEqual([
      expect.objectContaining({
        repository: 'org/repo',
        pullRequestNumber: 10,
        caseCount: 1,
        observedCases: 1,
        missingAdmissionCount: 0,
      }),
      expect.objectContaining({
        repository: 'org/repo',
        pullRequestNumber: 11,
        caseCount: 0,
        observedCases: 0,
        missingAdmissionCount: 1,
      }),
    ]);

    expect(web).toEqual({
      corpusDigest: r.corpusDigest,
      configuration: baseConfiguration,
      discipline: 'web',
      caseCount: 2,
      missingMappingCount: 1,
      pullRequestLatency: webIndependent.pullRequestLatency,
      unresolvedMappingCount: webIndependent.unresolvedMappingCount,
      unresolvedMappings: webIndependent.unresolvedMappings,
    });
    expect(web.unresolvedMappings).toEqual([
      { runId: r.runId, caseId: 'admitted-no-mapping', headDigest: admittedNoMapping!.headDigest },
    ]);
  });

  it('scopes mapping lookups by both evaluationRunId and caseId when case IDs are reused across runs', () => {
    const configA = makeConfiguration({ preset: 'preset-a' });
    const configB = makeConfiguration({ preset: 'preset-b' });
    const runA = makeReceipt(10, [makeResult('shared-id', 'head-a')], { configuration: configA });
    const runB = makeReceipt(11, [makeResult('shared-id', 'head-b')], { configuration: configB });

    const admA = makeAdmission(runA, runA.results[0]!, 100);
    const admB = makeAdmission(runB, runB.results[0]!, 200);
    const pubA = makePublication(admA, 'pub-a', 150);
    const pubB = makePublication(admB, 'pub-b', 350);
    const mapA = makeMapping(runA, runA.results[0]!, 42);

    const report = disciplineFirstReview({
      receipts: [entry(runA), entry(runB)],
      assignments: [makeAssignment('shared-id', 'api')],
      mappings: [mapA],
      admissions: [admA, admB],
      publications: [pubA, pubB],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const independent = reviewLatencyByPullRequest({
      receipts: [entry(runA), entry(runB)],
      mappings: [mapA],
      admissions: [admA, admB],
      publications: [pubA, pubB],
      asOfMs: 500,
      deadlineMs: 100,
    });
    const independentA = findIndependentGroup(independent, runA.corpusDigest, configA);
    const independentB = findIndependentGroup(independent, runB.corpusDigest, configB);

    expect(report.groups).toHaveLength(2);
    const groupA = report.groups.find((group) => group.configuration.preset === 'preset-a')!;
    const groupB = report.groups.find((group) => group.configuration.preset === 'preset-b')!;

    expect(groupA.caseCount).toBe(1);
    expect(groupA.missingMappingCount).toBe(0);
    expect(groupA.pullRequestLatency).toEqual(independentA.pullRequestLatency);
    expect(groupA.unresolvedMappingCount).toBe(0);

    expect(groupB.caseCount).toBe(1);
    expect(groupB.missingMappingCount).toBe(1);
    expect(groupB.pullRequestLatency).toEqual(independentB.pullRequestLatency);
    expect(groupB.unresolvedMappingCount).toBe(1);
    expect(groupB.unresolvedMappings).toEqual([
      { runId: runB.runId, caseId: 'shared-id', headDigest: runB.results[0]!.headDigest },
    ]);
  });

  it('deduplicates identical receipt replays without double counting cases or missing mappings', () => {
    const r = makeReceipt(20, [
      makeResult('mapped', 'head-mapped'),
      makeResult('unmapped', 'head-unmapped'),
    ]);
    const admMapped = makeAdmission(r, r.results[0]!, 100);
    const admUnmapped = makeAdmission(r, r.results[1]!, 100);
    const pubMapped = makePublication(admMapped, 'pub-mapped', 175);
    const mapMapped = makeMapping(r, r.results[0]!, 7);

    const single = disciplineFirstReview({
      receipts: [entry(r)],
      assignments: [makeAssignment('mapped', 'core'), makeAssignment('unmapped', 'core')],
      mappings: [mapMapped],
      admissions: [admMapped, admUnmapped],
      publications: [pubMapped],
      asOfMs: 500,
      deadlineMs: 100,
    });
    const replayed = disciplineFirstReview({
      receipts: [entry(r), entry(r)],
      assignments: [makeAssignment('mapped', 'core'), makeAssignment('unmapped', 'core')],
      mappings: [mapMapped],
      admissions: [admMapped, admUnmapped],
      publications: [pubMapped],
      asOfMs: 500,
      deadlineMs: 100,
    });
    const independent = findIndependentGroup(
      reviewLatencyByPullRequest({
        receipts: [entry(r)],
        mappings: [mapMapped],
        admissions: [admMapped, admUnmapped],
        publications: [pubMapped],
        asOfMs: 500,
        deadlineMs: 100,
      }),
      r.corpusDigest,
      baseConfiguration,
    );

    expect(replayed).toEqual(single);
    expect(replayed.groups[0]).toMatchObject({
      discipline: 'core',
      caseCount: 2,
      missingMappingCount: 1,
      pullRequestLatency: independent.pullRequestLatency,
      unresolvedMappingCount: independent.unresolvedMappingCount,
      unresolvedMappings: independent.unresolvedMappings,
    });
  });

  it('validates the entire evidence set before selecting discipline subsets', () => {
    const r = makeReceipt(30, [
      makeResult('assigned', 'head-assigned'),
      makeResult('unassigned', 'head-unassigned'),
    ]);
    const admAssigned = makeAdmission(r, r.results[0]!, 100);

    expect(() =>
      disciplineFirstReview({
        receipts: [entry(r)],
        assignments: [makeAssignment('assigned', 'api')],
        mappings: [
          makeMapping(r, r.results[0]!, 1),
          {
            evaluationRunId: r.runId,
            caseId: 'unassigned',
            repository: 'org/repo',
            pullRequestNumber: 0,
            preset: baseConfiguration.preset,
          },
        ],
        admissions: [admAssigned],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow(/Invalid evaluation case pull-request mapping/);

    expect(() =>
      disciplineFirstReview({
        receipts: [entry(r)],
        assignments: [makeAssignment('assigned', 'api'), makeAssignment('assigned', 'api')],
        mappings: [makeMapping(r, r.results[0]!, 1)],
        admissions: [admAssigned],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow(/Duplicate discipline first-review assignment/);

    const failedRun = makeReceipt(31, [makeResult('failed-only', 'head-failed')], {
      status: 'failed',
    });
    expect(() =>
      disciplineFirstReview({
        receipts: [entry(failedRun)],
        assignments: [makeAssignment('failed-only', 'api')],
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow(/completed recorded case/);
  });

  it('projects a sizable deterministic sparse fixture identically to independent per-discipline calls', () => {
    const runCount = 20;
    const disciplinesPerRun = 2;
    const casesPerDiscipline = 10;
    const disciplineCount = runCount * disciplinesPerRun;

    const receipts: GroupedReceiptInput[] = [];
    const assignments: DisciplineCaseAssignment[] = [];
    const mappings: EvaluationCasePullRequestMapping[] = [];
    const admissions: ReturnType<typeof makeAdmission>[] = [];
    const publications: ReturnType<typeof makePublication>[] = [];

    for (let rIdx = 0; rIdx < runCount; rIdx++) {
      const runResults: EvaluationCaseResult[] = [];
      for (let localD = 0; localD < disciplinesPerRun; localD++) {
        const d = rIdx * disciplinesPerRun + localD;
        for (let i = 0; i < casesPerDiscipline; i++) {
          const id = `d${String(d).padStart(3, '0')}-c${String(i).padStart(3, '0')}`;
          runResults.push(makeResult(id, `head-${id}`));
        }
      }
      const r = makeReceipt(100 + rIdx, runResults);
      receipts.push(entry(r));

      for (let localD = 0; localD < disciplinesPerRun; localD++) {
        const d = rIdx * disciplinesPerRun + localD;
        const discipline = `discipline-${String(d).padStart(3, '0')}`;
        for (let i = 0; i < casesPerDiscipline; i++) {
          const item = runResults[localD * casesPerDiscipline + i]!;
          assignments.push(makeAssignment(item.caseId, discipline));
          // Sparse patterns per discipline:
          // i === 0: admitted without mapping
          // i === 1: mapped without admission
          // i >= 2: mapped, admitted, and published (deterministic latency)
          if (i !== 0) {
            mappings.push(makeMapping(r, item, d * 100 + i + 1));
          }
          if (i !== 1) {
            const admittedAtMs = 1000 + d * 10 + i;
            const adm = makeAdmission(r, item, admittedAtMs);
            admissions.push(adm);
            if (i >= 2) {
              const duration = i % 3 === 0 ? 120 : 60;
              publications.push(
                makePublication(adm, `pub-${item.caseId}`, admittedAtMs + duration),
              );
            }
          }
        }
      }
    }

    const report = disciplineFirstReview({
      receipts,
      assignments,
      mappings,
      admissions,
      publications,
      asOfMs: 5000,
      deadlineMs: 100,
    });

    expect(report.groups).toHaveLength(disciplineCount);
    for (const d of [0, 19, 39]) {
      const discipline = `discipline-${String(d).padStart(3, '0')}`;
      const prefix = `d${String(d).padStart(3, '0')}-`;
      const selectedMappings = mappings.filter((item) => item.caseId.startsWith(prefix));
      const selectedAdmissions = admissions.filter((item) => item.caseId.startsWith(prefix));
      const selectedBindings = new Set(
        selectedAdmissions.map((item) =>
          JSON.stringify([
            item.runId,
            item.caseId,
            item.corpusDigest,
            item.configurationDigest,
            item.headDigest,
          ]),
        ),
      );
      const selectedPublications = publications.filter((item) =>
        selectedBindings.has(
          JSON.stringify([
            item.runId,
            item.caseId,
            item.corpusDigest,
            item.configurationDigest,
            item.headDigest,
          ]),
        ),
      );
      const independent = findIndependentGroup(
        reviewLatencyByPullRequest({
          receipts,
          mappings: selectedMappings,
          admissions: selectedAdmissions,
          publications: selectedPublications,
          asOfMs: 5000,
          deadlineMs: 100,
        }),
        receipts[0]!.receipt.corpusDigest,
        baseConfiguration,
      );

      const group = report.groups.find((item) => item.discipline === discipline)!;
      expect(group).toEqual({
        corpusDigest: receipts[0]!.receipt.corpusDigest,
        configuration: baseConfiguration,
        discipline,
        caseCount: casesPerDiscipline,
        missingMappingCount: 1,
        pullRequestLatency: independent.pullRequestLatency,
        unresolvedMappingCount: independent.unresolvedMappingCount,
        unresolvedMappings: independent.unresolvedMappings,
      });
    }
  });
});
