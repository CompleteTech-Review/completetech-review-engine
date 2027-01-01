import { validateInternalDocLinks } from './internal-doc-links.js';

/** Compares explicit localized-document inventories without reading files or fetching links. */
export const MARKDOWN_LOCALIZED_LINK_DRIFT_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface LocalizedDocRecord {
  readonly documentId: string;
  readonly translationId: string;
  readonly path: string;
  readonly locale: string;
  readonly published: boolean;
  readonly anchors?: readonly string[];
}
export interface LocalizedLinkOccurrence {
  readonly occurrenceId: string;
  readonly sourceDocumentId: string;
  readonly line: number;
  readonly destination: string;
  readonly crossLanguage?: boolean;
  /** Ordered locale preference, beginning with the source locale when applicable. */
  readonly fallbackLocales?: readonly string[];
}
export interface LocalizedLinkSnapshot {
  readonly complete: boolean;
  readonly documents: readonly LocalizedDocRecord[];
  readonly links: readonly LocalizedLinkOccurrence[];
}
export type LocalizedLinkDriftReason =
  | 'incomplete-inventory'
  | 'missing-source'
  | 'ambiguous-source'
  | 'invalid-destination'
  | 'missing-target'
  | 'missing-anchor'
  | 'unknown-anchors'
  | 'ambiguous-target'
  | 'missing-equivalent'
  | 'ambiguous-equivalent';

interface DriftRecord {
  readonly occurrenceId: string;
  readonly sourceDocumentId: string;
  readonly beforeLine: number;
  readonly afterLine: number;
  readonly beforeTargetDocumentId: string;
  readonly afterTargetDocumentId: string;
  readonly beforeLocale: string;
  readonly afterLocale: string;
  readonly preferredLocale: string;
  readonly equivalentDocumentId: string;
  readonly evidenceLevel: 'static_tool';
}
interface UnresolvedRecord {
  readonly occurrenceId: string;
  readonly reason: LocalizedLinkDriftReason;
  readonly side: 'before' | 'after' | 'both';
  readonly evidenceLevel: 'static_tool';
}
interface Assessment {
  readonly link: LocalizedLinkOccurrence;
  readonly source?: LocalizedDocRecord;
  readonly target?: LocalizedDocRecord;
  readonly reason?: LocalizedLinkDriftReason;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function isText(value: unknown, empty = false): value is string {
  return (
    typeof value === 'string' &&
    (empty || value.length > 0) &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function isId(value: unknown): value is string {
  return isText(value) && value.length <= ID_LIMIT;
}
function isPath(value: unknown): value is string {
  return (
    isText(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function samePathTarget(source: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const raw = query < 0 ? beforeHash : beforeHash.slice(0, query);
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (!isText(path, true) || path.startsWith('/') || path.includes('\\')) return undefined;
  const parts = source.split('/');
  if (path) {
    parts.pop();
    for (const part of path.split('/')) {
      if (part === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (part !== '' && part !== '.') parts.push(part);
    }
  }
  const result = parts.join('/');
  return result && result.length <= PATH_LIMIT ? result : undefined;
}
function assess(snapshot: LocalizedLinkSnapshot): Map<string, Assessment> {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.documents) ||
    !Array.isArray(snapshot.links) ||
    snapshot.documents.length > LIMIT ||
    snapshot.links.length > LIMIT
  )
    return invalid();
  const paths = new Map<string, LocalizedDocRecord[]>();
  const ids = new Map<string, LocalizedDocRecord[]>();
  let anchorCount = 0;
  for (const doc of snapshot.documents) {
    if (
      !doc ||
      !isId(doc.documentId) ||
      !isId(doc.translationId) ||
      !isPath(doc.path) ||
      !isId(doc.locale) ||
      typeof doc.published !== 'boolean'
    )
      return invalid();
    if (doc.anchors !== undefined) {
      if (!Array.isArray(doc.anchors)) return invalid();
      anchorCount += doc.anchors.length;
      if (anchorCount > LIMIT || doc.anchors.some((a: unknown) => !isText(a))) return invalid();
    }
    paths.set(doc.path, [...(paths.get(doc.path) ?? []), doc]);
    ids.set(doc.documentId, [...(ids.get(doc.documentId) ?? []), doc]);
  }
  const seen = new Set<string>();
  for (const link of snapshot.links) {
    if (
      !link ||
      !isId(link.occurrenceId) ||
      seen.has(link.occurrenceId) ||
      !isId(link.sourceDocumentId) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !isText(link.destination) ||
      (link.crossLanguage !== undefined && typeof link.crossLanguage !== 'boolean') ||
      (link.fallbackLocales !== undefined &&
        (!Array.isArray(link.fallbackLocales) ||
          link.fallbackLocales.length > LIMIT ||
          link.fallbackLocales.some((locale: unknown) => !isId(locale))))
    )
      return invalid();
    seen.add(link.occurrenceId);
  }
  const assessments = new Map<string, Assessment>();
  for (const link of snapshot.links) {
    const sourceMatches = ids.get(link.sourceDocumentId) ?? [];
    if (!sourceMatches.length) {
      assessments.set(link.occurrenceId, { link, reason: 'missing-source' });
      continue;
    }
    if (sourceMatches.length !== 1) {
      assessments.set(link.occurrenceId, { link, reason: 'ambiguous-source' });
      continue;
    }
    const source = sourceMatches[0]!;
    const targetPath = samePathTarget(source.path, link.destination);
    const targetMatches = targetPath
      ? (paths.get(targetPath) ?? []).filter((d) => d.published)
      : [];
    if (targetMatches.length > 1) {
      assessments.set(link.occurrenceId, { link, source, reason: 'ambiguous-target' });
      continue;
    }
    const diagnostics = validateInternalDocLinks({
      files: [
        ...new Map(
          snapshot.documents.map((d) => [
            d.path,
            { path: d.path, ...(d.anchors ? { anchors: d.anchors } : {}) },
          ]),
        ).values(),
      ],
      links: [{ sourcePath: source.path, line: link.line, destination: link.destination }],
    }).diagnostics;
    const diagnostic = diagnostics[0]?.code;
    if (diagnostic === 'invalid-destination') {
      assessments.set(link.occurrenceId, { link, source, reason: 'invalid-destination' });
      continue;
    }
    if (diagnostic === 'missing-anchor' || diagnostic === 'unknown-anchors') {
      assessments.set(link.occurrenceId, { link, source, reason: diagnostic });
      continue;
    }
    if (!targetPath || !targetMatches.length) {
      assessments.set(link.occurrenceId, { link, source, reason: 'missing-target' });
      continue;
    }
    if (targetMatches.length !== 1) {
      assessments.set(link.occurrenceId, { link, source, reason: 'ambiguous-target' });
      continue;
    }
    assessments.set(link.occurrenceId, { link, source, target: targetMatches[0]! });
  }
  return assessments;
}

/** Reports locale changes only when a published preferred equivalent is explicit and unambiguous. */
export function compareMarkdownLocalizedLinkDrift(input: {
  readonly before: LocalizedLinkSnapshot;
  readonly after: LocalizedLinkSnapshot;
}): {
  readonly helperVersion: typeof MARKDOWN_LOCALIZED_LINK_DRIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly drift: readonly {
    readonly occurrenceId: string;
    readonly sourceDocumentId: string;
    readonly beforeLine: number;
    readonly afterLine: number;
    readonly beforeTargetDocumentId: string;
    readonly afterTargetDocumentId: string;
    readonly beforeLocale: string;
    readonly afterLocale: string;
    readonly preferredLocale: string;
    readonly equivalentDocumentId: string;
    readonly evidenceLevel: 'static_tool';
  }[];
  readonly unresolved: readonly {
    readonly occurrenceId: string;
    readonly reason: LocalizedLinkDriftReason;
    readonly side: 'before' | 'after' | 'both';
    readonly evidenceLevel: 'static_tool';
  }[];
} {
  if (!input || !input.before || !input.after) return invalid();
  const before = assess(input.before);
  const after = assess(input.after);
  const drift: DriftRecord[] = [];
  const unresolved: UnresolvedRecord[] = [];
  for (const id of [...before.keys()].filter((key) => after.has(key)).sort()) {
    const prior = before.get(id)!;
    const current = after.get(id)!;
    if (prior.link.sourceDocumentId !== current.link.sourceDocumentId) continue;
    if (prior.link.crossLanguage || current.link.crossLanguage) continue;
    const beforeReason = !input.before.complete ? 'incomplete-inventory' : prior.reason;
    const afterReason = !input.after.complete ? 'incomplete-inventory' : current.reason;
    if (beforeReason || afterReason) {
      unresolved.push({
        occurrenceId: id,
        reason: beforeReason ?? afterReason!,
        side: beforeReason && afterReason ? 'both' : beforeReason ? 'before' : 'after',
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (!prior.source || !current.source || !prior.target || !current.target) continue;
    if (
      prior.target.locale === current.target.locale ||
      prior.target.translationId !== current.target.translationId
    )
      continue;
    const ordered = [...new Set(current.link.fallbackLocales ?? [current.source.locale])];
    const preferred = ordered.find(
      (candidate) =>
        input.after.documents.filter(
          (d) =>
            d.translationId === current.target!.translationId &&
            d.locale === candidate &&
            d.published,
        ).length > 0,
    );
    if (!preferred) {
      unresolved.push({
        occurrenceId: id,
        reason: 'missing-equivalent',
        side: 'after',
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const equivalents = input.after.documents.filter(
      (d) =>
        d.translationId === current.target!.translationId && d.locale === preferred && d.published,
    );
    if (equivalents.length !== 1) {
      unresolved.push({
        occurrenceId: id,
        reason: 'ambiguous-equivalent',
        side: 'after',
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (current.target.locale === preferred) continue;
    drift.push({
      occurrenceId: id,
      sourceDocumentId: current.link.sourceDocumentId,
      beforeLine: prior.link.line,
      afterLine: current.link.line,
      beforeTargetDocumentId: prior.target.documentId,
      afterTargetDocumentId: current.target.documentId,
      beforeLocale: prior.target.locale,
      afterLocale: current.target.locale,
      preferredLocale: preferred,
      equivalentDocumentId: equivalents[0]!.documentId,
      evidenceLevel: 'static_tool',
    });
  }
  return {
    helperVersion: MARKDOWN_LOCALIZED_LINK_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    drift,
    unresolved,
  };
}
