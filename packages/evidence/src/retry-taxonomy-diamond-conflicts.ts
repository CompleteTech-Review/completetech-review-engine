import type { RetrySource } from './retry-policy-validation.js';

/** Offline check for ambiguous inherited retry dispositions in normalized taxonomies. */
export const RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION = '1.0.0';

const MAX_CLASSES = 500;
const MAX_PARENTS_PER_CLASS = 32;
const MAX_EDGES = 2000;
const MAX_TIE_BREAKS = 500;
const MAX_TRAVERSAL_STEPS = 20_000;
const MAX_DIAGNOSTICS = 1000;

export type RetryDisposition = 'retryable' | 'terminal';
export type TaxonomyPrecedenceRule = 'nearest-ancestor' | (string & {});

export interface RetryTaxonomyClass {
  readonly id: string;
  readonly parents: readonly string[];
  /** Explicit local retry disposition declared directly on this class, if any. */
  readonly disposition?: RetryDisposition | 'unknown';
  readonly source?: RetrySource;
}

export interface RetryTaxonomyTieBreak {
  readonly classId: string;
  readonly disposition: RetryDisposition;
  readonly source?: RetrySource;
}

export interface RetryTaxonomyDiamondInput {
  readonly repository: string;
  readonly revision: string;
  readonly precedenceRule: TaxonomyPrecedenceRule;
  readonly classes: readonly RetryTaxonomyClass[];
  readonly tieBreaks?: readonly RetryTaxonomyTieBreak[];
}

export type RetryTaxonomyDiamondDiagnosticCode =
  | 'ambiguous-inherited-disposition'
  | 'missing-parent'
  | 'inheritance-cycle'
  | 'unsupported-precedence-rule'
  | 'inconclusive';

export interface RetryTaxonomyWitness {
  readonly classId: string;
  readonly disposition: RetryDisposition;
  readonly distance: number;
  readonly path: readonly string[];
  readonly source?: RetrySource;
}

export interface RetryTaxonomyDiamondDiagnostic {
  readonly code: RetryTaxonomyDiamondDiagnosticCode;
  readonly classId: string;
  readonly distance?: number;
  readonly retryableWitnesses?: readonly RetryTaxonomyWitness[];
  readonly terminalWitnesses?: readonly RetryTaxonomyWitness[];
  readonly relatedClassIds?: readonly string[];
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION;
}

export interface RetryTaxonomyDiamondResult {
  readonly validatorVersion: typeof RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly traversalSteps: number;
  readonly truncated: boolean;
  readonly diagnostics: readonly RetryTaxonomyDiamondDiagnostic[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function validSource(value: unknown, repository: string, revision: string): value is RetrySource {
  if (!isPlainObject(value)) return false;
  const source = value as unknown as RetrySource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    source.repository === repository &&
    source.revision === revision &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

const cleanSource = ({ repository, revision, path, line }: RetrySource): RetrySource => ({
  repository,
  revision,
  path,
  line,
});

const sourceKey = (source: RetrySource): string =>
  JSON.stringify([source.repository, source.revision, source.path, source.line]);

function dedupeSources(sources: readonly (RetrySource | undefined)[]): RetrySource[] {
  const map = new Map<string, RetrySource>();
  for (const raw of sources) {
    if (!raw) continue;
    const cleaned = cleanSource(raw);
    map.set(sourceKey(cleaned), cleaned);
  }
  return [...map.values()].sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.revision, b.revision) ||
      compareText(a.path, b.path) ||
      a.line - b.line,
  );
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

function makeDiagnostic(
  fields: Omit<RetryTaxonomyDiamondDiagnostic, 'evidenceLevel' | 'validatorVersion'>,
): RetryTaxonomyDiamondDiagnostic {
  return {
    ...fields,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION,
  };
}

interface NormalizedClass {
  readonly id: string;
  readonly parents: readonly string[];
  readonly disposition: RetryDisposition | 'unknown' | undefined;
  readonly source: RetrySource | undefined;
}

interface NormalizedTieBreak {
  readonly classId: string;
  readonly disposition: RetryDisposition;
  readonly source: RetrySource | undefined;
}

/**
 * Checks a normalized multiple-inheritance retry taxonomy for ambiguous inherited dispositions
 * under the declared precedence policy. Does not implement a runtime classifier or assume a
 * particular language's inheritance resolution rules.
 */
export function detectRetryTaxonomyDiamondConflicts(
  input: RetryTaxonomyDiamondInput,
): RetryTaxonomyDiamondResult {
  if (!isPlainObject(input)) return invalid();
  const { repository, revision, precedenceRule, classes, tieBreaks = [] } = input;
  if (
    !identifier(repository) ||
    !identifier(revision) ||
    !identifier(precedenceRule) ||
    !Array.isArray(classes) ||
    classes.length > MAX_CLASSES ||
    !Array.isArray(tieBreaks) ||
    tieBreaks.length > MAX_TIE_BREAKS
  ) {
    return invalid();
  }

  const classMap = new Map<string, NormalizedClass>();
  let totalEdges = 0;

  for (const raw of classes) {
    if (!isPlainObject(raw)) return invalid();
    if (!identifier(raw.id) || !Array.isArray(raw.parents)) return invalid();
    if (raw.parents.length > MAX_PARENTS_PER_CLASS) return invalid();
    if (classMap.has(raw.id)) return invalid();
    if (
      raw.disposition !== undefined &&
      raw.disposition !== 'retryable' &&
      raw.disposition !== 'terminal' &&
      raw.disposition !== 'unknown'
    ) {
      return invalid();
    }
    if (raw.source !== undefined && !validSource(raw.source, repository, revision)) {
      return invalid();
    }
    for (const parent of raw.parents) {
      if (!identifier(parent)) return invalid();
    }
    totalEdges += raw.parents.length;
    if (totalEdges > MAX_EDGES) return invalid();

    classMap.set(raw.id, {
      id: raw.id,
      parents: sortedUnique(raw.parents),
      disposition: raw.disposition,
      source: raw.source ? cleanSource(raw.source) : undefined,
    });
  }

  const tieBreakMap = new Map<string, NormalizedTieBreak[]>();
  for (const raw of tieBreaks) {
    if (!isPlainObject(raw)) return invalid();
    if (
      !identifier(raw.classId) ||
      (raw.disposition !== 'retryable' && raw.disposition !== 'terminal')
    ) {
      return invalid();
    }
    if (raw.source !== undefined && !validSource(raw.source, repository, revision)) {
      return invalid();
    }
    const list = tieBreakMap.get(raw.classId) ?? [];
    list.push({
      classId: raw.classId,
      disposition: raw.disposition,
      source: raw.source ? cleanSource(raw.source) : undefined,
    });
    tieBreakMap.set(raw.classId, list);
  }

  if (precedenceRule !== 'nearest-ancestor') {
    return {
      validatorVersion: RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION,
      evidenceLevel: 'static_tool',
      traversalSteps: 0,
      truncated: false,
      diagnostics: [
        makeDiagnostic({
          code: 'unsupported-precedence-rule',
          classId: 'taxonomy',
          sources: [],
        }),
      ],
    };
  }

  const sortedClasses = [...classMap.values()].sort((a, b) => compareText(a.id, b.id));
  const diagnostics: RetryTaxonomyDiamondDiagnostic[] = [];
  let traversalSteps = 0;
  let truncated = false;

  const pushDiagnostic = (diag: RetryTaxonomyDiamondDiagnostic): void => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) {
      truncated = true;
      return;
    }
    diagnostics.push(diag);
  };

  for (const start of sortedClasses) {
    if (truncated) break;

    // Step 1: Bounded iterative 3-color DFS to detect missing parents and cycles reachable from start.
    const state = new Map<string, 1 | 2>(); // 1 = visiting, 2 = visited
    const missingParents = new Set<string>();
    const cycleNodes = new Set<string>();
    const cycleSources: (RetrySource | undefined)[] = [];
    const stack: { id: string; nextIndex: number }[] = [{ id: start.id, nextIndex: 0 }];
    state.set(start.id, 1);

    while (stack.length > 0) {
      if (traversalSteps >= MAX_TRAVERSAL_STEPS) {
        truncated = true;
        break;
      }
      traversalSteps++;

      const frame = stack[stack.length - 1]!;
      const node = classMap.get(frame.id);
      if (!node || frame.nextIndex >= node.parents.length) {
        state.set(frame.id, 2);
        stack.pop();
        continue;
      }

      const parentId = node.parents[frame.nextIndex]!;
      frame.nextIndex++;

      if (!classMap.has(parentId)) {
        missingParents.add(parentId);
        continue;
      }

      const parentState = state.get(parentId);
      if (parentState === 1) {
        cycleNodes.add(frame.id);
        cycleNodes.add(parentId);
        cycleSources.push(node.source, classMap.get(parentId)?.source);
      } else if (parentState === undefined) {
        state.set(parentId, 1);
        stack.push({ id: parentId, nextIndex: 0 });
      }
    }

    if (truncated) {
      pushDiagnostic(
        makeDiagnostic({
          code: 'inconclusive',
          classId: start.id,
          sources: dedupeSources([start.source]),
        }),
      );
      break;
    }

    if (missingParents.size > 0) {
      pushDiagnostic(
        makeDiagnostic({
          code: 'missing-parent',
          classId: start.id,
          relatedClassIds: sortedUnique([...missingParents]),
          sources: dedupeSources([start.source]),
        }),
      );
      continue;
    }

    if (cycleNodes.size > 0) {
      pushDiagnostic(
        makeDiagnostic({
          code: 'inheritance-cycle',
          classId: start.id,
          relatedClassIds: sortedUnique([...cycleNodes]),
          sources: dedupeSources([start.source, ...cycleSources]),
        }),
      );
      continue;
    }

    // Step 2: Explicit local disposition.
    if (start.disposition === 'retryable' || start.disposition === 'terminal') {
      continue;
    }
    if (start.disposition === 'unknown') {
      pushDiagnostic(
        makeDiagnostic({
          code: 'inconclusive',
          classId: start.id,
          sources: dedupeSources([start.source]),
        }),
      );
      continue;
    }

    // Step 3: Explicit tie breaks on this class.
    const classTieBreaks = tieBreakMap.get(start.id) ?? [];
    if (classTieBreaks.length > 0) {
      const dispositions = new Set(classTieBreaks.map((tb) => tb.disposition));
      if (dispositions.size === 1) {
        continue;
      }
      pushDiagnostic(
        makeDiagnostic({
          code: 'inconclusive',
          classId: start.id,
          sources: dedupeSources([start.source, ...classTieBreaks.map((tb) => tb.source)]),
        }),
      );
      continue;
    }

    // Step 4: Level-by-level BFS for nearest ancestor disposition with deduplication.
    const discovered = new Set<string>([start.id]);
    let currentLayer: { id: string; path: string[] }[] = [{ id: start.id, path: [start.id] }];
    let distance = 0;

    while (currentLayer.length > 0 && !truncated) {
      distance++;
      const nextLayer: { id: string; path: string[] }[] = [];
      const retryableWitnesses: RetryTaxonomyWitness[] = [];
      const terminalWitnesses: RetryTaxonomyWitness[] = [];
      const unknownSources: (RetrySource | undefined)[] = [];
      let sawUnknown = false;

      for (const item of currentLayer) {
        const node = classMap.get(item.id)!;
        for (const parentId of node.parents) {
          if (traversalSteps >= MAX_TRAVERSAL_STEPS) {
            truncated = true;
            break;
          }
          traversalSteps++;

          if (discovered.has(parentId)) continue;
          discovered.add(parentId);

          const parentNode = classMap.get(parentId)!;
          const path = [...item.path, parentId];

          if (parentNode.disposition === 'retryable') {
            retryableWitnesses.push({
              classId: parentNode.id,
              disposition: 'retryable',
              distance,
              path,
              ...(parentNode.source ? { source: parentNode.source } : {}),
            });
          } else if (parentNode.disposition === 'terminal') {
            terminalWitnesses.push({
              classId: parentNode.id,
              disposition: 'terminal',
              distance,
              path,
              ...(parentNode.source ? { source: parentNode.source } : {}),
            });
          } else if (parentNode.disposition === 'unknown') {
            sawUnknown = true;
            unknownSources.push(parentNode.source);
          } else {
            nextLayer.push({ id: parentId, path });
          }
        }
        if (truncated) break;
      }

      if (truncated) {
        pushDiagnostic(
          makeDiagnostic({
            code: 'inconclusive',
            classId: start.id,
            sources: dedupeSources([start.source]),
          }),
        );
        break;
      }

      if (sawUnknown) {
        pushDiagnostic(
          makeDiagnostic({
            code: 'inconclusive',
            classId: start.id,
            distance,
            sources: dedupeSources([
              start.source,
              ...unknownSources,
              ...retryableWitnesses.map((w) => w.source),
              ...terminalWitnesses.map((w) => w.source),
            ]),
          }),
        );
        break;
      }

      if (retryableWitnesses.length > 0 && terminalWitnesses.length > 0) {
        const byWitness = (a: RetryTaxonomyWitness, b: RetryTaxonomyWitness): number =>
          compareText(a.classId, b.classId) || compareText(a.path.join('>'), b.path.join('>'));
        retryableWitnesses.sort(byWitness);
        terminalWitnesses.sort(byWitness);

        pushDiagnostic(
          makeDiagnostic({
            code: 'ambiguous-inherited-disposition',
            classId: start.id,
            distance,
            retryableWitnesses,
            terminalWitnesses,
            sources: dedupeSources([
              start.source,
              ...retryableWitnesses.map((w) => w.source),
              ...terminalWitnesses.map((w) => w.source),
            ]),
          }),
        );
        break;
      }

      if (retryableWitnesses.length > 0 || terminalWitnesses.length > 0) {
        break;
      }

      nextLayer.sort((a, b) => compareText(a.id, b.id));
      currentLayer = nextLayer;
    }
  }

  diagnostics.sort((a, b) => compareText(a.classId, b.classId) || compareText(a.code, b.code));

  return {
    validatorVersion: RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION,
    evidenceLevel: 'static_tool',
    traversalSteps,
    truncated,
    diagnostics,
  };
}
