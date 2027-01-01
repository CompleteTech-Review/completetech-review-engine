const MODEL_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const IDENTIFIER_LIMIT = 512;
const SOURCE_PATH_LIMIT = 1024;

export type DbtModelAccess = 'public' | 'protected' | 'private';

export interface DbtModelAccessRecord {
  readonly unique_id: string;
  readonly project_id: string;
  readonly access: DbtModelAccess;
  /** Caller-resolved group name within project_id. Required to assess private access. */
  readonly group_name?: string;
}

export interface DbtModelAccessRefEdge {
  readonly consumer_id: string;
  readonly target_id: string;
  readonly source: { readonly file: string; readonly line: number };
}

export interface DbtModelAccessSnapshot {
  readonly models: readonly DbtModelAccessRecord[];
  /** Direct ref edges resolved by the caller from model-inferred project metadata. */
  readonly edges: readonly DbtModelAccessRefEdge[];
}

export interface DbtModelAccessRegressionFinding {
  readonly code: 'private-access-regression';
  readonly consumerId: string;
  readonly targetId: string;
  readonly targetProjectId: string;
  readonly targetGroupName: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtModelAccessRegressionDiagnostic {
  readonly code: 'unresolved-model-reference' | 'unresolved-private-group';
  readonly consumerId: string;
  readonly targetId: string;
  readonly side: 'before' | 'after';
  readonly modelId?: string;
  readonly evidenceLevel: 'model_inferred';
}

const invalid = () => new Error('invalid dbt model access regression input');
const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= IDENTIFIER_LIMIT &&
  /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (consumerId: string, targetId: string) => `${consumerId}\u0000${targetId}`;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSnapshot(value: unknown): {
  models: Map<string, DbtModelAccessRecord>;
  edges: Map<string, DbtModelAccessRefEdge>;
} {
  if (!isObject(value) || !Array.isArray(value['models']) || !Array.isArray(value['edges']))
    throw invalid();
  const models = value['models'];
  const edges = value['edges'];
  if (models.length > MODEL_LIMIT || edges.length > EDGE_LIMIT) throw invalid();
  const modelMap = new Map<string, DbtModelAccessRecord>();
  for (const candidate of models) {
    if (
      !isObject(candidate) ||
      !identifier(candidate['unique_id']) ||
      !identifier(candidate['project_id']) ||
      !['public', 'protected', 'private'].includes(candidate['access'] as string) ||
      (candidate['group_name'] !== undefined && !identifier(candidate['group_name'])) ||
      modelMap.has(candidate['unique_id'])
    )
      throw invalid();
    modelMap.set(candidate['unique_id'], candidate as unknown as DbtModelAccessRecord);
  }
  const edgeMap = new Map<string, DbtModelAccessRefEdge>();
  for (const candidate of edges) {
    if (
      !isObject(candidate) ||
      !identifier(candidate['consumer_id']) ||
      !identifier(candidate['target_id']) ||
      !isObject(candidate['source'])
    )
      throw invalid();
    const source = candidate['source'];
    const file = source['file'];
    const line = source['line'];
    if (
      typeof file !== 'string' ||
      file.length === 0 ||
      file.length > SOURCE_PATH_LIMIT ||
      file.startsWith('/') ||
      file.split(/[\\/]/).some((part) => part === '..') ||
      !Number.isSafeInteger(line) ||
      (line as number) < 1
    )
      throw invalid();
    const key = pairKey(candidate['consumer_id'], candidate['target_id']);
    if (edgeMap.has(key)) throw invalid();
    edgeMap.set(key, {
      consumer_id: candidate['consumer_id'],
      target_id: candidate['target_id'],
      source: { file, line: line as number },
    });
  }
  return { models: modelMap, edges: edgeMap };
}

/**
 * Finds surviving direct ref edges made inaccessible by a declared transition to private.
 * Access and project/group identities must be resolved by the caller; package config and
 * runtime compilation are outside this model-inferred comparison.
 */
export function compareDbtModelAccessRegressions(input: {
  readonly before: DbtModelAccessSnapshot;
  readonly after: DbtModelAccessSnapshot;
}): {
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtModelAccessRegressionFinding[];
  readonly diagnostics: readonly DbtModelAccessRegressionDiagnostic[];
} {
  if (!isObject(input)) throw invalid();
  const before = normalizeSnapshot(input['before']);
  const after = normalizeSnapshot(input['after']);
  const findings: DbtModelAccessRegressionFinding[] = [];
  const diagnostics: DbtModelAccessRegressionDiagnostic[] = [];

  for (const [key, afterEdge] of [...after.edges].sort(([a], [b]) => compareText(a, b))) {
    const beforeEdge = before.edges.get(key);
    if (!beforeEdge) continue;
    let unavailable = false;
    for (const [side, snapshot] of [
      ['before', before],
      ['after', after],
    ] as const) {
      const consumer = snapshot.models.get(afterEdge.consumer_id);
      const target = snapshot.models.get(afterEdge.target_id);
      let sideUnavailable = false;
      for (const id of [afterEdge.consumer_id, afterEdge.target_id]) {
        if (!snapshot.models.has(id)) {
          diagnostics.push({
            code: 'unresolved-model-reference',
            consumerId: afterEdge.consumer_id,
            targetId: afterEdge.target_id,
            side,
            modelId: id,
            evidenceLevel: 'model_inferred',
          });
          unavailable = true;
          sideUnavailable = true;
        }
      }
      if (sideUnavailable || !consumer || !target) continue;
      if (side === 'after' && target.access === 'private') {
        const unresolved = [target, consumer].some(
          (model) => model.project_id === target.project_id && !model.group_name,
        );
        if (unresolved) {
          for (const model of [target, consumer]) {
            if (model.project_id === target.project_id && !model.group_name) {
              diagnostics.push({
                code: 'unresolved-private-group',
                consumerId: afterEdge.consumer_id,
                targetId: afterEdge.target_id,
                side,
                modelId: model.unique_id,
                evidenceLevel: 'model_inferred',
              });
            }
          }
          unavailable = true;
        }
      }
    }
    if (unavailable) continue;
    const oldTarget = before.models.get(afterEdge.target_id)!;
    const newTarget = after.models.get(afterEdge.target_id)!;
    const newConsumer = after.models.get(afterEdge.consumer_id)!;
    if (
      oldTarget.access !== 'private' &&
      newTarget.access === 'private' &&
      (newConsumer.project_id !== newTarget.project_id ||
        newConsumer.group_name !== newTarget.group_name)
    ) {
      findings.push({
        code: 'private-access-regression',
        consumerId: afterEdge.consumer_id,
        targetId: afterEdge.target_id,
        targetProjectId: newTarget.project_id,
        targetGroupName: newTarget.group_name!,
        source: afterEdge.source,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) => compareText(a.consumerId, b.consumerId) || compareText(a.targetId, b.targetId),
  );
  diagnostics.sort(
    (a, b) =>
      compareText(a.consumerId, b.consumerId) ||
      compareText(a.targetId, b.targetId) ||
      compareText(a.side, b.side) ||
      compareText(a.code, b.code) ||
      compareText(a.modelId ?? '', b.modelId ?? ''),
  );
  return { evidenceLevel: 'model_inferred', findings, diagnostics };
}
