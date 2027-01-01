import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type {
  DisciplineCaseAssignment,
  DisciplineCorpusIdentity,
} from './discipline-corpus-metrics.js';
import { disciplineReceipts, type DisciplineReceiptsInput } from './discipline-receipts.js';
import {
  captureMappedInlineCommentsInput,
  mappedInlineCommentsReportFromSnapshot,
  type MappedInlineCommentsInput,
} from './mapped-inline-comments.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplineCommentDistributionInput extends DisciplineReceiptsInput {
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface DisciplineCommentDistributionGroup {
  readonly corpus: DisciplineCorpusIdentity;
  readonly configuration: {
    readonly agent: string;
    readonly agentVersion: string;
    readonly preset: string;
    readonly presetVersion: string;
    readonly model: string;
    readonly modelVersion: string;
  };
  readonly configurationDigests: readonly string[];
  readonly discipline: string;
  readonly completedRuns: number;
  readonly incompleteRuns: readonly { readonly runId: string; readonly status: string }[];
  readonly inlineCommentCoverage: {
    readonly completedCases: number;
    readonly mappedCases: number;
    readonly unmappedCases: number;
    readonly distinctPullRequests: number;
    readonly complete: boolean;
  };
  readonly totalInlineComments: number;
  readonly inlineCommentsPerMappedPr: number | null;
  readonly inlineCommentsPerMappedPrStatus: 'measured' | 'not_measured';
  readonly inlineVolumeDistribution: {
    readonly reviews: number;
    readonly frequencies: readonly {
      readonly inlineComments: number;
      readonly reviews: number;
    }[];
    readonly maximum: {
      readonly inlineComments: number;
      readonly pullRequests: readonly {
        readonly evaluationRunId: string;
        readonly repository: string;
        readonly pullRequestNumber: number;
      }[];
    };
  } | null;
  readonly inlineVolumeDistributionStatus: 'measured' | 'not_measured';
}

export interface DisciplineCommentDistributionReport {
  readonly version: 1;
  readonly groups: readonly DisciplineCommentDistributionGroup[];
}

interface ReviewAccumulator {
  count: number;
  readonly identity: {
    readonly evaluationRunId: string;
    readonly repository: string;
    readonly pullRequestNumber: number;
  };
}

interface GroupAccumulator {
  readonly corpus: DisciplineCorpusIdentity;
  readonly configuration: DisciplineCommentDistributionGroup['configuration'];
  readonly configurationDigests: Set<string>;
  readonly discipline: string;
  readonly completedRuns: Set<string>;
  readonly incompleteRuns: Map<string, { readonly runId: string; readonly status: string }>;
  completedCases: number;
  mappedCases: number;
  totalInlineComments: number;
  readonly reviews: Map<string, ReviewAccumulator>;
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const caseIdentity = (runId: string, caseId: string): string => JSON.stringify([runId, caseId]);

function readOwnDataProperty(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
    throw new Error('Invalid discipline comment distribution input');
  }
  return descriptor.value;
}

function groupTupleKey(
  corpus: DisciplineCorpusIdentity,
  configuration: RecordedConfiguration,
  discipline: string,
): string {
  return JSON.stringify([
    corpus.id,
    corpus.revision,
    corpus.digest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
    discipline,
  ]);
}

function compareGroupAccumulators(a: GroupAccumulator, b: GroupAccumulator): number {
  return (
    compareStrings(a.corpus.id, b.corpus.id) ||
    compareStrings(a.corpus.revision, b.corpus.revision) ||
    compareStrings(a.corpus.digest, b.corpus.digest) ||
    compareStrings(a.configuration.agent, b.configuration.agent) ||
    compareStrings(a.configuration.agentVersion, b.configuration.agentVersion) ||
    compareStrings(a.configuration.preset, b.configuration.preset) ||
    compareStrings(a.configuration.presetVersion, b.configuration.presetVersion) ||
    compareStrings(a.configuration.model, b.configuration.model) ||
    compareStrings(a.configuration.modelVersion, b.configuration.modelVersion) ||
    compareStrings(a.discipline, b.discipline)
  );
}

/**
 * Offline per-PR inline comment frequency distribution within each trusted
 * discipline, grouped by exact corpus identity and versioned agent, preset and
 * model configuration. Sums inline comments within each `(runId, normalized
 * repository, pullRequestNumber, discipline)` before counting frequencies,
 * including zero-comment reviews. Does not modify scoring, thresholds or live
 * reporting, and performs no I/O.
 */
export function disciplineCommentDistributionReport(
  input: DisciplineCommentDistributionInput,
): DisciplineCommentDistributionReport {
  if (!input || typeof input !== 'object' || Array.isArray(input) || isProxy(input)) {
    throw new Error('Invalid discipline comment distribution input');
  }

  const rawCorpus = readOwnDataProperty(input, 'corpus');
  const rawAssignments = readOwnDataProperty(input, 'assignments');
  const rawRuns = readOwnDataProperty(input, 'runs');
  const rawMappings = readOwnDataProperty(input, 'mappings');

  evaluationDocumentDigest(rawCorpus);
  evaluationDocumentDigest(rawAssignments);
  const corpus = JSON.parse(JSON.stringify(rawCorpus)) as DisciplineCorpusIdentity;
  const assignments = JSON.parse(JSON.stringify(rawAssignments)) as DisciplineCaseAssignment[];

  const snapshot = captureMappedInlineCommentsInput({
    evaluations: rawRuns as MappedInlineCommentsInput['evaluations'],
    mappings: rawMappings as MappedInlineCommentsInput['mappings'],
  });

  // Validate corpus identity, trusted assignments, receipt digests, replays and
  // incomplete runs via the canonical discipline receipts helper.
  const disciplineReport = disciplineReceipts({
    corpus,
    assignments,
    runs: snapshot.evaluations,
  });

  // Validate every pull-request mapping against completed runs and cases using
  // the same captured snapshot so caller-owned collections are never re-read.
  mappedInlineCommentsReportFromSnapshot(snapshot);

  const assignmentsByCase = new Map<string, string>(
    assignments.map((assignment) => [assignment.caseId, assignment.discipline]),
  );
  const allDisciplines = [...new Set(assignments.map((assignment) => assignment.discipline))].sort(
    compareStrings,
  );
  const mappingsByCase = new Map<string, EvaluationCasePullRequestMapping>(
    snapshot.mappings.map((mapping) => [
      caseIdentity(mapping.evaluationRunId, mapping.caseId),
      mapping,
    ]),
  );

  const groups = new Map<string, GroupAccumulator>();
  const getOrCreateGroup = (
    configuration: RecordedConfiguration,
    discipline: string,
  ): GroupAccumulator => {
    const key = groupTupleKey(disciplineReport.corpus, configuration, discipline);
    let group = groups.get(key);
    if (!group) {
      group = {
        corpus: Object.freeze({ ...disciplineReport.corpus }),
        configuration: Object.freeze({
          agent: configuration.agent,
          agentVersion: configuration.agentVersion,
          preset: configuration.preset,
          presetVersion: configuration.presetVersion,
          model: configuration.model,
          modelVersion: configuration.modelVersion,
        }),
        configurationDigests: new Set(),
        discipline,
        completedRuns: new Set(),
        incompleteRuns: new Map(),
        completedCases: 0,
        mappedCases: 0,
        totalInlineComments: 0,
        reviews: new Map(),
      };
      groups.set(key, group);
    }
    group.configurationDigests.add(evaluationDocumentDigest(configuration));
    return group;
  };

  const seenRuns = new Set<string>();
  for (const { receipt, configuration } of snapshot.evaluations) {
    if (seenRuns.has(receipt.runId)) continue;
    seenRuns.add(receipt.runId);

    if (receipt.outcome.status !== 'completed') {
      for (const discipline of allDisciplines) {
        const group = getOrCreateGroup(configuration, discipline);
        group.incompleteRuns.set(
          receipt.runId,
          Object.freeze({ runId: receipt.runId, status: receipt.outcome.status }),
        );
      }
      continue;
    }

    for (const result of receipt.results) {
      const discipline = assignmentsByCase.get(result.caseId);
      if (!discipline) continue;
      const group = getOrCreateGroup(configuration, discipline);
      group.completedRuns.add(receipt.runId);
      group.completedCases += 1;
      group.totalInlineComments += result.inlineComments;

      const mapping = mappingsByCase.get(caseIdentity(receipt.runId, result.caseId));
      if (!mapping) continue;
      group.mappedCases += 1;
      const normalizedRepository = mapping.repository.trim().toLowerCase();
      const reviewKey = JSON.stringify([
        receipt.runId,
        normalizedRepository,
        mapping.pullRequestNumber,
      ]);
      let review = group.reviews.get(reviewKey);
      if (!review) {
        review = {
          count: 0,
          identity: Object.freeze({
            evaluationRunId: receipt.runId,
            repository: normalizedRepository,
            pullRequestNumber: mapping.pullRequestNumber,
          }),
        };
        group.reviews.set(reviewKey, review);
      }
      review.count += result.inlineComments;
    }
  }

  const orderedGroups = [...groups.values()].sort(compareGroupAccumulators).map((group) => {
    const unmappedCases = group.completedCases - group.mappedCases;
    const distinctPullRequests = group.reviews.size;
    const complete =
      group.completedCases > 0 &&
      group.mappedCases === group.completedCases &&
      distinctPullRequests > 0;

    let inlineVolumeDistribution: DisciplineCommentDistributionGroup['inlineVolumeDistribution'] =
      null;
    if (complete) {
      const frequencies = new Map<number, number>();
      let maximum = -Infinity;
      for (const review of group.reviews.values()) {
        frequencies.set(review.count, (frequencies.get(review.count) ?? 0) + 1);
        if (review.count > maximum) maximum = review.count;
      }
      const maxPullRequests = [...group.reviews.values()]
        .filter((review) => review.count === maximum)
        .map((review) => review.identity)
        .sort(
          (a, b) =>
            compareStrings(a.evaluationRunId, b.evaluationRunId) ||
            compareStrings(a.repository, b.repository) ||
            a.pullRequestNumber - b.pullRequestNumber,
        );
      inlineVolumeDistribution = Object.freeze({
        reviews: group.reviews.size,
        frequencies: Object.freeze(
          [...frequencies.entries()]
            .sort(([a], [b]) => a - b)
            .map(([inlineComments, reviews]) => Object.freeze({ inlineComments, reviews })),
        ),
        maximum: Object.freeze({
          inlineComments: maximum,
          pullRequests: Object.freeze(maxPullRequests),
        }),
      });
    }

    return Object.freeze({
      corpus: group.corpus,
      configuration: group.configuration,
      configurationDigests: Object.freeze([...group.configurationDigests].sort(compareStrings)),
      discipline: group.discipline,
      completedRuns: group.completedRuns.size,
      incompleteRuns: Object.freeze(
        [...group.incompleteRuns.values()].sort((a, b) => compareStrings(a.runId, b.runId)),
      ),
      inlineCommentCoverage: Object.freeze({
        completedCases: group.completedCases,
        mappedCases: group.mappedCases,
        unmappedCases,
        distinctPullRequests,
        complete,
      }),
      totalInlineComments: group.totalInlineComments,
      inlineCommentsPerMappedPr: complete ? group.totalInlineComments / distinctPullRequests : null,
      inlineCommentsPerMappedPrStatus: complete ? ('measured' as const) : ('not_measured' as const),
      inlineVolumeDistribution,
      inlineVolumeDistributionStatus: complete ? ('measured' as const) : ('not_measured' as const),
    });
  });

  return Object.freeze({
    version: 1,
    groups: Object.freeze(orderedGroups),
  });
}
