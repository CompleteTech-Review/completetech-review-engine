import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
} from './markdown-reference-resolution.js';
import {
  validateInternalDocLinks,
  type DocFile,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Compares valid internal targets of caller-normalized Markdown reference definitions. */
export const MARKDOWN_REFERENCE_RETARGET_VERSION = '1.0.0';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownReferenceRetargetUse {
  readonly occurrenceId: string;
  readonly documentPath: string;
  readonly line: number;
  readonly label: string;
}

export interface MarkdownReferenceRetargetDefinition extends MarkdownReferenceDefinition {
  readonly destination: string;
}

export interface MarkdownReferenceRetargetSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceRetargetUse[];
  readonly definitions: readonly MarkdownReferenceRetargetDefinition[];
  readonly files: readonly DocFile[];
}

export interface MarkdownReferenceRetargetTarget {
  readonly path: string;
  readonly fragment: string;
}

export type MarkdownReferenceRetargetReason =
  | 'ambiguous-definition'
  | 'missing-definition'
  | 'incomplete-inventory'
  | 'unknown-anchors'
  | 'missing-file'
  | 'missing-anchor'
  | 'invalid-destination'
  | 'non-internal-target';

interface UseLocation {
  readonly documentPath: string;
  readonly line: number;
}

interface RetargetUse {
  readonly occurrenceId: string;
  readonly before: UseLocation;
  readonly after: UseLocation;
}

interface Retarget {
  readonly definition: {
    readonly documentPath: string;
    readonly label: string;
    readonly beforeLine: number;
    readonly afterLine: number;
  };
  readonly beforeTarget: MarkdownReferenceRetargetTarget;
  readonly afterTarget: MarkdownReferenceRetargetTarget;
  readonly uses: readonly RetargetUse[];
  readonly evidenceLevel: 'static_tool';
}

interface Unresolved {
  readonly occurrenceId: string;
  readonly reason: MarkdownReferenceRetargetReason;
  readonly side: 'before' | 'after' | 'both';
  readonly beforeReason?: MarkdownReferenceRetargetReason;
  readonly afterReason?: MarkdownReferenceRetargetReason;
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

function definitionKey(documentPath: string, label: string): string {
  return JSON.stringify([documentPath, label]);
}

function isExternal(destination: string): boolean {
  return /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination);
}

function canonicalTarget(sourcePath: string, destination: string): MarkdownReferenceRetargetTarget {
  if (isExternal(destination)) return invalid();
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  const rawFragment = hash < 0 ? '' : destination.slice(hash + 1);
  let path: string;
  let fragment: string;
  try {
    path = decodeURIComponent(rawPath);
    fragment = decodeURIComponent(rawFragment);
  } catch {
    return invalid();
  }
  const parts = sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    parts.pop();
    for (const part of pathParts) {
      if (part === '..') parts.pop();
      else if (part !== '' && part !== '.') parts.push(part);
    }
  }
  const targetPath = parts.join('/');
  if (!targetPath || targetPath.length > PATH_LIMIT) return invalid();
  return { path: targetPath, fragment };
}

interface UseAssessment {
  readonly use: MarkdownReferenceRetargetUse;
  readonly definition: MarkdownReferenceRetargetDefinition | undefined;
  readonly referenceReason: 'ambiguous-definition' | 'missing-definition' | undefined;
  readonly targetReason: DocLinkDiagnosticCode | 'non-internal-target' | undefined;
  readonly target: MarkdownReferenceRetargetTarget | undefined;
}

function assess(snapshot: MarkdownReferenceRetargetSnapshot): Map<string, UseAssessment> {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.uses) ||
    !Array.isArray(snapshot.definitions) ||
    !Array.isArray(snapshot.files) ||
    snapshot.uses.length > LIMIT ||
    snapshot.definitions.length > LIMIT ||
    snapshot.files.length > LIMIT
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
      !isText(use.label)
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
      !isText(definition.destination, true)
    )
      return invalid();
  }

  const definitions = new Map<string, MarkdownReferenceRetargetDefinition[]>();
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

  const links: { sourcePath: string; line: number; destination: string }[] = [];
  const linkedUses: MarkdownReferenceRetargetUse[] = [];
  const resolvedDefinitions: MarkdownReferenceRetargetDefinition[] = [];
  if (snapshot.complete) {
    for (const use of snapshot.uses) {
      const matching = definitions.get(definitionKey(use.documentPath, use.label)) ?? [];
      if (matching.length !== 1) continue;
      links.push({
        sourcePath: use.documentPath,
        line: use.line,
        destination: matching[0]!.destination,
      });
      linkedUses.push(use);
      resolvedDefinitions.push(matching[0]!);
    }
  }
  const internal = validateInternalDocLinks({ files: snapshot.files, links });
  const targetDiagnosticByOccurrence = new Map<string, DocLinkDiagnosticCode>();
  for (const diagnostic of internal.diagnostics) {
    const use = linkedUses[diagnostic.linkIndex];
    if (use) targetDiagnosticByOccurrence.set(use.occurrenceId, diagnostic.code);
  }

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
    const targetReason = definition
      ? isExternal(definition.destination)
        ? 'non-internal-target'
        : targetDiagnosticByOccurrence.get(use.occurrenceId)
      : undefined;
    let target: MarkdownReferenceRetargetTarget | undefined;
    if (definition && snapshot.complete && !targetReason) {
      target = canonicalTarget(use.documentPath, definition.destination);
    }
    assessments.set(use.occurrenceId, {
      use,
      definition,
      referenceReason,
      targetReason,
      target,
    });
  }
  return assessments;
}

/** Reports only use occurrences whose unique valid internal target changes between snapshots. */
export function compareMarkdownReferenceRetargets(input: {
  readonly before: MarkdownReferenceRetargetSnapshot;
  readonly after: MarkdownReferenceRetargetSnapshot;
}): {
  readonly helperVersion: typeof MARKDOWN_REFERENCE_RETARGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly retargets: readonly Retarget[];
  readonly unresolved: readonly Unresolved[];
} {
  if (!input || !input.before || !input.after) return invalid();
  const before = assess(input.before);
  const after = assess(input.after);
  const ids = [...before.keys()].filter((id) => after.has(id)).sort();
  const groups = new Map<
    string,
    {
      beforeDefinition: MarkdownReferenceRetargetDefinition;
      afterDefinition: MarkdownReferenceRetargetDefinition;
      beforeTarget: MarkdownReferenceRetargetTarget;
      afterTarget: MarkdownReferenceRetargetTarget;
      uses: RetargetUse[];
    }
  >();
  const unresolved: Unresolved[] = [];
  for (const occurrenceId of ids) {
    const prior = before.get(occurrenceId)!;
    const current = after.get(occurrenceId)!;
    if (
      prior.use.documentPath !== current.use.documentPath ||
      prior.use.label !== current.use.label
    )
      continue;
    const sideReason = (
      assessment: UseAssessment,
      complete: boolean,
    ): MarkdownReferenceRetargetReason | undefined => {
      if (assessment.referenceReason) return assessment.referenceReason;
      if (!complete) return 'incomplete-inventory';
      return assessment.targetReason;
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
    if (!prior.definition || !current.definition || !prior.target || !current.target) continue;
    if (
      prior.target.path === current.target.path &&
      prior.target.fragment === current.target.fragment
    )
      continue;
    const key = definitionKey(current.use.documentPath, current.use.label);
    let group = groups.get(key);
    if (!group) {
      group = {
        beforeDefinition: prior.definition,
        afterDefinition: current.definition,
        beforeTarget: prior.target,
        afterTarget: current.target,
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

  const retargets = [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, group]) => ({
      definition: {
        documentPath: group.afterDefinition.documentPath,
        label: group.afterDefinition.label,
        beforeLine: group.beforeDefinition.line,
        afterLine: group.afterDefinition.line,
      },
      beforeTarget: group.beforeTarget,
      afterTarget: group.afterTarget,
      uses: group.uses.sort((a, b) =>
        a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
      ),
      evidenceLevel: 'static_tool' as const,
    }));
  unresolved.sort((a, b) =>
    a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
  );
  return {
    helperVersion: MARKDOWN_REFERENCE_RETARGET_VERSION,
    evidenceLevel: 'static_tool',
    retargets,
    unresolved,
  };
}
