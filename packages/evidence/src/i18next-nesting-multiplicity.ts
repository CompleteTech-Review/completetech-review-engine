/** Compares finite parsed source and target i18next nested call multiplicities. */
export const I18NEXT_NESTING_MULTIPLICITY_VERSION = '1.0.0';

export const I18NEXT_NESTING_MULTIPLICITY_LIMITS = {
  maxObservations: 50_000,
  maxCallsPerMessage: 1_000,
  maxBindingsPerCall: 64,
  maxBindingDepth: 8,
  maxBindingNodes: 256,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxBindingKeyLength: 256,
  maxBindingStringLength: 1_024,
  maxFilePathLength: 1_024,
  maxTotalCharacters: 4_000_000,
  maxDiagnostics: 50_000,
} as const;

export interface I18nextNestingProvenance {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface I18nextNestingKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export interface I18nextNestingTarget {
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export type I18nextNestingBindingValue =
  | string
  | number
  | boolean
  | null
  | readonly I18nextNestingBindingValue[]
  | { readonly [key: string]: I18nextNestingBindingValue };

export type I18nextNestingCallObservation =
  | {
      readonly kind?: 'static';
      readonly message: I18nextNestingKey;
      readonly target: I18nextNestingTarget;
      readonly arguments?: Readonly<Record<string, I18nextNestingBindingValue>>;
      readonly provenance: I18nextNestingProvenance;
    }
  | {
      readonly kind: 'dynamic';
      readonly message: I18nextNestingKey;
      readonly provenance: I18nextNestingProvenance;
    }
  | {
      readonly kind: 'unresolved-namespace';
      readonly message: I18nextNestingKey;
      readonly keyPath?: readonly string[];
      readonly provenance: I18nextNestingProvenance;
    };

export interface I18nextNestingMultiplicityInput {
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly sourceCalls: readonly I18nextNestingCallObservation[];
  readonly targetCalls: readonly I18nextNestingCallObservation[];
}

export type I18nextNestingUnknownReason =
  'dynamic-target' | 'unresolved-namespace' | 'incomplete-source' | 'incomplete-target';

export type I18nextNestingMultiplicityStatus =
  'unchanged' | 'repeated-call' | 'dropped-call' | 'added-call' | 'unknown';

export interface I18nextNestingCallFinding {
  readonly status: I18nextNestingMultiplicityStatus;
  readonly sourceMessage: I18nextNestingKey;
  readonly targetMessage: I18nextNestingKey;
  readonly target?: I18nextNestingTarget;
  readonly arguments?: Readonly<Record<string, I18nextNestingBindingValue>>;
  readonly bindingId?: string;
  readonly expectedCount?: number;
  readonly observedCount?: number;
  readonly sourceProvenance: readonly I18nextNestingProvenance[];
  readonly targetProvenance: readonly I18nextNestingProvenance[];
  readonly reasons?: readonly I18nextNestingUnknownReason[];
}

export interface I18nextNestingMultiplicityResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_MULTIPLICITY_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'unknown';
  readonly uncertainty: readonly I18nextNestingUnknownReason[];
  readonly findings: readonly I18nextNestingCallFinding[];
}

interface Budget {
  chars: number;
}

interface StaticGroup {
  readonly target: I18nextNestingTarget;
  readonly arguments: Readonly<Record<string, I18nextNestingBindingValue>>;
  readonly bindingId: string;
  sourceCount: number;
  targetCount: number;
  sourceProvenance: I18nextNestingProvenance[];
  targetProvenance: I18nextNestingProvenance[];
}

interface UnknownCallRecord {
  readonly side: 'source' | 'target';
  readonly reason: 'dynamic-target' | 'unresolved-namespace';
  readonly provenance: I18nextNestingProvenance;
  readonly sortKey: string;
}

interface MessageBucket {
  readonly sourceMessage: I18nextNestingKey;
  readonly targetMessage: I18nextNestingKey;
  callCount: number;
  readonly groups: Map<string, StaticGroup>;
  readonly unknownReasons: Set<I18nextNestingUnknownReason>;
  readonly unknownCalls: UnknownCallRecord[];
}

const cmp = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
  }
}

function data(record: Record<string, unknown>, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, field);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function label(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new Error('invalid input');
  }
  return value;
}

function addChars(budget: Budget, count: number): void {
  budget.chars += count;
  if (budget.chars > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxTotalCharacters) {
    throw new Error('resource limit');
  }
}

function parsePath(raw: unknown, budget: Budget): string[] {
  dense(raw);
  if (raw.length === 0 || raw.length > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxPathSegments) {
    throw new Error('invalid input');
  }
  const path: string[] = [];
  for (const rawSegment of raw) {
    const segment = label(rawSegment, I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxPathSegmentLength);
    addChars(budget, segment.length);
    path.push(segment);
  }
  return path;
}

function parseMessageKey(raw: unknown, expectedLocale: string, budget: Budget): I18nextNestingKey {
  if (!plain(raw)) throw new Error('invalid input');
  const locale = label(data(raw, 'locale'), I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxLocaleLength);
  if (locale !== expectedLocale) throw new Error('mismatched locale');
  const namespace = label(
    data(raw, 'namespace'),
    I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxNamespaceLength,
  );
  addChars(budget, locale.length + namespace.length);
  const keyPath = parsePath(data(raw, 'keyPath'), budget);
  return { locale, namespace, keyPath };
}

function parseTarget(raw: unknown, budget: Budget): I18nextNestingTarget {
  if (!plain(raw)) throw new Error('invalid input');
  const namespace = label(
    data(raw, 'namespace'),
    I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxNamespaceLength,
  );
  addChars(budget, namespace.length);
  const keyPath = parsePath(data(raw, 'keyPath'), budget);
  return { namespace, keyPath };
}

function parseProvenance(raw: unknown, budget: Budget): I18nextNestingProvenance {
  if (!plain(raw)) throw new Error('invalid input');
  const file = label(data(raw, 'file'), I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxFilePathLength);
  const line = data(raw, 'line');
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
    throw new Error('invalid input');
  }
  addChars(budget, file.length);
  if (!Object.hasOwn(raw, 'column') || data(raw, 'column') === undefined) {
    return { file, line };
  }
  const column = data(raw, 'column');
  if (typeof column !== 'number' || !Number.isSafeInteger(column) || column < 1) {
    throw new Error('invalid input');
  }
  return { file, line, column };
}

function defineOwnData(
  target: Record<string, I18nextNestingBindingValue>,
  key: string,
  value: I18nextNestingBindingValue,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function normalizeBindingValue(
  raw: unknown,
  depth: number,
  state: { nodes: number; budget: Budget },
): I18nextNestingBindingValue {
  if (depth > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxBindingDepth) {
    throw new Error('resource limit');
  }
  if (++state.nodes > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxBindingNodes) {
    throw new Error('resource limit');
  }
  if (raw === null || typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error('invalid input');
    return Object.is(raw, -0) ? 0 : raw;
  }
  if (typeof raw === 'string') {
    if (raw.length > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxBindingStringLength) {
      throw new Error('resource limit');
    }
    addChars(state.budget, raw.length);
    return raw;
  }
  if (Array.isArray(raw)) {
    dense(raw);
    return raw.map((item) => normalizeBindingValue(item, depth + 1, state));
  }
  if (plain(raw)) {
    const keys = Object.keys(raw).sort(cmp);
    const out: Record<string, I18nextNestingBindingValue> = {};
    for (const key of keys) {
      if (key.length > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxBindingKeyLength) {
        throw new Error('resource limit');
      }
      addChars(state.budget, key.length);
      defineOwnData(out, key, normalizeBindingValue(data(raw, key), depth + 1, state));
    }
    return out;
  }
  throw new Error('invalid input');
}

function normalizeArguments(
  raw: unknown,
  budget: Budget,
): { args: Readonly<Record<string, I18nextNestingBindingValue>>; bindingId: string } {
  if (raw === undefined) return { args: {}, bindingId: '{}' };
  if (!plain(raw)) throw new Error('invalid input');
  const keys = Object.keys(raw).sort(cmp);
  if (keys.length > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxBindingsPerCall) {
    throw new Error('resource limit');
  }
  const state = { nodes: 0, budget };
  const args: Record<string, I18nextNestingBindingValue> = {};
  for (const key of keys) {
    if (key.length > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxBindingKeyLength) {
      throw new Error('resource limit');
    }
    addChars(budget, key.length);
    defineOwnData(args, key, normalizeBindingValue(data(raw, key), 1, state));
  }
  return { args, bindingId: JSON.stringify(args) };
}

function compareProvenance(a: I18nextNestingProvenance, b: I18nextNestingProvenance): number {
  return cmp(a.file, b.file) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

function messageIdOf(key: I18nextNestingKey): string {
  return JSON.stringify([key.namespace, key.keyPath]);
}

function getOrCreateBucket(
  buckets: Map<string, MessageBucket>,
  messageId: string,
  namespace: string,
  keyPath: readonly string[],
  sourceLocale: string,
  targetLocale: string,
): MessageBucket {
  let bucket = buckets.get(messageId);
  if (!bucket) {
    bucket = {
      sourceMessage: { locale: sourceLocale, namespace, keyPath },
      targetMessage: { locale: targetLocale, namespace, keyPath },
      callCount: 0,
      groups: new Map(),
      unknownReasons: new Set(),
      unknownCalls: [],
    };
    buckets.set(messageId, bucket);
  }
  return bucket;
}

function ingestCalls(
  rawCalls: unknown,
  side: 'source' | 'target',
  expectedLocale: string,
  sourceLocale: string,
  targetLocale: string,
  buckets: Map<string, MessageBucket>,
  globalUncertainty: Set<I18nextNestingUnknownReason>,
  budget: Budget,
): void {
  dense(rawCalls);
  for (const rawCall of rawCalls) {
    if (!plain(rawCall)) throw new Error('invalid input');
    const message = parseMessageKey(data(rawCall, 'message'), expectedLocale, budget);
    const provenance = parseProvenance(data(rawCall, 'provenance'), budget);
    const kind = Object.hasOwn(rawCall, 'kind') ? data(rawCall, 'kind') : undefined;
    if (
      kind !== undefined &&
      kind !== 'static' &&
      kind !== 'dynamic' &&
      kind !== 'unresolved-namespace'
    ) {
      throw new Error('invalid input');
    }
    const messageId = messageIdOf(message);
    const bucket = getOrCreateBucket(
      buckets,
      messageId,
      message.namespace,
      message.keyPath,
      sourceLocale,
      targetLocale,
    );
    if (++bucket.callCount > I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxCallsPerMessage) {
      throw new Error('resource limit');
    }

    if (kind === 'dynamic' || kind === 'unresolved-namespace') {
      const reason: 'dynamic-target' | 'unresolved-namespace' =
        kind === 'dynamic' ? 'dynamic-target' : 'unresolved-namespace';
      if (kind === 'dynamic' && Object.hasOwn(rawCall, 'target')) {
        throw new Error('invalid input');
      }
      if (kind === 'unresolved-namespace') {
        if (Object.hasOwn(rawCall, 'target')) throw new Error('invalid input');
        if (Object.hasOwn(rawCall, 'keyPath') && data(rawCall, 'keyPath') !== undefined) {
          parsePath(data(rawCall, 'keyPath'), budget);
        }
      }
      bucket.unknownReasons.add(reason);
      globalUncertainty.add(reason);
      bucket.unknownCalls.push({
        side,
        reason,
        provenance,
        sortKey: JSON.stringify([
          side,
          reason,
          provenance.file,
          provenance.line,
          provenance.column ?? 0,
        ]),
      });
      continue;
    }

    const callTarget = parseTarget(data(rawCall, 'target'), budget);
    const rawArgs = Object.hasOwn(rawCall, 'arguments') ? data(rawCall, 'arguments') : undefined;
    const { args, bindingId } = normalizeArguments(rawArgs, budget);
    const groupId = JSON.stringify([callTarget.namespace, callTarget.keyPath, bindingId]);
    let group = bucket.groups.get(groupId);
    if (!group) {
      group = {
        target: callTarget,
        arguments: args,
        bindingId,
        sourceCount: 0,
        targetCount: 0,
        sourceProvenance: [],
        targetProvenance: [],
      };
      bucket.groups.set(groupId, group);
    }
    if (side === 'source') {
      group.sourceCount += 1;
      group.sourceProvenance.push(provenance);
    } else {
      group.targetCount += 1;
      group.targetProvenance.push(provenance);
    }
  }
}

/**
 * Compares caller-parsed source and target i18next nested call observations without
 * expanding translation text, evaluating templates, or claiming runtime rendering.
 */
export function compareI18nextNestingMultiplicity(
  input: I18nextNestingMultiplicityInput,
): I18nextNestingMultiplicityResult {
  if (!plain(input)) throw new Error('invalid input');
  const sourceLocale = label(
    data(input, 'sourceLocale'),
    I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxLocaleLength,
  );
  const targetLocale = label(
    data(input, 'targetLocale'),
    I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxLocaleLength,
  );
  const sourceComplete = data(input, 'sourceComplete');
  const targetComplete = data(input, 'targetComplete');
  if (typeof sourceComplete !== 'boolean' || typeof targetComplete !== 'boolean') {
    throw new Error('invalid input');
  }
  const sourceCalls = data(input, 'sourceCalls');
  const targetCalls = data(input, 'targetCalls');
  dense(sourceCalls);
  dense(targetCalls);
  if (
    sourceCalls.length + targetCalls.length >
    I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxObservations
  ) {
    throw new Error('resource limit');
  }

  const budget: Budget = { chars: sourceLocale.length + targetLocale.length };
  const buckets = new Map<string, MessageBucket>();
  const globalUncertainty = new Set<I18nextNestingUnknownReason>();
  const incompleteReasons: I18nextNestingUnknownReason[] = [];
  if (!sourceComplete) {
    globalUncertainty.add('incomplete-source');
    incompleteReasons.push('incomplete-source');
  }
  if (!targetComplete) {
    globalUncertainty.add('incomplete-target');
    incompleteReasons.push('incomplete-target');
  }

  ingestCalls(
    sourceCalls,
    'source',
    sourceLocale,
    sourceLocale,
    targetLocale,
    buckets,
    globalUncertainty,
    budget,
  );
  ingestCalls(
    targetCalls,
    'target',
    targetLocale,
    sourceLocale,
    targetLocale,
    buckets,
    globalUncertainty,
    budget,
  );

  const findings: I18nextNestingCallFinding[] = [];
  const pushFinding = (finding: I18nextNestingCallFinding): void => {
    if (findings.length >= I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    findings.push(finding);
  };

  const messageIds = [...buckets.keys()].sort(cmp);
  for (const messageId of messageIds) {
    const bucket = buckets.get(messageId)!;
    const bucketReasons = [...new Set([...incompleteReasons, ...bucket.unknownReasons])].sort(cmp);
    const groupIds = [...bucket.groups.keys()].sort(cmp);

    for (const groupId of groupIds) {
      const group = bucket.groups.get(groupId)!;
      const sourceProvenance = [...group.sourceProvenance].sort(compareProvenance);
      const targetProvenance = [...group.targetProvenance].sort(compareProvenance);

      if (bucketReasons.length > 0) {
        pushFinding({
          status: 'unknown',
          sourceMessage: bucket.sourceMessage,
          targetMessage: bucket.targetMessage,
          target: group.target,
          arguments: group.arguments,
          bindingId: group.bindingId,
          expectedCount: group.sourceCount,
          observedCount: group.targetCount,
          sourceProvenance,
          targetProvenance,
          reasons: bucketReasons,
        });
        continue;
      }

      const status: I18nextNestingMultiplicityStatus =
        group.sourceCount === group.targetCount
          ? 'unchanged'
          : group.sourceCount === 0
            ? 'added-call'
            : group.targetCount === 0
              ? 'dropped-call'
              : group.targetCount > group.sourceCount
                ? 'repeated-call'
                : 'dropped-call';

      pushFinding({
        status,
        sourceMessage: bucket.sourceMessage,
        targetMessage: bucket.targetMessage,
        target: group.target,
        arguments: group.arguments,
        bindingId: group.bindingId,
        expectedCount: group.sourceCount,
        observedCount: group.targetCount,
        sourceProvenance,
        targetProvenance,
      });
    }

    const unknownCalls = [...bucket.unknownCalls].sort((a, b) => cmp(a.sortKey, b.sortKey));
    for (const unknown of unknownCalls) {
      pushFinding({
        status: 'unknown',
        sourceMessage: bucket.sourceMessage,
        targetMessage: bucket.targetMessage,
        sourceProvenance: unknown.side === 'source' ? [unknown.provenance] : [],
        targetProvenance: unknown.side === 'target' ? [unknown.provenance] : [],
        reasons: [unknown.reason],
      });
    }
  }

  const uncertainty = [...globalUncertainty].sort(cmp);
  return {
    validatorVersion: I18NEXT_NESTING_MULTIPLICITY_VERSION,
    evidenceLevel: 'static_tool',
    status: uncertainty.length > 0 ? 'unknown' : 'checked',
    uncertainty,
    findings,
  };
}
