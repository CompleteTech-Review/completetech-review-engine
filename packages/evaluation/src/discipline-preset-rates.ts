import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import type { DisciplineCorpusIdentity } from './discipline-corpus-metrics.js';
import { disciplineReceipts, type DisciplineReceiptsInput } from './discipline-receipts.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplinePresetRatesGroupKey {
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
}

export interface DisciplinePresetRateRow {
  readonly discipline: string;
  readonly cleanCases: number;
  readonly falseBlocks: number;
  readonly falseBlockRate: number | null;
}

export interface DisciplinePresetIncompleteRun {
  readonly runId: string;
  readonly status: string;
  readonly configuration: RecordedConfiguration;
}

export interface DisciplinePresetRateGroup {
  readonly corpus: DisciplineCorpusIdentity;
  readonly group: DisciplinePresetRatesGroupKey;
  readonly configurationDigests: readonly string[];
  readonly completedRunIds: readonly string[];
  readonly completedRuns: number;
  readonly disciplines: readonly DisciplinePresetRateRow[];
  readonly incompleteRuns: readonly DisciplinePresetIncompleteRun[];
}

export interface DisciplinePresetRatesReport {
  readonly version: 1;
  readonly groups: readonly DisciplinePresetRateGroup[];
}

interface MutableGroup {
  corpus: DisciplineCorpusIdentity;
  group: DisciplinePresetRatesGroupKey;
  configurationDigests: Set<string>;
  completedRunIds: Set<string>;
  disciplines: Map<string, { cleanCases: number; falseBlocks: number }>;
  incompleteRuns: Map<string, DisciplinePresetIncompleteRun>;
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function toGroupKey(configuration: RecordedConfiguration): DisciplinePresetRatesGroupKey {
  return Object.freeze({
    agent: configuration.agent,
    agentVersion: configuration.agentVersion,
    preset: configuration.preset,
    presetVersion: configuration.presetVersion,
    model: configuration.model,
    modelVersion: configuration.modelVersion,
  });
}

function groupMapKey(
  corpus: DisciplineCorpusIdentity,
  group: DisciplinePresetRatesGroupKey,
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
 * Private offline composition over `disciplineReceipts`.
 *
 * Reuses `disciplineReceipts` validation and replay handling for each corpus
 * input, checks for conflicting run identities across inputs, keeps distinct
 * corpus identities separate, preserves incomplete runs outside measured
 * totals, and pools clean-case counts and false blocks by discipline within
 * each versioned `(agent, agentVersion, preset, presetVersion, model,
 * modelVersion)` group before dividing.
 */
export function disciplinePresetRates(
  inputs: readonly DisciplineReceiptsInput[],
): DisciplinePresetRatesReport {
  if (!Array.isArray(inputs) || inputs.length > 1000) {
    throw new Error('Invalid discipline preset rates input');
  }

  let totalRuns = 0;
  const groups = new Map<string, MutableGroup>();
  const seenRuns = new Map<string, string>();
  const corpusAssignments = new Map<string, string>();

  for (const input of inputs) {
    if (!input || !Array.isArray(input.runs)) {
      throw new Error('Invalid discipline preset rates input');
    }
    totalRuns += input.runs.length;
    if (totalRuns > 10000) {
      throw new Error('Invalid discipline preset rates input');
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
    const corpusKey = JSON.stringify([
      report.corpus.id,
      report.corpus.revision,
      report.corpus.digest,
    ]);
    const assignmentInventory = JSON.stringify(normalizedAssignments);
    const priorInventory = corpusAssignments.get(corpusKey);
    if (priorInventory !== undefined && priorInventory !== assignmentInventory) {
      throw new Error('Conflicting discipline assignments');
    }
    if (priorInventory === undefined) corpusAssignments.set(corpusKey, assignmentInventory);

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

    for (const row of report.rows) {
      if (duplicateRunIds.has(row.runId)) continue;
      const entry = getOrCreateGroup(groups, report.corpus, row.configuration);
      entry.configurationDigests.add(evaluationDocumentDigest(row.configuration));
      entry.completedRunIds.add(row.runId);
      const totals = entry.disciplines.get(row.discipline) ?? { cleanCases: 0, falseBlocks: 0 };
      totals.cleanCases += row.cleanCases;
      totals.falseBlocks += row.falseBlocks;
      entry.disciplines.set(row.discipline, totals);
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
        .map(([discipline, totals]) =>
          Object.freeze({
            discipline,
            cleanCases: totals.cleanCases,
            falseBlocks: totals.falseBlocks,
            falseBlockRate: totals.cleanCases > 0 ? totals.falseBlocks / totals.cleanCases : null,
          }),
        );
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
