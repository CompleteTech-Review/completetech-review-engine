import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

/** Bounded offline comparison of caller-resolved navigation landmark names. */
export const ARIA_LANDMARK_NAME_CONVERGENCE_VERSION = '1.0.0';
const MAX_LANDMARKS = 1_000;
const MAX_PAGES = 200;
const MAX_CHARACTERS = 1_000_000;

export interface AriaLandmarkLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaNavigationLandmark {
  readonly page: string;
  readonly treeScope: string;
  readonly id: string;
  readonly role: 'navigation';
  readonly name: string | null;
  readonly purpose: string | null;
  readonly location: AriaLandmarkLocation;
}
export interface AriaLandmarkRevision {
  readonly complete: boolean;
  readonly landmarks: readonly AriaNavigationLandmark[];
}
export interface AriaLandmarkNameConvergenceInput {
  readonly mapping: { readonly version: string; readonly wcag: readonly string[] };
  readonly before: AriaLandmarkRevision;
  readonly after: AriaLandmarkRevision;
  readonly changedFiles: readonly ChangedFile[];
}
export interface AriaLandmarkNameConvergenceObservation {
  readonly code: 'navigation_landmark_name_convergence';
  readonly page: string;
  readonly treeScope: string;
  readonly firstLandmark: string;
  readonly secondLandmark: string;
  readonly name: string;
  readonly firstPurpose: string;
  readonly secondPurpose: string;
  readonly firstLocation: AriaLandmarkLocation;
  readonly secondLocation: AriaLandmarkLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}
export interface AriaLandmarkNameConvergenceResult {
  readonly validatorVersion: typeof ARIA_LANDMARK_NAME_CONVERGENCE_VERSION;
  readonly mappingVersion: string;
  readonly observations: readonly AriaLandmarkNameConvergenceObservation[];
  readonly inconclusive: number;
  readonly unchanged: number;
  readonly evidenceCeiling: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function label(value: unknown, max = 512): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return false;
  for (let i = 0; i < value.length; i++)
    if (value.charCodeAt(i) < 32 || value.charCodeAt(i) === 127) return false;
  return true;
}
function location(value: unknown): AriaLandmarkLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const candidate = value as AriaLandmarkLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !Number.isSafeInteger(candidate.line) ||
    candidate.line < 1 ||
    (candidate.column !== undefined &&
      (!Number.isSafeInteger(candidate.column) || candidate.column < 1))
  )
    return invalid();
  try {
    repositoryRelativePath(candidate.path, 'invalid_input');
  } catch {
    return invalid();
  }
  return {
    path: repositoryRelativePath(candidate.path, 'invalid_input'),
    line: candidate.line,
    ...(candidate.column === undefined ? {} : { column: candidate.column }),
  };
}
function key(item: AriaNavigationLandmark): string {
  return JSON.stringify([item.page, item.treeScope, item.id]);
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexRevision(revision: AriaLandmarkRevision): Map<string, AriaNavigationLandmark> {
  if (
    !revision ||
    typeof revision !== 'object' ||
    typeof revision.complete !== 'boolean' ||
    !Array.isArray(revision.landmarks) ||
    revision.landmarks.length > MAX_LANDMARKS
  )
    return invalid();
  const pages = new Set<string>();
  const result = new Map<string, AriaNavigationLandmark>();
  let characters = 0;
  for (let i = 0; i < revision.landmarks.length; i++) {
    if (!Object.hasOwn(revision.landmarks, i)) return invalid();
    const item = revision.landmarks[i];
    if (
      !item ||
      !label(item.page) ||
      !label(item.treeScope) ||
      !label(item.id) ||
      item.role !== 'navigation' ||
      !(item.name === null || label(item.name)) ||
      !(item.purpose === null || label(item.purpose))
    )
      return invalid();
    const source = location(item.location);
    const normalized = { ...item, location: source };
    const identity = key(normalized);
    if (result.has(identity)) return invalid();
    result.set(identity, normalized);
    pages.add(item.page);
    characters +=
      item.page.length +
      item.treeScope.length +
      item.id.length +
      (item.name?.length ?? 0) +
      (item.purpose?.length ?? 0) +
      source.path.length;
    if (pages.size > MAX_PAGES || characters > MAX_CHARACTERS) return invalid();
  }
  return result;
}

/** Reports newly converged names only when both retained landmarks have distinct, resolved purposes. */
export function evaluateAriaLandmarkNameConvergence(
  input: AriaLandmarkNameConvergenceInput,
): AriaLandmarkNameConvergenceResult {
  if (
    !input ||
    !input.mapping ||
    !label(input.mapping.version, 128) ||
    !Array.isArray(input.mapping.wcag) ||
    input.mapping.wcag.length > 20 ||
    input.mapping.wcag.some((x) => typeof x !== 'string' || !/^\d+\.\d+\.\d+$/.test(x)) ||
    new Set(input.mapping.wcag).size !== input.mapping.wcag.length ||
    !Array.isArray(input.changedFiles)
  )
    return invalid();
  const changed = indexChangedLines(input.changedFiles);
  const before = indexRevision(input.before);
  const after = indexRevision(input.after);
  const observations: AriaLandmarkNameConvergenceObservation[] = [];
  let inconclusive = 0;
  let unchanged = 0;
  const newItems = [...after.values()];
  for (let i = 0; i < newItems.length; i++)
    for (let j = i + 1; j < newItems.length; j++) {
      const a = newItems[i]!;
      const b = newItems[j]!;
      if (a.page !== b.page || a.treeScope !== b.treeScope) continue;
      const oldA = before.get(key(a));
      const oldB = before.get(key(b));
      if (!oldA || !oldB) continue;
      if (
        !input.before.complete ||
        !input.after.complete ||
        oldA.name === null ||
        oldB.name === null ||
        a.name === null ||
        b.name === null ||
        oldA.purpose === null ||
        oldB.purpose === null ||
        a.purpose === null ||
        b.purpose === null
      ) {
        inconclusive++;
        continue;
      }
      if (
        a.name !== b.name ||
        oldA.name === oldB.name ||
        a.purpose === b.purpose ||
        oldA.purpose === oldB.purpose
      ) {
        unchanged++;
        continue;
      }
      if (
        matchChange(changed, a.location.path, a.location.line) !== 'changed_line' &&
        matchChange(changed, b.location.path, b.location.line) !== 'changed_line'
      ) {
        unchanged++;
        continue;
      }
      const [first, second] = key(a) < key(b) ? [a, b] : [b, a];
      observations.push({
        code: 'navigation_landmark_name_convergence',
        page: a.page,
        treeScope: a.treeScope,
        firstLandmark: first.id,
        secondLandmark: second.id,
        name: a.name,
        firstPurpose: first.purpose!,
        secondPurpose: second.purpose!,
        firstLocation: first.location,
        secondLocation: second.location,
        wcag: [...input.mapping.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  observations.sort(
    (a, b) =>
      compare(a.page, b.page) ||
      compare(a.treeScope, b.treeScope) ||
      compare(a.firstLandmark, b.firstLandmark) ||
      compare(a.secondLandmark, b.secondLandmark),
  );
  return {
    validatorVersion: ARIA_LANDMARK_NAME_CONVERGENCE_VERSION,
    mappingVersion: input.mapping.version,
    observations,
    inconclusive,
    unchanged,
    evidenceCeiling: 'static_tool',
  };
}
