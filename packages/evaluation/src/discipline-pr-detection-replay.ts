import { evaluationDocumentDigest } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { DisciplineCorpusIdentity } from './discipline-corpus-metrics.js';
import {
  disciplinePresetDetection,
  type DisciplinePresetDetectionIncompleteRun,
  type DisciplinePresetDetectionGroupKey,
} from './discipline-preset-detection.js';
import type { DisciplineReceiptsInput } from './discipline-receipts.js';

export interface DisciplinePrDetectionReplayInput {
  readonly evaluations: readonly DisciplineReceiptsInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface DisciplinePrDetectionReplayCounts {
  readonly completedCases: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

export interface DisciplinePrDetectionReplayReport {
  readonly version: 1;
  readonly groups: readonly {
    readonly corpus: DisciplineCorpusIdentity;
    readonly group: DisciplinePresetDetectionGroupKey;
    readonly completedRuns: number;
    readonly incompleteRuns: readonly DisciplinePresetDetectionIncompleteRun[];
    readonly disciplines: readonly {
      readonly discipline: string;
      readonly totals: DisciplinePrDetectionReplayCounts;
      readonly pullRequests: readonly (DisciplinePrDetectionReplayCounts & {
        readonly runId: string;
        readonly repository: string;
        readonly pullRequestNumber: number;
      })[];
      readonly unmapped: DisciplinePrDetectionReplayCounts;
    }[];
  }[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const caseKey = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const corpusKey = (corpus: DisciplineCorpusIdentity) =>
  JSON.stringify([corpus.id, corpus.revision, corpus.digest]);
const groupKey = (corpus: DisciplineCorpusIdentity, group: DisciplinePresetDetectionGroupKey) =>
  JSON.stringify([
    corpusKey(corpus),
    group.agent,
    group.agentVersion,
    group.preset,
    group.presetVersion,
    group.model,
    group.modelVersion,
  ]);

type MutableCounts = {
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
};
const empty = (): MutableCounts => ({
  completedCases: 0,
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
});
function finish(counts: MutableCounts): DisciplinePrDetectionReplayCounts {
  const precisionDenominator = counts.truePositives + counts.falsePositives;
  const recallDenominator = counts.truePositives + counts.falseNegatives;
  return {
    ...counts,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? counts.truePositives / precisionDenominator : null,
    recall: recallDenominator ? counts.truePositives / recallDenominator : null,
  };
}

/** Reconcile trusted discipline scoring with recorded case-to-PR mappings, offline. */
export function disciplinePrDetectionReplay(
  input: DisciplinePrDetectionReplayInput,
): DisciplinePrDetectionReplayReport {
  if (!input || !Array.isArray(input.evaluations) || !Array.isArray(input.mappings)) {
    throw new Error('Invalid discipline PR detection replay input');
  }

  const evaluations = input.evaluations as readonly DisciplineReceiptsInput[];
  const mappingInputs = input.mappings as readonly EvaluationCasePullRequestMapping[];
  const detection = disciplinePresetDetection(evaluations);
  const runDetails = new Map<
    string,
    {
      corpus: DisciplineCorpusIdentity;
      group: DisciplinePresetDetectionGroupKey;
      assignments: Map<string, string>;
      receipt: DisciplineReceiptsInput['runs'][number]['receipt'];
    }
  >();
  for (const batch of evaluations) {
    for (const assignment of batch.assignments) evaluationDocumentDigest(assignment);
    for (const run of batch.runs) {
      if (runDetails.has(run.receipt.runId)) continue;
      const group = {
        agent: run.configuration.agent,
        agentVersion: run.configuration.agentVersion,
        preset: run.configuration.preset,
        presetVersion: run.configuration.presetVersion,
        model: run.configuration.model,
        modelVersion: run.configuration.modelVersion,
      };
      runDetails.set(run.receipt.runId, {
        corpus: batch.corpus,
        group,
        assignments: new Map<string, string>(
          batch.assignments.map((assignment) => [assignment.caseId, assignment.discipline]),
        ),
        receipt: run.receipt,
      });
    }
  }

  const mappings = new Map<string, EvaluationCasePullRequestMapping>();
  for (const raw of mappingInputs) {
    evaluationDocumentDigest(raw);
    const mapping = JSON.parse(JSON.stringify(raw)) as EvaluationCasePullRequestMapping;
    const detail = runDetails.get(mapping.evaluationRunId);
    const result = detail?.receipt.results.find((row) => row.caseId === mapping.caseId);
    const key = caseKey(mapping.evaluationRunId, mapping.caseId);
    if (
      !detail ||
      detail.receipt.outcome.status !== 'completed' ||
      !result ||
      mappings.has(key) ||
      typeof mapping.repository !== 'string' ||
      !mapping.repository.trim() ||
      !Number.isSafeInteger(mapping.pullRequestNumber) ||
      mapping.pullRequestNumber < 1 ||
      mapping.preset !== detail.group.preset
    )
      throw new Error('Invalid evaluation case pull-request mapping');
    mappings.set(key, { ...mapping, repository: mapping.repository.trim().toLowerCase() });
  }

  const groups = new Map<
    string,
    {
      corpus: DisciplineCorpusIdentity;
      group: DisciplinePresetDetectionGroupKey;
      completedRuns: Set<string>;
      incompleteRuns: Map<
        string,
        {
          runId: string;
          status: string;
          configuration: DisciplineReceiptsInput['runs'][number]['configuration'];
        }
      >;
      disciplines: Map<
        string,
        {
          totals: MutableCounts;
          unmapped: MutableCounts;
          prs: Map<
            string,
            MutableCounts & { runId: string; repository: string; pullRequestNumber: number }
          >;
        }
      >;
    }
  >();
  for (const batch of evaluations) {
    for (const run of batch.runs) {
      const details = runDetails.get(run.receipt.runId)!;
      const id = groupKey(details.corpus, details.group);
      let group = groups.get(id);
      if (!group) {
        group = {
          corpus: details.corpus,
          group: details.group,
          completedRuns: new Set(),
          incompleteRuns: new Map(),
          disciplines: new Map(),
        };
        groups.set(id, group);
      }
      if (run.receipt.outcome.status !== 'completed') {
        group.incompleteRuns.set(run.receipt.runId, {
          runId: run.receipt.runId,
          status: run.receipt.outcome.status,
          configuration: run.configuration,
        });
        continue;
      }
      if (group.completedRuns.has(run.receipt.runId)) continue;
      group.completedRuns.add(run.receipt.runId);
      for (const result of run.receipt.results) {
        const discipline = details.assignments.get(result.caseId)!;
        let row = group.disciplines.get(discipline);
        if (!row) {
          row = { totals: empty(), unmapped: empty(), prs: new Map() };
          group.disciplines.set(discipline, row);
        }
        const counts = {
          truePositives: result.truePositives,
          falsePositives: result.falsePositives,
          falseNegatives: result.falseNegatives,
        };
        for (const key of ['truePositives', 'falsePositives', 'falseNegatives'] as const)
          row.totals[key] += counts[key];
        row.totals.completedCases++;
        const mapping = mappings.get(caseKey(run.receipt.runId, result.caseId));
        if (!mapping) {
          for (const key of ['truePositives', 'falsePositives', 'falseNegatives'] as const)
            row.unmapped[key] += counts[key];
          row.unmapped.completedCases++;
        } else {
          const prId = JSON.stringify([
            run.receipt.runId,
            mapping.repository,
            mapping.pullRequestNumber,
          ]);
          let pr = row.prs.get(prId);
          if (!pr) {
            pr = {
              ...empty(),
              runId: run.receipt.runId,
              repository: mapping.repository,
              pullRequestNumber: mapping.pullRequestNumber,
            };
            row.prs.set(prId, pr);
          }
          for (const key of ['truePositives', 'falsePositives', 'falseNegatives'] as const)
            pr[key] += counts[key];
          pr.completedCases++;
        }
      }
    }
  }

  // Ensure the projection pools back to the already validated discipline totals.
  for (const group of detection.groups) {
    const projected = groups.get(groupKey(group.corpus, group.group));
    for (const metric of group.disciplines) {
      const row = projected?.disciplines.get(metric.discipline);
      if (
        !row ||
        row.totals.truePositives !== metric.truePositives ||
        row.totals.falsePositives !== metric.falsePositives ||
        row.totals.falseNegatives !== metric.falseNegatives
      ) {
        throw new Error('Inconsistent discipline PR detection replay totals');
      }
    }
  }

  return {
    version: 1,
    groups: [...groups.values()]
      .sort((a, b) => compare(groupKey(a.corpus, a.group), groupKey(b.corpus, b.group)))
      .map((group) => ({
        corpus: group.corpus,
        group: group.group,
        completedRuns: group.completedRuns.size,
        incompleteRuns: [...group.incompleteRuns.values()].sort((a, b) =>
          compare(a.runId, b.runId),
        ),
        disciplines: [...group.disciplines.entries()]
          .sort(([a], [b]) => compare(a, b))
          .map(([discipline, row]) => ({
            discipline,
            totals: finish(row.totals),
            pullRequests: [...row.prs.values()]
              .sort(
                (a, b) =>
                  compare(a.runId, b.runId) ||
                  compare(a.repository, b.repository) ||
                  a.pullRequestNumber - b.pullRequestNumber,
              )
              .map((pr) => ({ ...pr, ...finish(pr) })),
            unmapped: finish(row.unmapped),
          })),
      })),
  };
}
