/**
 * Pure offline comparison of caller-normalized log observations against two versioned
 * StructuredLogContract inventories using validateStructuredLogContract.
 * Does not emit logs, run external tools, fetch schemas, or attest runtime execution.
 */
import {
  validateStructuredLogContract,
  type NormalizedLogEvent,
  type STRUCTURED_LOG_VALIDATOR_VERSION,
  type StructuredLogDiagnostic,
} from './structured-log-contract.js';
import type { StructuredLogContractInventory } from './structured-log-schema-delta.js';

export const STRUCTURED_LOG_EMISSION_REGRESSIONS_VERSION = '1.0.0';

export interface StructuredLogEmissionRegressionInput {
  readonly before: StructuredLogContractInventory;
  readonly after: StructuredLogContractInventory;
  readonly events: readonly NormalizedLogEvent[];
}

export interface StructuredLogEmissionRegressionResult {
  readonly version: typeof STRUCTURED_LOG_EMISSION_REGRESSIONS_VERSION;
  readonly validatorVersion: typeof STRUCTURED_LOG_VALIDATOR_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly newFailures: readonly StructuredLogDiagnostic[];
  readonly persistentFailures: readonly StructuredLogDiagnostic[];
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

/**
 * Compares validation diagnostics for the same caller-normalized log observations
 * across two versioned contracts. Identities are scoped by event, location, field
 * and code. Unknown values remain inconclusive and raw field values are never
 * returned or included in thrown errors.
 */
export function compareStructuredLogEmissionRegressions(
  input: StructuredLogEmissionRegressionInput,
): StructuredLogEmissionRegressionResult {
  if (
    !isPlainObject(input) ||
    !isPlainObject(input.before) ||
    typeof input.before.complete !== 'boolean' ||
    !isPlainObject(input.after) ||
    typeof input.after.complete !== 'boolean' ||
    !Array.isArray(input.events)
  ) {
    fail();
  }

  // Validate both contracts and the shared observations before checking completeness
  // so malformed or excessive input always throws without exposing raw values.
  const beforeResult = validateStructuredLogContract(input.before.contract, input.events);
  const afterResult = validateStructuredLogContract(input.after.contract, input.events);

  if (
    beforeResult.diagnostics.length > DIAGNOSTIC_LIMIT ||
    afterResult.diagnostics.length > DIAGNOSTIC_LIMIT
  ) {
    fail();
  }

  if (!input.before.complete || !input.after.complete) {
    const inconclusive = afterResult.diagnostics.map(cloneDiagnostic).sort(compareDiagnostics);
    return {
      version: STRUCTURED_LOG_EMISSION_REGRESSIONS_VERSION,
      validatorVersion: afterResult.validatorVersion,
      beforeVersion: beforeResult.contractVersion,
      afterVersion: afterResult.contractVersion,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      newFailures: [],
      persistentFailures: [],
      inconclusive,
    };
  }

  const beforeKeys = new Set<string>();
  for (const diagnostic of beforeResult.diagnostics) {
    if (diagnostic.code !== 'unknown-value') {
      beforeKeys.add(diagnosticKey(diagnostic));
    }
  }

  const newFailures: StructuredLogDiagnostic[] = [];
  const persistentFailures: StructuredLogDiagnostic[] = [];
  const inconclusive: StructuredLogDiagnostic[] = [];

  for (const diagnostic of afterResult.diagnostics) {
    if (newFailures.length + persistentFailures.length + inconclusive.length >= DIAGNOSTIC_LIMIT) {
      fail();
    }
    const copy = cloneDiagnostic(diagnostic);
    if (diagnostic.code === 'unknown-value') {
      inconclusive.push(copy);
    } else if (beforeKeys.has(diagnosticKey(diagnostic))) {
      persistentFailures.push(copy);
    } else {
      newFailures.push(copy);
    }
  }

  newFailures.sort(compareDiagnostics);
  persistentFailures.sort(compareDiagnostics);
  inconclusive.sort(compareDiagnostics);

  return {
    version: STRUCTURED_LOG_EMISSION_REGRESSIONS_VERSION,
    validatorVersion: afterResult.validatorVersion,
    beforeVersion: beforeResult.contractVersion,
    afterVersion: afterResult.contractVersion,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    newFailures,
    persistentFailures,
    inconclusive,
  };
}
