/** Compares bounded, caller-supplied dbt exposure freshness budgets without running dbt. */
export const DBT_FRESHNESS_CHAIN_BUDGET_VERSION = '1.0.0';

export type DbtChainPeriod = 'minute' | 'hour' | 'day';
export interface DbtChainDuration {
  readonly count: number;
  readonly period: DbtChainPeriod;
}
export interface DbtChainNode {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
}
export interface DbtChainSource {
  readonly unique_id: string;
  readonly freshness?: DbtChainDuration | null;
}
export interface DbtChainExposure {
  readonly unique_id: string;
  readonly max_staleness: DbtChainDuration;
}
export interface DbtFreshnessChainSnapshot {
  readonly nodes: readonly DbtChainNode[];
  readonly sources: readonly DbtChainSource[];
  readonly exposures: readonly DbtChainExposure[];
  /** Maximum refresh delay per materialized model, in caller-supplied duration units. */
  readonly max_refresh_delays: Readonly<Record<string, DbtChainDuration>>;
}
export interface DbtFreshnessChainFinding {
  readonly exposure_id: string;
  readonly source_id: string;
  readonly code: 'objective-crossed';
  readonly objective_minutes: number;
  readonly base_bound_minutes: number;
  readonly head_bound_minutes: number;
  readonly base_route: readonly string[];
  readonly head_route: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtFreshnessChainDiagnostic {
  readonly exposure_id: string;
  readonly side: 'base' | 'head';
  readonly reason:
    | 'missing-source-threshold'
    | 'missing-refresh-delay'
    | 'unresolved-node'
    | 'cycle'
    | 'incomplete-input';
  readonly node_id?: string;
  readonly evidenceLevel: 'model_inferred';
}

const factors: Readonly<Record<DbtChainPeriod, number>> = { minute: 1, hour: 60, day: 1440 };
const invalid = () => new Error('invalid dbt freshness chain budget input');
function minutes(value: unknown): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const v = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(v.count) ||
    (v.count as number) < 0 ||
    typeof v.period !== 'string' ||
    !Object.hasOwn(factors, v.period)
  )
    throw invalid();
  const result = (v.count as number) * factors[v.period as DbtChainPeriod];
  if (!Number.isSafeInteger(result)) throw invalid();
  return result;
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
interface Bound {
  source: string;
  total: number;
  route: string[];
}
interface Walk {
  bounds: Bound[];
  diagnostics: DbtFreshnessChainDiagnostic[];
}

function walk(
  snapshot: DbtFreshnessChainSnapshot,
  exposure: DbtChainExposure,
  side: 'base' | 'head',
): Walk {
  const nodes = new Map(snapshot.nodes.map((n) => [n.unique_id, n]));
  const sources = new Map(snapshot.sources.map((s) => [s.unique_id, s]));
  const bounds: Bound[] = [];
  const diagnostics: DbtFreshnessChainDiagnostic[] = [];
  const active = new Set<string>();
  const visit = (id: string, route: string[], delay: number): void => {
    const source = sources.get(id);
    if (source) {
      if (source.freshness === null || source.freshness === undefined)
        diagnostics.push({
          exposure_id: exposure.unique_id,
          side,
          reason: 'missing-source-threshold',
          node_id: id,
          evidenceLevel: 'model_inferred',
        });
      else
        bounds.push({
          source: id,
          total: minutes(source.freshness) + delay,
          route: [...route, id],
        });
      return;
    }
    const node = nodes.get(id);
    if (!node) {
      diagnostics.push({
        exposure_id: exposure.unique_id,
        side,
        reason: 'unresolved-node',
        node_id: id,
        evidenceLevel: 'model_inferred',
      });
      return;
    }
    if (active.has(id)) {
      diagnostics.push({
        exposure_id: exposure.unique_id,
        side,
        reason: 'cycle',
        node_id: id,
        evidenceLevel: 'model_inferred',
      });
      return;
    }
    if (!node.depends_on || !Array.isArray(node.depends_on.nodes)) {
      diagnostics.push({
        exposure_id: exposure.unique_id,
        side,
        reason: 'incomplete-input',
        node_id: id,
        evidenceLevel: 'model_inferred',
      });
      return;
    }
    const nodeDelay = node.resource_type === 'model' ? snapshot.max_refresh_delays[id] : undefined;
    if (node.resource_type === 'model' && nodeDelay === undefined) {
      diagnostics.push({
        exposure_id: exposure.unique_id,
        side,
        reason: 'missing-refresh-delay',
        node_id: id,
        evidenceLevel: 'model_inferred',
      });
      return;
    }
    active.add(id);
    const nextDelay = delay + (nodeDelay === undefined ? 0 : minutes(nodeDelay));
    if (!Number.isSafeInteger(nextDelay)) throw invalid();
    for (const child of [...node.depends_on.nodes].sort(compare))
      visit(child, [...route, id], nextDelay);
    active.delete(id);
  };
  const root = nodes.get(exposure.unique_id);
  if (
    !root ||
    root.resource_type !== 'exposure' ||
    !root.depends_on ||
    !Array.isArray(root.depends_on.nodes)
  ) {
    diagnostics.push({
      exposure_id: exposure.unique_id,
      side,
      reason: 'incomplete-input',
      node_id: exposure.unique_id,
      evidenceLevel: 'model_inferred',
    });
  } else {
    for (const child of [...root.depends_on.nodes].sort(compare))
      visit(child, [exposure.unique_id], 0);
  }
  bounds.sort(
    (a, b) =>
      b.total - a.total ||
      compare(a.source, b.source) ||
      compare(a.route.join('\0'), b.route.join('\0')),
  );
  return { bounds, diagnostics };
}

/** Reports only newly crossed exposure objectives; incomplete path evidence is kept separate. */
export function compareDbtFreshnessChainBudgets(input: {
  readonly base: DbtFreshnessChainSnapshot;
  readonly head: DbtFreshnessChainSnapshot;
}): {
  readonly validatorVersion: typeof DBT_FRESHNESS_CHAIN_BUDGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtFreshnessChainFinding[];
  readonly diagnostics: readonly DbtFreshnessChainDiagnostic[];
} {
  if (!input || !input.base || !input.head) throw invalid();
  const index = (s: DbtFreshnessChainSnapshot) => {
    if (
      !Array.isArray(s.nodes) ||
      !Array.isArray(s.sources) ||
      !Array.isArray(s.exposures) ||
      !s.max_refresh_delays ||
      typeof s.max_refresh_delays !== 'object'
    )
      throw invalid();
    const exposures = new Map<string, DbtChainExposure>();
    for (const e of s.exposures) {
      if (!e || typeof e.unique_id !== 'string' || exposures.has(e.unique_id)) throw invalid();
      minutes(e.max_staleness);
      exposures.set(e.unique_id, e);
    }
    return exposures;
  };
  const base = index(input.base);
  const head = index(input.head);
  const findings: DbtFreshnessChainFinding[] = [];
  const diagnostics: DbtFreshnessChainDiagnostic[] = [];
  for (const [id, objective] of [...head].sort(([a], [b]) => compare(a, b))) {
    const prior = base.get(id);
    if (!prior) continue;
    const limit = minutes(objective.max_staleness);
    const before = walk(input.base, prior, 'base');
    const after = walk(input.head, objective, 'head');
    diagnostics.push(...before.diagnostics, ...after.diagnostics);
    if (
      before.diagnostics.length ||
      after.diagnostics.length ||
      !before.bounds.length ||
      !after.bounds.length
    )
      continue;
    const worstBefore = before.bounds[0]!;
    const worstAfter = after.bounds[0]!;
    if (worstBefore.total <= minutes(prior.max_staleness) && worstAfter.total > limit)
      findings.push({
        exposure_id: id,
        source_id: worstAfter.source,
        code: 'objective-crossed',
        objective_minutes: limit,
        base_bound_minutes: worstBefore.total,
        head_bound_minutes: worstAfter.total,
        base_route: worstBefore.route,
        head_route: worstAfter.route,
        evidenceLevel: 'model_inferred',
      });
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.exposure_id, b.exposure_id) ||
      compare(a.side, b.side) ||
      compare(a.reason, b.reason) ||
      compare(a.node_id ?? '', b.node_id ?? ''),
  );
  return {
    validatorVersion: DBT_FRESHNESS_CHAIN_BUDGET_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
