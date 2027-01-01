import { evaluationDocumentDigest, type EvaluationCaseResult } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from './discipline-corpus-metrics.js';
import type { DisciplineReceiptsInput } from './discipline-receipts.js';
import { disciplineReceipts } from './discipline-receipts.js';

export interface DisciplinePrFalseBlocksInput {
  readonly batches: readonly DisciplineReceiptsInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface DisciplinePrFalseBlocksReport {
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
    readonly completedRuns: number;
    readonly incompleteRuns: readonly { readonly runId: string; readonly status: string }[];
    readonly disciplines: readonly {
      readonly discipline: string;
      readonly cleanCases: number;
      readonly falseBlocks: number;
      readonly falseBlockRate: number | null;
      readonly cleanPullRequests: number;
      readonly falseBlockedPullRequests: number;
      readonly cleanPullRequestFalseBlockRate: number | null;
      readonly mixedPullRequests: number;
      readonly missingCases: number;
      readonly ambiguousPullRequests: number;
    }[];
  }[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const key = (...parts: string[]) => JSON.stringify(parts);

/** Offline per-discipline PR denominators, applying whole-PR cleanliness before discipline attribution. */
export function disciplinePrFalseBlocks(
  input: DisciplinePrFalseBlocksInput,
): DisciplinePrFalseBlocksReport {
  if (!input || !Array.isArray(input.batches) || !Array.isArray(input.mappings)) {
    throw new Error('Invalid discipline PR false blocks input');
  }

  const groups = new Map<
    string,
    {
      corpus: DisciplineReceiptsInput['corpus'];
      group: DisciplinePrFalseBlocksReport['groups'][number]['group'];
      runs: Set<string>;
      incompleteRuns: Map<string, { runId: string; status: string }>;
      caseResults: Map<string, EvaluationCaseResult>;
      caseDisciplines: Map<string, string>;
      caseCounts: Map<string, { cleanCases: number; falseBlocks: number; missingCases: number }>;
      prs: Map<
        string,
        { clean: boolean; falseBlockByDiscipline: Map<string, boolean>; disciplines: Set<string> }
      >;
    }
  >();
  const runs = new Map<string, { groupKey: string; preset: string; completed: boolean }>();
  const allResults = new Map<string, EvaluationCaseResult>();
  const runIdentities = new Map<string, string>();
  const processedRuns = new Set<string>();

  for (const batch of input.batches) {
    for (const run of batch.runs) {
      const ordered = [...run.receipt.results].sort((a, b) => cmp(a.caseId, b.caseId));
      const identity = evaluationDocumentDigest({
        corpus: batch.corpus,
        assignments: batch.assignments,
        receipt: { ...run.receipt, results: ordered, replayed: false },
      });
      const prior = runIdentities.get(run.receipt.runId);
      if (prior !== undefined && prior !== identity) throw new Error('Conflicting receipts');
      runIdentities.set(run.receipt.runId, identity);
    }
    const report = disciplineReceipts(batch);
    for (const row of report.rows) {
      if (processedRuns.has(row.runId)) continue;
      processedRuns.add(row.runId);
      const config = row.configuration;
      const g = {
        agent: config.agent,
        agentVersion: config.agentVersion,
        preset: config.preset,
        presetVersion: config.presetVersion,
        model: config.model,
        modelVersion: config.modelVersion,
      };
      const groupKey = key(
        batch.corpus.id,
        batch.corpus.revision,
        batch.corpus.digest,
        ...Object.values(g),
      );
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          corpus: batch.corpus,
          group: g,
          runs: new Set(),
          incompleteRuns: new Map(),
          caseResults: new Map(),
          caseDisciplines: new Map(),
          caseCounts: new Map(),
          prs: new Map(),
        };
        groups.set(groupKey, group);
      }
      group.runs.add(row.runId);
      runs.set(row.runId, { groupKey, preset: config.preset, completed: true });
      const receipt = batch.runs.find(
        (r: DisciplineReceiptsInput['runs'][number]) => r.receipt.runId === row.runId,
      )?.receipt;
      if (!receipt) continue;
      for (const result of receipt.results) {
        const id = key(row.runId, result.caseId);
        allResults.set(id, result);
        group.caseResults.set(id, result);
        const discipline = batch.assignments.find(
          (a: DisciplineCaseAssignment) => a.caseId === result.caseId,
        )?.discipline;
        if (!discipline) continue;
        group.caseDisciplines.set(id, discipline);
        const tally = group.caseCounts.get(discipline) ?? {
          cleanCases: 0,
          falseBlocks: 0,
          missingCases: 0,
        };
        if (result.clean) tally.cleanCases++;
        if (result.clean && result.falseBlock) tally.falseBlocks++;
        group.caseCounts.set(discipline, tally);
      }
    }
    for (const incomplete of report.incompleteRuns) {
      if (processedRuns.has(incomplete.runId)) continue;
      processedRuns.add(incomplete.runId);
      const c = incomplete.configuration;
      const g = {
        agent: c.agent,
        agentVersion: c.agentVersion,
        preset: c.preset,
        presetVersion: c.presetVersion,
        model: c.model,
        modelVersion: c.modelVersion,
      };
      const groupKey = key(
        batch.corpus.id,
        batch.corpus.revision,
        batch.corpus.digest,
        ...Object.values(g),
      );
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          corpus: batch.corpus,
          group: g,
          runs: new Set(),
          incompleteRuns: new Map(),
          caseResults: new Map(),
          caseDisciplines: new Map(),
          caseCounts: new Map(),
          prs: new Map(),
        };
        groups.set(groupKey, group);
      }
      group.incompleteRuns.set(incomplete.runId, {
        runId: incomplete.runId,
        status: incomplete.status,
      });
      runs.set(incomplete.runId, { groupKey, preset: c.preset, completed: false });
    }
  }

  const seen = new Set<string>();
  for (const mapping of input.mappings) {
    const id = key(mapping.evaluationRunId, mapping.caseId);
    const run = runs.get(mapping.evaluationRunId);
    const result = allResults.get(id);
    if (
      !run ||
      !run.completed ||
      !result ||
      seen.has(id) ||
      mapping.preset !== run.preset ||
      typeof mapping.repository !== 'string' ||
      !mapping.repository.trim() ||
      !Number.isSafeInteger(mapping.pullRequestNumber) ||
      mapping.pullRequestNumber < 1
    ) {
      throw new Error('Invalid evaluation case pull-request mapping');
    }
    seen.add(id);
    const group = groups.get(run.groupKey);
    if (!group) continue;
    const discipline = group.caseDisciplines.get(id);
    if (!discipline) continue;
    const prKey = key(
      mapping.evaluationRunId,
      mapping.repository.trim().toLowerCase(),
      String(mapping.pullRequestNumber),
    );
    const pr = group.prs.get(prKey) ?? {
      clean: true,
      falseBlockByDiscipline: new Map(),
      disciplines: new Set(),
    };
    pr.clean &&= result.clean;
    pr.disciplines.add(discipline);
    pr.falseBlockByDiscipline.set(
      discipline,
      (pr.falseBlockByDiscipline.get(discipline) ?? false) || (result.clean && result.falseBlock),
    );
    group.prs.set(prKey, pr);
  }

  return Object.freeze({
    version: 1,
    groups: Object.freeze(
      [...groups.entries()]
        .sort(([a], [b]) => cmp(a, b))
        .map(([, group]) => {
          const disciplines = new Set([...group.caseCounts.keys()]);
          const rows = [...disciplines].sort(cmp).map((discipline) => {
            const counts = group.caseCounts.get(discipline)!;
            let cleanPullRequests = 0,
              falseBlockedPullRequests = 0,
              mixedPullRequests = 0;
            for (const pr of group.prs.values()) {
              if (!pr.disciplines.has(discipline)) continue;
              if (pr.disciplines.size > 1) mixedPullRequests++;
              if (pr.clean) {
                cleanPullRequests++;
                if (pr.falseBlockByDiscipline.get(discipline)) falseBlockedPullRequests++;
              }
            }
            const missingCases = [...group.caseResults.keys()].filter(
              (id) => group.caseDisciplines.get(id) === discipline && !seen.has(id),
            ).length;
            return Object.freeze({
              discipline,
              ...counts,
              cleanPullRequests,
              falseBlockedPullRequests,
              falseBlockRate: counts.cleanCases ? counts.falseBlocks / counts.cleanCases : null,
              cleanPullRequestFalseBlockRate:
                cleanPullRequests && missingCases === 0
                  ? falseBlockedPullRequests / cleanPullRequests
                  : null,
              mixedPullRequests,
              missingCases,
              ambiguousPullRequests: 0,
            });
          });
          return Object.freeze({
            corpus: group.corpus,
            group: group.group,
            completedRuns: group.runs.size,
            incompleteRuns: Object.freeze(
              [...group.incompleteRuns.values()].sort((a, b) => cmp(a.runId, b.runId)),
            ),
            disciplines: Object.freeze(rows),
          });
        }),
    ),
  });
}
