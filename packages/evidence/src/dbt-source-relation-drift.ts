/** Detects physical relation retargeting on retained dbt sources using caller-resolved metadata. */
export const DBT_SOURCE_RELATION_DRIFT_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;
const MAX_ID_LENGTH = 512;
const MAX_COMPONENT_LENGTH = 256;

const SOURCE_ID_RE =
  /^source\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const UNRESOLVED_SUBSTITUTION_RE = /\{\{|\{%|\$\{/;

export type DbtSourceRelationComponent = 'database' | 'schema' | 'identifier';
const RELATION_COMPONENTS: readonly DbtSourceRelationComponent[] = [
  'database',
  'schema',
  'identifier',
];

export type DbtSourceRelationDriftSide = 'base' | 'head';

export type DbtSourceRelationUnknownReason =
  | 'partial-catalog'
  | 'missing-relation-component'
  | 'unresolved-env-substitution'
  | 'unresolved-relation';

export interface DbtSourceRelationRecord {
  readonly unique_id: string;
  readonly resource_type?: 'source';
  readonly package_name?: string;
  /** Caller-normalized effective database name. Omitted or null means unavailable. */
  readonly database?: string | null;
  /** Caller-normalized effective schema name. Omitted or null means unavailable. */
  readonly schema?: string | null;
  /** Caller-normalized effective physical identifier. Omitted or null means unavailable. */
  readonly identifier?: string | null;
  /** Set to false when the caller could not resolve the source relation. */
  readonly relation_resolved?: boolean;
}

export interface DbtSourceRelationInventory {
  readonly sources: readonly DbtSourceRelationRecord[];
  /** Set to false when the catalog is partial. Defaults to true when omitted. */
  readonly complete?: boolean;
}

export interface DbtSourceRelationDriftFinding {
  readonly code: 'relation-component-changed';
  readonly source_id: string;
  readonly component: DbtSourceRelationComponent;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceRelationDriftDiagnostic {
  readonly code: 'unknown-source-relation';
  readonly side: DbtSourceRelationDriftSide;
  readonly reason: DbtSourceRelationUnknownReason;
  readonly source_id?: string;
  readonly component?: DbtSourceRelationComponent;
  readonly evidenceLevel: 'model_inferred';
}

type NormalizedComponent =
  | { readonly status: 'resolved'; readonly value: string }
  | {
      readonly status: 'unknown';
      readonly reason: 'missing-relation-component' | 'unresolved-env-substitution';
    };

type NormalizedRelation =
  | { readonly resolved: false }
  | {
      readonly resolved: true;
      readonly database: NormalizedComponent;
      readonly schema: NormalizedComponent;
      readonly identifier: NormalizedComponent;
    };

interface IndexedInventory {
  readonly complete: boolean;
  readonly sources: Map<string, NormalizedRelation>;
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt source relation drift input: ${detail}`
      : 'invalid dbt source relation drift input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidSourceId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ID_LENGTH && SOURCE_ID_RE.test(value);
}

function normalizeComponent(value: unknown): NormalizedComponent {
  if (value === undefined || value === null) {
    return { status: 'unknown', reason: 'missing-relation-component' };
  }
  if (typeof value !== 'string') {
    throw invalid('relation component must be a string');
  }
  if (value.length === 0 || value.trim().length === 0 || value.length > MAX_COMPONENT_LENGTH) {
    throw invalid('invalid relation component length');
  }
  if (UNRESOLVED_SUBSTITUTION_RE.test(value)) {
    return { status: 'unknown', reason: 'unresolved-env-substitution' };
  }
  return { status: 'resolved', value };
}

function normalizeSourceRecord(record: unknown): {
  readonly unique_id: string;
  readonly relation: NormalizedRelation;
} {
  if (!isPlainObject(record)) throw invalid('malformed source record');
  const { unique_id, resource_type, package_name, relation_resolved } = record;
  if (!isValidSourceId(unique_id)) throw invalid('invalid source unique_id');
  if (resource_type !== undefined && resource_type !== 'source') {
    throw invalid('invalid resource_type');
  }
  const packageSegment = unique_id.split('.')[1];
  if (package_name !== undefined) {
    if (typeof package_name !== 'string' || package_name !== packageSegment) {
      throw invalid('package_name does not match unique_id');
    }
  }
  if (relation_resolved !== undefined && typeof relation_resolved !== 'boolean') {
    throw invalid('invalid relation_resolved flag');
  }
  if (relation_resolved === false) {
    return { unique_id, relation: { resolved: false } };
  }
  return {
    unique_id,
    relation: {
      resolved: true,
      database: normalizeComponent(record['database']),
      schema: normalizeComponent(record['schema']),
      identifier: normalizeComponent(record['identifier']),
    },
  };
}

function indexInventory(inventory: unknown): IndexedInventory {
  if (!isPlainObject(inventory) || !Array.isArray(inventory['sources'])) {
    throw invalid('expected inventory sources array');
  }
  const { complete } = inventory;
  if (complete !== undefined && typeof complete !== 'boolean') {
    throw invalid('invalid complete flag');
  }
  const sources = inventory['sources'];
  if (sources.length > SOURCE_LIMIT) {
    throw invalid('source limit exceeded');
  }
  const index = new Map<string, NormalizedRelation>();
  for (const record of sources) {
    const normalized = normalizeSourceRecord(record);
    if (index.has(normalized.unique_id)) {
      throw new Error(`duplicate dbt source unique_id: ${normalized.unique_id}`);
    }
    index.set(normalized.unique_id, normalized.relation);
  }
  return { complete: complete !== false, sources: index };
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares caller-resolved effective dbt source relations for retained sources.
 * Reports only changed component names and source identities; never emits relation
 * or connection values, accesses a warehouse, interprets SQL, or claims data movement.
 */
export function compareDbtSourceRelationDrift(input: {
  readonly base: DbtSourceRelationInventory;
  readonly head: DbtSourceRelationInventory;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_RELATION_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceRelationDriftFinding[];
  readonly diagnostics: readonly DbtSourceRelationDriftDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);

  const findings: DbtSourceRelationDriftFinding[] = [];
  const diagnostics: DbtSourceRelationDriftDiagnostic[] = [];

  if (!base.complete || !head.complete) {
    if (!base.complete) {
      diagnostics.push({
        code: 'unknown-source-relation',
        side: 'base',
        reason: 'partial-catalog',
        evidenceLevel: 'model_inferred',
      });
    }
    if (!head.complete) {
      diagnostics.push({
        code: 'unknown-source-relation',
        side: 'head',
        reason: 'partial-catalog',
        evidenceLevel: 'model_inferred',
      });
    }
    return {
      validatorVersion: DBT_SOURCE_RELATION_DRIFT_VERSION,
      evidenceLevel: 'model_inferred',
      findings,
      diagnostics,
    };
  }

  for (const [sourceId, baseRelation] of base.sources) {
    const headRelation = head.sources.get(sourceId);
    if (!headRelation) continue;

    if (!baseRelation.resolved || !headRelation.resolved) {
      if (!baseRelation.resolved) {
        diagnostics.push({
          code: 'unknown-source-relation',
          side: 'base',
          source_id: sourceId,
          reason: 'unresolved-relation',
          evidenceLevel: 'model_inferred',
        });
      }
      if (!headRelation.resolved) {
        diagnostics.push({
          code: 'unknown-source-relation',
          side: 'head',
          source_id: sourceId,
          reason: 'unresolved-relation',
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    for (const component of RELATION_COMPONENTS) {
      const before = baseRelation[component];
      const after = headRelation[component];
      if (before.status !== 'resolved' || after.status !== 'resolved') {
        if (before.status !== 'resolved') {
          diagnostics.push({
            code: 'unknown-source-relation',
            side: 'base',
            source_id: sourceId,
            component,
            reason: before.reason,
            evidenceLevel: 'model_inferred',
          });
        }
        if (after.status !== 'resolved') {
          diagnostics.push({
            code: 'unknown-source-relation',
            side: 'head',
            source_id: sourceId,
            component,
            reason: after.reason,
            evidenceLevel: 'model_inferred',
          });
        }
        continue;
      }
      if (before.value !== after.value) {
        findings.push({
          code: 'relation-component-changed',
          source_id: sourceId,
          component,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) => compareId(a.source_id, b.source_id) || compareId(a.component, b.component),
  );
  diagnostics.sort(
    (a, b) =>
      compareId(a.source_id ?? '', b.source_id ?? '') ||
      compareId(a.side, b.side) ||
      compareId(a.component ?? '', b.component ?? '') ||
      compareId(a.reason, b.reason),
  );

  return {
    validatorVersion: DBT_SOURCE_RELATION_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
