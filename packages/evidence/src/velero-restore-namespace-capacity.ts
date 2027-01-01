/** Offline aggregate PVC quota comparison for explicitly remapped Velero restores. */
export const VELERO_RESTORE_NAMESPACE_CAPACITY_VERSION = '1.0.0';
const LIMIT = 1000;

export interface VeleroRestoreCapacitySource {
  readonly file: string;
  readonly line: number;
}
export interface VeleroRestoreClaimRequirement {
  readonly sourceNamespace: string;
  readonly claimName: string;
  readonly storageClass: string;
  readonly requestedBytes?: number;
  readonly source: VeleroRestoreCapacitySource;
}
export interface VeleroRestoreNamespaceMapping {
  readonly sourceNamespace: string;
  readonly restoreNamespace: string;
  readonly source: VeleroRestoreCapacitySource;
}
export interface VeleroRestoreStorageQuota {
  readonly namespace: string;
  readonly storageClass: string;
  readonly remainingBytes: number;
  readonly source: VeleroRestoreCapacitySource;
}
export interface VeleroRestoreNamespaceCapacityInput {
  readonly claims: readonly VeleroRestoreClaimRequirement[];
  readonly mappings: readonly VeleroRestoreNamespaceMapping[];
  readonly quotas: readonly VeleroRestoreStorageQuota[];
}
export interface VeleroRestoreNamespaceCapacityCheck {
  readonly restoreNamespace: string;
  readonly storageClass: string;
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly requestedBytes?: number;
  readonly remainingBytes?: number;
  readonly shortfallBytes?: number;
  readonly claims: readonly {
    readonly sourceNamespace: string;
    readonly claimName: string;
    readonly requestedBytes?: number;
    readonly source: VeleroRestoreCapacitySource;
  }[];
  readonly sources: readonly VeleroRestoreCapacitySource[];
  readonly reason?:
    | 'missing-size'
    | 'missing-quota'
    | 'conflicting-claim'
    | 'conflicting-quota'
    | 'destination-collision'
    | 'unsafe-arithmetic';
  readonly evidenceLevel: 'model_inferred';
}
export interface VeleroRestoreNamespaceCapacityReport {
  readonly checkerVersion: typeof VELERO_RESTORE_NAMESPACE_CAPACITY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly checks: readonly VeleroRestoreNamespaceCapacityCheck[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function dense(v: unknown): v is readonly unknown[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (!(i in v)) return false;
  return true;
}
function id(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
}
function bytes(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
function validSource(v: unknown): v is VeleroRestoreCapacitySource {
  return (
    record(v) &&
    typeof v.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(v.file) &&
    Number.isSafeInteger(v.line) &&
    (v.line as number) > 0
  );
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const claimKey = (c: VeleroRestoreClaimRequirement) =>
  JSON.stringify([c.sourceNamespace, c.claimName]);
const groupKey = (ns: string, sc: string) => JSON.stringify([ns, sc]);
const sourceKey = (s: VeleroRestoreCapacitySource) => `${s.file}:${s.line}`;
function validate(input: unknown): asserts input is VeleroRestoreNamespaceCapacityInput {
  if (
    !record(input) ||
    !dense(input.claims) ||
    !dense(input.mappings) ||
    !dense(input.quotas) ||
    input.claims.length > LIMIT ||
    input.mappings.length > LIMIT ||
    input.quotas.length > LIMIT
  )
    fail();
  for (const c of input.claims)
    if (
      !record(c) ||
      !id(c.sourceNamespace) ||
      !id(c.claimName) ||
      !id(c.storageClass) ||
      (c.requestedBytes !== undefined && !bytes(c.requestedBytes)) ||
      !validSource(c.source)
    )
      fail();
  for (const m of input.mappings)
    if (!record(m) || !id(m.sourceNamespace) || !id(m.restoreNamespace) || !validSource(m.source))
      fail();
  for (const q of input.quotas)
    if (
      !record(q) ||
      !id(q.namespace) ||
      !id(q.storageClass) ||
      !bytes(q.remainingBytes) ||
      !validSource(q.source)
    )
      fail();
}

/** Compares distinct source claims against known quota after explicit namespace remapping. */
export function reviewVeleroRestoreNamespaceCapacity(
  input: VeleroRestoreNamespaceCapacityInput,
): VeleroRestoreNamespaceCapacityReport {
  validate(input);
  const maps = new Map<string, Set<string>>();
  for (const m of input.mappings) {
    const values = maps.get(m.sourceNamespace) ?? new Set<string>();
    values.add(m.restoreNamespace);
    maps.set(m.sourceNamespace, values);
  }
  const claims = new Map<string, VeleroRestoreClaimRequirement[]>();
  for (const c of input.claims) {
    const k = claimKey(c);
    const rows = claims.get(k) ?? [];
    rows.push(c);
    claims.set(k, rows);
  }
  const grouped = new Map<
    string,
    {
      ns: string;
      sc: string;
      claims: VeleroRestoreClaimRequirement[];
      reason?: VeleroRestoreNamespaceCapacityCheck['reason'];
    }
  >();
  for (const rows of claims.values()) {
    const c = rows[0]!;
    const destinations = maps.get(c.sourceNamespace);
    // Only explicitly remapped backed-up namespaces participate.
    if (!destinations) continue;
    for (const ns of destinations) {
      const k = groupKey(ns, c.storageClass);
      const g = grouped.get(k) ?? { ns, sc: c.storageClass, claims: [] };
      if (destinations.size > 1) g.reason = 'destination-collision';
      if (
        rows.some(
          (r) =>
            r.storageClass !== c.storageClass ||
            (r.requestedBytes !== undefined &&
              c.requestedBytes !== undefined &&
              r.requestedBytes !== c.requestedBytes),
        )
      )
        g.reason = 'conflicting-claim';
      g.claims.push(c);
      grouped.set(k, g);
    }
  }
  const quotas = new Map<string, VeleroRestoreStorageQuota[]>();
  for (const q of input.quotas) {
    const k = groupKey(q.namespace, q.storageClass);
    const rows = quotas.get(k) ?? [];
    rows.push(q);
    quotas.set(k, rows);
  }
  const checks: VeleroRestoreNamespaceCapacityCheck[] = [];
  for (const g of grouped.values()) {
    const unique = new Map<string, VeleroRestoreClaimRequirement>();
    for (const c of g.claims) {
      const k = claimKey(c);
      if (!unique.has(k) || unique.get(k)!.requestedBytes === undefined) unique.set(k, c);
    }
    const members = [...unique.values()].sort((a, b) => cmp(claimKey(a), claimKey(b)));
    const qrows = quotas.get(groupKey(g.ns, g.sc)) ?? [];
    const sources = [
      ...members.map((c) => c.source),
      ...input.mappings
        .filter((m) => members.some((c) => c.sourceNamespace === m.sourceNamespace))
        .map((m) => m.source),
      ...qrows.map((q) => q.source),
    ];
    const orderedSources = [...new Map(sources.map((s) => [sourceKey(s), s])).values()].sort(
      (a, b) => cmp(sourceKey(a), sourceKey(b)),
    );
    let reason = g.reason;
    if (!reason && members.some((c) => c.requestedBytes === undefined)) reason = 'missing-size';
    if (!reason && qrows.length === 0) reason = 'missing-quota';
    if (
      !reason &&
      (qrows.length !== 1 || qrows.some((q) => q.remainingBytes !== qrows[0]!.remainingBytes))
    )
      reason = 'conflicting-quota';
    let total = 0;
    if (!reason)
      for (const c of members) {
        total += c.requestedBytes!;
        if (!Number.isSafeInteger(total)) {
          reason = 'unsafe-arithmetic';
          break;
        }
      }
    const remaining = qrows.length === 1 ? qrows[0]!.remainingBytes : undefined;
    const exceeds = !reason && total > remaining!;
    checks.push({
      restoreNamespace: g.ns,
      storageClass: g.sc,
      status: reason ? 'unknown' : exceeds ? 'exceeds' : 'fits',
      ...(reason ? { reason } : {}),
      ...(!reason
        ? {
            requestedBytes: total,
            remainingBytes: remaining!,
            ...(exceeds ? { shortfallBytes: total - remaining! } : {}),
          }
        : {}),
      claims: members.map((c) => ({
        sourceNamespace: c.sourceNamespace,
        claimName: c.claimName,
        ...(c.requestedBytes === undefined ? {} : { requestedBytes: c.requestedBytes }),
        source: { ...c.source },
      })),
      sources: orderedSources,
      evidenceLevel: 'model_inferred',
    });
  }
  checks.sort((a, b) =>
    cmp(groupKey(a.restoreNamespace, a.storageClass), groupKey(b.restoreNamespace, b.storageClass)),
  );
  return {
    checkerVersion: VELERO_RESTORE_NAMESPACE_CAPACITY_VERSION,
    evidenceLevel: 'model_inferred',
    checks,
    limitations: [
      'Inputs are caller-normalized and are not authenticated against Velero, Kubernetes, or live quota state.',
      'This comparison does not simulate a restore or prove that requested claims can be provisioned.',
    ],
  };
}
