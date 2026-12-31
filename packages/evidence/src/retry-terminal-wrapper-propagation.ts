import type { RetrySource } from './retry-policy-validation.js';

/** Checks only caller-established error translations and classifications. */
export const RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryWrapperPolicy {
  readonly operation: string;
  readonly layer: string;
  readonly id: string;
  readonly retryOn: readonly string[];
  readonly source?: RetrySource;
}
export interface RetryWrapperClassification {
  readonly operation: string;
  readonly layer: string;
  readonly error: string;
  readonly kind: 'retryable' | 'terminal' | 'unknown';
  readonly source?: RetrySource;
}
export interface RetryErrorTranslation {
  readonly operation: string;
  readonly fromLayer: string;
  readonly fromError: string;
  readonly toLayer: string;
  readonly toError: string;
  /** False means the caller has not resolved which branch performs this mapping. */
  readonly unconditional: boolean;
  readonly source?: RetrySource;
}
export type RetryTerminalWrapperDiagnostic = {
  readonly code: 'terminal-retried-after-wrapping' | 'incomplete' | 'cyclic-mapping';
  readonly operation: string;
  readonly errorChain: readonly string[];
  readonly policyIds: readonly string[];
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
  readonly checkerVersion: typeof RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION;
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v);
function validSource(v: unknown): v is RetrySource {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const s = v as RetrySource;
  return (
    identifier(s.repository) &&
    identifier(s.revision) &&
    typeof s.path === 'string' &&
    s.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(s.path) &&
    Number.isSafeInteger(s.line) &&
    s.line > 0
  );
}
const cleanSource = ({ repository, revision, path, line }: RetrySource): RetrySource => ({
  repository,
  revision,
  path,
  line,
});
const key = (operation: string, layer: string, error: string) =>
  JSON.stringify([operation, layer, error]);

export function analyzeRetryTerminalWrapperPropagation(input: {
  readonly policies: readonly RetryWrapperPolicy[];
  readonly classifications: readonly RetryWrapperClassification[];
  readonly translations: readonly RetryErrorTranslation[];
}): {
  readonly checkerVersion: typeof RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryTerminalWrapperDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.policies) ||
    !Array.isArray(input.classifications) ||
    !Array.isArray(input.translations) ||
    input.policies.length > LIMIT ||
    input.classifications.length > LIMIT ||
    input.translations.length > LIMIT
  )
    return invalid();
  let retries = 0;
  for (const p of input.policies) {
    if (
      !p ||
      typeof p !== 'object' ||
      Array.isArray(p) ||
      !identifier(p.operation) ||
      !identifier(p.layer) ||
      !identifier(p.id) ||
      !Array.isArray(p.retryOn) ||
      p.retryOn.length > LIMIT ||
      (p.source !== undefined && !validSource(p.source)) ||
      p.retryOn.some((e: unknown) => !identifier(e))
    )
      return invalid();
    retries += p.retryOn.length;
    if (retries > LIMIT) return invalid();
  }
  for (const c of input.classifications)
    if (
      !c ||
      typeof c !== 'object' ||
      Array.isArray(c) ||
      !identifier(c.operation) ||
      !identifier(c.layer) ||
      !identifier(c.error) ||
      !['retryable', 'terminal', 'unknown'].includes(c.kind) ||
      (c.source !== undefined && !validSource(c.source))
    )
      return invalid();
  for (const t of input.translations)
    if (
      !t ||
      typeof t !== 'object' ||
      Array.isArray(t) ||
      !identifier(t.operation) ||
      !identifier(t.fromLayer) ||
      !identifier(t.fromError) ||
      !identifier(t.toLayer) ||
      !identifier(t.toError) ||
      t.fromLayer === t.toLayer ||
      typeof t.unconditional !== 'boolean' ||
      (t.source !== undefined && !validSource(t.source))
    )
      return invalid();

  const diagnostics: RetryTerminalWrapperDiagnostic[] = [];
  const emit = (
    code: RetryTerminalWrapperDiagnostic['code'],
    operation: string,
    errors: string[],
    ids: string[],
    sources: (RetrySource | undefined)[],
  ) =>
    diagnostics.push({
      code,
      operation,
      errorChain: [...errors],
      policyIds: [...ids],
      sources: sources.filter((s): s is RetrySource => !!s).map(cleanSource),
      evidenceLevel: 'static_tool',
      checkerVersion: RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION,
    });
  const classifications = [...input.classifications].sort(
    (a, b) =>
      key(a.operation, a.layer, a.error).localeCompare(key(b.operation, b.layer, b.error)) ||
      a.kind.localeCompare(b.kind),
  );
  const policies = [...input.policies].sort((a, b) =>
    key(a.operation, a.layer, a.id).localeCompare(key(b.operation, b.layer, b.id)),
  );
  const translations = [...input.translations].sort(
    (a, b) =>
      key(a.operation, a.fromLayer, a.fromError).localeCompare(
        key(b.operation, b.fromLayer, b.fromError),
      ) || key(a.toLayer, a.toError, '').localeCompare(key(b.toLayer, b.toError, '')),
  );
  let steps = 0;
  let exhausted = false;
  for (const origin of classifications) {
    if (exhausted) break;
    if (origin.kind !== 'terminal') continue;
    const outgoing = translations.some(
      (t) =>
        t.operation === origin.operation &&
        t.fromLayer === origin.layer &&
        t.fromError === origin.error,
    );
    if (!outgoing) continue;
    const originClasses = classifications.filter(
      (c) =>
        key(c.operation, c.layer, c.error) === key(origin.operation, origin.layer, origin.error),
    );
    const originKinds = new Set(originClasses.map((c) => c.kind));
    if (originClasses.some((c) => !c.source || c.kind === 'unknown') || originKinds.size !== 1) {
      emit(
        'incomplete',
        origin.operation,
        [origin.error],
        [],
        originClasses.map((c) => c.source),
      );
      continue;
    }
    if (!origin.source) {
      emit('incomplete', origin.operation, [origin.error], [], []);
      continue;
    }
    const visit = (
      layer: string,
      error: string,
      chain: string[],
      ids: string[],
      sources: (RetrySource | undefined)[],
      seen: Set<string>,
    ) => {
      const node = key(origin.operation, layer, error);
      const outgoing = translations.filter(
        (t) => t.operation === origin.operation && t.fromLayer === layer && t.fromError === error,
      );
      if (seen.has(node)) {
        emit('cyclic-mapping', origin.operation, chain, ids, sources);
        return;
      }
      if (!outgoing.length) return;
      for (const edge of outgoing) {
        if (exhausted) return;
        if (steps === LIMIT) {
          emit('incomplete', origin.operation, chain, ids, sources);
          exhausted = true;
          return;
        }
        steps++;
        const nextChain = [...chain, edge.toError];
        const nextSources = [...sources, edge.source];
        if (!edge.unconditional) {
          emit('incomplete', origin.operation, nextChain, ids, nextSources);
          continue;
        }
        if (!edge.source) {
          emit('incomplete', origin.operation, nextChain, ids, nextSources);
          continue;
        }
        const nextKey = key(origin.operation, edge.toLayer, edge.toError);
        if (seen.has(nextKey)) {
          emit('cyclic-mapping', origin.operation, nextChain, ids, nextSources);
          continue;
        }
        const classes = classifications.filter(
          (c) => key(c.operation, c.layer, c.error) === nextKey,
        );
        const kinds = new Set(classes.map((c) => c.kind));
        if (
          !classes.length ||
          classes.some((c) => !c.source || c.kind === 'unknown') ||
          kinds.size !== 1
        ) {
          emit('incomplete', origin.operation, nextChain, ids, [
            ...nextSources,
            ...classes.map((c) => c.source),
          ]);
          continue;
        }
        const classification = classes[0]!;
        const nextPolicies = policies
          .filter((p) => p.operation === origin.operation && p.layer === edge.toLayer)
          .sort((a, b) => a.id.localeCompare(b.id));
        const retrying = nextPolicies.filter((p) => p.retryOn.includes(edge.toError));
        if (retrying.some((p) => !p.source)) {
          emit('incomplete', origin.operation, nextChain, ids, [
            ...nextSources,
            classification.source,
          ]);
          continue;
        }
        const nextIds = [...ids, ...retrying.map((p) => p.id)];
        const nextWitness = [
          ...nextSources,
          classification.source,
          ...retrying.map((p) => p.source),
        ];
        if (classification.kind === 'terminal') continue;
        if (retrying.length)
          emit(
            'terminal-retried-after-wrapping',
            origin.operation,
            nextChain,
            nextIds,
            nextWitness,
          );
        else
          visit(
            edge.toLayer,
            edge.toError,
            nextChain,
            nextIds,
            nextWitness,
            new Set([...seen, node]),
          );
      }
    };
    const originPolicies = policies.filter(
      (p) => p.operation === origin.operation && p.layer === origin.layer,
    );
    visit(
      origin.layer,
      origin.error,
      [origin.error],
      [],
      [origin.source, ...originPolicies.map((p) => p.source)],
      new Set(),
    );
  }
  return {
    checkerVersion: RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
