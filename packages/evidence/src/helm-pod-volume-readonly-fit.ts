/** Offline inspection of explicit writable mounts of explicitly read-only PVC sources. */
export const HELM_POD_VOLUME_READONLY_FIT_LIMITS = {
  maxTemplates: 10_000,
  maxVolumesPerTemplate: 512,
  maxContainersPerTemplate: 256,
  maxMountsPerContainer: 256,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
  maxPathLength: 512,
  maxIdentifierLength: 256,
} as const;

export interface HelmPodVolumeReadonlySource {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly volumeIndex?: number;
  readonly mountIndex?: number;
}
export interface HelmPodVolumeReadonlyResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}
export interface HelmPodVolumeReadonlyDeclaration {
  readonly name: string;
  readonly sourceKind: string;
  /** Meaningful only for persistentVolumeClaim; omission is preserved. */
  readonly sourceReadOnly?: boolean;
  readonly source: HelmPodVolumeReadonlySource;
}
export interface HelmPodVolumeReadonlyMount {
  readonly volumeName: string;
  readonly mountPath: string;
  /** Omission is distinct from an explicit readOnly value. */
  readonly readOnly?: boolean;
  readonly source: HelmPodVolumeReadonlySource;
}
export interface HelmPodVolumeReadonlyContainer {
  readonly kind: 'container' | 'initContainer';
  readonly name: string;
  readonly mounts: readonly HelmPodVolumeReadonlyMount[];
}
export interface HelmPodVolumeReadonlyTemplate {
  readonly resource: HelmPodVolumeReadonlyResource;
  readonly source: HelmPodVolumeReadonlySource;
  readonly volumes: readonly HelmPodVolumeReadonlyDeclaration[];
  readonly containers: readonly HelmPodVolumeReadonlyContainer[];
}
export interface HelmPodVolumeReadonlyInput {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly HelmPodVolumeReadonlyTemplate[];
}
export interface HelmPodVolumeReadonlyFinding {
  readonly code: 'writable-mount-of-readonly-pvc';
  readonly evidenceLevel: 'static_tool';
  readonly resource: HelmPodVolumeReadonlyResource;
  readonly container: { readonly kind: 'container' | 'initContainer'; readonly name: string };
  readonly volumeName: string;
  readonly mountPath: string;
  readonly volumeSource: HelmPodVolumeReadonlySource;
  readonly mountSource: HelmPodVolumeReadonlySource;
}
export type HelmPodVolumeReadonlyDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly completeness: 'incomplete' | 'failed';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-volume-declaration';
      readonly evidenceLevel: 'static_tool';
      readonly resource: HelmPodVolumeReadonlyResource;
      readonly volumeName: string;
      readonly sources: readonly HelmPodVolumeReadonlySource[];
    }
  | {
      readonly code: 'unknown-volume-reference';
      readonly evidenceLevel: 'static_tool';
      readonly resource: HelmPodVolumeReadonlyResource;
      readonly container: { readonly kind: 'container' | 'initContainer'; readonly name: string };
      readonly volumeName: string;
      readonly mountPath: string;
      readonly source: HelmPodVolumeReadonlySource;
    };
export interface HelmPodVolumeReadonlyResult {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmPodVolumeReadonlyFinding[];
  readonly diagnostics: readonly HelmPodVolumeReadonlyDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every((_, i) => i in v);
const id = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxIdentifierLength &&
  /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const path = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxPathLength &&
  !v.includes('\0');
const sourceValid = (v: unknown): v is HelmPodVolumeReadonlySource =>
  record(v) &&
  typeof v.templatePath === 'string' &&
  v.templatePath.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v.templatePath) &&
  Number.isSafeInteger(v.documentIndex) &&
  (v.documentIndex as number) >= 0 &&
  (v.volumeIndex === undefined ||
    (Number.isSafeInteger(v.volumeIndex) && (v.volumeIndex as number) >= 0)) &&
  (v.mountIndex === undefined ||
    (Number.isSafeInteger(v.mountIndex) && (v.mountIndex as number) >= 0));
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const srcKey = (s: HelmPodVolumeReadonlySource): string =>
  JSON.stringify([s.templatePath, s.documentIndex, s.volumeIndex ?? null, s.mountIndex ?? null]);
const sourceMatches = (
  source: HelmPodVolumeReadonlySource,
  template: HelmPodVolumeReadonlySource,
  coordinate: 'volumeIndex' | 'mountIndex',
): boolean =>
  source.templatePath === template.templatePath &&
  source.documentIndex === template.documentIndex &&
  source[coordinate] !== undefined;

/** Reviews caller-normalized rendered pod templates without cluster access or permission inference. */
export function reviewHelmPodVolumeReadonlyFit(
  input: HelmPodVolumeReadonlyInput,
): HelmPodVolumeReadonlyResult {
  if (
    !record(input) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness as string) ||
    !dense(input.templates) ||
    input.templates.length > HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxTemplates
  )
    invalid();
  if (input.completeness !== 'complete')
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          completeness: input.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  const findings: HelmPodVolumeReadonlyFinding[] = [];
  const diagnostics: HelmPodVolumeReadonlyDiagnostic[] = [];
  const templateIds = new Set<string>();
  for (const t of input.templates) {
    if (
      !record(t) ||
      !record(t.resource) ||
      !id(t.resource.apiVersion) ||
      !id(t.resource.kind) ||
      !id(t.resource.name) ||
      (t.resource.namespace !== undefined && !id(t.resource.namespace)) ||
      !sourceValid(t.source) ||
      !dense(t.volumes) ||
      t.volumes.length > HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxVolumesPerTemplate ||
      !dense(t.containers) ||
      t.containers.length > HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxContainersPerTemplate
    )
      invalid();
    const tid = JSON.stringify([t.source.templatePath, t.source.documentIndex]);
    if (templateIds.has(tid)) invalid();
    templateIds.add(tid);
    const byName = new Map<string, HelmPodVolumeReadonlyDeclaration[]>();
    for (const v of t.volumes) {
      if (
        !record(v) ||
        !id(v.name) ||
        !id(v.sourceKind) ||
        (v.sourceReadOnly !== undefined && typeof v.sourceReadOnly !== 'boolean') ||
        !sourceValid(v.source) ||
        !sourceMatches(v.source, t.source, 'volumeIndex')
      )
        invalid();
      const list = byName.get(v.name) ?? [];
      list.push(v);
      byName.set(v.name, list);
    }
    for (const [name, declarations] of byName)
      if (declarations.length > 1)
        diagnostics.push({
          code: 'duplicate-volume-declaration',
          evidenceLevel: 'static_tool',
          resource: { ...t.resource },
          volumeName: name,
          sources: declarations
            .map((v) => ({ ...v.source }))
            .sort((a, b) => cmp(srcKey(a), srcKey(b))),
        });
    for (const c of t.containers) {
      if (
        !record(c) ||
        !['container', 'initContainer'].includes(c.kind as string) ||
        !id(c.name) ||
        !dense(c.mounts) ||
        c.mounts.length > HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxMountsPerContainer
      )
        invalid();
      for (const m of c.mounts) {
        if (
          !record(m) ||
          !id(m.volumeName) ||
          !path(m.mountPath) ||
          (m.readOnly !== undefined && typeof m.readOnly !== 'boolean') ||
          !sourceValid(m.source) ||
          !sourceMatches(m.source, t.source, 'mountIndex')
        )
          invalid();
        const declarations = byName.get(m.volumeName);
        if (!declarations) {
          diagnostics.push({
            code: 'unknown-volume-reference',
            evidenceLevel: 'static_tool',
            resource: { ...t.resource },
            container: { kind: c.kind, name: c.name },
            volumeName: m.volumeName,
            mountPath: m.mountPath,
            source: { ...m.source },
          });
          continue;
        }
        if (
          declarations.length === 1 &&
          declarations[0]?.sourceKind === 'persistentVolumeClaim' &&
          declarations[0].sourceReadOnly === true &&
          m.readOnly === false
        )
          findings.push({
            code: 'writable-mount-of-readonly-pvc',
            evidenceLevel: 'static_tool',
            resource: { ...t.resource },
            container: { kind: c.kind, name: c.name },
            volumeName: m.volumeName,
            mountPath: m.mountPath,
            volumeSource: { ...declarations[0].source },
            mountSource: { ...m.source },
          });
      }
    }
  }
  if (
    findings.length > HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxFindings ||
    diagnostics.length > HELM_POD_VOLUME_READONLY_FIT_LIMITS.maxDiagnostics
  )
    throw new Error('resource limit');
  findings.sort((a, b) =>
    cmp(
      JSON.stringify([
        a.volumeSource.templatePath,
        a.volumeSource.documentIndex,
        a.resource.apiVersion,
        a.resource.kind,
        a.resource.namespace ?? '',
        a.resource.name,
        a.container.kind,
        a.container.name,
        a.volumeName,
        a.mountPath,
        srcKey(a.mountSource),
      ]),
      JSON.stringify([
        b.volumeSource.templatePath,
        b.volumeSource.documentIndex,
        b.resource.apiVersion,
        b.resource.kind,
        b.resource.namespace ?? '',
        b.resource.name,
        b.container.kind,
        b.container.name,
        b.volumeName,
        b.mountPath,
        srcKey(b.mountSource),
      ]),
    ),
  );
  diagnostics.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return { status: 'complete', findings, diagnostics, evidenceCeiling: 'static_tool' };
}
