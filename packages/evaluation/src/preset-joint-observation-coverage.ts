import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import {
  combinedPresetMetricsReport,
  type CombinedPresetMetricsInput,
  type CombinedPresetMetricsReport,
} from './combined-preset-metrics.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface JointObservationCoverageCounts {
  /** Completed evaluation cases in this exact versioned group (denominator). */
  readonly completedCases: number;
  /** Completed cases with both an actual cost observation and a verified publication at or before asOfMs. */
  readonly both: number;
  /** Completed cases with an actual cost observation only. */
  readonly costOnly: number;
  /** Completed cases with a verified publication at or before asOfMs only. */
  readonly durationOnly: number;
  /** Completed cases with neither an actual cost observation nor a verified publication at or before asOfMs. */
  readonly neither: number;
}

export interface PresetJointObservationCoverageGroup {
  readonly corpusDigest: string;
  readonly configuration: CombinedPresetMetricsReport['groups'][number]['configuration'];
  readonly configurationDigests: CombinedPresetMetricsReport['groups'][number]['configurationDigests'];
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly incompleteRuns: CombinedPresetMetricsReport['groups'][number]['incompleteRuns'];
  readonly missingAdmissionCount: number;
  readonly jointCoverage: JointObservationCoverageCounts;
  readonly costCoverage: CombinedPresetMetricsReport['groups'][number]['costCoverage'];
  readonly firstReview: CombinedPresetMetricsReport['groups'][number]['firstReview'];
}

export interface PresetJointObservationCoverageReport {
  readonly version: 1;
  readonly groups: PresetJointObservationCoverageGroup[];
}

const INPUT_KEYS = [
  'evaluations',
  'mappings',
  'observations',
  'admissions',
  'publications',
  'asOfMs',
  'deadlineMs',
] as const;

const safeTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const caseKey = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);

const bindingKey = (value: {
  runId: string;
  caseId: string;
  corpusDigest: string;
  configurationDigest: string;
  headDigest: string;
}) =>
  JSON.stringify([
    value.runId,
    value.caseId,
    value.corpusDigest,
    value.configurationDigest,
    value.headDigest,
  ]);

const groupKeyOf = (corpusDigest: string, configuration: GroupedReceiptInput['configuration']) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

function assertPlainInput(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value))
    throw new Error('Invalid joint observation coverage input');
  const keys = Object.keys(value);
  if (
    Object.getPrototypeOf(value) !== Object.prototype ||
    keys.length !== INPUT_KEYS.length ||
    keys.some((key) => !(INPUT_KEYS as readonly string[]).includes(key)) ||
    Object.getOwnPropertyNames(value).length !== keys.length ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  )
    throw new Error('Invalid joint observation coverage input');
  for (const key of INPUT_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error('Invalid joint observation coverage input');
  }
}

function snapshotDenseArray<T>(value: unknown, maxLength?: number): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    (maxLength !== undefined && value.length > maxLength) ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  )
    throw new Error('Invalid joint observation coverage input');

  const snapshot: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error('Invalid joint observation coverage input');
    evaluationDocumentDigest(descriptor.value);
    snapshot.push(JSON.parse(JSON.stringify(descriptor.value)) as T);
  }
  return snapshot;
}

/**
 * Offline companion report alongside `combinedPresetMetricsReport` that shows
 * whether the same completed evaluation cases contribute both actual cost and
 * verified first-review timing within each exact corpus and versioned
 * agent/preset/model group.
 *
 * Uses one detached snapshot of validated caller-trusted inputs so the joint
 * counts cannot diverge from the underlying combined report. Performs no I/O,
 * publication, or target selection, and leaves scoring, pricing, gates, and
 * stored receipts unchanged.
 */
export function presetJointObservationCoverageReport(
  input: CombinedPresetMetricsInput,
): PresetJointObservationCoverageReport {
  assertPlainInput(input);
  const asOfMs = input.asOfMs;
  const deadlineMs = input.deadlineMs;
  if (!safeTime(asOfMs) || !safeTime(deadlineMs))
    throw new Error('Invalid joint observation coverage input');
  evaluationDocumentDigest({ asOfMs, deadlineMs });

  const snapshot: CombinedPresetMetricsInput = {
    evaluations: snapshotDenseArray<GroupedReceiptInput>(input.evaluations, 10000),
    mappings: snapshotDenseArray<CombinedPresetMetricsInput['mappings'][number]>(input.mappings),
    observations: snapshotDenseArray<CombinedPresetMetricsInput['observations'][number]>(
      input.observations,
    ),
    admissions: snapshotDenseArray<CombinedPresetMetricsInput['admissions'][number]>(
      input.admissions,
    ),
    publications: snapshotDenseArray<CombinedPresetMetricsInput['publications'][number]>(
      input.publications,
    ),
    asOfMs,
    deadlineMs,
  };

  // Delegate all receipt, mapping, cost, admission, publication, cutoff, and
  // group consistency checks to combinedPresetMetricsReport on the same snapshot.
  const combined = combinedPresetMetricsReport(snapshot);

  const seenRunIds = new Set<string>();
  const completedCasesByGroup = new Map<
    string,
    Array<{ runId: string; caseId: string; bindingKey: string }>
  >();
  const completedCaseKeys = new Set<string>();

  for (const { receipt, configuration } of snapshot.evaluations) {
    if (seenRunIds.has(receipt.runId)) continue;
    seenRunIds.add(receipt.runId);
    if (receipt.outcome.status !== 'completed') continue;
    const gKey = groupKeyOf(receipt.corpusDigest, configuration);
    const cases = completedCasesByGroup.get(gKey) ?? [];
    for (const result of receipt.results as EvaluationReceipt['results']) {
      completedCaseKeys.add(caseKey(receipt.runId, result.caseId));
      cases.push({
        runId: receipt.runId,
        caseId: result.caseId,
        bindingKey: bindingKey({
          runId: receipt.runId,
          caseId: result.caseId,
          corpusDigest: receipt.corpusDigest,
          configurationDigest: receipt.configurationDigest,
          headDigest: result.headDigest,
        }),
      });
    }
    completedCasesByGroup.set(gKey, cases);
  }

  const costObservedCases = new Set<string>();
  for (const observation of snapshot.observations) {
    const key = caseKey(observation.evaluationRunId, observation.caseId);
    if (completedCaseKeys.has(key)) costObservedCases.add(key);
  }

  const admittedBindings = new Set<string>();
  for (const admission of snapshot.admissions) {
    admittedBindings.add(bindingKey(admission));
  }

  const durationObservedBindings = new Set<string>();
  for (const publication of snapshot.publications) {
    const bKey = bindingKey(publication);
    if (!admittedBindings.has(bKey)) continue;
    if (publication.publishedAtMs <= snapshot.asOfMs) {
      durationObservedBindings.add(bKey);
    }
  }

  return {
    version: 1,
    groups: combined.groups.map((group) => {
      const gKey = groupKeyOf(group.corpusDigest, group.configuration);
      const cases = completedCasesByGroup.get(gKey) ?? [];
      let both = 0;
      let costOnly = 0;
      let durationOnly = 0;
      let neither = 0;

      for (const item of cases) {
        const hasCost = costObservedCases.has(caseKey(item.runId, item.caseId));
        const hasDuration = durationObservedBindings.has(item.bindingKey);
        if (hasCost && hasDuration) both++;
        else if (hasCost) costOnly++;
        else if (hasDuration) durationOnly++;
        else neither++;
      }

      if (
        cases.length !== group.completedCases ||
        both + costOnly !== group.costCoverage.observedCases ||
        both + costOnly + durationOnly + neither !== cases.length
      ) {
        throw new Error('Inconsistent joint observation coverage');
      }

      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        configurationDigests: group.configurationDigests,
        completedRuns: group.completedRuns,
        completedCases: group.completedCases,
        incompleteRuns: group.incompleteRuns,
        missingAdmissionCount: group.missingAdmissionCount,
        jointCoverage: {
          completedCases: cases.length,
          both,
          costOnly,
          durationOnly,
          neither,
        },
        costCoverage: group.costCoverage,
        firstReview: group.firstReview,
      };
    }),
  };
}
