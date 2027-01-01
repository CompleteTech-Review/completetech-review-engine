/** Offline comparison of caller-normalized protobuf file import inventories. */
export const PROTOBUF_PUBLIC_IMPORTS_VERSION = '1.0.0';

export type ProtobufPublicImportInventoryStatus = 'complete' | 'incomplete' | 'unknown';
export interface ProtobufPublicImportSource {
  readonly file: string;
  readonly line: number;
}
export interface ProtobufPublicImportFile {
  readonly path: string;
  readonly imports: readonly string[];
  readonly publicImports: readonly string[];
  readonly source?: ProtobufPublicImportSource;
}
export interface ProtobufPublicDefinition {
  readonly id: string;
  readonly path: string;
  readonly source?: ProtobufPublicImportSource;
}
export interface ProtobufPublicImportInventory {
  readonly status: ProtobufPublicImportInventoryStatus;
  readonly revision: string;
  readonly files: readonly ProtobufPublicImportFile[];
  readonly definitions: readonly ProtobufPublicDefinition[];
  readonly entries: readonly string[];
}
export type ProtobufPublicImportDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'lost-public-import';
      readonly targetId: string;
      readonly previousPath: string;
      readonly entryPath: string;
      readonly beforeSource?: ProtobufPublicImportSource;
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufPublicImportResult {
  readonly validatorVersion: typeof PROTOBUF_PUBLIC_IMPORTS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly revisions: { readonly before: string; readonly after: string };
  readonly diagnostics: readonly ProtobufPublicImportDiagnostic[];
}

interface NormalizedDefinition {
  id: string;
  path: string;
  source?: ProtobufPublicImportSource;
}
interface NormalizedFile {
  path: string;
  imports: Set<string>;
  publicImports: Set<string>;
  source?: ProtobufPublicImportSource;
}
interface NormalizedInventory {
  status: ProtobufPublicImportInventoryStatus;
  revision: string;
  files: Map<string, NormalizedFile>;
  definitions: Map<string, NormalizedDefinition>;
  entries: Set<string>;
}

const MAX_FILES = 1000;
const MAX_EDGES = 10000;
const MAX_DEFINITIONS = 1000;
const MAX_PATH = 512;
const PATH_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const REVISION_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function path(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH ||
    !PATH_RE.test(value)
  )
    return invalid();
  return value;
}
function source(value: unknown): ProtobufPublicImportSource | undefined {
  if (value === undefined) return undefined;
  if (
    !plain(value) ||
    typeof value.file !== 'string' ||
    value.file.length > MAX_PATH ||
    !PATH_RE.test(value.file) ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    return invalid();
  return { file: value.file, line: value.line };
}
function pathList(value: unknown): Set<string> {
  if (!Array.isArray(value)) return invalid();
  const result = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return invalid();
    const item = path(value[i]);
    if (result.has(item)) return invalid();
    result.add(item);
  }
  return result;
}
function normalize(raw: unknown): NormalizedInventory {
  if (!plain(raw)) return invalid();
  const { status, revision, files, definitions, entries } = raw;
  if (
    (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') ||
    typeof revision !== 'string' ||
    !REVISION_RE.test(revision) ||
    !Array.isArray(files) ||
    files.length > MAX_FILES ||
    !Array.isArray(definitions) ||
    definitions.length > MAX_DEFINITIONS
  )
    return invalid();
  const fileMap = new Map<string, NormalizedFile>();
  let edges = 0;
  for (let i = 0; i < files.length; i++) {
    if (!(i in files) || !plain(files[i])) return invalid();
    const rawFile = files[i];
    const filePath = path(rawFile.path);
    if (fileMap.has(filePath)) return invalid();
    const imports = pathList(rawFile.imports);
    const publicImports = pathList(rawFile.publicImports);
    for (const target of publicImports) if (!imports.has(target)) return invalid();
    edges += imports.size;
    if (edges > MAX_EDGES) return invalid();
    const cleanSource = source(rawFile.source);
    fileMap.set(filePath, {
      path: filePath,
      imports,
      publicImports,
      ...(cleanSource ? { source: cleanSource } : {}),
    });
  }
  for (const f of fileMap.values())
    for (const target of f.imports) if (!fileMap.has(target)) return invalid();
  const definitionMap = new Map<string, NormalizedDefinition>();
  for (let i = 0; i < definitions.length; i++) {
    if (!(i in definitions) || !plain(definitions[i])) return invalid();
    const rawDefinition = definitions[i];
    if (
      typeof rawDefinition.id !== 'string' ||
      !ID_RE.test(rawDefinition.id) ||
      definitionMap.has(rawDefinition.id)
    )
      return invalid();
    const definitionPath = path(rawDefinition.path);
    if (!fileMap.has(definitionPath)) return invalid();
    const cleanSource = source(rawDefinition.source);
    definitionMap.set(rawDefinition.id, {
      id: rawDefinition.id,
      path: definitionPath,
      ...(cleanSource ? { source: cleanSource } : {}),
    });
  }
  const entrySet = pathList(entries);
  for (const entry of entrySet) if (!fileMap.has(entry)) return invalid();
  return { status, revision, files: fileMap, definitions: definitionMap, entries: entrySet };
}

function visibleDefinitions(inventory: NormalizedInventory, entry: string): Set<string> {
  const visited = new Set<string>();
  const pending = [...(inventory.files.get(entry)?.publicImports ?? [])].sort(compare).reverse();
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const currentFile = inventory.files.get(current)!;
    for (const target of [...currentFile.publicImports].sort(compare).reverse())
      if (!visited.has(target)) pending.push(target);
  }
  const ids = new Set<string>();
  for (const definition of inventory.definitions.values())
    if (visited.has(definition.path)) ids.add(definition.id);
  return ids;
}

/** Inputs must be authenticated and bound to the intended revisions by the caller. */
export function diffProtobufPublicImports(input: {
  readonly before: ProtobufPublicImportInventory;
  readonly after: ProtobufPublicImportInventory;
}): ProtobufPublicImportResult {
  if (!plain(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: ProtobufPublicImportDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  if (before.status === 'complete' && after.status === 'complete') {
    const entries = [...before.entries].filter((entry) => after.entries.has(entry)).sort(compare);
    const beforeVisible = new Map<string, string>();
    const afterVisible = new Set<string>();
    for (const entry of entries) {
      for (const id of visibleDefinitions(before, entry))
        if (!beforeVisible.has(id)) beforeVisible.set(id, entry);
      for (const id of visibleDefinitions(after, entry)) afterVisible.add(id);
    }
    for (const [id, entryPath] of [...beforeVisible].sort(([a], [b]) => compare(a, b))) {
      if (!afterVisible.has(id)) {
        const definition = before.definitions.get(id)!;
        diagnostics.push({
          code: 'lost-public-import',
          targetId: id,
          previousPath: definition.path,
          entryPath,
          ...(definition.source ? { beforeSource: definition.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
    diagnostics.sort((a, b) =>
      a.code === 'lost-public-import' && b.code === 'lost-public-import'
        ? compare(a.previousPath, b.previousPath) ||
          compare(a.targetId, b.targetId) ||
          compare(a.entryPath, b.entryPath)
        : a.code === 'lost-public-import'
          ? 1
          : b.code === 'lost-public-import'
            ? -1
            : compare(a.side, b.side),
    );
  }
  return {
    validatorVersion: PROTOBUF_PUBLIC_IMPORTS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    revisions: { before: before.revision, after: after.revision },
    diagnostics,
  };
}
