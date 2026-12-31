import {
  evaluateAriaRoleStateContracts,
  type AriaRoleStateContractInput,
  type AriaRoleStateDiagnostic,
} from './aria-role-state-contracts.js';

/**
 * Identifies newly introduced ARIA contract violations caused by an explicit
 * role change on a retained element. Reuses `evaluateAriaRoleStateContracts`
 * with one versioned caller mapping on both snapshots. Does not run browsers
 * or infer implicit roles.
 */
export const ARIA_ROLE_CHANGE_IMPACT_VERSION = '1.0.0';
const LIMIT = 1000;

export interface AriaElementLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface AriaRoleChangeElement {
  readonly document: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly role: string;
  readonly location: AriaElementLocation;
  readonly observedAttributes: readonly string[];
  readonly attributesComplete: boolean;
}

export interface AriaRoleChangeImpactInput {
  readonly mapping: AriaRoleStateContractInput['mapping'];
  readonly base: readonly AriaRoleChangeElement[];
  readonly head: readonly AriaRoleChangeElement[];
}

export type AriaRoleChangeViolationKind = 'missing_required_attribute' | 'prohibited_attribute';

export interface AriaRoleChangeObservation {
  readonly code: 'introduced_aria_role_change_violation';
  readonly violation: AriaRoleChangeViolationKind;
  readonly document: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly previousRole: string;
  readonly role: string;
  readonly attribute: string;
  readonly location: AriaElementLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export type AriaRoleChangeIncompleteReason =
  'unknown_role' | 'duplicate_identity' | 'incomplete_attributes';

export interface AriaRoleChangeIncompleteEntry {
  readonly reason: AriaRoleChangeIncompleteReason;
  readonly side: 'base' | 'head';
  readonly document: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly role: string;
  readonly location: AriaElementLocation;
}

export interface AriaRoleChangeImpactResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly observations: readonly AriaRoleChangeObservation[];
  readonly incomplete: readonly AriaRoleChangeIncompleteEntry[];
  readonly incompleteElements: number;
  readonly evidenceCeiling: 'static_tool';
}

const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

const validScopeToken = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  /^[A-Za-z0-9._:/-]+$/.test(value);

const validElementId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  /^[A-Za-z0-9._:-]+$/.test(value);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function identityKey(element: AriaRoleChangeElement): string {
  return JSON.stringify([element.document, element.treeScope, element.elementId]);
}

function locationRoleKey(location: AriaElementLocation, role: string): string {
  return JSON.stringify([location.path, location.line, location.column ?? 0, role]);
}

function toContractElement(
  element: AriaRoleChangeElement,
): AriaRoleStateContractInput['elements'][number] {
  return {
    role: element.role,
    location: element.location,
    observedAttributes: element.observedAttributes,
    attributesComplete: element.attributesComplete,
  };
}

function validateElements(elements: unknown): asserts elements is readonly AriaRoleChangeElement[] {
  if (!Array.isArray(elements) || elements.length > LIMIT) invalid();
  for (const element of elements as AriaRoleChangeElement[]) {
    if (
      !element ||
      !validPath(element.document) ||
      !validScopeToken(element.treeScope) ||
      !validElementId(element.elementId)
    )
      invalid();
  }
}

interface SnapshotIndex {
  readonly uniqueByIdentity: Map<string, AriaRoleChangeElement>;
  readonly duplicateIdentities: Set<string>;
  readonly diagnosticsByIdentity: Map<string, readonly AriaRoleStateDiagnostic[]>;
  readonly unknownRoleIdentities: Set<string>;
}

function evaluateSnapshot(
  side: 'base' | 'head',
  mapping: AriaRoleStateContractInput['mapping'],
  elements: readonly AriaRoleChangeElement[],
  incomplete: AriaRoleChangeIncompleteEntry[],
): { mappingVersion: string; index: SnapshotIndex } {
  const result = evaluateAriaRoleStateContracts({
    mapping,
    elements: elements.map(toContractElement),
  });

  const locationCounts = new Map<string, number>();
  const identityCounts = new Map<string, number>();
  for (const element of elements) {
    const locKey = locationRoleKey(element.location, element.role);
    locationCounts.set(locKey, (locationCounts.get(locKey) ?? 0) + 1);
    const idKey = identityKey(element);
    identityCounts.set(idKey, (identityCounts.get(idKey) ?? 0) + 1);
  }

  const diagnosticsByLocation = new Map<string, AriaRoleStateDiagnostic[]>();
  for (const diagnostic of result.diagnostics) {
    const locKey = locationRoleKey(diagnostic.location, diagnostic.role);
    const bucket = diagnosticsByLocation.get(locKey);
    if (bucket) bucket.push(diagnostic);
    else diagnosticsByLocation.set(locKey, [diagnostic]);
  }

  const uniqueByIdentity = new Map<string, AriaRoleChangeElement>();
  const duplicateIdentities = new Set<string>();
  const diagnosticsByIdentity = new Map<string, readonly AriaRoleStateDiagnostic[]>();
  const unknownRoleIdentities = new Set<string>();

  for (const element of elements) {
    const idKey = identityKey(element);
    const isDuplicate = (identityCounts.get(idKey) ?? 0) > 1;
    if (isDuplicate) {
      duplicateIdentities.add(idKey);
      incomplete.push({
        reason: 'duplicate_identity',
        side,
        document: element.document,
        treeScope: element.treeScope,
        elementId: element.elementId,
        role: element.role,
        location: element.location,
      });
      continue;
    }

    uniqueByIdentity.set(idKey, element);

    const locKey = locationRoleKey(element.location, element.role);
    const elementDiagnostics =
      (locationCounts.get(locKey) ?? 0) === 1
        ? (diagnosticsByLocation.get(locKey) ?? [])
        : evaluateAriaRoleStateContracts({ mapping, elements: [toContractElement(element)] })
            .diagnostics;

    diagnosticsByIdentity.set(idKey, elementDiagnostics);

    if (elementDiagnostics.some((diagnostic) => diagnostic.code === 'unknown_role')) {
      unknownRoleIdentities.add(idKey);
      incomplete.push({
        reason: 'unknown_role',
        side,
        document: element.document,
        treeScope: element.treeScope,
        elementId: element.elementId,
        role: element.role,
        location: element.location,
      });
    } else if (!element.attributesComplete) {
      incomplete.push({
        reason: 'incomplete_attributes',
        side,
        document: element.document,
        treeScope: element.treeScope,
        elementId: element.elementId,
        role: element.role,
        location: element.location,
      });
    }
  }

  return {
    mappingVersion: result.mappingVersion,
    index: {
      uniqueByIdentity,
      duplicateIdentities,
      diagnosticsByIdentity,
      unknownRoleIdentities,
    },
  };
}

function violationKey(kind: AriaRoleChangeViolationKind, attribute: string): string {
  return JSON.stringify([kind, attribute]);
}

function sortKey(parts: readonly (string | number)[]): string {
  return JSON.stringify(parts);
}

/**
 * Compare two caller-normalized element snapshots against a single versioned
 * ARIA role contract mapping and return newly introduced violations caused by
 * explicit role changes on retained elements.
 */
export function evaluateAriaRoleChangeImpact(
  input: AriaRoleChangeImpactInput,
): AriaRoleChangeImpactResult {
  if (!input || typeof input !== 'object') invalid();
  validateElements(input.base);
  validateElements(input.head);

  const incomplete: AriaRoleChangeIncompleteEntry[] = [];
  const baseEval = evaluateSnapshot('base', input.mapping, input.base, incomplete);
  const headEval = evaluateSnapshot('head', input.mapping, input.head, incomplete);

  const observations: AriaRoleChangeObservation[] = [];

  for (const [idKey, headElement] of headEval.index.uniqueByIdentity) {
    if (baseEval.index.duplicateIdentities.has(idKey)) continue;
    const baseElement = baseEval.index.uniqueByIdentity.get(idKey);
    if (!baseElement) continue;

    if (baseElement.role === headElement.role) continue;
    if (
      baseEval.index.unknownRoleIdentities.has(idKey) ||
      headEval.index.unknownRoleIdentities.has(idKey)
    )
      continue;

    if (!baseElement.attributesComplete) continue;

    const baseDiagnostics = baseEval.index.diagnosticsByIdentity.get(idKey) ?? [];
    const baseViolations = new Set<string>();
    for (const diagnostic of baseDiagnostics) {
      if (
        (diagnostic.code === 'missing_required_attribute' ||
          diagnostic.code === 'prohibited_attribute') &&
        diagnostic.attribute !== undefined
      ) {
        baseViolations.add(violationKey(diagnostic.code, diagnostic.attribute));
      }
    }

    const headDiagnostics = headEval.index.diagnosticsByIdentity.get(idKey) ?? [];
    for (const diagnostic of headDiagnostics) {
      if (
        (diagnostic.code !== 'missing_required_attribute' &&
          diagnostic.code !== 'prohibited_attribute') ||
        diagnostic.attribute === undefined
      )
        continue;

      if (baseViolations.has(violationKey(diagnostic.code, diagnostic.attribute))) continue;

      observations.push({
        code: 'introduced_aria_role_change_violation',
        violation: diagnostic.code,
        document: headElement.document,
        treeScope: headElement.treeScope,
        elementId: headElement.elementId,
        previousRole: baseElement.role,
        role: headElement.role,
        attribute: diagnostic.attribute,
        location: headElement.location,
        wcag: [...diagnostic.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }

  observations.sort((a, b) => {
    const left = sortKey([
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.document,
      a.treeScope,
      a.elementId,
      a.role,
      a.violation,
      a.attribute,
    ]);
    const right = sortKey([
      b.location.path,
      b.location.line,
      b.location.column ?? 0,
      b.document,
      b.treeScope,
      b.elementId,
      b.role,
      b.violation,
      b.attribute,
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });

  incomplete.sort((a, b) => {
    const left = sortKey([
      a.side,
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.document,
      a.treeScope,
      a.elementId,
      a.role,
      a.reason,
    ]);
    const right = sortKey([
      b.side,
      b.location.path,
      b.location.line,
      b.location.column ?? 0,
      b.document,
      b.treeScope,
      b.elementId,
      b.role,
      b.reason,
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });

  return {
    status: incomplete.length === 0 ? 'complete' : 'incomplete',
    mappingVersion: headEval.mappingVersion,
    observations,
    incomplete,
    incompleteElements: incomplete.length,
    evidenceCeiling: 'static_tool',
  };
}
