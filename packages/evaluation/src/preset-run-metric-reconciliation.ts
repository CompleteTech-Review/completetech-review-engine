import { isProxy } from 'node:util/types';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

type Group = GroupedReceiptReport['groups'][number];
type Counts = Pick<
  NonNullable<Group['metrics']>,
  'blockingTruePositives' | 'blockingFalsePositives' | 'cleanCases' | 'falseBlocks'
>;

interface RunContribution extends Counts {
  runId: string;
  configurationDigest: string;
  completedCases: number;
  withoutRun: Counts & {
    blockingPrecision: number | null;
    falseBlockRate: number | null;
  };
}

export interface PresetRunMetricReconciliationReport {
  version: 1;
  groups: Array<Group & { runs: RunContribution[] }>;
}

function withoutRun(total: Counts, run: Counts): RunContribution['withoutRun'] {
  const blockingTruePositives = total.blockingTruePositives - run.blockingTruePositives;
  const blockingFalsePositives = total.blockingFalsePositives - run.blockingFalsePositives;
  const blockers = blockingTruePositives + blockingFalsePositives;
  const cleanCases = total.cleanCases - run.cleanCases;
  const falseBlocks = total.falseBlocks - run.falseBlocks;
  return {
    blockingTruePositives,
    blockingFalsePositives,
    cleanCases,
    falseBlocks,
    blockingPrecision: blockers === 0 ? null : blockingTruePositives / blockers,
    falseBlockRate: cleanCases === 0 ? null : falseBlocks / cleanCases,
  };
}

// Both passes must see the same entries. groupedReceiptReport validates each entry as plain data.
function receiptEntries(inputs: readonly GroupedReceiptInput[]): GroupedReceiptInput[] {
  if (
    !Array.isArray(inputs) ||
    isProxy(inputs) ||
    inputs.length > 10_000 ||
    Reflect.ownKeys(inputs).length !== inputs.length + 1
  )
    throw new Error('Invalid report input');

  const entries: GroupedReceiptInput[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(inputs, i);
    if (!entry?.enumerable || !('value' in entry)) throw new Error('Invalid report input');
    entries.push(entry.value as GroupedReceiptInput);
  }
  return entries;
}

/** Reconcile pooled blocking metrics with each distinct completed run omitted in turn. */
export function presetRunMetricReconciliation(
  inputs: readonly GroupedReceiptInput[],
): PresetRunMetricReconciliationReport {
  const entries = receiptEntries(inputs);
  const base = groupedReceiptReport(entries);
  const groups = base.groups.map((group) => ({ ...group, runs: [] as RunContribution[] }));

  // Index every timeout variant under its existing group, including the corpus in the key.
  const byConfiguration = new Map<string, (typeof groups)[number]>();
  for (const group of groups) {
    for (const digest of group.configurationDigests)
      byConfiguration.set(`${group.corpusDigest}:${digest}`, group);
  }

  const seen = new Set<string>();
  for (const { receipt } of entries) {
    const { runId, configurationDigest, corpusDigest, outcome } = receipt;
    if (outcome.status !== 'completed' || seen.has(runId)) continue;
    seen.add(runId);

    const group = byConfiguration.get(`${corpusDigest}:${configurationDigest}`);
    if (!group?.metrics || !outcome.metrics) throw new Error('Missing completed run metrics');
    const { blockingTruePositives, blockingFalsePositives, cleanCases, falseBlocks } =
      outcome.metrics;
    group.runs.push({
      runId,
      configurationDigest,
      completedCases: receipt.results.length,
      blockingTruePositives,
      blockingFalsePositives,
      cleanCases,
      falseBlocks,
      withoutRun: withoutRun(group.metrics, outcome.metrics),
    });
  }
  for (const group of groups)
    group.runs.sort((a, b) => (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0));
  return { version: base.version, groups };
}
