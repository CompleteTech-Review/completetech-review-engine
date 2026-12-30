/** Offline comparison of normalized Velero schedule lifetimes and explicit objectives. */
export const VELERO_RETENTION_OBJECTIVES_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const SOURCE_LIMIT = 10000;

export type VeleroLifetimeUnit = 'hour' | 'day';

export interface VeleroRetentionSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroRetentionObjective {
  readonly namespace: string;
  readonly name: string;
  readonly quantity: number;
  readonly unit: VeleroLifetimeUnit;
}

export type VeleroScheduleLifetime =
  | { readonly status: 'resolved'; readonly quantity: number; readonly unit: VeleroLifetimeUnit }
  | { readonly status: 'unresolved' }
  | { readonly status: 'missing-default' };

export interface VeleroScheduleDeclaration {
  readonly namespace: string;
  readonly name: string;
  readonly source: VeleroRetentionSource;
  readonly lifetime: VeleroScheduleLifetime;
}

export interface VeleroRetentionObjectivesInput {
  readonly inventoryComplete: boolean;
  readonly objectives: readonly VeleroRetentionObjective[];
  readonly schedules: readonly VeleroScheduleDeclaration[];
}

export type VeleroRetentionUncertaintyReason =
  | 'conflicting-declarations'
  | 'duration-overflow'
  | 'incomplete-inventory'
  | 'missing-default'
  | 'missing-declaration'
  | 'missing-objective'
  | 'unresolved-lifetime';

export interface VeleroRetentionAssessment {
  readonly namespace: string;
  readonly name: string;
  readonly status: 'sufficient' | 'shortfall' | 'unknown';
  readonly declaredSeconds?: string;
  readonly requiredSeconds?: string;
  readonly sources: readonly VeleroRetentionSource[];
  readonly uncertaintyReasons: readonly VeleroRetentionUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRetentionObjectivesReport {
  readonly checkerVersion: typeof VELERO_RETENTION_OBJECTIVES_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly VeleroRetentionAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'A declared Velero lifetime alone does not establish that a schedule ran, that backups exist, or that data can be restored.',
  'Restore coverage, schedule execution, storage selection, namespace coverage, and policy defaults are not evaluated.',
  'Objectives are caller supplied; no Velero defaults or recovery objectives are inferred.',
  'No cluster, backup, storage system, or live configuration is accessed.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isUnit(value: unknown): value is VeleroLifetimeUnit {
  return value === 'hour' || value === 'day';
}

function key(namespace: string, name: string): string {
  return JSON.stringify([namespace, name]);
}

function seconds(quantity: number, unit: VeleroLifetimeUnit): bigint {
  return BigInt(quantity) * (unit === 'hour' ? 3600n : 86400n);
}

function isSafeCanonicalDuration(value: bigint): boolean {
  return value <= BigInt(Number.MAX_SAFE_INTEGER);
}

interface NormalizedDeclaration {
  readonly source: VeleroRetentionSource;
  readonly lifetime: VeleroScheduleLifetime;
}

/** Compare normalized Velero schedule declarations with explicit matching objectives. */
export function reviewVeleroRetentionObjectives(
  input: VeleroRetentionObjectivesInput,
): VeleroRetentionObjectivesReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(input.objectives) || !isDenseArray(input.schedules)) fail();
  if (input.objectives.length > ITEM_LIMIT || input.schedules.length > ITEM_LIMIT) fail();

  const objectives = new Map<string, VeleroRetentionObjective>();
  for (const item of input.objectives) {
    if (!isRecord(item) || !isId(item.namespace) || !isId(item.name) || !isUnit(item.unit)) fail();
    if (!Number.isSafeInteger(item.quantity) || (item.quantity as number) < 1) fail();
    const scope = key(item.namespace, item.name);
    if (objectives.has(scope)) fail();
    objectives.set(scope, item as unknown as VeleroRetentionObjective);
  }

  let sourceCount = 0;
  const schedules = new Map<string, NormalizedDeclaration[]>();
  for (const item of input.schedules) {
    if (!isRecord(item) || !isId(item.namespace) || !isId(item.name) || !isRecord(item.source))
      fail();
    if (
      typeof item.source.file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(item.source.file) ||
      !Number.isSafeInteger(item.source.line) ||
      (item.source.line as number) < 1
    )
      fail();
    sourceCount += 1;
    if (sourceCount > SOURCE_LIMIT) fail();

    if (!isRecord(item.lifetime)) fail();
    let lifetime: VeleroScheduleLifetime;
    if (item.lifetime.status === 'resolved') {
      if (
        !isUnit(item.lifetime.unit) ||
        !Number.isSafeInteger(item.lifetime.quantity) ||
        (item.lifetime.quantity as number) < 1
      )
        fail();
      lifetime = {
        status: 'resolved',
        quantity: item.lifetime.quantity as number,
        unit: item.lifetime.unit,
      };
    } else if (
      item.lifetime.status === 'unresolved' ||
      item.lifetime.status === 'missing-default'
    ) {
      if (Object.keys(item.lifetime).some((field) => field !== 'status')) fail();
      lifetime = { status: item.lifetime.status };
    } else {
      fail();
    }

    const scope = key(item.namespace, item.name);
    const entry = {
      source: { file: item.source.file, line: item.source.line as number },
      lifetime,
    };
    const declarations = schedules.get(scope);
    if (declarations) declarations.push(entry);
    else schedules.set(scope, [entry]);
  }

  const allKeys = new Set([...objectives.keys(), ...schedules.keys()]);
  const assessments = [...allKeys].sort(compareText).map((scope): VeleroRetentionAssessment => {
    const objective = objectives.get(scope);
    const declarations = schedules.get(scope) ?? [];
    const namespace = objective?.namespace ?? scopeValue(scope, 0);
    const name = objective?.name ?? scopeValue(scope, 1);
    const reasons = new Set<VeleroRetentionUncertaintyReason>();
    if (!input.inventoryComplete) reasons.add('incomplete-inventory');
    if (!objective) reasons.add('missing-objective');
    if (declarations.length === 0) reasons.add('missing-declaration');
    for (const declaration of declarations) {
      if (declaration.lifetime.status === 'unresolved') reasons.add('unresolved-lifetime');
      if (declaration.lifetime.status === 'missing-default') reasons.add('missing-default');
    }

    const resolved = declarations.flatMap((declaration) =>
      declaration.lifetime.status === 'resolved'
        ? [{ seconds: seconds(declaration.lifetime.quantity, declaration.lifetime.unit) }]
        : [],
    );
    const values = new Set(resolved.map(({ seconds: value }) => value.toString()));
    if (values.size > 1) reasons.add('conflicting-declarations');
    const declared = values.size === 1 ? BigInt([...values][0]!) : undefined;
    const required = objective ? seconds(objective.quantity, objective.unit) : undefined;
    if (declared !== undefined && !isSafeCanonicalDuration(declared))
      reasons.add('duration-overflow');
    if (required !== undefined && !isSafeCanonicalDuration(required))
      reasons.add('duration-overflow');
    const sources = declarations
      .map(({ source }) => source)
      .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
    const sortedReasons = [...reasons].sort(compareText);
    const status =
      sortedReasons.length > 0 || declared === undefined || required === undefined
        ? 'unknown'
        : declared < required
          ? 'shortfall'
          : 'sufficient';

    return {
      namespace,
      name,
      status,
      ...(declared === undefined || !isSafeCanonicalDuration(declared)
        ? {}
        : { declaredSeconds: declared.toString() }),
      ...(required === undefined || !isSafeCanonicalDuration(required)
        ? {}
        : { requiredSeconds: required.toString() }),
      sources,
      uncertaintyReasons: sortedReasons,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: VELERO_RETENTION_OBJECTIVES_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    limitations: [...LIMITATIONS],
  };
}

function scopeValue(scope: string, index: number): string {
  return (JSON.parse(scope) as [string, string])[index]!;
}
