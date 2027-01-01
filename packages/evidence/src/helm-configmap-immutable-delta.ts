import { createHash } from 'node:crypto';
import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS = {
  maxTemplates: 10_000,
  maxDocuments: 10_000,
  maxKeysPerConfigMap: 1_000,
  maxTotalKeys: 50_000,
  maxValueLength: 1_048_576,
  maxTotalValueBytes: 16_777_216,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

export interface HelmConfigMapSourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmConfigMapResourceIdentity {
  readonly apiVersion: 'v1';
  readonly kind: 'ConfigMap';
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmConfigMapRenderTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}

export interface HelmConfigMapRenderObservation {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmConfigMapRenderTemplate[];
}

export interface HelmConfigMapImmutableDeltaInput {
  readonly before: HelmConfigMapRenderObservation;
  readonly after: HelmConfigMapRenderObservation;
  readonly renderContext: {
    readonly before: string;
    readonly after: string;
  };
}

export interface HelmConfigMapKeyDiff {
  readonly addedKeys: readonly string[];
  readonly removedKeys: readonly string[];
  readonly changedKeys: readonly string[];
}

export interface HelmConfigMapImmutablePayloadFinding {
  readonly code: 'immutable-payload-change';
  readonly resource: HelmConfigMapResourceIdentity;
  readonly beforeSource: HelmConfigMapSourceLocation;
  readonly afterSource: HelmConfigMapSourceLocation;
  readonly data: HelmConfigMapKeyDiff;
  readonly binaryData: HelmConfigMapKeyDiff;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmConfigMapImmutableFlagRemovedFinding {
  readonly code: 'immutable-flag-removed';
  readonly resource: HelmConfigMapResourceIdentity;
  readonly beforeSource: HelmConfigMapSourceLocation;
  readonly afterSource: HelmConfigMapSourceLocation;
  readonly beforeImmutable: true;
  readonly afterImmutable: false | null;
  readonly evidenceLevel: 'static_tool';
}

export type HelmConfigMapImmutableDeltaFinding =
  HelmConfigMapImmutablePayloadFinding | HelmConfigMapImmutableFlagRemovedFinding;

export type HelmConfigMapImmutableDeltaDiagnostic =
  | {
      readonly code: 'render-incomplete' | 'render-failed';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: null;
    }
  | {
      readonly code: 'incomparable-render-context';
      readonly side: 'both';
      readonly evidenceLevel: null;
    }
  | {
      readonly code: 'duplicate-identity';
      readonly side: 'before' | 'after';
      readonly resource: HelmConfigMapResourceIdentity;
      readonly sources: readonly HelmConfigMapSourceLocation[];
      readonly evidenceLevel: null;
    }
  | {
      readonly code: 'malformed-configmap';
      readonly side: 'before' | 'after';
      readonly resource: HelmConfigMapResourceIdentity;
      readonly source: HelmConfigMapSourceLocation;
      readonly evidenceLevel: null;
    };

export interface HelmConfigMapImmutableDeltaResult {
  readonly chart: {
    readonly name: string;
    readonly beforeVersion: string;
    readonly afterVersion: string;
  };
  readonly renderRevision: {
    readonly before: string;
    readonly after: string;
  };
  readonly completeness: {
    readonly before: HelmRenderCompleteness;
    readonly after: HelmRenderCompleteness;
  };
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmConfigMapImmutableDeltaFinding[];
  readonly diagnostics: readonly HelmConfigMapImmutableDeltaDiagnostic[];
  readonly evidenceCeiling: 'static_tool' | null;
}

const INVALID_INPUT = 'invalid normalized input';
const RESOURCE_LIMIT = 'resource limit';

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const keyName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,253}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (a: HelmConfigMapSourceLocation, b: HelmConfigMapSourceLocation): number =>
  compareText(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareIdentities = (
  a: HelmConfigMapResourceIdentity,
  b: HelmConfigMapResourceIdentity,
): number =>
  compareText(a.apiVersion, b.apiVersion) ||
  compareText(a.kind, b.kind) ||
  (a.namespace === undefined ? 0 : 1) - (b.namespace === undefined ? 0 : 1) ||
  compareText(a.namespace ?? '', b.namespace ?? '') ||
  compareText(a.name, b.name);

const identityKey = (resource: HelmConfigMapResourceIdentity): string =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.namespace ?? null, resource.name]);

const digestValue = (section: 'data' | 'binaryData', value: string): string =>
  createHash('sha256').update(`${section}\0`).update(value, 'utf8').digest('hex');

interface NormalizedConfigMap {
  readonly resource: HelmConfigMapResourceIdentity;
  readonly source: HelmConfigMapSourceLocation;
  readonly immutable: boolean | undefined;
  readonly dataDigests: ReadonlyMap<string, string>;
  readonly binaryDataDigests: ReadonlyMap<string, string>;
}

interface ParsedObservation {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly byIdentity: ReadonlyMap<string, NormalizedConfigMap>;
  readonly duplicates: ReadonlySet<string>;
  readonly malformed: ReadonlySet<string>;
  readonly diagnostics: readonly HelmConfigMapImmutableDeltaDiagnostic[];
}

function validateObservationEnvelope(observation: unknown): HelmConfigMapRenderObservation {
  if (
    !isRecord(observation) ||
    !isRecord(observation.chart) ||
    !identifier(observation.chart.name) ||
    !identifier(observation.chart.version) ||
    !identifier(observation.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(String(observation.completeness)) ||
    !Array.isArray(observation.templates) ||
    observation.templates.length > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxTemplates
  ) {
    throw new Error(INVALID_INPUT);
  }

  const seenPaths = new Set<string>();
  let totalDocuments = 0;
  for (const template of observation.templates) {
    if (
      !isRecord(template) ||
      !pathValid(template.path) ||
      seenPaths.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxDocuments
    ) {
      fail();
    }
    seenPaths.add(template.path);
    totalDocuments += template.documents.length;
    if (totalDocuments > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxDocuments) fail();
  }

  return observation as unknown as HelmConfigMapRenderObservation;
}

function parsePayloadSection(
  rawSection: unknown,
  section: 'data' | 'binaryData',
  counters: { totalKeys: number; totalBytes: number },
): Map<string, string> | null {
  const result = new Map<string, string>();
  if (rawSection === undefined || rawSection === null) return result;
  if (!isRecord(rawSection)) return null;
  const entries = Object.entries(rawSection);
  if (entries.length > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxKeysPerConfigMap) {
    throw new Error(RESOURCE_LIMIT);
  }
  counters.totalKeys += entries.length;
  if (counters.totalKeys > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxTotalKeys) {
    throw new Error(RESOURCE_LIMIT);
  }
  for (const [key, value] of entries) {
    if (!keyName(key) || typeof value !== 'string') return null;
    if (value.length > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxValueLength) {
      throw new Error(RESOURCE_LIMIT);
    }
    const byteLength = Buffer.byteLength(value, 'utf8');
    if (byteLength > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxValueLength) {
      throw new Error(RESOURCE_LIMIT);
    }
    counters.totalBytes += byteLength;
    if (counters.totalBytes > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxTotalValueBytes) {
      throw new Error(RESOURCE_LIMIT);
    }
    result.set(key, digestValue(section, value));
  }
  return result;
}

function extractConfigMaps(
  observation: HelmConfigMapRenderObservation,
  side: 'before' | 'after',
): ParsedObservation {
  const chart = { name: observation.chart.name, version: observation.chart.version };
  const byIdentity = new Map<string, NormalizedConfigMap>();
  const sourcesByIdentity = new Map<
    string,
    { resource: HelmConfigMapResourceIdentity; sources: HelmConfigMapSourceLocation[] }
  >();
  const malformed = new Set<string>();
  const diagnostics: HelmConfigMapImmutableDeltaDiagnostic[] = [];
  const counters = { totalKeys: 0, totalBytes: 0 };

  const addDiagnostic = (diagnostic: HelmConfigMapImmutableDeltaDiagnostic): void => {
    if (diagnostics.length >= HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxDiagnostics) {
      throw new Error(RESOURCE_LIMIT);
    }
    diagnostics.push(diagnostic);
  };

  for (const template of observation.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;
      if (own(doc, 'apiVersion') !== 'v1' || own(doc, 'kind') !== 'ConfigMap') continue;
      const metadata = own(doc, 'metadata');
      if (!isRecord(metadata)) continue;
      const name = own(metadata, 'name');
      const namespace = own(metadata, 'namespace');
      if (!identifier(name) || (namespace !== undefined && !identifier(namespace))) continue;

      const resource: HelmConfigMapResourceIdentity = {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        name,
        ...(namespace === undefined ? {} : { namespace }),
      };
      const source: HelmConfigMapSourceLocation = {
        templatePath: template.path,
        documentIndex,
      };
      const id = identityKey(resource);

      const tracked = sourcesByIdentity.get(id);
      if (tracked) {
        tracked.sources.push(source);
      } else {
        sourcesByIdentity.set(id, { resource, sources: [source] });
      }

      const rawImmutable = own(doc, 'immutable');
      if (rawImmutable !== undefined && typeof rawImmutable !== 'boolean') {
        malformed.add(id);
        addDiagnostic({
          code: 'malformed-configmap',
          side,
          resource,
          source,
          evidenceLevel: null,
        });
        continue;
      }

      const dataDigests = parsePayloadSection(own(doc, 'data'), 'data', counters);
      if (dataDigests === null) {
        malformed.add(id);
        addDiagnostic({
          code: 'malformed-configmap',
          side,
          resource,
          source,
          evidenceLevel: null,
        });
        continue;
      }

      const binaryDataDigests = parsePayloadSection(own(doc, 'binaryData'), 'binaryData', counters);
      if (binaryDataDigests === null) {
        malformed.add(id);
        addDiagnostic({
          code: 'malformed-configmap',
          side,
          resource,
          source,
          evidenceLevel: null,
        });
        continue;
      }

      if (!byIdentity.has(id)) {
        byIdentity.set(id, {
          resource,
          source,
          immutable: rawImmutable,
          dataDigests,
          binaryDataDigests,
        });
      }
    }
  }

  const duplicates = new Set<string>();
  for (const [id, entry] of sourcesByIdentity) {
    if (entry.sources.length <= 1) continue;
    duplicates.add(id);
    addDiagnostic({
      code: 'duplicate-identity',
      side,
      resource: entry.resource,
      sources: [...entry.sources].sort(compareLocations),
      evidenceLevel: null,
    });
  }

  return {
    chart,
    renderRevision: observation.renderRevision,
    completeness: observation.completeness,
    byIdentity,
    duplicates,
    malformed,
    diagnostics,
  };
}

function diffKeyDigests(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): HelmConfigMapKeyDiff {
  const addedKeys: string[] = [];
  const removedKeys: string[] = [];
  const changedKeys: string[] = [];

  for (const key of before.keys()) {
    if (!after.has(key)) removedKeys.push(key);
    else if (before.get(key) !== after.get(key)) changedKeys.push(key);
  }
  for (const key of after.keys()) {
    if (!before.has(key)) addedKeys.push(key);
  }

  addedKeys.sort(compareText);
  removedKeys.sort(compareText);
  changedKeys.sort(compareText);
  return { addedKeys, removedKeys, changedKeys };
}

const hasKeyDiff = (diff: HelmConfigMapKeyDiff): boolean =>
  diff.addedKeys.length > 0 || diff.removedKeys.length > 0 || diff.changedKeys.length > 0;

function compareDiagnostics(
  a: HelmConfigMapImmutableDeltaDiagnostic,
  b: HelmConfigMapImmutableDeltaDiagnostic,
): number {
  const sideOrder = (d: HelmConfigMapImmutableDeltaDiagnostic) =>
    d.side === 'before' ? 0 : d.side === 'after' ? 1 : 2;
  const sideDiff = sideOrder(a) - sideOrder(b);
  if (sideDiff !== 0) return sideDiff;
  const codeDiff = compareText(a.code, b.code);
  if (codeDiff !== 0) return codeDiff;
  const aRes = 'resource' in a ? a.resource : undefined;
  const bRes = 'resource' in b ? b.resource : undefined;
  if (!aRes && !bRes) return 0;
  if (!aRes) return -1;
  if (!bRes) return 1;
  return compareIdentities(aRes, bRes);
}

/**
 * Finds retained rendered `v1` ConfigMaps whose previous `immutable: true`
 * flag prevents an in-place update or whose `immutable` flag would be removed.
 *
 * Operates strictly offline on bounded caller-decoded Helm render observations.
 * Does not execute Helm, infer rollout strategy, contact a cluster, or claim
 * an actual upgrade failed. Assigns `static_tool` only when both observations
 * are complete, comparable, and free of duplicate/malformed entries for the
 * reported resource.
 */
export function compareHelmConfigMapImmutableDelta(
  input: HelmConfigMapImmutableDeltaInput,
): HelmConfigMapImmutableDeltaResult {
  if (!isRecord(input) || !isRecord(input.renderContext)) fail();
  if (!identifier(input.renderContext.before) || !identifier(input.renderContext.after)) fail();

  const beforeObs = validateObservationEnvelope(input.before);
  const afterObs = validateObservationEnvelope(input.after);
  if (beforeObs.chart.name !== afterObs.chart.name) fail();

  const chart = {
    name: beforeObs.chart.name,
    beforeVersion: beforeObs.chart.version,
    afterVersion: afterObs.chart.version,
  };
  const renderRevision = {
    before: beforeObs.renderRevision,
    after: afterObs.renderRevision,
  };
  const completeness = {
    before: beforeObs.completeness,
    after: afterObs.completeness,
  };

  if (input.renderContext.before !== input.renderContext.after) {
    return {
      chart,
      renderRevision,
      completeness,
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomparable-render-context', side: 'both', evidenceLevel: null }],
      evidenceCeiling: null,
    };
  }

  const renderDiagnostics: HelmConfigMapImmutableDeltaDiagnostic[] = [];
  if (beforeObs.completeness !== 'complete') {
    renderDiagnostics.push({
      code: beforeObs.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
      side: 'before',
      evidenceLevel: null,
    });
  }
  if (afterObs.completeness !== 'complete') {
    renderDiagnostics.push({
      code: afterObs.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
      side: 'after',
      evidenceLevel: null,
    });
  }
  if (renderDiagnostics.length > 0) {
    return {
      chart,
      renderRevision,
      completeness,
      status: 'inconclusive',
      findings: [],
      diagnostics: renderDiagnostics,
      evidenceCeiling: null,
    };
  }

  const before = extractConfigMaps(beforeObs, 'before');
  const after = extractConfigMaps(afterObs, 'after');

  const findings: HelmConfigMapImmutableDeltaFinding[] = [];
  const diagnostics: HelmConfigMapImmutableDeltaDiagnostic[] = [
    ...before.diagnostics,
    ...after.diagnostics,
  ];
  if (diagnostics.length > HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxDiagnostics) {
    throw new Error(RESOURCE_LIMIT);
  }

  const addFinding = (finding: HelmConfigMapImmutableDeltaFinding): void => {
    if (findings.length >= HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxFindings) {
      throw new Error(RESOURCE_LIMIT);
    }
    findings.push(finding);
  };

  for (const [id, beforeMap] of before.byIdentity) {
    if (before.duplicates.has(id) || after.duplicates.has(id)) continue;
    if (before.malformed.has(id) || after.malformed.has(id)) continue;
    const afterMap = after.byIdentity.get(id);
    if (!afterMap) continue;
    if (beforeMap.immutable !== true) continue;

    if (afterMap.immutable !== true) {
      addFinding({
        code: 'immutable-flag-removed',
        resource: beforeMap.resource,
        beforeSource: beforeMap.source,
        afterSource: afterMap.source,
        beforeImmutable: true,
        afterImmutable: afterMap.immutable === false ? false : null,
        evidenceLevel: 'static_tool',
      });
    }

    const dataDiff = diffKeyDigests(beforeMap.dataDigests, afterMap.dataDigests);
    const binaryDataDiff = diffKeyDigests(beforeMap.binaryDataDigests, afterMap.binaryDataDigests);
    if (hasKeyDiff(dataDiff) || hasKeyDiff(binaryDataDiff)) {
      addFinding({
        code: 'immutable-payload-change',
        resource: beforeMap.resource,
        beforeSource: beforeMap.source,
        afterSource: afterMap.source,
        data: dataDiff,
        binaryData: binaryDataDiff,
        evidenceLevel: 'static_tool',
      });
    }
  }

  findings.sort((a, b) => compareIdentities(a.resource, b.resource) || compareText(a.code, b.code));
  diagnostics.sort(compareDiagnostics);

  return {
    chart,
    renderRevision,
    completeness,
    status: 'complete',
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
