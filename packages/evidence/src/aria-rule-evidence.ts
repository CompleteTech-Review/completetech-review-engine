import { repositoryRelativePath } from './changed-lines.js';

/** Maps already executed, caller-normalized static observations; it runs no tools. */
export const ARIA_RULE_EVIDENCE_VERSION = '1.0.0';
export const ARIA_RULE_EVIDENCE_MAX_ITEMS = 1000;

type FindingType = 'semantics' | 'aria';
export interface AriaLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}
export interface AriaObservation {
  readonly rule: string;
  readonly location: AriaLocation;
}
export interface AriaRuleMapping {
  readonly tool: string;
  readonly toolVersion: string;
  readonly rule: string;
  readonly findingType: FindingType;
  readonly wcag: readonly string[];
}
export interface AriaExecutionProvenance {
  readonly status: 'executed';
  readonly tool: string;
  readonly toolVersion: string;
}
export interface AriaRuleDiagnostic {
  readonly rule: string;
  readonly location: AriaLocation;
  readonly mapping: 'mapped' | 'unmapped';
  readonly findingType?: FindingType;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}
function versionIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/.test(value);
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function validPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) return false;
  try {
    repositoryRelativePath(value, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function captureLocation(value: unknown): AriaLocation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const loc = value as AriaLocation;
  const path: unknown = loc.path;
  const line: unknown = loc.line;
  const column: unknown = loc.column;
  const endLine: unknown = loc.endLine;
  const endColumn: unknown = loc.endColumn;
  if (
    !validPath(path) ||
    !positive(line) ||
    (column !== undefined && !positive(column)) ||
    (endLine !== undefined && (!positive(endLine) || endLine < line)) ||
    (endColumn !== undefined &&
      (!positive(endColumn) ||
        endLine === undefined ||
        (endLine <= line && column !== undefined && endColumn < column)))
  )
    return undefined;
  return {
    path,
    line,
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(endColumn === undefined ? {} : { endColumn }),
  };
}
function key(tool: string, version: string, rule: string): string {
  return JSON.stringify([tool, version, rule]);
}

/** The caller must authenticate execution and bind the report and mapping to it. */
export function mapAriaRuleEvidence(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaObservation[],
): {
  readonly validatorVersion: typeof ARIA_RULE_EVIDENCE_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRuleDiagnostic[];
} {
  const tool: unknown = provenance?.tool;
  const toolVersion: unknown = provenance?.toolVersion;
  const mappingVersion: unknown = mappings?.version;
  const rules: unknown = mappings?.rules;
  const inputObservations: unknown = observations;
  if (
    !provenance ||
    provenance.status !== 'executed' ||
    !identifier(tool) ||
    !versionIdentifier(toolVersion) ||
    !mappings ||
    !versionIdentifier(mappingVersion) ||
    !Array.isArray(rules) ||
    rules.length > ARIA_RULE_EVIDENCE_MAX_ITEMS ||
    !Array.isArray(inputObservations) ||
    inputObservations.length > ARIA_RULE_EVIDENCE_MAX_ITEMS
  )
    throw new Error('invalid normalized input');
  const index = new Map<string, { findingType: FindingType; wcag: string[] }>();
  for (const mapping of rules as readonly unknown[]) {
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping))
      throw new Error('invalid normalized input');
    const row = mapping as AriaRuleMapping;
    const rowTool: unknown = row.tool;
    const rowToolVersion: unknown = row.toolVersion;
    const rowRule: unknown = row.rule;
    const findingType: unknown = row.findingType;
    const wcagInput: unknown = row.wcag;
    if (
      !identifier(rowTool) ||
      !versionIdentifier(rowToolVersion) ||
      !identifier(rowRule) ||
      (findingType !== 'semantics' && findingType !== 'aria') ||
      !Array.isArray(wcagInput) ||
      wcagInput.length < 1 ||
      wcagInput.length > 10
    )
      throw new Error('invalid normalized input');
    const wcag = [...wcagInput] as unknown[];
    const criteria = new Set<string>();
    for (const criterion of wcag) {
      if (
        typeof criterion !== 'string' ||
        !/^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/.test(criterion) ||
        criterion.length > 32 ||
        criteria.has(criterion)
      )
        throw new Error('invalid normalized input');
      criteria.add(criterion);
    }
    const id = key(rowTool, rowToolVersion, rowRule);
    if (index.has(id)) throw new Error('invalid normalized input');
    index.set(id, { findingType, wcag: [...criteria] });
  }
  const diagnostics: AriaRuleDiagnostic[] = [];
  for (const observation of inputObservations as readonly unknown[]) {
    if (!observation || typeof observation !== 'object' || Array.isArray(observation))
      throw new Error('invalid normalized input');
    const item = observation as AriaObservation;
    const rule: unknown = item.rule;
    const location = captureLocation(item.location);
    if (!identifier(rule) || !location) throw new Error('invalid normalized input');
    const mapping = index.get(key(tool, toolVersion, rule));
    diagnostics.push({
      rule,
      location,
      mapping: mapping ? 'mapped' : 'unmapped',
      ...(mapping ? { findingType: mapping.findingType } : {}),
      wcag: mapping ? [...mapping.wcag] : [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }
  return {
    validatorVersion: ARIA_RULE_EVIDENCE_VERSION,
    mappingVersion,
    diagnostics,
  };
}
