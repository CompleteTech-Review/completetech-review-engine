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
function validLocation(value: unknown): value is AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const loc = value as AriaLocation;
  return (
    validPath(loc.path) &&
    positive(loc.line) &&
    (loc.column === undefined || positive(loc.column)) &&
    (loc.endLine === undefined || (positive(loc.endLine) && loc.endLine >= loc.line)) &&
    (loc.endColumn === undefined ||
      (positive(loc.endColumn) &&
        loc.endLine !== undefined &&
        (loc.endLine > loc.line || loc.column === undefined || loc.endColumn >= loc.column)))
  );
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
  if (
    !provenance ||
    provenance.status !== 'executed' ||
    !identifier(provenance.tool) ||
    !versionIdentifier(provenance.toolVersion) ||
    !mappings ||
    !versionIdentifier(mappings.version) ||
    !Array.isArray(mappings.rules) ||
    mappings.rules.length > ARIA_RULE_EVIDENCE_MAX_ITEMS ||
    !Array.isArray(observations) ||
    observations.length > ARIA_RULE_EVIDENCE_MAX_ITEMS
  )
    throw new Error('invalid normalized input');
  const index = new Map<string, AriaRuleMapping>();
  for (const mapping of mappings.rules) {
    if (
      !mapping ||
      !identifier(mapping.tool) ||
      !versionIdentifier(mapping.toolVersion) ||
      !identifier(mapping.rule) ||
      !['semantics', 'aria'].includes(mapping.findingType) ||
      !Array.isArray(mapping.wcag) ||
      mapping.wcag.length < 1 ||
      mapping.wcag.length > 10
    )
      throw new Error('invalid normalized input');
    const criteria = new Set<string>();
    for (const criterion of mapping.wcag) {
      if (
        typeof criterion !== 'string' ||
        !/^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/.test(criterion) ||
        criterion.length > 32 ||
        criteria.has(criterion)
      )
        throw new Error('invalid normalized input');
      criteria.add(criterion);
    }
    const id = key(mapping.tool, mapping.toolVersion, mapping.rule);
    if (index.has(id)) throw new Error('invalid normalized input');
    index.set(id, mapping);
  }
  const diagnostics: AriaRuleDiagnostic[] = [];
  for (const observation of observations) {
    if (!observation || !identifier(observation.rule) || !validLocation(observation.location))
      throw new Error('invalid normalized input');
    const { path, line, column, endLine, endColumn } = observation.location;
    const location = {
      path,
      line,
      ...(column === undefined ? {} : { column }),
      ...(endLine === undefined ? {} : { endLine }),
      ...(endColumn === undefined ? {} : { endColumn }),
    };
    const mapping = index.get(key(provenance.tool, provenance.toolVersion, observation.rule));
    diagnostics.push({
      rule: observation.rule,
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
    mappingVersion: mappings.version,
    diagnostics,
  };
}
