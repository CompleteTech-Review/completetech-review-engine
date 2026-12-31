/** Offline comparison of explicit HPA minReplicas with matched integer PDB minAvailable values. */
export const HPA_REPLICA_DISRUPTION_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_NAME_LENGTH = 253;
const MAX_INT32 = 2147483647;

export interface HpaReplicaDisruptionTarget {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

export interface HpaReplicaDisruptionHpa {
  readonly namespace: string;
  readonly name: string;
  readonly target: HpaReplicaDisruptionTarget;
  readonly minReplicas?: unknown;
  readonly file: string;
  readonly line?: number;
}

export interface HpaReplicaDisruptionPdb {
  readonly namespace: string;
  readonly name: string;
  readonly target: HpaReplicaDisruptionTarget;
  readonly exclusiveMatch: boolean;
  readonly minAvailable?: unknown;
  readonly maxUnavailable?: unknown;
  readonly file: string;
  readonly line?: number;
}

export interface HpaReplicaDisruptionSnapshot {
  readonly complete: boolean;
  readonly hpas: readonly HpaReplicaDisruptionHpa[];
  readonly pdbs: readonly HpaReplicaDisruptionPdb[];
}

export interface CompareHpaReplicaDisruptionFitInput {
  readonly base: HpaReplicaDisruptionSnapshot;
  readonly head: HpaReplicaDisruptionSnapshot;
}

export interface HpaReplicaDisruptionSourceLocation {
  readonly name: string;
  readonly file: string;
  readonly line?: number;
}

export type HpaReplicaDisruptionFindingKind = 'at-minimum' | 'below-minimum';

export interface HpaReplicaDisruptionFinding {
  readonly namespace: string;
  readonly target: HpaReplicaDisruptionTarget;
  readonly kind: HpaReplicaDisruptionFindingKind;
  readonly before: {
    readonly minReplicas: number;
    readonly minAvailable: number;
    readonly headroom: number;
  };
  readonly after: {
    readonly minReplicas: number;
    readonly minAvailable: number;
    readonly headroom: number;
  };
  readonly hpa: HpaReplicaDisruptionSourceLocation;
  readonly pdb: HpaReplicaDisruptionSourceLocation;
  readonly evidenceLevel: 'model_inferred';
}

export type HpaReplicaDisruptionInconclusiveReason =
  | 'incomplete-snapshot'
  | 'duplicate-hpa-target'
  | 'duplicate-pdb-target'
  | 'unconfirmed-exclusive-match'
  | 'missing-min-replicas'
  | 'invalid-min-replicas'
  | 'missing-min-available'
  | 'percentage-min-available'
  | 'unsupported-max-unavailable'
  | 'invalid-min-available'
  | 'missing-base-pair';

export interface HpaReplicaDisruptionDiagnostic {
  readonly reason: HpaReplicaDisruptionInconclusiveReason;
  readonly namespace?: string;
  readonly target?: HpaReplicaDisruptionTarget;
  readonly hpa?: HpaReplicaDisruptionSourceLocation;
  readonly pdb?: HpaReplicaDisruptionSourceLocation;
}

export type HpaReplicaDisruptionFitStatus =
  'within-headroom' | 'newly-no-headroom' | 'inconclusive';

interface MatchedPair {
  readonly namespace: string;
  readonly target: HpaReplicaDisruptionTarget;
  readonly minReplicas: number;
  readonly minAvailable: number;
  readonly hpa: HpaReplicaDisruptionSourceLocation;
  readonly pdb: HpaReplicaDisruptionSourceLocation;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const nonempty = (value: unknown, max = MAX_NAME_LENGTH): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isInt32Nonnegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_INT32;
const targetKey = (namespace: string, target: HpaReplicaDisruptionTarget): string =>
  JSON.stringify([namespace, target.apiVersion, target.kind, target.name]);
const location = (entry: {
  readonly name: string;
  readonly file: string;
  readonly line?: number;
}): HpaReplicaDisruptionSourceLocation => ({
  name: entry.name,
  file: entry.file,
  ...(entry.line === undefined ? {} : { line: entry.line }),
});

function validate(input: unknown): asserts input is CompareHpaReplicaDisruptionFitInput {
  const root = asRecord(input);
  if (!root) throw new Error('invalid HPA replica disruption fit input');
  for (const snapshotValue of [root.base, root.head]) {
    const snapshot = asRecord(snapshotValue);
    if (
      !snapshot ||
      typeof snapshot.complete !== 'boolean' ||
      !Array.isArray(snapshot.hpas) ||
      snapshot.hpas.length > MAX_ENTRIES ||
      !Array.isArray(snapshot.pdbs) ||
      snapshot.pdbs.length > MAX_ENTRIES
    ) {
      throw new Error('invalid HPA replica disruption fit input');
    }
    for (const entry of [...snapshot.hpas, ...snapshot.pdbs]) {
      const item = asRecord(entry);
      const target = item ? asRecord(item.target) : null;
      if (
        !item ||
        !nonempty(item.namespace) ||
        !nonempty(item.name) ||
        !nonempty(item.file, MAX_FILE_LENGTH) ||
        (item.line !== undefined &&
          (!Number.isSafeInteger(item.line) || (item.line as number) < 1)) ||
        !target ||
        !nonempty(target.apiVersion) ||
        !nonempty(target.kind) ||
        !nonempty(target.name)
      ) {
        throw new Error('invalid HPA replica disruption fit input');
      }
      if ('exclusiveMatch' in item && typeof item.exclusiveMatch !== 'boolean') {
        throw new Error('invalid HPA replica disruption fit input');
      }
    }
    for (const entry of snapshot.pdbs) {
      const item = asRecord(entry);
      if (!item || typeof item.exclusiveMatch !== 'boolean') {
        throw new Error('invalid HPA replica disruption fit input');
      }
    }
  }
}

function classifyMinReplicas(
  value: unknown,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: 'missing-min-replicas' | 'invalid-min-replicas' } {
  if (value === undefined || value === null) {
    return { ok: false, reason: 'missing-min-replicas' };
  }
  if (!isInt32Nonnegative(value)) {
    return { ok: false, reason: 'invalid-min-replicas' };
  }
  return { ok: true, value };
}

function classifyPdbAvailability(pdb: HpaReplicaDisruptionPdb):
  | { readonly ok: true; readonly value: number }
  | {
      readonly ok: false;
      readonly reason:
        | 'unsupported-max-unavailable'
        | 'missing-min-available'
        | 'percentage-min-available'
        | 'invalid-min-available';
    } {
  if (pdb.maxUnavailable !== undefined && pdb.maxUnavailable !== null) {
    return { ok: false, reason: 'unsupported-max-unavailable' };
  }
  if (pdb.minAvailable === undefined || pdb.minAvailable === null) {
    return { ok: false, reason: 'missing-min-available' };
  }
  if (typeof pdb.minAvailable === 'string' && pdb.minAvailable.trim().endsWith('%')) {
    return { ok: false, reason: 'percentage-min-available' };
  }
  if (!isInt32Nonnegative(pdb.minAvailable)) {
    return { ok: false, reason: 'invalid-min-available' };
  }
  return { ok: true, value: pdb.minAvailable };
}

function indexSnapshot(
  snapshot: HpaReplicaDisruptionSnapshot,
  diagnostics: HpaReplicaDisruptionDiagnostic[],
): Map<string, MatchedPair> {
  const hpasByKey = new Map<string, HpaReplicaDisruptionHpa[]>();
  const pdbsByKey = new Map<string, HpaReplicaDisruptionPdb[]>();

  for (const hpa of snapshot.hpas) {
    const key = targetKey(hpa.namespace, hpa.target);
    const list = hpasByKey.get(key) ?? [];
    list.push(hpa);
    hpasByKey.set(key, list);
  }
  for (const pdb of snapshot.pdbs) {
    const key = targetKey(pdb.namespace, pdb.target);
    const list = pdbsByKey.get(key) ?? [];
    list.push(pdb);
    pdbsByKey.set(key, list);
  }

  for (const list of hpasByKey.values()) {
    if (list.length > 1) {
      const sample = list[0]!;
      diagnostics.push({
        reason: 'duplicate-hpa-target',
        namespace: sample.namespace,
        target: sample.target,
        hpa: location(sample),
      });
    }
  }
  for (const list of pdbsByKey.values()) {
    if (list.length > 1) {
      const sample = list[0]!;
      diagnostics.push({
        reason: 'duplicate-pdb-target',
        namespace: sample.namespace,
        target: sample.target,
        pdb: location(sample),
      });
    }
  }

  const pairs = new Map<string, MatchedPair>();
  for (const [key, hpaList] of hpasByKey) {
    const pdbList = pdbsByKey.get(key);
    if (!pdbList || hpaList.length !== 1 || pdbList.length !== 1) continue;
    const hpa = hpaList[0]!;
    const pdb = pdbList[0]!;
    const hpaLoc = location(hpa);
    const pdbLoc = location(pdb);

    if (!pdb.exclusiveMatch) {
      diagnostics.push({
        reason: 'unconfirmed-exclusive-match',
        namespace: hpa.namespace,
        target: hpa.target,
        hpa: hpaLoc,
        pdb: pdbLoc,
      });
      continue;
    }

    const minReplicas = classifyMinReplicas(hpa.minReplicas);
    if (!minReplicas.ok) {
      diagnostics.push({
        reason: minReplicas.reason,
        namespace: hpa.namespace,
        target: hpa.target,
        hpa: hpaLoc,
        pdb: pdbLoc,
      });
    }

    const minAvailable = classifyPdbAvailability(pdb);
    if (!minAvailable.ok) {
      diagnostics.push({
        reason: minAvailable.reason,
        namespace: hpa.namespace,
        target: hpa.target,
        hpa: hpaLoc,
        pdb: pdbLoc,
      });
    }

    if (!minReplicas.ok || !minAvailable.ok) continue;

    pairs.set(key, {
      namespace: hpa.namespace,
      target: hpa.target,
      minReplicas: minReplicas.value,
      minAvailable: minAvailable.value,
      hpa: hpaLoc,
      pdb: pdbLoc,
    });
  }

  return pairs;
}

function sortDiagnostics(
  diagnostics: readonly HpaReplicaDisruptionDiagnostic[],
): HpaReplicaDisruptionDiagnostic[] {
  return [...diagnostics].sort(
    (a, b) =>
      cmp(a.reason, b.reason) ||
      cmp(a.namespace ?? '', b.namespace ?? '') ||
      cmp(a.target?.apiVersion ?? '', b.target?.apiVersion ?? '') ||
      cmp(a.target?.kind ?? '', b.target?.kind ?? '') ||
      cmp(a.target?.name ?? '', b.target?.name ?? '') ||
      cmp(a.hpa?.file ?? '', b.hpa?.file ?? '') ||
      cmp(a.pdb?.file ?? '', b.pdb?.file ?? '') ||
      (a.hpa?.line ?? 0) - (b.hpa?.line ?? 0) ||
      (a.pdb?.line ?? 0) - (b.pdb?.line ?? 0),
  );
}

/** Compare explicit HPA minReplicas with matched integer PDB minAvailable across revisions. */
export function compareHpaReplicaDisruptionFit(input: CompareHpaReplicaDisruptionFitInput): {
  readonly validatorVersion: typeof HPA_REPLICA_DISRUPTION_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: HpaReplicaDisruptionFitStatus;
  readonly findings: readonly HpaReplicaDisruptionFinding[];
  readonly diagnostics: readonly HpaReplicaDisruptionDiagnostic[];
} {
  validate(input);

  if (!input.base.complete || !input.head.complete) {
    return {
      validatorVersion: HPA_REPLICA_DISRUPTION_FIT_VERSION,
      evidenceLevel: 'model_inferred',
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ reason: 'incomplete-snapshot' }],
    };
  }

  const diagnostics: HpaReplicaDisruptionDiagnostic[] = [];
  const basePairs = indexSnapshot(input.base, diagnostics);
  const headPairs = indexSnapshot(input.head, diagnostics);

  const findings: HpaReplicaDisruptionFinding[] = [];
  for (const [key, headPair] of headPairs) {
    const basePair = basePairs.get(key);
    if (!basePair) {
      diagnostics.push({
        reason: 'missing-base-pair',
        namespace: headPair.namespace,
        target: headPair.target,
        hpa: headPair.hpa,
        pdb: headPair.pdb,
      });
      continue;
    }

    const beforeHeadroom = basePair.minReplicas - basePair.minAvailable;
    const afterHeadroom = headPair.minReplicas - headPair.minAvailable;
    if (beforeHeadroom > 0 && afterHeadroom <= 0) {
      findings.push({
        namespace: headPair.namespace,
        target: headPair.target,
        kind: afterHeadroom === 0 ? 'at-minimum' : 'below-minimum',
        before: {
          minReplicas: basePair.minReplicas,
          minAvailable: basePair.minAvailable,
          headroom: beforeHeadroom,
        },
        after: {
          minReplicas: headPair.minReplicas,
          minAvailable: headPair.minAvailable,
          headroom: afterHeadroom,
        },
        hpa: headPair.hpa,
        pdb: headPair.pdb,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  findings.sort(
    (a, b) =>
      cmp(a.namespace, b.namespace) ||
      cmp(a.target.apiVersion, b.target.apiVersion) ||
      cmp(a.target.kind, b.target.kind) ||
      cmp(a.target.name, b.target.name),
  );

  const sortedDiagnostics = sortDiagnostics(diagnostics);
  return {
    validatorVersion: HPA_REPLICA_DISRUPTION_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    status:
      sortedDiagnostics.length > 0
        ? 'inconclusive'
        : findings.length > 0
          ? 'newly-no-headroom'
          : 'within-headroom',
    findings,
    diagnostics: sortedDiagnostics,
  };
}
