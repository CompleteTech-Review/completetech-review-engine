import { z } from 'zod';
import { EvidenceLevelSchema } from '@ctr/core';
import { assessPlatformScoutEvidence } from './platform-scout-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const combinationSchema = z.strictObject({ browser: id(200), operatingSystem: id(200) });
const jobSchema = z.strictObject({ jobId: id(256), combination: combinationSchema });
const exclusionSchema = combinationSchema.extend({ reason: id(500) });
const observationSchema = z.strictObject({
  jobId: id(256),
  headSha: sha,
  conclusion: z.enum(['success', 'failure', 'skipped', 'cancelled']),
  evidenceRef: id(200),
  verified: z.boolean(),
});
const associationSchema = z.strictObject({
  jobId: id(256),
  combination: combinationSchema,
  findingId: id(512),
  verified: z.boolean(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id: id(512), headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  approved: z.array(combinationSchema).min(1).max(200),
  exclusions: z.array(exclusionSchema).max(200),
  complete: z.boolean(),
  expandedJobs: z.array(jobSchema).max(1000),
  observations: z.array(observationSchema).max(2000),
  associations: z.array(associationSchema).max(2000),
});
type Combination = z.infer<typeof combinationSchema>;
const combinationKey = ({ browser, operatingSystem }: Combination) =>
  JSON.stringify([browser, operatingSystem]);

export interface PlatformMatrixExclusionsAssessment {
  evidenceLevel: string;
  evidenceRefs: string[];
  card: string;
  summary: string;
  complete: boolean;
  approved: Combination[];
  excluded: Array<Combination & { reason: string }>;
  covered: Combination[];
  missing: Combination[];
  skipped: Combination[];
  cancelled: Combination[];
  ambiguous: Combination[];
  unexpectedJobs: string[];
  duplicateJobIds: string[];
}

/** Reconciles trusted terminal Actions observations with an explicitly approved browser/OS matrix. */
export function assessPlatformMatrixExclusions(input: unknown): PlatformMatrixExclusionsAssessment {
  const parsed = inputSchema.parse(input);
  const {
    scope,
    finding,
    approved,
    exclusions,
    complete,
    expandedJobs,
    observations,
    associations,
  } = parsed;
  if (finding.headSha !== scope.headSha)
    throw new Error('Platform matrix exclusion scope mismatch');
  const approvedByKey = new Map(approved.map((item) => [combinationKey(item), item]));
  if (approvedByKey.size !== approved.length)
    throw new Error('approved combinations must be distinct');
  const excludedByKey = new Map(exclusions.map((item) => [combinationKey(item), item]));
  if (excludedByKey.size !== exclusions.length)
    throw new Error('excluded combinations must be distinct');

  const jobsById = new Map<string, z.infer<typeof jobSchema>[]>();
  const unexpectedJobs = new Set<string>();
  for (const job of expandedJobs) {
    const key = combinationKey(job.combination);
    if (!approvedByKey.has(key)) unexpectedJobs.add(job.jobId);
    const list = jobsById.get(job.jobId) ?? [];
    list.push(job);
    jobsById.set(job.jobId, list);
  }
  const duplicateJobIds = [...jobsById]
    .filter(([, jobs]) => jobs.length > 1)
    .map(([jobId]) => jobId)
    .sort();
  const associationsByJob = new Map<string, Set<string>>();
  for (const association of associations) {
    const matches = jobsById.get(association.jobId) ?? [];
    if (
      matches.length !== 1 ||
      combinationKey(matches[0]!.combination) !== combinationKey(association.combination)
    )
      continue;
    if (!association.verified || !approvedByKey.has(combinationKey(association.combination)))
      continue;
    const ids = associationsByJob.get(association.jobId) ?? new Set<string>();
    ids.add(association.findingId);
    associationsByJob.set(association.jobId, ids);
  }

  const byCombination = new Map<
    string,
    Array<{ jobId: string; conclusion: string; evidenceRef: string; verified: boolean }>
  >();
  for (const observation of observations) {
    if (observation.headSha !== scope.headSha)
      throw new Error('Platform matrix exclusion scope mismatch');
    const jobs = jobsById.get(observation.jobId) ?? [];
    if (jobs.length !== 1 || !approvedByKey.has(combinationKey(jobs[0]!.combination))) {
      unexpectedJobs.add(observation.jobId);
      continue;
    }
    const key = combinationKey(jobs[0]!.combination);
    const list = byCombination.get(key) ?? [];
    list.push({ ...observation });
    byCombination.set(key, list);
  }

  const covered: Combination[] = [];
  const missing: Combination[] = [];
  const skipped: Combination[] = [];
  const cancelled: Combination[] = [];
  const ambiguous: Combination[] = [];
  const evidence: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    findingId: string;
    tool: 'actions-matrix-builds';
    tier: 1;
    outcome: 'reproduced' | 'passed' | 'inconclusive';
    source: 'test';
    evidenceLevel: 'test_reproduced';
    evidenceRef: string;
  }> = [];
  for (const [key, combination] of approvedByKey) {
    if (excludedByKey.has(key)) continue;
    const jobs = expandedJobs.filter((job) => combinationKey(job.combination) === key);
    const rows = byCombination.get(key) ?? [];
    if (jobs.length === 0) {
      missing.push(combination);
      continue;
    }
    if (jobs.length !== 1 || duplicateJobIds.includes(jobs[0]!.jobId)) {
      ambiguous.push(combination);
      continue;
    }
    const job = jobs[0]!;
    const relevant = rows.filter((row) => row.jobId === job.jobId && row.verified);
    if (relevant.length === 0) {
      missing.push(combination);
      continue;
    }
    const conclusions = new Set(relevant.map((row) => row.conclusion));
    if (conclusions.size > 1) {
      ambiguous.push(combination);
      continue;
    }
    const conclusion = relevant[0]!.conclusion;
    if (conclusion === 'skipped') {
      skipped.push(combination);
      continue;
    }
    if (conclusion === 'cancelled') {
      cancelled.push(combination);
      continue;
    }
    covered.push(combination);
    const findingIds = associationsByJob.get(job.jobId);
    if (!findingIds) continue;
    const outcome = conclusion === 'failure' ? 'reproduced' : 'passed';
    for (const findingId of findingIds)
      for (const row of relevant)
        evidence.push({
          installationId: scope.installationId,
          repositoryId: scope.repositoryId,
          headSha: scope.headSha,
          findingId,
          tool: 'actions-matrix-builds',
          tier: 1,
          outcome,
          source: 'test',
          evidenceLevel: 'test_reproduced',
          evidenceRef: row.evidenceRef,
        });
  }
  const effectiveComplete =
    complete &&
    [...excludedByKey.keys()].every((key) => !approvedByKey.has(key)) &&
    missing.length === 0 &&
    skipped.length === 0 &&
    cancelled.length === 0 &&
    ambiguous.length === 0;
  const assessment = assessPlatformScoutEvidence({
    scope,
    finding,
    complete: effectiveComplete,
    evidence,
  });
  return {
    ...assessment,
    complete: effectiveComplete,
    approved: [...approvedByKey.values()].sort((a, b) =>
      combinationKey(a).localeCompare(combinationKey(b)),
    ),
    excluded: [...excludedByKey.values()].sort((a, b) =>
      combinationKey(a).localeCompare(combinationKey(b)),
    ),
    covered,
    missing,
    skipped,
    cancelled,
    ambiguous,
    unexpectedJobs: [...unexpectedJobs].sort(),
    duplicateJobIds,
  };
}
