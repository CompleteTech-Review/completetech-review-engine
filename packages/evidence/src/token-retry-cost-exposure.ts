import {
  estimateTokenCosts,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';
import {
  estimateTokenTotals,
  TOKEN_ESTIMATE_TOTALS_MAX_DIGITS,
  TOKEN_ESTIMATE_TOTALS_MAX_ITEMS,
  type ExactFraction,
  type TokenEstimateDiagnostic,
} from './token-estimate-totals.js';

export const TOKEN_RETRY_COST_EXPOSURE_VERSION = '1.0.0';

export interface TokenAttemptProjection {
  readonly model: string;
  readonly revision: string;
  readonly input: string;
  readonly output: string;
}

type Coverage = 'complete' | 'partial';
interface Amount {
  readonly currency: string;
  readonly minor: ExactFraction;
}
interface AttemptEstimate extends TokenAttemptProjection {
  readonly attemptNumber: number;
  readonly coverage: Coverage;
  readonly cost: Amount | null;
}
interface PrefixTotals {
  readonly coverage: Coverage;
  readonly totals: readonly Amount[];
}

const MAX = 10n ** BigInt(TOKEN_ESTIMATE_TOTALS_MAX_DIGITS) - 1n;

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

// Both operands are already reduced. Bound the common denominator and sum before reduction.
function add(left: ExactFraction, right: ExactFraction): ExactFraction {
  const a = BigInt(left.denominator);
  const b = BigInt(right.denominator);
  const common = gcd(a, b);
  const denominator = a * (b / common);
  const numerator = BigInt(left.numerator) * (b / common) + BigInt(right.numerator) * (a / common);
  if (denominator > MAX || numerator > MAX) throw new Error('arithmetic limit exceeded');
  const factor = gcd(numerator, denominator);
  return { numerator: String(numerator / factor), denominator: String(denominator / factor) };
}

function createAccumulator() {
  const byCurrency = new Map<string, Amount>();
  let coverage: Coverage = 'complete';
  return (attempt: AttemptEstimate): PrefixTotals => {
    if (attempt.coverage === 'partial') coverage = 'partial';
    if (attempt.cost) {
      const { currency, minor } = attempt.cost;
      const previous = byCurrency.get(currency);
      byCurrency.set(currency, { currency, minor: previous ? add(previous.minor, minor) : minor });
    }
    return {
      coverage,
      totals: [...byCurrency.values()].sort((a, b) =>
        a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0,
      ),
    };
  };
}

/** Compare first-attempt success with each longer prefix of an ordered, projected retry sequence. */
export function estimateTokenRetryCostExposure(
  input: {
    readonly rates: readonly TokenRate[];
    readonly attempts: readonly TokenAttemptProjection[];
  },
  provenance: TokenCostProvenance,
) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.attempts) ||
    input.attempts.length === 0 ||
    input.attempts.length > TOKEN_ESTIMATE_TOTALS_MAX_ITEMS
  )
    throw new Error('invalid normalized input');

  // Validate the whole price table, including unused rates, before selecting individual prices.
  const base = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  const diagnostics: (TokenEstimateDiagnostic & { readonly attemptNumber: number })[] = [];
  function price(attemptNumber: number): AttemptEstimate {
    const attempt = input.attempts[attemptNumber - 1];
    if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt))
      throw new Error('invalid normalized input');
    const { model, revision, input: inputTokens, output } = attempt;
    const rate = input.rates.find((r) => r.model === model && r.revision === revision);
    // Separate zero-to-attempt projections allow the same revision to recur with different counts.
    const { report } = estimateTokenTotals(
      {
        rates: rate ? [rate] : [],
        projections: [
          {
            model,
            revision,
            before: { input: '0', output: '0' },
            after: { input: inputTokens, output },
          },
        ],
      },
      base.provenance,
    );
    for (const diagnostic of report.diagnostics) diagnostics.push({ attemptNumber, ...diagnostic });
    const total = report.totals[0];
    return {
      attemptNumber,
      model,
      revision,
      input: inputTokens,
      output,
      coverage: report.coverage,
      cost: total ? { currency: total.currency, minor: total.added } : null,
    };
  }

  const firstAttempt = price(1);
  const allAttempts = createAccumulator();
  const retries = createAccumulator();
  allAttempts(firstAttempt);
  const retryPrefixes = [];
  for (let attemptNumber = 2; attemptNumber <= input.attempts.length; attemptNumber++) {
    const attempt = price(attemptNumber);
    retryPrefixes.push({
      attempt,
      incremental: retries(attempt),
      cumulative: allAttempts(attempt),
    });
  }
  const coverage: Coverage = diagnostics.length ? 'partial' : 'complete';
  return {
    provenance: base.provenance,
    report: {
      kind: 'token-retry-cost-exposure' as const,
      version: TOKEN_RETRY_COST_EXPOSURE_VERSION,
      estimatorVersion: base.report.estimatorVersion,
      evidenceLevel: base.report.evidenceLevel,
      coverage,
      partial: coverage === 'partial',
      firstAttempt,
      retryPrefixes,
      diagnostics,
    },
  };
}
