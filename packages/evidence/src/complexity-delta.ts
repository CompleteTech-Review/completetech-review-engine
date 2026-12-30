/** Compares caller-normalized complexity observations; it does not parse or measure code. */
export const COMPLEXITY_DELTA_VERSION = '1.0.0';
const OBSERVATION_LIMIT = 10000;

export interface ComplexityObservation {
  /** Independently supplied stable identity for this function across revisions. */
  readonly identity: string;
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly value: number;
}

export interface ComplexitySnapshot {
  readonly metric: string;
  readonly version: string;
  readonly observations: readonly ComplexityObservation[];
}

export interface ComplexityDeltaInput {
  readonly before: ComplexitySnapshot;
  readonly after: ComplexitySnapshot;
}

export interface ComplexityFunctionDelta {
  readonly identity: string;
  readonly name: string;
  readonly status: 'measured' | 'new' | 'missing';
  readonly before: number | null;
  readonly after: number | null;
  readonly change: number | null;
}

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeSnapshot(value: ComplexitySnapshot): Map<string, ComplexityObservation> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !validText(value.metric, 128) ||
    !/^[a-z][a-z0-9-]*$/.test(value.metric) ||
    !validText(value.version, 128) ||
    !Array.isArray(value.observations) ||
    value.observations.length > OBSERVATION_LIMIT
  )
    throw new Error('invalid complexity observations');

  const result = new Map<string, ComplexityObservation>();
  for (const observation of value.observations) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      Array.isArray(observation) ||
      !validText(observation.identity, 512) ||
      !validText(observation.name, 512) ||
      !validFile(observation.file) ||
      !Number.isSafeInteger(observation.line) ||
      observation.line < 1 ||
      !Number.isSafeInteger(observation.value) ||
      observation.value < 0 ||
      result.has(observation.identity)
    )
      throw new Error('invalid complexity observations');
    result.set(observation.identity, {
      identity: observation.identity,
      name: observation.name,
      file: observation.file,
      line: observation.line,
      value: observation.value,
    });
  }
  return result;
}

/** Caller must establish identity stability and observation completeness for both revisions. */
export function compareComplexity(input: ComplexityDeltaInput): {
  readonly validatorVersion: typeof COMPLEXITY_DELTA_VERSION;
  readonly metric: string;
  readonly measurementVersion: string;
  readonly evidenceLevel: 'model_inferred';
  readonly functions: readonly ComplexityFunctionDelta[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid complexity observations');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (input.before.metric !== input.after.metric || input.before.version !== input.after.version)
    throw new Error('incompatible complexity measurements');

  const identities = [...new Set([...before.keys(), ...after.keys()])].sort();
  const functions = identities.map((identity): ComplexityFunctionDelta => {
    const previous = before.get(identity);
    const next = after.get(identity);
    if (previous && next) {
      return {
        identity,
        name: next.name,
        status: 'measured',
        before: previous.value,
        after: next.value,
        change: next.value - previous.value,
      };
    }
    if (previous) {
      return {
        identity,
        name: previous.name,
        status: 'missing',
        before: previous.value,
        after: null,
        change: null,
      };
    }
    return {
      identity,
      name: next!.name,
      status: 'new',
      before: null,
      after: next!.value,
      change: null,
    };
  });

  return {
    validatorVersion: COMPLEXITY_DELTA_VERSION,
    metric: input.before.metric,
    measurementVersion: input.before.version,
    evidenceLevel: 'model_inferred',
    functions,
  };
}
