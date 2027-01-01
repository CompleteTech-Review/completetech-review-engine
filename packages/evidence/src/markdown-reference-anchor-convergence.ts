import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
} from './markdown-reference-resolution.js';
import {
  validateInternalDocLinks,
  type DocFile,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Detects distinct internal Markdown reference targets that collapse onto one surviving fragment. */
export const MARKDOWN_REFERENCE_ANCHOR_CONVERGENCE_VERSION = '1.0.0';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownReferenceAnchorConvergenceUse {
  readonly navigationList: string;
  readonly occurrenceId: string;
  readonly documentPath: string;
  readonly line: number;
  readonly label: string;
}

export interface MarkdownReferenceAnchorConvergenceDefinition extends MarkdownReferenceDefinition {
  readonly destination: string;
}

export interface MarkdownReferenceAnchorConvergenceSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceAnchorConvergenceUse[];
  readonly definitions: readonly MarkdownReferenceAnchorConvergenceDefinition[];
  readonly files: readonly DocFile[];
}

export interface MarkdownReferenceAnchorConvergenceTarget {
  readonly path: string;
  readonly fragment: string;
}

export type MarkdownReferenceAnchorConvergenceReason =
  | 'ambiguous-definition'
  | 'missing-definition'
  | 'incomplete-inventory'
  | 'unknown-anchors'
  | 'missing-file'
  | 'missing-anchor'
  | 'invalid-destination';

export interface MarkdownReferenceAnchorConvergenceLocation {
  readonly documentPath: string;
  readonly line: number;
  readonly label: string;
}

export interface MarkdownReferenceAnchorConvergenceOccurrence {
  readonly occurrenceId: string;
  readonly before: MarkdownReferenceAnchorConvergenceLocation;
  readonly after: MarkdownReferenceAnchorConvergenceLocation;
}

export interface MarkdownReferenceAnchorConvergenceSourceGroup {
  readonly target: MarkdownReferenceAnchorConvergenceTarget;
  readonly occurrences: readonly MarkdownReferenceAnchorConvergenceOccurrence[];
}

export interface MarkdownReferenceAnchorConvergenceFinding {
  readonly navigationList: string;
  readonly afterTarget: MarkdownReferenceAnchorConvergenceTarget;
  readonly beforeTargets: readonly MarkdownReferenceAnchorConvergenceSourceGroup[];
  readonly evidenceLevel: 'static_tool';
}

export interface MarkdownReferenceAnchorConvergenceUnresolved {
  readonly navigationList: string;
  readonly occurrenceId: string;
  readonly reason: MarkdownReferenceAnchorConvergenceReason;
  readonly side: 'before' | 'after' | 'both';
  readonly beforeReason?: MarkdownReferenceAnchorConvergenceReason;
  readonly afterReason?: MarkdownReferenceAnchorConvergenceReason;
  readonly evidenceLevel: 'static_tool';
}

export interface MarkdownReferenceAnchorConvergenceResult {
  readonly helperVersion: typeof MARKDOWN_REFERENCE_ANCHOR_CONVERGENCE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly convergences: readonly MarkdownReferenceAnchorConvergenceFinding[];
  readonly unresolved: readonly MarkdownReferenceAnchorConvergenceUnresolved[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

function occurrenceKey(navigationList: string, occurrenceId: string): string {
  return JSON.stringify([navigationList, occurrenceId]);
}

function targetKey(target: MarkdownReferenceAnchorConvergenceTarget): string {
  return JSON.stringify([target.path, target.fragment]);
}

function convergenceKey(
  navigationList: string,
  target: MarkdownReferenceAnchorConvergenceTarget,
): string {
  return JSON.stringify([navigationList, target.path, target.fragment]);
}

function isExternal(destination: string): boolean {
  return /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination);
}

function canonicalTarget(
  sourcePath: string,
  destination: string,
): MarkdownReferenceAnchorConvergenceTarget {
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
  readonly use: MarkdownReferenceAnchorConvergenceUse;
  readonly external: boolean;
  readonly referenceReason: 'ambiguous-definition' | 'missing-definition' | undefined;
  readonly targetReason: DocLinkDiagnosticCode | undefined;
  readonly target: MarkdownReferenceAnchorConvergenceTarget | undefined;
}

function assess(snapshot: MarkdownReferenceAnchorConvergenceSnapshot): Map<string, UseAssessment> {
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

  const seenOccurrences = new Set<string>();
  for (const use of snapshot.uses) {
    if (
      !use ||
      !isId(use.navigationList) ||
      !isId(use.occurrenceId) ||
      !isPath(use.documentPath) ||
      !Number.isSafeInteger(use.line) ||
      use.line < 1 ||
      !isText(use.label)
    )
      return invalid();
    const key = occurrenceKey(use.navigationList, use.occurrenceId);
    if (seenOccurrences.has(key)) return invalid();
    seenOccurrences.add(key);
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

  const definitions = new Map<string, MarkdownReferenceAnchorConvergenceDefinition[]>();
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
  const linkedKeys: string[] = [];
  if (snapshot.complete) {
    for (const use of snapshot.uses) {
      const matching = definitions.get(definitionKey(use.documentPath, use.label)) ?? [];
      if (matching.length !== 1) continue;
      const destination = matching[0]!.destination;
      if (isExternal(destination)) continue;
      links.push({
        sourcePath: use.documentPath,
        line: use.line,
        destination,
      });
      linkedKeys.push(occurrenceKey(use.navigationList, use.occurrenceId));
    }
  }

  const internal = validateInternalDocLinks({ files: snapshot.files, links });
  const targetDiagnosticByKey = new Map<string, DocLinkDiagnosticCode>();
  for (const diagnostic of internal.diagnostics) {
    const key = linkedKeys[diagnostic.linkIndex];
    if (key) targetDiagnosticByKey.set(key, diagnostic.code);
  }

  const assessments = new Map<string, UseAssessment>();
  for (const use of snapshot.uses) {
    const key = occurrenceKey(use.navigationList, use.occurrenceId);
    const matching = definitions.get(definitionKey(use.documentPath, use.label)) ?? [];
    const referenceReason =
      matching.length > 1
        ? 'ambiguous-definition'
        : matching.length === 0 && snapshot.complete
          ? 'missing-definition'
          : undefined;
    const definition = matching.length === 1 ? matching[0] : undefined;
    const external = definition ? isExternal(definition.destination) : false;
    const targetReason = definition && !external ? targetDiagnosticByKey.get(key) : undefined;
    let target: MarkdownReferenceAnchorConvergenceTarget | undefined;
    if (definition && !external && snapshot.complete && !targetReason) {
      target = canonicalTarget(use.documentPath, definition.destination);
    }
    assessments.set(key, {
      use,
      external,
      referenceReason,
      targetReason,
      target,
    });
  }
  return assessments;
}

/** Reports distinct internal targets that collapse onto one surviving fragment per navigation list. */
export function compareMarkdownReferenceAnchorConvergence(input: {
  readonly before: MarkdownReferenceAnchorConvergenceSnapshot;
  readonly after: MarkdownReferenceAnchorConvergenceSnapshot;
}): MarkdownReferenceAnchorConvergenceResult {
  if (!input || !input.before || !input.after) return invalid();
  const before = assess(input.before);
  const after = assess(input.after);
  const retainedKeys = [...before.keys()].filter((key) => after.has(key)).sort(compareStrings);

  const grouped = new Map<
    string,
    {
      navigationList: string;
      afterTarget: MarkdownReferenceAnchorConvergenceTarget;
      byBeforeTarget: Map<
        string,
        {
          target: MarkdownReferenceAnchorConvergenceTarget;
          occurrences: MarkdownReferenceAnchorConvergenceOccurrence[];
        }
      >;
    }
  >();
  const unresolved: MarkdownReferenceAnchorConvergenceUnresolved[] = [];

  for (const key of retainedKeys) {
    const prior = before.get(key)!;
    const current = after.get(key)!;
    if (prior.external || current.external) continue;

    const sideReason = (
      assessment: UseAssessment,
      complete: boolean,
    ): MarkdownReferenceAnchorConvergenceReason | undefined => {
      if (assessment.referenceReason) return assessment.referenceReason;
      if (!complete) return 'incomplete-inventory';
      return assessment.targetReason;
    };
    const beforeReason = sideReason(prior, input.before.complete);
    const afterReason = sideReason(current, input.after.complete);
    if (beforeReason || afterReason) {
      const reason = beforeReason ?? afterReason!;
      unresolved.push({
        navigationList: current.use.navigationList,
        occurrenceId: current.use.occurrenceId,
        reason,
        side: beforeReason && afterReason ? 'both' : beforeReason ? 'before' : 'after',
        ...(beforeReason ? { beforeReason } : {}),
        ...(afterReason ? { afterReason } : {}),
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (!prior.target || !current.target || current.target.fragment.length === 0) continue;

    const cKey = convergenceKey(current.use.navigationList, current.target);
    let group = grouped.get(cKey);
    if (!group) {
      group = {
        navigationList: current.use.navigationList,
        afterTarget: current.target,
        byBeforeTarget: new Map(),
      };
      grouped.set(cKey, group);
    }

    const bKey = targetKey(prior.target);
    let sourceGroup = group.byBeforeTarget.get(bKey);
    if (!sourceGroup) {
      sourceGroup = {
        target: prior.target,
        occurrences: [],
      };
      group.byBeforeTarget.set(bKey, sourceGroup);
    }
    sourceGroup.occurrences.push({
      occurrenceId: current.use.occurrenceId,
      before: {
        documentPath: prior.use.documentPath,
        line: prior.use.line,
        label: prior.use.label,
      },
      after: {
        documentPath: current.use.documentPath,
        line: current.use.line,
        label: current.use.label,
      },
    });
  }

  const convergences: MarkdownReferenceAnchorConvergenceFinding[] = [...grouped.values()]
    .filter((group) => group.byBeforeTarget.size >= 2)
    .sort(
      (a, b) =>
        compareStrings(a.navigationList, b.navigationList) ||
        compareStrings(a.afterTarget.path, b.afterTarget.path) ||
        compareStrings(a.afterTarget.fragment, b.afterTarget.fragment),
    )
    .map((group) => ({
      navigationList: group.navigationList,
      afterTarget: group.afterTarget,
      beforeTargets: [...group.byBeforeTarget.values()]
        .sort(
          (a, b) =>
            compareStrings(a.target.path, b.target.path) ||
            compareStrings(a.target.fragment, b.target.fragment),
        )
        .map((sourceGroup) => ({
          target: sourceGroup.target,
          occurrences: [...sourceGroup.occurrences].sort((a, b) =>
            compareStrings(a.occurrenceId, b.occurrenceId),
          ),
        })),
      evidenceLevel: 'static_tool' as const,
    }));

  unresolved.sort(
    (a, b) =>
      compareStrings(a.navigationList, b.navigationList) ||
      compareStrings(a.occurrenceId, b.occurrenceId),
  );

  const status: 'complete' | 'inconclusive' =
    !input.before.complete || !input.after.complete || unresolved.length > 0
      ? 'inconclusive'
      : 'complete';

  return {
    helperVersion: MARKDOWN_REFERENCE_ANCHOR_CONVERGENCE_VERSION,
    status,
    evidenceLevel: 'static_tool',
    convergences,
    unresolved,
  };
}
