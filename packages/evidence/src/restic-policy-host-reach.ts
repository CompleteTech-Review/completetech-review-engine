import {
  RESTIC_FILTER_GROUP_ALIGNMENT_VERSION,
  reviewResticFilterGroupAlignment,
  type ResticFilterGroupPolicy,
  type ResticSnapshotFilters,
} from './restic-filter-group-alignment.js';

/**
 * Offline comparison of backup job source-path reach against explicit retention policy
 * host filters. Does not run restic, inspect repositories, predict deletion, or change settings.
 */
export const RESTIC_POLICY_HOST_REACH_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const TEXT_LIMIT = 256;

export interface ResticConfigSource {
  readonly file: string;
  readonly line: number;
}

export interface ResticBackupJob {
  readonly repository: string;
  /** Caller-supplied stable job identifier; never derived from host or path. */
  readonly jobId: string;
  /** Recorded snapshot host, or null when host metadata is unknown. */
  readonly recordedHost: string | null;
  /** Caller-reported ability of the job to still select its source paths. */
  readonly sourceSelectable: boolean;
  readonly path: string;
  readonly tags: readonly string[];
  readonly source: ResticConfigSource;
}

export type ResticHostReachPolicy = ResticFilterGroupPolicy;

export interface ResticPolicyHostInventory {
  readonly policyInventoryComplete: boolean;
  readonly backupJobs: readonly ResticBackupJob[];
  readonly policies: readonly ResticHostReachPolicy[];
}

export interface ResticPolicyHostReachInput {
  readonly base: ResticPolicyHostInventory;
  readonly head: ResticPolicyHostInventory;
}

export interface ResticPolicyRef {
  readonly repository: string;
  readonly policyId: string;
  readonly revision: string;
  readonly groupId: string;
}

export type ResticJobHostReachStatus =
  | 'covered'
  | 'host-excluded'
  | 'non-host-excluded'
  | 'no-matching-policy'
  | 'source-not-selectable'
  | 'unknown-host'
  | 'incomplete-policy-inventory'
  | 'unresolved-filter';

export type ResticHostReachUncertaintyReason =
  'unknown-host-metadata' | 'incomplete-policy-inventory' | 'unresolved-filter';

export type ResticPolicyHostReachDriftKind =
  | 'lost-host-coverage'
  | 'unknown-host-metadata'
  | 'incomplete-policy-inventory'
  | 'unresolved-filter';

export interface ResticPolicyHostReachAssessment {
  readonly repository: string;
  readonly jobId: string;
  readonly path: string;
  readonly baseRecordedHost: string | null;
  readonly headRecordedHost: string | null;
  readonly hostChanged: boolean;
  readonly baseStatus: ResticJobHostReachStatus | null;
  readonly headStatus: ResticJobHostReachStatus;
  readonly baseCoveringPolicies: readonly ResticPolicyRef[];
  readonly headCoveringPolicies: readonly ResticPolicyRef[];
  readonly headHostExcludingPolicies: readonly ResticPolicyRef[];
  readonly headUnresolvedPolicies: readonly ResticPolicyRef[];
  readonly uncertaintyReasons: readonly ResticHostReachUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticPolicyHostReachFinding {
  readonly kind: ResticPolicyHostReachDriftKind;
  readonly repository: string;
  readonly jobId: string;
  readonly path: string;
  readonly baseRecordedHost: string | null;
  readonly headRecordedHost: string | null;
  readonly hostChanged: boolean;
  readonly headHostExcludingPolicies: readonly ResticPolicyRef[];
  readonly headUnresolvedPolicies: readonly ResticPolicyRef[];
  readonly uncertaintyReasons: readonly ResticHostReachUncertaintyReason[];
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticPolicyHostReachReport {
  readonly checkerVersion: typeof RESTIC_POLICY_HOST_REACH_VERSION;
  readonly alignmentCheckerVersion: typeof RESTIC_FILTER_GROUP_ALIGNMENT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly ResticPolicyHostReachAssessment[];
  readonly findings: readonly ResticPolicyHostReachFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'Inputs are bounded caller-normalized backup job and retention policy inventories; this helper does not invoke restic, inspect real repositories, or change retention settings.',
  'Coverage reconciliation evaluates explicit host, path, and tag clauses via reviewResticFilterGroupAlignment; unknown filter semantics, incomplete policy inventories, and unknown host metadata remain uncertain.',
  'Repository identity, stable job ID, recorded snapshot host, source selectability, and policy metadata are trusted caller inputs; source provenance is not authenticated.',
  'Findings report model_inferred configuration drift only and do not predict snapshot deletion, retention execution, or successful recovery.',
]);

interface JobInventoryEvaluation {
  readonly status: ResticJobHostReachStatus;
  readonly coveringPolicies: readonly ResticPolicyRef[];
  readonly hostExcludingPolicies: readonly ResticPolicyRef[];
  readonly unresolvedPolicies: readonly ResticPolicyRef[];
  readonly uncertaintyReasons: readonly ResticHostReachUncertaintyReason[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePolicyRef(a: ResticPolicyRef, b: ResticPolicyRef): number {
  return (
    compareText(a.repository, b.repository) ||
    compareText(a.policyId, b.policyId) ||
    compareText(a.revision, b.revision) ||
    compareText(a.groupId, b.groupId)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) if (!(index in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= TEXT_LIMIT;
}

function isSource(value: unknown): value is ResticConfigSource {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function jobKey(repository: string, jobId: string): string {
  return JSON.stringify([repository, jobId]);
}

function policyKey(policy: ResticHostReachPolicy): string {
  return JSON.stringify([policy.repository, policy.policyId, policy.revision]);
}

function policyRef(policy: ResticHostReachPolicy): ResticPolicyRef {
  return {
    repository: policy.repository,
    policyId: policy.policyId,
    revision: policy.revision,
    groupId: policy.groupId,
  };
}

function withoutHostFilter(filters: ResticSnapshotFilters): ResticSnapshotFilters {
  return {
    ...(filters.path !== undefined ? { path: filters.path } : {}),
    ...(filters.tags !== undefined ? { tags: filters.tags } : {}),
  };
}

function normalizeInventory(value: unknown): ResticPolicyHostInventory {
  if (
    !isRecord(value) ||
    typeof value.policyInventoryComplete !== 'boolean' ||
    !isDenseArray(value.backupJobs) ||
    !isDenseArray(value.policies) ||
    value.backupJobs.length > ITEM_LIMIT ||
    value.policies.length > ITEM_LIMIT
  ) {
    fail();
  }

  const backupJobs: ResticBackupJob[] = [];
  const seenJobs = new Set<string>();
  for (const item of value.backupJobs) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.jobId) ||
      (item.recordedHost !== null && !isText(item.recordedHost)) ||
      typeof item.sourceSelectable !== 'boolean' ||
      !isText(item.path) ||
      !isDenseArray(item.tags) ||
      item.tags.length > ITEM_LIMIT ||
      item.tags.some((tag) => !isText(tag)) ||
      !isSource(item.source)
    ) {
      fail();
    }
    const key = jobKey(item.repository, item.jobId);
    if (seenJobs.has(key)) fail();
    seenJobs.add(key);
    backupJobs.push({
      repository: item.repository,
      jobId: item.jobId,
      recordedHost: item.recordedHost,
      sourceSelectable: item.sourceSelectable,
      path: item.path,
      tags: [...new Set(item.tags as string[])].sort(compareText),
      source: { file: item.source.file, line: item.source.line },
    });
  }

  const seenPolicies = new Set<string>();
  const policies: ResticHostReachPolicy[] = [];
  for (const item of value.policies) {
    // Delegate policy shape and filter validation to reviewResticFilterGroupAlignment.
    const report = reviewResticFilterGroupAlignment({
      inventoryComplete: true,
      membershipResolved: true,
      policies: [item as ResticHostReachPolicy],
      members: [],
    });
    const normalized = item as ResticHostReachPolicy;
    const key = policyKey(normalized);
    if (seenPolicies.has(key) || report.assessments.length !== 1) fail();
    seenPolicies.add(key);
    policies.push(normalized);
  }

  return {
    policyInventoryComplete: value.policyInventoryComplete,
    backupJobs,
    policies,
  };
}

function evaluateInventory(
  inventory: ResticPolicyHostInventory,
): Map<string, JobInventoryEvaluation> {
  const jobsByRepo = new Map<string, ResticBackupJob[]>();
  for (const job of inventory.backupJobs) {
    if (!job.sourceSelectable || job.recordedHost === null) continue;
    const list = jobsByRepo.get(job.repository) ?? [];
    list.push(job);
    jobsByRepo.set(job.repository, list);
  }

  const policyCountByRepo = new Map<string, number>();
  const coveringByJob = new Map<string, ResticPolicyRef[]>();
  const hostExcludedByJob = new Map<string, ResticPolicyRef[]>();
  const unresolvedByJob = new Map<string, ResticPolicyRef[]>();

  for (const policy of inventory.policies) {
    policyCountByRepo.set(policy.repository, (policyCountByRepo.get(policy.repository) ?? 0) + 1);
    const repoJobs = jobsByRepo.get(policy.repository);
    if (!repoJobs || repoJobs.length === 0) continue;

    const members = repoJobs.map((job) => ({
      repository: policy.repository,
      policyId: policy.policyId,
      revision: policy.revision,
      groupId: policy.groupId,
      snapshotId: job.jobId,
      host: job.recordedHost as string,
      path: job.path,
      tags: job.tags,
    }));

    const fullReport = reviewResticFilterGroupAlignment({
      inventoryComplete: inventory.policyInventoryComplete,
      membershipResolved: true,
      policies: [policy],
      members,
    });
    const fullAssessment = fullReport.assessments[0];
    if (!fullAssessment) fail();

    const ref = policyRef(policy);
    const hasUnknown = fullAssessment.uncertaintyReasons.includes('unknown-filter-semantics');
    if (hasUnknown) {
      for (const job of repoJobs) {
        const key = jobKey(job.repository, job.jobId);
        const list = unresolvedByJob.get(key) ?? [];
        list.push(ref);
        unresolvedByJob.set(key, list);
      }
      continue;
    }

    const eligible = new Set(fullAssessment.eligibleSnapshotIds ?? []);
    for (const job of repoJobs) {
      if (!eligible.has(job.jobId)) continue;
      const key = jobKey(job.repository, job.jobId);
      const list = coveringByJob.get(key) ?? [];
      list.push(ref);
      coveringByJob.set(key, list);
    }

    if (policy.filters.host !== undefined) {
      const noHostPolicy: ResticHostReachPolicy = {
        ...policy,
        filters: withoutHostFilter(policy.filters),
      };
      const noHostReport = reviewResticFilterGroupAlignment({
        inventoryComplete: inventory.policyInventoryComplete,
        membershipResolved: true,
        policies: [noHostPolicy],
        members,
      });
      const noHostEligible = new Set(noHostReport.assessments[0]?.eligibleSnapshotIds ?? []);
      for (const job of repoJobs) {
        if (!eligible.has(job.jobId) && noHostEligible.has(job.jobId)) {
          const key = jobKey(job.repository, job.jobId);
          const list = hostExcludedByJob.get(key) ?? [];
          list.push(ref);
          hostExcludedByJob.set(key, list);
        }
      }
    }
  }

  const evaluations = new Map<string, JobInventoryEvaluation>();
  for (const job of inventory.backupJobs) {
    const key = jobKey(job.repository, job.jobId);
    const coveringPolicies = (coveringByJob.get(key) ?? []).sort(comparePolicyRef);
    const hostExcludingPolicies = (hostExcludedByJob.get(key) ?? []).sort(comparePolicyRef);
    const unresolvedPolicies = (unresolvedByJob.get(key) ?? []).sort(comparePolicyRef);
    const uncertaintyReasons: ResticHostReachUncertaintyReason[] = [];
    const repoPolicyCount = policyCountByRepo.get(job.repository) ?? 0;

    let status: ResticJobHostReachStatus;
    if (!job.sourceSelectable) {
      status = 'source-not-selectable';
    } else if (job.recordedHost === null) {
      status = 'unknown-host';
      uncertaintyReasons.push('unknown-host-metadata');
      if (!inventory.policyInventoryComplete) {
        uncertaintyReasons.push('incomplete-policy-inventory');
      }
    } else if (coveringPolicies.length > 0) {
      status = 'covered';
    } else if (unresolvedPolicies.length > 0) {
      status = 'unresolved-filter';
      uncertaintyReasons.push('unresolved-filter');
      if (!inventory.policyInventoryComplete) {
        uncertaintyReasons.push('incomplete-policy-inventory');
      }
    } else if (!inventory.policyInventoryComplete) {
      status = 'incomplete-policy-inventory';
      uncertaintyReasons.push('incomplete-policy-inventory');
    } else if (repoPolicyCount === 0) {
      status = 'no-matching-policy';
    } else if (hostExcludingPolicies.length > 0) {
      status = 'host-excluded';
    } else {
      status = 'non-host-excluded';
    }

    evaluations.set(key, {
      status,
      coveringPolicies,
      hostExcludingPolicies,
      unresolvedPolicies,
      uncertaintyReasons: uncertaintyReasons.sort(compareText),
    });
  }

  return evaluations;
}

function findingSummary(
  kind: ResticPolicyHostReachDriftKind,
  assessment: ResticPolicyHostReachAssessment,
): string {
  if (kind === 'lost-host-coverage') {
    const policies = assessment.headHostExcludingPolicies
      .map((policy) => `${policy.policyId}@${policy.revision}`)
      .join(', ');
    return `Backup job ${assessment.jobId} in repository ${assessment.repository} can still select ${assessment.path} but lost coverage under explicit host filter(s) (${policies}) for host ${assessment.headRecordedHost}.`;
  }
  if (kind === 'unknown-host-metadata') {
    return `Backup job ${assessment.jobId} in repository ${assessment.repository} can still select ${assessment.path}, but its recorded host metadata is unknown so host-filter coverage cannot be determined.`;
  }
  if (kind === 'incomplete-policy-inventory') {
    return `Backup job ${assessment.jobId} in repository ${assessment.repository} can still select ${assessment.path}, but the head policy inventory is incomplete so loss of host-filter coverage cannot be determined.`;
  }
  return `Backup job ${assessment.jobId} in repository ${assessment.repository} can still select ${assessment.path}, but one or more policies have unresolved filter semantics so coverage cannot be determined.`;
}

/**
 * Compares base and head backup/policy inventories by repository and stable job ID,
 * reporting jobs that can still select source paths but lost coverage under an explicit host filter.
 */
export function reviewResticPolicyHostReach(
  input: ResticPolicyHostReachInput,
): ResticPolicyHostReachReport {
  if (!isRecord(input)) fail();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  const baseEval = evaluateInventory(base);
  const headEval = evaluateInventory(head);
  const baseJobsByKey = new Map(
    base.backupJobs.map((job) => [jobKey(job.repository, job.jobId), job]),
  );

  const assessments: ResticPolicyHostReachAssessment[] = head.backupJobs
    .map((job): ResticPolicyHostReachAssessment => {
      const key = jobKey(job.repository, job.jobId);
      const baseJob = baseJobsByKey.get(key) ?? null;
      const baseResult = baseEval.get(key) ?? null;
      const headResult = headEval.get(key) as JobInventoryEvaluation;
      return {
        repository: job.repository,
        jobId: job.jobId,
        path: job.path,
        baseRecordedHost: baseJob?.recordedHost ?? null,
        headRecordedHost: job.recordedHost,
        hostChanged: baseJob !== null && baseJob.recordedHost !== job.recordedHost,
        baseStatus: baseResult?.status ?? null,
        headStatus: headResult.status,
        baseCoveringPolicies: baseResult?.coveringPolicies ?? [],
        headCoveringPolicies: headResult.coveringPolicies,
        headHostExcludingPolicies: headResult.hostExcludingPolicies,
        headUnresolvedPolicies: headResult.unresolvedPolicies,
        uncertaintyReasons: headResult.uncertaintyReasons,
        evidenceLevel: 'model_inferred',
      };
    })
    .sort((a, b) => compareText(a.repository, b.repository) || compareText(a.jobId, b.jobId));

  const findings: ResticPolicyHostReachFinding[] = [];
  for (const assessment of assessments) {
    if (assessment.baseStatus !== 'covered') continue;
    let kind: ResticPolicyHostReachDriftKind | null = null;
    if (assessment.headStatus === 'host-excluded') kind = 'lost-host-coverage';
    else if (assessment.headStatus === 'unknown-host') kind = 'unknown-host-metadata';
    else if (assessment.headStatus === 'incomplete-policy-inventory') {
      kind = 'incomplete-policy-inventory';
    } else if (assessment.headStatus === 'unresolved-filter') kind = 'unresolved-filter';
    if (kind === null) continue;
    findings.push({
      kind,
      repository: assessment.repository,
      jobId: assessment.jobId,
      path: assessment.path,
      baseRecordedHost: assessment.baseRecordedHost,
      headRecordedHost: assessment.headRecordedHost,
      hostChanged: assessment.hostChanged,
      headHostExcludingPolicies: assessment.headHostExcludingPolicies,
      headUnresolvedPolicies: assessment.headUnresolvedPolicies,
      uncertaintyReasons: assessment.uncertaintyReasons,
      summary: findingSummary(kind, assessment),
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    checkerVersion: RESTIC_POLICY_HOST_REACH_VERSION,
    alignmentCheckerVersion: RESTIC_FILTER_GROUP_ALIGNMENT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    findings,
    limitations: LIMITATIONS,
  };
}
