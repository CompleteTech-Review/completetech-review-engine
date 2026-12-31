/** Offline comparison of bounded dbt deletion-path delays and declared copy limits. */
export const DBT_RETENTION_PATH_DELAYS_VERSION = '1.0.0';
const ITEM_LIMIT = 10000;
const SAFE_TOTAL = Number.MAX_SAFE_INTEGER;

type SourceLocation = { readonly path: string; readonly line: number };
export interface DbtRetentionPathDelayStep {
  readonly id: string;
  readonly source: string;
  readonly destination: string;
  readonly dependsOn: readonly string[];
  /** null means no maximum delay evidence was supplied. */
  readonly maxDelayMs: number | null;
}
export interface DbtRetentionPathDelayCopy {
  readonly source: string;
  readonly destination: string;
  readonly deadlineMs: number;
  readonly retentionLimitMs: number;
  readonly terminalStepIds: readonly string[];
  readonly sourceLocation?: SourceLocation;
  readonly destinationLocation?: SourceLocation;
}
export interface DbtRetentionPathDelaySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly inventoryComplete: boolean;
  readonly copies: readonly DbtRetentionPathDelayCopy[];
  readonly steps: readonly DbtRetentionPathDelayStep[];
}
export interface DbtRetentionPathDelayFinding {
  readonly repository: string;
  readonly source: string;
  readonly destination: string;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly budgetMs: number;
  readonly worstCaseDelayMs: number;
  readonly contributingChain: readonly string[];
  readonly sourceLocation?: SourceLocation;
  readonly destinationLocation?: SourceLocation;
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtRetentionPathDelayUnknown {
  readonly repository: string;
  readonly source: string;
  readonly destination: string;
  readonly reason:
    | 'incomplete-inventory'
    | 'missing-timing'
    | 'cycle'
    | 'unsafe-total'
    | 'unresolved-path'
    | 'unknown-base';
  readonly sourceLocation?: SourceLocation;
  readonly destinationLocation?: SourceLocation;
  readonly evidenceLevel: 'model_inferred';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
  value.split(/[/:]/).every((part) => part && part !== '.' && part !== '..');
const identity = (source: string, destination: string) => JSON.stringify([source, destination]);
const validLocation = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    typeof value.path === 'string' &&
    validId(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0);

interface Assessment {
  state: 'within' | 'over' | 'unknown';
  reason?: DbtRetentionPathDelayUnknown['reason'];
  budget?: number;
  delay?: number;
  chain?: string[];
  copy: DbtRetentionPathDelayCopy;
}

function assess(snapshot: DbtRetentionPathDelaySnapshot): Map<string, Assessment> {
  if (
    !isRecord(snapshot) ||
    !validId(snapshot.repository) ||
    !validId(snapshot.revision) ||
    typeof snapshot.inventoryComplete !== 'boolean' ||
    !Array.isArray(snapshot.copies) ||
    !Array.isArray(snapshot.steps) ||
    snapshot.copies.length + snapshot.steps.length > ITEM_LIMIT
  )
    return invalid();
  const steps = new Map<string, DbtRetentionPathDelayStep>();
  for (const rawStep of snapshot.steps as readonly unknown[]) {
    const step = rawStep as Record<string, unknown>;
    if (
      !isRecord(step) ||
      !validId(step.id) ||
      !validId(step.source) ||
      !validId(step.destination) ||
      !Array.isArray(step.dependsOn) ||
      step.dependsOn.some((id) => !validId(id)) ||
      (step.maxDelayMs !== null &&
        (typeof step.maxDelayMs !== 'number' ||
          !Number.isSafeInteger(step.maxDelayMs) ||
          step.maxDelayMs < 0)) ||
      steps.has(step.id)
    )
      return invalid();
    const normalizedStep = step as unknown as DbtRetentionPathDelayStep;
    steps.set(normalizedStep.id, normalizedStep);
  }
  const copies = new Map<string, Assessment>();
  for (const rawCopy of snapshot.copies as readonly unknown[]) {
    const copy = rawCopy as Record<string, unknown>;
    if (
      !isRecord(copy) ||
      !validId(copy.source) ||
      !validId(copy.destination) ||
      typeof copy.deadlineMs !== 'number' ||
      !Number.isSafeInteger(copy.deadlineMs) ||
      copy.deadlineMs < 0 ||
      typeof copy.retentionLimitMs !== 'number' ||
      !Number.isSafeInteger(copy.retentionLimitMs) ||
      copy.retentionLimitMs < 0 ||
      !Array.isArray(copy.terminalStepIds) ||
      copy.terminalStepIds.length === 0 ||
      copy.terminalStepIds.some((id) => !validId(id)) ||
      !validLocation(copy.sourceLocation) ||
      !validLocation(copy.destinationLocation)
    )
      return invalid();
    const normalizedCopy = copy as unknown as DbtRetentionPathDelayCopy;
    const key = identity(normalizedCopy.source, normalizedCopy.destination);
    if (copies.has(key)) return invalid();
    const budget = Math.min(normalizedCopy.deadlineMs, normalizedCopy.retentionLimitMs);
    const out = (
      state: Assessment['state'],
      reason?: Assessment['reason'],
      delay?: number,
      chain?: string[],
    ): Assessment => ({
      state,
      ...(reason ? { reason } : {}),
      budget,
      ...(delay !== undefined ? { delay } : {}),
      ...(chain ? { chain } : {}),
      copy: normalizedCopy,
    });
    if (!snapshot.inventoryComplete) {
      copies.set(key, out('unknown', 'incomplete-inventory'));
      continue;
    }
    if (normalizedCopy.terminalStepIds.some((id) => !steps.has(id))) {
      copies.set(key, out('unknown', 'unresolved-path'));
      continue;
    }
    if (
      normalizedCopy.terminalStepIds.some(
        (id) => steps.get(id)!.destination !== normalizedCopy.destination,
      )
    ) {
      copies.set(key, out('unknown', 'unresolved-path'));
      continue;
    }
    const memo = new Map<string, { delay: number; chain: string[] }>();
    const visiting = new Set<string>();
    let failure: Assessment['reason'];
    const walk = (id: string): { delay: number; chain: string[] } | undefined => {
      const cached = memo.get(id);
      if (cached) return cached;
      const step = steps.get(id);
      if (!step) {
        failure = 'unresolved-path';
        return;
      }
      if (visiting.has(id)) {
        failure = 'cycle';
        return;
      }
      if (step.maxDelayMs === null) {
        failure = 'missing-timing';
        return;
      }
      visiting.add(id);
      let prior = { delay: 0, chain: [] as string[] };
      for (const dependency of [...step.dependsOn].sort(cmp)) {
        const candidate = walk(dependency);
        if (!candidate) {
          visiting.delete(id);
          return;
        }
        if (
          candidate.delay > prior.delay ||
          (candidate.delay === prior.delay && compareChain(candidate.chain, prior.chain) < 0)
        )
          prior = candidate;
      }
      visiting.delete(id);
      const total = prior.delay + step.maxDelayMs;
      if (!Number.isSafeInteger(total) || total > SAFE_TOTAL) {
        failure = 'unsafe-total';
        return;
      }
      const result = { delay: total, chain: [...prior.chain, id] };
      memo.set(id, result);
      return result;
    };
    let worst = { delay: -1, chain: [] as string[] };
    for (const id of [...normalizedCopy.terminalStepIds].sort(cmp)) {
      const candidate = walk(id);
      if (!candidate) break;
      if (
        candidate.delay > worst.delay ||
        (candidate.delay === worst.delay && compareChain(candidate.chain, worst.chain) < 0)
      )
        worst = candidate;
    }
    if (failure) copies.set(key, out('unknown', failure));
    else
      copies.set(
        key,
        out(worst.delay > budget ? 'over' : 'within', undefined, worst.delay, worst.chain),
      );
  }
  return copies;
}
const compareChain = (a: readonly string[], b: readonly string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = cmp(a[i]!, b[i]!);
    if (order) return order;
  }
  return a.length - b.length;
};

/** Compare two caller-pinned snapshots. Only newly over-budget paths are findings. */
export function compareDbtRetentionPathDelays(input: {
  readonly baseRepository: string;
  readonly baseRevision: string;
  readonly headRepository: string;
  readonly headRevision: string;
  readonly base: DbtRetentionPathDelaySnapshot;
  readonly head: DbtRetentionPathDelaySnapshot;
}): {
  readonly validatorVersion: typeof DBT_RETENTION_PATH_DELAYS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly newlyOverBudget: readonly DbtRetentionPathDelayFinding[];
  readonly unknown: readonly DbtRetentionPathDelayUnknown[];
} {
  if (
    !isRecord(input) ||
    !validId(input.baseRepository) ||
    !validId(input.headRepository) ||
    input.baseRepository !== input.headRepository ||
    !validId(input.baseRevision) ||
    !validId(input.headRevision) ||
    input.baseRevision === input.headRevision ||
    input.base.repository !== input.baseRepository ||
    input.head.repository !== input.headRepository ||
    input.base.revision !== input.baseRevision ||
    input.head.revision !== input.headRevision
  )
    return invalid();
  const base = assess(input.base);
  const head = assess(input.head);
  const newlyOverBudget: DbtRetentionPathDelayFinding[] = [];
  const unknown: DbtRetentionPathDelayUnknown[] = [];
  for (const [key, current] of [...head].sort(([a], [b]) => cmp(a, b))) {
    const previous = base.get(key);
    const copy = current.copy;
    const loc = {
      ...(copy.sourceLocation ? { sourceLocation: { ...copy.sourceLocation } } : {}),
      ...(copy.destinationLocation ? { destinationLocation: { ...copy.destinationLocation } } : {}),
    };
    if (current.state === 'unknown') {
      unknown.push({
        repository: input.headRepository,
        source: copy.source,
        destination: copy.destination,
        reason: current.reason!,
        ...loc,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (current.state !== 'over') continue;
    if (!previous || previous.state === 'unknown') {
      unknown.push({
        repository: input.headRepository,
        source: copy.source,
        destination: copy.destination,
        reason: 'unknown-base',
        ...loc,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (previous.state === 'over') continue;
    newlyOverBudget.push({
      repository: input.headRepository,
      source: copy.source,
      destination: copy.destination,
      baseRevision: input.baseRevision,
      headRevision: input.headRevision,
      budgetMs: current.budget!,
      worstCaseDelayMs: current.delay!,
      contributingChain: current.chain!,
      ...loc,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: DBT_RETENTION_PATH_DELAYS_VERSION,
    evidenceLevel: 'model_inferred',
    newlyOverBudget,
    unknown,
  };
}
