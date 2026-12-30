import { buildCostPerPullRequestReport, type CostPerPullRequestPresetSummary } from '@ctr/core';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type EvaluationCaseCostObservation,
  type EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import { disciplineReceipts, type DisciplineReceiptsInput } from './discipline-receipts.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplineCostByPrInput extends DisciplineReceiptsInput {
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly observations: readonly EvaluationCaseCostObservation[];
}

export interface DisciplineCostByPrReport {
  readonly version: 1;
  readonly groups: readonly {
    readonly corpus: DisciplineReceiptsInput['corpus'];
    readonly group: {
      readonly agent: string;
      readonly agentVersion: string;
      readonly preset: string;
      readonly presetVersion: string;
      readonly model: string;
      readonly modelVersion: string;
    };
    readonly discipline: string;
    readonly completedRuns: number;
    readonly incompleteRuns: readonly { readonly runId: string; readonly status: string }[];
    readonly costCoverage: {
      readonly completedCases: number;
      readonly mappedCases: number;
      readonly observedCases: number;
      readonly complete: boolean;
    };
    readonly costPerPr: CostPerPullRequestPresetSummary | null;
    readonly costPerPrStatus: 'measured' | 'not_measured';
    readonly configurationDigests: readonly string[];
  }[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const caseKey = (runId: string, caseId: string): string => JSON.stringify([runId, caseId]);

function groupKey(corpus: DisciplineReceiptsInput['corpus'], configuration: RecordedConfiguration) {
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
  ]);
}

/** Offline cost per PR by discipline for one trusted corpus and tenant input. */
export function disciplineCostByPr(input: DisciplineCostByPrInput): DisciplineCostByPrReport {
  const disciplineReport = disciplineReceipts(input);
  baselineCostEvidenceReport({
    evaluations: input.runs.map(({ receipt, configuration }) => ({ receipt, configuration })),
    mappings: input.mappings,
    observations: input.observations,
  });

  const assignmentsByCase = new Map(
    input.assignments.map(({ caseId, discipline }) => [caseId, discipline]),
  );
  const mappings = new Map(
    input.mappings.map((mapping) => [caseKey(mapping.evaluationRunId, mapping.caseId), mapping]),
  );
  const observations = new Map(
    input.observations.map((observation) => [
      caseKey(observation.evaluationRunId, observation.caseId),
      observation,
    ]),
  );
  const groups = new Map<
    string,
    {
      corpus: DisciplineReceiptsInput['corpus'];
      configuration: RecordedConfiguration;
      discipline: string;
      completedRuns: Set<string>;
      incompleteRuns: Map<string, { runId: string; status: string }>;
      expected: number;
      mapped: number;
      observed: number;
      configurationDigests: Set<string>;
      entries: Parameters<typeof buildCostPerPullRequestReport>[0][number][];
    }
  >();
  const seenRuns = new Set<string>();

  const get = (configuration: RecordedConfiguration, discipline: string) => {
    const key = JSON.stringify([groupKey(input.corpus, configuration), discipline]);
    let group = groups.get(key);
    if (!group) {
      group = {
        corpus: Object.freeze({ ...input.corpus }),
        configuration,
        discipline,
        completedRuns: new Set(),
        incompleteRuns: new Map(),
        expected: 0,
        mapped: 0,
        observed: 0,
        configurationDigests: new Set(),
        entries: [],
      };
      groups.set(key, group);
    }
    group.configurationDigests.add(evaluationDocumentDigest(configuration));
    return group;
  };

  for (const run of input.runs) {
    const { receipt, configuration } = run;
    if (seenRuns.has(receipt.runId)) continue;
    seenRuns.add(receipt.runId);
    if (receipt.outcome.status !== 'completed') {
      const incomplete = disciplineReport.incompleteRuns.find(
        (item) => item.runId === receipt.runId,
      );
      if (incomplete) {
        for (const discipline of new Set(
          input.assignments.map((assignment) => assignment.discipline),
        )) {
          get(configuration, discipline).incompleteRuns.set(receipt.runId, {
            runId: receipt.runId,
            status: incomplete.status,
          });
        }
      }
      continue;
    }
    for (const result of receipt.results) {
      const discipline = assignmentsByCase.get(result.caseId);
      if (!discipline) continue;
      const group = get(configuration, discipline);
      group.completedRuns.add(receipt.runId);
      group.expected++;
      const key = caseKey(receipt.runId, result.caseId);
      const mapping = mappings.get(key);
      const observation = observations.get(key);
      if (mapping) group.mapped++;
      if (mapping && observation) {
        group.observed++;
        group.entries.push({
          reviewRunId: observation.reviewRunId.trim(),
          repository: mapping.repository,
          pullRequestNumber: mapping.pullRequestNumber,
          preset: mapping.preset,
          completedAt: observation.completedAt,
          actualMicros: observation.actualMicros,
          ...(observation.committedMicros === undefined
            ? {}
            : { committedMicros: observation.committedMicros }),
          ...(observation.reservedMicros === undefined
            ? {}
            : { reservedMicros: observation.reservedMicros }),
        });
      }
    }
  }

  const ordered = [...groups.entries()]
    .sort(([a], [b]) => cmp(a, b))
    .map(([, group]) => {
      const complete =
        group.expected > 0 && group.mapped === group.expected && group.observed === group.expected;
      const cost = complete
        ? (buildCostPerPullRequestReport(group.entries).byPreset.find(
            (summary) => summary.preset === group.configuration.preset,
          ) ?? null)
        : null;
      return Object.freeze({
        corpus: group.corpus,
        group: Object.freeze({
          agent: group.configuration.agent,
          agentVersion: group.configuration.agentVersion,
          preset: group.configuration.preset,
          presetVersion: group.configuration.presetVersion,
          model: group.configuration.model,
          modelVersion: group.configuration.modelVersion,
        }),
        discipline: group.discipline,
        completedRuns: group.completedRuns.size,
        incompleteRuns: Object.freeze(
          [...group.incompleteRuns.values()].sort((a, b) => cmp(a.runId, b.runId)),
        ),
        costCoverage: Object.freeze({
          completedCases: group.expected,
          mappedCases: group.mapped,
          observedCases: group.observed,
          complete,
        }),
        costPerPr: cost,
        costPerPrStatus: cost ? ('measured' as const) : ('not_measured' as const),
        configurationDigests: Object.freeze([...group.configurationDigests].sort(cmp)),
      });
    });
  return Object.freeze({ version: 1, groups: Object.freeze(ordered) });
}
