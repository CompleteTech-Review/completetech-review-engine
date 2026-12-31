import { repositoryRelativePath } from './changed-lines.js';

/** Evaluates caller-normalized current-state observations; it does not inspect source. */
export const ARIA_CURRENT_SET_CONFLICTS_VERSION = '1.0.0';
export const ARIA_CURRENT_SET_CONFLICTS_MAX_ITEMS = 1000;

export type AriaCurrentState =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'resolved';
      readonly value: 'false' | 'page' | 'step' | 'location' | 'date' | 'time' | 'true';
    }
  | { readonly kind: 'unresolved' };

export interface AriaCurrentSetObservation {
  readonly document: string;
  readonly set: string;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly current: AriaCurrentState;
}

export interface AriaCurrentSetConflictsInput {
  readonly mapping: { readonly version: string; readonly wcag: readonly string[] };
  readonly observations: readonly AriaCurrentSetObservation[];
  /** False means the caller cannot guarantee that every member of this explicit set was supplied. */
  readonly membershipComplete: boolean;
}

export interface AriaCurrentSetDiagnostic {
  readonly code: 'multiple_current' | 'incomplete_evaluation';
  readonly document: string;
  readonly set: string;
  readonly locations: readonly {
    readonly path: string;
    readonly line: number;
    readonly column?: number;
  }[];
  readonly currentValues: readonly string[];
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaCurrentSetConflictsResult {
  readonly validatorVersion: typeof ARIA_CURRENT_SET_CONFLICTS_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaCurrentSetDiagnostic[];
  readonly status: 'complete' | 'incomplete';
  readonly evidenceCeiling: 'static_tool';
}

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function invalid(): never {
  throw new Error('invalid normalized input');
}
function validPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) return false;
  try {
    repositoryRelativePath(value, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function isCurrent(state: AriaCurrentState): boolean {
  return state.kind === 'resolved' && state.value !== 'false';
}
function stateValue(state: AriaCurrentState): string {
  return state.kind === 'unresolved'
    ? 'unresolved'
    : state.kind === 'absent'
      ? 'absent'
      : state.value;
}
function locationKey(location: AriaCurrentSetObservation['location']): string {
  return JSON.stringify([location.path, location.line, location.column ?? 0]);
}

/** Group only by explicit document and set membership supplied by the caller. */
export function detectAriaCurrentSetConflicts(
  input: AriaCurrentSetConflictsInput,
): AriaCurrentSetConflictsResult {
  if (
    !input ||
    !input.mapping ||
    !version(input.mapping.version) ||
    !Array.isArray(input.mapping.wcag) ||
    input.mapping.wcag.length < 1 ||
    input.mapping.wcag.length > 10 ||
    input.mapping.wcag.some(
      (criterion) => typeof criterion !== 'string' || !/^[1-4]\.\d+\.\d+$/.test(criterion),
    ) ||
    new Set(input.mapping.wcag).size !== input.mapping.wcag.length ||
    !Array.isArray(input.observations) ||
    input.observations.length > ARIA_CURRENT_SET_CONFLICTS_MAX_ITEMS ||
    typeof input.membershipComplete !== 'boolean'
  )
    invalid();

  const groups = new Map<string, AriaCurrentSetObservation[]>();
  for (const observation of input.observations) {
    if (
      !observation ||
      !id(observation.document) ||
      !id(observation.set) ||
      !observation.location ||
      !validPath(observation.location.path) ||
      !positive(observation.location.line) ||
      (observation.location.column !== undefined && !positive(observation.location.column)) ||
      !observation.current ||
      !(['absent', 'resolved', 'unresolved'] as const).includes(observation.current.kind) ||
      (observation.current.kind === 'resolved' &&
        !['false', 'page', 'step', 'location', 'date', 'time', 'true'].includes(
          observation.current.value,
        ))
    )
      invalid();
    const key = JSON.stringify([observation.document, observation.set]);
    const members = groups.get(key) ?? [];
    members.push(observation);
    groups.set(key, members);
  }

  const diagnostics: AriaCurrentSetDiagnostic[] = [];
  let incomplete = false;
  for (const members of groups.values()) {
    const first = members[0]!;
    const currents = members.filter((member) => isCurrent(member.current));
    const locations = [
      ...new Map(
        currents.map((member) => [
          locationKey(member.location),
          {
            path: member.location.path,
            line: member.location.line,
            ...(member.location.column === undefined ? {} : { column: member.location.column }),
          },
        ]),
      ).values(),
    ].sort((a, b) => {
      const left = locationKey(a);
      const right = locationKey(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
    const uncertain =
      !input.membershipComplete || members.some((member) => member.current.kind === 'unresolved');
    if (uncertain) {
      incomplete = true;
      diagnostics.push({
        code: 'incomplete_evaluation',
        document: first.document,
        set: first.set,
        locations: [
          ...new Map(
            members.map((member) => [locationKey(member.location), member.location]),
          ).values(),
        ]
          .map(({ path, line, column }) => ({
            path,
            line,
            ...(column === undefined ? {} : { column }),
          }))
          .sort((a, b) => {
            const left = locationKey(a);
            const right = locationKey(b);
            return left < right ? -1 : left > right ? 1 : 0;
          }),
        currentValues: [...new Set(members.map((member) => stateValue(member.current)))].sort(),
        wcag: [...input.mapping.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
    if (currents.length > 1) {
      diagnostics.push({
        code: 'multiple_current',
        document: first.document,
        set: first.set,
        locations,
        currentValues: [...new Set(currents.map((member) => stateValue(member.current)))].sort(),
        wcag: [...input.mapping.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }
  diagnostics.sort((a, b) => {
    const left = JSON.stringify([a.document, a.set, a.code]);
    const right = JSON.stringify([b.document, b.set, b.code]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    validatorVersion: ARIA_CURRENT_SET_CONFLICTS_VERSION,
    mappingVersion: input.mapping.version,
    diagnostics,
    status: incomplete ? 'incomplete' : 'complete',
    evidenceCeiling: 'static_tool',
  };
}
