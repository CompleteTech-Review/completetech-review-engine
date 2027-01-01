import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline estimate of retained conversation history impact on cumulative model input cost. */
export const TOKEN_CONVERSATION_HISTORY_COST_VERSION = '1.0.0';
export const TOKEN_CONVERSATION_HISTORY_COST_MAX_TURNS = 1000;
export const TOKEN_CONVERSATION_HISTORY_COST_MAX_RETAINED = 1000;
export const TOKEN_CONVERSATION_HISTORY_COST_MAX_DIGITS = 512;

export interface TokenConversationTurn {
  /** Unique turn identity within the fixed conversation sequence. */
  readonly id: string;
  /** Exact model identifier used for this turn. */
  readonly model: string;
  /** Exact model revision used for this turn. */
  readonly revision: string;
  /** Per-turn new input token count (canonical unsigned integer string, max 30 digits). */
  readonly input: string;
  /** Per-turn generated output token count (canonical unsigned integer string, max 30 digits). */
  readonly output: string;
  /** Explicit retained prior turn identities included in the before revision request. */
  readonly beforeRetainedTurnIds: readonly string[];
  /** Explicit retained prior turn identities included in the after revision request. */
  readonly afterRetainedTurnIds: readonly string[];
}

export interface TokenConversationHistoryCostInput {
  readonly rates: readonly TokenRate[];
  readonly turns: readonly TokenConversationTurn[];
}

export interface TokenConversationCostFraction {
  readonly numerator: string;
  readonly denominator: string;
}

export interface TokenConversationSideCost {
  /** Direct turn input tokens plus replayed input and output tokens of retained prior turns. */
  readonly inputTokens: string;
  /** Generated output tokens charged once for the turn. */
  readonly outputTokens: string;
  /** Number of retained prior turns referenced on this side. */
  readonly retainedTurnCount: number;
  /** Input tokens contributed by replaying retained prior turns (their input + output). */
  readonly replayedInputTokens: string;
  /** Exact fractional cost in currency minor units. */
  readonly minor: TokenConversationCostFraction;
}

export interface TokenConversationTurnEstimate {
  readonly id: string;
  readonly model: string;
  readonly revision: string;
  readonly currency: string;
  readonly denominator: string;
  readonly before: TokenConversationSideCost;
  readonly after: TokenConversationSideCost;
  readonly added: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly minorNumerator: string;
  };
  readonly reduced: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly minorNumerator: string;
  };
  /** Exact signed minor-unit delta (after minus before). */
  readonly deltaMinor: TokenConversationCostFraction;
}

export interface TokenConversationCurrencyTotal {
  readonly currency: string;
  readonly turnCount: number;
  readonly before: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly replayedInputTokens: string;
    readonly minor: TokenConversationCostFraction;
  };
  readonly after: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly replayedInputTokens: string;
    readonly minor: TokenConversationCostFraction;
  };
  readonly added: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly minor: TokenConversationCostFraction;
  };
  readonly reduced: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly minor: TokenConversationCostFraction;
  };
  /** Exact signed delta (after minus before) in this currency's minor units. */
  readonly deltaMinor: TokenConversationCostFraction;
}

export interface TokenConversationHistoryDiagnostic {
  readonly code: 'missing-price';
  readonly model: string;
  readonly revision: string;
  readonly turnIds: readonly string[];
}

export interface TokenConversationHistoryCostResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-conversation-history-cost';
    readonly version: typeof TOKEN_CONVERSATION_HISTORY_COST_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly coverage: 'complete' | 'partial';
    readonly partial: boolean;
    readonly turnCount: number;
    readonly pricedTurnCount: number;
    readonly turns: readonly TokenConversationTurnEstimate[];
    readonly currencies: readonly TokenConversationCurrencyTotal[];
    readonly diagnostics: readonly TokenConversationHistoryDiagnostic[];
  };
}

interface Fraction {
  readonly n: bigint;
  readonly d: bigint;
}

interface NormalizedTurn {
  readonly id: string;
  readonly model: string;
  readonly revision: string;
  readonly input: bigint;
  readonly output: bigint;
  readonly beforeRetainedTurnIds: readonly string[];
  readonly afterRetainedTurnIds: readonly string[];
}

const ZERO: Fraction = { n: 0n, d: 1n };
const MAX_TOKEN_COUNT = 10n ** 30n - 1n;
const MAX_VALUE = 10n ** BigInt(TOKEN_CONVERSATION_HISTORY_COST_MAX_DIGITS) - 1n;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const overflow = (): never => {
  throw new Error('arithmetic limit exceeded');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const integer = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function bounded(value: bigint): void {
  if (value < -MAX_VALUE || value > MAX_VALUE) overflow();
}

function gcd(a: bigint, b: bigint): bigint {
  let left = a < 0n ? -a : a;
  let right = b < 0n ? -b : b;
  while (right !== 0n) {
    const rest = left % right;
    left = right;
    right = rest;
  }
  return left;
}

function fraction(numerator: bigint, denominator: bigint): Fraction {
  bounded(numerator);
  bounded(denominator);
  if (denominator <= 0n) overflow();
  if (numerator === 0n) return ZERO;
  const factor = gcd(numerator, denominator);
  return { n: numerator / factor, d: denominator / factor };
}

function add(left: Fraction, right: Fraction): Fraction {
  const common = gcd(left.d, right.d);
  const leftScale = right.d / common;
  const rightScale = left.d / common;
  bounded(left.d * leftScale);
  bounded(left.n * leftScale);
  bounded(right.n * rightScale);
  return fraction(left.n * leftScale + right.n * rightScale, left.d * leftScale);
}

function subtract(left: Fraction, right: Fraction): Fraction {
  return add(left, { n: -right.n, d: right.d });
}

function serialize(value: Fraction): TokenConversationCostFraction {
  return { numerator: value.n.toString(), denominator: value.d.toString() };
}

function checkedCount(value: bigint): string {
  if (value < 0n || value > MAX_TOKEN_COUNT) overflow();
  return value.toString();
}

function validateRetainedIds(
  raw: unknown,
  currentId: string,
  priorTurns: ReadonlyMap<string, NormalizedTurn>,
): string[] {
  if (!Array.isArray(raw) || raw.length > TOKEN_CONVERSATION_HISTORY_COST_MAX_RETAINED) {
    return invalid();
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) return invalid();
    const id: unknown = raw[i];
    if (!identifier(id) || id === currentId || seen.has(id) || !priorTurns.has(id)) {
      return invalid();
    }
    seen.add(id);
    result.push(id);
  }
  result.sort(cmp);
  return result;
}

function replayedInput(
  retainedIds: readonly string[],
  priorTurns: ReadonlyMap<string, NormalizedTurn>,
): bigint {
  let total = 0n;
  for (const id of retainedIds) {
    const prior = priorTurns.get(id)!;
    // Earlier response (output) and prompt (input) are both counted as input when replayed.
    total += prior.input + prior.output;
    if (total > MAX_TOKEN_COUNT) overflow();
  }
  return total;
}

/**
 * Estimates how changes in explicitly retained prior conversation history affect cumulative
 * model input cost across a fixed sequence of turns. Reuses `estimateTokenCosts` arithmetic,
 * charges generated output once per turn, preserves missing-price diagnostics, and separates
 * currencies.
 */
export function estimateTokenConversationHistoryCost(
  input: TokenConversationHistoryCostInput,
  provenance: TokenCostProvenance,
): TokenConversationHistoryCostResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.turns) ||
    input.turns.length > TOKEN_CONVERSATION_HISTORY_COST_MAX_TURNS
  ) {
    return invalid();
  }

  // Validate rates and provenance using token-cost-estimate's exact rules.
  const baseline = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);

  const normalizedTurns: NormalizedTurn[] = [];
  const seenTurns = new Map<string, NormalizedTurn>();

  for (let i = 0; i < input.turns.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.turns, i)) return invalid();
    const raw: unknown = input.turns[i];
    if (
      !object(raw) ||
      !identifier(raw.id) ||
      !identifier(raw.model) ||
      !identifier(raw.revision) ||
      !integer(raw.input) ||
      !integer(raw.output) ||
      seenTurns.has(raw.id)
    ) {
      return invalid();
    }
    const beforeRetainedTurnIds = validateRetainedIds(raw.beforeRetainedTurnIds, raw.id, seenTurns);
    const afterRetainedTurnIds = validateRetainedIds(raw.afterRetainedTurnIds, raw.id, seenTurns);
    const entry: NormalizedTurn = {
      id: raw.id,
      model: raw.model,
      revision: raw.revision,
      input: BigInt(raw.input),
      output: BigInt(raw.output),
      beforeRetainedTurnIds,
      afterRetainedTurnIds,
    };
    seenTurns.set(entry.id, entry);
    normalizedTurns.push(entry);
  }

  const turnEstimates: TokenConversationTurnEstimate[] = [];
  const missingByModelRev = new Map<
    string,
    { model: string; revision: string; turnIds: string[] }
  >();
  const currencyAccum = new Map<
    string,
    {
      turnCount: number;
      beforeInput: bigint;
      beforeOutput: bigint;
      beforeReplayed: bigint;
      beforeMinor: Fraction;
      afterInput: bigint;
      afterOutput: bigint;
      afterReplayed: bigint;
      afterMinor: Fraction;
      addedInput: bigint;
      addedOutput: bigint;
      addedMinor: Fraction;
      reducedInput: bigint;
      reducedOutput: bigint;
      reducedMinor: Fraction;
      deltaMinor: Fraction;
    }
  >();

  for (const turn of normalizedTurns) {
    const beforeReplayed = replayedInput(turn.beforeRetainedTurnIds, seenTurns);
    const afterReplayed = replayedInput(turn.afterRetainedTurnIds, seenTurns);
    const beforeInput = checkedCount(turn.input + beforeReplayed);
    const afterInput = checkedCount(turn.input + afterReplayed);
    const output = checkedCount(turn.output);

    const deltaResult = estimateTokenCosts(
      {
        rates: input.rates,
        projections: [
          {
            model: turn.model,
            revision: turn.revision,
            before: { input: beforeInput, output },
            after: { input: afterInput, output },
          },
        ],
      },
      provenance,
    ).report;

    const beforeResult = estimateTokenCosts(
      {
        rates: input.rates,
        projections: [
          {
            model: turn.model,
            revision: turn.revision,
            before: { input: '0', output: '0' },
            after: { input: beforeInput, output },
          },
        ],
      },
      provenance,
    ).report;

    const afterResult = estimateTokenCosts(
      {
        rates: input.rates,
        projections: [
          {
            model: turn.model,
            revision: turn.revision,
            before: { input: '0', output: '0' },
            after: { input: afterInput, output },
          },
        ],
      },
      provenance,
    ).report;

    const deltaEstimate = deltaResult.estimates[0];
    const beforeEstimate = beforeResult.estimates[0];
    const afterEstimate = afterResult.estimates[0];

    if (!deltaEstimate || !beforeEstimate || !afterEstimate) {
      if (
        deltaResult.diagnostics.length > 0 ||
        beforeResult.diagnostics.length > 0 ||
        afterResult.diagnostics.length > 0
      ) {
        const key = JSON.stringify([turn.model, turn.revision]);
        const existing = missingByModelRev.get(key) ?? {
          model: turn.model,
          revision: turn.revision,
          turnIds: [],
        };
        existing.turnIds.push(turn.id);
        missingByModelRev.set(key, existing);
      }
      continue;
    }

    const denom = BigInt(deltaEstimate.denominator);
    const beforeMinor = fraction(BigInt(beforeEstimate.added.minorNumerator), denom);
    const afterMinor = fraction(BigInt(afterEstimate.added.minorNumerator), denom);
    const addedMinor = fraction(BigInt(deltaEstimate.added.minorNumerator), denom);
    const reducedMinor = fraction(BigInt(deltaEstimate.reduced.minorNumerator), denom);
    const deltaMinor = subtract(afterMinor, beforeMinor);

    turnEstimates.push({
      id: turn.id,
      model: turn.model,
      revision: turn.revision,
      currency: deltaEstimate.currency,
      denominator: deltaEstimate.denominator,
      before: {
        inputTokens: beforeInput,
        outputTokens: output,
        retainedTurnCount: turn.beforeRetainedTurnIds.length,
        replayedInputTokens: beforeReplayed.toString(),
        minor: serialize(beforeMinor),
      },
      after: {
        inputTokens: afterInput,
        outputTokens: output,
        retainedTurnCount: turn.afterRetainedTurnIds.length,
        replayedInputTokens: afterReplayed.toString(),
        minor: serialize(afterMinor),
      },
      added: deltaEstimate.added,
      reduced: deltaEstimate.reduced,
      deltaMinor: serialize(deltaMinor),
    });

    const row = currencyAccum.get(deltaEstimate.currency) ?? {
      turnCount: 0,
      beforeInput: 0n,
      beforeOutput: 0n,
      beforeReplayed: 0n,
      beforeMinor: ZERO,
      afterInput: 0n,
      afterOutput: 0n,
      afterReplayed: 0n,
      afterMinor: ZERO,
      addedInput: 0n,
      addedOutput: 0n,
      addedMinor: ZERO,
      reducedInput: 0n,
      reducedOutput: 0n,
      reducedMinor: ZERO,
      deltaMinor: ZERO,
    };
    row.turnCount += 1;
    row.beforeInput += BigInt(beforeInput);
    row.beforeOutput += BigInt(output);
    row.beforeReplayed += beforeReplayed;
    row.beforeMinor = add(row.beforeMinor, beforeMinor);
    row.afterInput += BigInt(afterInput);
    row.afterOutput += BigInt(output);
    row.afterReplayed += afterReplayed;
    row.afterMinor = add(row.afterMinor, afterMinor);
    row.addedInput += BigInt(deltaEstimate.added.inputTokens);
    row.addedOutput += BigInt(deltaEstimate.added.outputTokens);
    row.addedMinor = add(row.addedMinor, addedMinor);
    row.reducedInput += BigInt(deltaEstimate.reduced.inputTokens);
    row.reducedOutput += BigInt(deltaEstimate.reduced.outputTokens);
    row.reducedMinor = add(row.reducedMinor, reducedMinor);
    row.deltaMinor = add(row.deltaMinor, deltaMinor);
    currencyAccum.set(deltaEstimate.currency, row);
  }

  const currencies: TokenConversationCurrencyTotal[] = [...currencyAccum]
    .sort(([a], [b]) => cmp(a, b))
    .map(([currency, row]) => ({
      currency,
      turnCount: row.turnCount,
      before: {
        inputTokens: row.beforeInput.toString(),
        outputTokens: row.beforeOutput.toString(),
        replayedInputTokens: row.beforeReplayed.toString(),
        minor: serialize(row.beforeMinor),
      },
      after: {
        inputTokens: row.afterInput.toString(),
        outputTokens: row.afterOutput.toString(),
        replayedInputTokens: row.afterReplayed.toString(),
        minor: serialize(row.afterMinor),
      },
      added: {
        inputTokens: row.addedInput.toString(),
        outputTokens: row.addedOutput.toString(),
        minor: serialize(row.addedMinor),
      },
      reduced: {
        inputTokens: row.reducedInput.toString(),
        outputTokens: row.reducedOutput.toString(),
        minor: serialize(row.reducedMinor),
      },
      deltaMinor: serialize(row.deltaMinor),
    }));

  const diagnostics: TokenConversationHistoryDiagnostic[] = [...missingByModelRev]
    .sort(([a], [b]) => cmp(a, b))
    .map(([, entry]) => ({
      code: 'missing-price',
      model: entry.model,
      revision: entry.revision,
      turnIds: entry.turnIds,
    }));

  return {
    provenance: {
      repository: baseline.provenance.repository,
      revision: baseline.provenance.revision,
    },
    report: {
      kind: 'token-conversation-history-cost',
      version: TOKEN_CONVERSATION_HISTORY_COST_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: 'static_tool',
      coverage: diagnostics.length > 0 ? 'partial' : 'complete',
      partial: diagnostics.length > 0,
      turnCount: normalizedTurns.length,
      pricedTurnCount: turnEstimates.length,
      turns: turnEstimates,
      currencies,
      diagnostics,
    },
  };
}
