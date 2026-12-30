import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export type HelmEnvObjectKind = 'ConfigMap' | 'Secret';
export type HelmEnvInventoryAuthority = 'authoritative' | 'non-authoritative';
export type HelmEnvReferenceOrigin = 'render' | 'external' | 'unknown';

export interface HelmEnvSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmEnvWorkloadRef {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmEnvSource;
}

export interface HelmEnvObjectInventoryEntry {
  readonly kind: HelmEnvObjectKind;
  readonly name: string;
  readonly namespace?: string;
  readonly keys: readonly string[];
  readonly source: HelmEnvSource;
}

export interface HelmEnvFromReference {
  readonly refType: 'envFrom';
  readonly targetKind: HelmEnvObjectKind;
  readonly targetName: string;
  readonly optional?: boolean;
  readonly origin?: HelmEnvReferenceOrigin;
}

export interface HelmEnvKeyReference {
  readonly refType: 'valueFrom';
  readonly envName: string;
  readonly targetKind: HelmEnvObjectKind;
  readonly targetName: string;
  readonly key: string;
  readonly optional?: boolean;
  readonly origin?: HelmEnvReferenceOrigin;
}

export type HelmEnvReference = HelmEnvFromReference | HelmEnvKeyReference;

export interface HelmContainerEnvSpec {
  readonly name: string;
  readonly references: readonly HelmEnvReference[];
}

export interface HelmWorkloadEnvSpec {
  readonly workload: HelmEnvWorkloadRef;
  readonly containers: readonly HelmContainerEnvSpec[];
}

export interface HelmEnvRenderSnapshot {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly authority: HelmEnvInventoryAuthority;
  readonly objects: readonly HelmEnvObjectInventoryEntry[];
  readonly workloads: readonly HelmWorkloadEnvSpec[];
}

export type HelmEnvFindingCode =
  'missing-object' | 'missing-key' | 'external-reference' | 'unknown-reference';

export interface HelmEnvFinding {
  readonly code: HelmEnvFindingCode;
  readonly workload: HelmEnvWorkloadRef;
  readonly container: string;
  readonly refType: 'envFrom' | 'valueFrom';
  readonly target: {
    readonly kind: HelmEnvObjectKind;
    readonly name: string;
    readonly namespace?: string;
  };
  readonly envName?: string;
  readonly key?: string;
  readonly optional: boolean;
  readonly origin: HelmEnvReferenceOrigin;
  readonly evidenceLevel: 'static_tool';
}

export type HelmEnvDiagnosticCode =
  'incomparable-render-context' | 'render-unavailable' | 'non-authoritative-inventory';

export interface HelmEnvDiagnostic {
  readonly code: HelmEnvDiagnosticCode;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmEnvCheckResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly authority: HelmEnvInventoryAuthority;
  readonly missingRequired: readonly HelmEnvFinding[];
  readonly preExistingMissing: readonly HelmEnvFinding[];
  readonly optionalMissing: readonly HelmEnvFinding[];
  readonly externalReferences: readonly HelmEnvFinding[];
  readonly unknownReferences: readonly HelmEnvFinding[];
  readonly diagnostics: readonly HelmEnvDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const OBJECT_KINDS = new Set<string>(['ConfigMap', 'Secret']);
const COMPLETENESS_VALUES = new Set<string>(['complete', 'incomplete', 'failed']);
const AUTHORITY_VALUES = new Set<string>(['authoritative', 'non-authoritative']);
const ORIGIN_VALUES = new Set<string>(['render', 'external', 'unknown']);
const FORBIDDEN_OBJECT_FIELDS = [
  'data',
  'stringData',
  'binaryData',
  'values',
  'value',
  'secret',
  'secretValue',
] as const;
const FORBIDDEN_REFERENCE_FIELDS = [
  'value',
  'secretValue',
  'data',
  'stringData',
  'binaryData',
] as const;

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const envKeyValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.-]{1,253}$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const hasOwn = (value: object, field: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, field);

function rejectForbiddenFields(value: object, fields: readonly string[]): void {
  for (const field of fields) {
    if (hasOwn(value, field)) throw new Error('invalid normalized input');
  }
}

function cleanSource(source: HelmEnvSource): HelmEnvSource {
  if (
    !source ||
    typeof source !== 'object' ||
    !pathValid(source.templatePath) ||
    !Number.isSafeInteger(source.documentIndex) ||
    source.documentIndex < 0
  ) {
    throw new Error('invalid normalized input');
  }
  return { templatePath: source.templatePath, documentIndex: source.documentIndex };
}

const documentKey = (source: HelmEnvSource): string =>
  JSON.stringify([source.templatePath, source.documentIndex]);

const objectIdentityKey = (
  kind: HelmEnvObjectKind,
  namespace: string | undefined,
  name: string,
): string => JSON.stringify([kind, namespace ?? null, name]);

const workloadIdentityKey = (workload: HelmEnvWorkloadRef): string =>
  JSON.stringify([workload.apiVersion, workload.kind, workload.namespace ?? null, workload.name]);

const findingIdentityKey = (finding: HelmEnvFinding): string =>
  JSON.stringify([
    finding.workload.apiVersion,
    finding.workload.kind,
    finding.workload.namespace ?? null,
    finding.workload.name,
    finding.container,
    finding.refType,
    finding.target.kind,
    finding.target.namespace ?? null,
    finding.target.name,
    finding.envName ?? null,
    finding.key ?? null,
    finding.origin,
    finding.optional,
  ]);

interface ValidatedSnapshot {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly authority: HelmEnvInventoryAuthority;
  readonly objects: Map<string, Set<string>>;
  readonly workloads: readonly {
    readonly workload: HelmEnvWorkloadRef;
    readonly containers: readonly {
      readonly name: string;
      readonly references: readonly HelmEnvReference[];
    }[];
  }[];
}

function validateSnapshot(snapshot: HelmEnvRenderSnapshot): ValidatedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !snapshot.chart ||
    !identifier(snapshot.chart.name) ||
    !identifier(snapshot.chart.version) ||
    !identifier(snapshot.renderRevision) ||
    !COMPLETENESS_VALUES.has(snapshot.completeness) ||
    !AUTHORITY_VALUES.has(snapshot.authority) ||
    !Array.isArray(snapshot.objects) ||
    snapshot.objects.length > LIMIT ||
    !Array.isArray(snapshot.workloads) ||
    snapshot.workloads.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  const seenDocuments = new Map<string, string>();
  const objects = new Map<string, Set<string>>();
  let keyCount = 0;

  for (const entry of snapshot.objects) {
    if (!entry || typeof entry !== 'object') throw new Error('invalid normalized input');
    rejectForbiddenFields(entry, FORBIDDEN_OBJECT_FIELDS);
    if (
      !OBJECT_KINDS.has(entry.kind) ||
      !identifier(entry.name) ||
      (entry.namespace !== undefined && !identifier(entry.namespace)) ||
      !Array.isArray(entry.keys) ||
      entry.keys.length > LIMIT
    ) {
      throw new Error('invalid normalized input');
    }
    const source = cleanSource(entry.source);
    const docKey = documentKey(source);
    const idKey = objectIdentityKey(entry.kind, entry.namespace, entry.name);
    const resourceId = JSON.stringify(['v1', entry.kind, entry.namespace ?? null, entry.name]);
    const priorDoc = seenDocuments.get(docKey);
    if (priorDoc !== undefined && priorDoc !== resourceId) {
      throw new Error('invalid normalized input');
    }
    if (objects.has(idKey)) throw new Error('invalid normalized input');
    seenDocuments.set(docKey, resourceId);

    keyCount += entry.keys.length;
    if (keyCount > LIMIT) throw new Error('invalid normalized input');
    const keySet = new Set<string>();
    for (const key of entry.keys) {
      if (!envKeyValid(key)) throw new Error('invalid normalized input');
      keySet.add(key);
    }
    objects.set(idKey, keySet);
  }

  const seenWorkloads = new Set<string>();
  let referenceCount = 0;
  const workloads: ValidatedSnapshot['workloads'][number][] = [];

  for (const item of snapshot.workloads) {
    if (
      !item ||
      typeof item !== 'object' ||
      !item.workload ||
      typeof item.workload !== 'object' ||
      !Array.isArray(item.containers) ||
      item.containers.length > LIMIT
    ) {
      throw new Error('invalid normalized input');
    }
    const raw = item.workload;
    if (
      !identifier(raw.apiVersion) ||
      !identifier(raw.kind) ||
      !identifier(raw.name) ||
      (raw.namespace !== undefined && !identifier(raw.namespace))
    ) {
      throw new Error('invalid normalized input');
    }
    const source = cleanSource(raw.source);
    const workload: HelmEnvWorkloadRef = {
      apiVersion: raw.apiVersion,
      kind: raw.kind,
      name: raw.name,
      ...(raw.namespace === undefined ? {} : { namespace: raw.namespace }),
      source,
    };
    const docKey = documentKey(source);
    const idKey = workloadIdentityKey(workload);
    const priorDoc = seenDocuments.get(docKey);
    if (priorDoc !== undefined && priorDoc !== idKey) {
      throw new Error('invalid normalized input');
    }
    if (seenWorkloads.has(idKey)) throw new Error('invalid normalized input');
    seenDocuments.set(docKey, idKey);
    seenWorkloads.add(idKey);

    const seenContainers = new Set<string>();
    const containers: ValidatedSnapshot['workloads'][number]['containers'][number][] = [];

    for (const container of item.containers) {
      if (
        !container ||
        typeof container !== 'object' ||
        !identifier(container.name) ||
        seenContainers.has(container.name) ||
        !Array.isArray(container.references) ||
        container.references.length > LIMIT
      ) {
        throw new Error('invalid normalized input');
      }
      seenContainers.add(container.name);

      referenceCount += container.references.length;
      if (referenceCount > LIMIT) throw new Error('invalid normalized input');

      const references: HelmEnvReference[] = [];
      for (const ref of container.references) {
        if (!ref || typeof ref !== 'object') throw new Error('invalid normalized input');
        rejectForbiddenFields(ref, FORBIDDEN_REFERENCE_FIELDS);
        if (
          !OBJECT_KINDS.has(ref.targetKind) ||
          !identifier(ref.targetName) ||
          (ref.optional !== undefined && typeof ref.optional !== 'boolean') ||
          (ref.origin !== undefined && !ORIGIN_VALUES.has(ref.origin))
        ) {
          throw new Error('invalid normalized input');
        }
        const optional = ref.optional ?? false;
        const origin = ref.origin ?? 'render';
        if (ref.refType === 'envFrom') {
          references.push({
            refType: 'envFrom',
            targetKind: ref.targetKind,
            targetName: ref.targetName,
            optional,
            origin,
          });
        } else if (ref.refType === 'valueFrom') {
          if (!envKeyValid(ref.envName) || !envKeyValid(ref.key)) {
            throw new Error('invalid normalized input');
          }
          references.push({
            refType: 'valueFrom',
            envName: ref.envName,
            targetKind: ref.targetKind,
            targetName: ref.targetName,
            key: ref.key,
            optional,
            origin,
          });
        } else {
          throw new Error('invalid normalized input');
        }
      }
      containers.push({ name: container.name, references });
    }
    workloads.push({ workload, containers });
  }

  return {
    chart: { name: snapshot.chart.name, version: snapshot.chart.version },
    renderRevision: snapshot.renderRevision,
    completeness: snapshot.completeness,
    authority: snapshot.authority,
    objects,
    workloads,
  };
}

function evaluateSnapshot(snapshot: ValidatedSnapshot) {
  const missingRequired: HelmEnvFinding[] = [];
  const optionalMissing: HelmEnvFinding[] = [];
  const externalReferences: HelmEnvFinding[] = [];
  const unknownReferences: HelmEnvFinding[] = [];

  for (const { workload, containers } of snapshot.workloads) {
    for (const container of containers) {
      for (const ref of container.references) {
        const origin = ref.origin ?? 'render';
        const optional = ref.optional ?? false;
        const target = {
          kind: ref.targetKind,
          name: ref.targetName,
          ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
        };
        const base = {
          workload,
          container: container.name,
          refType: ref.refType,
          target,
          ...(ref.refType === 'valueFrom' ? { envName: ref.envName, key: ref.key } : {}),
          optional,
          origin,
          evidenceLevel: 'static_tool' as const,
        };

        if (origin === 'external') {
          externalReferences.push({ code: 'external-reference', ...base });
          continue;
        }
        if (origin === 'unknown') {
          unknownReferences.push({ code: 'unknown-reference', ...base });
          continue;
        }

        const keys = snapshot.objects.get(
          objectIdentityKey(ref.targetKind, workload.namespace, ref.targetName),
        );
        if (!keys) {
          const finding: HelmEnvFinding = { code: 'missing-object', ...base };
          if (optional) optionalMissing.push(finding);
          else missingRequired.push(finding);
          continue;
        }
        if (ref.refType === 'valueFrom' && !keys.has(ref.key)) {
          const finding: HelmEnvFinding = { code: 'missing-key', ...base };
          if (optional) optionalMissing.push(finding);
          else missingRequired.push(finding);
        }
      }
    }
  }

  const sortFindings = (items: HelmEnvFinding[]) =>
    items.sort((a, b) => compare(findingIdentityKey(a), findingIdentityKey(b)));

  return {
    missingRequired: sortFindings(missingRequired),
    optionalMissing: sortFindings(optionalMissing),
    externalReferences: sortFindings(externalReferences),
    unknownReferences: sortFindings(unknownReferences),
  };
}

/** Checks normalized workload environment references against ConfigMap and Secret metadata from the same render. */
export function checkHelmEnvReferences(input: {
  readonly render: HelmEnvRenderSnapshot;
  readonly baseline?: HelmEnvRenderSnapshot;
  readonly renderContext?: { readonly before: string; readonly after: string };
}): HelmEnvCheckResult {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const render = validateSnapshot(input.render);
  const baseline = input.baseline === undefined ? undefined : validateSnapshot(input.baseline);

  if (baseline !== undefined) {
    if (
      !input.renderContext ||
      !identifier(input.renderContext.before) ||
      !identifier(input.renderContext.after) ||
      baseline.chart.name !== render.chart.name
    ) {
      throw new Error('invalid normalized input');
    }
  }

  const empty = (diagnostics: HelmEnvDiagnostic[]): HelmEnvCheckResult => ({
    chart: render.chart,
    renderRevision: render.renderRevision,
    completeness: render.completeness,
    authority: render.authority,
    missingRequired: [],
    preExistingMissing: [],
    optionalMissing: [],
    externalReferences: [],
    unknownReferences: [],
    diagnostics,
    evidenceCeiling: 'static_tool',
  });

  if (
    baseline !== undefined &&
    input.renderContext &&
    input.renderContext.before !== input.renderContext.after
  ) {
    return empty([{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }]);
  }

  const diagnostics: HelmEnvDiagnostic[] = [];
  if (
    render.completeness !== 'complete' ||
    (baseline !== undefined && baseline.completeness !== 'complete')
  ) {
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });
  }
  if (
    render.authority !== 'authoritative' ||
    (baseline !== undefined && baseline.authority !== 'authoritative')
  ) {
    diagnostics.push({ code: 'non-authoritative-inventory', evidenceLevel: 'static_tool' });
  }
  if (diagnostics.length > 0) return empty(diagnostics);

  const current = evaluateSnapshot(render);
  if (baseline === undefined) {
    return {
      chart: render.chart,
      renderRevision: render.renderRevision,
      completeness: render.completeness,
      authority: render.authority,
      missingRequired: current.missingRequired,
      preExistingMissing: [],
      optionalMissing: current.optionalMissing,
      externalReferences: current.externalReferences,
      unknownReferences: current.unknownReferences,
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    };
  }

  const prior = evaluateSnapshot(baseline);
  const priorMissingKeys = new Set(prior.missingRequired.map(findingIdentityKey));
  const missingRequired: HelmEnvFinding[] = [];
  const preExistingMissing: HelmEnvFinding[] = [];
  for (const finding of current.missingRequired) {
    if (priorMissingKeys.has(findingIdentityKey(finding))) {
      preExistingMissing.push(finding);
    } else {
      missingRequired.push(finding);
    }
  }

  return {
    chart: render.chart,
    renderRevision: render.renderRevision,
    completeness: render.completeness,
    authority: render.authority,
    missingRequired,
    preExistingMissing,
    optionalMissing: current.optionalMissing,
    externalReferences: current.externalReferences,
    unknownReferences: current.unknownReferences,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
