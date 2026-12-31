/** Compares caller-resolved dbt relation inventories without parsing project SQL or Jinja. */
export const DBT_MODEL_ALIAS_COLLISIONS_VERSION = '1.0.0';
const MODEL_LIMIT = 5000;
const OUTPUT_PAIR_LIMIT = 20000;

export interface DbtRelationModel {
  readonly unique_id: string;
  readonly enabled: boolean;
  readonly materialization: string;
  /** Null means the caller could not resolve this relation component. */
  readonly database: string | null;
  readonly schema: string | null;
  readonly identifier: string | null;
}

export interface DbtModelAliasCollision {
  readonly database: string;
  readonly schema: string;
  readonly identifier: string;
  /** Each pair became co-owners in the after inventory. */
  readonly new_pairs: readonly (readonly [string, string])[];
}

/** Compares complete paired inventories using caller-resolved target components. */
export function detectDbtModelAliasCollisions(input: {
  readonly before: readonly DbtRelationModel[];
  readonly after: readonly DbtRelationModel[];
}): {
  readonly validatorVersion: typeof DBT_MODEL_ALIAS_COLLISIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly collisions: readonly DbtModelAliasCollision[];
  readonly omitted_pair_count: number;
} {
  const invalid = () => new Error('invalid dbt model alias collision input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
    v.split('/').every((p) => p && p !== '.' && p !== '..');
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    input.before.length > MODEL_LIMIT ||
    input.after.length > MODEL_LIMIT
  )
    throw invalid();

  const inventory = (models: readonly DbtRelationModel[]) => {
    const byId = new Map<string, DbtRelationModel>();
    for (const model of models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !idOk(model.unique_id) ||
        byId.has(model.unique_id) ||
        typeof model.enabled !== 'boolean' ||
        typeof model.materialization !== 'string' ||
        !model.materialization ||
        model.materialization.length > 128 ||
        ![model.database, model.schema, model.identifier].every(
          (part) =>
            part === null || (typeof part === 'string' && part.length > 0 && part.length <= 512),
        )
      )
        throw invalid();
      byId.set(model.unique_id, model);
    }
    return byId;
  };
  const before = inventory(input.before);
  const after = inventory(input.after);
  const relationKey = (model: DbtRelationModel): string | undefined => {
    if (
      !model.enabled ||
      model.materialization === 'ephemeral' ||
      model.database === null ||
      model.schema === null ||
      model.identifier === null
    )
      return undefined;
    return JSON.stringify([model.database, model.schema, model.identifier]);
  };
  const previousOwners = new Map<string, Set<string>>();
  for (const model of before.values()) {
    const key = relationKey(model);
    if (key === undefined) continue;
    const owners = previousOwners.get(key) ?? new Set<string>();
    owners.add(model.unique_id);
    previousOwners.set(key, owners);
  }

  const afterOwners = new Map<
    string,
    { relation: readonly [string, string, string]; ids: string[] }
  >();
  for (const model of after.values()) {
    const key = relationKey(model);
    if (key === undefined) continue;
    let group = afterOwners.get(key);
    if (!group) {
      group = { relation: [model.database!, model.schema!, model.identifier!], ids: [] };
      afterOwners.set(key, group);
    }
    group.ids.push(model.unique_id);
  }

  const collisions: DbtModelAliasCollision[] = [];
  let omitted_pair_count = 0;
  let emitted = 0;
  const groups = [...afterOwners.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [key, group] of groups) {
    group.ids.sort();
    const new_pairs: [string, string][] = [];
    const previous = previousOwners.get(key);
    const newIds = group.ids.filter((id) => !previous?.has(id));
    const oldCount = group.ids.length - newIds.length;
    const pairCount = (group.ids.length * (group.ids.length - 1) - oldCount * (oldCount - 1)) / 2;
    // For an existing owner, only new owners can form new pairs. This avoids
    // scanning all old pairs even when the output limit has already been reached.
    let newStart = 0;
    for (let i = 0; i < group.ids.length && emitted < OUTPUT_PAIR_LIMIT; i++) {
      const id = group.ids[i]!;
      while (newStart < newIds.length && newIds[newStart]! <= id) newStart++;
      const candidates = previous?.has(id) ? newIds : group.ids;
      const start = previous?.has(id) ? newStart : i + 1;
      for (let j = start; j < candidates.length && emitted < OUTPUT_PAIR_LIMIT; j++) {
        new_pairs.push([id, candidates[j]!]);
        emitted++;
      }
    }
    omitted_pair_count += pairCount - new_pairs.length;
    if (new_pairs.length) {
      collisions.push({
        database: group.relation[0],
        schema: group.relation[1],
        identifier: group.relation[2],
        new_pairs,
      });
    }
  }
  return {
    validatorVersion: DBT_MODEL_ALIAS_COLLISIONS_VERSION,
    evidenceLevel: 'model_inferred',
    collisions,
    omitted_pair_count,
  };
}
