/**
 * Offline comparison of bounded, already parsed FormatJS / ICU MessageFormat
 * observations. Callers supply trusted source/target inventories and completeness flags.
 */

export const FORMATJS_PLACEHOLDER_PARITY_VERSION = '1.0.0';

export const FORMATJS_PARITY_LIMITS = {
  maxMessagesPerInventory: 5000,
  maxRequiredMessageIds: 5000,
  maxMessageIdLength: 1024,
  maxLocaleLength: 128,
  maxFilePathLength: 1024,
  maxReasonLength: 256,
  maxArgumentNameLength: 1024,
  maxSelectorLength: 256,
  maxArgumentsPerNode: 1000,
  maxBranchesPerArgument: 64,
  maxNestingDepth: 16,
  maxNodesPerInventory: 50000,
  maxDistinctArgumentsPerMessage: 5000,
  maxTotalCharacters: 1000000,
  maxDiagnostics: 20000,
} as const;

export type FormatJsArgumentKind =
  'argument' | 'number' | 'date' | 'time' | 'plural' | 'select' | 'selectordinal';

export type FormatJsObservationStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface FormatJsSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface FormatJsBranch {
  readonly selector: string;
  readonly arguments: readonly FormatJsArgument[];
}

export interface FormatJsArgument {
  readonly name: string;
  readonly kind: FormatJsArgumentKind | string;
  readonly branches?: readonly FormatJsBranch[];
}

export interface FormatJsMessageObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly arguments?: readonly FormatJsArgument[];
  readonly reason?: string;
}

export interface FormatJsParityInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type FormatJsDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'missing-argument'
  | 'added-argument'
  | 'argument-kind-changed';

export interface FormatJsDiagnostic {
  readonly code: FormatJsDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly sourceKinds?: readonly FormatJsArgumentKind[];
  readonly targetKinds?: readonly FormatJsArgumentKind[];
  readonly reason?: string;
}

export interface FormatJsParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly FormatJsDiagnostic[];
}

const SUPPORTED_KINDS = new Set<string>([
  'argument',
  'number',
  'date',
  'time',
  'plural',
  'select',
  'selectordinal',
]);

const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly arguments: Map<string, Set<FormatJsArgumentKind>>;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  return true;
}

function assertDenseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
  }
}

function readBoundedString(
  value: unknown,
  maxLength: number,
  requireTrimmedNonEmpty = true,
): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > maxLength) throw new Error('resource limit');
  if (requireTrimmedNonEmpty ? !value.trim() : !value) throw new Error('invalid input');
  return value;
}

function validateLocation(raw: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);
  const file = readBoundedString(raw.file, FORMATJS_PARITY_LIMITS.maxFilePathLength);
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1) {
    throw new Error('invalid input');
  }
  if (raw.column !== undefined) {
    if (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1) {
      throw new Error('invalid input');
    }
    return { file, line: raw.line, column: raw.column };
  }
  return { file, line: raw.line };
}

function validateInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  assertDenseArray(items);
  if (items.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }

  let nodes = 0;
  let characters = 0;
  const countCharacters = (value: string): void => {
    characters += value.length;
    if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const countNode = (): void => {
    if (++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory) {
      throw new Error('resource limit');
    }
  };

  const result = new Map<string, NormalizedObservation>();

  for (const raw of items) {
    countNode();
    if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);

    const id = readBoundedString(raw.id, FORMATJS_PARITY_LIMITS.maxMessageIdLength, false);
    countCharacters(id);
    if (result.has(id)) throw new Error('duplicate message id');

    const location = validateLocation(raw.location, seen);
    countCharacters(location.file);

    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported') {
      throw new Error('invalid input');
    }

    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = readBoundedString(raw.reason, FORMATJS_PARITY_LIMITS.maxReasonLength, false);
      countCharacters(reason);
    }

    const argMap = new Map<string, Set<FormatJsArgumentKind>>();
    let unsupportedReason: string | undefined;

    if (status === 'parsed') {
      assertDenseArray(raw.arguments);
      if (raw.arguments.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode) {
        throw new Error('resource limit');
      }

      const walkArguments = (list: readonly unknown[], depth: number): void => {
        if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) {
          throw new Error('resource limit');
        }
        assertDenseArray(list);
        if (list.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode) {
          throw new Error('resource limit');
        }
        for (const node of list) {
          countNode();
          if (!isPlainObject(node) || seen.has(node)) throw new Error('invalid input');
          seen.add(node);

          const name = readBoundedString(
            node.name,
            FORMATJS_PARITY_LIMITS.maxArgumentNameLength,
            false,
          );
          const kind = readBoundedString(
            node.kind,
            FORMATJS_PARITY_LIMITS.maxArgumentNameLength,
            false,
          );
          countCharacters(name);
          countCharacters(kind);

          if (!SUPPORTED_KINDS.has(kind)) {
            unsupportedReason ??= 'unsupported-argument-kind';
          } else {
            let kinds = argMap.get(name);
            if (!kinds) {
              if (argMap.size >= FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage) {
                throw new Error('resource limit');
              }
              kinds = new Set<FormatJsArgumentKind>();
              argMap.set(name, kinds);
            }
            kinds.add(kind as FormatJsArgumentKind);
          }

          if (node.branches !== undefined) {
            assertDenseArray(node.branches);
            if (node.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument) {
              throw new Error('resource limit');
            }
            if (!BRANCHING_KINDS.has(kind) && node.branches.length > 0) {
              unsupportedReason ??= 'unexpected-branches';
            }
            for (const branch of node.branches) {
              countNode();
              if (!isPlainObject(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);

              const selector = readBoundedString(
                branch.selector,
                FORMATJS_PARITY_LIMITS.maxSelectorLength,
                false,
              );
              countCharacters(selector);
              walkArguments(branch.arguments as readonly unknown[], depth + 1);
            }
          }
        }
      };

      walkArguments(raw.arguments, 0);
    } else if (raw.arguments !== undefined) {
      throw new Error('invalid input');
    }

    result.set(id, {
      id,
      location,
      status,
      ...(reason !== undefined ? { reason } : {}),
      ...(unsupportedReason !== undefined ? { unsupportedReason } : {}),
      arguments: argMap,
    });
  }

  return result;
}

function combineReasons(first?: string, second?: string): string | undefined {
  if (first !== undefined && second !== undefined) {
    return first === second ? first : `${first}; ${second}`;
  }
  return first ?? second;
}

function sortedKinds(kinds: ReadonlySet<FormatJsArgumentKind>): FormatJsArgumentKind[] {
  return [...kinds].sort(compareStrings);
}

function sameKinds(
  left: ReadonlySet<FormatJsArgumentKind>,
  right: ReadonlySet<FormatJsArgumentKind>,
): boolean {
  if (left.size !== right.size) return false;
  for (const kind of left) {
    if (!right.has(kind)) return false;
  }
  return true;
}

function validateParityInput(input: FormatJsParityInput): {
  readonly targetLocale: string;
  readonly uniqueRequired: Set<string>;
  readonly sourceMap: Map<string, NormalizedObservation>;
  readonly targetMap: Map<string, NormalizedObservation>;
} {
  if (
    !isPlainObject(input) ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean'
  ) {
    throw new Error('invalid input');
  }

  const targetLocale = readBoundedString(
    input.targetLocale,
    FORMATJS_PARITY_LIMITS.maxLocaleLength,
  );

  assertDenseArray(input.requiredMessageIds);
  if (input.requiredMessageIds.length > FORMATJS_PARITY_LIMITS.maxRequiredMessageIds) {
    throw new Error('resource limit');
  }

  const uniqueRequired = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = readBoundedString(rawId, FORMATJS_PARITY_LIMITS.maxMessageIdLength, false);
    requiredChars += id.length;
    if (requiredChars > FORMATJS_PARITY_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
    uniqueRequired.add(id);
  }

  const seenObjects = new Set<object>();
  const sourceMap = validateInventory(input.source, seenObjects);
  const targetMap = validateInventory(input.target, seenObjects);

  return { targetLocale, uniqueRequired, sourceMap, targetMap };
}

/** Validate a parity input and return only the required messages with unsupported syntax. */
export function findUnsupportedFormatJsMessages(
  input: FormatJsParityInput,
): ReadonlyMap<string, string | undefined> {
  const { uniqueRequired, sourceMap, targetMap } = validateParityInput(input);
  const unsupported = new Map<string, string | undefined>();
  for (const messageId of uniqueRequired) {
    const source = sourceMap.get(messageId);
    const target = targetMap.get(messageId);
    if (!source || !target) continue;
    const sourceUnsupported =
      source.status === 'unsupported' || source.unsupportedReason !== undefined;
    const targetUnsupported =
      target.status === 'unsupported' || target.unsupportedReason !== undefined;
    if (!sourceUnsupported && !targetUnsupported) continue;
    unsupported.set(
      messageId,
      combineReasons(
        sourceUnsupported
          ? source.status === 'unsupported'
            ? source.reason
            : source.unsupportedReason
          : undefined,
        targetUnsupported
          ? target.status === 'unsupported'
            ? target.reason
            : target.unsupportedReason
          : undefined,
      ),
    );
  }
  return unsupported;
}

export function compareFormatJsPlaceholders(input: FormatJsParityInput): FormatJsParityResult {
  const { targetLocale, uniqueRequired, sourceMap, targetMap } = validateParityInput(input);

  const diagnostics: FormatJsDiagnostic[] = [];
  const append = (diagnostic: FormatJsDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  for (const messageId of [...uniqueRequired].sort(compareStrings)) {
    const source = sourceMap.get(messageId);
    const target = targetMap.get(messageId);

    if (!source) {
      append({
        code: input.sourceComplete ? 'missing-source-message' : 'unknown-message',
        messageId,
        ...(target ? { targetLocation: target.location } : {}),
      });
      continue;
    }

    if (!target) {
      append({
        code: input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId,
        sourceLocation: source.location,
      });
      continue;
    }

    const sourceUnavailable = source.status === 'unavailable';
    const targetUnavailable = target.status === 'unavailable';
    const sourceUnsupported =
      source.status === 'unsupported' || source.unsupportedReason !== undefined;
    const targetUnsupported =
      target.status === 'unsupported' || target.unsupportedReason !== undefined;

    if (sourceUnavailable || targetUnavailable) {
      const reason = combineReasons(
        sourceUnavailable ? source.reason : undefined,
        targetUnavailable ? target.reason : undefined,
      );
      append({
        code: 'syntax-unavailable',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        ...(reason !== undefined ? { reason } : {}),
      });
    }

    if (sourceUnsupported || targetUnsupported) {
      const reason = combineReasons(
        source.status === 'unsupported' ? source.reason : source.unsupportedReason,
        target.status === 'unsupported' ? target.reason : target.unsupportedReason,
      );
      append({
        code: 'unsupported-syntax',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        ...(reason !== undefined ? { reason } : {}),
      });
    }

    if (sourceUnavailable || targetUnavailable || sourceUnsupported || targetUnsupported) {
      continue;
    }

    const sourceNames = [...source.arguments.keys()].sort(compareStrings);
    const targetNames = [...target.arguments.keys()].sort(compareStrings);

    for (const argument of sourceNames) {
      if (!target.arguments.has(argument)) {
        append({
          code: 'missing-argument',
          messageId,
          sourceLocation: source.location,
          targetLocation: target.location,
          argument,
          sourceKinds: sortedKinds(source.arguments.get(argument)!),
        });
      }
    }

    for (const argument of targetNames) {
      if (!source.arguments.has(argument)) {
        append({
          code: 'added-argument',
          messageId,
          sourceLocation: source.location,
          targetLocation: target.location,
          argument,
          targetKinds: sortedKinds(target.arguments.get(argument)!),
        });
      }
    }

    for (const argument of sourceNames) {
      const targetKinds = target.arguments.get(argument);
      if (!targetKinds) continue;
      const sourceKinds = source.arguments.get(argument)!;
      if (!sameKinds(sourceKinds, targetKinds)) {
        append({
          code: 'argument-kind-changed',
          messageId,
          sourceLocation: source.location,
          targetLocation: target.location,
          argument,
          sourceKinds: sortedKinds(sourceKinds),
          targetKinds: sortedKinds(targetKinds),
        });
      }
    }
  }

  return {
    targetLocale,
    validatorVersion: FORMATJS_PLACEHOLDER_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
