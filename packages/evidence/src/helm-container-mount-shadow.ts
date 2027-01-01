import type { HelmMountContainer, HelmMountWorkload } from './helm-init-volume-mounts.js';
import {
  HELM_VOLUME_KEY_LIMITS,
  type HelmVolumeChartIdentity,
  type HelmVolumeRenderCompleteness,
  type HelmVolumeSourceLocation,
  type HelmWorkloadIdentity,
} from './helm-volume-key-coverage.js';

export const HELM_MOUNT_SHADOW_LIMITS = {
  maxWorkloads: HELM_VOLUME_KEY_LIMITS.maxWorkloads,
  maxVolumesPerWorkload: HELM_VOLUME_KEY_LIMITS.maxRefsPerWorkload,
  maxFilesPerVolume: HELM_VOLUME_KEY_LIMITS.maxItemsPerRef,
  maxTotalFiles: HELM_VOLUME_KEY_LIMITS.maxTotalItems,
  maxContainersPerWorkload: 200,
  maxMountsPerContainer: 200,
  maxTotalVolumes: 50_000,
  maxTotalContainers: 50_000,
  maxTotalMounts: 50_000,
  maxFileComparisons: 50_000,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

interface ProjectedFile {
  readonly path: string;
  readonly sourceIndex: number;
  readonly itemIndex: number;
  readonly key?: string;
}

interface Volume {
  readonly volumeName: string;
  /** Omitted when unknown. An empty array means no explicitly projected files. */
  readonly files?: readonly ProjectedFile[];
}

export interface HelmShadowMount {
  readonly volumeName: string;
  readonly mountPath: string;
  readonly mountIndex: number;
  readonly subPath?: string;
  readonly subPathExpr?: string;
}

export interface HelmShadowWorkload extends HelmWorkloadIdentity {
  readonly volumes: readonly Volume[];
  readonly containers: readonly (HelmMountContainer & {
    readonly mounts: readonly HelmShadowMount[];
  })[];
}

interface RenderMetadata {
  readonly chart: HelmVolumeChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmVolumeRenderCompleteness;
}

export interface HelmMountShadowRender extends RenderMetadata {
  readonly workloads: readonly HelmShadowWorkload[];
}

interface Projection {
  readonly source: HelmVolumeSourceLocation;
  readonly mount: HelmShadowMount;
  readonly file: ProjectedFile;
}

interface Finding {
  readonly code: 'projected-file-shadowed';
  readonly evidenceLevel: 'static_tool';
  readonly workload: HelmMountWorkload;
  readonly container: HelmMountContainer;
  readonly filePath: string;
  readonly before: Projection;
  readonly after: Projection;
  readonly obscuringMount: HelmShadowMount;
}

type Side = 'before' | 'after';
type Diagnostic = { readonly evidenceLevel: 'static_tool' } & (
  | { readonly code: 'render-unavailable' | 'incomparable-render-context' }
  | ({
      readonly side: Side;
      readonly workload: HelmWorkloadIdentity;
      readonly volumeName: string;
    } & (
      | { readonly code: 'projection-unavailable' }
      | {
          readonly code: 'dynamic-sub-path';
          readonly container: HelmMountContainer;
          readonly mountIndex: number;
        }
    ))
);

interface ComparisonResult {
  readonly before: RenderMetadata;
  readonly after: RenderMetadata;
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly Finding[];
  readonly diagnostics: readonly Diagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

type Files = Map<string, ProjectedFile>;
type Mounts = Map<string, HelmShadowMount>;
interface ContainerIndex {
  readonly workload: HelmMountWorkload;
  readonly source: HelmVolumeSourceLocation;
  readonly container: HelmMountContainer;
  readonly volumes: Map<string, Files | undefined>;
  readonly mounts: Mounts;
}

const limits = HELM_MOUNT_SHADOW_LIMITS;
const level = 'static_tool' as const;

function check(condition: boolean): void {
  if (!condition) throw new Error('invalid normalized input');
}

function fields(value: unknown, allowed: readonly string[]): void {
  check(
    typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => allowed.includes(key)),
  );
}

function bounded(value: unknown, max: number): void {
  check(Array.isArray(value) && value.length <= max);
}

function append<T>(items: T[], item: T, limit: number): void {
  if (items.length >= limit) throw new Error('resource limit');
  items.push(item);
}

const identifier = (s: unknown) =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(s);
const index = (n: number) => Number.isSafeInteger(n) && n >= 0;
const relative = (s: unknown) =>
  typeof s === 'string' &&
  s.length <= 512 &&
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(s) &&
  !s.split('/').some((part) => part === '.' || part === '..');
const dynamic = (mount: HelmShadowMount) => mount.subPathExpr !== undefined;

function indexFiles(files: readonly ProjectedFile[]): Files {
  const paths: Files = new Map();
  const positions = new Set<string>();
  for (const file of files) {
    fields(file, ['path', 'key', 'sourceIndex', 'itemIndex']);
    const { path, key, sourceIndex, itemIndex } = file;
    check(relative(path) && index(sourceIndex) && index(itemIndex));
    check(key === undefined || (typeof key === 'string' && /^[A-Za-z0-9._-]{1,253}$/.test(key)));
    const position = JSON.stringify([sourceIndex, itemIndex]);
    check(!paths.has(path) && !positions.has(position));
    positions.add(position);
    paths.set(path, { path, sourceIndex, itemIndex, ...(key === undefined ? {} : { key }) });
  }
  return paths;
}

function indexMounts(
  entries: readonly HelmShadowMount[],
  volumes: ContainerIndex['volumes'],
  workload: HelmWorkloadIdentity,
  container: HelmMountContainer,
  side: Side,
  diagnostics: Diagnostic[],
): Mounts {
  const mounts: Mounts = new Map();
  const positions = new Set<number>();
  for (const mount of entries) {
    fields(mount, ['volumeName', 'mountIndex', 'mountPath', 'subPath', 'subPathExpr']);
    const { volumeName, mountIndex, mountPath, subPath, subPathExpr } = mount;
    check(volumes.has(volumeName) && index(mountIndex) && !positions.has(mountIndex));
    check(
      typeof mountPath === 'string' &&
        mountPath.length <= 512 &&
        mountPath.startsWith('/') &&
        (mountPath === '/' || relative(mountPath.slice(1))) &&
        !mounts.has(mountPath),
    );
    check(subPath === undefined || relative(subPath));
    if (subPathExpr !== undefined) {
      check(
        subPath === undefined &&
          typeof subPathExpr === 'string' &&
          subPathExpr.length > 0 &&
          subPathExpr.length <= 512 &&
          !subPathExpr.includes('\0'),
      );
      append(
        diagnostics,
        {
          code: 'dynamic-sub-path',
          side,
          workload,
          container,
          volumeName,
          mountIndex,
          evidenceLevel: level,
        },
        limits.maxDiagnostics,
      );
    }
    positions.add(mountIndex);
    mounts.set(mountPath, {
      volumeName,
      mountIndex,
      mountPath,
      ...(subPath === undefined ? {} : { subPath }),
      ...(subPathExpr === undefined ? {} : { subPathExpr }),
    });
  }
  return mounts;
}

function indexRender(render: HelmMountShadowRender, side: Side, diagnostics: Diagnostic[]) {
  fields(render, ['chart', 'renderRevision', 'completeness', 'workloads']);
  fields(render.chart, ['name', 'version']);
  const { chart, renderRevision, completeness } = render;
  check(identifier(chart.name) && identifier(chart.version) && identifier(renderRevision));
  check(['complete', 'incomplete', 'failed'].includes(completeness));
  bounded(render.workloads, limits.maxWorkloads);

  const containers = new Map<string, ContainerIndex>();
  const identities = new Set<string>();
  const locations = new Set<string>();
  let fileCount = 0;
  let volumeCount = 0;
  let containerCount = 0;
  let mountCount = 0;

  for (const raw of render.workloads) {
    fields(raw, ['apiVersion', 'kind', 'name', 'namespace', 'source', 'volumes', 'containers']);
    fields(raw.source, ['templatePath', 'documentIndex']);
    const { apiVersion, kind, name, namespace } = raw;
    const { templatePath, documentIndex } = raw.source;
    check(
      identifier(apiVersion) &&
        identifier(kind) &&
        kind !== 'Secret' &&
        identifier(name) &&
        (namespace === undefined || identifier(namespace)),
    );
    check(relative(templatePath) && index(documentIndex));
    const workload = { apiVersion, kind, name, ...(namespace === undefined ? {} : { namespace }) };
    const source = { templatePath, documentIndex };
    const id = JSON.stringify(workload);
    const location = JSON.stringify(source);
    check(!identities.has(id) && !locations.has(location));
    identities.add(id);
    locations.add(location);

    bounded(raw.volumes, limits.maxVolumesPerWorkload);
    volumeCount += raw.volumes.length;
    check(volumeCount <= limits.maxTotalVolumes);
    const volumes = new Map<string, Files | undefined>();
    for (const volume of raw.volumes) {
      fields(volume, ['volumeName', 'files']);
      const { volumeName, files } = volume;
      check(identifier(volumeName) && !volumes.has(volumeName));
      if (files === undefined) {
        append(
          diagnostics,
          {
            code: 'projection-unavailable',
            side,
            workload: { ...workload, source },
            volumeName,
            evidenceLevel: level,
          },
          limits.maxDiagnostics,
        );
        volumes.set(volumeName, undefined);
      } else {
        bounded(files, limits.maxFilesPerVolume);
        fileCount += files.length;
        check(fileCount <= limits.maxTotalFiles);
        volumes.set(volumeName, indexFiles(files));
      }
    }

    bounded(raw.containers, limits.maxContainersPerWorkload);
    containerCount += raw.containers.length;
    check(containerCount <= limits.maxTotalContainers);
    for (const entry of raw.containers) {
      fields(entry, ['kind', 'name', 'mounts']);
      check(
        (entry.kind === 'container' || entry.kind === 'initContainer') && identifier(entry.name),
      );
      const container = { kind: entry.kind, name: entry.name };
      const containerId = JSON.stringify([workload, container]);
      check(!containers.has(containerId));
      bounded(entry.mounts, limits.maxMountsPerContainer);
      mountCount += entry.mounts.length;
      check(mountCount <= limits.maxTotalMounts);
      const mounts = indexMounts(
        entry.mounts,
        volumes,
        { ...workload, source },
        container,
        side,
        diagnostics,
      );
      containers.set(containerId, { workload, source, container, volumes, mounts });
    }
  }
  return {
    metadata: { chart: { name: chart.name, version: chart.version }, renderRevision, completeness },
    containers,
  };
}

// A file selected as the subPath itself is mounted at the mount root. It cannot
// have a strictly nested mount between that root and its destination.
function destination(mount: HelmShadowMount, path: string): string | undefined {
  const prefix = mount.subPath === undefined ? '' : mount.subPath + '/';
  if (!path.startsWith(prefix)) return undefined;
  return (mount.mountPath === '/' ? '/' : mount.mountPath + '/') + path.slice(prefix.length);
}

// Visit only complete path segments below the retained mount, including the file.
function newCover(
  before: Mounts,
  after: Mounts,
  parent: HelmShadowMount,
  filePath: string,
  projectedPath: string,
): HelmShadowMount | undefined {
  let first: HelmShadowMount | undefined;
  let end = parent.mountPath.length;
  do {
    end = filePath.indexOf('/', end + 1);
    const path = end === -1 ? filePath : filePath.slice(0, end);
    if (before.has(path)) return undefined;
    const mount = after.get(path);
    if (mount) {
      if (dynamic(mount)) return undefined;
      // A bind of the original volume path can preserve or restore visibility.
      const suffix = filePath.slice(path.length + 1);
      const exposed = [mount.subPath, suffix].filter(Boolean).join('/');
      if (mount.volumeName === parent.volumeName && exposed === projectedPath) {
        first = undefined;
      } else {
        first ??= mount;
      }
    }
  } while (end !== -1);

  return first;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Compare caller-normalized projections only. No render or runtime state is verified. */
export function compareHelmContainerMountShadow(input: {
  readonly before: HelmMountShadowRender;
  readonly after: HelmMountShadowRender;
  readonly renderContext: { readonly before: string; readonly after: string };
}): ComparisonResult {
  fields(input, ['before', 'after', 'renderContext']);
  fields(input.renderContext, ['before', 'after']);
  check(identifier(input.renderContext.before) && identifier(input.renderContext.after));
  const diagnostics: Diagnostic[] = [];
  const findings: Finding[] = [];
  const before = indexRender(input.before, 'before', diagnostics);
  const after = indexRender(input.after, 'after', diagnostics);
  check(before.metadata.chart.name === after.metadata.chart.name);
  const metadata = { before: before.metadata, after: after.metadata, evidenceCeiling: level };
  if (
    input.renderContext.before !== input.renderContext.after ||
    before.metadata.completeness !== 'complete' ||
    after.metadata.completeness !== 'complete'
  ) {
    const code =
      input.renderContext.before !== input.renderContext.after
        ? 'incomparable-render-context'
        : 'render-unavailable';
    return {
      ...metadata,
      status: 'inconclusive',
      findings,
      diagnostics: [{ code, evidenceLevel: level }],
    };
  }

  let comparisons = 0;
  for (const [id, current] of after.containers) {
    const prior = before.containers.get(id);
    if (!prior) continue;
    for (const mount of current.mounts.values()) {
      const previous = prior.mounts.get(mount.mountPath);
      if (
        !previous ||
        previous.volumeName !== mount.volumeName ||
        previous.subPath !== mount.subPath ||
        dynamic(previous) ||
        dynamic(mount)
      )
        continue;
      const oldFiles = prior.volumes.get(mount.volumeName);
      const files = current.volumes.get(mount.volumeName);
      if (!files || !oldFiles) continue;
      comparisons += files.size;
      if (comparisons > limits.maxFileComparisons) throw new Error('resource limit');
      for (const file of files.values()) {
        const oldFile = oldFiles.get(file.path);
        if (!oldFile || oldFile.key !== file.key) continue;
        const filePath = destination(mount, file.path);
        if (!filePath) continue;
        const obscuringMount = newCover(prior.mounts, current.mounts, mount, filePath, file.path);
        if (!obscuringMount) continue;
        append(
          findings,
          {
            code: 'projected-file-shadowed',
            evidenceLevel: level,
            workload: current.workload,
            container: current.container,
            filePath,
            before: { source: prior.source, mount: previous, file: oldFile },
            after: { source: current.source, mount, file },
            obscuringMount,
          },
          limits.maxFindings,
        );
      }
    }
  }
  diagnostics.sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
  findings.sort((a, b) =>
    compareText(
      JSON.stringify([a.workload, a.container, a.filePath]),
      JSON.stringify([b.workload, b.container, b.filePath]),
    ),
  );
  return {
    ...metadata,
    status: diagnostics.length ? 'inconclusive' : 'complete',
    findings,
    diagnostics,
  };
}
