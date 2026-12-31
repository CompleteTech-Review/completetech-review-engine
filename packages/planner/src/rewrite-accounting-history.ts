import type { OwnedDraftVersion } from './answer-draft-revision.js';
import { parsePreviewText } from './contract.js';
import { calculatePlanningQuote } from './planning-quote.js';
import { decidePlanningUnitAccounting, type PlanningTerminal } from './planning-unit-accounting.js';
import type { PlanningInterviewScope } from './planning-interview.js';

export interface ChargeableRewriteIdentity {
  readonly answerRef: string;
  readonly answerFingerprint: string;
}

export interface RewriteAccountingHistoryInput {
  readonly scope: PlanningInterviewScope;
  readonly interviewMinutes: number;
  /** Complete owned history in commit order, beginning with version 1. */
  readonly versions: readonly OwnedDraftVersion[];
  /** Explicit caller attestations; previews alone never imply chargeability. */
  readonly chargeableRewrites: readonly ChargeableRewriteIdentity[];
  readonly terminal?: PlanningTerminal;
}

export interface RewriteAccountingHistory {
  readonly quote: ReturnType<typeof calculatePlanningQuote>;
  readonly intents: ReturnType<typeof decidePlanningUnitAccounting>;
}

function nonblank(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Expected nonblank ${label}`);
  }
}

/** Adapt a complete owned draft history into quote and accounting intents. */
export function adaptRewriteAccountingHistory(
  input: RewriteAccountingHistoryInput,
): RewriteAccountingHistory {
  if (!input || !input.scope) throw new Error('Expected trusted session scope');
  const { scope, versions, chargeableRewrites } = input;
  nonblank(scope.tenantId, 'tenant');
  nonblank(scope.repositoryId, 'repository');
  nonblank(scope.sessionKey, 'session');
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error('Expected complete draft version sequence');
  }
  if (!Array.isArray(chargeableRewrites)) throw new Error('Expected explicit rewrite identities');

  const answerUses = new Map<string, string>();
  for (let index = 0; index < versions.length; index += 1) {
    const version = versions[index];
    if (
      !version ||
      version.sessionKey !== scope.sessionKey ||
      version.version !== index + 1 ||
      !Number.isSafeInteger(version.version)
    ) {
      throw new Error(
        'Draft history must match the session and have a contiguous version sequence',
      );
    }
    if (typeof version.canonicalJson !== 'string' || !/^[a-f0-9]{64}$/u.test(version.hash)) {
      throw new Error('Invalid owned draft version seal');
    }
    const parsed = parsePreviewText(version.canonicalJson);
    if (parsed.canonicalJson !== version.canonicalJson || parsed.hash !== version.hash) {
      throw new Error('Invalid owned draft version seal');
    }
    if (index === 0) {
      if (version.answerRef !== null || version.answerFingerprint !== null) {
        throw new Error('Initial draft cannot have a rewrite answer identity');
      }
      continue;
    }
    nonblank(version.answerRef, 'answer reference');
    nonblank(version.answerFingerprint, 'answer fingerprint');
    const previousFingerprint = answerUses.get(version.answerRef);
    if (previousFingerprint !== undefined) {
      throw new Error(
        previousFingerprint === version.answerFingerprint
          ? 'Duplicate answer identity in committed draft versions'
          : 'Conflicting answer identity in committed draft versions',
      );
    }
    answerUses.set(version.answerRef, version.answerFingerprint);
  }

  const selected = new Map<string, string>();
  for (const identity of chargeableRewrites) {
    nonblank(identity?.answerRef, 'chargeable answer reference');
    nonblank(identity.answerFingerprint, 'chargeable answer fingerprint');
    const prior = selected.get(identity.answerRef);
    if (prior !== undefined && prior !== identity.answerFingerprint) {
      throw new Error('Conflicting explicit chargeable answer identity');
    }
    if (answerUses.get(identity.answerRef) !== identity.answerFingerprint) {
      throw new Error('Explicit chargeable answer identity does not match a committed rewrite');
    }
    selected.set(identity.answerRef, identity.answerFingerprint);
  }

  const quote = calculatePlanningQuote(input.interviewMinutes);
  const rewrites = versions.slice(1).flatMap((version) => {
    if (!version.answerRef || !version.answerFingerprint) return [];
    if (selected.get(version.answerRef) !== version.answerFingerprint) return [];
    return [{ scope, draftVersion: `draft-${version.version}` }];
  });
  const intents = decidePlanningUnitAccounting({
    scope,
    quoteUnits: quote.planningUnits,
    initialDraftVersion: `draft-${versions[0]!.version}`,
    latestDraftVersion: `draft-${versions[versions.length - 1]!.version}`,
    rewrites,
    ...(input.terminal ? { terminal: input.terminal } : {}),
  });
  return { quote, intents };
}
