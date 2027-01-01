import {
  correlateGherkinOutlineTrace,
  type GherkinOutlineExampleRow,
  type GherkinOutlineExamplesBlock,
  type GherkinScenarioOutline,
} from './gherkin-outline-trace.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline conflict detection between inherited Gherkin Background preconditions and Scenario Outline setup. */
export const GHERKIN_BACKGROUND_TRACE_CONFLICT_VERSION = '1.0.0';

export type GherkinPreconditionScope = 'feature_background' | 'rule_background';
export type GherkinStepPhase = 'given' | 'when';

export type GherkinAssignmentValue =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'column'; readonly name: string };

export interface GherkinNormalizedStep {
  readonly line: number;
  readonly phase: GherkinStepPhase;
  /** Caller-normalized explicit subject key; arbitrary prose is never parsed. */
  readonly subject: string;
  readonly value: GherkinAssignmentValue;
}

export interface GherkinBackgroundRule {
  readonly id: string;
  readonly background: readonly GherkinNormalizedStep[];
}

export interface GherkinBackgroundConflictRow extends GherkinOutlineExampleRow {
  /** Example column bindings for this row; raw values are never emitted in diagnostics. */
  readonly bindings?: Readonly<Record<string, string>>;
}

export interface GherkinBackgroundConflictExamplesBlock extends GherkinOutlineExamplesBlock {
  readonly rows: readonly GherkinBackgroundConflictRow[];
}

export interface GherkinBackgroundConflictOutline extends GherkinScenarioOutline {
  /** Optional rule ID within the same feature; unrelated rule backgrounds never apply. */
  readonly ruleId?: string;
  /** Caller-normalized steps declared directly on the Scenario Outline. */
  readonly setup: readonly GherkinNormalizedStep[];
  readonly examples: readonly GherkinBackgroundConflictExamplesBlock[];
}

export interface GherkinBackgroundConflictFeature {
  readonly path: string;
  readonly featureBackground: readonly GherkinNormalizedStep[];
  readonly rules: readonly GherkinBackgroundRule[];
}

export interface GherkinBackgroundTraceConflictInput {
  readonly features: readonly GherkinBackgroundConflictFeature[];
  readonly outlines: readonly GherkinBackgroundConflictOutline[];
  /** Explicit subject keys declared as single-valued preconditions. */
  readonly singleValuedSubjects: readonly string[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

export interface GherkinConflictAssignmentRef {
  readonly scope: GherkinPreconditionScope | 'scenario_setup';
  readonly stepLine: number;
  readonly valueKind: 'literal' | 'column';
  readonly column?: string;
}

export interface GherkinBackgroundTraceConflict {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly subject: string;
  readonly inherited: GherkinConflictAssignmentRef;
  readonly concrete: GherkinConflictAssignmentRef;
  readonly requirements: readonly RequirementTraceReference[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinUnresolvedBinding {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly scope: GherkinPreconditionScope | 'scenario_setup';
  readonly stepLine: number;
  readonly subject: string;
  readonly column: string;
  readonly reason: 'missing_binding';
}

export interface GherkinBackgroundTraceConflictResult {
  readonly version: string;
  readonly evidenceLevel: 'model_inferred';
  readonly conflicts: readonly GherkinBackgroundTraceConflict[];
  readonly unresolvedBindings: readonly GherkinUnresolvedBinding[];
  readonly ambiguous: readonly {
    readonly path: string;
    readonly line: number;
    readonly scenario: string;
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
    readonly candidates: readonly AuthorizedRequirementTraceTarget[];
  }[];
  readonly missing: readonly {
    readonly path: string;
    readonly line: number;
    readonly scenario: string;
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
    readonly status: 'missing' | 'unknown';
  }[];
}

const LIMIT = 10_000;
const MAX_LINE = 1_000_000;
const MAX_VALUE_LENGTH = 512;

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_LINE;
const validKey = (value: unknown, max = 128): value is string =>
  text(value, max) && /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rowKey = (path: string, rowLine: number, scenario: string) =>
  JSON.stringify([path, rowLine, scenario]);
const refIdentity = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

function invalidInput(): never {
  throw new Error('Invalid gherkin background trace conflict input');
}

function validateStep(step: unknown): GherkinNormalizedStep {
  if (!step || typeof step !== 'object') invalidInput();
  const candidate = step as Partial<GherkinNormalizedStep>;
  if (
    !validLine(candidate.line) ||
    (candidate.phase !== 'given' && candidate.phase !== 'when') ||
    !validKey(candidate.subject) ||
    !candidate.value ||
    typeof candidate.value !== 'object'
  )
    invalidInput();

  const value = candidate.value as Partial<GherkinAssignmentValue>;
  if (value.kind === 'literal') {
    if (typeof value.value !== 'string' || value.value.length > MAX_VALUE_LENGTH) invalidInput();
    return {
      line: candidate.line,
      phase: candidate.phase,
      subject: candidate.subject,
      value: { kind: 'literal', value: value.value },
    };
  }
  if (value.kind === 'column') {
    if (!validKey(value.name)) invalidInput();
    return {
      line: candidate.line,
      phase: candidate.phase,
      subject: candidate.subject,
      value: { kind: 'column', name: value.name },
    };
  }
  invalidInput();
}

function validateBindings(bindings: unknown): Readonly<Record<string, string>> {
  if (bindings === undefined) return Object.create(null) as Record<string, string>;
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) invalidInput();
  const keys = Object.keys(bindings);
  if (keys.length > LIMIT) invalidInput();
  const result = Object.create(null) as Record<string, string>;
  for (const key of keys) {
    if (!validKey(key)) invalidInput();
    const raw = (bindings as Record<string, unknown>)[key];
    if (typeof raw !== 'string' || raw.length > MAX_VALUE_LENGTH) invalidInput();
    result[key] = raw;
  }
  return result;
}

interface ScopedStep {
  readonly scope: GherkinPreconditionScope | 'scenario_setup';
  readonly step: GherkinNormalizedStep;
}

function resolveStepValue(
  scoped: ScopedStep,
  bindings: Readonly<Record<string, string>>,
):
  | { readonly resolved: true; readonly value: string }
  | { readonly resolved: false; readonly column: string } {
  if (scoped.step.value.kind === 'literal') {
    return { resolved: true, value: scoped.step.value.value };
  }
  const name = scoped.step.value.name;
  if (!Object.hasOwn(bindings, name)) {
    return { resolved: false, column: name };
  }
  return { resolved: true, value: bindings[name]! };
}

function toAssignmentRef(scoped: ScopedStep): GherkinConflictAssignmentRef {
  if (scoped.step.value.kind === 'column') {
    return {
      scope: scoped.scope,
      stepLine: scoped.step.line,
      valueKind: 'column',
      column: scoped.step.value.name,
    };
  }
  return {
    scope: scoped.scope,
    stepLine: scoped.step.line,
    valueKind: 'literal',
  };
}

/**
 * Detects conflicts between inherited Feature/Rule Background Given preconditions
 * and concrete Scenario Outline Given setup for requirement-linked example rows.
 *
 * Callers must parse feature files, normalize explicit Given/When assignments and
 * subject keys, declare single-valued precondition subjects, and authorize
 * linkedTargets bound to the same repository snapshot.
 */
export function detectGherkinBackgroundTraceConflicts(
  input: GherkinBackgroundTraceConflictInput,
): GherkinBackgroundTraceConflictResult {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.features) ||
    !Array.isArray(input.outlines) ||
    !Array.isArray(input.singleValuedSubjects) ||
    !Array.isArray(input.linkedTargets) ||
    input.features.length > LIMIT ||
    input.outlines.length > LIMIT ||
    input.singleValuedSubjects.length > LIMIT ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    invalidInput();

  const singleValued = new Set<string>();
  for (const subject of input.singleValuedSubjects) {
    if (!validKey(subject)) invalidInput();
    singleValued.add(subject);
  }

  let stepCount = 0;
  const featureMap = new Map<
    string,
    {
      readonly featureBackground: readonly GherkinNormalizedStep[];
      readonly rules: ReadonlyMap<string, readonly GherkinNormalizedStep[]>;
    }
  >();

  for (const feature of input.features) {
    if (
      !feature ||
      typeof feature !== 'object' ||
      !pathValid(feature.path) ||
      featureMap.has(feature.path) ||
      !Array.isArray(feature.featureBackground) ||
      !Array.isArray(feature.rules)
    )
      invalidInput();

    stepCount += feature.featureBackground.length;
    if (stepCount > LIMIT) invalidInput();
    const featureBackground = feature.featureBackground.map(validateStep);

    const rules = new Map<string, readonly GherkinNormalizedStep[]>();
    for (const rule of feature.rules) {
      if (
        !rule ||
        typeof rule !== 'object' ||
        !validKey(rule.id) ||
        rules.has(rule.id) ||
        !Array.isArray(rule.background)
      )
        invalidInput();
      stepCount += rule.background.length;
      if (stepCount > LIMIT) invalidInput();
      rules.set(rule.id, rule.background.map(validateStep));
    }

    featureMap.set(feature.path, { featureBackground, rules });
  }

  interface NormalizedOutlineMeta {
    readonly outline: GherkinScenarioOutline;
    readonly inherited: readonly ScopedStep[];
    readonly concrete: readonly ScopedStep[];
    readonly bindingsByRowKey: ReadonlyMap<string, Readonly<Record<string, string>>>;
  }

  const outlineMetas: NormalizedOutlineMeta[] = [];
  const traceOutlines: GherkinScenarioOutline[] = [];
  const outlineMetaByLocation = new Map<string, NormalizedOutlineMeta>();
  const seenRowKeys = new Set<string>();
  let totalBindings = 0;

  for (const outline of input.outlines) {
    if (
      !outline ||
      typeof outline !== 'object' ||
      !pathValid(outline.path) ||
      !validLine(outline.line) ||
      !text(outline.name, 256) ||
      !Array.isArray(outline.setup) ||
      !Array.isArray(outline.examples) ||
      !Array.isArray(outline.references)
    )
      invalidInput();

    const feature = featureMap.get(outline.path);
    if (!feature) invalidInput();

    if (
      outline.ruleId !== undefined &&
      (!validKey(outline.ruleId) || !feature.rules.has(outline.ruleId))
    ) {
      invalidInput();
    }

    stepCount += outline.setup.length;
    if (stepCount > LIMIT) invalidInput();
    const setupSteps = outline.setup.map(validateStep);

    const inherited: ScopedStep[] = [];
    for (const step of feature.featureBackground) {
      if (step.phase === 'given' && singleValued.has(step.subject)) {
        inherited.push({ scope: 'feature_background', step });
      }
    }
    if (outline.ruleId !== undefined) {
      const ruleBackground = feature.rules.get(outline.ruleId)!;
      for (const step of ruleBackground) {
        if (step.phase === 'given' && singleValued.has(step.subject)) {
          inherited.push({ scope: 'rule_background', step });
        }
      }
    }

    const concrete: ScopedStep[] = [];
    for (const step of setupSteps) {
      if (step.phase === 'given' && singleValued.has(step.subject)) {
        concrete.push({ scope: 'scenario_setup', step });
      }
    }

    const bindingsByRowKey = new Map<string, Readonly<Record<string, string>>>();
    const normalizedBlocks: GherkinOutlineExamplesBlock[] = [];
    for (const block of outline.examples) {
      if (!block || typeof block !== 'object' || !Array.isArray(block.rows)) invalidInput();
      const rows: GherkinOutlineExampleRow[] = [];
      for (const row of block.rows) {
        if (!row || typeof row !== 'object' || !validLine(row.line)) invalidInput();
        const bindings = validateBindings(row.bindings);
        totalBindings += Object.keys(bindings).length;
        if (totalBindings > LIMIT) invalidInput();

        const key = rowKey(outline.path, row.line, outline.name);
        if (seenRowKeys.has(key)) invalidInput();
        seenRowKeys.add(key);

        bindingsByRowKey.set(key, bindings);
        rows.push({ line: row.line });
      }
      normalizedBlocks.push({
        line: block.line,
        ...(block.name !== undefined ? { name: block.name } : {}),
        references: block.references,
        rows,
      });
    }

    const traceOutline: GherkinScenarioOutline = {
      path: outline.path,
      line: outline.line,
      name: outline.name,
      references: outline.references,
      examples: normalizedBlocks,
    };
    const meta: NormalizedOutlineMeta = {
      outline: traceOutline,
      inherited,
      concrete,
      bindingsByRowKey,
    };
    outlineMetas.push(meta);
    traceOutlines.push(traceOutline);
    outlineMetaByLocation.set(JSON.stringify([outline.path, outline.line, outline.name]), meta);
  }

  const trace = correlateGherkinOutlineTrace({
    outlines: traceOutlines,
    linkedTargets: input.linkedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const authorizedByRow = new Map<string, Map<string, RequirementTraceReference>>();
  for (const resolved of trace.resolved) {
    const key = rowKey(resolved.path, resolved.line, resolved.scenario);
    const map = authorizedByRow.get(key) ?? new Map<string, RequirementTraceReference>();
    const ref: RequirementTraceReference = {
      kind: resolved.kind,
      identifier: resolved.identifier,
    };
    map.set(refIdentity(ref), ref);
    authorizedByRow.set(key, map);
  }

  const conflicts: GherkinBackgroundTraceConflict[] = [];
  const unresolvedBindings: GherkinUnresolvedBinding[] = [];
  const seenUnresolved = new Set<string>();

  for (const row of trace.rows) {
    const meta = outlineMetaByLocation.get(
      JSON.stringify([row.path, row.outlineLine, row.scenario]),
    );
    if (!meta) continue;

    const rKey = rowKey(row.path, row.rowLine, row.scenario);
    const bindings = meta.bindingsByRowKey.get(rKey) ?? Object.create(null);

    const resolvedInherited: Array<{ readonly scoped: ScopedStep; readonly value: string }> = [];
    for (const scoped of meta.inherited) {
      const outcome = resolveStepValue(scoped, bindings);
      if (outcome.resolved) {
        resolvedInherited.push({ scoped, value: outcome.value });
      } else {
        const uKey = JSON.stringify([
          row.path,
          row.outlineLine,
          row.examplesLine,
          row.rowLine,
          row.scenario,
          row.examplesName ?? '',
          scoped.scope,
          scoped.step.line,
          scoped.step.subject,
          outcome.column,
        ]);
        if (!seenUnresolved.has(uKey)) {
          seenUnresolved.add(uKey);
          unresolvedBindings.push({
            path: row.path,
            outlineLine: row.outlineLine,
            examplesLine: row.examplesLine,
            rowLine: row.rowLine,
            scenario: row.scenario,
            ...(row.examplesName ? { examplesName: row.examplesName } : {}),
            scope: scoped.scope,
            stepLine: scoped.step.line,
            subject: scoped.step.subject,
            column: outcome.column,
            reason: 'missing_binding',
          });
        }
      }
    }

    const resolvedConcrete: Array<{ readonly scoped: ScopedStep; readonly value: string }> = [];
    for (const scoped of meta.concrete) {
      const outcome = resolveStepValue(scoped, bindings);
      if (outcome.resolved) {
        resolvedConcrete.push({ scoped, value: outcome.value });
      } else {
        const uKey = JSON.stringify([
          row.path,
          row.outlineLine,
          row.examplesLine,
          row.rowLine,
          row.scenario,
          row.examplesName ?? '',
          scoped.scope,
          scoped.step.line,
          scoped.step.subject,
          outcome.column,
        ]);
        if (!seenUnresolved.has(uKey)) {
          seenUnresolved.add(uKey);
          unresolvedBindings.push({
            path: row.path,
            outlineLine: row.outlineLine,
            examplesLine: row.examplesLine,
            rowLine: row.rowLine,
            scenario: row.scenario,
            ...(row.examplesName ? { examplesName: row.examplesName } : {}),
            scope: scoped.scope,
            stepLine: scoped.step.line,
            subject: scoped.step.subject,
            column: outcome.column,
            reason: 'missing_binding',
          });
        }
      }
    }

    const requirementMap = authorizedByRow.get(rKey);
    if (!requirementMap || requirementMap.size === 0) continue;

    const requirements = [...requirementMap]
      .sort(([a], [b]) => compare(a, b))
      .map(([, ref]) => ref);

    for (const inh of resolvedInherited) {
      for (const conc of resolvedConcrete) {
        if (inh.scoped.step.subject !== conc.scoped.step.subject) continue;
        if (inh.value === conc.value) continue;

        conflicts.push({
          path: row.path,
          outlineLine: row.outlineLine,
          examplesLine: row.examplesLine,
          rowLine: row.rowLine,
          scenario: row.scenario,
          ...(row.examplesName ? { examplesName: row.examplesName } : {}),
          subject: inh.scoped.step.subject,
          inherited: toAssignmentRef(inh.scoped),
          concrete: toAssignmentRef(conc.scoped),
          requirements,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  conflicts.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      a.examplesLine - b.examplesLine ||
      a.rowLine - b.rowLine ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? '') ||
      compare(a.subject, b.subject) ||
      compare(a.inherited.scope, b.inherited.scope) ||
      a.inherited.stepLine - b.inherited.stepLine ||
      a.concrete.stepLine - b.concrete.stepLine,
  );

  unresolvedBindings.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      a.examplesLine - b.examplesLine ||
      a.rowLine - b.rowLine ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? '') ||
      compare(a.scope, b.scope) ||
      a.stepLine - b.stepLine ||
      compare(a.subject, b.subject) ||
      compare(a.column, b.column),
  );

  return {
    version: GHERKIN_BACKGROUND_TRACE_CONFLICT_VERSION,
    evidenceLevel: 'model_inferred',
    conflicts,
    unresolvedBindings,
    ambiguous: trace.ambiguous,
    missing: trace.missing,
  };
}
