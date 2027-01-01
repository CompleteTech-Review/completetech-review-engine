/** Offline RecoveryGuard comparison of effective TTLs on retained Velero schedules. */
export const VELERO_EXPIRY_DRIFT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const UNIT_NANOSECONDS: Readonly<Record<string, bigint>> = Object.freeze({
  ns: 1n,
  us: 1_000n,
  ms: 1_000_000n,
  s: 1_000_000_000n,
  m: 60_000_000_000n,
  h: 3_600_000_000_000n,
  d: 86_400_000_000_000n,
  w: 604_800_000_000_000n,
});
export interface VeleroExpirySource {
  readonly file: string;
  readonly line: number;
}
export type VeleroEffectiveTtl =
  | {
      readonly kind: 'resolved';
      readonly amount: string;
      readonly unit: keyof typeof UNIT_NANOSECONDS;
      readonly source: VeleroExpirySource;
    }
  | { readonly kind: 'missing-default' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'unresolved' };
export interface VeleroExpirySchedule {
  readonly namespace: string;
  readonly name: string;
  readonly revision: string;
  readonly paused: boolean | 'unknown';
  readonly effectiveTtl: VeleroEffectiveTtl;
}
export interface VeleroExpiryInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly schedules: readonly VeleroExpirySchedule[];
}
export interface VeleroExpiryDriftInput {
  readonly base: VeleroExpiryInventory;
  readonly head: VeleroExpiryInventory;
}
export type VeleroExpiryDriftStatus =
  | 'shortened'
  | 'increased'
  | 'unchanged'
  | 'unknown'
  | 'paused'
  | 'added'
  | 'removed'
  | 'ambiguous';
export interface VeleroExpiryComparison {
  readonly namespace: string;
  readonly name: string;
  readonly id: string;
  readonly status: VeleroExpiryDriftStatus;
  readonly baseTtl?: { readonly amount: string; readonly unit: string };
  readonly headTtl?: { readonly amount: string; readonly unit: string };
  readonly baseSource?: VeleroExpirySource;
  readonly headSource?: VeleroExpirySource;
  readonly reasons: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface VeleroExpiryDriftReport {
  readonly checkerVersion: typeof VELERO_EXPIRY_DRIFT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly VeleroExpiryComparison[];
  readonly limitations: readonly string[];
}
const LIMITATIONS = Object.freeze([
  'Results compare caller-normalized effective schedule TTL configuration only; they do not establish which backups exist or how long they remain retained.',
  'No cluster, backup object, credential, backup execution, or restore is accessed or tested.',
  'All results are model_inferred configuration evidence and do not establish actual retained backups or restore success.',
]);
const fail = (): never => {
  throw new Error('invalid normalized input');
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && Array.from({ length: v.length }, (_, i) => i in v).every(Boolean);
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (ns: string, name: string): string => JSON.stringify([ns, name]);
interface NormalizedSchedule extends VeleroExpirySchedule {
  readonly ttlValue?: bigint;
}
interface NormalizedInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly schedules: readonly NormalizedSchedule[];
}
function normalizeInventory(raw: unknown): NormalizedInventory {
  if (!isRecord(raw)) return fail();
  if (
    !identifier(raw.revision) ||
    typeof raw.complete !== 'boolean' ||
    !dense(raw.schedules) ||
    raw.schedules.length > ITEM_LIMIT
  )
    return fail();
  const schedules = raw.schedules.map((item): NormalizedSchedule => {
    if (!isRecord(item)) return fail();
    if (
      !identifier(item.namespace) ||
      !identifier(item.name) ||
      !identifier(item.revision) ||
      (item.paused !== true && item.paused !== false && item.paused !== 'unknown') ||
      !isRecord(item.effectiveTtl)
    )
      return fail();
    const ttl = item.effectiveTtl;
    let ttlValue: bigint | undefined;
    if (ttl.kind === 'resolved') {
      if (typeof ttl.amount !== 'string' || !/^[1-9][0-9]*$/.test(ttl.amount)) return fail();
      if (typeof ttl.unit !== 'string' || !(ttl.unit in UNIT_NANOSECONDS)) return fail();
      if (!isRecord(ttl.source)) return fail();
      const source = ttl.source;
      if (
        typeof source.file !== 'string' ||
        !/^[A-Za-z0-9_./-]{1,256}$/.test(source.file) ||
        !Number.isSafeInteger(source.line) ||
        (source.line as number) < 1
      )
        return fail();
      const amount = ttl.amount;
      const unit = ttl.unit as keyof typeof UNIT_NANOSECONDS;
      ttlValue = BigInt(amount) * UNIT_NANOSECONDS[unit]!;
      return {
        namespace: item.namespace,
        name: item.name,
        revision: item.revision,
        paused: item.paused,
        effectiveTtl: {
          kind: 'resolved',
          amount,
          unit,
          source: { file: source.file, line: source.line as number },
        },
        ttlValue,
      };
    }
    if (ttl.kind !== 'missing-default' && ttl.kind !== 'ambiguous' && ttl.kind !== 'unresolved')
      return fail();
    return {
      namespace: item.namespace,
      name: item.name,
      revision: item.revision,
      paused: item.paused,
      effectiveTtl: { kind: ttl.kind as 'missing-default' | 'ambiguous' | 'unresolved' },
    };
  });
  return { revision: raw.revision, complete: raw.complete, schedules };
}
/** Compare complete caller-normalized effective TTL inventories by retained schedule identity. */
export function reviewVeleroExpiryDrift(input: VeleroExpiryDriftInput): VeleroExpiryDriftReport {
  if (!isRecord(input)) fail();
  const base = normalizeInventory(input.base),
    head = normalizeInventory(input.head);
  const grouped = (entries: readonly NormalizedSchedule[]) => {
    const map = new Map<string, NormalizedSchedule[]>();
    for (const entry of entries) {
      const k = key(entry.namespace, entry.name);
      map.set(k, [...(map.get(k) ?? []), entry]);
    }
    return map;
  };
  const before = grouped(base.schedules),
    after = grouped(head.schedules);
  const all = new Set([...before.keys(), ...after.keys()]);
  const comparisons = [...all]
    .map((k): VeleroExpiryComparison => {
      const bs = before.get(k) ?? [],
        hs = after.get(k) ?? [],
        representative = bs[0] ?? hs[0]!;
      const common = {
        namespace: representative.namespace,
        name: representative.name,
        id: `${representative.namespace}/${representative.name}`,
        evidenceLevel: 'model_inferred' as const,
      };
      if (bs.length > 1 || hs.length > 1)
        return { ...common, status: 'ambiguous', reasons: ['duplicate-schedule-identity'] };
      const b = bs[0],
        h = hs[0];
      if (!b)
        return head.complete
          ? { ...common, status: 'added', reasons: [] }
          : { ...common, status: 'unknown', reasons: ['incomplete-base-inventory'] };
      if (!h)
        return head.complete
          ? { ...common, status: 'removed', reasons: [] }
          : { ...common, status: 'unknown', reasons: ['incomplete-head-inventory'] };
      const reasons: string[] = [];
      if (b.revision !== base.revision || h.revision !== head.revision)
        reasons.push('schedule-revision-mismatch');
      if (b.paused === 'unknown' || h.paused === 'unknown') reasons.push('paused-state-unknown');
      else if (b.paused || h.paused)
        return { ...common, status: 'paused', reasons: ['schedule-paused'] };
      if (b.effectiveTtl.kind !== 'resolved') reasons.push(`base-${b.effectiveTtl.kind}`);
      if (h.effectiveTtl.kind !== 'resolved') reasons.push(`head-${h.effectiveTtl.kind}`);
      if (!base.complete) reasons.push('incomplete-base-inventory');
      if (!head.complete) reasons.push('incomplete-head-inventory');
      if (reasons.length || b.ttlValue === undefined || h.ttlValue === undefined)
        return { ...common, status: 'unknown', reasons: reasons.sort(cmp) };
      const status =
        h.ttlValue < b.ttlValue ? 'shortened' : h.ttlValue > b.ttlValue ? 'increased' : 'unchanged';
      const bt = b.effectiveTtl as Extract<VeleroEffectiveTtl, { kind: 'resolved' }>,
        ht = h.effectiveTtl as Extract<VeleroEffectiveTtl, { kind: 'resolved' }>;
      return {
        ...common,
        status,
        baseTtl: { amount: bt.amount, unit: bt.unit },
        headTtl: { amount: ht.amount, unit: ht.unit },
        baseSource: bt.source,
        headSource: ht.source,
        reasons: [],
      };
    })
    .sort((a, b) => cmp(a.namespace, b.namespace) || cmp(a.name, b.name));
  return {
    checkerVersion: VELERO_EXPIRY_DRIFT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    comparisons,
    limitations: [...LIMITATIONS],
  };
}
