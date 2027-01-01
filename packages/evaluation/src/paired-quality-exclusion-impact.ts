import {
  presetPairedQualityShift,
  type PresetPairedQualityShiftInput,
  type PresetPairedQualityShiftReport,
} from './preset-paired-quality-shift.js';
import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

type Counts = {
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
};
type Rates = Counts & { precision: number | null; recall: number | null };
type Reason = PresetPairedQualityShiftReport['excludedPullRequests']['left'][number]['reason'];
type SelectedGroup = PresetPrFindingRatesReport['groups'][number];

export interface PairedQualityExclusionImpactReport {
  readonly version: 1;
  readonly pairedQualityShift: PresetPairedQualityShiftReport;
  readonly left: SideImpact;
  readonly right: SideImpact;
}

interface SideImpact {
  readonly fullVersionedGroup: Rates;
  readonly matched: Rates;
  readonly excludedByReason: Readonly<Record<Reason, Rates>>;
  readonly unmapped: Rates;
  /** Sum of matched, excluded and unmapped counts; equals fullVersionedGroup. */
  readonly reconciled: Rates;
}

const empty = (): Counts => ({
  completedCases: 0,
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
});
const add = (to: Counts, from: Counts) => {
  to.completedCases += from.completedCases;
  to.truePositives += from.truePositives;
  to.falsePositives += from.falsePositives;
  to.falseNegatives += from.falseNegatives;
};
const withRates = (counts: Counts): Rates => ({
  ...counts,
  precision:
    counts.truePositives + counts.falsePositives
      ? counts.truePositives / (counts.truePositives + counts.falsePositives)
      : null,
  recall:
    counts.truePositives + counts.falseNegatives
      ? counts.truePositives / (counts.truePositives + counts.falseNegatives)
      : null,
});
const normalizedKey = (repository: string, number: number) =>
  JSON.stringify([repository.trim().toLowerCase(), number]);

/** Adds a count-based account of matched, excluded and unmapped evidence to the paired report. */
export function presetPairedQualityShiftReport(
  input: PresetPairedQualityShiftInput,
): PairedQualityExclusionImpactReport {
  const pairedQualityShift = presetPairedQualityShift(input);
  const allGroups = presetPrFindingRatesReport({
    evaluations: input.evaluations,
    mappings: input.mappings,
  });
  const side = (selector: PresetPairedQualityShiftInput['left'], name: 'left' | 'right') => {
    const identity = JSON.stringify([
      selector.corpusDigest,
      selector.configuration.agent,
      selector.configuration.agentVersion,
      selector.configuration.preset,
      selector.configuration.presetVersion,
      selector.configuration.model,
      selector.configuration.modelVersion,
    ]);
    const group = allGroups.groups.find(
      (candidate) =>
        JSON.stringify([
          candidate.corpusDigest,
          candidate.configuration.agent,
          candidate.configuration.agentVersion,
          candidate.configuration.preset,
          candidate.configuration.presetVersion,
          candidate.configuration.model,
          candidate.configuration.modelVersion,
        ]) === identity,
    );
    if (!group) throw new Error('Inconsistent paired preset group');
    return impactForSide(group, pairedQualityShift, name);
  };
  return {
    version: 1,
    pairedQualityShift,
    left: side(input.left, 'left'),
    right: side(input.right, 'right'),
  };
}

function impactForSide(
  group: SelectedGroup,
  report: PresetPairedQualityShiftReport,
  name: 'left' | 'right',
): SideImpact {
  const matched = empty();
  for (const pr of report.pairedPullRequests) add(matched, pr[name]);
  const excludedByReason: Record<Reason, Counts> = {
    no_matching_pull_request: empty(),
    ambiguous_run_membership: empty(),
    case_coverage_mismatch: empty(),
  };
  for (const excluded of report.excludedPullRequests[name]) {
    const key = normalizedKey(excluded.repository, excluded.pullRequestNumber);
    for (const pr of group.pullRequests)
      if (normalizedKey(pr.repository, pr.pullRequestNumber) === key)
        add(excludedByReason[excluded.reason], pr);
  }
  const excluded = empty();
  for (const counts of Object.values(excludedByReason)) add(excluded, counts);
  const unmapped = { ...group.unmapped };
  const reconciled = empty();
  add(reconciled, matched);
  add(reconciled, excluded);
  add(reconciled, unmapped);
  const full = empty();
  if (group.metrics) {
    full.completedCases = group.completedCases;
    full.truePositives = group.metrics.truePositives;
    full.falsePositives = group.metrics.falsePositives;
    full.falseNegatives = group.metrics.falseNegatives;
  }
  if (
    full.completedCases !== reconciled.completedCases ||
    full.truePositives !== reconciled.truePositives ||
    full.falsePositives !== reconciled.falsePositives ||
    full.falseNegatives !== reconciled.falseNegatives
  )
    throw new Error('Paired quality exclusion counts do not reconcile');
  return {
    fullVersionedGroup: withRates(full),
    matched: withRates(matched),
    excludedByReason: Object.fromEntries(
      Object.entries(excludedByReason).map(([reason, counts]) => [reason, withRates(counts)]),
    ) as Record<Reason, Rates>,
    unmapped: withRates(unmapped),
    reconciled: withRates(reconciled),
  };
}
