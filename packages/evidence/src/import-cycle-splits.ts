import { compareImportCycles, type ImportCycle, type ImportModule } from './import-cycle-delta.js';

/** Reports residual cyclic groups after an existing cyclic component changes. */
export const IMPORT_CYCLE_SPLITS_VERSION = '1.0.0';
const OUTPUT_MODULE_LIMIT = 10_000;

export interface ImportCycleSplitGroup {
  readonly modules: readonly string[];
  readonly witness: readonly string[];
}

export interface ImportCycleSplit {
  readonly status: 'split' | 'split_with_outsider_merger';
  readonly originalModules: readonly string[];
  readonly survivingGroups: readonly ImportCycleSplitGroup[];
  readonly deletedModules: readonly string[];
  readonly repairedModules: readonly string[];
}

export function compareImportCycleSplits(input: {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
}): {
  readonly validatorVersion: ReturnType<typeof compareImportCycles>['validatorVersion'];
  readonly adapterVersion: typeof IMPORT_CYCLE_SPLITS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'budget_exceeded';
  readonly splits: readonly ImportCycleSplit[];
} {
  const comparison = compareImportCycles(input);
  const headModules = new Set(input.head.map((record) => record.module));
  const originalCycles = compareImportCycles({ base: input.base, head: input.base }).cycles;
  const originalIdByModule = new Map<string, number>();
  originalCycles.forEach((cycle, id) =>
    cycle.modules.forEach((module) => originalIdByModule.set(module, id)),
  );
  const groupsByOriginalId = originalCycles.map(() => [] as ImportCycle[]);
  for (const cycle of comparison.cycles) {
    const originalIds = new Set<number>();
    for (const module of cycle.modules) {
      const id = originalIdByModule.get(module);
      if (id !== undefined) originalIds.add(id);
    }
    for (const id of originalIds) groupsByOriginalId[id]!.push(cycle);
  }

  const splits: ImportCycleSplit[] = [];
  let outputModuleCount = 0;

  for (const [id, oldCycle] of originalCycles.entries()) {
    const original = new Set(oldCycle.modules);
    const groups = groupsByOriginalId[id]!;
    if (groups.length < 2) continue;

    const survivingMembers = new Set(
      groups.flatMap((cycle) => cycle.modules.filter((module) => original.has(module))),
    );
    const deletedModules = oldCycle.modules.filter((module) => !headModules.has(module));
    const repairedModules = oldCycle.modules.filter(
      (module) => headModules.has(module) && !survivingMembers.has(module),
    );
    outputModuleCount +=
      oldCycle.modules.length +
      deletedModules.length +
      repairedModules.length +
      groups.reduce((count, cycle) => count + cycle.modules.length + cycle.witness.length, 0);
    if (outputModuleCount > OUTPUT_MODULE_LIMIT) {
      return {
        validatorVersion: comparison.validatorVersion,
        adapterVersion: IMPORT_CYCLE_SPLITS_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'budget_exceeded',
        splits: [],
      };
    }
    splits.push({
      status: groups.some((cycle) => cycle.modules.some((module) => !original.has(module)))
        ? 'split_with_outsider_merger'
        : 'split',
      originalModules: oldCycle.modules,
      survivingGroups: groups.map(({ modules, witness }) => ({ modules, witness })),
      deletedModules,
      repairedModules,
    });
  }

  return {
    validatorVersion: comparison.validatorVersion,
    adapterVersion: IMPORT_CYCLE_SPLITS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'complete',
    splits,
  };
}
