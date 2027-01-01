import {
  projectRadonComplexity,
  type RadonComplexityInput,
  type RadonComplexityObservation,
} from './radon-complexity-evidence.js';

export const RADON_FUNCTION_COMPLEXITY_DRIFT_VERSION = '1.0.0';
const FUNCTION_LIMIT = 100_000;

export interface RadonFunctionReference {
  readonly path: string;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface RadonFunctionCorrespondence {
  readonly identity: string;
  readonly before: RadonFunctionReference | null;
  readonly after: RadonFunctionReference | null;
}

export interface RadonFunctionComplexityInput {
  readonly before: RadonComplexityInput;
  readonly after: RadonComplexityInput;
  /** Caller-established correspondence; spans disambiguate nested equal names. */
  readonly correspondence: readonly RadonFunctionCorrespondence[];
}

export interface RadonFunctionComplexityDelta {
  readonly identity: string;
  readonly name: string;
  readonly status: 'measured' | 'new' | 'missing';
  readonly before: number | null;
  readonly after: number | null;
  readonly change: number | null;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function key(path: string, observation: RadonComplexityObservation): string {
  return JSON.stringify([
    path,
    observation.name,
    observation.line,
    observation.column,
    observation.endLine,
    observation.endColumn,
  ]);
}

function referenceKey(value: RadonFunctionReference): string {
  return JSON.stringify([
    value.path,
    value.name,
    value.line,
    value.column,
    value.endLine,
    value.endColumn,
  ]);
}

/** Compares caller-matched normalized Radon functions without parsing source. */
export function compareRadonFunctionComplexity(input: RadonFunctionComplexityInput): {
  readonly validatorVersion: typeof RADON_FUNCTION_COMPLEXITY_DRIFT_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly evidenceLevel?: 'static_tool';
  readonly tool: { readonly name: 'radon'; readonly version: string };
  readonly functions: readonly RadonFunctionComplexityDelta[];
  readonly incompleteReasons: readonly ('parsing-error' | 'unmatched-functions')[];
} {
  const invalid = (): never => {
    throw new Error('invalid Radon function complexity comparison');
  };
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.correspondence) ||
    input.correspondence.length > FUNCTION_LIMIT
  )
    return invalid();
  const validate = (snapshot: RadonComplexityInput) =>
    projectRadonComplexity({ ...snapshot, threshold: 0 });
  const beforeProjection = validate(input.before);
  const afterProjection = validate(input.after);
  if (beforeProjection.tool.version !== afterProjection.tool.version)
    throw new Error('incompatible Radon reports');

  const observations = (snapshot: RadonComplexityInput) => {
    const map = new Map<string, RadonComplexityObservation>();
    for (const report of snapshot.reports)
      if (report.status === 'measured')
        for (const item of report.observations) map.set(key(report.path, item), item);
    return map;
  };
  const before = observations(input.before);
  const after = observations(input.after);
  const usedBefore = new Set<string>();
  const usedAfter = new Set<string>();
  const identities = new Set<string>();
  const deltas: RadonFunctionComplexityDelta[] = [];
  for (const pair of input.correspondence) {
    if (
      !pair ||
      typeof pair !== 'object' ||
      Array.isArray(pair) ||
      !validIdentity(pair.identity) ||
      identities.has(pair.identity) ||
      (pair.before === null && pair.after === null)
    )
      return invalid();
    identities.add(pair.identity);
    const beforeKey = pair.before === null ? null : referenceKey(pair.before);
    const afterKey = pair.after === null ? null : referenceKey(pair.after);
    if (
      (beforeKey !== null && (!before.has(beforeKey) || usedBefore.has(beforeKey))) ||
      (afterKey !== null && (!after.has(afterKey) || usedAfter.has(afterKey)))
    )
      throw new Error('conflicting Radon function correspondence');
    const old = beforeKey === null ? undefined : before.get(beforeKey);
    const next = afterKey === null ? undefined : after.get(afterKey);
    if (beforeKey !== null) usedBefore.add(beforeKey);
    if (afterKey !== null) usedAfter.add(afterKey);
    deltas.push(
      old && next
        ? {
            identity: pair.identity,
            name: next.name,
            status: 'measured',
            before: old.complexity,
            after: next.complexity,
            change: next.complexity - old.complexity,
          }
        : old
          ? {
              identity: pair.identity,
              name: old.name,
              status: 'missing',
              before: old.complexity,
              after: null,
              change: null,
            }
          : {
              identity: pair.identity,
              name: next!.name,
              status: 'new',
              before: null,
              after: next!.complexity,
              change: null,
            },
    );
  }
  deltas.sort((a, b) => a.identity.localeCompare(b.identity));
  const incompleteReasons: ('parsing-error' | 'unmatched-functions')[] = [];
  if (beforeProjection.parsingErrors.length || afterProjection.parsingErrors.length)
    incompleteReasons.push('parsing-error');
  if (usedBefore.size !== before.size || usedAfter.size !== after.size)
    incompleteReasons.push('unmatched-functions');
  const complete = incompleteReasons.length === 0;
  return Object.freeze({
    validatorVersion: RADON_FUNCTION_COMPLEXITY_DRIFT_VERSION,
    status: complete ? 'complete' : 'incomplete',
    ...(complete ? { evidenceLevel: 'static_tool' as const } : {}),
    tool: Object.freeze({ name: 'radon' as const, version: beforeProjection.tool.version }),
    functions: Object.freeze(deltas),
    incompleteReasons: Object.freeze(incompleteReasons),
  });
}
