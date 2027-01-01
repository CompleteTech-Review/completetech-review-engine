import { repositoryRelativePath } from './changed-lines.js';
import { compareImportCycles, type ImportModule } from './import-cycle-delta.js';

export const PROMETHEUS_RECORDING_CYCLE_DELTA_VERSION = '1.0.0';
const RULE_LIMIT = 1_000;
const READ_LIMIT = 10_000;

interface Producer {
  readonly ruleset: string;
  readonly group: string;
  readonly ruleId: string;
}

export interface RecordingOutput extends Producer {
  readonly metric: string;
  readonly file: string;
  readonly groupIndex: number;
  readonly ruleIndex: number;
  readonly line: number;
}

export type RecordingRead =
  | { readonly kind: 'recording'; readonly metric: string; readonly producer: Producer }
  | { readonly kind: 'raw' | 'unresolved'; readonly metric: string };

type Unavailable = { readonly status: 'omitted' | 'parse_failed' | 'incomplete' };

interface RecordingRule extends RecordingOutput {
  readonly relations:
    { readonly status: 'complete'; readonly reads: readonly RecordingRead[] } | Unavailable;
}

export type RecordingCycleInventory =
  { readonly status: 'complete'; readonly rules: readonly RecordingRule[] } | Unavailable;

type Snapshot = 'base' | 'head';

interface UnassessedRead {
  readonly snapshot: Snapshot;
  readonly reader: RecordingOutput;
  readonly metric: string;
  readonly reason: 'unresolved' | 'multiple-producers';
}

interface RecordingCycle {
  readonly status: 'new' | 'existing' | 'uncertain';
  readonly members: readonly RecordingOutput[];
  readonly witness: readonly RecordingOutput[];
}

export interface RecordingCycleDelta {
  readonly validatorVersion: typeof PROMETHEUS_RECORDING_CYCLE_DELTA_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'compared' | 'partial' | 'incomplete';
  readonly unavailable?: readonly Snapshot[];
  readonly cycles: readonly RecordingCycle[];
  readonly unassessed: readonly UnassessedRead[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function complete<T extends { readonly status: 'complete' }>(value: T | Unavailable): value is T {
  if (!record(value)) invalid();
  if (value.status === 'complete') return true;
  if (
    value.status === 'omitted' ||
    value.status === 'parse_failed' ||
    value.status === 'incomplete'
  )
    return false;
  return invalid();
}

function validName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(name) &&
    name.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function validMetric(name: string): boolean {
  return typeof name === 'string' && /^[a-zA-Z_:][a-zA-Z0-9_:]{0,511}$/.test(name);
}

function validFile(file: string): boolean {
  if (typeof file !== 'string' || file.length > 1024) return false;
  try {
    return repositoryRelativePath(file, 'invalid_input') === file;
  } catch {
    return false;
  }
}

function producerKey(producer: Producer): string {
  if (
    !record(producer) ||
    !validName(producer.ruleset) ||
    !validName(producer.group) ||
    !validName(producer.ruleId)
  )
    invalid();
  return [producer.ruleset, producer.group, producer.ruleId].join('\0');
}

function outputKey(producerId: string, metric: string): string {
  return producerId + '\0' + metric;
}

interface Inventory {
  outputs: Map<string, RecordingOutput>;
  reads: Map<string, readonly RecordingRead[]>;
  byMetric: Map<string, string[]>;
}

function indexInventory(input: RecordingCycleInventory): Inventory | undefined {
  if (!complete(input)) return undefined;
  if (!Array.isArray(input.rules) || input.rules.length > RULE_LIMIT) invalid();
  const outputs = new Map<string, RecordingOutput>();
  const reads = new Map<string, readonly RecordingRead[]>();
  const byMetric = new Map<string, string[]>();
  const producers = new Set<string>();
  let count = 0;
  for (const rule of input.rules) {
    const id = producerKey(rule);
    const { ruleset, group, ruleId, metric, file, groupIndex, ruleIndex, line, relations } = rule;
    if (
      producers.has(id) ||
      !validMetric(metric) ||
      !validFile(file) ||
      !Number.isSafeInteger(groupIndex) ||
      groupIndex < 0 ||
      !Number.isSafeInteger(ruleIndex) ||
      ruleIndex < 0 ||
      !Number.isSafeInteger(line) ||
      line < 1
    )
      invalid();
    producers.add(id);
    const key = outputKey(id, metric);
    outputs.set(key, { ruleset, group, ruleId, metric, file, groupIndex, ruleIndex, line });
    const scopedMetric = ruleset + '\0' + metric;
    const candidates = byMetric.get(scopedMetric) ?? [];
    candidates.push(key);
    byMetric.set(scopedMetric, candidates);

    if (!complete(relations)) continue;
    if (!Array.isArray(relations.reads)) invalid();
    count += relations.reads.length;
    if (count > READ_LIMIT) invalid();
    reads.set(key, relations.reads);
  }
  if (reads.size !== outputs.size) return undefined;
  return { outputs, reads, byMetric };
}

function graph(inventory: Inventory, snapshot: Snapshot, ids: Map<string, string>) {
  const confirmed: ImportModule[] = [];
  const possible: ImportModule[] = [];
  const unassessed: UnassessedRead[] = [];
  let possibleEdges = 0;
  for (const key of [...inventory.outputs.keys()].sort()) {
    const reader = inventory.outputs.get(key)!;
    const targets = new Set<string>();
    const uncertain = new Map<string, readonly string[]>();
    for (const read of inventory.reads.get(key)!) {
      if (!record(read) || !validMetric(read.metric)) invalid();
      const candidates = inventory.byMetric.get(reader.ruleset + '\0' + read.metric) ?? [];
      if (read.kind === 'recording') {
        const target = outputKey(producerKey(read.producer), read.metric);
        if (read.producer.ruleset !== reader.ruleset || !inventory.outputs.has(target)) invalid();
        if (candidates.length === 1) {
          targets.add(ids.get(target)!);
          continue;
        }
      } else {
        if ('producer' in read) invalid();
        if (read.kind === 'raw') continue;
        if (read.kind !== 'unresolved') invalid();
      }
      uncertain.set(read.metric, candidates);
    }
    const module = ids.get(key)!;
    confirmed.push({ module, imports: [...targets] });
    possibleEdges += targets.size;
    if (possibleEdges > READ_LIMIT) invalid();
    // Only the base uncertainty check can use candidate edges. They never enter a witness.
    for (const metric of [...uncertain.keys()].sort()) {
      const candidates = uncertain.get(metric)!;
      const reason = candidates.length > 1 ? 'multiple-producers' : 'unresolved';
      unassessed.push({ snapshot, reader, metric, reason });
      if (snapshot === 'base') {
        possibleEdges += candidates.length;
        if (possibleEdges > READ_LIMIT) invalid();
        for (const candidate of candidates) targets.add(ids.get(candidate)!);
      }
    }
    if (snapshot === 'base') possible.push({ module, imports: [...targets] });
  }
  return { confirmed, possible, unassessed };
}

/** Compare structural feedback in two complete, caller-resolved rule inventories. */
export function comparePrometheusRecordingCycleDelta(input: {
  readonly base: RecordingCycleInventory;
  readonly head: RecordingCycleInventory;
}): RecordingCycleDelta {
  if (!record(input)) invalid();
  const metadata = {
    validatorVersion: PROMETHEUS_RECORDING_CYCLE_DELTA_VERSION,
    evidenceCeiling: 'static_tool',
  } as const;
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  if (!base || !head) {
    const unavailable: Snapshot[] = [];
    if (!base) unavailable.push('base');
    if (!head) unavailable.push('head');
    return { ...metadata, status: 'incomplete', unavailable, cycles: [], unassessed: [] };
  }

  // Give the bounded import graph comparator safe, order-preserving IDs shared across revisions.
  const keys = [...new Set([...base.outputs.keys(), ...head.outputs.keys()])].sort();
  const ids = new Map(keys.map((key, i) => [key, String(i).padStart(4, '0')]));
  const before = graph(base, 'base', ids);
  const after = graph(head, 'head', ids);
  const unassessed = [...before.unassessed, ...after.unassessed];
  const { cycles } = compareImportCycles({ base: before.confirmed, head: after.confirmed });
  const possiblyExisting = new Set<string>();
  if (before.unassessed.length && cycles.some((cycle) => cycle.status === 'new')) {
    const possible = compareImportCycles({ base: before.possible, head: after.confirmed });
    for (const cycle of possible.cycles) {
      if (cycle.status === 'existing') possiblyExisting.add(cycle.modules[0]!);
    }
  }
  const locate = (id: string) => head.outputs.get(keys[Number(id)]!)!;
  return {
    ...metadata,
    status: unassessed.length ? 'partial' : 'compared',
    cycles: cycles.map(({ status, modules, witness }) => ({
      status: status === 'new' && possiblyExisting.has(modules[0]!) ? 'uncertain' : status,
      members: modules.map(locate),
      witness: witness.map(locate),
    })),
    unassessed,
  };
}
