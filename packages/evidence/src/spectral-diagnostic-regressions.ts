import type { SpectralChangeDiagnostic } from './spectral-change-evidence.js';

export const SPECTRAL_DIAGNOSTIC_REGRESSIONS_VERSION = '1.0.0';
const LIMIT = 1000;

export interface SpectralObservation {
  readonly id: string;
  readonly documentId: string;
  readonly diagnostic: SpectralChangeDiagnostic;
}

export interface SpectralRegressionSnapshot {
  readonly complete: boolean;
  readonly toolVersion: string;
  readonly ruleset: string;
  readonly reviewedDocuments: readonly string[];
  readonly observations: readonly SpectralObservation[];
}

export interface SpectralDocumentCorrespondence {
  readonly base: string;
  readonly head: string;
}

export interface SpectralOccurrenceCorrespondence {
  readonly base: string;
  readonly head: string;
}

export interface SpectralDiagnosticRegressionInput {
  readonly base: SpectralRegressionSnapshot;
  readonly head: SpectralRegressionSnapshot;
  readonly documents: readonly SpectralDocumentCorrespondence[];
  readonly occurrences: readonly SpectralOccurrenceCorrespondence[];
}

export interface SpectralRegressionEntry {
  readonly id: string;
  readonly documentId: string;
  readonly rule: string;
  readonly severity: number;
  readonly diagnostic: SpectralChangeDiagnostic;
  readonly previousSeverity?: number;
}

export interface SpectralDiagnosticRegressionResult {
  readonly validatorVersion: typeof SPECTRAL_DIAGNOSTIC_REGRESSIONS_VERSION;
  readonly comparable: boolean;
  readonly configurationChanged: boolean;
  readonly newRules: readonly SpectralRegressionEntry[];
  readonly severityIncreases: readonly SpectralRegressionEntry[];
  readonly unchanged: readonly SpectralRegressionEntry[];
  readonly ambiguous: readonly SpectralRegressionEntry[];
  readonly unreviewed: readonly SpectralRegressionEntry[];
  readonly incomplete: readonly SpectralRegressionEntry[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function dense(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) && value.length <= LIMIT && value.every((_, i) => Object.hasOwn(value, i))
  );
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/u.test(value);
}

function projected(value: unknown, version: string): SpectralChangeDiagnostic {
  if (
    !object(value) ||
    typeof value.rule !== 'string' ||
    !value.rule ||
    value.rule.length > 256 ||
    !Number.isInteger(value.severity) ||
    (value.severity as number) < 0 ||
    (value.severity as number) > 3 ||
    value.toolVersion !== version ||
    !object(value.location)
  )
    return invalid();
  const location = value.location;
  if (
    typeof location.path !== 'string' ||
    !location.path ||
    location.path.length > 512 ||
    !object(location.start) ||
    !object(location.end)
  )
    return invalid();
  for (const position of [location.start, location.end])
    if (
      !Number.isSafeInteger(position.line) ||
      (position.line as number) < 1 ||
      !Number.isSafeInteger(position.column) ||
      (position.column as number) < 1
    )
      return invalid();
  if (
    !['changed_line', 'changed_file', 'unchanged_file', 'unmapped'].includes(
      String(value.change),
    ) ||
    value.evidenceLevel !== 'static_tool' ||
    !object(value.evidence) ||
    value.evidence.source !== 'static_tool' ||
    value.evidence.tier !== 0
  )
    return invalid();
  return {
    rule: value.rule,
    severity: value.severity as number,
    toolVersion: version,
    location: {
      path: location.path,
      start: { line: location.start.line as number, column: location.start.column as number },
      end: { line: location.end.line as number, column: location.end.column as number },
    },
    change: value.change as SpectralChangeDiagnostic['change'],
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}

function snapshot(value: unknown): SpectralRegressionSnapshot {
  if (
    !object(value) ||
    typeof value.complete !== 'boolean' ||
    typeof value.toolVersion !== 'string' ||
    !value.toolVersion ||
    value.toolVersion.length > 128 ||
    typeof value.ruleset !== 'string' ||
    !value.ruleset ||
    value.ruleset.length > 512 ||
    !dense(value.reviewedDocuments) ||
    !dense(value.observations)
  )
    return invalid();
  const docs = new Set<string>();
  for (const id of value.reviewedDocuments) {
    if (!identifier(id) || docs.has(id)) return invalid();
    docs.add(id);
  }
  const ids = new Set<string>();
  for (const item of value.observations) {
    if (!object(item) || !identifier(item.id) || !identifier(item.documentId) || ids.has(item.id))
      return invalid();
    projected(item.diagnostic, value.toolVersion);
    ids.add(item.id);
  }
  return value as unknown as SpectralRegressionSnapshot;
}

/** Compare already projected reports using only explicit document and occurrence correspondence. */
export function compareSpectralDiagnosticRegressions(
  input: SpectralDiagnosticRegressionInput,
): SpectralDiagnosticRegressionResult {
  if (!object(input) || !dense(input.documents) || !dense(input.occurrences)) return invalid();
  const base = snapshot(input.base);
  const head = snapshot(input.head);
  const documentMap = new Map<string, string>();
  const headDocs = new Set<string>();
  for (const pair of input.documents) {
    if (
      !object(pair) ||
      !identifier(pair.base) ||
      !identifier(pair.head) ||
      documentMap.has(pair.base) ||
      headDocs.has(pair.head) ||
      !base.reviewedDocuments.includes(pair.base) ||
      !head.reviewedDocuments.includes(pair.head)
    )
      return invalid();
    documentMap.set(pair.base, pair.head);
    headDocs.add(pair.head);
  }
  const baseById = new Map(base.observations.map((item) => [item.id, item]));
  const headById = new Map(head.observations.map((item) => [item.id, item]));
  const pairs = new Map<string, string>();
  const pairedHead = new Set<string>();
  for (const pair of input.occurrences) {
    if (
      !object(pair) ||
      !identifier(pair.base) ||
      !identifier(pair.head) ||
      pairs.has(pair.base) ||
      pairedHead.has(pair.head) ||
      !baseById.has(pair.base) ||
      !headById.has(pair.head)
    )
      return invalid();
    const b = baseById.get(pair.base)!;
    const h = headById.get(pair.head)!;
    if (documentMap.get(b.documentId) !== h.documentId) return invalid();
    pairs.set(pair.base, pair.head);
    pairedHead.add(pair.head);
  }
  const configurationChanged =
    base.toolVersion !== head.toolVersion || base.ruleset !== head.ruleset;
  const comparable = !configurationChanged && base.complete && head.complete;
  const result = {
    newRules: [] as SpectralRegressionEntry[],
    severityIncreases: [] as SpectralRegressionEntry[],
    unchanged: [] as SpectralRegressionEntry[],
    ambiguous: [] as SpectralRegressionEntry[],
    unreviewed: [] as SpectralRegressionEntry[],
    incomplete: [] as SpectralRegressionEntry[],
  };
  const baseRulesByDoc = new Map<string, Set<string>>();
  for (const item of base.observations) {
    const mapped = documentMap.get(item.documentId);
    if (mapped) {
      const rules = baseRulesByDoc.get(mapped) ?? new Set<string>();
      rules.add(item.diagnostic.rule);
      baseRulesByDoc.set(mapped, rules);
    }
  }
  const signatures = new Map<string, number>();
  for (const item of head.observations) {
    const d = projected(item.diagnostic, head.toolVersion);
    const sig = JSON.stringify([
      item.documentId,
      d.rule,
      d.location.path,
      d.location.start,
      d.location.end,
    ]);
    signatures.set(sig, (signatures.get(sig) ?? 0) + 1);
  }
  for (const item of head.observations) {
    const d = projected(item.diagnostic, head.toolVersion);
    const entry: SpectralRegressionEntry = {
      id: item.id,
      documentId: item.documentId,
      rule: d.rule,
      severity: d.severity,
      diagnostic: d,
    };
    const sig = JSON.stringify([
      item.documentId,
      d.rule,
      d.location.path,
      d.location.start,
      d.location.end,
    ]);
    if (
      !head.reviewedDocuments.includes(item.documentId) ||
      ![...documentMap.values()].includes(item.documentId)
    ) {
      result.unreviewed.push(entry);
      continue;
    }
    if (!base.complete || !head.complete || configurationChanged) {
      result.incomplete.push(entry);
      continue;
    }
    if (signatures.get(sig)! > 1) {
      result.ambiguous.push(entry);
      continue;
    }
    const priorId = [...pairs].find(([, h]) => h === item.id)?.[0];
    const prior = priorId === undefined ? undefined : baseById.get(priorId);
    if (prior) {
      if (d.severity < prior.diagnostic.severity)
        result.severityIncreases.push({ ...entry, previousSeverity: prior.diagnostic.severity });
      else result.unchanged.push(entry);
    } else if (!baseRulesByDoc.get(item.documentId)?.has(d.rule)) result.newRules.push(entry);
    else result.ambiguous.push(entry);
  }
  const order = (a: SpectralRegressionEntry, b: SpectralRegressionEntry) =>
    a.documentId.localeCompare(b.documentId) ||
    a.diagnostic.location.path.localeCompare(b.diagnostic.location.path) ||
    a.diagnostic.location.start.line - b.diagnostic.location.start.line ||
    a.rule.localeCompare(b.rule) ||
    a.id.localeCompare(b.id);
  for (const list of Object.values(result)) list.sort(order);
  return {
    validatorVersion: SPECTRAL_DIAGNOSTIC_REGRESSIONS_VERSION,
    comparable,
    configurationChanged,
    ...result,
  };
}
