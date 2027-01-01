/** Offline comparison of required browser feature sets across support tables. */
import {
  checkBrowserSupport,
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportInput,
  type BrowserTarget,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_COHORT_FEATURE_LOSS_VERSION = '1.0.0';

export interface BrowserCohortJourney {
  readonly id: string;
  readonly features: readonly string[];
}

export interface BrowserCohortFeatureLossInput {
  readonly journeys: readonly BrowserCohortJourney[];
  readonly targets: readonly BrowserTarget[];
  readonly before: BrowserSupportInput['table'];
  readonly after: BrowserSupportInput['table'];
}

export type BrowserCohortTargetDisposition =
  'retained' | 'newly-supported' | 'newly-unsupported' | 'unresolved';

export interface BrowserCohortTargetResult {
  readonly target: BrowserTarget;
  readonly disposition: BrowserCohortTargetDisposition;
  readonly lostFeatures: readonly string[];
}

export interface BrowserCohortJourneyResult {
  readonly journeyId: string;
  readonly targets: readonly BrowserCohortTargetResult[];
}

export interface BrowserCohortFeatureLossAssessment {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_COHORT_FEATURE_LOSS_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeRevision: string | null;
    readonly afterRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly journeys: readonly BrowserCohortJourneyResult[];
}

const idPattern = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const targetKey = (target: BrowserTarget) => JSON.stringify([target.browser, target.version]);

/** Compares caller supplied normalized support tables; it never fetches data or runs browsers. */
export function assessBrowserCohortFeatureLoss(
  input: BrowserCohortFeatureLossInput,
): BrowserCohortFeatureLossAssessment {
  if (
    !isObject(input) ||
    !Array.isArray(input.journeys) ||
    !Array.isArray(input.targets) ||
    input.journeys.length > 1000 ||
    input.targets.length > 1000
  )
    return invalid();

  const journeyIds = new Set<string>();
  const allFeatures = new Set<string>();
  let requirementCount = 0;
  for (const journey of input.journeys) {
    if (
      !isObject(journey) ||
      typeof journey.id !== 'string' ||
      !idPattern.test(journey.id) ||
      journeyIds.has(journey.id) ||
      !Array.isArray(journey.features)
    )
      return invalid();
    journeyIds.add(journey.id);
    const localFeatures = new Set<string>();
    for (const feature of journey.features) {
      if (typeof feature !== 'string' || !idPattern.test(feature) || localFeatures.has(feature))
        return invalid();
      localFeatures.add(feature);
      allFeatures.add(feature);
      requirementCount++;
    }
  }
  const targets = new Map<string, BrowserTarget>();
  for (const target of input.targets) {
    if (
      !isObject(target) ||
      typeof target.browser !== 'string' ||
      !idPattern.test(target.browser) ||
      typeof target.version !== 'string' ||
      !idPattern.test(target.version)
    )
      return invalid();
    const normalizedTarget = { browser: target.browser, version: target.version };
    const key = targetKey(normalizedTarget);
    if (targets.has(key)) return invalid();
    targets.set(key, normalizedTarget);
  }
  if (
    requirementCount * Math.max(1, targets.size) > 10_000 ||
    allFeatures.size * Math.max(1, targets.size) > 10_000
  )
    return invalid();

  const usages = [...allFeatures].map((feature, index) => ({
    feature,
    source: { repository: 'normalized', revision: 'input', path: 'feature-set', line: index + 1 },
  }));
  const before = checkBrowserSupport({
    usages,
    targets: [...targets.values()],
    ...(input.before === undefined ? {} : { table: input.before }),
  });
  const after = checkBrowserSupport({
    usages,
    targets: [...targets.values()],
    ...(input.after === undefined ? {} : { table: input.after }),
  });
  const indexStatuses = (diagnostics: typeof before.diagnostics) =>
    new Map(
      diagnostics.map((item) => [
        JSON.stringify([item.feature, item.target && targetKey(item.target)]),
        item.status,
      ]),
    );
  const beforeStatuses = indexStatuses(before.diagnostics);
  const afterStatuses = indexStatuses(after.diagnostics);
  const normalizedJourneys = input.journeys as readonly BrowserCohortJourney[];
  const results = normalizedJourneys.map((journey) => ({
    journeyId: journey.id,
    targets: [...targets.entries()].map(([key, target]) => {
      const perFeature = journey.features.map((feature) => ({
        feature,
        before: beforeStatuses.get(JSON.stringify([feature, key])) as SupportStatus | undefined,
        after: afterStatuses.get(JSON.stringify([feature, key])) as SupportStatus | undefined,
      }));
      const lostFeatures = perFeature
        .filter((row) => row.before === 'supported' && row.after === 'unsupported')
        .map((row) => row.feature)
        .sort();
      const complete = perFeature.every(
        (row) =>
          (row.before === 'supported' || row.before === 'unsupported') &&
          (row.after === 'supported' || row.after === 'unsupported'),
      );
      const wasSupported =
        perFeature.length > 0 && perFeature.every((row) => row.before === 'supported');
      const isSupported =
        perFeature.length > 0 && perFeature.every((row) => row.after === 'supported');
      let disposition: BrowserCohortTargetDisposition = 'unresolved';
      if (complete) {
        if (wasSupported && isSupported) disposition = 'retained';
        else if (!wasSupported && isSupported) disposition = 'newly-supported';
        else if (wasSupported && !isSupported) disposition = 'newly-unsupported';
      }
      return { target, disposition, lostFeatures };
    }),
  }));

  return {
    provenance: {
      validatorVersion: BROWSER_COHORT_FEATURE_LOSS_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      beforeRevision: before.provenance.tableRevision,
      afterRevision: after.provenance.tableRevision,
      evidenceLevel: 'static_tool',
    },
    journeys: results,
  };
}
