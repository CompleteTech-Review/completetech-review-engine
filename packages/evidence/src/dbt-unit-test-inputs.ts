/** Compares declared dbt unit-test fixtures with newly added direct model dependencies. */
export const DBT_UNIT_TEST_INPUTS_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const ID_LIMIT = 512;

interface NodeRecord {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
}
interface SourceRecord {
  readonly unique_id: string;
}
interface UnitTestRecord {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly package_name?: string;
  readonly model: string;
  readonly given: readonly { readonly input: string; readonly format?: string }[];
}
interface Snapshot {
  readonly nodes: readonly NodeRecord[];
  readonly sources: readonly SourceRecord[];
  readonly unitTests: readonly UnitTestRecord[];
}
export interface DbtUnitTestInputFinding {
  readonly unitTestId: string;
  readonly modelId: string;
  readonly dependencyId: string;
  readonly dependencyKind: 'model' | 'source';
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtUnitTestInputDiagnostic {
  readonly code: 'incomplete-input' | 'unresolved-node' | 'unresolved-target' | 'unsupported-input';
  readonly unitTestId: string;
  readonly modelId?: string;
  readonly input?: string;
  readonly nodeId?: string;
}

/** Inputs are decoded manifest snapshots; no dbt invocation or SQL interpretation is performed. */
export function compareDbtUnitTestInputs(input: {
  readonly before: Snapshot;
  readonly after: Snapshot;
}): {
  readonly validatorVersion: typeof DBT_UNIT_TEST_INPUTS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtUnitTestInputFinding[];
  readonly diagnostics: readonly DbtUnitTestInputDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt unit test input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
    v.split('/').every((p) => p && p !== '.' && p !== '..');
  if (!input || typeof input !== 'object') throw invalid();
  const parseSnapshot = (value: Snapshot) => {
    if (
      !value ||
      typeof value !== 'object' ||
      !Array.isArray(value.nodes) ||
      !Array.isArray(value.sources) ||
      !Array.isArray(value.unitTests) ||
      value.nodes.length + value.sources.length + value.unitTests.length > RECORD_LIMIT
    )
      throw invalid();
    const nodes = new Map<string, NodeRecord>();
    const sources = new Map<string, SourceRecord>();
    const tests = new Map<string, UnitTestRecord>();
    let edges = 0;
    for (const node of value.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (node.depends_on !== undefined) {
        if (
          !node.depends_on ||
          typeof node.depends_on !== 'object' ||
          Array.isArray(node.depends_on)
        )
          throw invalid();
        if (node.depends_on.nodes !== undefined) {
          if (
            !Array.isArray(node.depends_on.nodes) ||
            node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
            new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
          )
            throw invalid();
          edges += node.depends_on.nodes.length;
        }
      }
      nodes.set(node.unique_id, node);
    }
    for (const source of value.sources) {
      if (
        !source ||
        typeof source !== 'object' ||
        Array.isArray(source) ||
        !idOk(source.unique_id) ||
        sources.has(source.unique_id) ||
        nodes.has(source.unique_id)
      )
        throw invalid();
      sources.set(source.unique_id, source);
    }
    for (const test of value.unitTests) {
      if (
        !test ||
        typeof test !== 'object' ||
        Array.isArray(test) ||
        !idOk(test.unique_id) ||
        test.resource_type !== 'unit_test' ||
        !idOk(test.model) ||
        !Array.isArray(test.given) ||
        tests.has(test.unique_id)
      )
        throw invalid();
      for (const given of test.given)
        if (
          !given ||
          typeof given !== 'object' ||
          Array.isArray(given) ||
          typeof given.input !== 'string' ||
          given.input.length > 512 ||
          (given.format !== undefined && typeof given.format !== 'string')
        )
          throw invalid();
      tests.set(test.unique_id, test);
    }
    if (edges > EDGE_LIMIT) throw invalid();
    return { nodes, sources, tests };
  };
  const before = parseSnapshot(input.before);
  const after = parseSnapshot(input.after);
  const findings: DbtUnitTestInputFinding[] = [];
  const diagnostics: DbtUnitTestInputDiagnostic[] = [];
  const resolveInput = (
    given: string,
    test: UnitTestRecord,
    nodes: Map<string, NodeRecord>,
    sources: Map<string, SourceRecord>,
  ) => {
    const match =
      /^(ref|source)\(\s*(['"])([A-Za-z0-9_]+)\2(?:\s*,\s*(['"])([A-Za-z0-9_]+)\4)?(?:\s*,\s*(['"])([A-Za-z0-9_]+)\6)?\s*\)$/.exec(
        given,
      );
    if (!match) return { kind: 'unsupported' as const };
    const kind = match[1]!;
    const values = [match[3]!, match[5], match[7]].filter(
      (part): part is string => part !== undefined,
    );
    const pool =
      kind === 'ref'
        ? [...nodes.values()].filter((n) => n.resource_type === 'model')
        : [...sources.values()];
    const candidates = pool.filter((record) => {
      const parts = record.unique_id.split('.');
      if (kind === 'ref') {
        const packageName = values.length === 2 ? values[0] : test.package_name;
        return parts.at(-1) === values.at(-1) && (!packageName || parts[1] === packageName);
      }
      if (values.length === 3)
        return parts[1] === values[0] && parts.at(-2) === values[1] && parts.at(-1) === values[2];
      return parts.at(-2) === values[0] && parts.at(-1) === values[1];
    });
    return candidates.length === 1
      ? { kind: 'resolved' as const, id: candidates[0]!.unique_id }
      : { kind: 'unknown' as const };
  };
  const retained = [...before.tests.keys()].filter((id) => after.tests.has(id)).sort();
  for (const testId of retained) {
    const oldTest = before.tests.get(testId)!;
    const newTest = after.tests.get(testId)!;
    if (oldTest.model !== newTest.model) {
      diagnostics.push({ code: 'unresolved-target', unitTestId: testId, modelId: newTest.model });
      continue;
    }
    const oldModel = before.nodes.get(oldTest.model);
    const newModel = after.nodes.get(newTest.model);
    if (oldModel?.resource_type !== 'model' || newModel?.resource_type !== 'model') {
      diagnostics.push({ code: 'unresolved-target', unitTestId: testId, modelId: newTest.model });
      continue;
    }
    if (!oldModel.depends_on?.nodes || !newModel.depends_on?.nodes) {
      diagnostics.push({ code: 'incomplete-input', unitTestId: testId, modelId: newTest.model });
      continue;
    }
    const oldDeps = new Set(oldModel.depends_on.nodes);
    const directNew = newModel.depends_on.nodes.filter((id) => !oldDeps.has(id));
    const supplied = new Set<string>();
    let uncertain = false;
    for (const given of newTest.given) {
      if (given.format !== undefined && given.format !== 'dict') {
        uncertain = true;
        diagnostics.push({
          code: 'unsupported-input',
          unitTestId: testId,
          modelId: newTest.model,
          input: given.input,
        });
        continue;
      }
      const resolved = resolveInput(given.input, newTest, after.nodes, after.sources);
      if (resolved.kind === 'resolved') supplied.add(resolved.id);
      else {
        uncertain = true;
        diagnostics.push({
          code: resolved.kind === 'unsupported' ? 'unsupported-input' : 'unresolved-node',
          unitTestId: testId,
          modelId: newTest.model,
          input: given.input,
        });
      }
    }
    for (const dependencyId of directNew) {
      if (supplied.has(dependencyId)) continue;
      const dependencyKind = after.sources.has(dependencyId)
        ? 'source'
        : after.nodes.get(dependencyId)?.resource_type === 'model'
          ? 'model'
          : undefined;
      if (!dependencyKind) {
        uncertain = true;
        diagnostics.push({
          code: 'unresolved-node',
          unitTestId: testId,
          modelId: newTest.model,
          nodeId: dependencyId,
        });
      } else if (!uncertain)
        findings.push({
          unitTestId: testId,
          modelId: newTest.model,
          dependencyId,
          dependencyKind,
          evidenceLevel: 'model_inferred',
        });
    }
  }
  const uniqueDiagnostics = new Map<string, DbtUnitTestInputDiagnostic>();
  for (const diagnostic of diagnostics)
    uniqueDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
  findings.sort(
    (a, b) =>
      a.unitTestId.localeCompare(b.unitTestId) || a.dependencyId.localeCompare(b.dependencyId),
  );
  return {
    validatorVersion: DBT_UNIT_TEST_INPUTS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics: [...uniqueDiagnostics.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
  };
}
