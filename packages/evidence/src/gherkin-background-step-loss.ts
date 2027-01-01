/** Offline comparison of caller-normalized effective Gherkin setup membership. */
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from './requirement-trace-links.js';

export const GHERKIN_BACKGROUND_STEP_LOSS_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;

export interface GherkinBackgroundLossScenario {
  /** Stable normalized identity; outline rows should each have their own ID. */
  readonly id: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  /** Caller-normalized stable identities for scenario-local setup steps. */
  readonly stepIds: readonly string[];
  readonly ruleId?: string;
  readonly expansionComplete?: boolean;
}
export interface GherkinBackgroundLossFeature {
  readonly path: string;
  readonly backgroundStepIds: readonly string[];
  readonly rules: readonly { readonly id: string; readonly backgroundStepIds: readonly string[] }[];
  readonly scenarios: readonly GherkinBackgroundLossScenario[];
  readonly parseComplete: boolean;
}
export interface GherkinBackgroundLossRevision {
  readonly features: readonly GherkinBackgroundLossFeature[];
  readonly inventoryComplete: boolean;
}
export interface GherkinBackgroundStepLossInput {
  readonly previous: GherkinBackgroundLossRevision;
  readonly head: GherkinBackgroundLossRevision;
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
}

type Scope = 'feature' | 'rule' | 'scenario';
interface SetupEntry {
  readonly id: string;
  readonly scope: Scope;
  readonly ruleId?: string;
}
interface NormalScenario {
  readonly id: string;
  readonly location: { readonly path: string; readonly line: number; readonly name: string };
  readonly references: readonly RequirementTraceReference[];
  readonly setup: readonly SetupEntry[];
  readonly complete: boolean;
}

const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const refKey = (r: RequirementTraceReference) => JSON.stringify([r.kind, r.identifier]);
const targetKey = (r: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([r.kind, r.identifier, r.source ?? null]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validPath = (v: unknown): v is string =>
  text(v, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const validId = (v: unknown): v is string => text(v, 256) && /^[A-Za-z0-9_.:/#-]+$/.test(v);
const validRef = (v: RequirementTraceReference) =>
  !!v &&
  typeof v === 'object' &&
  (v.kind === 'issue' || v.kind === 'project_requirement') &&
  text(v.identifier, 256) &&
  v.identifier.includes('/');

function analyze(revision: GherkinBackgroundLossRevision): Map<string, NormalScenario> {
  if (
    !revision ||
    !Array.isArray(revision.features) ||
    revision.features.length > LIMIT ||
    typeof revision.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid Gherkin background step loss input');
  const byId = new Map<string, NormalScenario>();
  const paths = new Set<string>();
  let records = 0;
  for (const feature of revision.features) {
    if (
      !feature ||
      !validPath(feature.path) ||
      paths.has(feature.path) ||
      !Array.isArray(feature.backgroundStepIds) ||
      !Array.isArray(feature.rules) ||
      !Array.isArray(feature.scenarios) ||
      typeof feature.parseComplete !== 'boolean'
    )
      throw new Error('Invalid Gherkin background step loss input');
    paths.add(feature.path);
    const rules = new Map<string, readonly string[]>();
    for (const rule of feature.rules) {
      if (
        !rule ||
        !text(rule.id, 128) ||
        rules.has(rule.id) ||
        !Array.isArray(rule.backgroundStepIds)
      )
        throw new Error('Invalid Gherkin background step loss input');
      for (const id of rule.backgroundStepIds)
        if (!validId(id)) throw new Error('Invalid Gherkin background step loss input');
      rules.set(rule.id, rule.backgroundStepIds);
    }
    for (const id of feature.backgroundStepIds)
      if (!validId(id)) throw new Error('Invalid Gherkin background step loss input');
    records +=
      feature.backgroundStepIds.length +
      feature.rules.length +
      feature.scenarios.length +
      [...rules.values()].reduce((n, x) => n + x.length, 0);
    if (records > LIMIT) throw new Error('Invalid Gherkin background step loss input');
    for (const scenario of feature.scenarios) {
      if (
        !scenario ||
        !validId(scenario.id) ||
        !Number.isSafeInteger(scenario.line) ||
        scenario.line < 1 ||
        scenario.line > MAX_LINE ||
        !text(scenario.name, 256) ||
        !Array.isArray(scenario.references) ||
        !Array.isArray(scenario.stepIds) ||
        (scenario.ruleId !== undefined && !rules.has(scenario.ruleId)) ||
        (scenario.expansionComplete !== undefined &&
          typeof scenario.expansionComplete !== 'boolean')
      )
        throw new Error('Invalid Gherkin background step loss input');
      if (byId.has(scenario.id)) throw new Error('Invalid Gherkin background step loss input');
      records += scenario.references.length + scenario.stepIds.length;
      if (records > LIMIT) throw new Error('Invalid Gherkin background step loss input');
      for (const ref of scenario.references)
        if (!validRef(ref)) throw new Error('Invalid Gherkin background step loss input');
      for (const id of scenario.stepIds)
        if (!validId(id)) throw new Error('Invalid Gherkin background step loss input');
      const setup: SetupEntry[] = feature.backgroundStepIds.map((id: string) => ({
        id,
        scope: 'feature',
      }));
      if (scenario.ruleId !== undefined)
        for (const id of rules.get(scenario.ruleId)!)
          setup.push({ id, scope: 'rule', ruleId: scenario.ruleId });
      for (const id of scenario.stepIds) setup.push({ id, scope: 'scenario' });
      byId.set(scenario.id, {
        id: scenario.id,
        location: { path: feature.path, line: scenario.line, name: scenario.name },
        references: scenario.references,
        setup,
        complete: feature.parseComplete && scenario.expansionComplete !== false,
      });
    }
  }
  return byId;
}

function missingSetup(previous: readonly SetupEntry[], head: readonly SetupEntry[]) {
  const oldCounts = new Map<string, number>();
  const newCounts = new Map<string, number>();
  for (const x of previous) oldCounts.set(x.id, (oldCounts.get(x.id) ?? 0) + 1);
  for (const x of head) newCounts.set(x.id, (newCounts.get(x.id) ?? 0) + 1);
  const out: { stepId: string; scope: Scope; ruleId?: string }[] = [];
  for (const [id, oldCount] of [...oldCounts].sort(([a], [b]) => compare(a, b))) {
    let missing = Math.max(0, oldCount - (newCounts.get(id) ?? 0));
    if (!missing) continue;
    const old = previous.filter((x) => x.id === id);
    const current = head.filter((x) => x.id === id);
    const sameScope = new Map<string, number>();
    for (const entry of current) {
      const key = JSON.stringify([entry.scope, entry.ruleId ?? null]);
      sameScope.set(key, (sameScope.get(key) ?? 0) + 1);
    }
    const origins: SetupEntry[] = [];
    for (const entry of old) {
      const key = JSON.stringify([entry.scope, entry.ruleId ?? null]);
      const count = sameScope.get(key) ?? 0;
      if (count) sameScope.set(key, count - 1);
      else origins.push(entry);
    }
    for (const entry of origins) {
      if (!missing) break;
      out.push({
        stepId: id,
        scope: entry.scope,
        ...(entry.ruleId ? { ruleId: entry.ruleId } : {}),
      });
      missing--;
    }
  }
  return out;
}

/** Compares effective setup for retained scenarios linked to retained authorized requirements. */
export function compareGherkinBackgroundStepLoss(input: GherkinBackgroundStepLossInput) {
  if (!input || !Array.isArray(input.authorizedTargets) || input.authorizedTargets.length > LIMIT)
    throw new Error('Invalid Gherkin background step loss input');
  const previous = analyze(input.previous);
  const head = analyze(input.head);
  const targets = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const target of input.authorizedTargets) {
    if (!validRef(target) || (target.source !== undefined && !text(target.source, 64)))
      throw new Error('Invalid Gherkin background step loss input');
    const key = refKey(target);
    const existing = targets.get(key);
    if (existing && targetKey(existing) !== targetKey(target))
      targets.set(key, { kind: target.kind, identifier: target.identifier, source: '' });
    else
      targets.set(key, {
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
      });
  }
  const losses: {
    scenarioId: string;
    kind: RequirementTraceReference['kind'];
    identifier: string;
    source?: string;
    previousLocation: NormalScenario['location'];
    headLocation: NormalScenario['location'];
    missingSteps: ReturnType<typeof missingSetup>;
    evidenceLevel: 'model_inferred';
  }[] = [];
  const inconclusive: {
    scenarioId: string;
    reason: 'incomplete_extraction' | 'incomplete_inventory';
  }[] = [];
  for (const [id, before] of previous) {
    const after = head.get(id);
    if (!after) continue;
    const sharedRefs = new Map(
      before.references
        .filter((ref) => after.references.some((x) => refKey(x) === refKey(ref)))
        .map((ref) => [refKey(ref), ref]),
    );
    if (!sharedRefs.size) continue;
    const authorized = [...sharedRefs.values()]
      .map((ref) => targets.get(refKey(ref)))
      .filter((x): x is AuthorizedRequirementTraceTarget => !!x && x.source !== '');
    if (!authorized.length) continue;
    const incomplete =
      !before.complete ||
      !after.complete ||
      !input.previous.inventoryComplete ||
      !input.head.inventoryComplete;
    if (incomplete) {
      inconclusive.push({
        scenarioId: id,
        reason:
          !input.previous.inventoryComplete || !input.head.inventoryComplete
            ? 'incomplete_inventory'
            : 'incomplete_extraction',
      });
      continue;
    }
    const missingSteps = missingSetup(before.setup, after.setup);
    if (!missingSteps.length) continue;
    for (const target of authorized)
      losses.push({
        scenarioId: id,
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
        previousLocation: before.location,
        headLocation: after.location,
        missingSteps,
        evidenceLevel: 'model_inferred',
      });
  }
  losses.sort(
    (a, b) =>
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier),
  );
  inconclusive.sort((a, b) => compare(a.scenarioId, b.scenarioId) || compare(a.reason, b.reason));
  return {
    version: GHERKIN_BACKGROUND_STEP_LOSS_VERSION,
    evidenceLevel: 'model_inferred' as const,
    representsTestExecution: false as const,
    losses,
    inconclusive,
  };
}
