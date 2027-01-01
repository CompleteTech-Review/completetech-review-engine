/** Offline parity check for active ICU pound signs in already parsed messages. */

export const ICU_POUND_PARITY_VERSION = '1.0.0';

interface IcuPoundLimits {
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly maxBranchesPerArgument: number;
  readonly maxArgumentsPerList: number;
  readonly maxNameLength: number;
  readonly maxSelectorLength: number;
}

export const ICU_POUND_PARITY_LIMITS: IcuPoundLimits = {
  maxNodes: 50_000,
  maxDepth: 16,
  maxBranchesPerArgument: 64,
  maxArgumentsPerList: 1_000,
  maxNameLength: 1_024,
  maxSelectorLength: 256,
} as const;

export interface IcuPoundBranch {
  readonly selector: string;
  /** Active # tokens directly in this branch's text, excluding nested arguments. */
  readonly poundCount: number;
  readonly arguments: readonly IcuPoundArgument[];
}

export interface IcuPoundArgument {
  readonly name: string;
  readonly kind:
    'argument' | 'number' | 'date' | 'time' | 'plural' | 'select' | 'selectordinal' | string;
  readonly branches?: readonly IcuPoundBranch[];
}

export interface IcuPoundMessage {
  readonly arguments: readonly IcuPoundArgument[];
}

export interface IcuPoundDiagnostic {
  readonly code: 'lost-pound';
  readonly pluralArgument: string;
  readonly selector: string;
  readonly sourceCount: number;
  readonly targetCount: number;
}

interface RecordCount {
  readonly pluralArgument: string;
  readonly selector: string;
  count: number;
}

const UNSUPPORTED_STRUCTURE = Symbol('unsupported structure');

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function collect(message: IcuPoundMessage, limits: IcuPoundLimits): Map<string, RecordCount> {
  if (!plain(message)) throw new Error('invalid input');
  const records = new Map<string, RecordCount>();
  const seen = new Set<object>([message]);
  let nodes = 0;

  const walk = (
    rawList: unknown,
    path: readonly string[],
    owner?: {
      readonly key: string;
      readonly pathLength: number;
      readonly argument: string;
      readonly selector: string;
    },
    depth = 0,
  ): void => {
    if (depth > limits.maxDepth) throw new Error('resource limit');
    dense(rawList);
    if (rawList.length > limits.maxArgumentsPerList) throw new Error('resource limit');
    const occurrences = new Map<string, number>();
    for (let index = 0; index < rawList.length; index++) {
      const raw = rawList[index];
      if (++nodes > limits.maxNodes) throw new Error('resource limit');
      if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
      seen.add(raw);
      if (
        typeof raw.name !== 'string' ||
        raw.name.length > limits.maxNameLength ||
        typeof raw.kind !== 'string'
      ) {
        throw new Error('invalid input');
      }
      const kind = raw.kind;
      const identity = `${kind}:${raw.name}`;
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      const nodePath = [...path, `${identity}:${occurrence}`];
      if (raw.branches === undefined) continue;
      dense(raw.branches);
      if (raw.branches.length > limits.maxBranchesPerArgument) throw new Error('resource limit');
      if (!['plural', 'select', 'selectordinal'].includes(kind)) {
        if (raw.branches.length !== 0) throw UNSUPPORTED_STRUCTURE;
        continue;
      }
      for (let branchIndex = 0; branchIndex < raw.branches.length; branchIndex++) {
        const rawBranch = raw.branches[branchIndex];
        if (++nodes > limits.maxNodes) throw new Error('resource limit');
        if (!plain(rawBranch) || seen.has(rawBranch)) throw new Error('invalid input');
        seen.add(rawBranch);
        if (
          typeof rawBranch.selector !== 'string' ||
          rawBranch.selector.length > limits.maxSelectorLength ||
          !Number.isSafeInteger(rawBranch.poundCount) ||
          (rawBranch.poundCount as number) < 0
        ) {
          throw new Error('invalid input');
        }
        const selector = rawBranch.selector;
        const branchPath = [...nodePath, selector];
        let nextOwner = owner;
        if (kind === 'plural' || kind === 'selectordinal') {
          const key = JSON.stringify([nodePath, selector, []]);
          const record: RecordCount = {
            pluralArgument: raw.name,
            selector,
            count: rawBranch.poundCount as number,
          };
          records.set(key, record);
          nextOwner = { key, pathLength: branchPath.length, argument: raw.name, selector };
        } else if (owner) {
          const key = JSON.stringify([owner.key, branchPath.slice(owner.pathLength)]);
          const record = records.get(key) ?? {
            pluralArgument: owner.argument,
            selector: owner.selector,
            count: 0,
          };
          record.count += rawBranch.poundCount as number;
          records.set(key, record);
        }
        walk(rawBranch.arguments, branchPath, nextOwner, depth + 1);
      }
    }
  };

  try {
    walk(message.arguments, []);
  } catch (error) {
    if (error === UNSUPPORTED_STRUCTURE) return new Map();
    throw error;
  }
  return records;
}

export function compareIcuPoundParity(
  source: IcuPoundMessage,
  target: IcuPoundMessage,
  overrides: {
    readonly maxNodes?: number;
    readonly maxDepth?: number;
    readonly maxBranchesPerArgument?: number;
    readonly maxArgumentsPerList?: number;
    readonly maxNameLength?: number;
    readonly maxSelectorLength?: number;
  } = {},
): IcuPoundDiagnostic[] {
  const limits = { ...ICU_POUND_PARITY_LIMITS, ...overrides };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid input');
  }
  const sourceRecords = collect(source, limits);
  const targetRecords = collect(target, limits);
  const diagnostics: IcuPoundDiagnostic[] = [];
  for (const [key, sourceRecord] of sourceRecords) {
    const targetRecord = targetRecords.get(key);
    if (targetRecord && sourceRecord.count > targetRecord.count) {
      diagnostics.push({
        code: 'lost-pound',
        pluralArgument: sourceRecord.pluralArgument,
        selector: sourceRecord.selector,
        sourceCount: sourceRecord.count,
        targetCount: targetRecord.count,
      });
    }
  }
  return diagnostics;
}
