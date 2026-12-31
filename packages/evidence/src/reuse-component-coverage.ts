import type { ReuseFileCoverageResult, ReuseFileStatus } from './reuse-file-coverage.js';

/** Offline join from REUSE file coverage to an explicitly supplied component map. */
export const REUSE_COMPONENT_COVERAGE_VERSION = '1.0.0' as const;

const MAX_COMPONENTS = 1_000;
const MAX_ASSIGNMENTS = 10_000;
const MAX_NAME_LENGTH = 256;
const MAX_PATH_LENGTH = 1_024;
const MAX_DIAGNOSTICS = 200;

export interface ReuseComponentInventoryEntry {
  readonly component: string;
  readonly files: readonly string[];
}

export interface ReuseComponentCoverageInput {
  readonly coverage: ReuseFileCoverageResult;
  readonly components: readonly ReuseComponentInventoryEntry[];
}

export interface ReuseComponentFileEntry {
  readonly component: string;
  readonly path: string;
  readonly inReuseInventory: boolean;
  readonly observed: boolean;
  readonly status: ReuseFileStatus | 'outside_reuse_inventory';
  readonly missing: readonly ('license' | 'copyright')[];
}

export interface ReuseComponentSummary {
  readonly componentCount: number;
  readonly componentAssignments: number;
  readonly uniqueMappedFiles: number;
  readonly sharedFiles: number;
  readonly unmappedReuseFiles: number;
  readonly outsideReuseInventoryFiles: number;
  readonly coveredFiles: number;
  readonly missingLicenseFiles: number;
  readonly missingCopyrightFiles: number;
  readonly missingBothFiles: number;
  readonly unobservedIncompleteFiles: number;
}

export interface ReuseComponentDiagnostic {
  readonly code: 'reuse-file-unmapped' | 'component-file-outside-reuse-inventory';
  readonly path: string;
  readonly component?: string;
}

export interface ReuseComponentCoverageResult {
  readonly validatorVersion: typeof REUSE_COMPONENT_COVERAGE_VERSION;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly complete: boolean;
  readonly summary: ReuseComponentSummary;
  readonly components: readonly { readonly component: string; readonly files: number }[];
  readonly files: readonly ReuseComponentFileEntry[];
  readonly diagnostics: readonly ReuseComponentDiagnostic[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

export class ReuseComponentCoverageError extends Error {
  readonly code:
    | 'invalid-input'
    | 'resource-limit'
    | 'invalid-component'
    | 'duplicate-component'
    | 'duplicate-assignment';

  constructor(code: ReuseComponentCoverageError['code'], message: string) {
    super(message);
    this.name = 'ReuseComponentCoverageError';
    this.code = code;
  }
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_PATH_LENGTH &&
  value === value.trim() &&
  !value.includes('\\') &&
  !hasControlChar(value) &&
  !value.startsWith('/') &&
  !value.endsWith('/') &&
  !/^[A-Za-z]:/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/** Joins a completed REUSE file result to a caller-owned component inventory. */
export function evaluateReuseComponentCoverage(
  input: ReuseComponentCoverageInput,
): ReuseComponentCoverageResult {
  if (!input || typeof input !== 'object' || !input.coverage || !Array.isArray(input.components)) {
    throw new ReuseComponentCoverageError('invalid-input', 'Invalid component coverage input');
  }
  if (input.components.length > MAX_COMPONENTS) {
    throw new ReuseComponentCoverageError('resource-limit', 'Component count exceeds limit');
  }
  const coverageByPath = new Map(input.coverage.files.map((entry) => [entry.path, entry]));
  const componentNames = new Set<string>();
  const assignments = new Set<string>();
  const assignmentCounts = new Map<string, number>();
  let assignmentTotal = 0;
  const componentFiles: { component: string; path: string }[] = [];

  for (let index = 0; index < input.components.length; index++) {
    if (!Object.hasOwn(input.components, index)) {
      throw new ReuseComponentCoverageError('invalid-input', 'Invalid component entry');
    }
    const entry = input.components[index];
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.component !== 'string' ||
      entry.component.length === 0 ||
      entry.component.length > MAX_NAME_LENGTH ||
      entry.component !== entry.component.trim() ||
      hasControlChar(entry.component) ||
      !Array.isArray(entry.files)
    ) {
      throw new ReuseComponentCoverageError('invalid-component', 'Invalid component entry');
    }
    if (componentNames.has(entry.component)) {
      throw new ReuseComponentCoverageError('duplicate-component', 'Duplicate component name');
    }
    componentNames.add(entry.component);
    if (entry.files.length > MAX_ASSIGNMENTS - assignmentTotal) {
      throw new ReuseComponentCoverageError('resource-limit', 'Component assignments exceed limit');
    }
    for (let fileIndex = 0; fileIndex < entry.files.length; fileIndex++) {
      if (!Object.hasOwn(entry.files, fileIndex)) {
        throw new ReuseComponentCoverageError('invalid-input', 'Invalid component file');
      }
      const path = entry.files[fileIndex];
      if (!validPath(path))
        throw new ReuseComponentCoverageError('invalid-component', 'Invalid component file path');
      const key = `${entry.component}\0${path}`;
      if (assignments.has(key)) {
        throw new ReuseComponentCoverageError(
          'duplicate-assignment',
          'Duplicate component file assignment',
        );
      }
      assignments.add(key);
      assignmentTotal++;
      assignmentCounts.set(path, (assignmentCounts.get(path) ?? 0) + 1);
      componentFiles.push({ component: entry.component, path });
    }
  }

  componentFiles.sort((a, b) => compare(a.component, b.component) || compare(a.path, b.path));
  const files: ReuseComponentFileEntry[] = componentFiles.map(({ component, path }) => {
    const covered = coverageByPath.get(path);
    return covered
      ? {
          component,
          path,
          inReuseInventory: true,
          observed: covered.observed,
          status: covered.status,
          missing: covered.missing,
        }
      : {
          component,
          path,
          inReuseInventory: false,
          observed: false,
          status: 'outside_reuse_inventory',
          missing: [],
        };
  });
  const mappedPaths = new Set(componentFiles.map(({ path }) => path));
  const diagnostics: ReuseComponentDiagnostic[] = [];
  for (const path of coverageByPath.keys()) {
    if (!mappedPaths.has(path)) diagnostics.push({ code: 'reuse-file-unmapped', path });
  }
  for (const { component, path } of componentFiles) {
    if (!coverageByPath.has(path))
      diagnostics.push({ code: 'component-file-outside-reuse-inventory', component, path });
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      compare(a.code, b.code) ||
      compare(a.component ?? '', b.component ?? ''),
  );

  const uniqueMapped = new Set(componentFiles.map(({ path }) => path));
  const summary: ReuseComponentSummary = {
    componentCount: componentNames.size,
    componentAssignments: assignmentTotal,
    uniqueMappedFiles: uniqueMapped.size,
    sharedFiles: [...assignmentCounts.values()].filter((count) => count > 1).length,
    unmappedReuseFiles: [...coverageByPath.keys()].filter((path) => !mappedPaths.has(path)).length,
    outsideReuseInventoryFiles: [...uniqueMapped].filter((path) => !coverageByPath.has(path))
      .length,
    coveredFiles: [...uniqueMapped].filter((path) => coverageByPath.get(path)?.status === 'covered')
      .length,
    missingLicenseFiles: [...uniqueMapped].filter(
      (path) => coverageByPath.get(path)?.status === 'missing_license',
    ).length,
    missingCopyrightFiles: [...uniqueMapped].filter(
      (path) => coverageByPath.get(path)?.status === 'missing_copyright',
    ).length,
    missingBothFiles: [...uniqueMapped].filter(
      (path) => coverageByPath.get(path)?.status === 'missing_license_and_copyright',
    ).length,
    unobservedIncompleteFiles: [...uniqueMapped].filter(
      (path) => coverageByPath.get(path)?.status === 'unobserved_incomplete',
    ).length,
  };
  const totalDiagnostics = diagnostics.length;
  return {
    validatorVersion: REUSE_COMPONENT_COVERAGE_VERSION,
    evidenceLevel: input.coverage.evidenceLevel,
    complete: input.coverage.complete,
    summary,
    components: [...componentNames].sort(compare).map((component) => ({
      component,
      files: componentFiles.filter((file) => file.component === component).length,
    })),
    files,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    totalDiagnostics,
    diagnosticsTruncated: totalDiagnostics > MAX_DIAGNOSTICS,
  };
}
