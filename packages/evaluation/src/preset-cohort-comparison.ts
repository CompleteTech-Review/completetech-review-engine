import type { EvaluationReceipt } from '@ctr/db';
import {
  combinedPresetMetricsReport,
  type CombinedPresetMetricsInput,
  type CombinedPresetMetricsReport,
} from './combined-preset-metrics.js';

export interface PresetCohortSelector {
  readonly corpusDigest: string;
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
}

export interface PresetCohortComparisonInput extends CombinedPresetMetricsInput {
  readonly baseline: PresetCohortSelector;
  readonly candidate: PresetCohortSelector;
}

export interface PresetCohortPullRequest {
  readonly repository: string;
  readonly pullRequestNumber: number;
}

export interface PresetCohortPullRequestMismatch {
  readonly caseId: string;
  readonly baseline: PresetCohortPullRequest | null;
  readonly candidate: PresetCohortPullRequest | null;
}

export interface PresetCohortRevisionChecks {
  readonly corpusDigestMatches: boolean;
  readonly agentMatches: boolean;
  readonly agentVersionMatches: boolean;
  readonly modelMatches: boolean;
  readonly modelVersionMatches: boolean;
  readonly presetDistinct: boolean;
  readonly allSharedRevisionsMatch: boolean;
}

export interface PresetCohortIdentity {
  readonly corpusDigest: string;
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
  readonly configurationDigests: readonly string[];
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly incompleteRuns: readonly { runId: string; status: string }[];
}

export interface PresetCohortSideMetrics {
  readonly preset: string;
  readonly presetVersion: string;
  readonly configurationDigests: readonly string[];
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly quality: {
    readonly truePositives: number;
    readonly falsePositives: number;
    readonly falseNegatives: number;
    readonly precision: number | null;
    readonly recall: number | null;
    readonly blockingTruePositives: number;
    readonly blockingFalsePositives: number;
    readonly blockingPrecision: number | null;
    readonly cleanCases: number;
    readonly falseBlocks: number;
    readonly falseBlockRate: number | null;
  } | null;
  readonly inline: {
    readonly inlineCommentsPerPr: number;
  } | null;
  readonly cost: {
    readonly status: 'measured' | 'not_measured';
    readonly coverage: CombinedPresetMetricsReport['groups'][number]['costCoverage'];
    readonly costPerPr: CombinedPresetMetricsReport['groups'][number]['costPerPr'];
  };
  readonly firstReview: {
    readonly status: 'measured' | 'partial' | 'not_measured';
    readonly missingAdmissionCount: number;
    readonly sampleCount: number;
    readonly pending: number;
    readonly failed: number;
    readonly late: number;
    readonly durationsMs: readonly number[];
  };
}

export type PresetCohortIncomparabilityReason =
  | 'agent_mismatch'
  | 'agent_version_mismatch'
  | 'case_digest_mismatch'
  | 'corpus_digest_mismatch'
  | 'duplicate_cases'
  | 'head_digest_mismatch'
  | 'incomplete_runs'
  | 'missing_cases'
  | 'missing_pr_mapping'
  | 'model_mismatch'
  | 'model_version_mismatch'
  | 'no_completed_cases'
  | 'pr_mapping_mismatch'
  | 'preset_not_distinct';

export interface PresetCohortComparisonReport {
  readonly version: 1;
  readonly comparable: boolean;
  readonly reasons: readonly PresetCohortIncomparabilityReason[];
  readonly baseline: PresetCohortIdentity;
  readonly candidate: PresetCohortIdentity;
  readonly revisions: PresetCohortRevisionChecks;
  readonly incompleteRuns: {
    readonly hasIncompleteRuns: boolean;
    readonly baseline: readonly { runId: string; status: string }[];
    readonly candidate: readonly { runId: string; status: string }[];
  };
  readonly cohort: {
    readonly sameCompletedCaseAndHeadSet: boolean;
    readonly pullRequestMappingsMatch: boolean;
    readonly caseIds: readonly string[];
    readonly missingInBaseline: readonly string[];
    readonly missingInCandidate: readonly string[];
    readonly duplicateCaseIds: {
      readonly baseline: readonly string[];
      readonly candidate: readonly string[];
    };
    readonly caseDigestMismatches: readonly string[];
    readonly headDigestMismatches: readonly string[];
    readonly missingMappingCaseIds: {
      readonly baseline: readonly string[];
      readonly candidate: readonly string[];
    };
    readonly pullRequestMappingMismatches: readonly PresetCohortPullRequestMismatch[];
  };
  readonly sideBySide: {
    readonly baseline: PresetCohortSideMetrics;
    readonly candidate: PresetCohortSideMetrics;
  } | null;
}

type CombinedGroup = CombinedPresetMetricsReport['groups'][number];

interface CohortCaseRecord {
  readonly caseDigest: string;
  readonly headDigest: string;
  readonly pullRequest: PresetCohortPullRequest | null;
}

interface CohortCaseIndex {
  readonly byCaseId: Map<string, CohortCaseRecord>;
  readonly duplicateCaseIds: string[];
  readonly missingMappingCaseIds: string[];
}

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const selectorFields = [
  'corpusDigest',
  'agent',
  'agentVersion',
  'preset',
  'presetVersion',
  'model',
  'modelVersion',
] as const;

const groupKey = (selector: PresetCohortSelector) =>
  JSON.stringify([
    selector.corpusDigest,
    selector.agent,
    selector.agentVersion,
    selector.preset,
    selector.presetVersion,
    selector.model,
    selector.modelVersion,
  ]);

const selectorFromGroup = (group: CombinedGroup): PresetCohortSelector => ({
  corpusDigest: group.corpusDigest,
  agent: group.configuration.agent,
  agentVersion: group.configuration.agentVersion,
  preset: group.configuration.preset,
  presetVersion: group.configuration.presetVersion,
  model: group.configuration.model,
  modelVersion: group.configuration.modelVersion,
});

function assertSelector(value: unknown, label: string): PresetCohortSelector {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label} preset cohort selector`);
  }
  const record = value as Record<string, unknown>;
  for (const field of selectorFields) {
    const fieldValue = record[field];
    if (typeof fieldValue !== 'string' || fieldValue.trim().length === 0) {
      throw new Error(`Invalid ${label} preset cohort selector: ${field}`);
    }
  }
  return {
    corpusDigest: record.corpusDigest as string,
    agent: record.agent as string,
    agentVersion: record.agentVersion as string,
    preset: record.preset as string,
    presetVersion: record.presetVersion as string,
    model: record.model as string,
    modelVersion: record.modelVersion as string,
  };
}

function buildIdentity(group: CombinedGroup): PresetCohortIdentity {
  return {
    corpusDigest: group.corpusDigest,
    agent: group.configuration.agent,
    agentVersion: group.configuration.agentVersion,
    preset: group.configuration.preset,
    presetVersion: group.configuration.presetVersion,
    model: group.configuration.model,
    modelVersion: group.configuration.modelVersion,
    configurationDigests: [...group.configurationDigests],
    completedRuns: group.completedRuns,
    completedCases: group.completedCases,
    incompleteRuns: group.incompleteRuns.map((run) => ({ runId: run.runId, status: run.status })),
  };
}

function deriveFirstReviewStatus(group: CombinedGroup): 'measured' | 'partial' | 'not_measured' {
  if (group.firstReview.durationsMs.length === 0) return 'not_measured';
  if (
    group.missingAdmissionCount > 0 ||
    group.firstReview.pending > 0 ||
    group.firstReview.failed > 0 ||
    group.firstReview.durationsMs.length < group.completedCases
  ) {
    return 'partial';
  }
  return 'measured';
}

function buildSideMetrics(group: CombinedGroup): PresetCohortSideMetrics {
  const m = group.metrics;
  return {
    preset: group.configuration.preset,
    presetVersion: group.configuration.presetVersion,
    configurationDigests: [...group.configurationDigests],
    completedRuns: group.completedRuns,
    completedCases: group.completedCases,
    quality: m
      ? {
          truePositives: m.truePositives,
          falsePositives: m.falsePositives,
          falseNegatives: m.falseNegatives,
          precision: m.precision,
          recall: m.recall,
          blockingTruePositives: m.blockingTruePositives,
          blockingFalsePositives: m.blockingFalsePositives,
          blockingPrecision: m.blockingPrecision,
          cleanCases: m.cleanCases,
          falseBlocks: m.falseBlocks,
          falseBlockRate: m.falseBlockRate,
        }
      : null,
    inline: m ? { inlineCommentsPerPr: m.inlineCommentsPerPr } : null,
    cost: {
      status: group.costPerPrStatus,
      coverage: { ...group.costCoverage },
      costPerPr: group.costPerPr ? { ...group.costPerPr } : null,
    },
    firstReview: {
      status: deriveFirstReviewStatus(group),
      missingAdmissionCount: group.missingAdmissionCount,
      sampleCount: group.firstReview.sampleCount,
      pending: group.firstReview.pending,
      failed: group.firstReview.failed,
      late: group.firstReview.late,
      durationsMs: [...group.firstReview.durationsMs],
    },
  };
}

function samePullRequest(
  a: PresetCohortPullRequest | null,
  b: PresetCohortPullRequest | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.repository === b.repository && a.pullRequestNumber === b.pullRequestNumber;
}

function indexCohortCases(
  targetKey: string,
  runsById: Map<string, { receipt: EvaluationReceipt; groupKey: string }>,
  mappingsByRunAndCase: Map<string, PresetCohortPullRequest>,
): CohortCaseIndex {
  const byCaseId = new Map<string, CohortCaseRecord>();
  const duplicateCaseIds = new Set<string>();
  const missingMappingCaseIds = new Set<string>();

  for (const [runId, entry] of runsById) {
    if (entry.groupKey !== targetKey || entry.receipt.outcome.status !== 'completed') continue;
    for (const item of entry.receipt.results) {
      const mapping = mappingsByRunAndCase.get(JSON.stringify([runId, item.caseId])) ?? null;
      if (mapping === null) missingMappingCaseIds.add(item.caseId);
      if (byCaseId.has(item.caseId)) {
        duplicateCaseIds.add(item.caseId);
        continue;
      }
      byCaseId.set(item.caseId, {
        caseDigest: item.caseDigest,
        headDigest: item.headDigest,
        pullRequest: mapping,
      });
    }
  }

  return {
    byCaseId,
    duplicateCaseIds: [...duplicateCaseIds].sort(compareStrings),
    missingMappingCaseIds: [...missingMappingCaseIds].sort(compareStrings),
  };
}

/**
 * Performs an offline paired comparison of two versioned presets built on
 * `combinedPresetMetricsReport` and the underlying caller-trusted receipt inputs.
 * Performs no I/O, ranking, tolerance selection, or baseline publication.
 */
export function comparePresetCohorts(
  input: PresetCohortComparisonInput,
): PresetCohortComparisonReport {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid preset cohort comparison input');
  }
  const baselineSelector = assertSelector(input.baseline, 'baseline');
  const candidateSelector = assertSelector(input.candidate, 'candidate');
  const baselineKey = groupKey(baselineSelector);
  const candidateKey = groupKey(candidateSelector);
  if (baselineKey === candidateKey) {
    throw new Error('Baseline and candidate selectors must identify distinct versioned presets');
  }

  const combined = combinedPresetMetricsReport({
    evaluations: input.evaluations,
    mappings: input.mappings,
    observations: input.observations,
    admissions: input.admissions,
    publications: input.publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  });

  const groupsByKey = new Map(
    combined.groups.map((group) => [groupKey(selectorFromGroup(group)), group]),
  );
  const baselineGroup = groupsByKey.get(baselineKey);
  const candidateGroup = groupsByKey.get(candidateKey);
  if (!baselineGroup || !candidateGroup) {
    throw new Error('Selected preset cohort not found in evaluation inputs');
  }

  const runsById = new Map<string, { receipt: EvaluationReceipt; groupKey: string }>();
  for (const { receipt, configuration } of input.evaluations) {
    if (runsById.has(receipt.runId)) continue;
    runsById.set(receipt.runId, {
      receipt,
      groupKey: groupKey({
        corpusDigest: receipt.corpusDigest,
        agent: configuration.agent,
        agentVersion: configuration.agentVersion,
        preset: configuration.preset,
        presetVersion: configuration.presetVersion,
        model: configuration.model,
        modelVersion: configuration.modelVersion,
      }),
    });
  }

  const mappingsByRunAndCase = new Map<string, PresetCohortPullRequest>();
  for (const mapping of input.mappings) {
    mappingsByRunAndCase.set(JSON.stringify([mapping.evaluationRunId, mapping.caseId]), {
      repository: mapping.repository,
      pullRequestNumber: mapping.pullRequestNumber,
    });
  }

  const baselineIndex = indexCohortCases(baselineKey, runsById, mappingsByRunAndCase);
  const candidateIndex = indexCohortCases(candidateKey, runsById, mappingsByRunAndCase);

  const allCaseIds = [
    ...new Set([...baselineIndex.byCaseId.keys(), ...candidateIndex.byCaseId.keys()]),
  ].sort(compareStrings);
  const missingInBaseline: string[] = [];
  const missingInCandidate: string[] = [];
  const caseDigestMismatches: string[] = [];
  const headDigestMismatches: string[] = [];
  const pullRequestMappingMismatches: PresetCohortPullRequestMismatch[] = [];

  for (const caseId of allCaseIds) {
    const baseCase = baselineIndex.byCaseId.get(caseId);
    const candCase = candidateIndex.byCaseId.get(caseId);
    if (!baseCase) {
      missingInBaseline.push(caseId);
      continue;
    }
    if (!candCase) {
      missingInCandidate.push(caseId);
      continue;
    }
    if (baseCase.caseDigest !== candCase.caseDigest) caseDigestMismatches.push(caseId);
    if (baseCase.headDigest !== candCase.headDigest) headDigestMismatches.push(caseId);
    if (!samePullRequest(baseCase.pullRequest, candCase.pullRequest)) {
      pullRequestMappingMismatches.push({
        caseId,
        baseline: baseCase.pullRequest ? { ...baseCase.pullRequest } : null,
        candidate: candCase.pullRequest ? { ...candCase.pullRequest } : null,
      });
    }
  }

  const corpusDigestMatches = baselineSelector.corpusDigest === candidateSelector.corpusDigest;
  const agentMatches = baselineSelector.agent === candidateSelector.agent;
  const agentVersionMatches = baselineSelector.agentVersion === candidateSelector.agentVersion;
  const modelMatches = baselineSelector.model === candidateSelector.model;
  const modelVersionMatches = baselineSelector.modelVersion === candidateSelector.modelVersion;
  const presetDistinct =
    baselineSelector.preset !== candidateSelector.preset ||
    baselineSelector.presetVersion !== candidateSelector.presetVersion;
  const allSharedRevisionsMatch =
    corpusDigestMatches &&
    agentMatches &&
    agentVersionMatches &&
    modelMatches &&
    modelVersionMatches;

  const hasCompletedCases = baselineGroup.completedCases > 0 && candidateGroup.completedCases > 0;
  const hasDuplicates =
    baselineIndex.duplicateCaseIds.length > 0 || candidateIndex.duplicateCaseIds.length > 0;
  const hasMissingCases = missingInBaseline.length > 0 || missingInCandidate.length > 0;
  const hasMissingMappings =
    baselineIndex.missingMappingCaseIds.length > 0 ||
    candidateIndex.missingMappingCaseIds.length > 0;
  const hasIncompleteRuns =
    baselineGroup.incompleteRuns.length > 0 || candidateGroup.incompleteRuns.length > 0;

  const sameCompletedCaseAndHeadSet =
    hasCompletedCases &&
    !hasDuplicates &&
    !hasMissingCases &&
    caseDigestMismatches.length === 0 &&
    headDigestMismatches.length === 0;
  const pullRequestMappingsMatch = !hasMissingMappings && pullRequestMappingMismatches.length === 0;

  const reasons: PresetCohortIncomparabilityReason[] = [];
  if (!corpusDigestMatches) reasons.push('corpus_digest_mismatch');
  if (!agentMatches) reasons.push('agent_mismatch');
  if (!agentVersionMatches) reasons.push('agent_version_mismatch');
  if (!modelMatches) reasons.push('model_mismatch');
  if (!modelVersionMatches) reasons.push('model_version_mismatch');
  if (!presetDistinct) reasons.push('preset_not_distinct');
  if (!hasCompletedCases) reasons.push('no_completed_cases');
  if (hasDuplicates) reasons.push('duplicate_cases');
  if (hasMissingCases) reasons.push('missing_cases');
  if (caseDigestMismatches.length > 0) reasons.push('case_digest_mismatch');
  if (headDigestMismatches.length > 0) reasons.push('head_digest_mismatch');
  if (hasMissingMappings) reasons.push('missing_pr_mapping');
  if (pullRequestMappingMismatches.length > 0) reasons.push('pr_mapping_mismatch');
  if (hasIncompleteRuns) reasons.push('incomplete_runs');
  reasons.sort(compareStrings);

  const comparable =
    allSharedRevisionsMatch &&
    presetDistinct &&
    sameCompletedCaseAndHeadSet &&
    pullRequestMappingsMatch &&
    !hasIncompleteRuns;

  const baselineIdentity = buildIdentity(baselineGroup);
  const candidateIdentity = buildIdentity(candidateGroup);

  return {
    version: 1,
    comparable,
    reasons,
    baseline: baselineIdentity,
    candidate: candidateIdentity,
    revisions: {
      corpusDigestMatches,
      agentMatches,
      agentVersionMatches,
      modelMatches,
      modelVersionMatches,
      presetDistinct,
      allSharedRevisionsMatch,
    },
    incompleteRuns: {
      hasIncompleteRuns,
      baseline: baselineIdentity.incompleteRuns,
      candidate: candidateIdentity.incompleteRuns,
    },
    cohort: {
      sameCompletedCaseAndHeadSet,
      pullRequestMappingsMatch,
      caseIds: allCaseIds,
      missingInBaseline,
      missingInCandidate,
      duplicateCaseIds: {
        baseline: baselineIndex.duplicateCaseIds,
        candidate: candidateIndex.duplicateCaseIds,
      },
      caseDigestMismatches,
      headDigestMismatches,
      missingMappingCaseIds: {
        baseline: baselineIndex.missingMappingCaseIds,
        candidate: candidateIndex.missingMappingCaseIds,
      },
      pullRequestMappingMismatches,
    },
    sideBySide: comparable
      ? {
          baseline: buildSideMetrics(baselineGroup),
          candidate: buildSideMetrics(candidateGroup),
        }
      : null,
  };
}
