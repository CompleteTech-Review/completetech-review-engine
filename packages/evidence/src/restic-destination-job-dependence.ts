/** Offline identification of declared restic jobs that uniquely support a required destination. */
import {
  reviewBackupDestinationCoverage,
  type BackupDestinationCoverageInput,
} from './backup-destination-coverage.js';

export const RESTIC_DESTINATION_JOB_DEPENDENCE_VERSION = '1.0.0';

export type ResticDestinationJobDependenceClassification =
  'proven-unique-witness' | 'single-confirmed-with-unresolved-alternatives';

export type ResticDestinationJobDependenceUncertainty =
  | 'incomplete-inventory'
  | 'unknown-alternative-job'
  | 'unresolved-alternative-pattern'
  | 'conflicting-job-identity'
  | 'missing-destination-metadata';

export interface ResticDestinationJobDependence {
  readonly hostId: string;
  readonly path: string;
  readonly repositoryId: string;
  readonly jobId: string;
  readonly classification: ResticDestinationJobDependenceClassification;
  readonly uncertaintyReasons: readonly ResticDestinationJobDependenceUncertainty[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticDestinationJobDependenceReport {
  readonly checkerVersion: typeof RESTIC_DESTINATION_JOB_DEPENDENCE_VERSION;
  readonly destinationCoverageCheckerVersion: string;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly dependences: readonly ResticDestinationJobDependence[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This report identifies declared configuration witnesses only and cannot demonstrate backup execution, snapshot integrity, recoverability, or restore success.',
  'Required source paths and opaque repository identities are caller supplied; no replication count or redundancy policy is inferred.',
  'A unique witness is proven only when inventory and alternative-job evidence are resolved.',
  'All outputs are model_inferred configuration observations only.',
]);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Lists source/destination pairs with one confirmed covering job, grouped by that job. */
export function reviewResticDestinationJobDependence(
  input: BackupDestinationCoverageInput,
): ResticDestinationJobDependenceReport {
  const coverage = reviewBackupDestinationCoverage(input);
  const dependence: ResticDestinationJobDependence[] = [];

  // One inventory pass records destination attribution and identity collisions.
  const identityObservations = new Map<string, (typeof input.jobs)[number][]>();
  const missingMetadataBySource = new Set<string>();
  const alternativesBySourceDestination = new Map<
    string,
    Set<ResticDestinationJobDependenceUncertainty>
  >();
  for (const job of input.jobs) {
    const identity = `${job.repositoryId ?? ''}\0${job.hostId}\0${job.jobId}`;
    const observations = identityObservations.get(identity) ?? [];
    observations.push(job);
    identityObservations.set(identity, observations);
    if (job.repositoryId === undefined) {
      for (const source of input.requiredSources) {
        if (
          job.hostId === source.hostId &&
          job.includes.some((path) => source.path === path || source.path.startsWith(`${path}/`))
        ) {
          missingMetadataBySource.add(`${source.hostId}\0${source.path}`);
        }
      }
    }
    for (const source of input.requiredSources) {
      if (
        job.hostId !== source.hostId ||
        !job.includes.some((path) => source.path === path || source.path.startsWith(`${path}/`))
      )
        continue;
      const key = `${source.hostId}\0${source.path}\0${job.repositoryId ?? ''}`;
      const reasons =
        alternativesBySourceDestination.get(key) ??
        new Set<ResticDestinationJobDependenceUncertainty>();
      const fullyExcluded = job.excludes.some(
        (exclude) =>
          exclude.kind === 'literal' &&
          (source.path === exclude.path || source.path.startsWith(`${exclude.path}/`)),
      );
      if (job.status === 'unknown' && !fullyExcluded) reasons.add('unknown-alternative-job');
      if (
        job.status === 'enabled' &&
        !fullyExcluded &&
        job.excludes.some((exclude) => exclude.kind === 'unresolved')
      ) {
        reasons.add('unresolved-alternative-pattern');
      }
      alternativesBySourceDestination.set(key, reasons);
    }
  }
  const conflictingIdentities = new Set<string>();
  for (const [identity, observations] of identityObservations) {
    if (observations.length < 2) continue;
    const signature = (job: (typeof observations)[number]) =>
      JSON.stringify([
        job.status,
        [...new Set(job.includes)].sort(),
        [
          ...new Set(
            job.excludes
              .filter((exclude) => exclude.kind === 'literal')
              .map((exclude) => exclude.path),
          ),
        ].sort(),
        job.excludes.some((exclude) => exclude.kind === 'unresolved'),
      ]);
    if (observations.some((job) => signature(job) !== signature(observations[0]!))) {
      conflictingIdentities.add(identity);
    }
  }
  const conflictsBySourceDestination = new Set<string>();
  for (const identity of conflictingIdentities) {
    for (const job of identityObservations.get(identity) ?? []) {
      if (job.repositoryId === undefined) continue;
      for (const source of input.requiredSources) {
        if (
          job.hostId === source.hostId &&
          job.includes.some((path) => source.path === path || source.path.startsWith(`${path}/`))
        ) {
          conflictsBySourceDestination.add(`${source.hostId}\0${source.path}\0${job.repositoryId}`);
        }
      }
    }
  }

  for (const source of coverage.sources) {
    for (const destination of source.destinations) {
      if (destination.coveringJobs.length !== 1) continue;
      const witness = destination.coveringJobs[0]!;
      const reasons = new Set<ResticDestinationJobDependenceUncertainty>();
      if (!input.inventoryComplete) reasons.add('incomplete-inventory');
      for (const reason of alternativesBySourceDestination.get(
        `${source.hostId}\0${source.path}\0${destination.repositoryId}`,
      ) ?? [])
        reasons.add(reason);
      if (
        conflictsBySourceDestination.has(
          `${source.hostId}\0${source.path}\0${destination.repositoryId}`,
        )
      ) {
        reasons.add('conflicting-job-identity');
      }
      if (missingMetadataBySource.has(`${source.hostId}\0${source.path}`)) {
        reasons.add('missing-destination-metadata');
      }
      const uncertaintyReasons = [...reasons].sort(compareText);
      dependence.push({
        hostId: source.hostId,
        path: source.path,
        repositoryId: destination.repositoryId,
        jobId: witness.jobId,
        classification:
          uncertaintyReasons.length === 0
            ? 'proven-unique-witness'
            : 'single-confirmed-with-unresolved-alternatives',
        uncertaintyReasons,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  dependence.sort(
    (a, b) =>
      compareText(a.hostId, b.hostId) ||
      compareText(a.jobId, b.jobId) ||
      compareText(a.path, b.path) ||
      compareText(a.repositoryId, b.repositoryId),
  );
  return {
    checkerVersion: RESTIC_DESTINATION_JOB_DEPENDENCE_VERSION,
    destinationCoverageCheckerVersion: coverage.checkerVersion,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    dependences: dependence,
    limitations: [...LIMITATIONS],
  };
}
