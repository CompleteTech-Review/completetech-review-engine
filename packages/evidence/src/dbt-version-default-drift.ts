/** Compares caller-resolved dbt versioned refs without running dbt or evaluating Jinja. */
export const DBT_VERSION_DEFAULT_DRIFT_VERSION = '1.0.0';
const NODE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const ID_RE = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/;

interface Model {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly package_name: string;
  readonly name: string;
  readonly version?: number | string;
  readonly latest_version?: number | string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
  readonly refs?: readonly DbtResolvedRef[];
}
export interface DbtResolvedRef {
  readonly package_name: string;
  readonly name: string;
  /** Absent means the caller resolved an unpinned ref. */
  readonly version?: number | string;
  readonly resolved_unique_id: string;
}
export interface DbtVersionDefaultFinding {
  readonly code: 'unpinned-reference-redirected';
  readonly package_name: string;
  readonly model_name: string;
  readonly consumer_id: string;
  readonly old_unique_id: string;
  readonly new_unique_id: string;
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtVersionDefaultDiagnostic {
  readonly code:
    'unknown-version-default' | 'unverified-resolved-target' | 'incomplete-reference-lineage';
  readonly package_name: string;
  readonly model_name: string;
  readonly side?: 'base' | 'head';
  readonly consumer_id?: string;
  readonly evidenceLevel: 'model_inferred';
}
type Identity = string;
interface Snapshot {
  readonly models: Map<string, Model>;
  readonly targets: Map<Identity, Map<string, Model>>;
  readonly defaults: Map<Identity, Model | null>;
}
const invalid = () => new Error('invalid dbt version default drift input');
const validText = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 512;
const validVersion = (v: unknown): v is number | string =>
  (typeof v === 'string' && v.length > 0 && v.length <= 128) ||
  (typeof v === 'number' && Number.isSafeInteger(v) && v > 0);
const ident = (pkg: string, name: string): Identity => `${pkg}\0${name}`;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function index(value: unknown): Snapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Array.isArray((value as { nodes?: unknown }).nodes)
  )
    throw invalid();
  const inputNodes = (value as { nodes: unknown[] }).nodes;
  if (inputNodes.length > NODE_LIMIT) throw invalid();
  const models = new Map<string, Model>();
  const targets = new Map<Identity, Map<string, Model>>();
  let edges = 0;
  for (const raw of inputNodes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
    const n = raw as Record<string, unknown>;
    if (
      !validText(n.unique_id) ||
      n.unique_id.length > 512 ||
      !ID_RE.test(n.unique_id) ||
      typeof n.resource_type !== 'string'
    )
      throw invalid();
    if (models.has(n.unique_id)) throw new Error(`duplicate dbt node unique_id: ${n.unique_id}`);
    if (n.resource_type !== 'model') continue;
    if (!validText(n.package_name) || !validText(n.name)) throw invalid();
    if (n.version !== undefined && !validVersion(n.version)) throw invalid();
    if (n.latest_version !== undefined && !validVersion(n.latest_version)) throw invalid();
    let dep: Model['depends_on'];
    if (n.depends_on !== undefined) {
      if (!n.depends_on || typeof n.depends_on !== 'object' || Array.isArray(n.depends_on))
        throw invalid();
      const rawEdges = (n.depends_on as Record<string, unknown>).nodes;
      if (rawEdges !== undefined) {
        if (
          !Array.isArray(rawEdges) ||
          rawEdges.some((id) => !validText(id) || !ID_RE.test(id)) ||
          new Set(rawEdges).size !== rawEdges.length
        )
          throw invalid();
        edges += rawEdges.length;
        if (edges > EDGE_LIMIT) throw invalid();
        dep = { nodes: rawEdges as string[] };
      } else dep = {};
    }
    let refs: DbtResolvedRef[] | undefined;
    if (n.refs !== undefined) {
      if (!Array.isArray(n.refs)) throw invalid();
      refs = n.refs.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid();
        const r = item as Record<string, unknown>;
        if (
          !validText(r.package_name) ||
          !validText(r.name) ||
          !validText(r.resolved_unique_id) ||
          !ID_RE.test(r.resolved_unique_id) ||
          (r.version !== undefined && !validVersion(r.version))
        )
          throw invalid();
        return {
          package_name: r.package_name,
          name: r.name,
          resolved_unique_id: r.resolved_unique_id,
          ...(r.version === undefined ? {} : { version: r.version }),
        } as DbtResolvedRef;
      });
    }
    const model: Model = {
      unique_id: n.unique_id,
      resource_type: 'model',
      package_name: n.package_name,
      name: n.name,
      ...(n.version === undefined ? {} : { version: n.version }),
      ...(n.latest_version === undefined ? {} : { latest_version: n.latest_version }),
      ...(dep === undefined ? {} : { depends_on: dep }),
      ...(refs === undefined ? {} : { refs }),
    };
    models.set(model.unique_id, model);
    if (model.version !== undefined || model.latest_version !== undefined) {
      const key = ident(model.package_name, model.name);
      const inventory = targets.get(key) ?? new Map<string, Model>();
      const versionKey = model.version === undefined ? '' : String(model.version);
      if (inventory.has(versionKey))
        throw new Error(`duplicate dbt model version: ${model.unique_id}`);
      inventory.set(versionKey, model);
      targets.set(key, inventory);
    }
  }
  const defaults = new Map<Identity, Model | null>();
  for (const [key, inventory] of targets) {
    const declarations = [...inventory.values()]
      .map((m) => m.latest_version)
      .filter((v) => v !== undefined);
    if (
      declarations.length === 0 ||
      declarations.some((v) => String(v) !== String(declarations[0]))
    ) {
      defaults.set(key, null);
      continue;
    }
    const version = String(declarations[0]);
    defaults.set(
      key,
      [...inventory.values()].find(
        (m) => m.version !== undefined && String(m.version) === version,
      ) ?? null,
    );
  }
  return { models, targets, defaults };
}

/** A redirect is reported only when both resolved ref records and dependency edges verify it. */
export function compareDbtVersionDefaultDrift(input: {
  readonly base: { readonly nodes: readonly unknown[] };
  readonly head: { readonly nodes: readonly unknown[] };
}): {
  readonly validatorVersion: typeof DBT_VERSION_DEFAULT_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtVersionDefaultFinding[];
  readonly diagnostics: readonly DbtVersionDefaultDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw invalid();
  const base = index(input.base);
  const head = index(input.head);
  const findings: DbtVersionDefaultFinding[] = [];
  const diagnostics: DbtVersionDefaultDiagnostic[] = [];
  const keys = [...new Set([...base.targets.keys(), ...head.targets.keys()])].sort(compareText);
  for (const key of keys) {
    const oldDefault = base.defaults.get(key);
    const newDefault = head.defaults.get(key);
    const sample =
      head.targets.get(key)?.values().next().value ?? base.targets.get(key)?.values().next().value;
    if (!sample || !oldDefault || !newDefault) {
      diagnostics.push({
        code: 'unknown-version-default',
        package_name: sample?.package_name ?? key.split('\0')[0]!,
        model_name: sample?.name ?? key.split('\0')[1]!,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (oldDefault.unique_id === newDefault.unique_id) continue;
    const baseConsumers = [...base.models.values()]
      .filter((m) => m.resource_type === 'model')
      .sort((a, b) => compareText(a.unique_id, b.unique_id));
    for (const oldConsumer of baseConsumers) {
      const newConsumer = head.models.get(oldConsumer.unique_id);
      if (
        !newConsumer ||
        newConsumer.package_name !== oldConsumer.package_name ||
        newConsumer.name !== oldConsumer.name
      )
        continue;
      const beforeRefs =
        oldConsumer.refs?.filter(
          (r) => r.package_name === sample.package_name && r.name === sample.name,
        ) ?? [];
      const afterRefs =
        newConsumer.refs?.filter(
          (r) => r.package_name === sample.package_name && r.name === sample.name,
        ) ?? [];
      if (beforeRefs.length === 0 && afterRefs.length === 0) continue;
      if (
        beforeRefs.length !== 1 ||
        afterRefs.length !== 1 ||
        oldConsumer.refs === undefined ||
        newConsumer.refs === undefined ||
        oldConsumer.depends_on?.nodes === undefined ||
        newConsumer.depends_on?.nodes === undefined
      ) {
        diagnostics.push({
          code: 'incomplete-reference-lineage',
          package_name: sample.package_name,
          model_name: sample.name,
          consumer_id: oldConsumer.unique_id,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const before = beforeRefs[0]!;
      const after = afterRefs[0]!;
      if (before.version !== undefined || after.version !== undefined) continue;
      const verify = (
        snapshot: Snapshot,
        consumer: Model,
        reference: DbtResolvedRef,
        expected: Model,
        side: 'base' | 'head',
      ) => {
        const target = snapshot.models.get(reference.resolved_unique_id);
        const inventory = snapshot.targets.get(key);
        const valid =
          target !== undefined &&
          inventory?.get(String(target.version))?.unique_id === target.unique_id &&
          target.package_name === sample.package_name &&
          target.name === sample.name &&
          target.unique_id === expected.unique_id &&
          consumer.depends_on?.nodes?.includes(target.unique_id);
        if (!valid)
          diagnostics.push({
            code: 'unverified-resolved-target',
            package_name: sample.package_name,
            model_name: sample.name,
            side,
            consumer_id: consumer.unique_id,
            evidenceLevel: 'model_inferred',
          });
        return valid;
      };
      if (
        verify(base, oldConsumer, before, oldDefault, 'base') &&
        verify(head, newConsumer, after, newDefault, 'head')
      )
        findings.push({
          code: 'unpinned-reference-redirected',
          package_name: sample.package_name,
          model_name: sample.name,
          consumer_id: oldConsumer.unique_id,
          old_unique_id: oldDefault.unique_id,
          new_unique_id: newDefault.unique_id,
          evidenceLevel: 'model_inferred',
        });
    }
  }
  findings.sort(
    (a, b) =>
      compareText(a.package_name, b.package_name) ||
      compareText(a.model_name, b.model_name) ||
      compareText(a.consumer_id, b.consumer_id),
  );
  diagnostics.sort(
    (a, b) =>
      compareText(a.package_name, b.package_name) ||
      compareText(a.model_name, b.model_name) ||
      compareText(a.consumer_id ?? '', b.consumer_id ?? '') ||
      compareText(a.code, b.code),
  );
  return {
    validatorVersion: DBT_VERSION_DEFAULT_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
