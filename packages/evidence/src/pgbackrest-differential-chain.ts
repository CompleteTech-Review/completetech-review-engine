/** Offline review of explicit pgBackRest differential to full backup ancestry. */
export const PGBACKREST_DIFFERENTIAL_CHAIN_VERSION = '1.0.0';

const RECORD_LIMIT = 10_000;
const SOURCE_LIMIT = 20_000;

export interface PgBackRestDifferentialChainSource {
  readonly file: string;
  readonly line: number;
}

interface ScopedBackupRecord {
  readonly stanza: string;
  readonly repository: string;
  readonly id: string;
  readonly ruleId: string;
  readonly source: PgBackRestDifferentialChainSource;
}

export type PgBackRestRetainedFull = ScopedBackupRecord;

export interface PgBackRestRetainedDifferential extends ScopedBackupRecord {
  readonly parentFullId: string;
}

export interface PgBackRestDifferentialChainInput {
  /** Scope being assessed; records from other scopes are ignored. */
  readonly stanza: string;
  readonly repository: string;
  /** False means no caller-supplied normalized inventory was available. */
  readonly inventoryPresent: boolean;
  /** Completeness of the supplied inventory for this exact stanza/repository. */
  readonly inventoryComplete: boolean;
  readonly retainedFulls: readonly PgBackRestRetainedFull[];
  readonly retainedDifferentials: readonly PgBackRestRetainedDifferential[];
}

export type PgBackRestDifferentialChainStatus = 'parent-retained' | 'parent-absent' | 'unknown';

export interface PgBackRestDifferentialChainAssessment {
  readonly differentialId: string;
  readonly parentFullId?: string;
  readonly parentFullIds: readonly string[];
  readonly status: PgBackRestDifferentialChainStatus;
  readonly policyRuleIds: readonly string[];
  readonly sources: readonly PgBackRestDifferentialChainSource[];
  readonly uncertaintyReasons: readonly (
    'incomplete-inventory' | 'parent-not-observed' | 'contradictory-ancestry'
  )[];
  readonly evidenceLevel: 'model_inferred';
}

export interface PgBackRestDifferentialChainReport {
  readonly checkerVersion: typeof PGBACKREST_DIFFERENTIAL_CHAIN_VERSION;
  readonly agentId: 'recovery-guard';
  readonly stanza: string;
  readonly repository: string;
  readonly inventoryStatus: 'available' | 'missing';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly PgBackRestDifferentialChainAssessment[];
  readonly uncertaintyReasons: readonly ('missing-inventory' | 'incomplete-inventory')[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'The caller supplies normalized retained IDs, parent IDs, policy references, source locations, and inventory completeness; no configuration or backup repository is read.',
  'The review does not simulate implicit pgBackRest defaults, execute pgBackRest, establish backup existence beyond the supplied inventory, or assert recoverability.',
  'Evidence is model_inferred and applies only to the bounded caller-supplied stanza and repository inventory.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,255}$/.test(value);
}

function validSource(value: unknown): value is PgBackRestDifferentialChainSource {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

function sortedSources(
  values: readonly PgBackRestDifferentialChainSource[],
): PgBackRestDifferentialChainSource[] {
  const byKey = new Map<string, PgBackRestDifferentialChainSource>();
  for (const value of values)
    byKey.set(JSON.stringify([value.file, value.line]), { file: value.file, line: value.line });
  return [...byKey.values()].sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
}

/** Assess retained differential parents within one exact stanza/repository scope. */
export function reviewPgBackRestDifferentialChains(
  input: PgBackRestDifferentialChainInput,
): PgBackRestDifferentialChainReport {
  if (
    !isRecord(input) ||
    !validId(input.stanza) ||
    !validId(input.repository) ||
    typeof input.inventoryPresent !== 'boolean' ||
    typeof input.inventoryComplete !== 'boolean' ||
    !isDenseArray(input.retainedFulls) ||
    !isDenseArray(input.retainedDifferentials)
  )
    fail();
  if (
    input.retainedFulls.length > RECORD_LIMIT ||
    input.retainedDifferentials.length > RECORD_LIMIT
  )
    fail();
  if (
    !input.inventoryPresent &&
    (input.inventoryComplete || input.retainedFulls.length || input.retainedDifferentials.length)
  )
    fail();
  let sourceCount = 0;
  const validate = (raw: unknown, differential: boolean) => {
    if (
      !isRecord(raw) ||
      !validId(raw.stanza) ||
      !validId(raw.repository) ||
      !validId(raw.id) ||
      !validId(raw.ruleId) ||
      !validSource(raw.source) ||
      (differential && !validId(raw.parentFullId))
    )
      fail();
    sourceCount += 1;
    if (sourceCount > SOURCE_LIMIT) fail();
  };
  for (const item of input.retainedFulls) validate(item, false);
  for (const item of input.retainedDifferentials) validate(item, true);
  if (!input.inventoryPresent) {
    return {
      checkerVersion: PGBACKREST_DIFFERENTIAL_CHAIN_VERSION,
      agentId: 'recovery-guard',
      stanza: input.stanza,
      repository: input.repository,
      inventoryStatus: 'missing',
      evidenceLevel: 'model_inferred',
      assessments: [],
      uncertaintyReasons: ['missing-inventory'],
      limitations: [...LIMITATIONS],
    };
  }

  const scoped = (item: ScopedBackupRecord) =>
    item.stanza === input.stanza && item.repository === input.repository;
  const fulls = new Set(input.retainedFulls.filter(scoped).map((item) => item.id));
  const fullDeclarations = input.retainedFulls.filter(scoped);
  const children = new Map<string, PgBackRestRetainedDifferential[]>();
  for (const item of input.retainedDifferentials.filter(scoped)) {
    const bucket = children.get(item.id);
    if (bucket) bucket.push(item);
    else children.set(item.id, [item]);
  }
  const assessments = [...children.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([differentialId, declarations]) => {
      const parentFullIds = sortedUnique(declarations.map((item) => item.parentFullId));
      const matchingFulls =
        parentFullIds.length === 1
          ? fullDeclarations.filter((item) => item.id === parentFullIds[0])
          : [];
      const rules = [
        ...declarations.map((item) => item.ruleId),
        ...matchingFulls.map((item) => item.ruleId),
      ];
      const sources = [
        ...declarations.map((item) => item.source),
        ...matchingFulls.map((item) => item.source),
      ];
      const contradictory = parentFullIds.length !== 1;
      const parentFullId = contradictory ? undefined : parentFullIds[0];
      const observed = parentFullId !== undefined && fulls.has(parentFullId);
      const reasons: PgBackRestDifferentialChainAssessment['uncertaintyReasons'][number][] = [];
      if (contradictory) reasons.push('contradictory-ancestry');
      else if (!observed && !input.inventoryComplete)
        reasons.push('incomplete-inventory', 'parent-not-observed');
      const status: PgBackRestDifferentialChainStatus =
        contradictory || (!observed && !input.inventoryComplete)
          ? 'unknown'
          : observed
            ? 'parent-retained'
            : 'parent-absent';
      return {
        differentialId,
        ...(parentFullId ? { parentFullId } : {}),
        parentFullIds,
        status,
        policyRuleIds: sortedUnique(rules),
        sources: sortedSources(sources),
        uncertaintyReasons: reasons,
        evidenceLevel: 'model_inferred' as const,
      };
    });
  return {
    checkerVersion: PGBACKREST_DIFFERENTIAL_CHAIN_VERSION,
    agentId: 'recovery-guard',
    stanza: input.stanza,
    repository: input.repository,
    inventoryStatus: 'available',
    evidenceLevel: 'model_inferred',
    assessments,
    uncertaintyReasons: input.inventoryComplete ? [] : ['incomplete-inventory'],
    limitations: [...LIMITATIONS],
  };
}
