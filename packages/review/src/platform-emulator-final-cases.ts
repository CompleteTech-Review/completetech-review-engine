import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import {
  assessPlatformEmulatorCases,
  type PlatformEmulatorCasesAssessment,
} from './platform-emulator-cases.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const nonBlank = (max: number) =>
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

const targetSchema = z.strictObject({
  platform: nonBlank(100),
  version: nonBlank(100),
  deviceProfile: nonBlank(200),
});

const caseIdentitySchema = scopeSchema.extend({
  ...targetSchema.shape,
  suite: nonBlank(200),
  caseId: nonBlank(512),
});

const associationSchema = caseIdentitySchema.extend({
  findingId: nonBlank(512),
  verified: z.boolean(),
});

const finalAttemptSchema = caseIdentitySchema.extend({
  attemptId: nonBlank(200),
  verified: z.boolean(),
});

const candidateResultSchema = caseIdentitySchema.extend({
  attemptId: nonBlank(200),
  kind: z.enum(['test', 'build']),
  status: z.enum(['passed', 'failed', 'skipped', 'inconclusive']),
  verified: z.boolean(),
  evidenceRef: nonBlank(200),
});

const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id: nonBlank(512), headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  expectedTargets: z
    .array(targetSchema)
    .min(1)
    .max(100)
    .refine((targets) => new Set(targets.map(targetKey)).size === targets.length, {
      message: 'expectedTargets must be distinct',
    }),
  complete: z.boolean(),
  rosterComplete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  finalAttempts: z.array(finalAttemptSchema).max(1000),
  results: z.array(candidateResultSchema).max(1000),
});

type Target = z.infer<typeof targetSchema>;
type FinalAttempt = z.infer<typeof finalAttemptSchema>;
type CandidateResult = z.infer<typeof candidateResultSchema>;

export interface EmulatorAttemptCaseKey {
  platform: string;
  version: string;
  deviceProfile: string;
  suite: string;
  caseId: string;
}

export interface MissingSelectedAttempt extends EmulatorAttemptCaseKey {
  attemptId: string;
}

export interface ConflictingAttempt extends EmulatorAttemptCaseKey {
  attemptId: string;
  count: number;
  statuses: CandidateResult['status'][];
}

export interface PlatformEmulatorFinalCasesAssessment extends PlatformEmulatorCasesAssessment {
  rosterComplete: boolean;
  selectedAttemptCount: number;
  discardedAttemptCount: number;
  missingSelectedAttempts: MissingSelectedAttempt[];
  unverifiedSelectedAttempts: MissingSelectedAttempt[];
  conflictingRosterCases: EmulatorAttemptCaseKey[];
  conflictingDuplicateAttempts: ConflictingAttempt[];
}

function targetKey(target: Target): string {
  return JSON.stringify([target.platform, target.version, target.deviceProfile]);
}

function caseKey(item: EmulatorAttemptCaseKey): string {
  return JSON.stringify([item.platform, item.version, item.deviceProfile, item.suite, item.caseId]);
}

function attemptKey(item: EmulatorAttemptCaseKey, attemptId: string): string {
  return JSON.stringify([
    item.platform,
    item.version,
    item.deviceProfile,
    item.suite,
    item.caseId,
    attemptId,
  ]);
}

function caseIdentity(item: EmulatorAttemptCaseKey): EmulatorAttemptCaseKey {
  return {
    platform: item.platform,
    version: item.version,
    deviceProfile: item.deviceProfile,
    suite: item.suite,
    caseId: item.caseId,
  };
}

function candidateSignature(item: CandidateResult): string {
  return JSON.stringify([item.kind, item.status, item.verified, item.evidenceRef]);
}

function stripAttemptId(item: CandidateResult) {
  return {
    installationId: item.installationId,
    repositoryId: item.repositoryId,
    headSha: item.headSha,
    platform: item.platform,
    version: item.version,
    deviceProfile: item.deviceProfile,
    suite: item.suite,
    caseId: item.caseId,
    kind: item.kind,
    status: item.status,
    verified: item.verified,
    evidenceRef: item.evidenceRef,
  };
}

function assertScopeMatch(scope: z.infer<typeof scopeSchema>, item: z.infer<typeof scopeSchema>) {
  if (
    item.installationId !== scope.installationId ||
    item.repositoryId !== scope.repositoryId ||
    item.headSha !== scope.headSha
  ) {
    throw new Error('Platform emulator final cases scope mismatch');
  }
}

/**
 * Offline selection of final emulator test attempts at the exact target, suite,
 * and case level before delegating to `assessPlatformEmulatorCases`. Every
 * candidate's scope is checked before filtering, including discarded attempts.
 * This helper does not launch emulators, authenticate sources, or use the network.
 */
export function assessPlatformEmulatorFinalCases(
  input: unknown,
): PlatformEmulatorFinalCasesAssessment {
  const {
    scope,
    finding,
    expectedTargets,
    complete,
    rosterComplete,
    associations,
    finalAttempts,
    results,
  } = inputSchema.parse(input);

  if (finding.headSha !== scope.headSha) {
    throw new Error('Platform emulator final cases scope mismatch');
  }
  for (const association of associations) assertScopeMatch(scope, association);
  for (const entry of finalAttempts) assertScopeMatch(scope, entry);
  for (const candidate of results) assertScopeMatch(scope, candidate);

  const rosterByCase = new Map<string, FinalAttempt[]>();
  for (const entry of finalAttempts) {
    const key = caseKey(entry);
    const group = rosterByCase.get(key) ?? [];
    group.push(entry);
    rosterByCase.set(key, group);
  }

  const buildResults: ReturnType<typeof stripAttemptId>[] = [];
  const testCandidatesByAttempt = new Map<string, CandidateResult[]>();
  let totalTestCandidates = 0;

  for (const candidate of results) {
    if (candidate.kind === 'build') {
      buildResults.push(stripAttemptId(candidate));
      continue;
    }
    totalTestCandidates += 1;
    const key = attemptKey(candidate, candidate.attemptId);
    const group = testCandidatesByAttempt.get(key) ?? [];
    group.push(candidate);
    testCandidatesByAttempt.set(key, group);
  }

  const selectedResults: ReturnType<typeof stripAttemptId>[] = [];
  const missingSelectedAttempts: MissingSelectedAttempt[] = [];
  const unverifiedSelectedAttempts: MissingSelectedAttempt[] = [];
  const conflictingRosterCases: EmulatorAttemptCaseKey[] = [];
  const conflictingDuplicateAttempts: ConflictingAttempt[] = [];
  let selectedAttemptCount = 0;
  let consumedCandidateCount = 0;

  const sortedRosterKeys = [...rosterByCase.keys()].sort((a, b) => a.localeCompare(b));
  for (const key of sortedRosterKeys) {
    const entries = rosterByCase.get(key)!;
    const first = entries[0]!;
    const hasRosterConflict = entries.some(
      (entry) => entry.attemptId !== first.attemptId || entry.verified !== first.verified,
    );
    if (hasRosterConflict) {
      conflictingRosterCases.push(caseIdentity(first));
      continue;
    }
    if (!first.verified) {
      unverifiedSelectedAttempts.push({ ...caseIdentity(first), attemptId: first.attemptId });
      continue;
    }

    const candidates = testCandidatesByAttempt.get(attemptKey(first, first.attemptId)) ?? [];
    if (candidates.length === 0) {
      missingSelectedAttempts.push({ ...caseIdentity(first), attemptId: first.attemptId });
      continue;
    }

    const signatures = new Set(candidates.map(candidateSignature));
    if (signatures.size > 1) {
      conflictingDuplicateAttempts.push({
        ...caseIdentity(first),
        attemptId: first.attemptId,
        count: candidates.length,
        statuses: [...new Set(candidates.map((candidate) => candidate.status))].sort(),
      });
      continue;
    }

    const selected = candidates[0]!;
    consumedCandidateCount += candidates.length;
    selectedAttemptCount += 1;
    selectedResults.push(stripAttemptId(selected));
  }

  const effectiveComplete =
    complete &&
    rosterComplete &&
    missingSelectedAttempts.length === 0 &&
    unverifiedSelectedAttempts.length === 0 &&
    conflictingRosterCases.length === 0 &&
    conflictingDuplicateAttempts.length === 0;

  const assessment = assessPlatformEmulatorCases({
    scope,
    finding,
    expectedTargets,
    complete: effectiveComplete,
    associations,
    results: [...buildResults, ...selectedResults],
  });

  return {
    ...assessment,
    complete: effectiveComplete && assessment.complete,
    rosterComplete,
    selectedAttemptCount,
    discardedAttemptCount: totalTestCandidates - consumedCandidateCount,
    missingSelectedAttempts,
    unverifiedSelectedAttempts,
    conflictingRosterCases,
    conflictingDuplicateAttempts,
  };
}
