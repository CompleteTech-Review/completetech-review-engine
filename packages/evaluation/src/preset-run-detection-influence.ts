import { isProxy } from 'node:util/types';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

type Group = GroupedReceiptReport['groups'][number];
type Counts = Pick<
  NonNullable<Group['metrics']>,
  'truePositives' | 'falsePositives' | 'falseNegatives'
>;

interface RunInfluence extends Counts {
  runId: string;
  configurationDigest: string;
  completedCases: number;
  withoutRun: Counts & { precision: number | null; recall: number | null };
}

export interface PresetRunDetectionInfluenceReport {
  version: 1;
  groups: Array<Group & { runs: RunInfluence[] }>;
}

function withoutRun(total: Counts, run: Counts): RunInfluence['withoutRun'] {
  const truePositives = total.truePositives - run.truePositives;
  const falsePositives = total.falsePositives - run.falsePositives;
  const falseNegatives = total.falseNegatives - run.falseNegatives;
  const predicted = truePositives + falsePositives;
  const expected = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: predicted === 0 ? null : truePositives / predicted,
    recall: expected === 0 ? null : truePositives / expected,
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

/** Reconcile pooled precision and recall with each distinct completed run omitted in turn. */
export function presetRunDetectionInfluence(
  inputs: readonly GroupedReceiptInput[],
): PresetRunDetectionInfluenceReport {
  const entries = receiptEntries(inputs);
  const base = groupedReceiptReport(entries);
  const groups = base.groups.map((group) => ({ ...group, runs: [] as RunInfluence[] }));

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
    const { truePositives, falsePositives, falseNegatives } = outcome.metrics;
    group.runs.push({
      runId,
      configurationDigest,
      completedCases: receipt.results.length,
      truePositives,
      falsePositives,
      falseNegatives,
      withoutRun: withoutRun(group.metrics, outcome.metrics),
    });
  }
  for (const group of groups)
    group.runs.sort((a, b) => (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0));
  return { version: base.version, groups };
}
