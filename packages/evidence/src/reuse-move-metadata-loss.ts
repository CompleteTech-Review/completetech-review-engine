import type {
  ReuseFileCoverageInput,
  ReuseProvenanceOrigin,
  ReuseToolProvenance,
} from './reuse-file-coverage.js';

export const REUSE_MOVE_METADATA_LOSS_VERSION = '1.0.0' as const;

const MAX_RENAMES = 10_000;
const MAX_DIAGNOSTICS = 200;

export interface ReuseRename {
  readonly from: string;
  readonly to: string;
}

export interface ReuseMoveMetadataLossInput {
  readonly before: ReuseFileCoverageInput;
  readonly after: ReuseFileCoverageInput;
  /** Trusted one-to-one identity assertions supplied by the caller. */
  readonly renames: readonly ReuseRename[];
}

export interface ReuseMoveMetadataLossDiagnostic {
  readonly code: 'license-coverage-lost' | 'copyright-coverage-lost' | 'unresolved-observation';
  readonly from: string;
  readonly to: string;
}

export interface ReuseMoveMetadataLossResult {
  readonly validatorVersion: typeof REUSE_MOVE_METADATA_LOSS_VERSION;
  readonly provenance: {
    readonly before: ReuseToolProvenance;
    readonly after: ReuseToolProvenance;
  };
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly beforeComplete: boolean;
  readonly afterComplete: boolean;
  readonly comparedMoves: number;
  readonly licenseCoverageLosses: number;
  readonly copyrightCoverageLosses: number;
  readonly unresolvedMoves: number;
  readonly diagnostics: readonly ReuseMoveMetadataLossDiagnostic[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

export class ReuseMoveMetadataLossError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReuseMoveMetadataLossError';
  }
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

const pathOk = (path: unknown): path is string =>
  typeof path === 'string' &&
  path.length > 0 &&
  path === path.trim() &&
  path.length <= 1024 &&
  !path.startsWith('/') &&
  !path.endsWith('/') &&
  !path.includes('\\') &&
  !hasControlChar(path) &&
  !/^[A-Za-z]:/.test(path) &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

function snapshot(input: ReuseFileCoverageInput): {
  inventory: Set<string>;
  observations: Map<string, { license: boolean; copyright: boolean }>;
} {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.observations)
  ) {
    throw new ReuseMoveMetadataLossError('invalid snapshot');
  }
  const inventory = new Set<string>();
  for (const path of input.inventory) {
    if (!pathOk(path) || inventory.has(path))
      throw new ReuseMoveMetadataLossError('invalid inventory');
    inventory.add(path);
  }
  const observations = new Map<string, { license: boolean; copyright: boolean }>();
  for (const row of input.observations) {
    if (
      !row ||
      typeof row !== 'object' ||
      !pathOk(row.path) ||
      typeof row.hasLicense !== 'boolean' ||
      typeof row.hasCopyright !== 'boolean' ||
      observations.has(row.path)
    )
      throw new ReuseMoveMetadataLossError('invalid observations');
    observations.set(row.path, { license: row.hasLicense, copyright: row.hasCopyright });
  }
  return { inventory, observations };
}

function provenanceOf(value: unknown): ReuseToolProvenance {
  if (!value || typeof value !== 'object')
    throw new ReuseMoveMetadataLossError('invalid provenance');
  const p = value as Record<string, unknown>;
  if (
    !['executed', 'caller_claimed', 'model_inferred'].includes(String(p.origin)) ||
    typeof p.tool !== 'string' ||
    !p.tool.trim() ||
    typeof p.version !== 'string' ||
    !p.version.trim()
  ) {
    throw new ReuseMoveMetadataLossError('invalid provenance');
  }
  return { origin: p.origin as ReuseProvenanceOrigin, tool: p.tool, version: p.version };
}

/** Compares effective REUSE flags for explicitly mapped moves; performs no scanning or legal interpretation. */
export function evaluateReuseMoveMetadataLoss(
  input: ReuseMoveMetadataLossInput,
): ReuseMoveMetadataLossResult {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.renames) ||
    input.renames.length > MAX_RENAMES
  ) {
    throw new ReuseMoveMetadataLossError('invalid rename map');
  }
  const beforeProvenance = provenanceOf(input.before?.provenance);
  const afterProvenance = provenanceOf(input.after?.provenance);
  if (
    beforeProvenance.tool !== afterProvenance.tool ||
    beforeProvenance.version !== afterProvenance.version
  ) {
    throw new ReuseMoveMetadataLossError('incompatible tool provenance');
  }
  const before = snapshot(input.before);
  const after = snapshot(input.after);
  const oldPaths = new Set<string>();
  const newPaths = new Set<string>();
  const renames: ReuseRename[] = [];
  for (const row of input.renames) {
    if (
      !row ||
      typeof row !== 'object' ||
      !pathOk(row.from) ||
      !pathOk(row.to) ||
      row.from === row.to ||
      !before.inventory.has(row.from) ||
      !after.inventory.has(row.to) ||
      oldPaths.has(row.from) ||
      newPaths.has(row.to)
    ) {
      throw new ReuseMoveMetadataLossError('conflicting rename map');
    }
    oldPaths.add(row.from);
    newPaths.add(row.to);
    renames.push({ from: row.from, to: row.to });
  }
  renames.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to));
  const diagnostics: ReuseMoveMetadataLossDiagnostic[] = [];
  let licenseCoverageLosses = 0;
  let copyrightCoverageLosses = 0;
  let unresolvedMoves = 0;
  for (const { from, to } of renames) {
    const old = before.observations.get(from);
    const next = after.observations.get(to);
    if (!old || !next) {
      unresolvedMoves++;
      diagnostics.push({ code: 'unresolved-observation', from, to });
      continue;
    }
    if (old.license && !next.license) {
      licenseCoverageLosses++;
      diagnostics.push({ code: 'license-coverage-lost', from, to });
    }
    if (old.copyright && !next.copyright) {
      copyrightCoverageLosses++;
      diagnostics.push({ code: 'copyright-coverage-lost', from, to });
    }
  }
  diagnostics.sort(
    (a, b) => compareText(a.from, b.from) || compareText(a.to, b.to) || compareText(a.code, b.code),
  );
  const provenance = { before: { ...beforeProvenance }, after: { ...afterProvenance } };
  const totalDiagnostics = diagnostics.length;
  return {
    validatorVersion: REUSE_MOVE_METADATA_LOSS_VERSION,
    provenance,
    evidenceLevel:
      beforeProvenance.origin === 'executed' && afterProvenance.origin === 'executed'
        ? 'static_tool'
        : 'model_inferred',
    beforeComplete: input.before.complete,
    afterComplete: input.after.complete,
    comparedMoves: renames.length - unresolvedMoves,
    licenseCoverageLosses,
    copyrightCoverageLosses,
    unresolvedMoves,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    totalDiagnostics,
    diagnosticsTruncated: totalDiagnostics > MAX_DIAGNOSTICS,
  };
}
