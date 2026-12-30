import {
  reviewBorgArchiveCoverage,
  type BorgArchiveCoverageAssessment,
  type BorgArchiveCoverageInput,
  type BorgArchiveSource,
  type RequiredBorgArchiveSeries,
} from './borg-archive-coverage.js';

export const BORG_ARCHIVE_REGRESSIONS_VERSION = '1.0.0';

export interface BorgArchiveRegressionRevision {
  readonly inventoryComplete: boolean;
  readonly jobs: BorgArchiveCoverageInput['jobs'];
}

export interface BorgArchiveCoverageRegression {
  readonly repository: string;
  readonly series: string;
  readonly archiveSelector: string;
  readonly interval: RequiredBorgArchiveSeries['interval'];
  readonly previousStatus: 'covered';
  readonly headStatus: 'insufficient' | 'absent';
  readonly previousSources: readonly BorgArchiveSource[];
  readonly headSources: readonly BorgArchiveSource[];
  readonly previousRetainedCount: number;
  readonly headRetainedCount?: number;
  readonly minimumRetainedCount: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgArchiveSelectorUncertainty {
  readonly repository: string;
  readonly series: string;
  readonly interval: RequiredBorgArchiveSeries['interval'];
  readonly requiredSelector: string;
  readonly previousSources: readonly BorgArchiveSource[];
  readonly headAssessments: readonly BorgArchiveCoverageAssessment[];
  readonly reason: 'selector-changed-or-unsupported';
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgArchiveRegressionsReport {
  readonly version: typeof BORG_ARCHIVE_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly previousCoverage: ReturnType<typeof reviewBorgArchiveCoverage>;
  readonly headCoverage: ReturnType<typeof reviewBorgArchiveCoverage>;
  readonly regressions: readonly BorgArchiveCoverageRegression[];
  readonly uncertainSelectors: readonly BorgArchiveSelectorUncertainty[];
  readonly diagnostics: readonly string[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const identity = (
  item: Pick<RequiredBorgArchiveSeries, 'repository' | 'series' | 'archiveSelector' | 'interval'>,
) => JSON.stringify([item.repository, item.series, item.archiveSelector, item.interval]);
const seriesIdentity = (
  item: Pick<RequiredBorgArchiveSeries, 'repository' | 'series' | 'interval'>,
) => JSON.stringify([item.repository, item.series, item.interval]);

/** Compare two normalized job inventories against one shared set of explicit requirements. */
export function compareBorgArchiveRegressions(input: {
  readonly requiredSeries: readonly RequiredBorgArchiveSeries[];
  readonly previous: BorgArchiveRegressionRevision;
  readonly head: BorgArchiveRegressionRevision;
}): BorgArchiveRegressionsReport {
  if (!input || !input.previous || !input.head || !Array.isArray(input.requiredSeries))
    throw new Error('invalid normalized input');

  const previousCoverage = reviewBorgArchiveCoverage({
    inventoryComplete: input.previous.inventoryComplete,
    requiredSeries: input.requiredSeries,
    jobs: input.previous.jobs,
  });
  const headCoverage = reviewBorgArchiveCoverage({
    inventoryComplete: input.head.inventoryComplete,
    requiredSeries: input.requiredSeries,
    jobs: input.head.jobs,
  });
  const previousByIdentity = new Map(
    previousCoverage.assessments.map((item) => [identity(item), item]),
  );
  const headByIdentity = new Map(headCoverage.assessments.map((item) => [identity(item), item]));
  const regressions: BorgArchiveCoverageRegression[] = [];
  const uncertainSelectors: BorgArchiveSelectorUncertainty[] = [];

  for (const requirement of input.requiredSeries) {
    const key = identity(requirement);
    const previous = previousByIdentity.get(key);
    const head = headByIdentity.get(key);
    if (previous?.status !== 'covered' || !head) continue;

    const candidates = headCoverage.assessments.filter(
      (assessment) =>
        seriesIdentity(assessment) === seriesIdentity(requirement) &&
        assessment.archiveSelector !== requirement.archiveSelector &&
        assessment.uncertaintyReasons.includes('unsupported-selector'),
    );
    if (candidates.length > 0) {
      uncertainSelectors.push({
        repository: requirement.repository,
        series: requirement.series,
        interval: requirement.interval,
        requiredSelector: requirement.archiveSelector,
        previousSources: previous.sources,
        headAssessments: candidates,
        reason: 'selector-changed-or-unsupported',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (head.status === 'insufficient' || head.status === 'absent') {
      regressions.push({
        repository: requirement.repository,
        series: requirement.series,
        archiveSelector: requirement.archiveSelector,
        interval: requirement.interval,
        previousStatus: 'covered',
        headStatus: head.status,
        previousSources: previous.sources,
        headSources: head.sources,
        previousRetainedCount: previous.declaredRetainedCount!,
        ...(head.declaredRetainedCount === undefined
          ? {}
          : { headRetainedCount: head.declaredRetainedCount }),
        minimumRetainedCount: requirement.minimumRetainedCount,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
  }

  regressions.sort((a, b) => compare(identity(a), identity(b)));
  uncertainSelectors.sort(
    (a, b) =>
      compare(seriesIdentity(a), seriesIdentity(b)) ||
      compare(a.requiredSelector, b.requiredSelector),
  );
  const diagnostics = input.head.inventoryComplete
    ? []
    : ['Head inventory is incomplete; absence and regression conclusions are suppressed.'];
  return {
    version: BORG_ARCHIVE_REGRESSIONS_VERSION,
    evidenceLevel: 'model_inferred',
    previousCoverage,
    headCoverage,
    regressions: input.head.inventoryComplete ? regressions : [],
    uncertainSelectors,
    diagnostics,
  };
}
