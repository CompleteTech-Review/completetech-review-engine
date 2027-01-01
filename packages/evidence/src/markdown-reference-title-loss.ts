import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
} from './markdown-reference-resolution.js';

/** Detects loss of explicit link titles shared through caller-normalized Markdown reference definitions. */
export const MARKDOWN_REFERENCE_TITLE_LOSS_VERSION = '1.0.0';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownReferenceTitleLossUse {
  readonly occurrenceId: string;
  readonly documentPath: string;
  readonly line: number;
  /** Reference label already normalized by the caller's Markdown renderer. */
  readonly label: string;
  /** Visible link text normalized by the caller, when supplied. */
  readonly visibleLabel?: string;
}

export interface MarkdownReferenceTitleLossDefinition extends MarkdownReferenceDefinition {
  /** Destination already normalized by the caller's Markdown extractor. */
  readonly destination: string;
  /** Explicit link title already decoded by the caller's Markdown extractor, if present. */
  readonly title?: string;
}

export interface MarkdownReferenceTitleLossSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceTitleLossUse[];
  readonly definitions: readonly MarkdownReferenceTitleLossDefinition[];
}

export type MarkdownReferenceTitleLossUnresolvedReason =
  'ambiguous-definition' | 'missing-definition' | 'incomplete-inventory';

export interface MarkdownReferenceTitleLossLocation {
  readonly documentPath: string;
  readonly line: number;
}

export interface MarkdownReferenceTitleLossAffectedUse {
  readonly occurrenceId: string;
  readonly before: MarkdownReferenceTitleLossLocation;
  readonly after: MarkdownReferenceTitleLossLocation;
}

export interface MarkdownReferenceTitleLossFinding {
  readonly definition: {
    readonly documentPath: string;
    readonly label: string;
    readonly beforeLine: number;
    readonly afterLine: number;
    readonly destination: string;
  };
  readonly beforeTitle: string;
  readonly afterTitle: null;
  readonly uses: readonly MarkdownReferenceTitleLossAffectedUse[];
  readonly evidenceLevel: 'static_tool';
}

export interface MarkdownReferenceTitleLossUnresolved {
  readonly occurrenceId: string;
  readonly reason: MarkdownReferenceTitleLossUnresolvedReason;
  readonly side: 'before' | 'after' | 'both';
  readonly beforeReason?: MarkdownReferenceTitleLossUnresolvedReason;
  readonly afterReason?: MarkdownReferenceTitleLossUnresolvedReason;
  readonly evidenceLevel: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isText(value: unknown, allowEmpty = false): value is string {
  return (
    typeof value === 'string' &&
    (allowEmpty || value.length > 0) &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function isPath(value: unknown): value is string {
  return (
    isText(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT && isText(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function definitionKey(documentPath: string, label: string): string {
  return JSON.stringify([documentPath, label]);
}

function nonBlankTitle(value: string | undefined): string | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  return value;
}

interface UseAssessment {
  readonly use: MarkdownReferenceTitleLossUse;
  readonly definition: MarkdownReferenceTitleLossDefinition | undefined;
  readonly referenceReason: 'ambiguous-definition' | 'missing-definition' | undefined;
}

function assess(snapshot: MarkdownReferenceTitleLossSnapshot): Map<string, UseAssessment> {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.uses) ||
    !Array.isArray(snapshot.definitions) ||
    snapshot.uses.length > LIMIT ||
    snapshot.definitions.length > LIMIT
  )
    return invalid();

  const occurrenceIds = new Set<string>();
  for (const use of snapshot.uses) {
    if (
      !use ||
      !isId(use.occurrenceId) ||
      occurrenceIds.has(use.occurrenceId) ||
      !isPath(use.documentPath) ||
      !Number.isSafeInteger(use.line) ||
      use.line < 1 ||
      !isText(use.label) ||
      (use.visibleLabel !== undefined && !isText(use.visibleLabel, true))
    )
      return invalid();
    occurrenceIds.add(use.occurrenceId);
  }

  for (const definition of snapshot.definitions) {
    if (
      !definition ||
      !isPath(definition.documentPath) ||
      !Number.isSafeInteger(definition.line) ||
      definition.line < 1 ||
      !isText(definition.label) ||
      !isText(definition.destination, true) ||
      (definition.title !== undefined && !isText(definition.title, true))
    )
      return invalid();
  }

  const definitions = new Map<string, MarkdownReferenceTitleLossDefinition[]>();
  for (const definition of snapshot.definitions) {
    const key = definitionKey(definition.documentPath, definition.label);
    definitions.set(key, [...(definitions.get(key) ?? []), definition]);
  }

  const reference = resolveMarkdownReferences({
    complete: snapshot.complete,
    uses: snapshot.uses,
    definitions: snapshot.definitions,
  });
  const unresolvedReferenceCount = snapshot.uses.filter(
    (use) => (definitions.get(definitionKey(use.documentPath, use.label))?.length ?? 0) !== 1,
  ).length;
  if (reference.diagnostics.length !== unresolvedReferenceCount) return invalid();

  const assessments = new Map<string, UseAssessment>();
  for (const use of snapshot.uses) {
    const matching = definitions.get(definitionKey(use.documentPath, use.label)) ?? [];
    const referenceReason =
      matching.length > 1
        ? 'ambiguous-definition'
        : matching.length === 0 && snapshot.complete
          ? 'missing-definition'
          : undefined;
    const definition = matching.length === 1 ? matching[0] : undefined;
    assessments.set(use.occurrenceId, {
      use,
      definition,
      referenceReason,
    });
  }
  return assessments;
}

/**
 * Reports retained caller-matched uses whose destination and visible label stay the same
 * while a previously nonblank resolved reference title disappears.
 */
export function compareMarkdownReferenceTitleLoss(input: {
  readonly before: MarkdownReferenceTitleLossSnapshot;
  readonly after: MarkdownReferenceTitleLossSnapshot;
}): {
  readonly helperVersion: typeof MARKDOWN_REFERENCE_TITLE_LOSS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly titleLosses: readonly MarkdownReferenceTitleLossFinding[];
  readonly unresolved: readonly MarkdownReferenceTitleLossUnresolved[];
} {
  if (!input || !input.before || !input.after) return invalid();
  const before = assess(input.before);
  const after = assess(input.after);
  const ids = [...before.keys()].filter((id) => after.has(id)).sort(compareText);

  const groups = new Map<
    string,
    {
      beforeDefinition: MarkdownReferenceTitleLossDefinition;
      afterDefinition: MarkdownReferenceTitleLossDefinition;
      beforeTitle: string;
      uses: MarkdownReferenceTitleLossAffectedUse[];
    }
  >();
  const unresolved: MarkdownReferenceTitleLossUnresolved[] = [];

  for (const occurrenceId of ids) {
    const prior = before.get(occurrenceId)!;
    const current = after.get(occurrenceId)!;
    if (
      prior.use.documentPath !== current.use.documentPath ||
      prior.use.label !== current.use.label ||
      prior.use.visibleLabel !== current.use.visibleLabel
    )
      continue;

    const sideReason = (
      assessment: UseAssessment,
      complete: boolean,
    ): MarkdownReferenceTitleLossUnresolvedReason | undefined => {
      if (assessment.referenceReason) return assessment.referenceReason;
      if (!complete) return 'incomplete-inventory';
      return undefined;
    };
    const beforeReason = sideReason(prior, input.before.complete);
    const afterReason = sideReason(current, input.after.complete);
    if (beforeReason || afterReason) {
      const reason = beforeReason ?? afterReason!;
      unresolved.push({
        occurrenceId,
        reason,
        side: beforeReason && afterReason ? 'both' : beforeReason ? 'before' : 'after',
        ...(beforeReason ? { beforeReason } : {}),
        ...(afterReason ? { afterReason } : {}),
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (!prior.definition || !current.definition) continue;
    if (prior.definition.destination !== current.definition.destination) continue;

    const beforeTitle = nonBlankTitle(prior.definition.title);
    const afterTitle = nonBlankTitle(current.definition.title);
    if (beforeTitle === undefined || afterTitle !== undefined) continue;

    const key = definitionKey(current.use.documentPath, current.use.label);
    let group = groups.get(key);
    if (!group) {
      group = {
        beforeDefinition: prior.definition,
        afterDefinition: current.definition,
        beforeTitle,
        uses: [],
      };
      groups.set(key, group);
    }
    group.uses.push({
      occurrenceId,
      before: { documentPath: prior.use.documentPath, line: prior.use.line },
      after: { documentPath: current.use.documentPath, line: current.use.line },
    });
  }

  const titleLosses: MarkdownReferenceTitleLossFinding[] = [...groups.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([, group]) => ({
      definition: {
        documentPath: group.afterDefinition.documentPath,
        label: group.afterDefinition.label,
        beforeLine: group.beforeDefinition.line,
        afterLine: group.afterDefinition.line,
        destination: group.afterDefinition.destination,
      },
      beforeTitle: group.beforeTitle,
      afterTitle: null,
      uses: group.uses.sort((a, b) => compareText(a.occurrenceId, b.occurrenceId)),
      evidenceLevel: 'static_tool' as const,
    }));

  unresolved.sort((a, b) => compareText(a.occurrenceId, b.occurrenceId));

  return {
    helperVersion: MARKDOWN_REFERENCE_TITLE_LOSS_VERSION,
    evidenceLevel: 'static_tool',
    titleLosses,
    unresolved,
  };
}
