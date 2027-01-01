import { indexChangedLines, matchChange, type ChangedFile } from './changed-lines.js';
import { repositoryRelativePath } from './changed-lines.js';
import type { AriaRuleMapping, AriaLocation } from './aria-rule-evidence.js';

/** Internal AccessFirst static comparator for retained button toggle-state loss. */
export const ARIA_TOGGLE_STATE_LOSS_VERSION = '1.0.0';
export const ARIA_TOGGLE_STATE_LOSS_RULE = 'accessfirst/toggle-state-loss';
const LIMIT = 1000;
const STATES = ['true', 'false', 'mixed', 'undefined', 'dynamic'] as const;
type PressedState = (typeof STATES)[number];

export interface AriaToggleStateObservation {
  readonly documentId: string;
  readonly treeScopeId: string;
  readonly elementId: string;
  /** Caller-resolved role; null means it could not be resolved. */
  readonly role: string | null;
  /** State derived from explicit aria-pressed semantics; undefined is distinct from removal. */
  readonly pressed: PressedState;
  /** False means absence cannot be inferred from an omitted attribute. */
  readonly attributesComplete: boolean;
  readonly location: AriaLocation;
}

export interface AriaToggleStateSnapshot {
  readonly snapshotId: string;
  readonly complete: boolean;
  readonly observations: readonly AriaToggleStateObservation[];
}

export interface AriaToggleStateLossFinding {
  readonly rule: typeof ARIA_TOGGLE_STATE_LOSS_RULE;
  readonly documentId: string;
  readonly treeScopeId: string;
  readonly elementId: string;
  readonly before: 'true' | 'false' | 'mixed';
  readonly after: 'undefined';
  readonly baselineLocation: AriaLocation;
  readonly currentLocation: AriaLocation;
  readonly mapping: 'mapped' | 'unmapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag: readonly string[];
  readonly changeMatch: 'changed_line' | 'changed_file' | 'unchanged_file' | 'unmapped';
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaToggleStateLossResult {
  readonly validatorVersion: typeof ARIA_TOGGLE_STATE_LOSS_VERSION;
  readonly mappingVersion: string;
  readonly baselineSnapshotId: string;
  readonly currentSnapshotId: string;
  readonly findings: readonly AriaToggleStateLossFinding[];
  readonly stateTransitions: number;
  readonly retained: number;
  readonly removed: number;
  readonly roleChanged: number;
  readonly inconclusive: number;
  readonly evidenceClaims: {
    readonly conformance: false;
    readonly browserExecuted: false;
    readonly liveExecution: false;
  };
}

const id = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > 256) return false;
  for (let i = 0; i < v.length; i++) {
    const code = v.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
};
const ruleId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u.test(v);
const version = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/u.test(v);
const positive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const defined = (state: PressedState): state is 'true' | 'false' | 'mixed' =>
  state !== 'undefined' && state !== 'dynamic';
function location(value: AriaLocation): AriaLocation {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.path !== 'string' ||
    value.path.length > 512 ||
    !positive(value.line) ||
    (value.column !== undefined && !positive(value.column)) ||
    (value.endLine !== undefined && (!positive(value.endLine) || value.endLine < value.line)) ||
    (value.endColumn !== undefined &&
      (!positive(value.endColumn) ||
        value.endLine === undefined ||
        (value.endLine === value.line &&
          value.column !== undefined &&
          value.endColumn < value.column)))
  )
    throw new Error('invalid normalized input');
  let path: string;
  try {
    path = repositoryRelativePath(value.path, 'invalid_input');
  } catch {
    throw new Error('invalid normalized input');
  }
  return {
    path,
    line: value.line,
    ...(value.column === undefined ? {} : { column: value.column }),
    ...(value.endLine === undefined ? {} : { endLine: value.endLine }),
    ...(value.endColumn === undefined ? {} : { endColumn: value.endColumn }),
  };
}
function identity(item: AriaToggleStateObservation): string {
  return JSON.stringify([item.documentId, item.treeScopeId, item.elementId]);
}
function normalizeSnapshot(snapshot: AriaToggleStateSnapshot): {
  id: string;
  complete: boolean;
  map: Map<string, AriaToggleStateObservation>;
} {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !id(snapshot.snapshotId) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.observations) ||
    snapshot.observations.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const map = new Map<string, AriaToggleStateObservation>();
  for (let i = 0; i < snapshot.observations.length; i++) {
    if (!Object.hasOwn(snapshot.observations, i)) throw new Error('invalid normalized input');
    const o = snapshot.observations[i];
    if (
      !o ||
      !id(o.documentId) ||
      !id(o.treeScopeId) ||
      !id(o.elementId) ||
      !(o.role === null || id(o.role)) ||
      !STATES.includes(o.pressed) ||
      typeof o.attributesComplete !== 'boolean'
    )
      throw new Error('invalid normalized input');
    const normalized = { ...o, location: location(o.location) };
    const key = identity(normalized);
    if (map.has(key)) throw new Error('invalid normalized input');
    map.set(key, normalized);
  }
  return { id: snapshot.snapshotId, complete: snapshot.complete, map };
}

/** Compare normalized static snapshots; no DOM extraction, publication, or conformance testing occurs here. */
export function evaluateAriaToggleStateLoss(input: {
  readonly baseline: AriaToggleStateSnapshot;
  readonly current: AriaToggleStateSnapshot;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly tool: string;
  readonly toolVersion: string;
  readonly changedFiles: readonly ChangedFile[];
}): AriaToggleStateLossResult {
  if (
    !input ||
    !version(input.mappings?.version) ||
    !Array.isArray(input.mappings.rules) ||
    input.mappings.rules.length > LIMIT ||
    !ruleId(input.tool) ||
    !version(input.toolVersion) ||
    !Array.isArray(input.changedFiles)
  )
    throw new Error('invalid normalized input');
  const mappingByRule = new Map<string, AriaRuleMapping>();
  for (const mapping of input.mappings.rules) {
    if (
      !mapping ||
      !ruleId(mapping.tool) ||
      !version(mapping.toolVersion) ||
      !ruleId(mapping.rule) ||
      !['semantics', 'aria'].includes(mapping.findingType) ||
      !Array.isArray(mapping.wcag) ||
      mapping.wcag.length > 10 ||
      mapping.wcag.some((x: unknown) => typeof x !== 'string' || !/^\d+\.\d+\.\d+$/u.test(x))
    )
      throw new Error('invalid normalized input');
    const key = JSON.stringify([mapping.tool, mapping.toolVersion, mapping.rule]);
    if (mappingByRule.has(key)) throw new Error('invalid normalized input');
    mappingByRule.set(key, mapping);
  }
  const baseline = normalizeSnapshot(input.baseline);
  const current = normalizeSnapshot(input.current);
  const changed = indexChangedLines(input.changedFiles);
  const map = mappingByRule.get(
    JSON.stringify([input.tool, input.toolVersion, ARIA_TOGGLE_STATE_LOSS_RULE]),
  );
  const findings: AriaToggleStateLossFinding[] = [];
  let stateTransitions = 0,
    retained = 0,
    removed = 0,
    roleChanged = 0,
    inconclusive = 0;
  for (const [key, before] of baseline.map) {
    if (before.role === null) {
      inconclusive++;
      continue;
    }
    if (before.role !== 'button' || !defined(before.pressed)) continue;
    if (!before.attributesComplete) {
      inconclusive++;
      continue;
    }
    const after = current.map.get(key);
    if (!after) {
      if (current.complete) removed++;
      else inconclusive++;
      continue;
    }
    if (after.role === null || !after.attributesComplete || after.pressed === 'dynamic') {
      inconclusive++;
      continue;
    }
    if (after.role !== 'button') {
      roleChanged++;
      continue;
    }
    if (defined(after.pressed)) {
      if (after.pressed === before.pressed) retained++;
      else stateTransitions++;
      continue;
    }
    const changeMatch = matchChange(changed, after.location.path, after.location.line);
    findings.push({
      rule: ARIA_TOGGLE_STATE_LOSS_RULE,
      documentId: after.documentId,
      treeScopeId: after.treeScopeId,
      elementId: after.elementId,
      before: before.pressed,
      after: 'undefined',
      baselineLocation: before.location,
      currentLocation: after.location,
      mapping: map ? 'mapped' : 'unmapped',
      ...(map ? { findingType: map.findingType } : {}),
      wcag: map ? [...map.wcag] : [],
      changeMatch,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }
  findings.sort((a, b) =>
    JSON.stringify([a.documentId, a.treeScopeId, a.elementId]).localeCompare(
      JSON.stringify([b.documentId, b.treeScopeId, b.elementId]),
    ),
  );
  return {
    validatorVersion: ARIA_TOGGLE_STATE_LOSS_VERSION,
    mappingVersion: input.mappings.version,
    baselineSnapshotId: baseline.id,
    currentSnapshotId: current.id,
    findings,
    stateTransitions,
    retained,
    removed,
    roleChanged,
    inconclusive,
    evidenceClaims: { conformance: false, browserExecuted: false, liveExecution: false },
  };
}
