/** Offline comparison of pgBackRest retention assessments across two revisions. */
export const BACKUP_RETENTION_CHANGES_VERSION = '1.0.0';

import {
  reviewBackupRetention,
  type BackupRetentionReviewInput,
  type RetentionAssessment,
} from './backup-retention-review.js';

export interface BackupRetentionChangesInput {
  readonly before: BackupRetentionReviewInput;
  readonly after: BackupRetentionReviewInput;
}

export interface BackupRetentionAssessmentChange {
  readonly before: RetentionAssessment;
  readonly after: RetentionAssessment;
}

export interface BackupRetentionChangesReport {
  readonly checkerVersion: typeof BACKUP_RETENTION_CHANGES_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly newlyUnmet: readonly BackupRetentionAssessmentChange[];
  readonly persistentShortfalls: readonly BackupRetentionAssessmentChange[];
  readonly recoveredCoverage: readonly BackupRetentionAssessmentChange[];
  readonly newlyUnknown: readonly BackupRetentionAssessmentChange[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function scopeKey(item: { stanza: string; repository: string; kind: string }): string {
  return JSON.stringify([item.stanza, item.repository, item.kind]);
}

function requirementSignature(input: BackupRetentionReviewInput): string[] {
  return input.requirements
    .map((item) =>
      JSON.stringify([item.stanza, item.repository, item.kind, item.quantity, item.unit ?? null]),
    )
    .sort();
}

/** Compare assessments against the same explicit requirements on both revisions. */
export function compareBackupRetention(
  input: BackupRetentionChangesInput,
): BackupRetentionChangesReport {
  if (!input || typeof input !== 'object' || !input.before || !input.after) fail();
  const before = reviewBackupRetention(input.before);
  const after = reviewBackupRetention(input.after);
  const beforeRequirements = requirementSignature(input.before);
  const afterRequirements = requirementSignature(input.after);
  if (
    beforeRequirements.length !== afterRequirements.length ||
    beforeRequirements.some((item, index) => item !== afterRequirements[index])
  )
    fail();

  const beforeByScope = new Map(
    before.assessments.map((assessment) => [scopeKey(assessment), assessment]),
  );
  const afterByScope = new Map(
    after.assessments.map((assessment) => [scopeKey(assessment), assessment]),
  );
  const newlyUnmet: BackupRetentionAssessmentChange[] = [];
  const persistentShortfalls: BackupRetentionAssessmentChange[] = [];
  const recoveredCoverage: BackupRetentionAssessmentChange[] = [];
  const newlyUnknown: BackupRetentionAssessmentChange[] = [];

  for (const key of beforeRequirements.map((item) => {
    const [stanza, repository, kind] = JSON.parse(item) as [string, string, string];
    return scopeKey({ stanza, repository, kind });
  })) {
    const previous = beforeByScope.get(key);
    const current = afterByScope.get(key);
    if (!previous || !current) fail();
    const change = { before: previous, after: current };
    if (current.status === 'shortfall') {
      if (previous.status === 'shortfall') persistentShortfalls.push(change);
      else newlyUnmet.push(change);
    } else if (previous.status === 'shortfall' && current.status === 'sufficient') {
      recoveredCoverage.push(change);
    } else if (previous.status !== 'unknown' && current.status === 'unknown') {
      newlyUnknown.push(change);
    }
  }

  return {
    checkerVersion: BACKUP_RETENTION_CHANGES_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    newlyUnmet,
    persistentShortfalls,
    recoveredCoverage,
    newlyUnknown,
    limitations: [
      'Configuration review cannot establish that a backup succeeded or that a restore will succeed.',
      'Requirements are caller supplied; no retention objectives or product defaults are chosen.',
      'Both revisions are assessed independently and retain their original source locations.',
      'All outputs are model_inferred configuration observations only.',
    ],
  };
}
