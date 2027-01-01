/** Compare caller-normalized dbt unit test literal row inputs against upstream column contracts. */
export const DBT_UNIT_INPUT_COLUMN_DRIFT_VERSION = '1.0.0';

const CONTRACT_LIMIT = 5000;
const UNIT_TEST_LIMIT = 5000;
const INPUT_LIMIT = 20000;
const ROW_LIMIT = 1000;
const TOTAL_ROWS_LIMIT = 50000;
const TOTAL_COLUMNS_LIMIT = 50000;
const TOTAL_KEYS_LIMIT = 100000;
const ID_LIMIT = 512;
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const VERSION_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export type DbtUnitInputReference =
  | {
      readonly kind: 'model';
      readonly project: string;
      readonly name: string;
      readonly version?: string | number | null;
    }
  | {
      readonly kind: 'source';
      readonly project: string;
      readonly sourceName: string;
      readonly name: string;
    };

export interface DbtUpstreamColumnContract {
  readonly reference: DbtUnitInputReference;
  /** False means the inventory is partial and missing columns cannot be proven absent. */
  readonly complete: boolean;
  readonly columns: readonly string[];
}

export type DbtUnitTestInput =
  | {
      readonly input: string;
      readonly reference: DbtUnitInputReference;
      readonly format: 'rows';
      readonly rows: readonly Readonly<Record<string, unknown>>[];
    }
  | {
      readonly input: string;
      readonly reference: DbtUnitInputReference;
      readonly format: 'sql';
      readonly rows?: never;
    };

export interface DbtUnitTestCase {
  readonly project: string;
  readonly testName: string;
  readonly inputs: readonly DbtUnitTestInput[];
}

export interface DbtUnitInputColumnSnapshot {
  readonly unitTests: readonly DbtUnitTestCase[];
  readonly contracts: readonly DbtUpstreamColumnContract[];
}

export interface DbtUnitInputColumnDriftFinding {
  readonly code: 'unit-input-column-removed';
  readonly project: string;
  readonly testName: string;
  readonly input: string;
  readonly rowIndex: number;
  readonly column: string;
  readonly reference: DbtUnitInputReference;
  readonly referenceId: string;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtUnitInputColumnDriftDiagnosticCode =
  'unknown-reference' | 'incomplete-contract' | 'sql-fixture';

export interface DbtUnitInputColumnDriftDiagnostic {
  readonly code: DbtUnitInputColumnDriftDiagnosticCode;
  readonly project: string;
  readonly testName: string;
  readonly input: string;
  readonly referenceId: string;
  readonly side: 'base' | 'head';
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtUnitInputColumnDriftResult {
  readonly validatorVersion: typeof DBT_UNIT_INPUT_COLUMN_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'ok' | 'inconclusive';
  readonly findings: readonly DbtUnitInputColumnDriftFinding[];
  readonly diagnostics: readonly DbtUnitInputColumnDriftDiagnostic[];
}

interface NormalizedContract {
  readonly complete: boolean;
  readonly columns: ReadonlySet<string>;
}

interface NormalizedInput {
  readonly project: string;
  readonly testName: string;
  readonly input: string;
  readonly reference: DbtUnitInputReference;
  readonly referenceId: string;
  readonly format: 'rows' | 'sql';
  /** Only explicitly supplied key names are retained; row values are never read or stored. */
  readonly rowKeys: readonly (readonly string[])[];
}

interface Counters {
  inputs: number;
  rows: number;
  columns: number;
  keys: number;
}

const invalid = () => new Error('invalid dbt unit input column drift input');
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const validName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT && NAME_RE.test(value);
const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= ID_LIMIT;

function normalizeReference(value: unknown): {
  readonly reference: DbtUnitInputReference;
  readonly referenceId: string;
} {
  if (!isRecord(value)) throw invalid();
  if (value.kind === 'model') {
    if (!validName(value.project) || !validName(value.name)) throw invalid();
    if (value.version === undefined || value.version === null) {
      const reference: DbtUnitInputReference = {
        kind: 'model',
        project: value.project,
        name: value.name,
      };
      return { reference, referenceId: `model.${value.project}.${value.name}` };
    }
    if (typeof value.version !== 'string' && typeof value.version !== 'number') throw invalid();
    if (
      typeof value.version === 'number' &&
      (!Number.isInteger(value.version) || value.version < 0)
    )
      throw invalid();
    const versionText = String(value.version);
    if (versionText.length === 0 || versionText.length > ID_LIMIT || !VERSION_RE.test(versionText))
      throw invalid();
    const reference: DbtUnitInputReference = {
      kind: 'model',
      project: value.project,
      name: value.name,
      version: value.version,
    };
    return {
      reference,
      referenceId: `model.${value.project}.${value.name}.v${versionText}`,
    };
  }
  if (value.kind === 'source') {
    if (!validName(value.project) || !validName(value.sourceName) || !validName(value.name))
      throw invalid();
    const reference: DbtUnitInputReference = {
      kind: 'source',
      project: value.project,
      sourceName: value.sourceName,
      name: value.name,
    };
    return {
      reference,
      referenceId: `source.${value.project}.${value.sourceName}.${value.name}`,
    };
  }
  throw invalid();
}

function fixtureKey(project: string, testName: string, input: string, referenceId: string): string {
  return JSON.stringify([project, testName, input, referenceId]);
}

function indexSnapshot(
  value: unknown,
  counters: Counters,
): {
  readonly contracts: Map<string, NormalizedContract>;
  readonly inputs: Map<string, NormalizedInput>;
} {
  if (!isRecord(value)) throw invalid();
  const { unitTests, contracts: rawContracts } = value;
  if (!Array.isArray(unitTests) || unitTests.length > UNIT_TEST_LIMIT) throw invalid();
  if (!Array.isArray(rawContracts) || rawContracts.length > CONTRACT_LIMIT) throw invalid();

  const contracts = new Map<string, NormalizedContract>();
  for (const rawContract of rawContracts) {
    if (!isRecord(rawContract)) throw invalid();
    if (typeof rawContract.complete !== 'boolean' || !Array.isArray(rawContract.columns))
      throw invalid();
    const { referenceId } = normalizeReference(rawContract.reference);
    if (contracts.has(referenceId)) throw invalid();
    const columns = new Set<string>();
    for (const column of rawContract.columns) {
      if (!validLabel(column)) throw invalid();
      if (++counters.columns > TOTAL_COLUMNS_LIMIT) throw invalid();
      columns.add(column);
    }
    contracts.set(referenceId, { complete: rawContract.complete, columns });
  }

  const testIds = new Set<string>();
  const inputs = new Map<string, NormalizedInput>();
  for (const unitTest of unitTests) {
    if (!isRecord(unitTest)) throw invalid();
    const { project, testName, inputs: rawInputs } = unitTest;
    if (!validName(project) || !validLabel(testName) || !Array.isArray(rawInputs)) throw invalid();
    const testId = JSON.stringify([project, testName]);
    if (testIds.has(testId)) throw invalid();
    testIds.add(testId);

    for (const rawInput of rawInputs) {
      if (!isRecord(rawInput)) throw invalid();
      if (++counters.inputs > INPUT_LIMIT) throw invalid();
      const { input: inputLabel, format } = rawInput;
      if (!validLabel(inputLabel)) throw invalid();
      const { reference, referenceId } = normalizeReference(rawInput.reference);
      const key = fixtureKey(project, testName, inputLabel, referenceId);
      if (inputs.has(key)) throw invalid();

      if (format === 'sql') {
        if (rawInput.rows !== undefined) throw invalid();
        inputs.set(key, {
          project,
          testName,
          input: inputLabel,
          reference,
          referenceId,
          format: 'sql',
          rowKeys: [],
        });
        continue;
      }
      if (format !== 'rows' || !Array.isArray(rawInput.rows) || rawInput.rows.length > ROW_LIMIT)
        throw invalid();

      const rowKeys: string[][] = [];
      for (const row of rawInput.rows) {
        if (!isRecord(row)) throw invalid();
        if (++counters.rows > TOTAL_ROWS_LIMIT) throw invalid();
        const keys = Object.keys(row).sort(cmp);
        for (const column of keys) {
          if (!validLabel(column)) throw invalid();
          if (++counters.keys > TOTAL_KEYS_LIMIT) throw invalid();
        }
        rowKeys.push(keys);
      }

      inputs.set(key, {
        project,
        testName,
        input: inputLabel,
        reference,
        referenceId,
        format: 'rows',
        rowKeys,
      });
    }
  }

  return { contracts, inputs };
}

/**
 * Compare retained literal dbt unit test inputs against caller-normalized upstream
 * column contracts without running dbt, accessing a warehouse, or retaining row values.
 */
export function compareDbtUnitInputColumnDrift(input: {
  readonly base: DbtUnitInputColumnSnapshot;
  readonly head: DbtUnitInputColumnSnapshot;
}): DbtUnitInputColumnDriftResult {
  if (!isRecord(input)) throw invalid();
  const counters: Counters = { inputs: 0, rows: 0, columns: 0, keys: 0 };
  const base = indexSnapshot(input.base, counters);
  const head = indexSnapshot(input.head, counters);

  const findings: DbtUnitInputColumnDriftFinding[] = [];
  const diagnostics: DbtUnitInputColumnDriftDiagnostic[] = [];

  for (const key of [...head.inputs.keys()].sort(cmp)) {
    const baseInput = base.inputs.get(key);
    if (!baseInput) continue;
    const headInput = head.inputs.get(key)!;

    const pushDiagnostic = (
      code: DbtUnitInputColumnDriftDiagnosticCode,
      side: 'base' | 'head',
    ): void => {
      diagnostics.push({
        code,
        project: headInput.project,
        testName: headInput.testName,
        input: headInput.input,
        referenceId: headInput.referenceId,
        side,
        evidenceLevel: 'model_inferred',
      });
    };

    if (baseInput.format === 'sql') pushDiagnostic('sql-fixture', 'base');
    if (headInput.format === 'sql') pushDiagnostic('sql-fixture', 'head');
    if (baseInput.format === 'sql' || headInput.format === 'sql') continue;

    const baseContract = base.contracts.get(headInput.referenceId);
    const headContract = head.contracts.get(headInput.referenceId);
    if (!baseContract) pushDiagnostic('unknown-reference', 'base');
    if (!headContract) pushDiagnostic('unknown-reference', 'head');
    if (!baseContract || !headContract) continue;

    if (!headContract.complete) {
      pushDiagnostic('incomplete-contract', 'head');
      continue;
    }

    let sawUnresolvedBaseKey = false;
    for (let rowIndex = 0; rowIndex < headInput.rowKeys.length; rowIndex++) {
      const keys = headInput.rowKeys[rowIndex]!;
      for (const column of keys) {
        if (baseContract.columns.has(column)) {
          if (!headContract.columns.has(column)) {
            findings.push({
              code: 'unit-input-column-removed',
              project: headInput.project,
              testName: headInput.testName,
              input: headInput.input,
              rowIndex,
              column,
              reference: headInput.reference,
              referenceId: headInput.referenceId,
              evidenceLevel: 'model_inferred',
            });
          }
        } else if (!baseContract.complete) {
          sawUnresolvedBaseKey = true;
        }
      }
    }

    if (sawUnresolvedBaseKey) {
      pushDiagnostic('incomplete-contract', 'base');
    }
  }

  findings.sort(
    (a, b) =>
      cmp(a.project, b.project) ||
      cmp(a.testName, b.testName) ||
      cmp(a.input, b.input) ||
      cmp(a.referenceId, b.referenceId) ||
      a.rowIndex - b.rowIndex ||
      cmp(a.column, b.column),
  );
  diagnostics.sort(
    (a, b) =>
      cmp(a.project, b.project) ||
      cmp(a.testName, b.testName) ||
      cmp(a.input, b.input) ||
      cmp(a.referenceId, b.referenceId) ||
      cmp(a.code, b.code) ||
      cmp(a.side, b.side),
  );

  return {
    validatorVersion: DBT_UNIT_INPUT_COLUMN_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    status: diagnostics.length > 0 ? 'inconclusive' : 'ok',
    findings,
    diagnostics,
  };
}
