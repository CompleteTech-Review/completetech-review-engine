import {
  evaluationDocumentDigest,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from './scoring.js';
import { isValidRecordedCaseResult } from './recorded-case-validation.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

export interface GroupedReceiptInput {
  /** Receipt from the trusted store, scoped to one tenant by the caller. */
  readonly receipt: EvaluationReceipt;
  /** Independently trusted configuration for this run. */
  readonly configuration: RecordedEvaluationConfiguration;
}

export interface GroupedReceiptReport {
  version: 1;
  groups: Array<{
    corpusDigest: string;
    configuration: RecordedEvaluationConfiguration;
    configurationDigests: string[];
    completedRuns: number;
    completedCases: number;
    incompleteRuns: Array<{ runId: string; status: string }>;
    metrics: {
      truePositives: number;
      falsePositives: number;
      falseNegatives: number;
      precision: number | null;
      recall: number | null;
      blockingTruePositives: number;
      blockingFalsePositives: number;
      blockingPrecision: number | null;
      cleanCases: number;
      falseBlocks: number;
      falseBlockRate: number | null;
      inlineCommentsPerPr: number;
    } | null;
    timeToFirstReview: null;
    timeToFirstReviewStatus: 'not_measured';
    costPerPr: null;
    costPerPrStatus: 'not_measured';
  }>;
}

/** Offline aggregation of terminal recorded-reference receipts; no provider is invoked. */
export function groupedReceiptReport(inputs: readonly GroupedReceiptInput[]): GroupedReceiptReport {
  if (!Array.isArray(inputs) || inputs.length > 10000) throw new Error('Invalid report input');
  const seen = new Map<string, string>();
  const groups = new Map<
    string,
    {
      corpusDigest: string;
      configurationsByDigest: Map<string, RecordedEvaluationConfiguration>;
      completedRuns: number;
      completedCases: number;
      results: EvaluationReceipt['results'][number][];
      incompleteRuns: { runId: string; status: string }[];
    }
  >();
  for (const input of inputs) {
    // The store's canonical encoder rejects hooks, accessors and non-JSON values.
    evaluationDocumentDigest(input);
    const { receipt: r, configuration: c } = JSON.parse(
      JSON.stringify(input),
    ) as GroupedReceiptInput;
    const ref = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/;
    const hash = /^[0-9a-f]{64}$/;
    if (
      c.mode !== 'recorded-reference-v1' ||
      !(
        ['agent', 'agentVersion', 'preset', 'presetVersion', 'model', 'modelVersion'] as const
      ).every((k) => {
        const value: unknown = c[k];
        return typeof value === 'string' && ref.test(value);
      }) ||
      !Number.isSafeInteger(c.perCaseTimeoutMs) ||
      c.perCaseTimeoutMs < 1 ||
      c.perCaseTimeoutMs > 10000 ||
      !Number.isSafeInteger(c.totalTimeoutMs) ||
      c.totalTimeoutMs < 1 ||
      c.totalTimeoutMs > 60000 ||
      Object.keys(c).sort().join(',') !==
        [
          'mode',
          'agent',
          'agentVersion',
          'preset',
          'presetVersion',
          'model',
          'modelVersion',
          'perCaseTimeoutMs',
          'totalTimeoutMs',
        ]
          .sort()
          .join(',') ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(r.runId) ||
      !hash.test(r.corpusDigest) ||
      !hash.test(r.configurationDigest) ||
      r.configurationDigest !== evaluationDocumentDigest(c) ||
      r.configurationDigest !== evaluationDocumentDigest(r.configuration) ||
      r.runtimeProvenance.runnerVersion !== 'ctr-eval/recorded-reference-v1' ||
      !['completed', 'failed', 'cancelled', 'timed_out', 'incomplete'].includes(r.outcome.status) ||
      !Array.isArray(r.results) ||
      r.results.length > 32 ||
      !r.results.every(isValidRecordedCaseResult) ||
      new Set(r.results.map((x) => x.caseId)).size !== r.results.length ||
      typeof r.replayed !== 'boolean'
    )
      throw new Error('Invalid receipt binding');
    const ordered = [...r.results].sort((a, b) =>
      a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
    );
    if (r.evidenceDigest !== evaluationDocumentDigest({ outcome: r.outcome, results: ordered }))
      throw new Error('Invalid receipt evidence');
    if (r.outcome.status === 'completed') {
      if (
        evaluationDocumentDigest(aggregateEvaluationScores(ordered)) !==
        evaluationDocumentDigest(r.outcome.metrics)
      )
        throw new Error('Invalid receipt metrics');
    } else if (r.outcome.metrics !== null) throw new Error('Invalid incomplete receipt');
    const identity = evaluationDocumentDigest({ ...r, results: ordered, replayed: false });
    const prior = seen.get(r.runId);
    if (prior) {
      if (prior !== identity) throw new Error('Conflicting receipts');
      continue;
    }
    seen.set(r.runId, identity);
    const key = JSON.stringify([
      r.corpusDigest,
      c.agent,
      c.agentVersion,
      c.preset,
      c.presetVersion,
      c.model,
      c.modelVersion,
    ]);
    let group = groups.get(key);
    if (!group) {
      group = {
        corpusDigest: r.corpusDigest,
        configurationsByDigest: new Map(),
        completedRuns: 0,
        completedCases: 0,
        results: [],
        incompleteRuns: [],
      };
      groups.set(key, group);
    }
    group.configurationsByDigest.set(r.configurationDigest, c);
    if (r.outcome.status === 'completed') {
      group.completedRuns++;
      group.completedCases += ordered.length;
      group.results.push(...ordered);
    } else group.incompleteRuns.push({ runId: r.runId, status: r.outcome.status });
  }
  return {
    version: 1 as const,
    groups: [...groups.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, g]) => {
        const configurationDigests = [...g.configurationsByDigest.keys()].sort();
        const representativeDigest = configurationDigests[0];
        if (representativeDigest === undefined) throw new Error('Empty report group');
        const sum = (
          key:
            | 'truePositives'
            | 'falsePositives'
            | 'falseNegatives'
            | 'blockingTruePositives'
            | 'blockingFalsePositives'
            | 'inlineComments',
        ) => g.results.reduce((n, r) => n + r[key], 0);
        const tp = sum('truePositives'),
          fp = sum('falsePositives'),
          fn = sum('falseNegatives'),
          btp = sum('blockingTruePositives'),
          bfp = sum('blockingFalsePositives');
        const cleanCases = g.results.filter((r) => r.clean).length,
          falseBlocks = g.results.filter((r) => r.falseBlock).length;
        return {
          corpusDigest: g.corpusDigest,
          // The smallest validated digest defines the representative timeout configuration.
          configuration: g.configurationsByDigest.get(representativeDigest)!,
          configurationDigests,
          completedRuns: g.completedRuns,
          completedCases: g.completedCases,
          incompleteRuns: g.incompleteRuns.sort((a, b) =>
            a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0,
          ),
          metrics: g.completedCases
            ? {
                truePositives: tp,
                falsePositives: fp,
                falseNegatives: fn,
                precision: tp + fp ? tp / (tp + fp) : null,
                recall: tp + fn ? tp / (tp + fn) : null,
                blockingTruePositives: btp,
                blockingFalsePositives: bfp,
                blockingPrecision: btp + bfp ? btp / (btp + bfp) : null,
                cleanCases,
                falseBlocks,
                falseBlockRate: cleanCases ? falseBlocks / cleanCases : null,
                inlineCommentsPerPr: sum('inlineComments') / g.completedCases,
              }
            : null,
          timeToFirstReview: null,
          timeToFirstReviewStatus: 'not_measured' as const,
          costPerPr: null,
          costPerPrStatus: 'not_measured' as const,
        };
      }),
  };
}
