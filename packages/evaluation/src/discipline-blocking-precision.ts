import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import type { DisciplineCorpusIdentity } from './discipline-corpus-metrics.js';
import { disciplineReceipts, type DisciplineReceiptsInput } from './discipline-receipts.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplineBlockingPrecisionGroupKey {
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
}

export interface DisciplineBlockingPrecisionRow {
  readonly discipline: string;
  readonly matchedBlockingFindings: number;
  readonly assessedBlockingFindings: number;
  readonly blockingPrecision: number | null;
}

export interface DisciplineBlockingPrecisionIncompleteRun {
  readonly runId: string;
  readonly status: string;
  readonly configuration: RecordedConfiguration;
}

export interface DisciplineBlockingPrecisionGroup {
  readonly corpus: DisciplineCorpusIdentity;
  readonly group: DisciplineBlockingPrecisionGroupKey;
  readonly configurationDigests: readonly string[];
  readonly completedRunIds: readonly string[];
  readonly completedRuns: number;
  readonly disciplines: readonly DisciplineBlockingPrecisionRow[];
  readonly incompleteRuns: readonly DisciplineBlockingPrecisionIncompleteRun[];
}

export interface DisciplineBlockingPrecisionReport {
  readonly version: 1;
  readonly groups: readonly DisciplineBlockingPrecisionGroup[];
}

interface MutableGroup {
  corpus: DisciplineCorpusIdentity;
  group: DisciplineBlockingPrecisionGroupKey;
  configurationDigests: Set<string>;
  completedRunIds: Set<string>;
  disciplines: Map<string, { matched: number; assessed: number }>;
  incompleteRuns: Map<string, DisciplineBlockingPrecisionIncompleteRun>;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function groupKey(configuration: RecordedConfiguration): DisciplineBlockingPrecisionGroupKey {
  return Object.freeze({
    agent: configuration.agent,
    agentVersion: configuration.agentVersion,
    preset: configuration.preset,
    presetVersion: configuration.presetVersion,
    model: configuration.model,
    modelVersion: configuration.modelVersion,
  });
}

function bucketKey(corpus: DisciplineCorpusIdentity, group: DisciplineBlockingPrecisionGroupKey) {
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

/** Offline pooled scorer-classified blocking precision by trusted discipline and pinned group. */
export function disciplineBlockingPrecision(
  inputs: readonly DisciplineReceiptsInput[],
): DisciplineBlockingPrecisionReport {
  if (!Array.isArray(inputs) || inputs.length > 1000) {
    throw new Error('Invalid discipline blocking precision input');
  }
  const groups = new Map<string, MutableGroup>();
  const seenRuns = new Map<string, string>();
  let totalRuns = 0;

  for (const input of inputs as readonly DisciplineReceiptsInput[]) {
    if (!input || !Array.isArray(input.runs)) {
      throw new Error('Invalid discipline blocking precision input');
    }
    totalRuns += input.runs.length;
    if (totalRuns > 10000) throw new Error('Invalid discipline blocking precision input');

    const validated = disciplineReceipts(input);
    const assignmentByCase = new Map<string, string>(
      input.assignments.map((item): [string, string] => [item.caseId, item.discipline]),
    );
    const normalizedAssignments = [...input.assignments]
      .map(({ caseId, discipline }) => ({ caseId, discipline }))
      .sort((a, b) => compare(a.caseId, b.caseId) || compare(a.discipline, b.discipline));
    const duplicateIds = new Set<string>();
    const identities = new Map<string, string>();
    for (const run of input.runs) {
      const results = [...run.receipt.results].sort((a, b) => compare(a.caseId, b.caseId));
      const identity = evaluationDocumentDigest({
        corpus: validated.corpus,
        assignments: normalizedAssignments,
        receipt: { ...run.receipt, results, replayed: false },
      });
      identities.set(run.receipt.runId, identity);
      const prior = seenRuns.get(run.receipt.runId);
      if (prior !== undefined) {
        if (prior !== identity) throw new Error('Conflicting receipts');
        duplicateIds.add(run.receipt.runId);
      }
    }
    for (const [runId, identity] of identities)
      if (!seenRuns.has(runId)) seenRuns.set(runId, identity);

    const getGroup = (configuration: RecordedConfiguration): MutableGroup => {
      const identity = groupKey(configuration);
      const key = bucketKey(validated.corpus, identity);
      let entry = groups.get(key);
      if (!entry) {
        entry = {
          corpus: Object.freeze({ ...validated.corpus }),
          group: identity,
          configurationDigests: new Set(),
          completedRunIds: new Set(),
          disciplines: new Map(),
          incompleteRuns: new Map(),
        };
        groups.set(key, entry);
      }
      entry.configurationDigests.add(evaluationDocumentDigest(configuration));
      return entry;
    };

    for (const run of input.runs) {
      if (duplicateIds.has(run.receipt.runId)) continue;
      const { receipt, configuration } = run;
      const entry = getGroup(configuration);
      if (receipt.outcome.status !== 'completed') {
        entry.incompleteRuns.set(
          receipt.runId,
          Object.freeze({
            runId: receipt.runId,
            status: receipt.outcome.status,
            configuration: Object.freeze({ ...configuration }),
          }),
        );
        continue;
      }
      entry.completedRunIds.add(receipt.runId);
      for (const result of receipt.results) {
        const discipline = assignmentByCase.get(result.caseId);
        if (discipline === undefined) throw new Error('Invalid discipline receipt assignments');
        const totals = entry.disciplines.get(discipline) ?? { matched: 0, assessed: 0 };
        totals.matched += result.blockingTruePositives;
        totals.assessed += result.blockingTruePositives + result.blockingFalsePositives;
        entry.disciplines.set(discipline, totals);
      }
    }
  }

  return Object.freeze({
    version: 1,
    groups: Object.freeze(
      [...groups.entries()]
        .sort(([a], [b]) => compare(a, b))
        .map(([, entry]) => {
          const completedRunIds = [...entry.completedRunIds].sort(compare);
          return Object.freeze({
            corpus: entry.corpus,
            group: entry.group,
            configurationDigests: Object.freeze([...entry.configurationDigests].sort(compare)),
            completedRunIds: Object.freeze(completedRunIds),
            completedRuns: completedRunIds.length,
            disciplines: Object.freeze(
              [...entry.disciplines.entries()]
                .sort(([a], [b]) => compare(a, b))
                .map(([discipline, totals]) =>
                  Object.freeze({
                    discipline,
                    matchedBlockingFindings: totals.matched,
                    assessedBlockingFindings: totals.assessed,
                    blockingPrecision:
                      totals.assessed > 0 ? totals.matched / totals.assessed : null,
                  }),
                ),
            ),
            incompleteRuns: Object.freeze(
              [...entry.incompleteRuns.values()].sort((a, b) => compare(a.runId, b.runId)),
            ),
          });
        }),
    ),
  });
}
