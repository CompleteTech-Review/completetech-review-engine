import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaObservation,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Bounded AccessFirst static comparison for retained aria-describedby target text loss. */
export const ARIA_DESCRIPTION_TEXT_LOSS_VERSION = '1.0.0';
export const ARIA_DESCRIPTION_TEXT_LOSS_RULE = 'aria/describedby-text-loss';
export const ARIA_DESCRIPTION_MAX_DOCUMENTS = 200;
export const ARIA_DESCRIPTION_MAX_ELEMENTS = 1_000;
export const ARIA_DESCRIPTION_MAX_TARGETS = 2_000;
export const ARIA_DESCRIPTION_MAX_REFERENCES_PER_ELEMENT = 64;
export const ARIA_DESCRIPTION_MAX_FALLBACKS_PER_ELEMENT = 16;
export const ARIA_DESCRIPTION_MAX_TEXT_LENGTH = 16_384;
export const ARIA_DESCRIPTION_MAX_TOTAL_TEXT_CHARS = 1_000_000;

const VALID_SOURCES = [
  'aria-describedby',
  'aria-description',
  'title',
  'native-description',
] as const;

const VALID_FALLBACK_SOURCES = ['aria-description', 'title', 'native-description'] as const;

export type AriaDescriptionSourceKind = (typeof VALID_SOURCES)[number];
export type AriaDescriptionFallbackSourceKind = (typeof VALID_FALLBACK_SOURCES)[number];

export const DEFAULT_ARIA_DESCRIPTION_SOURCE_PRECEDENCE: readonly AriaDescriptionSourceKind[] = [
  'aria-describedby',
  'aria-description',
  'title',
];

export type AriaDescriptionReferenceAttribute =
  | {
      readonly resolution: 'resolved';
      readonly targetIds: readonly string[];
    }
  | {
      readonly resolution: 'incomplete';
    };

export type AriaDescriptionFallbackContribution =
  | {
      readonly source: AriaDescriptionFallbackSourceKind;
      readonly resolution: 'resolved';
      /** Caller-supplied resolved text; normalized for emptiness and never copied to outputs. */
      readonly text: string;
    }
  | {
      readonly source: AriaDescriptionFallbackSourceKind;
      readonly resolution: 'incomplete';
    };

export interface AriaDescriptionElement {
  /** Caller-supplied stable identity paired within the same document across revisions. */
  readonly elementId: string;
  readonly treeScope: string;
  readonly location: AriaLocation;
  readonly ariaDescribedby?: AriaDescriptionReferenceAttribute;
  readonly fallbackSources?: readonly AriaDescriptionFallbackContribution[];
}

export type AriaDescriptionTarget =
  | {
      readonly id: string;
      readonly treeScope: string;
      readonly location: AriaLocation;
      /** Static visibility hint; hidden targets only contribute when supplied as effective. */
      readonly hidden?: boolean;
      /** Caller assertion that hidden referenced text contributes as an effective description. */
      readonly effectiveWhenHidden?: boolean;
      readonly resolution: 'resolved';
      /** Caller-supplied resolved text; normalized for emptiness and never copied to outputs. */
      readonly text: string;
    }
  | {
      readonly id: string;
      readonly treeScope: string;
      readonly location: AriaLocation;
      readonly hidden?: boolean;
      readonly effectiveWhenHidden?: boolean;
      readonly resolution: 'incomplete';
    };

export interface AriaDescriptionDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly elements: readonly AriaDescriptionElement[];
  readonly targets: readonly AriaDescriptionTarget[];
}

export interface AriaDescriptionSnapshot {
  readonly documents: readonly AriaDescriptionDocument[];
}

export interface AriaDescriptionTextLossInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: {
    readonly version: string;
    readonly rules: readonly AriaRuleMapping[];
  };
  /** Explicit precedence order for effective description resolution; must include aria-describedby. */
  readonly sourcePrecedence?: readonly AriaDescriptionSourceKind[];
  readonly before: AriaDescriptionSnapshot;
  readonly after: AriaDescriptionSnapshot;
}

export interface AriaDescriptionContributingTarget {
  readonly id: string;
  readonly beforeLocation: AriaLocation;
  readonly afterLocation: AriaLocation;
}

export interface AriaDescriptionTextLossFinding {
  readonly rule: typeof ARIA_DESCRIPTION_TEXT_LOSS_RULE;
  readonly status: 'description_text_lost';
  readonly documentId: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly beforeLocation: AriaLocation;
  readonly afterLocation: AriaLocation;
  readonly beforeSource: 'aria-describedby';
  readonly referenceIds: readonly string[];
  readonly contributingTargets: readonly AriaDescriptionContributingTarget[];
  readonly mapping: AriaRuleDiagnostic['mapping'];
  readonly findingType?: AriaRuleDiagnostic['findingType'];
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export type AriaDescriptionTextLossUnknownReason =
  | 'incomplete_document'
  | 'dynamic_document'
  | 'scope_changed'
  | 'duplicate_target_id'
  | 'unresolved_target_reference'
  | 'incomplete_source_resolution';

export interface AriaDescriptionTextLossUnknown {
  readonly reason: AriaDescriptionTextLossUnknownReason;
  readonly documentId: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly beforeLocation: AriaLocation;
  readonly afterLocation?: AriaLocation;
}

export interface AriaDescriptionTextLossReport {
  readonly validatorVersion: typeof ARIA_DESCRIPTION_TEXT_LOSS_VERSION;
  readonly rule: typeof ARIA_DESCRIPTION_TEXT_LOSS_RULE;
  readonly mappingVersion: string;
  readonly sourcePrecedence: readonly AriaDescriptionSourceKind[];
  readonly findings: readonly AriaDescriptionTextLossFinding[];
  readonly diagnostics: readonly AriaRuleDiagnostic[];
  readonly unknowns: readonly AriaDescriptionTextLossUnknown[];
  readonly cleanRetained: number;
  readonly removedElements: number;
  readonly addedElements: number;
  readonly evidenceLevel: 'static_tool';
  readonly evidenceClaims: {
    readonly conformance: false;
    readonly browserExecuted: false;
    readonly liveExecution: false;
    readonly accessibleNameComputed: false;
  };
}

type ContributionState = 'nonempty' | 'empty' | 'incomplete';

interface IndexedTarget {
  readonly id: string;
  readonly treeScope: string;
  readonly location: AriaLocation;
  readonly state: ContributionState;
}

interface IndexedElement {
  readonly documentId: string;
  readonly elementId: string;
  readonly treeScope: string;
  readonly location: AriaLocation;
  readonly ariaDescribedby?:
    | { readonly resolution: 'resolved'; readonly targetIds: readonly string[] }
    | { readonly resolution: 'incomplete' };
  readonly fallbacks: ReadonlyMap<AriaDescriptionFallbackSourceKind, ContributionState>;
}

interface IndexedDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly elements: ReadonlyMap<string, IndexedElement>;
  readonly targetsByScopeAndId: ReadonlyMap<string, readonly IndexedTarget[]>;
}

interface EffectiveDescriptionResult {
  readonly status: 'nonempty' | 'empty' | 'unknown';
  readonly winningSource?: AriaDescriptionSourceKind;
  readonly reason?: AriaDescriptionTextLossUnknownReason;
  readonly describedbyTargetIds: readonly string[];
  readonly resolvedDescribedbyTargets: ReadonlyMap<string, IndexedTarget>;
  readonly nonemptyDescribedbyTargets: ReadonlyMap<string, IndexedTarget>;
}

interface CandidateFinding {
  readonly documentId: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly beforeLocation: AriaLocation;
  readonly afterLocation: AriaLocation;
  readonly referenceIds: readonly string[];
  readonly contributingTargets: readonly AriaDescriptionContributingTarget[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isValidLabel(value: unknown, maxLength = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !hasControlCharacter(value)
  );
}

function isValidIdToken(value: unknown): value is string {
  return isValidLabel(value, 512) && !/[\t\n\f\r ]/.test(value);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeLocation(value: unknown): AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const candidate = value as AriaLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !isPositiveSafeInt(candidate.line) ||
    (candidate.column !== undefined && !isPositiveSafeInt(candidate.column)) ||
    (candidate.endLine !== undefined &&
      (!isPositiveSafeInt(candidate.endLine) || candidate.endLine < candidate.line)) ||
    (candidate.endColumn !== undefined &&
      (!isPositiveSafeInt(candidate.endColumn) ||
        candidate.endLine === undefined ||
        (candidate.endLine === candidate.line &&
          candidate.column !== undefined &&
          candidate.endColumn < candidate.column)))
  )
    invalid();

  let path: string;
  try {
    path = repositoryRelativePath(candidate.path, 'invalid_input');
  } catch {
    invalid();
  }

  return {
    path,
    line: candidate.line,
    ...(candidate.column === undefined ? {} : { column: candidate.column }),
    ...(candidate.endLine === undefined ? {} : { endLine: candidate.endLine }),
    ...(candidate.endColumn === undefined ? {} : { endColumn: candidate.endColumn }),
  };
}

function classifyNormalizedText(text: string): 'nonempty' | 'empty' {
  return text.replace(/\s+/gu, ' ').trim().length > 0 ? 'nonempty' : 'empty';
}

function scopeIdKey(treeScope: string, id: string): string {
  return JSON.stringify([treeScope, id]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeSourcePrecedence(
  value: readonly AriaDescriptionSourceKind[] | undefined,
): readonly AriaDescriptionSourceKind[] {
  if (value === undefined) return [...DEFAULT_ARIA_DESCRIPTION_SOURCE_PRECEDENCE];
  if (!Array.isArray(value) || value.length === 0 || value.length > VALID_SOURCES.length) invalid();

  const seen = new Set<AriaDescriptionSourceKind>();
  const normalized: AriaDescriptionSourceKind[] = [];
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) invalid();
    const entry = value[index];
    if (!entry || !VALID_SOURCES.includes(entry) || seen.has(entry)) invalid();
    seen.add(entry);
    normalized.push(entry);
  }
  if (!seen.has('aria-describedby')) invalid();
  return normalized;
}

function indexSnapshot(snapshot: AriaDescriptionSnapshot): ReadonlyMap<string, IndexedDocument> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.documents) ||
    snapshot.documents.length > ARIA_DESCRIPTION_MAX_DOCUMENTS
  )
    invalid();

  const documents = new Map<string, IndexedDocument>();
  let totalElements = 0;
  let totalTargets = 0;
  let totalTextChars = 0;

  for (let docIndex = 0; docIndex < snapshot.documents.length; docIndex++) {
    if (!Object.hasOwn(snapshot.documents, docIndex)) invalid();
    const doc = snapshot.documents[docIndex];
    if (
      !doc ||
      typeof doc !== 'object' ||
      Array.isArray(doc) ||
      !isValidLabel(doc.id) ||
      typeof doc.complete !== 'boolean' ||
      typeof doc.dynamicContent !== 'boolean' ||
      !Array.isArray(doc.elements) ||
      !Array.isArray(doc.targets) ||
      documents.has(doc.id)
    )
      invalid();

    totalElements += doc.elements.length;
    totalTargets += doc.targets.length;
    if (
      totalElements > ARIA_DESCRIPTION_MAX_ELEMENTS ||
      totalTargets > ARIA_DESCRIPTION_MAX_TARGETS
    )
      invalid();

    const targetsByScopeAndId = new Map<string, IndexedTarget[]>();
    for (let targetIndex = 0; targetIndex < doc.targets.length; targetIndex++) {
      if (!Object.hasOwn(doc.targets, targetIndex)) invalid();
      const target = doc.targets[targetIndex] as AriaDescriptionTarget & { text?: unknown };
      if (
        !target ||
        typeof target !== 'object' ||
        Array.isArray(target) ||
        !isValidIdToken(target.id) ||
        !isValidLabel(target.treeScope) ||
        (target.hidden !== undefined && typeof target.hidden !== 'boolean') ||
        (target.effectiveWhenHidden !== undefined &&
          typeof target.effectiveWhenHidden !== 'boolean') ||
        (target.resolution !== 'resolved' && target.resolution !== 'incomplete')
      )
        invalid();

      const location = normalizeLocation(target.location);
      let state: ContributionState;
      if (target.resolution === 'incomplete') {
        if (target.text !== undefined) invalid();
        state = 'incomplete';
      } else {
        if (
          typeof target.text !== 'string' ||
          target.text.length > ARIA_DESCRIPTION_MAX_TEXT_LENGTH
        )
          invalid();
        totalTextChars += target.text.length;
        if (totalTextChars > ARIA_DESCRIPTION_MAX_TOTAL_TEXT_CHARS) invalid();
        state =
          target.hidden === true && target.effectiveWhenHidden !== true
            ? 'incomplete'
            : classifyNormalizedText(target.text);
      }

      const key = scopeIdKey(target.treeScope, target.id);
      const list = targetsByScopeAndId.get(key) ?? [];
      list.push({ id: target.id, treeScope: target.treeScope, location, state });
      targetsByScopeAndId.set(key, list);
    }

    const elements = new Map<string, IndexedElement>();
    for (let elemIndex = 0; elemIndex < doc.elements.length; elemIndex++) {
      if (!Object.hasOwn(doc.elements, elemIndex)) invalid();
      const element = doc.elements[elemIndex];
      if (
        !element ||
        typeof element !== 'object' ||
        Array.isArray(element) ||
        !isValidLabel(element.elementId) ||
        !isValidLabel(element.treeScope) ||
        elements.has(element.elementId)
      )
        invalid();

      const location = normalizeLocation(element.location);

      let ariaDescribedby: IndexedElement['ariaDescribedby'];
      if (element.ariaDescribedby !== undefined) {
        const attr = element.ariaDescribedby as AriaDescriptionReferenceAttribute & {
          targetIds?: unknown;
        };
        if (!attr || typeof attr !== 'object' || Array.isArray(attr)) invalid();
        if (attr.resolution === 'incomplete') {
          if (attr.targetIds !== undefined) invalid();
          ariaDescribedby = { resolution: 'incomplete' };
        } else if (attr.resolution === 'resolved') {
          if (
            !Array.isArray(attr.targetIds) ||
            attr.targetIds.length > ARIA_DESCRIPTION_MAX_REFERENCES_PER_ELEMENT
          )
            invalid();
          const uniqueIds: string[] = [];
          const seenIds = new Set<string>();
          for (let refIndex = 0; refIndex < attr.targetIds.length; refIndex++) {
            if (!Object.hasOwn(attr.targetIds, refIndex)) invalid();
            const token = attr.targetIds[refIndex];
            if (!isValidIdToken(token)) invalid();
            if (!seenIds.has(token)) {
              seenIds.add(token);
              uniqueIds.push(token);
            }
          }
          ariaDescribedby = { resolution: 'resolved', targetIds: uniqueIds };
        } else {
          invalid();
        }
      }

      const fallbacks = new Map<AriaDescriptionFallbackSourceKind, ContributionState>();
      if (element.fallbackSources !== undefined) {
        if (
          !Array.isArray(element.fallbackSources) ||
          element.fallbackSources.length > ARIA_DESCRIPTION_MAX_FALLBACKS_PER_ELEMENT
        )
          invalid();
        for (let fbIndex = 0; fbIndex < element.fallbackSources.length; fbIndex++) {
          if (!Object.hasOwn(element.fallbackSources, fbIndex)) invalid();
          const fb = element.fallbackSources[fbIndex] as AriaDescriptionFallbackContribution & {
            text?: unknown;
          };
          if (
            !fb ||
            typeof fb !== 'object' ||
            Array.isArray(fb) ||
            !VALID_FALLBACK_SOURCES.includes(fb.source) ||
            fallbacks.has(fb.source) ||
            (fb.resolution !== 'resolved' && fb.resolution !== 'incomplete')
          )
            invalid();

          if (fb.resolution === 'incomplete') {
            if (fb.text !== undefined) invalid();
            fallbacks.set(fb.source, 'incomplete');
          } else {
            if (typeof fb.text !== 'string' || fb.text.length > ARIA_DESCRIPTION_MAX_TEXT_LENGTH)
              invalid();
            totalTextChars += fb.text.length;
            if (totalTextChars > ARIA_DESCRIPTION_MAX_TOTAL_TEXT_CHARS) invalid();
            fallbacks.set(fb.source, classifyNormalizedText(fb.text));
          }
        }
      }

      elements.set(element.elementId, {
        documentId: doc.id,
        elementId: element.elementId,
        treeScope: element.treeScope,
        location,
        ...(ariaDescribedby === undefined ? {} : { ariaDescribedby }),
        fallbacks,
      });
    }

    documents.set(doc.id, {
      id: doc.id,
      complete: doc.complete,
      dynamicContent: doc.dynamicContent,
      elements,
      targetsByScopeAndId,
    });
  }

  return documents;
}

function evaluateDescribedbySource(
  doc: IndexedDocument,
  element: IndexedElement,
):
  | {
      readonly status: 'nonempty' | 'empty';
      readonly targetIds: readonly string[];
      readonly resolvedTargets: ReadonlyMap<string, IndexedTarget>;
      readonly nonemptyTargets: ReadonlyMap<string, IndexedTarget>;
    }
  | {
      readonly status: 'unknown';
      readonly reason: AriaDescriptionTextLossUnknownReason;
    } {
  const attr = element.ariaDescribedby;
  if (attr === undefined) {
    return {
      status: 'empty',
      targetIds: [],
      resolvedTargets: new Map(),
      nonemptyTargets: new Map(),
    };
  }
  if (attr.resolution === 'incomplete') {
    return { status: 'unknown', reason: 'incomplete_source_resolution' };
  }
  if (attr.targetIds.length === 0) {
    return {
      status: 'empty',
      targetIds: [],
      resolvedTargets: new Map(),
      nonemptyTargets: new Map(),
    };
  }

  const resolvedTargets = new Map<string, IndexedTarget>();
  const nonemptyTargets = new Map<string, IndexedTarget>();
  let hasMissing = false;
  let hasIncomplete = false;

  for (const targetId of attr.targetIds) {
    const matches = doc.targetsByScopeAndId.get(scopeIdKey(element.treeScope, targetId));
    if (!matches || matches.length === 0) {
      hasMissing = true;
      continue;
    }
    if (matches.length > 1) {
      return { status: 'unknown', reason: 'duplicate_target_id' };
    }
    const target = matches[0]!;
    if (target.state === 'incomplete') {
      hasIncomplete = true;
      continue;
    }
    resolvedTargets.set(targetId, target);
    if (target.state === 'nonempty') nonemptyTargets.set(targetId, target);
  }

  if (hasMissing) return { status: 'unknown', reason: 'unresolved_target_reference' };
  if (hasIncomplete) return { status: 'unknown', reason: 'incomplete_source_resolution' };

  return {
    status: nonemptyTargets.size > 0 ? 'nonempty' : 'empty',
    targetIds: attr.targetIds,
    resolvedTargets,
    nonemptyTargets,
  };
}

function evaluateEffectiveDescription(
  doc: IndexedDocument,
  element: IndexedElement,
  sourcePrecedence: readonly AriaDescriptionSourceKind[],
): EffectiveDescriptionResult {
  let describedbyTargetIds: readonly string[] = [];
  let resolvedDescribedbyTargets: ReadonlyMap<string, IndexedTarget> = new Map();
  let nonemptyDescribedbyTargets: ReadonlyMap<string, IndexedTarget> = new Map();

  for (const source of sourcePrecedence) {
    if (source === 'aria-describedby') {
      const evaluated = evaluateDescribedbySource(doc, element);
      if (evaluated.status === 'unknown') {
        return {
          status: 'unknown',
          reason: evaluated.reason,
          describedbyTargetIds,
          resolvedDescribedbyTargets,
          nonemptyDescribedbyTargets,
        };
      }
      describedbyTargetIds = evaluated.targetIds;
      resolvedDescribedbyTargets = evaluated.resolvedTargets;
      nonemptyDescribedbyTargets = evaluated.nonemptyTargets;
      if (evaluated.status === 'nonempty') {
        return {
          status: 'nonempty',
          winningSource: 'aria-describedby',
          describedbyTargetIds,
          resolvedDescribedbyTargets,
          nonemptyDescribedbyTargets,
        };
      }
      continue;
    }

    const fallbackState = element.fallbacks.get(source);
    if (fallbackState === undefined || fallbackState === 'empty') continue;
    if (fallbackState === 'incomplete') {
      return {
        status: 'unknown',
        reason: 'incomplete_source_resolution',
        describedbyTargetIds,
        resolvedDescribedbyTargets,
        nonemptyDescribedbyTargets,
      };
    }
    return {
      status: 'nonempty',
      winningSource: source,
      describedbyTargetIds,
      resolvedDescribedbyTargets,
      nonemptyDescribedbyTargets,
    };
  }

  return {
    status: 'empty',
    describedbyTargetIds,
    resolvedDescribedbyTargets,
    nonemptyDescribedbyTargets,
  };
}

/**
 * Compares stable elements within the same document across two bounded, caller-normalized
 * static snapshots to detect when a retained aria-describedby target's normalized text
 * becomes empty and leaves the element with an empty effective description.
 *
 * Uses caller-supplied resolved text contributions and explicit source precedence, never
 * copies description strings into outputs, never computes accessible names, and executes
 * no browser, DOM, or external accessibility tool.
 */
export function compareAriaDescriptionTextLoss(
  input: AriaDescriptionTextLossInput,
): AriaDescriptionTextLossReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();

  const baselineMapping = mapAriaRuleEvidence(input.provenance, input.mappings, []);
  const sourcePrecedence = normalizeSourcePrecedence(input.sourcePrecedence);
  const beforeDocs = indexSnapshot(input.before);
  const afterDocs = indexSnapshot(input.after);

  const candidates: CandidateFinding[] = [];
  const unknowns: AriaDescriptionTextLossUnknown[] = [];
  let cleanRetained = 0;
  let removedElements = 0;
  let addedElements = 0;

  for (const beforeDoc of beforeDocs.values()) {
    const afterDoc = afterDocs.get(beforeDoc.id);
    for (const beforeElement of beforeDoc.elements.values()) {
      const afterElement = afterDoc?.elements.get(beforeElement.elementId);

      if (!afterDoc) {
        if (beforeElement.ariaDescribedby !== undefined) {
          unknowns.push({
            reason: 'incomplete_document',
            documentId: beforeDoc.id,
            treeScope: beforeElement.treeScope,
            elementId: beforeElement.elementId,
            beforeLocation: beforeElement.location,
          });
        }
        continue;
      }

      if (!afterElement) {
        if (beforeElement.ariaDescribedby !== undefined) {
          if (!afterDoc.complete) {
            unknowns.push({
              reason: 'incomplete_document',
              documentId: beforeDoc.id,
              treeScope: beforeElement.treeScope,
              elementId: beforeElement.elementId,
              beforeLocation: beforeElement.location,
            });
            continue;
          }
          if (afterDoc.dynamicContent) {
            unknowns.push({
              reason: 'dynamic_document',
              documentId: beforeDoc.id,
              treeScope: beforeElement.treeScope,
              elementId: beforeElement.elementId,
              beforeLocation: beforeElement.location,
            });
            continue;
          }
        }
        removedElements++;
        continue;
      }

      if (
        beforeElement.ariaDescribedby === undefined &&
        afterElement.ariaDescribedby === undefined
      ) {
        cleanRetained++;
        continue;
      }

      if (beforeElement.treeScope !== afterElement.treeScope) {
        unknowns.push({
          reason: 'scope_changed',
          documentId: beforeDoc.id,
          treeScope: beforeElement.treeScope,
          elementId: beforeElement.elementId,
          beforeLocation: beforeElement.location,
          afterLocation: afterElement.location,
        });
        continue;
      }

      if (!beforeDoc.complete || !afterDoc.complete) {
        unknowns.push({
          reason: 'incomplete_document',
          documentId: beforeDoc.id,
          treeScope: beforeElement.treeScope,
          elementId: beforeElement.elementId,
          beforeLocation: beforeElement.location,
          afterLocation: afterElement.location,
        });
        continue;
      }

      if (beforeDoc.dynamicContent || afterDoc.dynamicContent) {
        unknowns.push({
          reason: 'dynamic_document',
          documentId: beforeDoc.id,
          treeScope: beforeElement.treeScope,
          elementId: beforeElement.elementId,
          beforeLocation: beforeElement.location,
          afterLocation: afterElement.location,
        });
        continue;
      }

      const beforeEffective = evaluateEffectiveDescription(
        beforeDoc,
        beforeElement,
        sourcePrecedence,
      );
      if (beforeEffective.status === 'unknown') {
        unknowns.push({
          reason: beforeEffective.reason!,
          documentId: beforeDoc.id,
          treeScope: beforeElement.treeScope,
          elementId: beforeElement.elementId,
          beforeLocation: beforeElement.location,
          afterLocation: afterElement.location,
        });
        continue;
      }

      const afterEffective = evaluateEffectiveDescription(afterDoc, afterElement, sourcePrecedence);
      if (afterEffective.status === 'unknown') {
        unknowns.push({
          reason: afterEffective.reason!,
          documentId: beforeDoc.id,
          treeScope: beforeElement.treeScope,
          elementId: beforeElement.elementId,
          beforeLocation: beforeElement.location,
          afterLocation: afterElement.location,
        });
        continue;
      }

      if (
        beforeEffective.status === 'nonempty' &&
        beforeEffective.winningSource === 'aria-describedby' &&
        afterEffective.status === 'empty'
      ) {
        const contributingTargets: AriaDescriptionContributingTarget[] = [];
        for (const targetId of afterEffective.describedbyTargetIds) {
          const beforeTarget = beforeEffective.nonemptyDescribedbyTargets.get(targetId);
          const afterTarget = afterEffective.resolvedDescribedbyTargets.get(targetId);
          if (beforeTarget && afterTarget) {
            contributingTargets.push({
              id: targetId,
              beforeLocation: beforeTarget.location,
              afterLocation: afterTarget.location,
            });
          }
        }

        if (contributingTargets.length > 0) {
          candidates.push({
            documentId: beforeDoc.id,
            treeScope: beforeElement.treeScope,
            elementId: beforeElement.elementId,
            beforeLocation: beforeElement.location,
            afterLocation: afterElement.location,
            referenceIds: [...afterEffective.describedbyTargetIds],
            contributingTargets,
          });
          continue;
        }
      }

      cleanRetained++;
    }
  }

  for (const afterDoc of afterDocs.values()) {
    const beforeDoc = beforeDocs.get(afterDoc.id);
    for (const afterElement of afterDoc.elements.values()) {
      if (!beforeDoc || !beforeDoc.elements.has(afterElement.elementId)) {
        addedElements++;
      }
    }
  }

  candidates.sort((left, right) => {
    const a = JSON.stringify([
      left.documentId,
      left.treeScope,
      left.elementId,
      left.afterLocation.path,
      left.afterLocation.line,
      left.afterLocation.column ?? 0,
    ]);
    const b = JSON.stringify([
      right.documentId,
      right.treeScope,
      right.elementId,
      right.afterLocation.path,
      right.afterLocation.line,
      right.afterLocation.column ?? 0,
    ]);
    return compareText(a, b);
  });

  unknowns.sort((left, right) => {
    const a = JSON.stringify([
      left.documentId,
      left.treeScope,
      left.elementId,
      left.reason,
      left.beforeLocation.path,
      left.beforeLocation.line,
      left.beforeLocation.column ?? 0,
    ]);
    const b = JSON.stringify([
      right.documentId,
      right.treeScope,
      right.elementId,
      right.reason,
      right.beforeLocation.path,
      right.beforeLocation.line,
      right.beforeLocation.column ?? 0,
    ]);
    return compareText(a, b);
  });

  const observations: AriaObservation[] = candidates.map((candidate) => ({
    rule: ARIA_DESCRIPTION_TEXT_LOSS_RULE,
    location: candidate.afterLocation,
  }));
  const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, observations);

  const findings: AriaDescriptionTextLossFinding[] = candidates.map((candidate, index) => {
    const diagnostic = mapped.diagnostics[index]!;
    return {
      rule: ARIA_DESCRIPTION_TEXT_LOSS_RULE,
      status: 'description_text_lost',
      documentId: candidate.documentId,
      treeScope: candidate.treeScope,
      elementId: candidate.elementId,
      beforeLocation: candidate.beforeLocation,
      afterLocation: candidate.afterLocation,
      beforeSource: 'aria-describedby',
      referenceIds: candidate.referenceIds,
      contributingTargets: candidate.contributingTargets,
      mapping: diagnostic.mapping,
      ...(diagnostic.findingType === undefined ? {} : { findingType: diagnostic.findingType }),
      wcag: diagnostic.wcag,
      evidenceLevel: diagnostic.evidenceLevel,
      evidence: diagnostic.evidence,
    };
  });

  return {
    validatorVersion: ARIA_DESCRIPTION_TEXT_LOSS_VERSION,
    rule: ARIA_DESCRIPTION_TEXT_LOSS_RULE,
    mappingVersion: baselineMapping.mappingVersion,
    sourcePrecedence,
    findings,
    diagnostics: mapped.diagnostics,
    unknowns,
    cleanRetained,
    removedElements,
    addedElements,
    evidenceLevel: 'static_tool',
    evidenceClaims: {
      conformance: false,
      browserExecuted: false,
      liveExecution: false,
      accessibleNameComputed: false,
    },
  };
}
