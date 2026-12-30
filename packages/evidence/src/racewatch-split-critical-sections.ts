/** Compares caller-normalized check/update lock observations without parsing or executing code. */
export const RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION = '1.0.0';

export interface SplitCriticalSectionAccess {
  readonly operationId: string;
  readonly kind: 'check' | 'update' | 'write' | 'read' | 'atomic';
  readonly sectionId: string;
  readonly stateId: string;
  readonly locks: readonly string[];
  readonly atomic?: boolean;
  readonly file: string;
  readonly line: number;
}

export interface SplitCriticalSectionWriter {
  readonly access: SplitCriticalSectionAccess;
  readonly concurrent: boolean;
  readonly order: 'between' | 'outside' | 'ambiguous';
}

export interface SplitCriticalSectionPair {
  readonly pairId: string;
  readonly stateId: string;
  readonly check: SplitCriticalSectionAccess;
  readonly update: SplitCriticalSectionAccess;
  readonly writers: readonly SplitCriticalSectionWriter[];
}

export interface SplitCriticalSectionRevision {
  readonly complete: boolean;
  readonly pairs: readonly SplitCriticalSectionPair[];
}

export interface CompareSplitCriticalSectionsInput {
  readonly before: SplitCriticalSectionRevision;
  readonly after: SplitCriticalSectionRevision;
}

export type SplitCriticalSectionDiagnostic =
  | {
      readonly code: 'split-lock-window';
      readonly pairId: string;
      readonly stateId: string;
      readonly lockId: string;
      readonly checkOperationId: string;
      readonly updateOperationId: string;
      readonly writerOperationId: string;
      readonly check: { readonly file: string; readonly line: number };
      readonly update: { readonly file: string; readonly line: number };
      readonly writer: { readonly file: string; readonly line: number };
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const PAIR_LIMIT = 5_000;
const WRITER_LIMIT = 10_000;

function validText(value: unknown, limit = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function invalid(): never {
  throw new Error('invalid split critical section inventory');
}

function normalizeAccess(value: SplitCriticalSectionAccess): SplitCriticalSectionAccess {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  if (
    !validText(value.operationId) ||
    !['check', 'update', 'write', 'read', 'atomic'].includes(value.kind) ||
    !validText(value.sectionId) ||
    !validText(value.stateId) ||
    !Array.isArray(value.locks) ||
    value.locks.length > 256 ||
    (value.atomic !== undefined && typeof value.atomic !== 'boolean') ||
    !validFile(value.file) ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    return invalid();
  const locks = new Set<string>();
  for (const lock of value.locks) {
    if (!validText(lock) || locks.has(lock)) return invalid();
    locks.add(lock);
  }
  return {
    operationId: value.operationId,
    kind: value.kind,
    sectionId: value.sectionId,
    stateId: value.stateId,
    locks: [...locks].sort(),
    ...(value.atomic === undefined ? {} : { atomic: value.atomic }),
    file: value.file,
    line: value.line,
  };
}

function normalizeRevision(
  value: SplitCriticalSectionRevision,
): Map<string, SplitCriticalSectionPair> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.pairs) ||
    value.pairs.length > PAIR_LIMIT
  )
    return invalid();
  const pairs = new Map<string, SplitCriticalSectionPair>();
  const operationIds = new Set<string>();
  let writerCount = 0;
  for (const pair of value.pairs) {
    if (
      !pair ||
      typeof pair !== 'object' ||
      Array.isArray(pair) ||
      !validText(pair.pairId) ||
      !validText(pair.stateId) ||
      !Array.isArray(pair.writers) ||
      pairs.has(pair.pairId)
    )
      return invalid();
    const check = normalizeAccess(pair.check);
    const update = normalizeAccess(pair.update);
    if (
      (check.kind !== 'check' && check.kind !== 'atomic') ||
      (update.kind !== 'update' && update.kind !== 'atomic') ||
      check.stateId !== pair.stateId ||
      update.stateId !== pair.stateId ||
      check.operationId === update.operationId
    )
      return invalid();
    for (const operationId of [check.operationId, update.operationId]) {
      if (operationIds.has(operationId)) return invalid();
      operationIds.add(operationId);
    }
    const writers: SplitCriticalSectionWriter[] = [];
    for (const writer of pair.writers) {
      writerCount += 1;
      if (
        writerCount > WRITER_LIMIT ||
        !writer ||
        typeof writer !== 'object' ||
        Array.isArray(writer) ||
        typeof writer.concurrent !== 'boolean' ||
        !['between', 'outside', 'ambiguous'].includes(writer.order)
      )
        return invalid();
      const access = normalizeAccess(writer.access);
      if (access.kind !== 'write' && access.kind !== 'read' && access.kind !== 'atomic')
        return invalid();
      if (operationIds.has(access.operationId)) return invalid();
      operationIds.add(access.operationId);
      writers.push({ access, concurrent: writer.concurrent, order: writer.order });
    }
    pairs.set(pair.pairId, { pairId: pair.pairId, stateId: pair.stateId, check, update, writers });
  }
  return pairs;
}

/** Caller supplies complete normalized revisions and concurrency evidence; results remain model inferred. */
export function compareSplitCriticalSections(input: CompareSplitCriticalSectionsInput): {
  readonly validatorVersion: typeof RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly SplitCriticalSectionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = normalizeRevision(input.before);
  const after = normalizeRevision(input.after);
  const inconclusive = () =>
    ({
      validatorVersion: RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION,
      status: 'inconclusive' as const,
      evidenceLevel: 'model_inferred' as const,
      diagnostics: [{ code: 'inconclusive' as const }],
    }) satisfies {
      readonly validatorVersion: typeof RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION;
      readonly status: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
      readonly diagnostics: readonly SplitCriticalSectionDiagnostic[];
    };
  if (!input.before.complete || !input.after.complete || before.size !== after.size)
    return inconclusive();

  const diagnostics: SplitCriticalSectionDiagnostic[] = [];
  for (const [pairId, previous] of before) {
    const current = after.get(pairId);
    if (
      !current ||
      current.stateId !== previous.stateId ||
      current.check.operationId !== previous.check.operationId ||
      current.update.operationId !== previous.update.operationId ||
      previous.check.kind === 'atomic' ||
      previous.update.kind === 'atomic' ||
      previous.check.atomic === true ||
      previous.update.atomic === true ||
      previous.writers.some(({ access }) => access.kind === 'atomic' || access.atomic === true) ||
      current.check.kind === 'atomic' ||
      current.update.kind === 'atomic' ||
      current.check.atomic === true ||
      current.update.atomic === true ||
      current.writers.some(({ access }) => access.kind === 'atomic' || access.atomic === true)
    )
      return inconclusive();

    const priorCommon = previous.check.locks.filter((lock) => previous.update.locks.includes(lock));
    const currentCommon = new Set(
      current.check.locks.filter((lock) => current.update.locks.includes(lock)),
    );
    const released = priorCommon.filter((lock) => !currentCommon.has(lock));
    if (
      released.length === 0 ||
      currentCommon.size > 0 ||
      current.check.sectionId === current.update.sectionId
    )
      continue;
    if (current.writers.some((writer) => writer.concurrent && writer.order === 'ambiguous'))
      return inconclusive();

    for (const lockId of released) {
      const writer = current.writers.find(
        ({ access, concurrent, order }) =>
          concurrent &&
          order === 'between' &&
          access.kind === 'write' &&
          access.stateId === current.stateId,
      );
      if (!writer) continue;
      diagnostics.push({
        code: 'split-lock-window',
        pairId,
        stateId: current.stateId,
        lockId,
        checkOperationId: current.check.operationId,
        updateOperationId: current.update.operationId,
        writerOperationId: writer.access.operationId,
        check: { file: current.check.file, line: current.check.line },
        update: { file: current.update.file, line: current.update.line },
        writer: { file: writer.access.file, line: writer.access.line },
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
