/** Offline join of normalized cancellation classes and retry rules. */
export const RETRY_CANCELLATION_CONTRACT_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryCancellationSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface RetryCancellationRule {
  readonly operation: string;
  /** null is a caller-resolved catch-all for this operation. */
  readonly className: string | null;
  readonly action: 'retry' | 'exclude';
  readonly source?: RetryCancellationSource;
  /** false means the rule's behavior could not be resolved by the caller. */
  readonly resolved?: boolean;
}
export interface RetryCancellationClassification {
  readonly operation: string;
  readonly className: string;
  readonly kind: 'cancellation' | 'terminal' | 'unknown';
  readonly source?: RetryCancellationSource;
}
export interface RetryCancellationContractInput {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  /** Total attempts, including the initial attempt. */
  readonly maxAttempts?: number;
  readonly rules: readonly RetryCancellationRule[];
  readonly classifications: readonly RetryCancellationClassification[];
}
export interface RetryCancellationCheck {
  readonly status: 'retry-possible' | 'no-retry' | 'unknown';
  readonly operation: string;
  readonly className: string;
  readonly rule?: {
    readonly className: string | null;
    readonly action: 'retry' | 'exclude';
    readonly source: RetryCancellationSource;
  };
  readonly classificationSource?: RetryCancellationSource;
  readonly reason?: 'single-attempt-policy';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_CANCELLATION_CONTRACT_VERSION;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
function validSource(
  value: unknown,
  repository: string,
  revision: string,
): value is RetryCancellationSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryCancellationSource;
  return (
    source.repository === repository &&
    source.revision === revision &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}
const cleanSource = (source: RetryCancellationSource): RetryCancellationSource => ({
  repository: source.repository,
  revision: source.revision,
  path: source.path,
  line: source.line,
});
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Caller binds normalized rules, classifications, completeness, and locations to a reviewed snapshot. */
export function assessRetryCancellationContract(input: RetryCancellationContractInput): {
  readonly validatorVersion: typeof RETRY_CANCELLATION_CONTRACT_VERSION;
  readonly checks: readonly RetryCancellationCheck[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !identifier(input.repository) ||
    !identifier(input.revision) ||
    input.complete !== true ||
    !Array.isArray(input.rules) ||
    input.rules.length > LIMIT ||
    !Array.isArray(input.classifications) ||
    input.classifications.length > LIMIT ||
    (input.maxAttempts !== undefined &&
      (!Number.isSafeInteger(input.maxAttempts) || input.maxAttempts < 1))
  )
    invalid();

  let ruleEntries = 0;
  for (const rule of input.rules) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      Array.isArray(rule) ||
      !identifier(rule.operation) ||
      (rule.className !== null && !identifier(rule.className)) ||
      !['retry', 'exclude'].includes(rule.action) ||
      (rule.resolved !== undefined && typeof rule.resolved !== 'boolean') ||
      (rule.source !== undefined && !validSource(rule.source, input.repository, input.revision))
    )
      invalid();
    ruleEntries++;
    if (ruleEntries > LIMIT) invalid();
  }
  for (const classification of input.classifications) {
    if (
      !classification ||
      typeof classification !== 'object' ||
      Array.isArray(classification) ||
      !identifier(classification.operation) ||
      !identifier(classification.className) ||
      !['cancellation', 'terminal', 'unknown'].includes(classification.kind) ||
      (classification.source !== undefined &&
        !validSource(classification.source, input.repository, input.revision))
    )
      invalid();
  }

  const checks: RetryCancellationCheck[] = [];
  const cancellations = input.classifications.filter((item) => item.kind !== 'terminal');
  const identities = new Map<string, { operation: string; className: string }>();
  for (const item of cancellations)
    identities.set(JSON.stringify([item.operation, item.className]), item);
  const ordered = [...identities.values()].sort(
    (a, b) => compare(a.operation, b.operation) || compare(a.className, b.className),
  );

  for (const identity of ordered) {
    const base = {
      operation: identity.operation,
      className: identity.className,
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_CANCELLATION_CONTRACT_VERSION as typeof RETRY_CANCELLATION_CONTRACT_VERSION,
    };
    const classes = input.classifications.filter(
      (item) => item.operation === identity.operation && item.className === identity.className,
    );
    if (
      classes.some((item) => item.kind === 'unknown') ||
      new Set(classes.map((item) => item.kind)).size !== 1 ||
      classes.some((item) => item.kind !== 'cancellation') ||
      classes.some((item) => !item.source)
    ) {
      checks.push({ ...base, status: 'unknown' });
      continue;
    }
    const classificationSource = cleanSource(
      [...classes].sort(
        (a, b) => compare(a.source!.path, b.source!.path) || a.source!.line - b.source!.line,
      )[0]!.source!,
    );
    const candidates = input.rules.filter(
      (item) =>
        item.operation === identity.operation &&
        (item.className === identity.className || item.className === null),
    );
    const exact = candidates.filter((item) => item.className === identity.className);
    const selected = exact.length ? exact : candidates.filter((item) => item.className === null);
    if (
      !selected.length ||
      selected.some((item) => item.resolved === false) ||
      selected.some((item) => !item.source) ||
      new Set(selected.map((item) => item.action)).size !== 1
    ) {
      checks.push({ ...base, status: 'unknown', classificationSource });
      continue;
    }
    const chosen = [...selected].sort(
      (a, b) => compare(a.source!.path, b.source!.path) || a.source!.line - b.source!.line,
    )[0]!;
    const resolvedRule = {
      className: chosen.className,
      action: chosen.action,
      source: cleanSource(chosen.source!),
    };
    if (input.maxAttempts === 1 || chosen.action === 'exclude') {
      checks.push({
        ...base,
        status: 'no-retry',
        rule: resolvedRule,
        classificationSource,
        ...(input.maxAttempts === 1 && chosen.action === 'retry'
          ? { reason: 'single-attempt-policy' as const }
          : {}),
      });
    } else {
      checks.push({ ...base, status: 'retry-possible', rule: resolvedRule, classificationSource });
    }
  }
  return { validatorVersion: RETRY_CANCELLATION_CONTRACT_VERSION, checks };
}
