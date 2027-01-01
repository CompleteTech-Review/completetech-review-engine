import type { DisciplineReceiptsInput } from './discipline-receipts.js';
import { disciplinePresetDetection } from './discipline-preset-detection.js';
import { disciplineBlockingPrecision } from './discipline-blocking-precision.js';
import { disciplinePresetRates } from './discipline-preset-rates.js';

export interface DisciplineQualitySummaryRow {
  readonly discipline: string;
  readonly truePositives: number | null;
  readonly falsePositives: number | null;
  readonly falseNegatives: number | null;
  readonly precisionDenominator: number | null;
  readonly recallDenominator: number | null;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly matchedBlockingFindings: number | null;
  readonly assessedBlockingFindings: number | null;
  readonly blockingPrecision: number | null;
  readonly cleanCases: number | null;
  readonly falseBlocks: number | null;
  readonly falseBlockRate: number | null;
}

export interface DisciplineQualitySummaryGroup {
  readonly corpus: { readonly id: string; readonly revision: string; readonly digest: string };
  readonly group: {
    readonly agent: string;
    readonly agentVersion: string;
    readonly preset: string;
    readonly presetVersion: string;
    readonly model: string;
    readonly modelVersion: string;
  };
  readonly runMembership: {
    readonly detection: readonly string[];
    readonly blockingPrecision: readonly string[];
    readonly presetRates: readonly string[];
  };
  readonly incompleteRuns: readonly {
    readonly runId: string;
    readonly status: string;
    readonly configuration: object;
  }[];
  readonly disciplines: readonly DisciplineQualitySummaryRow[];
}

export interface DisciplineQualitySummaryReport {
  readonly version: 1;
  readonly groups: readonly DisciplineQualitySummaryGroup[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const groupKey = (corpus: object, group: object) => JSON.stringify([corpus, group]);

/** Compose the three pooled discipline reports by full corpus and versioned group identity. */
export function disciplineQualitySummary(
  inputs: readonly DisciplineReceiptsInput[],
): DisciplineQualitySummaryReport {
  const detection = disciplinePresetDetection(inputs);
  const blocking = disciplineBlockingPrecision(inputs);
  const rates = disciplinePresetRates(inputs);
  const groups = new Map<
    string,
    {
      corpus: DisciplineQualitySummaryGroup['corpus'];
      group: DisciplineQualitySummaryGroup['group'];
      detection?: (typeof detection.groups)[number];
      blocking?: (typeof blocking.groups)[number];
      rates?: (typeof rates.groups)[number];
    }
  >();
  const add = (
    kind: 'detection' | 'blocking' | 'rates',
    report: typeof detection | typeof blocking | typeof rates,
  ) => {
    for (const source of report.groups) {
      const key = groupKey(source.corpus, source.group);
      const entry = groups.get(key) ?? { corpus: source.corpus, group: source.group };
      if (kind === 'detection') entry.detection = source as (typeof detection.groups)[number];
      if (kind === 'blocking') entry.blocking = source as (typeof blocking.groups)[number];
      if (kind === 'rates') entry.rates = source as (typeof rates.groups)[number];
      groups.set(key, entry);
    }
  };
  add('detection', detection);
  add('blocking', blocking);
  add('rates', rates);

  const output = [...groups.values()]
    .sort((a, b) => compare(groupKey(a.corpus, a.group), groupKey(b.corpus, b.group)))
    .map((entry): DisciplineQualitySummaryGroup => {
      const detectionRows = new Map(
        (entry.detection?.disciplines ?? []).map((row) => [row.discipline, row]),
      );
      const blockingRows = new Map(
        (entry.blocking?.disciplines ?? []).map((row) => [row.discipline, row]),
      );
      const rateRows = new Map(
        (entry.rates?.disciplines ?? []).map((row) => [row.discipline, row]),
      );
      const disciplines = [
        ...new Set([...detectionRows.keys(), ...blockingRows.keys(), ...rateRows.keys()]),
      ].sort(compare);
      const incomplete = new Map<string, DisciplineQualitySummaryGroup['incompleteRuns'][number]>();
      for (const run of [
        ...(entry.detection?.incompleteRuns ?? []),
        ...(entry.blocking?.incompleteRuns ?? []),
        ...(entry.rates?.incompleteRuns ?? []),
      ]) {
        incomplete.set(run.runId, {
          runId: run.runId,
          status: run.status,
          configuration: run.configuration,
        });
      }
      const sortedRuns = (runs: readonly string[] | undefined) =>
        Object.freeze([...(runs ?? [])].sort(compare));
      return Object.freeze({
        corpus: entry.corpus,
        group: entry.group,
        runMembership: Object.freeze({
          detection: sortedRuns(entry.detection?.completedRunIds),
          blockingPrecision: sortedRuns(entry.blocking?.completedRunIds),
          presetRates: sortedRuns(entry.rates?.completedRunIds),
        }),
        incompleteRuns: Object.freeze(
          [...incomplete.values()].sort((a, b) => compare(a.runId, b.runId)),
        ),
        disciplines: Object.freeze(
          disciplines.map((discipline) => {
            const d = detectionRows.get(discipline);
            const b = blockingRows.get(discipline);
            const r = rateRows.get(discipline);
            return Object.freeze({
              discipline,
              truePositives: d?.truePositives ?? null,
              falsePositives: d?.falsePositives ?? null,
              falseNegatives: d?.falseNegatives ?? null,
              precisionDenominator: d?.precisionDenominator ?? null,
              recallDenominator: d?.recallDenominator ?? null,
              precision: d?.precision ?? null,
              recall: d?.recall ?? null,
              matchedBlockingFindings: b?.matchedBlockingFindings ?? null,
              assessedBlockingFindings: b?.assessedBlockingFindings ?? null,
              blockingPrecision: b?.blockingPrecision ?? null,
              cleanCases: r?.cleanCases ?? null,
              falseBlocks: r?.falseBlocks ?? null,
              falseBlockRate: r?.falseBlockRate ?? null,
            });
          }),
        ),
      });
    });
  return Object.freeze({ version: 1, groups: Object.freeze(output) });
}
