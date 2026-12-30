/** Offline correlation of caller-normalized scenario references with authorized links. */
export const REQUIREMENT_TRACE_LINKS_VERSION = '1.0.0';

export type RequirementTraceTargetKind = 'issue' | 'project_requirement';
export interface RequirementTraceReference {
  readonly kind: RequirementTraceTargetKind;
  /** Fully scoped caller-normalized identifier, such as owner/repo#42. */
  readonly identifier: string;
}
export interface RequirementTraceScenario {
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
}
export interface AuthorizedRequirementTraceTarget extends RequirementTraceReference {
  /** Distinguishes independently authorized links when the same identifier conflicts. */
  readonly source?: string;
}

const LIMIT = 10000;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

function validReference(value: RequirementTraceReference): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    validKind(value.kind) &&
    validIdentifier(value.identifier)
  );
}

/** The caller must authenticate and authorize linkedTargets and bind them to the intended snapshot. */
export function correlateRequirementTraceLinks(input: {
  readonly scenarios: readonly RequirementTraceScenario[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.linkedTargets) ||
    input.scenarios.length > LIMIT ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid requirement trace input');

  let referenceCount = 0;
  const linked = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
  for (const target of input.linkedTargets) {
    if (!validReference(target) || (target.source !== undefined && !text(target.source, 64)))
      throw new Error('Invalid requirement trace input');
    const identity = JSON.stringify([target.kind, target.identifier, target.source ?? null]);
    const matches = linked.get(refKey(target)) ?? new Map();
    matches.set(identity, {
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
    });
    linked.set(refKey(target), matches);
  }

  const resolved: {
    path: string;
    line: number;
    scenario: string;
    kind: RequirementTraceTargetKind;
    identifier: string;
    evidenceLevel: 'model_inferred';
  }[] = [];
  const ambiguous: {
    path: string;
    line: number;
    scenario: string;
    kind: RequirementTraceTargetKind;
    identifier: string;
    candidates: AuthorizedRequirementTraceTarget[];
  }[] = [];
  const missingByKey = new Map<
    string,
    {
      path: string;
      line: number;
      scenario: string;
      kind: RequirementTraceTargetKind;
      identifier: string;
      status: 'missing' | 'unknown';
    }
  >();

  for (const scenario of input.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !pathValid(scenario.path) ||
      !Number.isSafeInteger(scenario.line) ||
      scenario.line < 1 ||
      !text(scenario.name, 256) ||
      !Array.isArray(scenario.references) ||
      (referenceCount += scenario.references.length) > LIMIT
    )
      throw new Error('Invalid requirement trace input');

    const uniqueReferences = new Map<string, RequirementTraceReference>();
    for (const reference of scenario.references) {
      if (!validReference(reference)) throw new Error('Invalid requirement trace input');
      uniqueReferences.set(refKey(reference), {
        kind: reference.kind,
        identifier: reference.identifier,
      });
    }
    for (const [, reference] of [...uniqueReferences].sort(([a], [b]) => compare(a, b))) {
      const base = {
        path: scenario.path,
        line: scenario.line,
        scenario: scenario.name,
        ...reference,
      };
      const candidates = [...(linked.get(refKey(reference))?.values() ?? [])].sort((a, b) =>
        compare(JSON.stringify(a), JSON.stringify(b)),
      );
      if (candidates.length === 1) {
        resolved.push({ ...base, evidenceLevel: 'model_inferred' });
      } else if (candidates.length > 1) {
        ambiguous.push({ ...base, candidates });
      } else {
        const key = JSON.stringify([
          scenario.path,
          scenario.line,
          scenario.name,
          refKey(reference),
        ]);
        missingByKey.set(key, { ...base, status: input.inventoryComplete ? 'missing' : 'unknown' });
      }
    }
  }
  const sortLocation = (
    a: { path: string; line: number; scenario: string; kind: string; identifier: string },
    b: typeof a,
  ) =>
    compare(a.path, b.path) ||
    a.line - b.line ||
    compare(a.scenario, b.scenario) ||
    compare(a.kind, b.kind) ||
    compare(a.identifier, b.identifier);
  resolved.sort(sortLocation);
  ambiguous.sort(sortLocation);
  const missing = [...missingByKey.values()].sort(sortLocation);
  return { version: REQUIREMENT_TRACE_LINKS_VERSION, resolved, ambiguous, missing };
}
