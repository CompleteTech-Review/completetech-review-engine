import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import {
  disciplineCorpusMetrics,
  type DisciplineCorpusIdentity,
} from './discipline-corpus-metrics.js';
import { disciplineReceipts, type DisciplineReceiptsInput } from './discipline-receipts.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplinePresetDetectionGroupKey {
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
}

export interface DisciplinePresetDetectionRow {
  readonly discipline: string;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

export interface DisciplinePresetDetectionIncompleteRun {
  readonly runId: string;
  readonly status: string;
  readonly configuration: RecordedConfiguration;
}

export interface DisciplinePresetDetectionGroup {
  readonly corpus: DisciplineCorpusIdentity;
  readonly group: DisciplinePresetDetectionGroupKey;
  readonly configurationDigests: readonly string[];
  readonly completedRunIds: readonly string[];
  readonly completedRuns: number;
  readonly disciplines: readonly DisciplinePresetDetectionRow[];
  readonly incompleteRuns: readonly DisciplinePresetDetectionIncompleteRun[];
}

export interface DisciplinePresetDetectionReport {
  readonly version: 1;
  readonly groups: readonly DisciplinePresetDetectionGroup[];
}

interface MutableGroup {
  corpus: DisciplineCorpusIdentity;
  group: DisciplinePresetDetectionGroupKey;
  configurationDigests: Set<string>;
  completedRunIds: Set<string>;
  disciplines: Map<
    string,
    { truePositives: number; falsePositives: number; falseNegatives: number }
  >;
  incompleteRuns: Map<string, DisciplinePresetDetectionIncompleteRun>;
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function toGroupKey(configuration: RecordedConfiguration): DisciplinePresetDetectionGroupKey {
  return Object.freeze({
    agent: configuration.agent,
    agentVersion: configuration.agentVersion,
    preset: configuration.preset,
    presetVersion: configuration.presetVersion,
    model: configuration.model,
    modelVersion: configuration.modelVersion,
  });
}

function corpusMapKey(corpus: DisciplineCorpusIdentity): string {
  return JSON.stringify([corpus.id, corpus.revision, corpus.digest]);
}

function groupMapKey(
  corpus: DisciplineCorpusIdentity,
  group: DisciplinePresetDetectionGroupKey,
): string {
  return JSON.stringify([
    corpus.id,
    corpus.revision,
    corpus.digest,
    group.agent,
    group.agentVersion,
    group.preset,
    group.presetVersion,
    group.model,
    group.modelVersion,
  ]);
}

function getOrCreateGroup(
  groups: Map<string, MutableGroup>,
  corpus: DisciplineCorpusIdentity,
  configuration: RecordedConfiguration,
): MutableGroup {
  const group = toGroupKey(configuration);
  const key = groupMapKey(corpus, group);
  let entry = groups.get(key);
  if (!entry) {
    entry = {
      corpus: Object.freeze({ ...corpus }),
      group,
      configurationDigests: new Set(),
      completedRunIds: new Set(),
      disciplines: new Map(),
      incompleteRuns: new Map(),
    };
    groups.set(key, entry);
  }
  return entry;
}

/**
 * Private offline composition over `disciplineReceipts` and
 * `disciplineCorpusMetrics`.
 *
 * Reuses `disciplineReceipts` validation and replay handling for each corpus
 * batch, scores completed receipts with `disciplineCorpusMetrics`, rejects
 * conflicting assignments for the same corpus identity or conflicting run IDs
 * across batches, keeps distinct corpus identities separate, preserves
 * incomplete runs outside measured totals, and pools true positives, false
 * positives and false negatives by discipline within each versioned
 * `(agent, agentVersion, preset, presetVersion, model, modelVersion)` group
 * before dividing.
 */
export function disciplinePresetDetection(
  inputs: readonly DisciplineReceiptsInput[],
): DisciplinePresetDetectionReport {
  if (!Array.isArray(inputs) || inputs.length > 1000) {
    throw new Error('Invalid discipline preset detection input');
  }

  let totalRuns = 0;
  const groups = new Map<string, MutableGroup>();
  const seenRuns = new Map<string, string>();
  const seenCorpusAssignments = new Map<string, string>();

  for (const input of inputs) {
    if (!input || !Array.isArray(input.runs)) {
      throw new Error('Invalid discipline preset detection input');
    }
    totalRuns += input.runs.length;
    if (totalRuns > 10000) {
      throw new Error('Invalid discipline preset detection input');
    }

    // Reuse disciplineReceipts validation, corpus digest checks, and replay deduplication.
    const report = disciplineReceipts(input);
    const normalizedAssignments = [...input.assignments]
      .map((assignment) => ({
        caseId: assignment.caseId,
        discipline: assignment.discipline,
      }))
      .sort(
        (a, b) => compareStrings(a.caseId, b.caseId) || compareStrings(a.discipline, b.discipline),
      );
    const corpusKey = corpusMapKey(report.corpus);
    const assignmentsDigest = evaluationDocumentDigest(normalizedAssignments);
    const priorAssignmentsDigest = seenCorpusAssignments.get(corpusKey);
    if (priorAssignmentsDigest !== undefined && priorAssignmentsDigest !== assignmentsDigest) {
      throw new Error('Conflicting assignments for corpus');
    }
    seenCorpusAssignments.set(corpusKey, assignmentsDigest);

    const duplicateRunIds = new Set<string>();
    const inputRunIdentities = new Map<string, string>();
    for (const run of input.runs) {
      const orderedResults = [...run.receipt.results].sort((a, b) =>
        compareStrings(a.caseId, b.caseId),
      );
      const identity = evaluationDocumentDigest({
        corpus: report.corpus,
        assignments: normalizedAssignments,
        receipt: { ...run.receipt, results: orderedResults, replayed: false },
      });
      inputRunIdentities.set(run.receipt.runId, identity);
      const prior = seenRuns.get(run.receipt.runId);
      if (prior !== undefined) {
        if (prior !== identity) {
          throw new Error('Conflicting receipts');
        }
        duplicateRunIds.add(run.receipt.runId);
      }
    }

    for (const [runId, identity] of inputRunIdentities) {
      if (!seenRuns.has(runId)) {
        seenRuns.set(runId, identity);
      }
    }

    const scoredRunIds = new Set<string>();
    for (const run of input.runs) {
      const { receipt, configuration } = run;
      if (
        duplicateRunIds.has(receipt.runId) ||
        scoredRunIds.has(receipt.runId) ||
        receipt.outcome.status !== 'completed'
      ) {
        continue;
      }
      scoredRunIds.add(receipt.runId);

      // Reuse disciplineCorpusMetrics to score each completed receipt per discipline.
      const scored = disciplineCorpusMetrics({
        corpus: report.corpus,
        assignments: normalizedAssignments,
        results: receipt.results,
      });
      const entry = getOrCreateGroup(groups, report.corpus, configuration);
      entry.configurationDigests.add(evaluationDocumentDigest(configuration));
      entry.completedRunIds.add(receipt.runId);
      for (const disciplineReport of scored.disciplines) {
        const totals = entry.disciplines.get(disciplineReport.discipline) ?? {
          truePositives: 0,
          falsePositives: 0,
          falseNegatives: 0,
        };
        totals.truePositives += disciplineReport.metrics.truePositives;
        totals.falsePositives += disciplineReport.metrics.falsePositives;
        totals.falseNegatives += disciplineReport.metrics.falseNegatives;
        entry.disciplines.set(disciplineReport.discipline, totals);
      }
    }

    for (const incomplete of report.incompleteRuns) {
      if (duplicateRunIds.has(incomplete.runId)) continue;
      const entry = getOrCreateGroup(groups, report.corpus, incomplete.configuration);
      entry.configurationDigests.add(evaluationDocumentDigest(incomplete.configuration));
      entry.incompleteRuns.set(
        incomplete.runId,
        Object.freeze({
          runId: incomplete.runId,
          status: incomplete.status,
          configuration: Object.freeze({ ...incomplete.configuration }),
        }),
      );
    }
  }

  const orderedGroups = [...groups.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([, entry]) => {
      const completedRunIds = [...entry.completedRunIds].sort(compareStrings);
      const configurationDigests = [...entry.configurationDigests].sort(compareStrings);
      const disciplines = [...entry.disciplines.entries()]
        .sort(([a], [b]) => compareStrings(a, b))
        .map(([discipline, totals]) => {
          const precisionDenominator = totals.truePositives + totals.falsePositives;
          const recallDenominator = totals.truePositives + totals.falseNegatives;
          return Object.freeze({
            discipline,
            truePositives: totals.truePositives,
            falsePositives: totals.falsePositives,
            falseNegatives: totals.falseNegatives,
            precisionDenominator,
            recallDenominator,
            precision:
              precisionDenominator > 0 ? totals.truePositives / precisionDenominator : null,
            recall: recallDenominator > 0 ? totals.truePositives / recallDenominator : null,
          });
        });
      const incompleteRuns = [...entry.incompleteRuns.values()].sort((a, b) =>
        compareStrings(a.runId, b.runId),
      );
      return Object.freeze({
        corpus: entry.corpus,
        group: entry.group,
        configurationDigests: Object.freeze(configurationDigests),
        completedRunIds: Object.freeze(completedRunIds),
        completedRuns: completedRunIds.length,
        disciplines: Object.freeze(disciplines),
        incompleteRuns: Object.freeze(incompleteRuns),
      });
    });

  return Object.freeze({
    version: 1,
    groups: Object.freeze(orderedGroups),
  });
}
