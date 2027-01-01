/** Compares caller supplied pgBackRest inventory metadata; no repository is contacted. */
export const BACKUP_RESTORE_CHAIN_CONTINUITY_VERSION = '1.0.0';

const INVENTORY_LIMIT = 20_000;
const IDENTITY_PART = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export interface PgBackRestBackupIdentity {
  readonly repository: string;
  readonly stanza: string;
  readonly label: string;
}

export interface PgBackRestBackupRecord extends PgBackRestBackupIdentity {
  readonly kind: 'full' | 'differential' | 'incremental';
  readonly prerequisites: readonly PgBackRestBackupIdentity[];
  readonly retained?: boolean;
}

export interface PgBackRestBackupInventory {
  readonly backups: readonly PgBackRestBackupRecord[];
  readonly complete: boolean;
}

export interface BackupRestoreChainFinding {
  readonly code: 'missing-prerequisite' | 'retained-backup-removed';
  readonly retained: string;
  readonly missing: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupRestoreChainDiagnostic {
  readonly code:
    | 'incomplete-inventory'
    | 'missing-ancestor'
    | 'ancestor-unresolved'
    | 'cycle'
    | 'conflicting-identity'
    | 'invalid-prerequisite-kind'
    | 'invalid-prerequisite-count'
    | 'invalid-full-prerequisite';
  readonly backup?: string;
  readonly ancestor?: string;
  readonly side?: 'base' | 'proposed';
  readonly evidenceLevel: 'model_inferred';
}

interface NormalizedBackup {
  readonly key: string;
  readonly display: string;
  readonly kind: PgBackRestBackupRecord['kind'];
  readonly prerequisites: readonly string[];
  readonly retained: boolean;
}

const invalid = (reason: string): Error =>
  new Error(`invalid backup restore chain input: ${reason}`);

function displayKey(key: string): string {
  return (JSON.parse(key) as string[]).join('/');
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identity(value: unknown): { key: string; display: string } {
  if (!plain(value)) throw invalid('expected backup identity object');
  const parts = [value['repository'], value['stanza'], value['label']];
  if (parts.some((part) => typeof part !== 'string' || !IDENTITY_PART.test(part))) {
    throw invalid('invalid backup identity');
  }
  const [repository, stanza, label] = parts as [string, string, string];
  const normalized = [repository.toLowerCase(), stanza.toLowerCase(), label];
  return { key: JSON.stringify(normalized), display: normalized.join('/') };
}

function index(value: unknown): {
  complete: boolean;
  backups: Map<string, NormalizedBackup>;
  conflicts: Set<string>;
} {
  if (!plain(value) || !Array.isArray(value['backups']) || typeof value['complete'] !== 'boolean') {
    throw invalid('expected backups and complete');
  }
  const records = value['backups'];
  if (records.length > INVENTORY_LIMIT) throw invalid('inventory limit exceeded');
  const backups = new Map<string, NormalizedBackup>();
  const conflicts = new Set<string>();
  for (const record of records) {
    if (!plain(record)) throw invalid('invalid backup record');
    const id = identity(record);
    const kind = record['kind'];
    if (kind !== 'full' && kind !== 'differential' && kind !== 'incremental') {
      throw invalid('invalid backup kind');
    }
    if (!Array.isArray(record['prerequisites'])) throw invalid('expected prerequisites');
    if (record['retained'] !== undefined && typeof record['retained'] !== 'boolean') {
      throw invalid('invalid retained marker');
    }
    const prerequisites = record['prerequisites'].map((item) => identity(item).key).sort();
    const normalized: NormalizedBackup = {
      key: id.key,
      display: id.display,
      kind,
      prerequisites,
      retained: record['retained'] === true,
    };
    const previous = backups.get(id.key);
    if (
      previous &&
      (previous.kind !== kind ||
        JSON.stringify(previous.prerequisites) !== JSON.stringify(prerequisites) ||
        previous.retained !== normalized.retained)
    ) {
      conflicts.add(id.key);
    }
    backups.set(id.key, normalized);
  }
  return { complete: value['complete'], backups, conflicts };
}

/** Checks retained recovery points in the baseline against a proposed inventory. */
export function compareBackupRestoreChainContinuity(input: {
  readonly base: PgBackRestBackupInventory;
  readonly proposed: PgBackRestBackupInventory;
}): {
  readonly validatorVersion: typeof BACKUP_RESTORE_CHAIN_CONTINUITY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly BackupRestoreChainFinding[];
  readonly diagnostics: readonly BackupRestoreChainDiagnostic[];
} {
  if (!plain(input)) throw invalid('expected comparison input');
  const base = index(input.base);
  const proposed = index(input.proposed);
  const findings: BackupRestoreChainFinding[] = [];
  const diagnostics: BackupRestoreChainDiagnostic[] = [];
  if (!base.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'base',
      evidenceLevel: 'model_inferred',
    });
  if (!proposed.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'proposed',
      evidenceLevel: 'model_inferred',
    });
  for (const key of base.conflicts)
    diagnostics.push({
      code: 'conflicting-identity',
      backup: base.backups.get(key)!.display,
      side: 'base',
      evidenceLevel: 'model_inferred',
    });
  for (const key of proposed.conflicts)
    diagnostics.push({
      code: 'conflicting-identity',
      backup: proposed.backups.get(key)!.display,
      side: 'proposed',
      evidenceLevel: 'model_inferred',
    });

  const retained = [...base.backups.values()]
    .filter((backup) => backup.retained)
    .sort((a, b) => a.display.localeCompare(b.display));
  const state = new Map<string, 'done' | 'broken' | 'unknown'>();
  const reportedMissing = new Set<string>();
  const reportedCycles = new Set<string>();
  const reportedKinds = new Set<string>();
  const missingByBackup = new Map<string, Set<string>>();
  const walk = (
    backup: NormalizedBackup,
    root: NormalizedBackup,
    path: Set<string>,
  ): 'done' | 'broken' | 'unknown' => {
    if (path.has(backup.key)) {
      if (!reportedCycles.has(backup.key)) {
        diagnostics.push({
          code: 'cycle',
          backup: root.display,
          ancestor: backup.display,
          side: 'proposed',
          evidenceLevel: 'model_inferred',
        });
        reportedCycles.add(backup.key);
      }
      return 'broken';
    }
    const cached = state.get(backup.key);
    if (cached) {
      for (const missingKey of missingByBackup.get(backup.key) ?? [])
        findings.push({
          code: 'missing-prerequisite',
          retained: root.display,
          missing: displayKey(missingKey),
          evidenceLevel: 'model_inferred',
        });
      return cached;
    }
    path.add(backup.key);
    let outcome: 'done' | 'broken' | 'unknown' = 'done';
    if (backup.kind === 'full' && backup.prerequisites.length > 0) {
      diagnostics.push({
        code: 'invalid-full-prerequisite',
        backup: backup.display,
        side: 'proposed',
        evidenceLevel: 'model_inferred',
      });
      outcome = 'broken';
    }
    if (
      (backup.kind === 'differential' || backup.kind === 'incremental') &&
      backup.prerequisites.length !== 1
    ) {
      diagnostics.push({
        code: 'invalid-prerequisite-count',
        backup: backup.display,
        side: 'proposed',
        evidenceLevel: 'model_inferred',
      });
      outcome = 'broken';
    }
    const missingHere = new Set<string>();
    for (const prerequisiteKey of backup.prerequisites) {
      const prerequisite = proposed.backups.get(prerequisiteKey);
      if (!prerequisite) {
        const signature = `${root.key}:${prerequisiteKey}`;
        if (!reportedMissing.has(signature)) {
          diagnostics.push({
            code: proposed.complete ? 'missing-ancestor' : 'ancestor-unresolved',
            backup: root.display,
            ancestor: displayKey(prerequisiteKey),
            side: 'proposed',
            evidenceLevel: 'model_inferred',
          });
          reportedMissing.add(signature);
        }
        if (proposed.complete) {
          findings.push({
            code: 'missing-prerequisite',
            retained: root.display,
            missing: displayKey(prerequisiteKey),
            evidenceLevel: 'model_inferred',
          });
          missingHere.add(prerequisiteKey);
          outcome = 'broken';
        } else if (outcome !== 'broken') outcome = 'unknown';
        continue;
      }
      const kindValid =
        backup.kind === 'differential'
          ? prerequisite.kind === 'full'
          : backup.kind === 'incremental'
            ? prerequisite.kind === 'full' ||
              prerequisite.kind === 'incremental' ||
              prerequisite.kind === 'differential'
            : true;
      if (!kindValid) {
        const signature = `${backup.key}:${prerequisite.key}`;
        if (!reportedKinds.has(signature))
          diagnostics.push({
            code: 'invalid-prerequisite-kind',
            backup: backup.display,
            ancestor: prerequisite.display,
            side: 'proposed',
            evidenceLevel: 'model_inferred',
          });
        reportedKinds.add(signature);
        outcome = 'broken';
      }
      const parentResult = walk(prerequisite, root, path);
      for (const missingKey of missingByBackup.get(prerequisite.key) ?? [])
        missingHere.add(missingKey);
      if (parentResult === 'broken') outcome = 'broken';
      else if (parentResult === 'unknown' && outcome !== 'broken') outcome = 'unknown';
    }
    path.delete(backup.key);
    missingByBackup.set(backup.key, missingHere);
    state.set(backup.key, outcome);
    return outcome;
  };

  for (const point of retained) {
    const current = proposed.backups.get(point.key);
    if (!current) {
      if (proposed.complete)
        findings.push({
          code: 'retained-backup-removed',
          retained: point.display,
          missing: point.display,
          evidenceLevel: 'model_inferred',
        });
      else
        diagnostics.push({
          code: 'ancestor-unresolved',
          backup: point.display,
          side: 'proposed',
          evidenceLevel: 'model_inferred',
        });
      continue;
    }
    walk(current, current, new Set());
  }
  findings.sort(
    (a, b) =>
      a.retained.localeCompare(b.retained) ||
      a.missing.localeCompare(b.missing) ||
      a.code.localeCompare(b.code),
  );
  diagnostics.sort(
    (a, b) =>
      (a.backup ?? '').localeCompare(b.backup ?? '') ||
      (a.ancestor ?? '').localeCompare(b.ancestor ?? '') ||
      a.code.localeCompare(b.code) ||
      (a.side ?? '').localeCompare(b.side ?? ''),
  );
  return {
    validatorVersion: BACKUP_RESTORE_CHAIN_CONTINUITY_VERSION,
    evidenceLevel: 'model_inferred',
    status: diagnostics.length ? 'inconclusive' : 'complete',
    findings,
    diagnostics,
  };
}
