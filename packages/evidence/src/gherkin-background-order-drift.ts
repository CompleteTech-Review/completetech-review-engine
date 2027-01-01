import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

export const GHERKIN_BACKGROUND_ORDER_DRIFT_VERSION = '1.0.0';
export const GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS = {
  maxRecords: 10_000,
  maxStepsPerScope: 500,
  maxPairComparisons: 1_000_000,
  maxOutputInversions: 1_000,
} as const;

export interface GherkinBackgroundOrderStep {
  readonly id: string;
  readonly line: number;
}
export interface GherkinBackgroundOrderRule {
  readonly id: string;
  readonly backgroundSteps: readonly GherkinBackgroundOrderStep[];
}
export interface GherkinBackgroundOrderScenario {
  readonly id: string;
  readonly line: number;
  readonly name: string;
  readonly ruleId?: string;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinBackgroundOrderFeature {
  readonly path: string;
  readonly featureBackgroundSteps: readonly GherkinBackgroundOrderStep[];
  readonly rules: readonly GherkinBackgroundOrderRule[];
  readonly scenarios: readonly GherkinBackgroundOrderScenario[];
}
export interface GherkinBackgroundOrderSnapshot {
  readonly features: readonly GherkinBackgroundOrderFeature[];
  readonly complete: boolean;
}

export interface GherkinBackgroundOrderInversion {
  readonly scenarioId: string;
  readonly earlierStepId: string;
  readonly laterStepId: string;
  readonly beforeLines: { readonly earlierStep: number; readonly laterStep: number };
  readonly afterLines: { readonly earlierStep: number; readonly laterStep: number };
  readonly previousLocation: {
    readonly path: string;
    readonly line: number;
    readonly name: string;
  };
  readonly headLocation: { readonly path: string; readonly line: number; readonly name: string };
  readonly affectedRequirements: readonly {
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
    readonly source?: string;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const txt = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const pathOk = (v: unknown): v is string =>
  txt(v, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const validStep = (s: GherkinBackgroundOrderStep) =>
  !!s && txt(s.id, 128) && Number.isSafeInteger(s.line) && s.line > 0 && s.line <= 1_000_000;
const key = (path: string, id: string) => JSON.stringify([path, id]);
type ScenarioRow = GherkinBackgroundOrderScenario & {
  path: string;
  steps: readonly GherkinBackgroundOrderStep[];
};

function readSnapshot(snapshot: GherkinBackgroundOrderSnapshot): Map<string, ScenarioRow> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.features) ||
    snapshot.features.length > GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxRecords ||
    typeof snapshot.complete !== 'boolean'
  )
    throw new Error('Invalid Gherkin background order drift input');
  const rows = new Map<string, ScenarioRow>();
  const paths = new Set<string>();
  let count = 0;
  for (const feature of snapshot.features) {
    if (
      !feature ||
      !pathOk(feature.path) ||
      paths.has(feature.path) ||
      !Array.isArray(feature.featureBackgroundSteps) ||
      !Array.isArray(feature.rules) ||
      !Array.isArray(feature.scenarios)
    )
      throw new Error('Invalid Gherkin background order drift input');
    paths.add(feature.path);
    count +=
      feature.scenarios.length + feature.rules.length + feature.featureBackgroundSteps.length;
    const rules = new Map<string, GherkinBackgroundOrderRule>();
    for (const rule of feature.rules) {
      if (
        !rule ||
        !txt(rule.id, 128) ||
        rules.has(rule.id) ||
        !Array.isArray(rule.backgroundSteps) ||
        rule.backgroundSteps.length > GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxStepsPerScope
      )
        throw new Error('Invalid Gherkin background order drift input');
      count += rule.backgroundSteps.length;
      for (const step of rule.backgroundSteps)
        if (!validStep(step)) throw new Error('Invalid Gherkin background order drift input');
      rules.set(rule.id, rule);
    }
    for (const step of feature.featureBackgroundSteps)
      if (!validStep(step)) throw new Error('Invalid Gherkin background order drift input');
    for (const scenario of feature.scenarios) {
      if (
        !scenario ||
        !txt(scenario.id, 256) ||
        !Number.isSafeInteger(scenario.line) ||
        scenario.line < 1 ||
        scenario.line > 1_000_000 ||
        !txt(scenario.name, 256) ||
        (scenario.ruleId !== undefined &&
          (!txt(scenario.ruleId, 128) || !rules.has(scenario.ruleId))) ||
        (snapshot.complete && scenario.ruleId === undefined) ||
        !Array.isArray(scenario.references)
      )
        throw new Error('Invalid Gherkin background order drift input');
      count += scenario.references.length;
      const id = key(feature.path, scenario.id);
      if (rows.has(id)) throw new Error('Invalid Gherkin background order drift input');
      const ruleSteps =
        scenario.ruleId === undefined ? [] : rules.get(scenario.ruleId)!.backgroundSteps;
      rows.set(id, {
        ...scenario,
        path: feature.path,
        steps: [...feature.featureBackgroundSteps, ...ruleSteps],
      });
    }
    if (count > GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxRecords)
      throw new Error('Invalid Gherkin background order drift input');
  }
  return rows;
}

/** Compares caller-resolved inherited setup order; it does not parse Gherkin or imply execution. */
export function detectGherkinBackgroundOrderDrift(input: {
  readonly previous: GherkinBackgroundOrderSnapshot;
  readonly head: GherkinBackgroundOrderSnapshot;
  readonly correspondenceComplete: boolean;
  readonly previousTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly headTargets: readonly AuthorizedRequirementTraceTarget[];
}) {
  if (
    !input ||
    typeof input.correspondenceComplete !== 'boolean' ||
    !Array.isArray(input.previousTargets) ||
    !Array.isArray(input.headTargets) ||
    input.previousTargets.length > GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxRecords ||
    input.headTargets.length > GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxRecords
  )
    throw new Error('Invalid Gherkin background order drift input');
  const previous = readSnapshot(input.previous);
  const head = readSnapshot(input.head);
  const empty = () => ({
    version: GHERKIN_BACKGROUND_ORDER_DRIFT_VERSION,
    evidenceLevel: 'model_inferred' as const,
    representsTestExecution: false as const,
    status: 'inconclusive' as const,
    inversions: [] as GherkinBackgroundOrderInversion[],
    totalInversions: 0,
    truncated: false,
    unassessed: ['incomplete_inheritance'] as const,
  });
  if (!input.previous.complete || !input.head.complete || !input.correspondenceComplete)
    return empty();
  const linkTargets = (
    rows: Map<string, ScenarioRow>,
    targets: readonly AuthorizedRequirementTraceTarget[],
  ) => {
    const result = correlateRequirementTraceLinks({
      scenarios: [...rows.values()].map(({ path, line, name, references }) => ({
        path,
        line,
        name,
        references,
      })),
      linkedTargets: targets,
      inventoryComplete: true,
    });
    const byLoc = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
    for (const row of result.resolved) {
      const target = targets.filter((t) => t.kind === row.kind && t.identifier === row.identifier);
      if (target.length !== 1) continue;
      const k = JSON.stringify([row.path, row.line, row.scenario]);
      const refs = byLoc.get(k) ?? new Map();
      refs.set(JSON.stringify([row.kind, row.identifier]), target[0]!);
      byLoc.set(k, refs);
    }
    return byLoc;
  };
  const beforeLinks = linkTargets(previous, input.previousTargets);
  const afterLinks = linkTargets(head, input.headTargets);
  const inversions: GherkinBackgroundOrderInversion[] = [];
  const unassessed: string[] = [];
  let totalInversions = 0;
  let comparisons = 0;
  let workBoundHit = false;
  const scenarioIds = [...previous.keys()].filter((k) => head.has(k)).sort(cmp);
  for (const scenarioKey of scenarioIds) {
    const before = previous.get(scenarioKey)!;
    const after = head.get(scenarioKey)!;
    const locKey = (s: ScenarioRow) => JSON.stringify([s.path, s.line, s.name]);
    const priorReq = beforeLinks.get(locKey(before));
    const nextReq = afterLinks.get(locKey(after));
    const reqs = [...(priorReq ?? new Map()).entries()]
      .filter(([k, v]) => {
        const n = nextReq?.get(k);
        return n && n.source === v.source;
      })
      .map(([, v]) => v)
      .sort(
        (a, b) =>
          cmp(a.kind, b.kind) ||
          cmp(a.identifier, b.identifier) ||
          cmp(a.source ?? '', b.source ?? ''),
      );
    if (!reqs.length) continue;
    const beforeCounts = new Map<string, number>(),
      afterCounts = new Map<string, number>();
    for (const s of before.steps) beforeCounts.set(s.id, (beforeCounts.get(s.id) ?? 0) + 1);
    for (const s of after.steps) afterCounts.set(s.id, (afterCounts.get(s.id) ?? 0) + 1);
    if ([...beforeCounts.values(), ...afterCounts.values()].some((n) => n > 1)) {
      unassessed.push(`ambiguous_step_identity:${after.id}`);
      continue;
    }
    const bMap = new Map(before.steps.map((s, i) => [s.id, { ...s, index: i }]));
    const common = after.steps
      .map((s, i) => ({ ...s, index: i, before: bMap.get(s.id) }))
      .filter((s) => s.before);
    for (let i = 0; i < common.length; i++)
      for (let j = i + 1; j < common.length; j++) {
        if (++comparisons > GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxPairComparisons) {
          workBoundHit = true;
          break;
        }
        const a = common[i]!,
          b = common[j]!;
        if (a.before!.index < b.before!.index) continue;
        totalInversions++;
        const earlier = b,
          later = a;
        if (inversions.length < GHERKIN_BACKGROUND_ORDER_DRIFT_LIMITS.maxOutputInversions)
          inversions.push({
            scenarioId: after.id,
            earlierStepId: earlier.id,
            laterStepId: later.id,
            beforeLines: { earlierStep: earlier.before!.line, laterStep: later.before!.line },
            afterLines: { earlierStep: earlier.line, laterStep: later.line },
            previousLocation: { path: before.path, line: before.line, name: before.name },
            headLocation: { path: after.path, line: after.line, name: after.name },
            affectedRequirements: reqs,
            evidenceLevel: 'model_inferred',
          });
      }
    if (workBoundHit) break;
  }
  inversions.sort(
    (a, b) =>
      cmp(a.scenarioId, b.scenarioId) ||
      cmp(a.earlierStepId, b.earlierStepId) ||
      cmp(a.laterStepId, b.laterStepId),
  );
  return {
    version: GHERKIN_BACKGROUND_ORDER_DRIFT_VERSION,
    evidenceLevel: 'model_inferred' as const,
    representsTestExecution: false as const,
    status: workBoundHit ? ('inconclusive' as const) : ('complete' as const),
    inversions: workBoundHit ? [] : inversions,
    totalInversions: workBoundHit ? 0 : totalInversions,
    truncated: totalInversions > inversions.length,
    unassessed: workBoundHit ? ['comparison_limit'] : unassessed,
  };
}
