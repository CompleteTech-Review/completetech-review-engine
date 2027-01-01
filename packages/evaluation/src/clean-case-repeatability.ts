import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import type { DisciplineCorpusIdentity } from './discipline-corpus-metrics.js';
import { disciplineReceipts, type DisciplineReceiptsInput } from './discipline-receipts.js';
import { groupedReceiptReport } from './grouped-receipt-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export type CleanCaseRepeatabilityInput = DisciplineReceiptsInput;

export interface CleanCaseRepeatabilityCase {
  readonly caseId: string;
  readonly distinctRuns: number;
  readonly cleanObservations: number;
  readonly falseBlocks: number;
  readonly falseBlockRate: number | null;
}

export interface CleanCaseRepeatabilityDiscipline {
  readonly discipline: string;
  readonly completedRuns: number;
  readonly cleanObservations: number;
  readonly falseBlocks: number;
  readonly falseBlockRate: number | null;
  readonly affectedCleanCases: number;
  readonly repeatedlyBlockedCleanCases: number;
  readonly cases: readonly CleanCaseRepeatabilityCase[];
}

export interface CleanCaseRepeatabilityGroup {
  readonly corpus: DisciplineCorpusIdentity;
  readonly corpusDigest: string;
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
  readonly configurationDigests: readonly string[];
  readonly completedRuns: number;
  readonly incompleteRuns: readonly { readonly runId: string; readonly status: string }[];
  readonly disciplines: readonly CleanCaseRepeatabilityDiscipline[];
}

export interface CleanCaseRepeatabilityReport {
  readonly version: 1;
  readonly corpus: DisciplineCorpusIdentity;
  readonly groups: readonly CleanCaseRepeatabilityGroup[];
  readonly incompleteRuns: readonly {
    readonly runId: string;
    readonly status: string;
    readonly configuration: RecordedConfiguration;
  }[];
}

function groupKey(corpusDigest: string, configuration: RecordedConfiguration): string {
  return JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Offline report measuring whether repeated completed evaluations falsely block
 * the same clean cases. Reuses `disciplineReceipts` and `groupedReceiptReport`
 * to validate synthetic receipts, preserve incomplete runs separately, retain
 * exact corpus and versioned agent/model/preset identity, and reconcile summed
 * per-case observations with discipline and group totals. Does not modify
 * scoring, storage, quality thresholds or public exports.
 */
export function cleanCaseRepeatability(
  input: CleanCaseRepeatabilityInput,
): CleanCaseRepeatabilityReport {
  // Reject non-JSON values, accessors and hooks, then snapshot once to avoid TOCTOU.
  evaluationDocumentDigest(input);
  const snapshot = JSON.parse(JSON.stringify(input)) as CleanCaseRepeatabilityInput;

  const disciplineReport = disciplineReceipts(snapshot);
  const groupedReport = groupedReceiptReport(snapshot.runs);

  const assignmentByCase = new Map<string, string>();
  for (const assignment of snapshot.assignments) {
    assignmentByCase.set(assignment.caseId, assignment.discipline);
  }

  const groupedMetricsByKey = new Map<string, { cleanCases: number; falseBlocks: number } | null>();
  for (const group of groupedReport.groups) {
    groupedMetricsByKey.set(
      groupKey(group.corpusDigest, group.configuration),
      group.metrics
        ? { cleanCases: group.metrics.cleanCases, falseBlocks: group.metrics.falseBlocks }
        : null,
    );
  }

  const seenRuns = new Map<
    string,
    { receipt: EvaluationReceipt; configuration: RecordedConfiguration }
  >();
  for (const entry of snapshot.runs) {
    if (seenRuns.has(entry.receipt.runId)) continue;
    seenRuns.set(entry.receipt.runId, entry);
  }

  const runGroupKey = new Map<string, string>();
  const caseCleanLabel = new Map<string, boolean>();
  const groups = new Map<
    string,
    {
      corpusDigest: string;
      agent: string;
      agentVersion: string;
      preset: string;
      presetVersion: string;
      model: string;
      modelVersion: string;
      configurationDigests: Set<string>;
      completedRuns: number;
      incompleteRuns: { runId: string; status: string }[];
      disciplineTotals: Map<string, { cleanCases: number; falseBlocks: number }>;
      casesByDiscipline: Map<
        string,
        Map<string, { runIds: Set<string>; cleanObservations: number; falseBlocks: number }>
      >;
    }
  >();

  for (const { receipt, configuration } of seenRuns.values()) {
    const key = groupKey(receipt.corpusDigest, configuration);
    runGroupKey.set(receipt.runId, key);

    let group = groups.get(key);
    if (!group) {
      group = {
        corpusDigest: receipt.corpusDigest,
        agent: configuration.agent,
        agentVersion: configuration.agentVersion,
        preset: configuration.preset,
        presetVersion: configuration.presetVersion,
        model: configuration.model,
        modelVersion: configuration.modelVersion,
        configurationDigests: new Set(),
        completedRuns: 0,
        incompleteRuns: [],
        disciplineTotals: new Map(),
        casesByDiscipline: new Map(),
      };
      groups.set(key, group);
    }
    group.configurationDigests.add(receipt.configurationDigest);

    if (receipt.outcome.status !== 'completed') {
      group.incompleteRuns.push({ runId: receipt.runId, status: receipt.outcome.status });
      continue;
    }

    group.completedRuns += 1;
    for (const result of receipt.results) {
      const priorLabel = caseCleanLabel.get(result.caseId);
      if (priorLabel !== undefined && priorLabel !== result.clean) {
        throw new Error(`Contradictory clean label for case ${result.caseId}`);
      }
      caseCleanLabel.set(result.caseId, result.clean);

      if (!result.clean) continue;

      const discipline = assignmentByCase.get(result.caseId);
      if (!discipline) {
        throw new Error(`Unassigned case ${result.caseId}`);
      }
      let cases = group.casesByDiscipline.get(discipline);
      if (!cases) {
        cases = new Map();
        group.casesByDiscipline.set(discipline, cases);
      }
      let entry = cases.get(result.caseId);
      if (!entry) {
        entry = { runIds: new Set(), cleanObservations: 0, falseBlocks: 0 };
        cases.set(result.caseId, entry);
      }
      entry.runIds.add(receipt.runId);
      entry.cleanObservations += 1;
      if (result.falseBlock) {
        entry.falseBlocks += 1;
      }
    }
  }

  for (const row of disciplineReport.rows) {
    const key = runGroupKey.get(row.runId);
    if (!key) continue;
    const group = groups.get(key);
    if (!group) continue;
    const total = group.disciplineTotals.get(row.discipline) ?? { cleanCases: 0, falseBlocks: 0 };
    total.cleanCases += row.cleanCases;
    total.falseBlocks += row.falseBlocks;
    group.disciplineTotals.set(row.discipline, total);
  }

  const frozenCorpus = Object.freeze({ ...disciplineReport.corpus });
  const builtGroups: CleanCaseRepeatabilityGroup[] = [];

  for (const [key, group] of [...groups.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    const disciplineNames = [...group.disciplineTotals.keys()].sort((a, b) => a.localeCompare(b));
    const disciplines: CleanCaseRepeatabilityDiscipline[] = [];
    let groupCleanTotal = 0;
    let groupFalseBlockTotal = 0;

    for (const discipline of disciplineNames) {
      const expectedTotal = group.disciplineTotals.get(discipline)!;
      const caseMap = group.casesByDiscipline.get(discipline) ?? new Map();
      const cases: CleanCaseRepeatabilityCase[] = [...caseMap.entries()]
        .sort(([a], [b]) => compareStrings(a, b))
        .map(([caseId, entry]) =>
          Object.freeze({
            caseId,
            distinctRuns: entry.runIds.size,
            cleanObservations: entry.cleanObservations,
            falseBlocks: entry.falseBlocks,
            falseBlockRate: entry.cleanObservations
              ? entry.falseBlocks / entry.cleanObservations
              : null,
          }),
        );

      const summedClean = cases.reduce((n, c) => n + c.cleanObservations, 0);
      const summedFalseBlocks = cases.reduce((n, c) => n + c.falseBlocks, 0);
      if (
        summedClean !== expectedTotal.cleanCases ||
        summedFalseBlocks !== expectedTotal.falseBlocks
      ) {
        throw new Error(`Discipline clean-case reconciliation mismatch for ${discipline}`);
      }

      groupCleanTotal += summedClean;
      groupFalseBlockTotal += summedFalseBlocks;

      const affectedCleanCases = cases.filter((c) => c.falseBlocks > 0).length;
      const repeatedlyBlockedCleanCases = cases.filter((c) => c.falseBlocks > 1).length;

      disciplines.push(
        Object.freeze({
          discipline,
          completedRuns: group.completedRuns,
          cleanObservations: summedClean,
          falseBlocks: summedFalseBlocks,
          falseBlockRate: summedClean ? summedFalseBlocks / summedClean : null,
          affectedCleanCases,
          repeatedlyBlockedCleanCases,
          cases: Object.freeze(cases),
        }),
      );
    }

    const expectedGroupMetrics = groupedMetricsByKey.get(key);
    if (group.completedRuns > 0) {
      if (
        !expectedGroupMetrics ||
        groupCleanTotal !== expectedGroupMetrics.cleanCases ||
        groupFalseBlockTotal !== expectedGroupMetrics.falseBlocks
      ) {
        throw new Error('Group clean-case reconciliation mismatch');
      }
    }

    builtGroups.push(
      Object.freeze({
        corpus: frozenCorpus,
        corpusDigest: group.corpusDigest,
        agent: group.agent,
        agentVersion: group.agentVersion,
        preset: group.preset,
        presetVersion: group.presetVersion,
        model: group.model,
        modelVersion: group.modelVersion,
        configurationDigests: Object.freeze([...group.configurationDigests].sort(compareStrings)),
        completedRuns: group.completedRuns,
        incompleteRuns: Object.freeze(
          group.incompleteRuns
            .sort((a, b) => compareStrings(a.runId, b.runId))
            .map((run) => Object.freeze(run)),
        ),
        disciplines: Object.freeze(disciplines),
      }),
    );
  }

  return Object.freeze({
    version: 1,
    corpus: frozenCorpus,
    groups: Object.freeze(builtGroups),
    incompleteRuns: Object.freeze(
      disciplineReport.incompleteRuns.map((run) =>
        Object.freeze({
          runId: run.runId,
          status: run.status,
          configuration: Object.freeze({ ...run.configuration }),
        }),
      ),
    ),
  });
}
