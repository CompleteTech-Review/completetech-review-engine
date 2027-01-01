import { NormalizationError } from './sarif.js';

const MAX_PATHS = 2000;
const MAX_ACQUISITIONS = 100;
const MAX_CONDITIONS = 100;
const MAX_PAIR_WORK = 50_000;

export interface LockAcquisitionLocation {
  readonly path: string;
  readonly line: number;
}

export interface LockOrderConditionAssignment {
  /** Caller supplied identity shared by paths that test the same immutable condition. */
  readonly conditionId: string;
  readonly value: boolean;
}

export interface LockAcquisitionPath {
  readonly contextId: string;
  /** Explicit caller declaration; concurrency must be mutual across the two paths. */
  readonly mayRunConcurrentlyWith: readonly string[];
  /** Caller-normalized acquisition sequence; only adjacent acquisitions form an edge. */
  readonly acquisitions: readonly {
    readonly lock: string;
    readonly location: LockAcquisitionLocation;
  }[];
  readonly conditions: readonly LockOrderConditionAssignment[];
  /** False means guards may be missing, so this path cannot support a risk finding. */
  readonly guardsComplete: boolean;
}

export interface ConditionalLockOrderWitness {
  readonly forwardContext: string;
  readonly reverseContext: string;
  readonly forwardLocation: LockAcquisitionLocation;
  readonly reverseLocation: LockAcquisitionLocation;
  readonly assignments: readonly LockOrderConditionAssignment[];
}

export interface ConditionalLockOrderFinding {
  readonly firstLock: string;
  readonly secondLock: string;
  readonly witnesses: readonly ConditionalLockOrderWitness[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ConditionalLockOrderUnresolved {
  readonly firstLock: string;
  readonly secondLock: string;
  readonly firstLocation: LockAcquisitionLocation;
  readonly secondLocation: LockAcquisitionLocation;
  readonly reason: 'incomplete-guard-information';
}

export interface ConditionalLockOrderResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly ConditionalLockOrderFinding[];
  readonly unresolved: readonly ConditionalLockOrderUnresolved[];
}

const invalid = (): never => {
  throw new NormalizationError('invalid_input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
function validId(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256) return false;
  return [...value].every((character) => {
    const code = character.codePointAt(0)!;
    return code > 0x1f && code !== 0x7f;
  });
}
function validPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 1024 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    !validId(value)
  )
    return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}
function validatePath(raw: unknown): asserts raw is LockAcquisitionPath {
  if (
    !isRecord(raw) ||
    !validId(raw.contextId) ||
    typeof raw.guardsComplete !== 'boolean' ||
    !Array.isArray(raw.mayRunConcurrentlyWith) ||
    !Array.isArray(raw.acquisitions) ||
    raw.acquisitions.length > MAX_ACQUISITIONS ||
    !Array.isArray(raw.conditions) ||
    raw.conditions.length > MAX_CONDITIONS
  )
    return invalid();
  if (
    raw.mayRunConcurrentlyWith.some((id) => !validId(id)) ||
    new Set(raw.mayRunConcurrentlyWith).size !== raw.mayRunConcurrentlyWith.length
  )
    return invalid();
  for (const item of raw.acquisitions) {
    if (
      !isRecord(item) ||
      !validId(item.lock) ||
      !isRecord(item.location) ||
      !validPath(item.location.path) ||
      !Number.isSafeInteger(item.location.line) ||
      (item.location.line as number) < 1
    )
      return invalid();
  }
  const conditions = new Set<string>();
  for (const item of raw.conditions) {
    if (
      !isRecord(item) ||
      !validId(item.conditionId) ||
      typeof item.value !== 'boolean' ||
      conditions.has(item.conditionId)
    )
      return invalid();
    conditions.add(item.conditionId);
  }
}
function compatible(a: LockAcquisitionPath, b: LockAcquisitionPath): boolean {
  const values = new Map(a.conditions.map(({ conditionId, value }) => [conditionId, value]));
  return b.conditions.every(
    ({ conditionId, value }) => !values.has(conditionId) || values.get(conditionId) === value,
  );
}
function combinedAssignments(
  a: LockAcquisitionPath,
  b: LockAcquisitionPath,
): LockOrderConditionAssignment[] {
  const values = new Map<string, boolean>();
  for (const item of [...a.conditions, ...b.conditions]) values.set(item.conditionId, item.value);
  return [...values]
    .sort(([left], [right]) => compare(left, right))
    .map(([conditionId, value]) => ({ conditionId, value }));
}
function locationKey(location: LockAcquisitionLocation): string {
  return `${location.path}\u0000${String(location.line).padStart(12, '0')}`;
}

/** Compares normalized paths only. It infers possible lock-order risk; it does not inspect code or establish a deadlock. */
export function findConditionalLockOrderInversions(input: {
  readonly complete: boolean;
  readonly paths: readonly LockAcquisitionPath[];
}): ConditionalLockOrderResult {
  if (
    !isRecord(input) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.paths) ||
    input.paths.length > MAX_PATHS
  )
    return invalid();
  input.paths.forEach(validatePath);
  const paths = [...input.paths].sort((a, b) => compare(a.contextId, b.contextId));
  const findings = new Map<
    string,
    { firstLock: string; secondLock: string; witnesses: ConditionalLockOrderWitness[] }
  >();
  const unresolved: ConditionalLockOrderUnresolved[] = [];
  let work = 0;
  for (let left = 0; left < paths.length; left++)
    for (let right = left + 1; right < paths.length; right++) {
      const a = paths[left]!;
      const b = paths[right]!;
      if (
        a.contextId === b.contextId ||
        !a.mayRunConcurrentlyWith.includes(b.contextId) ||
        !b.mayRunConcurrentlyWith.includes(a.contextId)
      )
        continue;
      for (let ai = 0; ai + 1 < a.acquisitions.length; ai++)
        for (let bi = 0; bi + 1 < b.acquisitions.length; bi++) {
          if (++work > MAX_PAIR_WORK) return invalid();
          const aa = a.acquisitions[ai]!;
          const an = a.acquisitions[ai + 1]!;
          const ba = b.acquisitions[bi]!;
          const bn = b.acquisitions[bi + 1]!;
          if (aa.lock === an.lock || ba.lock === bn.lock) continue;
          const forward = aa.lock < an.lock ? [aa, an] : [an, aa];
          const reverse = ba.lock < bn.lock ? [ba, bn] : [bn, ba];
          if (forward[0]!.lock !== reverse[0]!.lock || forward[1]!.lock !== reverse[1]!.lock)
            continue;
          const firstLock = forward[0]!.lock;
          const secondLock = forward[1]!.lock;
          const aIsForward = aa.lock === firstLock;
          if (!a.guardsComplete || !b.guardsComplete) {
            unresolved.push({
              firstLock,
              secondLock,
              firstLocation: aa.location,
              secondLocation: ba.location,
              reason: 'incomplete-guard-information',
            });
            continue;
          }
          if (!compatible(a, b)) continue;
          const key = JSON.stringify([firstLock, secondLock]);
          let finding = findings.get(key);
          if (!finding) {
            finding = { firstLock, secondLock, witnesses: [] };
            findings.set(key, finding);
          }
          finding.witnesses.push({
            forwardContext: aIsForward ? a.contextId : b.contextId,
            reverseContext: aIsForward ? b.contextId : a.contextId,
            forwardLocation: aIsForward ? aa.location : ba.location,
            reverseLocation: aIsForward ? ba.location : aa.location,
            assignments: combinedAssignments(a, b),
          });
        }
    }
  const orderedFindings = [...findings.values()]
    .sort((a, b) => compare(a.firstLock, b.firstLock) || compare(a.secondLock, b.secondLock))
    .map((finding) => ({
      ...finding,
      witnesses: finding.witnesses.sort(
        (a, b) =>
          compare(locationKey(a.forwardLocation), locationKey(b.forwardLocation)) ||
          compare(locationKey(a.reverseLocation), locationKey(b.reverseLocation)),
      ),
      evidenceLevel: 'model_inferred' as const,
    }));
  unresolved.sort(
    (a, b) =>
      compare(a.firstLock, b.firstLock) ||
      compare(a.secondLock, b.secondLock) ||
      compare(locationKey(a.firstLocation), locationKey(b.firstLocation)),
  );
  return {
    complete: input.complete,
    evidenceLevel: 'model_inferred',
    findings: orderedFindings,
    unresolved,
  };
}
