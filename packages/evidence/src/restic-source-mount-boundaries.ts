/** Offline comparison of declared restic coverage across one-file-system boundaries. */
export const RESTIC_SOURCE_MOUNT_BOUNDARIES_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const PATH_REF_LIMIT = 10000;
const MAX_PATH_LENGTH = 512;

export interface ResticMountRoot {
  readonly path: string;
  readonly filesystemId: string | null;
}

export interface ResticMountJob {
  readonly repositoryId: string;
  readonly hostId: string;
  readonly jobId: string;
  readonly configFile: string;
  readonly configLine: number;
  readonly oneFileSystem: boolean;
  readonly roots: readonly ResticMountRoot[];
}

export interface RequiredResticSource {
  readonly requirementId: string;
  readonly repositoryId: string;
  readonly hostId: string;
  readonly jobId: string;
  readonly path: string;
  readonly filesystemId: string | null;
}

export interface ResticMountInventory {
  readonly inventoryComplete: boolean;
  readonly jobs: readonly ResticMountJob[];
}

export interface ResticSourceMountBoundariesInput {
  readonly requirements: readonly RequiredResticSource[];
  readonly base: ResticMountInventory;
  readonly head: ResticMountInventory;
}

export interface ResticSourceMountBoundaryFinding {
  readonly requirementId: string;
  readonly repositoryId: string;
  readonly hostId: string;
  readonly jobId: string;
  readonly path: string;
  readonly status: 'newly-excluded' | 'unknown';
  readonly reason: 'filesystem-boundary' | 'incomplete-mount-information' | 'missing-head-job';
  readonly configFile: string;
  readonly configLine: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticSourceMountBoundariesReport {
  readonly checkerVersion: typeof RESTIC_SOURCE_MOUNT_BOUNDARIES_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly ResticSourceMountBoundaryFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This compares caller-supplied normalized declarations and resolved filesystem identities only; it does not inspect a filesystem or establish backup or restore success.',
  'Every required source and repository, host, and job identity must be supplied explicitly; no recovery scope is inferred.',
  'All findings are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}
function textCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function path(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    !value.startsWith('/') ||
    /[*?[\]{}$\\]/.test(value)
  )
    return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c <= 31 || c === 127) return false;
  }
  if (value === '/') return true;
  if (value.endsWith('/')) return false;
  return value
    .slice(1)
    .split('/')
    .every((part) => part.length > 0 && part !== '.' && part !== '..');
}
function contained(root: string, target: string): boolean {
  return root === '/' ? target.startsWith('/') : target === root || target.startsWith(`${root}/`);
}
function containingRootsNearestFirst(
  roots: readonly ResticMountRoot[],
  target: string,
): ResticMountRoot[] {
  return roots
    .filter((root) => contained(root.path, target))
    .sort((a, b) => b.path.length - a.path.length);
}
function jobKey(j: Pick<ResticMountJob, 'repositoryId' | 'hostId' | 'jobId'>): string {
  return `${j.repositoryId}\0${j.hostId}\0${j.jobId}`;
}
function sourceKey(s: RequiredResticSource): string {
  return `${jobKey(s)}\0${s.requirementId}`;
}
function location(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    /^[A-Za-z0-9_./-]+$/.test(value) &&
    !value.startsWith('/') &&
    !value.split('/').includes('..')
  );
}
function validateInventory(value: unknown): ResticMountInventory {
  if (
    !record(value) ||
    typeof value.inventoryComplete !== 'boolean' ||
    !dense(value.jobs) ||
    value.jobs.length > ITEM_LIMIT
  )
    fail();
  let refs = 0;
  const keys = new Set<string>();
  for (const raw of value.jobs) {
    if (
      !record(raw) ||
      !identifier(raw.repositoryId) ||
      !identifier(raw.hostId) ||
      !identifier(raw.jobId) ||
      !location(raw.configFile) ||
      !Number.isInteger(raw.configLine) ||
      (raw.configLine as number) < 1 ||
      typeof raw.oneFileSystem !== 'boolean' ||
      !dense(raw.roots) ||
      raw.roots.length > ITEM_LIMIT
    )
      fail();
    const k = jobKey(raw as unknown as ResticMountJob);
    if (keys.has(k)) fail();
    keys.add(k);
    const roots = new Set<string>();
    for (const root of raw.roots) {
      refs++;
      if (
        !record(root) ||
        !path(root.path) ||
        (root.filesystemId !== null && !identifier(root.filesystemId)) ||
        roots.has(root.path as string)
      )
        fail();
      roots.add(root.path as string);
    }
  }
  if (refs > PATH_REF_LIMIT) fail();
  return value as unknown as ResticMountInventory;
}

/** Finds explicit requirements that lose coverage because a one-file-system boundary changed. */
export function reviewResticSourceMountBoundaries(
  input: ResticSourceMountBoundariesInput,
): ResticSourceMountBoundariesReport {
  if (!record(input) || !dense(input.requirements) || input.requirements.length > ITEM_LIMIT)
    fail();
  const base = validateInventory(input.base);
  const head = validateInventory(input.head);
  const requirements: RequiredResticSource[] = [];
  const seen = new Set<string>();
  for (const raw of input.requirements) {
    if (
      !record(raw) ||
      !identifier(raw.requirementId) ||
      !identifier(raw.repositoryId) ||
      !identifier(raw.hostId) ||
      !identifier(raw.jobId) ||
      !path(raw.path) ||
      (raw.filesystemId !== null && !identifier(raw.filesystemId))
    )
      fail();
    const source = raw as unknown as RequiredResticSource;
    const k = sourceKey(source);
    if (seen.has(k)) fail();
    seen.add(k);
    requirements.push({
      requirementId: source.requirementId,
      repositoryId: source.repositoryId,
      hostId: source.hostId,
      jobId: source.jobId,
      path: source.path,
      filesystemId: source.filesystemId,
    });
  }
  requirements.sort(
    (a, b) =>
      textCmp(a.repositoryId, b.repositoryId) ||
      textCmp(a.hostId, b.hostId) ||
      textCmp(a.jobId, b.jobId) ||
      textCmp(a.path, b.path) ||
      textCmp(a.requirementId, b.requirementId),
  );
  const baseJobs = new Map(base.jobs.map((j) => [jobKey(j), j]));
  const headJobs = new Map(head.jobs.map((j) => [jobKey(j), j]));
  const findings: ResticSourceMountBoundaryFinding[] = [];
  for (const req of requirements) {
    const key = jobKey(req);
    const before = baseJobs.get(key);
    const after = headJobs.get(key);
    const beforeRoots = before ? containingRootsNearestFirst(before.roots, req.path) : [];
    if (!before) continue;
    const config = after ?? before;
    if (req.filesystemId === null && beforeRoots.length > 0) {
      findings.push({
        ...req,
        status: 'unknown',
        reason: 'incomplete-mount-information',
        configFile: config.configFile,
        configLine: config.configLine,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    let beforeCovered = false;
    let beforeUnknown = false;
    if (!before.oneFileSystem && beforeRoots.length > 0) beforeCovered = true;
    for (const root of beforeRoots) {
      if (beforeCovered) break;
      if (root.filesystemId === null) {
        if (before.oneFileSystem) {
          beforeUnknown = true;
          break;
        }
        continue;
      }
      if (root.filesystemId === req.filesystemId) {
        beforeCovered = true;
        break;
      }
      if (before.oneFileSystem) break;
    }
    if (beforeUnknown) {
      findings.push({
        ...req,
        status: 'unknown',
        reason: 'incomplete-mount-information',
        configFile: config.configFile,
        configLine: config.configLine,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!beforeCovered) continue;
    if (!after) {
      if (!head.inventoryComplete)
        findings.push({
          ...req,
          status: 'unknown',
          reason: 'missing-head-job',
          configFile: config.configFile,
          configLine: config.configLine,
          evidenceLevel: 'model_inferred',
        });
      continue;
    }
    let headBoundary: ResticMountRoot | undefined;
    let headUnknown = false;
    for (const root of containingRootsNearestFirst(after.roots, req.path)) {
      if (root.filesystemId === null) {
        if (after.oneFileSystem) {
          headUnknown = true;
          break;
        }
        continue;
      }
      if (root.filesystemId === req.filesystemId) break;
      if (after.oneFileSystem) {
        headBoundary = root;
        break;
      }
    }
    if (headUnknown) {
      findings.push({
        ...req,
        status: 'unknown',
        reason: 'incomplete-mount-information',
        configFile: config.configFile,
        configLine: config.configLine,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (headBoundary)
      findings.push({
        ...req,
        status: 'newly-excluded',
        reason: 'filesystem-boundary',
        configFile: config.configFile,
        configLine: config.configLine,
        evidenceLevel: 'model_inferred',
      });
  }
  return {
    checkerVersion: RESTIC_SOURCE_MOUNT_BOUNDARIES_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    findings,
    limitations: [...LIMITATIONS],
  };
}
