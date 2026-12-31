import type { EvaluationConfiguration } from '@ctr/db';
import type { BaselineCostEvidenceReport } from './baseline-cost-evidence.js';

export type BaselineRosterConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

/** One independently selected corpus and fully versioned agent/preset/model tuple. */
export interface BaselineRosterEntry {
  readonly corpusDigest: string;
  readonly configuration: BaselineRosterConfiguration;
}

export interface BaselineRosterGroupResult extends BaselineRosterEntry {
  readonly status: 'missing' | 'incomplete' | 'complete';
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly incompleteRuns: number;
  readonly precision: number | null;
  readonly precisionStatus: 'defined' | 'undefined' | 'unavailable';
  readonly costPerPr: BaselineCostEvidenceReport['groups'][number]['costPerPr'];
  readonly costCoverage: BaselineCostEvidenceReport['groups'][number]['costCoverage'] | null;
  readonly costStatus: 'measured' | 'missing';
}

export interface BaselineRosterReconciliation {
  readonly version: 1;
  readonly expected: BaselineRosterGroupResult[];
  readonly missing: BaselineRosterGroupResult[];
  readonly incomplete: BaselineRosterGroupResult[];
  readonly undefinedPrecision: BaselineRosterGroupResult[];
  readonly missingCostEvidence: BaselineRosterGroupResult[];
  readonly unexpected: BaselineCostEvidenceReport['groups'];
}

const keyOf = (entry: BaselineRosterEntry): string =>
  JSON.stringify([
    entry.corpusDigest,
    entry.configuration.agent,
    entry.configuration.agentVersion,
    entry.configuration.preset,
    entry.configuration.presetVersion,
    entry.configuration.model,
    entry.configuration.modelVersion,
  ]);

/** Compare a caller-owned roster with an already-produced offline cost evidence report. */
export function reconcileBaselineRoster(
  roster: readonly BaselineRosterEntry[],
  report: BaselineCostEvidenceReport,
): BaselineRosterReconciliation {
  if (!Array.isArray(roster) || !report || !Array.isArray(report.groups))
    throw new Error('Invalid baseline roster reconciliation input');
  const expectedKeys = new Set<string>();
  for (const entry of roster) {
    if (!entry || typeof entry.corpusDigest !== 'string' || !entry.configuration)
      throw new Error('Invalid baseline roster entry');
    const key = keyOf(entry);
    if (expectedKeys.has(key)) throw new Error('Duplicate baseline roster key');
    expectedKeys.add(key);
  }
  const observed = new Map(report.groups.map((group) => [keyOf(group), group]));
  const expected = roster.map((entry): BaselineRosterGroupResult => {
    const group = observed.get(keyOf(entry));
    if (!group)
      return {
        ...entry,
        status: 'missing',
        completedRuns: 0,
        completedCases: 0,
        incompleteRuns: 0,
        precision: null,
        precisionStatus: 'unavailable',
        costPerPr: null,
        costCoverage: null,
        costStatus: 'missing',
      };
    const status =
      group.completedRuns === 0 || group.incompleteRuns.length ? 'incomplete' : 'complete';
    const precision = group.metrics?.precision ?? null;
    return {
      ...entry,
      status,
      completedRuns: group.completedRuns,
      completedCases: group.completedCases,
      incompleteRuns: group.incompleteRuns.length,
      precision,
      precisionStatus:
        group.metrics === null ? 'unavailable' : precision === null ? 'undefined' : 'defined',
      costPerPr: group.costPerPr,
      costCoverage: group.costCoverage,
      costStatus: group.costPerPrStatus === 'measured' ? 'measured' : 'missing',
    };
  });
  return {
    version: 1,
    expected,
    missing: expected.filter((group) => group.status === 'missing'),
    incomplete: expected.filter((group) => group.status === 'incomplete'),
    undefinedPrecision: expected.filter((group) => group.precisionStatus === 'undefined'),
    missingCostEvidence: expected.filter((group) => group.costStatus === 'missing'),
    unexpected: report.groups.filter((group) => !expectedKeys.has(keyOf(group))),
  };
}
