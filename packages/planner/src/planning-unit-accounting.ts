import type { PlanningInterviewScope } from './planning-interview.js';

export interface PlanningRewrite {
  readonly scope: PlanningInterviewScope;
  readonly draftVersion: string;
}

export type PlanningTerminal =
  | { readonly kind: 'abandoned'; readonly scope: PlanningInterviewScope }
  | {
      readonly kind: 'receipt';
      readonly scope: PlanningInterviewScope;
      readonly draftVersion: string;
      readonly receiptId: string;
      readonly verified: boolean;
    };

export interface PlanningAccountingInput {
  readonly scope: PlanningInterviewScope;
  readonly quoteUnits: number;
  readonly initialDraftVersion?: string;
  /** Latest committed draft, including revisions that are not chargeable. */
  readonly latestDraftVersion?: string;
  /** Committed, chargeable rewrites in commit order; duplicate deliveries are allowed. */
  readonly rewrites: readonly PlanningRewrite[];
  readonly terminal?: PlanningTerminal;
}

export interface PlanningAccountingIntent {
  readonly key: string;
  readonly kind: 'reserve' | 'settle' | 'release';
  readonly units: number;
}

function nonblank(value: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('Expected a nonblank identifier');
  }
}

function scopeParts(scope: PlanningInterviewScope): string[] {
  if (!scope) throw new Error('Expected a session scope');
  const parts = [scope.tenantId, scope.repositoryId, scope.sessionKey];
  parts.forEach(nonblank);
  return parts;
}

/** Derive intents from trusted committed records without performing ledger operations. */
export function decidePlanningUnitAccounting(
  input: PlanningAccountingInput,
): readonly PlanningAccountingIntent[] {
  const parts = scopeParts(input.scope);
  const sameScope = (scope: PlanningInterviewScope): void => {
    if (JSON.stringify(scopeParts(scope)) !== JSON.stringify(parts)) {
      throw new Error('Session scope mismatch');
    }
  };
  if (!Number.isSafeInteger(input.quoteUnits) || input.quoteUnits <= 0) {
    throw new RangeError('Expected a positive safe integer quote');
  }
  if (input.initialDraftVersion !== undefined) nonblank(input.initialDraftVersion);
  if (input.latestDraftVersion !== undefined) nonblank(input.latestDraftVersion);
  if (!Array.isArray(input.rewrites)) throw new Error('Expected committed rewrites');
  if (input.rewrites.length > 0 && input.initialDraftVersion === undefined) {
    throw new Error('Expected the initial draft before rewrites');
  }
  const key = (...suffix: string[]): string =>
    JSON.stringify(['planning-units-v1', ...parts, ...suffix]);
  const intents: PlanningAccountingIntent[] = [
    { key: key('base'), kind: 'reserve', units: input.quoteUnits },
  ];
  const seen = new Set<string>();
  let latest = input.initialDraftVersion;
  for (const rewrite of input.rewrites) {
    sameScope(rewrite.scope);
    nonblank(rewrite.draftVersion);
    if (rewrite.draftVersion === input.initialDraftVersion)
      throw new Error('Initial draft is not a rewrite');
    if (seen.has(rewrite.draftVersion)) continue;
    seen.add(rewrite.draftVersion);
    latest = rewrite.draftVersion;
    intents.push({ key: key('rewrite', rewrite.draftVersion), kind: 'reserve', units: 1 });
  }
  if (input.latestDraftVersion !== undefined) latest = input.latestDraftVersion;
  const total = input.quoteUnits + seen.size;
  if (!Number.isSafeInteger(total))
    throw new RangeError('Planning units exceed safe integer range');
  if (input.terminal) {
    sameScope(input.terminal.scope);
    if (input.terminal.kind === 'receipt') {
      nonblank(input.terminal.receiptId);
      nonblank(input.terminal.draftVersion);
      if (
        latest === undefined ||
        input.terminal.verified !== true ||
        input.terminal.draftVersion !== latest
      ) {
        throw new Error('Expected a verified receipt for the latest draft');
      }
      intents.push({ key: key('terminal'), kind: 'settle', units: total });
    } else if (input.terminal.kind === 'abandoned') {
      intents.push({ key: key('terminal'), kind: 'release', units: total });
    } else {
      throw new Error('Unknown terminal record');
    }
  }
  return intents;
}
