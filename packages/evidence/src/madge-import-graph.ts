import type { ImportModule } from './import-cycle-delta.js';

const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;

export interface MadgeImportSnapshotInput {
  /** Decoded Madge adjacency map. Keys with empty arrays are isolated modules. */
  readonly adjacency: Readonly<Record<string, readonly string[]>>;
  /** Version selected by the caller's pinned tool configuration. */
  readonly toolVersion: string;
  /** Full Git object ID for the repository snapshot. */
  readonly revision: string;
  /** False means extraction was truncated and cannot support a complete comparison. */
  readonly complete: boolean;
}

export interface MadgeImportSnapshot {
  readonly modules: readonly ImportModule[];
  readonly toolVersion: string;
  readonly revision: string;
  readonly source: 'static_tool';
}

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validModule(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Adapts decoded Madge output; it does not execute Madge or resolve imports. */
export function normalizeMadgeImportGraph(input: MadgeImportSnapshotInput): MadgeImportSnapshot {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    input.complete !== true ||
    !validText(input.toolVersion, 128) ||
    !/^[A-Za-z0-9][A-Za-z0-9@.+_-]*$/.test(input.toolVersion) ||
    typeof input.revision !== 'string' ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(input.revision)
  )
    throw new Error('invalid Madge import graph');

  const adjacency = input.adjacency;
  if (!adjacency || typeof adjacency !== 'object' || Array.isArray(adjacency))
    throw new Error('invalid Madge import graph');
  const names = Object.keys(adjacency);
  if (names.length > MODULE_LIMIT || names.some((name) => !validModule(name)))
    throw new Error('invalid Madge import graph');

  let edgeCount = 0;
  const known = new Set(names);
  const modules: ImportModule[] = names.map((module) => {
    const imports = adjacency[module];
    if (!Array.isArray(imports)) throw new Error('invalid Madge import graph');
    edgeCount += imports.length;
    if (edgeCount > EDGE_LIMIT) throw new Error('invalid Madge import graph');
    const targets: string[] = [];
    for (let index = 0; index < imports.length; index++) {
      const target: unknown = imports[index];
      if (!validModule(target)) throw new Error('invalid Madge import graph');
      if (!known.has(target)) throw new Error('incomplete Madge import graph');
      targets.push(target);
    }
    return { module, imports: targets };
  });

  modules.sort((left, right) =>
    left.module < right.module ? -1 : left.module > right.module ? 1 : 0,
  );
  return {
    modules,
    toolVersion: input.toolVersion,
    revision: input.revision,
    source: 'static_tool',
  };
}
