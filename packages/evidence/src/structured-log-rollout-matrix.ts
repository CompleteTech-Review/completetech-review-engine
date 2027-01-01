/**
 * Pure offline compatibility matrix for a staged structured log schema rollout.
 * Applies validateStructuredLogContract to all four combinations of paired before/after
 * contracts and distinct before/after normalized emission inventories.
 * Does not choose a deployment order, contact telemetry systems, or attest execution.
 */
import {
  validateStructuredLogContract,
  type NormalizedLogEvent,
  type STRUCTURED_LOG_VALIDATOR_VERSION,
  type StructuredLogDiagnostic,
} from './structured-log-contract.js';
import type { StructuredLogContractInventory } from './structured-log-schema-delta.js';

export const STRUCTURED_LOG_ROLLOUT_MATRIX_VERSION = '1.0.0';

export type StructuredLogRolloutInventoryName =
  'beforeContract' | 'afterContract' | 'beforeEmissions' | 'afterEmissions';

export type StructuredLogRolloutCellName =
  | 'beforeEmitterBeforeSchema'
  | 'beforeEmitterAfterSchema'
  | 'afterEmitterBeforeSchema'
  | 'afterEmitterAfterSchema';

export interface StructuredLogEmissionInventory {
  readonly complete: boolean;
  readonly events: readonly NormalizedLogEvent[];
}

export interface StructuredLogRolloutMatrixInput {
  readonly beforeContract: StructuredLogContractInventory;
  readonly afterContract: StructuredLogContractInventory;
  readonly beforeEmissions: StructuredLogEmissionInventory;
  readonly afterEmissions: StructuredLogEmissionInventory;
}

export interface StructuredLogRolloutCell {
  readonly contractVersion: string;
  readonly validatorVersion: typeof STRUCTURED_LOG_VALIDATOR_VERSION;
  readonly diagnostics: readonly StructuredLogDiagnostic[];
  readonly deterministicFailures: readonly StructuredLogDiagnostic[];
  readonly inconclusive: readonly StructuredLogDiagnostic[];
}

export interface StructuredLogRolloutMatrixResult {
  readonly version: typeof STRUCTURED_LOG_ROLLOUT_MATRIX_VERSION;
  readonly validatorVersion: typeof STRUCTURED_LOG_VALIDATOR_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly missingInventories: readonly StructuredLogRolloutInventoryName[];
  readonly cells: Readonly<Record<StructuredLogRolloutCellName, StructuredLogRolloutCell>>;
  readonly oldEmitterNewSchemaOnly: readonly StructuredLogDiagnostic[];
  readonly newEmitterOldSchemaOnly: readonly StructuredLogDiagnostic[];
  readonly sameVersionBeforeDefects: readonly StructuredLogDiagnostic[];
  readonly sameVersionAfterDefects: readonly StructuredLogDiagnostic[];
  readonly inconclusive: readonly StructuredLogDiagnostic[];
}

const DIAGNOSTIC_LIMIT = 20_000;

function fail(): never {
  throw new Error('invalid input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDiagnostics(a: StructuredLogDiagnostic, b: StructuredLogDiagnostic): number {
  return (
    compareStrings(a.location.path, b.location.path) ||
    a.location.line - b.location.line ||
    compareStrings(a.event, b.event) ||
    compareStrings(a.field ?? '', b.field ?? '') ||
    compareStrings(a.code, b.code)
  );
}

function diagnosticKey(diagnostic: StructuredLogDiagnostic): string {
  return JSON.stringify([
    diagnostic.event,
    diagnostic.location.path,
    diagnostic.location.line,
    diagnostic.field ?? null,
    diagnostic.code,
  ]);
}

function cloneDiagnostic(diagnostic: StructuredLogDiagnostic): StructuredLogDiagnostic {
  return {
    code: diagnostic.code,
    event: diagnostic.event,
    ...(diagnostic.field === undefined ? {} : { field: diagnostic.field }),
    location: { path: diagnostic.location.path, line: diagnostic.location.line },
  };
}

function partitionCell(
  result: ReturnType<typeof validateStructuredLogContract>,
): StructuredLogRolloutCell {
  if (result.diagnostics.length > DIAGNOSTIC_LIMIT) fail();
  const diagnostics: StructuredLogDiagnostic[] = [];
  const deterministicFailures: StructuredLogDiagnostic[] = [];
  const inconclusive: StructuredLogDiagnostic[] = [];

  for (const diagnostic of result.diagnostics) {
    const copy = cloneDiagnostic(diagnostic);
    diagnostics.push(copy);
    if (diagnostic.code === 'unknown-value') {
      inconclusive.push(copy);
    } else {
      deterministicFailures.push(copy);
    }
  }

  diagnostics.sort(compareDiagnostics);
  deterministicFailures.sort(compareDiagnostics);
  inconclusive.sort(compareDiagnostics);

  return {
    contractVersion: result.contractVersion,
    validatorVersion: result.validatorVersion,
    diagnostics,
    deterministicFailures,
    inconclusive,
  };
}

function uniqueSorted(
  lists: readonly (readonly StructuredLogDiagnostic[])[],
): StructuredLogDiagnostic[] {
  const seen = new Set<string>();
  const out: StructuredLogDiagnostic[] = [];
  for (const list of lists) {
    for (const diagnostic of list) {
      const key = diagnosticKey(diagnostic);
      if (seen.has(key)) continue;
      if (out.length >= DIAGNOSTIC_LIMIT) fail();
      seen.add(key);
      out.push(cloneDiagnostic(diagnostic));
    }
  }
  out.sort(compareDiagnostics);
  return out;
}

/**
 * Evaluates all four combinations of paired before/after contracts and distinct
 * before/after normalized emission inventories using validateStructuredLogContract.
 * Cross-version-only failures exclude deterministic diagnostics already present
 * for the same emitter under its own matching schema. Raw log values are never
 * returned or included in thrown errors.
 */
export function buildStructuredLogRolloutMatrix(
  input: StructuredLogRolloutMatrixInput,
): StructuredLogRolloutMatrixResult {
  if (
    !isPlainObject(input) ||
    !isPlainObject(input.beforeContract) ||
    typeof input.beforeContract.complete !== 'boolean' ||
    !isPlainObject(input.afterContract) ||
    typeof input.afterContract.complete !== 'boolean' ||
    !isPlainObject(input.beforeEmissions) ||
    typeof input.beforeEmissions.complete !== 'boolean' ||
    !Array.isArray(input.beforeEmissions.events) ||
    !isPlainObject(input.afterEmissions) ||
    typeof input.afterEmissions.complete !== 'boolean' ||
    !Array.isArray(input.afterEmissions.events)
  ) {
    fail();
  }

  // Validate all four combinations before checking completeness flags so malformed
  // or oversized inputs always fail with a generic error.
  const beforeEmitterBeforeSchema = partitionCell(
    validateStructuredLogContract(input.beforeContract.contract, input.beforeEmissions.events),
  );
  const beforeEmitterAfterSchema = partitionCell(
    validateStructuredLogContract(input.afterContract.contract, input.beforeEmissions.events),
  );
  const afterEmitterBeforeSchema = partitionCell(
    validateStructuredLogContract(input.beforeContract.contract, input.afterEmissions.events),
  );
  const afterEmitterAfterSchema = partitionCell(
    validateStructuredLogContract(input.afterContract.contract, input.afterEmissions.events),
  );

  const missingInventories: StructuredLogRolloutInventoryName[] = [];
  if (!input.beforeContract.complete) missingInventories.push('beforeContract');
  if (!input.afterContract.complete) missingInventories.push('afterContract');
  if (!input.beforeEmissions.complete) missingInventories.push('beforeEmissions');
  if (!input.afterEmissions.complete) missingInventories.push('afterEmissions');

  const cells: Readonly<Record<StructuredLogRolloutCellName, StructuredLogRolloutCell>> = {
    beforeEmitterBeforeSchema,
    beforeEmitterAfterSchema,
    afterEmitterBeforeSchema,
    afterEmitterAfterSchema,
  };

  if (missingInventories.length > 0) {
    const inconclusive = uniqueSorted([
      beforeEmitterBeforeSchema.diagnostics,
      beforeEmitterAfterSchema.diagnostics,
      afterEmitterBeforeSchema.diagnostics,
      afterEmitterAfterSchema.diagnostics,
    ]);
    return {
      version: STRUCTURED_LOG_ROLLOUT_MATRIX_VERSION,
      validatorVersion: afterEmitterAfterSchema.validatorVersion,
      beforeVersion: beforeEmitterBeforeSchema.contractVersion,
      afterVersion: afterEmitterAfterSchema.contractVersion,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      missingInventories,
      cells,
      oldEmitterNewSchemaOnly: [],
      newEmitterOldSchemaOnly: [],
      sameVersionBeforeDefects: [],
      sameVersionAfterDefects: [],
      inconclusive,
    };
  }

  const sameBeforeKeys = new Set(
    beforeEmitterBeforeSchema.deterministicFailures.map(diagnosticKey),
  );
  const sameAfterKeys = new Set(afterEmitterAfterSchema.deterministicFailures.map(diagnosticKey));

  const oldEmitterNewSchemaOnly = beforeEmitterAfterSchema.deterministicFailures
    .filter((diagnostic) => !sameBeforeKeys.has(diagnosticKey(diagnostic)))
    .map(cloneDiagnostic)
    .sort(compareDiagnostics);

  const newEmitterOldSchemaOnly = afterEmitterBeforeSchema.deterministicFailures
    .filter((diagnostic) => !sameAfterKeys.has(diagnosticKey(diagnostic)))
    .map(cloneDiagnostic)
    .sort(compareDiagnostics);

  const sameVersionBeforeDefects = beforeEmitterBeforeSchema.deterministicFailures
    .map(cloneDiagnostic)
    .sort(compareDiagnostics);

  const sameVersionAfterDefects = afterEmitterAfterSchema.deterministicFailures
    .map(cloneDiagnostic)
    .sort(compareDiagnostics);

  const inconclusive = uniqueSorted([
    beforeEmitterBeforeSchema.inconclusive,
    beforeEmitterAfterSchema.inconclusive,
    afterEmitterBeforeSchema.inconclusive,
    afterEmitterAfterSchema.inconclusive,
  ]);

  return {
    version: STRUCTURED_LOG_ROLLOUT_MATRIX_VERSION,
    validatorVersion: afterEmitterAfterSchema.validatorVersion,
    beforeVersion: beforeEmitterBeforeSchema.contractVersion,
    afterVersion: afterEmitterAfterSchema.contractVersion,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    missingInventories: [],
    cells,
    oldEmitterNewSchemaOnly,
    newEmitterOldSchemaOnly,
    sameVersionBeforeDefects,
    sameVersionAfterDefects,
    inconclusive,
  };
}
