import type { RetrySource } from './retry-policy-validation.js';

/** Compares caller-normalized error translations across revisions; it does not execute retries. */
export const RETRY_TERMINAL_CLASS_TRANSLATION_VERSION = '1.0.0';
const LIMIT = 1000;
type Kind = 'retryable' | 'terminal' | 'unknown';
export interface RetryClassTranslationMapping {
  readonly operation: string;
  readonly fromLayer: string;
  readonly fromError: string;
  readonly toLayer: string;
  readonly toError: string;
  readonly source?: RetrySource;
}
export interface RetryClassTranslationClassification {
  readonly operation: string;
  readonly layer: string;
  readonly error: string;
  readonly kind: Kind;
  readonly source?: RetrySource;
}
export interface RetryClassTranslationRevision {
  readonly mappings: readonly RetryClassTranslationMapping[];
  readonly classifications: readonly RetryClassTranslationClassification[];
}
export interface RetryClassTranslationDiagnostic {
  readonly code:
    'terminal-to-retryable' | 'retryable-to-terminal' | 'translation-changed' | 'incomplete';
  readonly operation: string;
  readonly origin: { readonly layer: string; readonly error: string };
  readonly firstChangedBoundary?: RetryClassTranslationMapping;
  readonly firstChangedTranslation?: {
    readonly before: RetryClassTranslationMapping;
    readonly after: RetryClassTranslationMapping;
  };
  readonly beforeDecision?: 'retryable' | 'terminal';
  readonly afterDecision?: 'retryable' | 'terminal';
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
  readonly checkerVersion: typeof RETRY_TERMINAL_CLASS_TRANSLATION_VERSION;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const id = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v);
const node = (layer: string, error: string) => JSON.stringify([layer, error]);
function sourceOk(v: unknown): v is RetrySource {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const s = v as RetrySource;
  return (
    id(s.repository) &&
    id(s.revision) &&
    typeof s.path === 'string' &&
    s.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(s.path) &&
    Number.isSafeInteger(s.line) &&
    s.line > 0
  );
}
const clean = (s: RetrySource): RetrySource => ({
  repository: s.repository,
  revision: s.revision,
  path: s.path,
  line: s.line,
});

export function compareRetryTerminalClassTranslation(input: {
  readonly operation: string;
  /** Ordered layers, including source and final destination. */
  readonly boundaries: readonly string[];
  readonly before: RetryClassTranslationRevision;
  readonly after: RetryClassTranslationRevision;
}): {
  readonly checkerVersion: typeof RETRY_TERMINAL_CLASS_TRANSLATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryClassTranslationDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !id(input.operation) ||
    !Array.isArray(input.boundaries) ||
    input.boundaries.length < 2 ||
    input.boundaries.length > LIMIT ||
    input.boundaries.some((x) => !id(x)) ||
    new Set(input.boundaries).size !== input.boundaries.length
  )
    return invalid();
  let total = 0;
  for (const rev of [input.before, input.after]) {
    if (
      !rev ||
      typeof rev !== 'object' ||
      !Array.isArray(rev.mappings) ||
      !Array.isArray(rev.classifications)
    )
      return invalid();
    total += rev.mappings.length + rev.classifications.length;
    if (total > LIMIT) return invalid();
    for (const m of rev.mappings)
      if (
        !m ||
        !id(m.operation) ||
        !id(m.fromLayer) ||
        !id(m.fromError) ||
        !id(m.toLayer) ||
        !id(m.toError) ||
        m.fromLayer === m.toLayer ||
        (m.source !== undefined && !sourceOk(m.source))
      )
        return invalid();
    for (const c of rev.classifications)
      if (
        !c ||
        !id(c.operation) ||
        !id(c.layer) ||
        !id(c.error) ||
        !['retryable', 'terminal', 'unknown'].includes(c.kind) ||
        (c.source !== undefined && !sourceOk(c.source))
      )
        return invalid();
  }
  const diagnostics: RetryClassTranslationDiagnostic[] = [];
  const emit = (
    code: RetryClassTranslationDiagnostic['code'],
    origin: { layer: string; error: string },
    sources: (RetrySource | undefined)[],
    extra: Partial<RetryClassTranslationDiagnostic> = {},
  ) =>
    diagnostics.push({
      code,
      operation: input.operation,
      origin,
      sources: sources.filter((s): s is RetrySource => !!s).map(clean),
      evidenceLevel: 'static_tool',
      checkerVersion: RETRY_TERMINAL_CLASS_TRANSLATION_VERSION,
      ...extra,
    });
  const classify = (rev: RetryClassTranslationRevision, layer: string, error: string) => {
    const all = rev.classifications.filter(
      (c) => c.operation === input.operation && c.layer === layer && c.error === error,
    );
    const kinds = new Set(all.map((c) => c.kind));
    return {
      all,
      kind:
        all.length && all.every((c) => !!c.source && c.kind !== 'unknown') && kinds.size === 1
          ? all[0]!.kind
          : undefined,
    };
  };
  const origins = input.before.classifications.filter(
    (c) =>
      c.operation === input.operation && c.layer === input.boundaries[0] && c.kind !== 'unknown',
  );
  const seen = new Set<string>();
  for (const origin of origins) {
    const originKey = node(origin.layer, origin.error);
    if (seen.has(originKey)) continue;
    seen.add(originKey);
    const afterOrigin = classify(input.after, origin.layer, origin.error);
    if (!origin.source || !afterOrigin.kind || !['terminal', 'retryable'].includes(origin.kind)) {
      emit('incomplete', { layer: origin.layer, error: origin.error }, [
        origin.source,
        ...afterOrigin.all.map((c) => c.source),
      ]);
      continue;
    }
    const replay = (rev: RetryClassTranslationRevision) => {
      let error = origin.error;
      const maps: RetryClassTranslationMapping[] = [];
      const sources: (RetrySource | undefined)[] = [];
      for (let i = 0; i < input.boundaries.length - 1; i++) {
        const fromLayer = input.boundaries[i]!;
        const toLayer = input.boundaries[i + 1]!;
        const matches = rev.mappings.filter(
          (m) =>
            m.operation === input.operation &&
            m.fromLayer === fromLayer &&
            m.fromError === error &&
            m.toLayer === toLayer,
        );
        if (matches.length !== 1 || !matches[0]!.source)
          return {
            incomplete: true as const,
            maps,
            sources: [...sources, ...matches.map((m) => m.source)],
          };
        const m = matches[0]!;
        maps.push(m);
        sources.push(m.source);
        error = m.toError;
      }
      const result = classify(rev, input.boundaries.at(-1)!, error);
      if (!result.kind || !result.all[0]?.source)
        return {
          incomplete: true as const,
          maps,
          sources: [...sources, ...result.all.map((c) => c.source)],
        };
      return {
        incomplete: false as const,
        maps,
        sources: [...sources, result.all[0].source],
        decision: result.kind as Kind,
      };
    };
    const before = replay(input.before);
    const after = replay(input.after);
    if (before.incomplete || after.incomplete) {
      emit('incomplete', { layer: origin.layer, error: origin.error }, [
        origin.source,
        ...before.sources,
        ...after.sources,
      ]);
      continue;
    }
    const changed = before.maps.findIndex((m, i) => m.toError !== after.maps[i]!.toError);
    if (before.decision !== after.decision || changed >= 0) {
      const code =
        before.decision === 'terminal' && after.decision === 'retryable'
          ? 'terminal-to-retryable'
          : before.decision === 'retryable' && after.decision === 'terminal'
            ? 'retryable-to-terminal'
            : 'translation-changed';
      emit(
        code,
        { layer: origin.layer, error: origin.error },
        [origin.source, ...before.sources, ...after.sources],
        {
          firstChangedBoundary: changed >= 0 ? before.maps[changed]! : before.maps.at(-1)!,
          ...(changed >= 0
            ? {
                firstChangedTranslation: {
                  before: before.maps[changed]!,
                  after: after.maps[changed]!,
                },
              }
            : {}),
          beforeDecision: before.decision as 'retryable' | 'terminal',
          afterDecision: after.decision as 'retryable' | 'terminal',
        },
      );
    }
  }
  return {
    checkerVersion: RETRY_TERMINAL_CLASS_TRANSLATION_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
