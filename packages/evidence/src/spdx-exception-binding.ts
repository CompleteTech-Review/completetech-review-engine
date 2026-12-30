import {
  normalizeLicenseObservations,
  type LicenseTree,
} from './license-expression-normalization.js';

/** Offline comparison of WITH bindings in bounded, normalized SPDX expressions. */
export const SPDX_EXCEPTION_BINDING_VERSION = '1.0.0';

const MAX_CANONICAL_NODES = 1_024;

export interface SpdxExceptionBindingObservation {
  readonly file: string;
  readonly expression: string;
}

export interface SpdxExceptionBindingInventory {
  readonly observations: readonly SpdxExceptionBindingObservation[];
  readonly knownLicenses: readonly string[];
  readonly knownExceptions: readonly string[];
  readonly provenance: {
    readonly origin: 'executed' | 'caller_claimed' | 'model_inferred';
    readonly tool: string;
    readonly version: string;
  };
}

export interface SpdxExceptionBindingInput {
  readonly before: SpdxExceptionBindingInventory;
  readonly after: SpdxExceptionBindingInventory;
}

export interface SpdxExceptionBindingChange {
  readonly file: string;
  readonly license: string;
  readonly exception: string;
  readonly beforeCount: number;
  readonly afterCount: number;
}

export interface SpdxExceptionBindingResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly changes: readonly SpdxExceptionBindingChange[];
  readonly inconclusiveFiles: readonly string[];
}

interface Counts {
  readonly licenses: Map<string, number>;
  readonly exceptions: Map<string, number>;
  readonly pairs: Map<string, { license: string; exception: string; count: number }>;
}

function add(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function countExpression(root: LicenseTree): Counts | undefined {
  const licenses = new Map<string, number>();
  const exceptions = new Map<string, number>();
  const pairs = new Map<string, { license: string; exception: string; count: number }>();
  const stack: LicenseTree[] = [root];
  let count = 0;
  while (stack.length) {
    const item = stack.pop()!;
    if (++count > MAX_CANONICAL_NODES) return undefined;
    if (item.type === 'license') {
      add(licenses, item.id);
    } else if (item.type === 'with' && item.license.type === 'license') {
      add(licenses, item.license.id);
      add(exceptions, item.exception);
      const key = JSON.stringify([item.license.id, item.exception]);
      const previous = pairs.get(key);
      pairs.set(key, {
        license: item.license.id,
        exception: item.exception,
        count: (previous?.count ?? 0) + 1,
      });
    } else if (item.type === 'and' || item.type === 'or') {
      stack.push(item.left, item.right);
    } else return undefined;
  }
  return { licenses, exceptions, pairs };
}

function sameCounts(left: Map<string, number>, right: Map<string, number>): boolean {
  return left.size === right.size && [...left].every(([key, value]) => right.get(key) === value);
}

function index(inventory: SpdxExceptionBindingInventory): {
  values: Map<string, Counts>;
  invalid: Set<string>;
} {
  const normalized = normalizeLicenseObservations({
    observations: inventory.observations.map(({ file, expression }) => ({
      name: file,
      version: '1',
      expression,
    })),
    knownLicenses: inventory.knownLicenses,
    knownExceptions: inventory.knownExceptions,
    provenance: inventory.provenance,
  });
  const values = new Map<string, Counts>();
  const invalid = new Set<string>();
  for (const observation of normalized.packages) {
    const file = observation.name;
    if (observation.status !== 'normalized' || !observation.tree) {
      invalid.add(file);
      values.delete(file);
      continue;
    }
    const counted = countExpression(observation.tree);
    if (!counted || invalid.has(file)) {
      invalid.add(file);
      values.delete(file);
      continue;
    }
    const existing = values.get(file);
    const pairCounts = (counts: Counts) =>
      new Map([...counts.pairs].map(([key, pair]) => [key, pair.count]));
    if (
      existing &&
      (!sameCounts(existing.licenses, counted.licenses) ||
        !sameCounts(existing.exceptions, counted.exceptions) ||
        !sameCounts(pairCounts(existing), pairCounts(counted)))
    ) {
      invalid.add(file);
      values.delete(file);
    } else if (!existing) values.set(file, counted);
  }
  return { values, invalid };
}

/** Reports file-attributed WITH pair count changes when token inventories match. */
export function compareSpdxExceptionBindings(input: SpdxExceptionBindingInput): SpdxExceptionBindingResult {
  const before = index(input.before);
  const after = index(input.after);
  const files = [
    ...new Set([...before.values.keys(), ...after.values.keys(), ...before.invalid, ...after.invalid]),
  ].sort();
  const changes: SpdxExceptionBindingChange[] = [];
  const inconclusiveFiles: string[] = [];
  for (const file of files) {
    const left = before.values.get(file);
    const right = after.values.get(file);
    if (before.invalid.has(file) || after.invalid.has(file) || !left || !right) {
      if (
        before.values.has(file) ||
        after.values.has(file) ||
        before.invalid.has(file) ||
        after.invalid.has(file)
      ) {
        inconclusiveFiles.push(file);
      }
      continue;
    }
    if (!sameCounts(left.licenses, right.licenses) || !sameCounts(left.exceptions, right.exceptions)) {
      inconclusiveFiles.push(file);
      continue;
    }
    const keys = [...new Set([...left.pairs.keys(), ...right.pairs.keys()])].sort();
    for (const key of keys) {
      const oldPair = left.pairs.get(key);
      const newPair = right.pairs.get(key);
      const beforeCount = oldPair?.count ?? 0;
      const afterCount = newPair?.count ?? 0;
      if (beforeCount !== afterCount) {
        const pair = oldPair ?? newPair!;
        changes.push({
          file,
          license: pair.license,
          exception: pair.exception,
          beforeCount,
          afterCount,
        });
      }
    }
  }
  return {
    validatorVersion: SPDX_EXCEPTION_BINDING_VERSION,
    status: inconclusiveFiles.length ? 'inconclusive' : 'compared',
    changes,
    inconclusiveFiles,
  };
}
