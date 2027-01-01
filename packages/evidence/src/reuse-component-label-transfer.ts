import { ReuseCoverageError, type ReuseToolProvenance } from './reuse-file-coverage.js';

export const REUSE_COMPONENT_LABEL_TRANSFER_VERSION = '1.0.0' as const;

const MAX_FILES = 10_000;
const MAX_COMPONENTS = 1_000;
const MAX_ASSIGNMENTS = 10_000;
const MAX_DECLARATIONS = 5_000;
const MAX_MATCHES = 20_000;
const MAX_PATH_LENGTH = 1_024;
const MAX_ID_LENGTH = 256;
const MAX_TEXT_UNITS = 1_000_000;
const MAX_DIAGNOSTICS = 200;

interface FileIdentity {
  readonly packageId: string;
  readonly path: string;
  /** Caller-supplied revision identity. Changes when the file contents change. */
  readonly fileId: string;
}

type DeclarationReference = { readonly id: string } & (
  { readonly scope: 'repository' } | { readonly scope: 'component'; readonly component: string }
);

export type ReuseScopedDeclaration = DeclarationReference & {
  readonly packageId: string;
  /** Exact package-relative matches, before applying the component filter. */
  readonly matchedPaths: readonly string[];
};

export interface ReuseComponentLabelSnapshot {
  readonly complete: boolean;
  readonly provenance: ReuseToolProvenance;
  readonly files: readonly (FileIdentity & { readonly components: readonly string[] })[];
  readonly declarations: readonly ReuseScopedDeclaration[];
}

export interface ReuseComponentLabelTransferInput {
  readonly before: ReuseComponentLabelSnapshot;
  readonly after: ReuseComponentLabelSnapshot;
}

interface Coverage {
  readonly components: readonly string[];
  readonly declarations: readonly DeclarationReference[];
}

interface Transfer extends FileIdentity {
  readonly before: Coverage | null;
  readonly after: Coverage | null;
}

type Status = 'newly_uncovered' | 'still_covered' | 'previously_uncovered' | 'uncertain';
type DiagnosticCode = 'component-transfer-uncovered' | 'partial-inventory' | 'unknown-assignment';

export interface ReuseComponentLabelTransferResult {
  readonly validatorVersion: typeof REUSE_COMPONENT_LABEL_TRANSFER_VERSION;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly provenance: {
    readonly before: ReuseToolProvenance;
    readonly after: ReuseToolProvenance;
  };
  readonly complete: boolean;
  readonly summary: {
    readonly beforeComplete: boolean;
    readonly afterComplete: boolean;
    readonly newlyUncoveredFiles: number;
    readonly stillCoveredFiles: number;
    readonly previouslyUncoveredFiles: number;
    readonly uncertainFiles: number;
  };
  readonly files: readonly (Transfer & { readonly status: Status })[];
  readonly diagnostics: readonly (Transfer & { readonly code: DiagnosticCode })[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

function requireRecord(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReuseCoverageError('invalid-input', 'Invalid transfer record');
  }
}

function limitExceeded(): never {
  throw new ReuseCoverageError('resource-limit', 'REUSE transfer inventory exceeds limit');
}

function* entries<T>(values: readonly T[], limit: number): Generator<T> {
  if (!Array.isArray(values)) throw new ReuseCoverageError('invalid-input', 'Expected an array');
  const count = values.length;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ReuseCoverageError('invalid-input', 'Invalid array length');
  }
  if (count > limit) limitExceeded();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(values, i)) throw new ReuseCoverageError('invalid-input', 'Sparse array');
    yield values[i]!;
  }
}

function validText(value: unknown, limit: number): value is string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > limit ||
    value !== value.trim()
  ) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 32 || unit === 127) return false;
  }
  return true;
}

function readProvenance(value: ReuseToolProvenance): ReuseToolProvenance {
  if (value && typeof value === 'object') {
    const { origin, tool, version } = value;
    if (
      (origin === 'executed' || origin === 'caller_claimed' || origin === 'model_inferred') &&
      validText(tool, MAX_ID_LENGTH) &&
      validText(version, MAX_ID_LENGTH)
    ) {
      return { origin, tool, version };
    }
  }
  throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
}

interface CapturedFile extends FileIdentity {
  readonly components: Set<string>;
  readonly declarations: DeclarationReference[];
}

// Both parts reject controls, so the separator is unambiguous and preserves tuple order.
const key = (packageId: string, local: string) => packageId + '\0' + local;

function readSnapshot(snapshot: ReuseComponentLabelSnapshot, budget: { remaining: number }) {
  requireRecord(snapshot);
  const { complete, files, declarations } = snapshot;
  const provenance = readProvenance(snapshot.provenance);
  if (typeof complete !== 'boolean') {
    throw new ReuseCoverageError('invalid-input', 'Invalid inventory completeness');
  }

  function charge(text: string): string {
    budget.remaining -= text.length;
    if (budget.remaining < 0) limitExceeded();
    return text;
  }
  function readId(value: string): string {
    if (!validText(value, MAX_ID_LENGTH)) {
      throw new ReuseCoverageError('invalid-input', 'Invalid transfer identifier');
    }
    return charge(value);
  }
  function readPath(value: string): string {
    if (
      !validText(value, MAX_PATH_LENGTH) ||
      value.includes('\\') ||
      /^[A-Za-z]:/.test(value) ||
      value.split('/').some((part) => part === '' || part === '.' || part === '..')
    ) {
      throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    }
    return charge(value);
  }

  const components = new Set<string>();
  function readComponent(packageId: string, value: string): string {
    const name = readId(value);
    components.add(key(packageId, name));
    if (components.size > MAX_COMPONENTS) limitExceeded();
    return name;
  }

  const byPath = new Map<string, CapturedFile>();
  let assignments = 0;
  for (const file of entries(files, MAX_FILES)) {
    requireRecord(file);
    const packageId = readId(file.packageId);
    const path = readPath(file.path);
    const fileId = readId(file.fileId);
    const location = key(packageId, path);
    if (byPath.has(location)) {
      throw new ReuseCoverageError('duplicate-path', 'Duplicate path in package');
    }
    const membership = new Set<string>();
    for (const raw of entries(file.components, MAX_ASSIGNMENTS - assignments)) {
      const component = readComponent(packageId, raw);
      if (membership.has(component)) {
        throw new ReuseCoverageError('invalid-input', 'Duplicate component assignment');
      }
      membership.add(component);
      assignments++;
    }
    byPath.set(location, { packageId, path, fileId, components: membership, declarations: [] });
  }

  const ids = new Set<string>();
  let matches = 0;
  for (const declaration of entries(declarations, MAX_DECLARATIONS)) {
    requireRecord(declaration);
    const packageId = readId(declaration.packageId);
    const id = readId(declaration.id);
    const qualifiedId = key(packageId, id);
    if (ids.has(qualifiedId)) {
      throw new ReuseCoverageError('invalid-input', 'Duplicate declaration in package');
    }
    ids.add(qualifiedId);
    const scope = declaration.scope;
    let ref: DeclarationReference;
    if (scope === 'component') {
      ref = { id, scope, component: readComponent(packageId, declaration.component) };
    } else if (scope === 'repository' && !('component' in declaration)) {
      ref = { id, scope };
    } else {
      throw new ReuseCoverageError('invalid-input', 'Invalid declaration scope');
    }

    const seen = new Set<string>();
    for (const raw of entries(declaration.matchedPaths, MAX_MATCHES - matches)) {
      const path = readPath(raw);
      if (seen.has(path))
        throw new ReuseCoverageError('duplicate-path', 'Duplicate declaration match');
      seen.add(path);
      matches++;
      const file = byPath.get(key(packageId, path));
      if (file && (ref.scope === 'repository' || file.components.has(ref.component))) {
        file.declarations.push(ref);
      }
    }
  }
  return { complete, provenance, byPath };
}

function hasTransfer(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  // Shared memberships can survive, but a transfer must both leave and join a component.
  return [...left].some((name) => !right.has(name)) && [...right].some((name) => !left.has(name));
}

function coverage(file: CapturedFile | undefined): Coverage | null {
  if (!file) return null;
  return {
    components: [...file.components].sort(),
    declarations: file.declarations.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

/** Compare caller-normalized REUSE applicability without reading files or running tools. */
export function evaluateReuseComponentLabelTransfer(
  input: ReuseComponentLabelTransferInput,
): ReuseComponentLabelTransferResult {
  requireRecord(input);
  const budget = { remaining: MAX_TEXT_UNITS };
  const before = readSnapshot(input.before, budget);
  const after = readSnapshot(input.after, budget);
  const summary = {
    beforeComplete: before.complete,
    afterComplete: after.complete,
    newlyUncoveredFiles: 0,
    stillCoveredFiles: 0,
    previouslyUncoveredFiles: 0,
    uncertainFiles: 0,
  };
  const files: (Transfer & { status: Status })[] = [];
  const diagnostics: (Transfer & { code: DiagnosticCode })[] = [];
  let totalDiagnostics = 0;
  const locations = new Set([...before.byPath.keys(), ...after.byPath.keys()]);
  for (const location of [...locations].sort()) {
    const left = before.byPath.get(location);
    const right = after.byPath.get(location);
    if ((!left && before.complete) || (!right && after.complete)) continue;
    if (left && right && left.fileId !== right.fileId) continue;

    const { packageId, path, fileId } = left ?? right!;
    let status: Status;
    let code: DiagnosticCode | undefined;
    if (!before.complete || !after.complete || !left || !right) {
      status = 'uncertain';
      code = 'partial-inventory';
      summary.uncertainFiles++;
    } else if (!left.components.size || !right.components.size) {
      status = 'uncertain';
      code = 'unknown-assignment';
      summary.uncertainFiles++;
    } else {
      if (!hasTransfer(left.components, right.components)) continue;
      if (!left.declarations.length) {
        status = 'previously_uncovered';
        summary.previouslyUncoveredFiles++;
      } else if (right.declarations.length) {
        status = 'still_covered';
        summary.stillCoveredFiles++;
      } else {
        status = 'newly_uncovered';
        code = 'component-transfer-uncovered';
        summary.newlyUncoveredFiles++;
      }
    }
    const transfer = { packageId, path, fileId, before: coverage(left), after: coverage(right) };
    files.push({ ...transfer, status });
    if (code) {
      totalDiagnostics++;
      if (diagnostics.length < MAX_DIAGNOSTICS) diagnostics.push({ ...transfer, code });
    }
  }

  return {
    validatorVersion: REUSE_COMPONENT_LABEL_TRANSFER_VERSION,
    evidenceLevel:
      before.provenance.origin === 'executed' && after.provenance.origin === 'executed'
        ? 'static_tool'
        : 'model_inferred',
    provenance: { before: before.provenance, after: after.provenance },
    complete: before.complete && after.complete && summary.uncertainFiles === 0,
    summary,
    files,
    diagnostics,
    totalDiagnostics,
    diagnosticsTruncated: totalDiagnostics > diagnostics.length,
  };
}
