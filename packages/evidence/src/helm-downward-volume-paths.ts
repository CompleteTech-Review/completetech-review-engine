import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_DOWNWARD_PATH_LIMITS = {
  maxTemplates: 10_000,
  maxDocuments: 10_000,
  maxVolumesPerWorkload: 512,
  maxSourcesPerVolume: 512,
  maxItemsPerSource: 500,
  maxTotalItems: 50_000,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

export interface HelmDownwardPathLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmDownwardWorkloadIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmDownwardPathLocation;
}

export interface HelmDownwardItemPosition {
  /** Index in projected.sources; direct downwardAPI volumes use zero. */
  readonly sourceIndex: number;
  readonly itemIndex: number;
}

export interface HelmDownwardPathFinding {
  readonly code: 'duplicate-path' | 'file-directory-prefix';
  readonly evidenceLevel: 'static_tool';
  readonly workload: HelmDownwardWorkloadIdentity;
  readonly volume: { readonly name: string; readonly index: number };
  readonly firstItem: HelmDownwardItemPosition;
  readonly secondItem: HelmDownwardItemPosition;
}

export type HelmDownwardPathDiagnostic =
  | { readonly code: 'render-unavailable'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code: 'unresolved-workload-identity';
      readonly evidenceLevel: 'static_tool';
      readonly workloadSource: HelmDownwardPathLocation;
    }
  | {
      readonly code: 'unresolved-downward-source';
      readonly evidenceLevel: 'static_tool';
      readonly workloadSource: HelmDownwardPathLocation;
      readonly volumeIndex: number | null;
    }
  | {
      readonly code: 'invalid-downward-path';
      readonly evidenceLevel: 'static_tool';
      readonly workload: HelmDownwardWorkloadIdentity;
      readonly volume: { readonly name: string; readonly index: number };
      readonly sourceIndex: number;
      readonly itemIndex: number;
    };

export interface HelmDownwardPathResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmDownwardPathFinding[];
  readonly diagnostics: readonly HelmDownwardPathDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

type RecordValue = Record<string, unknown>;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const templatePathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const isRecord = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (value: RecordValue, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sourceKey = (source: HelmDownwardPathLocation): string =>
  JSON.stringify([source.templatePath, source.documentIndex]);

function normalizedPath(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 512 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    return undefined;
  const segments = value.split('/');
  if (segments.includes('..')) return undefined;
  const normalized = segments.filter((segment) => segment !== '' && segment !== '.').join('/');
  return normalized || undefined;
}

function podSpec(doc: RecordValue, apiVersion: string, kind: string): RecordValue | undefined {
  if (apiVersion === 'v1' && kind === 'Pod') {
    const spec = own(doc, 'spec');
    return isRecord(spec) ? spec : undefined;
  }
  if (
    (apiVersion === 'apps/v1' &&
      ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(kind)) ||
    (apiVersion === 'batch/v1' && kind === 'Job')
  ) {
    const spec = own(doc, 'spec');
    const template = isRecord(spec) ? own(spec, 'template') : undefined;
    const child = isRecord(template) ? own(template, 'spec') : undefined;
    return isRecord(child) ? child : undefined;
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    const spec = own(doc, 'spec');
    const jobTemplate = isRecord(spec) ? own(spec, 'jobTemplate') : undefined;
    const jobSpec = isRecord(jobTemplate) ? own(jobTemplate, 'spec') : undefined;
    const template = isRecord(jobSpec) ? own(jobSpec, 'template') : undefined;
    const child = isRecord(template) ? own(template, 'spec') : undefined;
    return isRecord(child) ? child : undefined;
  }
  return undefined;
}

function positionKey(position: HelmDownwardItemPosition): string {
  return `${String(position.sourceIndex).padStart(6, '0')}:${String(position.itemIndex).padStart(6, '0')}`;
}

/** Checks normalized rendered Helm documents for colliding downwardAPI file paths. */
export function checkHelmDownwardVolumePaths(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly { readonly path: string; readonly documents: readonly unknown[] }[];
}): HelmDownwardPathResult {
  if (
    !isRecord(input) ||
    !isRecord(input.chart) ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_DOWNWARD_PATH_LIMITS.maxTemplates
  )
    throw new Error('invalid normalized input');

  const templates = input.templates as readonly {
    readonly path: string;
    readonly documents: readonly unknown[];
  }[];
  let documentCount = 0;
  const seenTemplates = new Set<string>();
  for (const template of templates) {
    if (
      !isRecord(template) ||
      !templatePathValid(template.path) ||
      seenTemplates.has(template.path) ||
      !Array.isArray(template.documents)
    )
      throw new Error('invalid normalized input');
    seenTemplates.add(template.path);
    documentCount += template.documents.length;
    if (documentCount > HELM_DOWNWARD_PATH_LIMITS.maxDocuments)
      throw new Error('invalid normalized input');
  }

  const chart = { name: input.chart.name, version: input.chart.version };
  const base = {
    chart,
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    evidenceCeiling: 'static_tool' as const,
  };
  if (input.completeness !== 'complete') {
    return {
      ...base,
      findings: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
    };
  }

  const findings: HelmDownwardPathFinding[] = [];
  const diagnostics: HelmDownwardPathDiagnostic[] = [];
  let totalItems = 0;
  const pushDiagnostic = (diagnostic: HelmDownwardPathDiagnostic) => {
    if (diagnostics.length >= HELM_DOWNWARD_PATH_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const pushFinding = (finding: HelmDownwardPathFinding) => {
    if (findings.length >= HELM_DOWNWARD_PATH_LIMITS.maxFindings) throw new Error('resource limit');
    findings.push(finding);
  };

  templates.forEach((template) => {
    template.documents.forEach((rawDoc, documentIndex) => {
      if (!isRecord(rawDoc)) return;
      const apiVersion = own(rawDoc, 'apiVersion');
      const kind = own(rawDoc, 'kind');
      if (!identifier(apiVersion) || !identifier(kind)) return;
      const spec = podSpec(rawDoc, apiVersion, kind);
      if (!spec) return;
      const metadata = own(rawDoc, 'metadata');
      const name = isRecord(metadata) ? own(metadata, 'name') : undefined;
      const namespace = isRecord(metadata) ? own(metadata, 'namespace') : undefined;
      const workloadSource = { templatePath: template.path, documentIndex };
      if (!identifier(name) || (namespace !== undefined && !identifier(namespace))) {
        pushDiagnostic({
          code: 'unresolved-workload-identity',
          evidenceLevel: 'static_tool',
          workloadSource,
        });
        return;
      }
      const workload: HelmDownwardWorkloadIdentity = {
        apiVersion,
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
        source: workloadSource,
      };
      const rawVolumes = own(spec, 'volumes');
      if (rawVolumes === undefined) return;
      if (!Array.isArray(rawVolumes)) {
        pushDiagnostic({
          code: 'unresolved-downward-source',
          evidenceLevel: 'static_tool',
          workloadSource,
          volumeIndex: null,
        });
        return;
      }
      if (rawVolumes.length > HELM_DOWNWARD_PATH_LIMITS.maxVolumesPerWorkload)
        throw new Error('resource limit');
      rawVolumes.forEach((rawVolume, volumeIndex) => {
        if (!isRecord(rawVolume)) return;
        const direct = own(rawVolume, 'downwardAPI');
        const projected = own(rawVolume, 'projected');
        if (!identifier(own(rawVolume, 'name'))) {
          if (direct !== undefined || projected !== undefined) {
            pushDiagnostic({
              code: 'unresolved-downward-source',
              evidenceLevel: 'static_tool',
              workloadSource,
              volumeIndex,
            });
          }
          return;
        }
        const volumeName = own(rawVolume, 'name') as string;
        let sourceBlocks: unknown[];
        if (direct !== undefined) {
          sourceBlocks = [direct];
        } else if (projected !== undefined) {
          if (!isRecord(projected) || !Array.isArray(own(projected, 'sources'))) {
            pushDiagnostic({
              code: 'unresolved-downward-source',
              evidenceLevel: 'static_tool',
              workloadSource,
              volumeIndex,
            });
            return;
          }
          sourceBlocks = own(projected, 'sources') as unknown[];
          if (sourceBlocks.length > HELM_DOWNWARD_PATH_LIMITS.maxSourcesPerVolume)
            throw new Error('resource limit');
        } else {
          return;
        }
        const volume = { name: volumeName, index: volumeIndex };
        const entries: { path: string; position: HelmDownwardItemPosition }[] = [];
        sourceBlocks.forEach((block, sourceIndex) => {
          if (!isRecord(block)) {
            pushDiagnostic({
              code: 'unresolved-downward-source',
              evidenceLevel: 'static_tool',
              workloadSource,
              volumeIndex,
            });
            return;
          }
          const down = direct !== undefined ? block : own(block, 'downwardAPI');
          if (down === undefined) return;
          if (!isRecord(down)) {
            pushDiagnostic({
              code: 'unresolved-downward-source',
              evidenceLevel: 'static_tool',
              workloadSource,
              volumeIndex,
            });
            return;
          }
          const rawItems = own(down, 'items');
          if (!Array.isArray(rawItems)) {
            pushDiagnostic({
              code: 'unresolved-downward-source',
              evidenceLevel: 'static_tool',
              workloadSource,
              volumeIndex,
            });
            return;
          }
          if (rawItems.length > HELM_DOWNWARD_PATH_LIMITS.maxItemsPerSource)
            throw new Error('resource limit');
          totalItems += rawItems.length;
          if (totalItems > HELM_DOWNWARD_PATH_LIMITS.maxTotalItems)
            throw new Error('resource limit');
          rawItems.forEach((rawItem, itemIndex) => {
            const path = isRecord(rawItem) ? normalizedPath(own(rawItem, 'path')) : undefined;
            if (path === undefined) {
              pushDiagnostic({
                code: 'invalid-downward-path',
                evidenceLevel: 'static_tool',
                workload,
                volume,
                sourceIndex,
                itemIndex,
              });
              return;
            }
            entries.push({ path, position: { sourceIndex, itemIndex } });
          });
        });

        const byPath = new Map<string, HelmDownwardItemPosition[]>();
        for (const entry of entries) {
          const group = byPath.get(entry.path);
          if (group) group.push(entry.position);
          else byPath.set(entry.path, [entry.position]);
        }
        for (const [path, positions] of byPath) {
          positions.sort((a, b) => compare(positionKey(a), positionKey(b)));
          for (let left = 0; left < positions.length; left += 1) {
            for (let right = left + 1; right < positions.length; right += 1) {
              pushFinding({
                code: 'duplicate-path',
                evidenceLevel: 'static_tool',
                workload,
                volume,
                firstItem: positions[left]!,
                secondItem: positions[right]!,
              });
            }
          }
          const parts = path.split('/');
          for (let length = 1; length < parts.length; length += 1) {
            const parent = parts.slice(0, length).join('/');
            for (const parentPosition of byPath.get(parent) ?? []) {
              for (const childPosition of positions) {
                pushFinding({
                  code: 'file-directory-prefix',
                  evidenceLevel: 'static_tool',
                  workload,
                  volume,
                  firstItem: parentPosition,
                  secondItem: childPosition,
                });
              }
            }
          }
        }
      });
    });
  });

  findings.sort(
    (a, b) =>
      compare(a.workload.source.templatePath, b.workload.source.templatePath) ||
      a.workload.source.documentIndex - b.workload.source.documentIndex ||
      a.volume.index - b.volume.index ||
      compare(a.code, b.code) ||
      compare(positionKey(a.firstItem), positionKey(b.firstItem)) ||
      compare(positionKey(a.secondItem), positionKey(b.secondItem)),
  );
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      ('workloadSource' in a && 'workloadSource' in b
        ? compare(sourceKey(a.workloadSource), sourceKey(b.workloadSource))
        : 0),
  );
  return { ...base, findings, diagnostics };
}
