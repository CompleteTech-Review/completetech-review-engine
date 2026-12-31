import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_SOURCE_TEST_LOSS_VERSION = '1.0.0';

export interface DbtSourceTestLossNode extends DbtManifestNode {
  readonly config?: { readonly enabled?: boolean };
  readonly test_metadata?: {
    readonly name?: string;
    readonly package_name?: string;
    readonly kwargs?: Readonly<Record<string, unknown>>;
  };
}

export interface DbtSourceTestLossManifest {
  readonly nodes: readonly DbtSourceTestLossNode[];
  readonly sources: readonly DbtManifestSource[];
  /** False means the caller cannot establish that all source tests were supplied. */
  readonly testsComplete?: boolean;
}

export interface DbtSourceTestLossDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'before' | 'after';
}

export interface DbtSourceColumnTestLoss {
  readonly source_id: string;
  readonly column_name: string;
  readonly test_id: string;
  readonly identity: string;
  readonly reason: 'deleted' | 'disabled';
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceTestLossPath {
  readonly source_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtModelSourceTestLoss {
  readonly model_id: string;
  readonly losses: readonly DbtSourceColumnTestLoss[];
  readonly coveredByEquivalentTestIds: readonly string[];
  readonly paths: readonly DbtSourceTestLossPath[];
  readonly evidenceLevel: 'model_inferred';
}

/** Compare source-column test metadata along supplied model lineage; this does not run dbt. */
export function compareDbtSourceTestLoss(input: {
  readonly before: DbtSourceTestLossManifest;
  readonly after: DbtSourceTestLossManifest;
  readonly changedModelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_SOURCE_TEST_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtModelSourceTestLoss[];
  readonly diagnostics: readonly DbtSourceTestLossDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt source test loss input');
  if (
    !input ||
    typeof input !== 'object' ||
    !validManifest(input.before) ||
    !validManifest(input.after) ||
    !Array.isArray(input.changedModelIds) ||
    input.changedModelIds.length > 5000 ||
    input.changedModelIds.some((id) => typeof id !== 'string') ||
    new Set(input.changedModelIds).size !== input.changedModelIds.length
  )
    throw invalid();

  const project = (manifest: DbtSourceTestLossManifest) =>
    projectDbtModelLineage({
      nodes: manifest.nodes,
      sources: manifest.sources,
      changedModelIds: input.changedModelIds.filter((id) =>
        manifest.nodes.some((node) => node.unique_id === id && node.resource_type === 'model'),
      ),
    });
  const beforeLineage = project(input.before);
  const afterLineage = project(input.after);
  const diagnostics: DbtSourceTestLossDiagnostic[] = [
    ...beforeLineage.diagnostics.map((d) => ({ ...d, side: 'before' as const })),
    ...afterLineage.diagnostics.map((d) => ({ ...d, side: 'after' as const })),
  ];
  const beforeModels = new Map(input.before.nodes.map((node) => [node.unique_id, node]));
  const afterModels = new Map(input.after.nodes.map((node) => [node.unique_id, node]));
  if (
    input.changedModelIds.some(
      (id) =>
        beforeModels.get(id)?.resource_type !== 'model' &&
        afterModels.get(id)?.resource_type !== 'model',
    )
  )
    throw invalid();

  const inventory = (manifest: DbtSourceTestLossManifest, side: 'before' | 'after') => {
    const tests = new Map<
      string,
      { id: string; enabled: boolean; sourceId: string; column: string; identity: string }[]
    >();
    for (const node of manifest.nodes) {
      if (node.resource_type !== 'test') continue;
      if (node.depends_on?.nodes === undefined) {
        for (const modelId of input.changedModelIds)
          diagnostics.push({
            side,
            code: 'incomplete-input',
            model_id: modelId,
            node_id: node.unique_id,
          });
        continue;
      }
      const metadata = node.test_metadata;
      const sourceIds =
        node.depends_on?.nodes?.filter((id) => manifest.sources.some((s) => s.unique_id === id)) ??
        [];
      if (
        !metadata ||
        typeof metadata.name !== 'string' ||
        !metadata.name ||
        !metadata.kwargs ||
        typeof metadata.kwargs !== 'object' ||
        Array.isArray(metadata.kwargs)
      ) {
        if (sourceIds.length)
          for (const modelId of input.changedModelIds)
            diagnostics.push({
              side,
              code: 'incomplete-input',
              model_id: modelId,
              node_id: node.unique_id,
            });
        continue;
      }
      const column = metadata.kwargs.column_name;
      if (typeof column !== 'string' || !column || column.length > 512) {
        for (const modelId of input.changedModelIds)
          diagnostics.push({
            side,
            code: 'incomplete-input',
            model_id: modelId,
            node_id: node.unique_id,
          });
        continue;
      }
      const identity = stableJson({
        package_name: metadata.package_name ?? '',
        name: metadata.name,
        kwargs: metadata.kwargs,
      });
      for (const sourceId of sourceIds) {
        const key = `${sourceId}\u0000${column}`;
        const list = tests.get(key) ?? [];
        list.push({
          id: node.unique_id,
          enabled: node.config?.enabled !== false,
          sourceId,
          column,
          identity,
        });
        tests.set(key, list);
      }
    }
    for (const list of tests.values()) list.sort((a, b) => cmp(a.id, b.id));
    return tests;
  };
  const beforeTests = inventory(input.before, 'before');
  const afterTests = inventory(input.after, 'after');
  const beforeSources = new Set(input.before.sources.map((s) => s.unique_id));
  const afterSources = new Set(input.after.sources.map((s) => s.unique_id));
  const stablePaths = (paths: typeof beforeLineage.paths, modelId: string) => {
    const bySource = new Map<string, readonly string[]>();
    for (const path of paths) {
      if (
        path.model_id !== modelId ||
        !beforeSources.has(path.source_id) ||
        !afterSources.has(path.source_id)
      )
        continue;
      const old = bySource.get(path.source_id);
      if (!old || comparePath(path.node_ids, old) < 0) bySource.set(path.source_id, path.node_ids);
    }
    return bySource;
  };
  const models = [...input.changedModelIds]
    .sort(cmp)
    .flatMap((modelId): DbtModelSourceTestLoss[] => {
      if (
        beforeModels.get(modelId)?.resource_type !== 'model' ||
        afterModels.get(modelId)?.resource_type !== 'model'
      )
        return [];
      const modelUncertain =
        diagnostics.some((d) => d.model_id === modelId) ||
        input.before.testsComplete === false ||
        input.after.testsComplete === false;
      if (input.before.testsComplete === false)
        diagnostics.push({ side: 'before', code: 'incomplete-input', model_id: modelId });
      if (input.after.testsComplete === false)
        diagnostics.push({ side: 'after', code: 'incomplete-input', model_id: modelId });
      const beforePaths = stablePaths(beforeLineage.paths, modelId);
      const afterPaths = stablePaths(afterLineage.paths, modelId);
      const paths = [...new Set([...beforePaths.keys(), ...afterPaths.keys()])].sort(cmp);
      const losses: DbtSourceColumnTestLoss[] = [];
      const equivalent = new Set<string>();
      if (!modelUncertain)
        for (const sourceId of paths) {
          const keys = [...beforeTests.keys()]
            .filter((key) => key.startsWith(`${sourceId}\u0000`))
            .sort(cmp);
          for (const key of keys) {
            const oldTests = (beforeTests.get(key) ?? []).filter((item) => item.enabled);
            const newTests = afterTests.get(key) ?? [];
            const activeIdentities = new Set(
              newTests.filter((item) => item.enabled).map((item) => item.identity),
            );
            const part = key.split('\u0000');
            const column = part[1]!;
            for (const old of oldTests) {
              if (activeIdentities.has(old.identity)) {
                for (const replacement of newTests)
                  if (replacement.enabled && replacement.identity === old.identity)
                    equivalent.add(replacement.id);
                continue;
              }
              const disabled = newTests.some(
                (item) => !item.enabled && item.identity === old.identity,
              );
              losses.push({
                source_id: sourceId,
                column_name: column,
                test_id: old.id,
                identity: old.identity,
                reason: disabled ? 'disabled' : 'deleted',
                evidenceLevel: 'model_inferred',
              });
            }
          }
        }
      losses.sort(
        (a, b) =>
          cmp(a.source_id, b.source_id) ||
          cmp(a.column_name, b.column_name) ||
          cmp(a.test_id, b.test_id),
      );
      return [
        {
          model_id: modelId,
          losses,
          coveredByEquivalentTestIds: [...equivalent].sort(cmp),
          paths: paths.map((source_id) => ({
            source_id,
            node_ids: afterPaths.get(source_id) ?? beforePaths.get(source_id)!,
            evidenceLevel: 'model_inferred' as const,
          })),
          evidenceLevel: 'model_inferred',
        },
      ];
    });
  const uniqueDiagnostics = new Map<string, DbtSourceTestLossDiagnostic>();
  for (const diagnostic of diagnostics)
    uniqueDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
  return {
    validatorVersion: DBT_SOURCE_TEST_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    models,
    diagnostics: [...uniqueDiagnostics.values()].sort(
      (a, b) =>
        cmp(a.side, b.side) ||
        cmp(a.model_id, b.model_id) ||
        cmp(a.node_id ?? '', b.node_id ?? '') ||
        cmp(a.code, b.code),
    ),
  };
}

function validManifest(value: unknown): value is DbtSourceTestLossManifest {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as DbtSourceTestLossManifest).nodes) &&
    Array.isArray((value as DbtSourceTestLossManifest).sources) &&
    (value as DbtSourceTestLossManifest).nodes.every(
      (n) => !!n && typeof n === 'object' && !Array.isArray(n),
    ) &&
    (value as DbtSourceTestLossManifest).sources.every(
      (s) => !!s && typeof s === 'object' && !Array.isArray(s),
    ) &&
    ((value as DbtSourceTestLossManifest).testsComplete === undefined ||
      typeof (value as DbtSourceTestLossManifest).testsComplete === 'boolean')
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).sort(cmp).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort(cmp)
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const compared = cmp(a[i]!, b[i]!);
    if (compared) return compared;
  }
  return a.length - b.length;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
