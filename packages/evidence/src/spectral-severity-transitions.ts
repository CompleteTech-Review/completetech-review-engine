import { type ChangedFile, type ChangeMatch } from './changed-lines.js';
import {
  admitSpectralJsonObservations,
  SPECTRAL_JSON_ADMISSION_VERSION,
  type SpectralJsonAdmissionDiagnostic,
  type SpectralJsonObservation,
} from './spectral-json-admission.js';

/** Offline detection of retained Spectral diagnostics whose severity increased across revisions. */
export const SPECTRAL_SEVERITY_TRANSITIONS_VERSION = '1.0.0';

const MAX_IDENTIFIER_LENGTH = 128;

/** Spectral severity ordering: 0 error (highest), 1 warning, 2 information, 3 hint (lowest). */
export type SpectralSeverity = 0 | 1 | 2 | 3;

export interface SpectralSeveritySnapshotInput {
  /** Trusted pinned Spectral tool version executed for this revision. */
  readonly toolVersion: string;
  /** Trusted pinned ruleset revision identifier for this revision. */
  readonly rulesetRevision: string;
  /** Whether the caller attests that report coverage is complete. */
  readonly complete: boolean;
  /** Reviewed repository documents eligible for admission on this side. */
  readonly reviewedDocuments: readonly string[];
  /** Decoded Spectral JSON observations for this revision. */
  readonly observations: readonly SpectralJsonObservation[];
  /** Head-relative or revision-relative changed-line ranges for attribution. */
  readonly changedFiles: readonly ChangedFile[];
  /** Optional caller-trusted checkout root stripped from absolute source paths. */
  readonly repositoryRoot?: string | undefined;
}

export interface SpectralSeverityTransitionsInput {
  readonly base: SpectralSeveritySnapshotInput;
  readonly head: SpectralSeveritySnapshotInput;
}

export interface SpectralSeverityLocation {
  readonly path: string;
  readonly start: { readonly line: number; readonly column: number };
  readonly end: { readonly line: number; readonly column: number };
}

export interface SpectralSeverityOccurrence {
  readonly severity: SpectralSeverity;
  readonly location: SpectralSeverityLocation;
  readonly change: ChangeMatch;
}

export interface SpectralSeverityTransition {
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly severityDirection: 'increased' | 'decreased';
  readonly moved: boolean;
  readonly base: SpectralSeverityOccurrence;
  readonly head: SpectralSeverityOccurrence;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface SpectralSeverityUnchangedOrMoved {
  readonly status: 'unchanged' | 'moved';
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly base: SpectralSeverityOccurrence;
  readonly head: SpectralSeverityOccurrence;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface SpectralSeveritySingleSide {
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly occurrence: SpectralSeverityOccurrence;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface SpectralSeverityAmbiguousGroup {
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly base: readonly SpectralSeverityOccurrence[];
  readonly head: readonly SpectralSeverityOccurrence[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface SpectralSeverityTransitionsResult {
  readonly validatorVersion: typeof SPECTRAL_SEVERITY_TRANSITIONS_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly toolVersion: string;
  readonly rulesetRevision: string;
  readonly incompleteSides: readonly ('base' | 'head')[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
  /** Retained diagnostics whose severity strictly increased (lower numeric value). */
  readonly increased: readonly SpectralSeverityTransition[];
  /** Retained diagnostics whose severity strictly decreased (higher numeric value). */
  readonly decreased: readonly SpectralSeverityTransition[];
  /** Retained diagnostics whose severity stayed the same (exact range or moved). */
  readonly unchangedOrMoved: readonly SpectralSeverityUnchangedOrMoved[];
  /** Newly introduced head diagnostics with no unpaired base counterpart. */
  readonly added: readonly SpectralSeveritySingleSide[];
  /** Base diagnostics with no unpaired head counterpart. */
  readonly removed: readonly SpectralSeveritySingleSide[];
  /** Multiple occurrences sharing a logical property that cannot be unambiguously paired. */
  readonly ambiguous: readonly SpectralSeverityAmbiguousGroup[];
}

interface AdmittedSnapshot {
  readonly toolVersion: string;
  readonly rulesetRevision: string;
  readonly complete: boolean;
  readonly diagnostics: readonly SpectralJsonAdmissionDiagnostic[];
}

interface LogicalGroup {
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly propertyKey: string;
  readonly base: SpectralSeverityOccurrence[];
  readonly head: SpectralSeverityOccurrence[];
}

const EVIDENCE = { source: 'static_tool', tier: 0 } as const;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/u.test(value)
  );
}

function typedPropertyKey(propertyPath: readonly (string | number)[]): string {
  return JSON.stringify(
    propertyPath.map((segment) => (typeof segment === 'number' ? ['n', segment] : ['s', segment])),
  );
}

function groupKey(document: string, rule: string, propertyKey: string): string {
  return JSON.stringify([document, rule, propertyKey]);
}

function rangeKey(location: SpectralSeverityLocation): string {
  return JSON.stringify([
    location.start.line,
    location.start.column,
    location.end.line,
    location.end.column,
  ]);
}

function rangeAndSeverityKey(occurrence: SpectralSeverityOccurrence): string {
  return JSON.stringify([rangeKey(occurrence.location), occurrence.severity]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareOccurrences(
  left: SpectralSeverityOccurrence,
  right: SpectralSeverityOccurrence,
): number {
  return (
    left.location.start.line - right.location.start.line ||
    left.location.start.column - right.location.start.column ||
    left.location.end.line - right.location.end.line ||
    left.location.end.column - right.location.end.column ||
    left.severity - right.severity ||
    compareText(left.change, right.change)
  );
}

function compareGroupIdentity(
  left: {
    readonly document: string;
    readonly rule: string;
    readonly propertyPath: readonly (string | number)[];
  },
  right: {
    readonly document: string;
    readonly rule: string;
    readonly propertyPath: readonly (string | number)[];
  },
): number {
  return (
    compareText(left.document, right.document) ||
    compareText(left.rule, right.rule) ||
    compareText(typedPropertyKey(left.propertyPath), typedPropertyKey(right.propertyPath))
  );
}

function toOccurrence(diagnostic: SpectralJsonAdmissionDiagnostic): SpectralSeverityOccurrence {
  return {
    severity: diagnostic.severity as SpectralSeverity,
    location: {
      path: diagnostic.location.path,
      start: { line: diagnostic.location.start.line, column: diagnostic.location.start.column },
      end: { line: diagnostic.location.end.line, column: diagnostic.location.end.column },
    },
    change: diagnostic.change,
  };
}

function admitSnapshot(snapshot: unknown): AdmittedSnapshot {
  if (
    !record(snapshot) ||
    !validIdentifier(snapshot.rulesetRevision) ||
    typeof snapshot.complete !== 'boolean' ||
    (snapshot.repositoryRoot !== undefined && typeof snapshot.repositoryRoot !== 'string')
  )
    invalid();

  const admission = admitSpectralJsonObservations(
    snapshot.reviewedDocuments as readonly string[],
    snapshot.toolVersion as string,
    snapshot.observations as readonly SpectralJsonObservation[],
    snapshot.changedFiles as readonly ChangedFile[],
    snapshot.repositoryRoot,
  );
  if (admission.validatorVersion !== SPECTRAL_JSON_ADMISSION_VERSION) invalid();

  return {
    toolVersion: snapshot.toolVersion as string,
    rulesetRevision: snapshot.rulesetRevision,
    complete: snapshot.complete,
    diagnostics: admission.diagnostics,
  };
}

function reconcileGroup(
  group: LogicalGroup,
  out: {
    increased: SpectralSeverityTransition[];
    decreased: SpectralSeverityTransition[];
    unchangedOrMoved: SpectralSeverityUnchangedOrMoved[];
    added: SpectralSeveritySingleSide[];
    removed: SpectralSeveritySingleSide[];
    ambiguous: SpectralSeverityAmbiguousGroup[];
  },
): void {
  const baseEntries = [...group.base].sort(compareOccurrences);
  const headEntries = [...group.head].sort(compareOccurrences);
  const baseUsed = new Array<boolean>(baseEntries.length).fill(false);
  const headUsed = new Array<boolean>(headEntries.length).fill(false);

  const pairExact = (
    keyFn: (entry: SpectralSeverityOccurrence) => string,
    onPair: (base: SpectralSeverityOccurrence, head: SpectralSeverityOccurrence) => void,
    requireUnambiguous: boolean,
  ): void => {
    const baseByKey = new Map<string, number[]>();
    const headByKey = new Map<string, number[]>();

    for (let i = 0; i < baseEntries.length; i++) {
      if (baseUsed[i]) continue;
      const key = keyFn(baseEntries[i]!);
      const bucket = baseByKey.get(key) ?? [];
      bucket.push(i);
      baseByKey.set(key, bucket);
    }
    for (let j = 0; j < headEntries.length; j++) {
      if (headUsed[j]) continue;
      const key = keyFn(headEntries[j]!);
      const bucket = headByKey.get(key) ?? [];
      bucket.push(j);
      headByKey.set(key, bucket);
    }

    for (const [key, baseIndices] of baseByKey.entries()) {
      const headIndices = headByKey.get(key);
      if (!headIndices || headIndices.length === 0) continue;

      if (requireUnambiguous) {
        const uniformBaseSeverity = baseIndices.every(
          (idx) => baseEntries[idx]!.severity === baseEntries[baseIndices[0]!]!.severity,
        );
        const uniformHeadSeverity = headIndices.every(
          (idx) => headEntries[idx]!.severity === headEntries[headIndices[0]!]!.severity,
        );
        const isUnambiguous =
          (baseIndices.length === 1 && headIndices.length === 1) ||
          (uniformBaseSeverity && uniformHeadSeverity && baseIndices.length === headIndices.length);
        if (!isUnambiguous) continue;
      }

      const count = Math.min(baseIndices.length, headIndices.length);
      for (let k = 0; k < count; k++) {
        const baseIdx = baseIndices[k]!;
        const headIdx = headIndices[k]!;
        baseUsed[baseIdx] = true;
        headUsed[headIdx] = true;
        onPair(baseEntries[baseIdx]!, headEntries[headIdx]!);
      }
    }
  };

  // 1. Exact (range, severity) pairs are unchanged.
  pairExact(
    rangeAndSeverityKey,
    (base, head) => {
      out.unchangedOrMoved.push({
        status: 'unchanged',
        document: group.document,
        rule: group.rule,
        propertyPath: [...group.propertyPath],
        base,
        head,
        evidenceLevel: 'static_tool',
        evidence: { ...EVIDENCE },
      });
    },
    false,
  );

  // 2. Unambiguous exact range pairs with different severities.
  pairExact(
    (entry) => rangeKey(entry.location),
    (base, head) => {
      // Spectral severity: 0 error (highest) .. 3 hint (lowest).
      const severityDirection = head.severity < base.severity ? 'increased' : 'decreased';
      const target = severityDirection === 'increased' ? out.increased : out.decreased;
      target.push({
        document: group.document,
        rule: group.rule,
        propertyPath: [...group.propertyPath],
        severityDirection,
        moved: false,
        base,
        head,
        evidenceLevel: 'static_tool',
        evidence: { ...EVIDENCE },
      });
    },
    true,
  );

  // 3. Remaining exact severity pairs are line movements (severity unchanged).
  pairExact(
    (entry) => String(entry.severity),
    (base, head) => {
      out.unchangedOrMoved.push({
        status: 'moved',
        document: group.document,
        rule: group.rule,
        propertyPath: [...group.propertyPath],
        base,
        head,
        evidenceLevel: 'static_tool',
        evidence: { ...EVIDENCE },
      });
    },
    false,
  );

  const remainingBase = baseEntries.filter((_, i) => !baseUsed[i]);
  const remainingHead = headEntries.filter((_, j) => !headUsed[j]);

  if (remainingBase.length === 1 && remainingHead.length === 1) {
    const base = remainingBase[0]!;
    const head = remainingHead[0]!;
    const severityDirection = head.severity < base.severity ? 'increased' : 'decreased';
    const target = severityDirection === 'increased' ? out.increased : out.decreased;
    target.push({
      document: group.document,
      rule: group.rule,
      propertyPath: [...group.propertyPath],
      severityDirection,
      moved: rangeKey(base.location) !== rangeKey(head.location),
      base,
      head,
      evidenceLevel: 'static_tool',
      evidence: { ...EVIDENCE },
    });
    return;
  }

  if (remainingBase.length > 0 && remainingHead.length > 0) {
    out.ambiguous.push({
      document: group.document,
      rule: group.rule,
      propertyPath: [...group.propertyPath],
      base: remainingBase,
      head: remainingHead,
      evidenceLevel: 'static_tool',
      evidence: { ...EVIDENCE },
    });
    return;
  }

  for (const occurrence of remainingHead) {
    out.added.push({
      document: group.document,
      rule: group.rule,
      propertyPath: [...group.propertyPath],
      occurrence,
      evidenceLevel: 'static_tool',
      evidence: { ...EVIDENCE },
    });
  }

  for (const occurrence of remainingBase) {
    out.removed.push({
      document: group.document,
      rule: group.rule,
      propertyPath: [...group.propertyPath],
      occurrence,
      evidenceLevel: 'static_tool',
      evidence: { ...EVIDENCE },
    });
  }
}

/**
 * Admits decoded Spectral JSON observations for both base and head revisions via
 * `admitSpectralJsonObservations`, then detects retained diagnostics whose severity
 * increased under matching pinned tool versions and ruleset revisions.
 *
 * Spectral severity ordering follows `spectral-change-evidence.ts`:
 * 0 (error) > 1 (warning) > 2 (information) > 3 (hint).
 */
export function findSpectralSeverityTransitions(
  input: SpectralSeverityTransitionsInput,
): SpectralSeverityTransitionsResult {
  if (!record(input)) invalid();
  const base = admitSnapshot(input.base);
  const head = admitSnapshot(input.head);

  if (base.toolVersion !== head.toolVersion || base.rulesetRevision !== head.rulesetRevision)
    invalid();

  const incompleteSides: ('base' | 'head')[] = [];
  if (!base.complete) incompleteSides.push('base');
  if (!head.complete) incompleteSides.push('head');
  if (incompleteSides.length > 0) {
    return {
      validatorVersion: SPECTRAL_SEVERITY_TRANSITIONS_VERSION,
      status: 'incomplete',
      toolVersion: head.toolVersion,
      rulesetRevision: head.rulesetRevision,
      incompleteSides,
      evidenceLevel: 'static_tool',
      evidence: { ...EVIDENCE },
      increased: [],
      decreased: [],
      unchangedOrMoved: [],
      added: [],
      removed: [],
      ambiguous: [],
    };
  }

  const groups = new Map<string, LogicalGroup>();
  const ensureGroup = (diagnostic: SpectralJsonAdmissionDiagnostic): LogicalGroup => {
    const propertyPath = [...diagnostic.propertyPath];
    const propertyKey = typedPropertyKey(propertyPath);
    const key = groupKey(diagnostic.location.path, diagnostic.rule, propertyKey);
    const existing = groups.get(key);
    if (existing) return existing;
    const created: LogicalGroup = {
      document: diagnostic.location.path,
      rule: diagnostic.rule,
      propertyPath,
      propertyKey,
      base: [],
      head: [],
    };
    groups.set(key, created);
    return created;
  };

  for (const diagnostic of base.diagnostics) {
    ensureGroup(diagnostic).base.push(toOccurrence(diagnostic));
  }
  for (const diagnostic of head.diagnostics) {
    ensureGroup(diagnostic).head.push(toOccurrence(diagnostic));
  }

  const out = {
    increased: [] as SpectralSeverityTransition[],
    decreased: [] as SpectralSeverityTransition[],
    unchangedOrMoved: [] as SpectralSeverityUnchangedOrMoved[],
    added: [] as SpectralSeveritySingleSide[],
    removed: [] as SpectralSeveritySingleSide[],
    ambiguous: [] as SpectralSeverityAmbiguousGroup[],
  };

  for (const group of groups.values()) {
    reconcileGroup(group, out);
  }

  out.increased.sort(
    (a, b) =>
      compareGroupIdentity(a, b) ||
      compareOccurrences(a.head, b.head) ||
      compareOccurrences(a.base, b.base),
  );
  out.decreased.sort(
    (a, b) =>
      compareGroupIdentity(a, b) ||
      compareOccurrences(a.head, b.head) ||
      compareOccurrences(a.base, b.base),
  );
  out.unchangedOrMoved.sort(
    (a, b) =>
      compareGroupIdentity(a, b) ||
      compareText(a.status, b.status) ||
      compareOccurrences(a.head, b.head) ||
      compareOccurrences(a.base, b.base),
  );
  out.added.sort(
    (a, b) => compareGroupIdentity(a, b) || compareOccurrences(a.occurrence, b.occurrence),
  );
  out.removed.sort(
    (a, b) => compareGroupIdentity(a, b) || compareOccurrences(a.occurrence, b.occurrence),
  );
  out.ambiguous.sort((a, b) => compareGroupIdentity(a, b));

  return {
    validatorVersion: SPECTRAL_SEVERITY_TRANSITIONS_VERSION,
    status: 'complete',
    toolVersion: head.toolVersion,
    rulesetRevision: head.rulesetRevision,
    incompleteSides: [],
    evidenceLevel: 'static_tool',
    evidence: { ...EVIDENCE },
    increased: out.increased,
    decreased: out.decreased,
    unchangedOrMoved: out.unchangedOrMoved,
    added: out.added,
    removed: out.removed,
    ambiguous: out.ambiguous,
  };
}
