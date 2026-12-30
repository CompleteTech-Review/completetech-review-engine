import { z } from 'zod';

const headShaSchema = z.string().regex(/^[a-f0-9]{40}$/);
const nonemptyString = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0);

const inputSchema = z.strictObject({
  headSha: headShaSchema,
  clusterScope: nonemptyString(256),
  inventory: z.strictObject({
    headSha: headShaSchema,
    clusterScope: nonemptyString(256),
    complete: z.boolean(),
  }),
  changes: z
    .array(
      z.strictObject({
        file: nonemptyString(1024),
        line: z.number().int().positive().safe().optional(),
        manifest: z.unknown(),
      }),
    )
    .max(100),
});

export interface HpaSourceLocation {
  file: string;
  line?: number;
}

export interface CompetingHpa {
  name: string;
  namespace: string;
  locations: HpaSourceLocation[];
}

export interface CompetingTarget {
  namespace: string;
  apiVersion: string;
  kind: string;
  name: string;
}

export interface HpaTargetConflict {
  target: CompetingTarget;
  hpas: CompetingHpa[];
}

export type HpaCompetingTargetsStatus =
  'clean' | 'competing-targets' | 'contradictory-observations' | 'coverage-unknown';

export interface HpaCompetingTargetsResult {
  headSha: string;
  clusterScope: string;
  evidenceLevel: 'model_inferred';
  status: HpaCompetingTargetsStatus;
  conflicts: HpaTargetConflict[];
  contradictoryHpas: CompetingHpa[];
  incompleteHpas: CompetingHpa[];
}

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const targetKey = (target: CompetingTarget): string =>
  JSON.stringify([target.namespace, target.apiVersion, target.kind, target.name]);
const hpaKey = (namespace: string, name: string): string => JSON.stringify([namespace, name]);
const locationKey = (location: HpaSourceLocation): string =>
  JSON.stringify([location.file, location.line]);
const compareText = (a: string, b: string): number => a.localeCompare(b);
const sortLocations = (locations: HpaSourceLocation[]) =>
  locations.sort((a, b) => compareText(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));

/** Detect distinct, explicitly named HPAs that target the same object in one head and cluster scope. */
export function findHpaCompetingTargets(input: unknown): HpaCompetingTargetsResult {
  const { headSha, clusterScope, inventory, changes } = inputSchema.parse(input);
  if (inventory.headSha !== headSha)
    throw new Error('Inventory headSha does not match review headSha.');
  if (inventory.clusterScope !== clusterScope)
    throw new Error('Inventory clusterScope does not match review clusterScope.');
  const { complete } = inventory;
  const observations = new Map<
    string,
    {
      name: string;
      namespace: string;
      targets: Set<string>;
      locations: Map<string, HpaSourceLocation>;
    }
  >();
  const targets = new Map<string, CompetingTarget>();
  const incomplete = new Map<string, CompetingHpa>();

  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;

    const metadata = object(manifest.metadata);
    const name = metadata.name;
    const namespace = metadata.namespace;
    const location: HpaSourceLocation = {
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
    };
    if (!nonempty(name) || !nonempty(namespace)) {
      const label = nonempty(name) ? name : '(unnamed HPA)';
      const ns = nonempty(namespace) ? namespace : '(missing namespace)';
      const id = JSON.stringify([ns, label]);
      const entry = incomplete.get(id) ?? { name: label, namespace: ns, locations: [] };
      if (!entry.locations.some((item) => locationKey(item) === locationKey(location)))
        entry.locations.push(location);
      incomplete.set(id, entry);
      continue;
    }

    const ref = object(object(manifest.spec).scaleTargetRef);
    if (!nonempty(ref.apiVersion) || !nonempty(ref.kind) || !nonempty(ref.name)) {
      const id = hpaKey(namespace, name);
      const entry = incomplete.get(id) ?? { name, namespace, locations: [] };
      if (!entry.locations.some((item) => locationKey(item) === locationKey(location)))
        entry.locations.push(location);
      incomplete.set(id, entry);
      continue;
    }

    const target: CompetingTarget = {
      namespace,
      apiVersion: ref.apiVersion,
      kind: ref.kind,
      name: ref.name,
    };
    const key = hpaKey(namespace, name);
    const entry = observations.get(key) ?? {
      name,
      namespace,
      targets: new Set<string>(),
      locations: new Map<string, HpaSourceLocation>(),
    };
    const keyForTarget = targetKey(target);
    entry.targets.add(keyForTarget);
    targets.set(keyForTarget, target);
    entry.locations.set(locationKey(location), location);
    observations.set(key, entry);
  }

  const contradictory = [...observations.values()].filter((hpa) => hpa.targets.size > 1);
  const valid = [...observations.values()].filter((hpa) => hpa.targets.size === 1);
  const byTarget = new Map<string, Map<string, CompetingHpa>>();
  for (const hpa of valid) {
    const key = [...hpa.targets][0]!;
    const group = byTarget.get(key) ?? new Map<string, CompetingHpa>();
    group.set(hpaKey(hpa.namespace, hpa.name), {
      name: hpa.name,
      namespace: hpa.namespace,
      locations: sortLocations([...hpa.locations.values()]),
    });
    byTarget.set(key, group);
  }

  const conflicts = [...byTarget.entries()]
    .filter(([, hpas]) => hpas.size > 1)
    .map(([key, hpas]) => ({
      target: targets.get(key)!,
      hpas: [...hpas.values()].sort(
        (a, b) => compareText(a.namespace, b.namespace) || compareText(a.name, b.name),
      ),
    }))
    .sort((a, b) => compareText(targetKey(a.target), targetKey(b.target)));

  const toHpa = (hpa: (typeof contradictory)[number]): CompetingHpa => ({
    name: hpa.name,
    namespace: hpa.namespace,
    locations: sortLocations([...hpa.locations.values()]),
  });
  const contradictoryHpas = contradictory
    .map(toHpa)
    .sort((a, b) => compareText(a.namespace, b.namespace) || compareText(a.name, b.name));
  const incompleteHpas = [...incomplete.values()]
    .map((hpa) => ({ ...hpa, locations: sortLocations(hpa.locations) }))
    .sort((a, b) => compareText(a.namespace, b.namespace) || compareText(a.name, b.name));
  const status: HpaCompetingTargetsStatus =
    contradictoryHpas.length > 0
      ? 'contradictory-observations'
      : conflicts.length > 0
        ? 'competing-targets'
        : incompleteHpas.length > 0 || !complete
          ? 'coverage-unknown'
          : 'clean';

  return {
    headSha,
    clusterScope,
    evidenceLevel: 'model_inferred',
    status,
    conflicts,
    contradictoryHpas,
    incompleteHpas,
  };
}
