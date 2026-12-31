/** Compares retained dependency-cruiser rule reports using caller-normalized data only. */
export const CRUISER_RULE_SEVERITY_DRIFT_VERSION = '1.0.0';

const ENTRY_LIMIT = 10_000;
const SEVERITY_LIMIT = 32;
const PATH_LIMIT = 512;
const invalid = (): never => {
  throw new Error('invalid dependency-cruiser rule severity drift input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface CruiserRuleSeverityViolation {
  readonly rule: string;
  readonly source: string;
  readonly target: string;
  readonly severity: string;
}

export interface CruiserRuleSeveritySnapshot {
  readonly reportRevision: string;
  readonly ruleConfigRef: string;
  /** Stable identifier for the exact analyzed file set and extraction semantics. */
  readonly analysisScope: string;
  /** False means this report may omit findings and cannot support a delta. */
  readonly complete: boolean;
  readonly violations: readonly CruiserRuleSeverityViolation[];
}

export interface CruiserRuleSeverityDriftInput {
  readonly base: CruiserRuleSeveritySnapshot;
  readonly head: CruiserRuleSeveritySnapshot;
  /** Lowest to highest severity. Required because dependency-cruiser severities can be customized. */
  readonly severityOrder: readonly string[];
}

type Identity = Pick<CruiserRuleSeverityViolation, 'rule' | 'source' | 'target'>;
type IncomparableReason =
  'incomplete_report' | 'analysis_scope_mismatch' | 'unknown_severity' | 'conflicting_duplicate';

export interface CruiserRuleSeverityDriftResult {
  readonly adapterVersion: typeof CRUISER_RULE_SEVERITY_DRIFT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly comparable: boolean;
  readonly incomparableReasons: readonly IncomparableReason[];
  readonly reports: {
    readonly base: Pick<CruiserRuleSeveritySnapshot, 'reportRevision' | 'ruleConfigRef'>;
    readonly head: Pick<CruiserRuleSeveritySnapshot, 'reportRevision' | 'ruleConfigRef'>;
  };
  readonly severityChanges: readonly (Identity & {
    readonly before: string;
    readonly after: string;
  })[];
  readonly addedEdges: readonly (Identity & { readonly severity: string })[];
  readonly resolvedEdges: readonly (Identity & { readonly severity: string })[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function denseArray(value: unknown, max: number): value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > max) return false;
  for (let i = 0; i < value.length; i++)
    if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
  return true;
}

function safeToken(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}

function safePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validateSnapshot(value: unknown): CruiserRuleSeveritySnapshot {
  if (
    !isRecord(value) ||
    !safeToken(value['reportRevision'], 128) ||
    !safeToken(value['ruleConfigRef'], 512) ||
    !safeToken(value['analysisScope'], 256) ||
    typeof value['complete'] !== 'boolean' ||
    !denseArray(value['violations'], ENTRY_LIMIT)
  )
    return invalid();

  const violations: CruiserRuleSeverityViolation[] = [];
  for (const entry of value['violations']) {
    if (
      !isRecord(entry) ||
      !safeToken(entry['rule'], 128) ||
      !safePath(entry['source']) ||
      !safePath(entry['target']) ||
      !safeToken(entry['severity'], 64)
    )
      return invalid();
    violations.push({
      rule: entry['rule'],
      source: entry['source'],
      target: entry['target'],
      severity: entry['severity'],
    });
  }
  return {
    reportRevision: value['reportRevision'],
    ruleConfigRef: value['ruleConfigRef'],
    analysisScope: value['analysisScope'],
    complete: value['complete'],
    violations,
  };
}

function identityKey(row: Identity): string {
  return JSON.stringify([row.rule, row.source, row.target]);
}

function indexRows(rows: readonly CruiserRuleSeverityViolation[]): {
  readonly rows: ReadonlyMap<string, CruiserRuleSeverityViolation>;
  readonly conflict: boolean;
} {
  const indexed = new Map<string, CruiserRuleSeverityViolation>();
  let conflict = false;
  for (const row of rows) {
    const key = identityKey(row);
    const prior = indexed.get(key);
    if (prior && prior.severity !== row.severity) conflict = true;
    else if (!prior) indexed.set(key, row);
  }
  return { rows: indexed, conflict };
}

/** Returns deterministic severity and edge deltas, or no claims when inputs are incomparable. */
export function compareCruiserRuleSeverityDrift(
  input: CruiserRuleSeverityDriftInput,
): CruiserRuleSeverityDriftResult {
  if (
    !isRecord(input) ||
    !denseArray(input['severityOrder'], SEVERITY_LIMIT) ||
    input['severityOrder'].length === 0
  )
    return invalid();
  const severityOrder: string[] = [];
  const severityRanks = new Map<string, number>();
  for (const value of input['severityOrder']) {
    if (!safeToken(value, 64) || severityRanks.has(value)) return invalid();
    severityRanks.set(value, severityOrder.length);
    severityOrder.push(value);
  }
  const base = validateSnapshot(input['base']);
  const head = validateSnapshot(input['head']);
  const indexedBase = indexRows(base.violations);
  const indexedHead = indexRows(head.violations);
  const reasons = new Set<IncomparableReason>();
  if (!base.complete || !head.complete) reasons.add('incomplete_report');
  if (base.analysisScope !== head.analysisScope) reasons.add('analysis_scope_mismatch');
  if (indexedBase.conflict || indexedHead.conflict) reasons.add('conflicting_duplicate');
  if ([...base.violations, ...head.violations].some((row) => !severityRanks.has(row.severity)))
    reasons.add('unknown_severity');

  const orderedReasons = (
    [
      'incomplete_report',
      'analysis_scope_mismatch',
      'unknown_severity',
      'conflicting_duplicate',
    ] as IncomparableReason[]
  ).filter((reason) => reasons.has(reason));
  const reports = {
    base: { reportRevision: base.reportRevision, ruleConfigRef: base.ruleConfigRef },
    head: { reportRevision: head.reportRevision, ruleConfigRef: head.ruleConfigRef },
  };
  if (orderedReasons.length > 0) {
    return {
      adapterVersion: CRUISER_RULE_SEVERITY_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      comparable: false,
      incomparableReasons: orderedReasons,
      reports,
      severityChanges: [],
      addedEdges: [],
      resolvedEdges: [],
    };
  }

  const severityChanges: (Identity & { before: string; after: string })[] = [];
  const addedEdges: (Identity & { severity: string })[] = [];
  const resolvedEdges: (Identity & { severity: string })[] = [];
  for (const [key, after] of indexedHead.rows) {
    const before = indexedBase.rows.get(key);
    if (!before)
      addedEdges.push({
        rule: after.rule,
        source: after.source,
        target: after.target,
        severity: after.severity,
      });
    else if (before.severity !== after.severity)
      severityChanges.push({
        rule: after.rule,
        source: after.source,
        target: after.target,
        before: before.severity,
        after: after.severity,
      });
  }
  for (const [key, before] of indexedBase.rows)
    if (!indexedHead.rows.has(key))
      resolvedEdges.push({
        rule: before.rule,
        source: before.source,
        target: before.target,
        severity: before.severity,
      });

  const sort = <T extends Identity>(a: T, b: T): number =>
    compareText(a.rule, b.rule) ||
    compareText(a.source, b.source) ||
    compareText(a.target, b.target);
  severityChanges.sort(sort);
  addedEdges.sort(sort);
  resolvedEdges.sort(sort);
  return {
    adapterVersion: CRUISER_RULE_SEVERITY_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    comparable: true,
    incomparableReasons: [],
    reports,
    severityChanges,
    addedEdges,
    resolvedEdges,
  };
}
