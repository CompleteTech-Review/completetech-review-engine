import { z } from 'zod';
import { bindApiContractCases } from './api-contract-case-binding.js';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Tool = z.enum(['schemathesis', 'pact', 'newman']);
const Outcome = z.enum(['failed', 'passed', 'skipped']);
const Part = z.strictObject({
  id: Id,
  tool: Tool,
  cases: z.array(z.strictObject({ id: Id, outcome: Outcome })).max(2000),
});
const Inventory = z.strictObject({
  scope: Scope,
  findings: z
    .array(
      z.strictObject({
        id: Id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
});
const Association = z.strictObject({
  scope: Scope,
  reportId: Id,
  caseId: Id,
  findingId: Id,
});
const Input = z.strictObject({
  scope: Scope,
  inventory: Inventory,
  expected: z
    .array(z.strictObject({ runId: Id, shardId: Id }))
    .min(1)
    .max(64),
  shards: z
    .array(
      z.strictObject({
        scope: Scope,
        runId: Id,
        shardId: Id,
        reports: z.array(Part).max(200),
      }),
    )
    .max(64),
  associations: z.array(Association).max(2000),
});

function sameScope(a: z.infer<typeof Scope>, b: z.infer<typeof Scope>) {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}

function stableShard(shard: z.infer<typeof Input>['shards'][number]) {
  return JSON.stringify(shard.reports.map((report) => [report.id, report.tool, report.cases]));
}

/** Compose a complete trusted shard roster before allowing the case binder to evaluate it. */
export function assembleApiContractShards(input: z.input<typeof Input>) {
  const value = Input.parse(input);
  if (!sameScope(value.scope, value.inventory.scope))
    throw new TypeError('Inventory scope mismatch');
  if (value.associations.some((association) => !sameScope(value.scope, association.scope)))
    throw new TypeError('Association scope mismatch');
  const expected = new Set<string>();
  for (const shard of value.expected) {
    const key = JSON.stringify([shard.runId, shard.shardId]);
    if (expected.has(key)) throw new TypeError('Duplicate expected shard');
    expected.add(key);
  }

  const received = new Map<string, (typeof value.shards)[number]>();
  for (const shard of value.shards) {
    if (!sameScope(value.scope, shard.scope)) throw new TypeError('Shard scope mismatch');
    const key = JSON.stringify([shard.runId, shard.shardId]);
    if (!expected.has(key)) throw new TypeError('Unexpected shard');
    const previous = received.get(key);
    if (previous) {
      if (stableShard(previous) !== stableShard(shard))
        throw new TypeError('Conflicting shard redelivery');
      continue;
    }
    received.set(key, shard);
  }

  const missing = value.expected.filter(
    (shard) => !received.has(JSON.stringify([shard.runId, shard.shardId])),
  );
  if (missing.length > 0) return { complete: false as const, missing };

  const reports = new Map<
    string,
    { id: string; tool: z.infer<typeof Tool>; cases: Map<string, z.infer<typeof Outcome>> }
  >();
  const ownership = new Map<string, string>();
  let totalCases = 0;
  for (const [shardKey, shard] of received) {
    for (const part of shard.reports) {
      const reportKey = JSON.stringify([part.id]);
      let report = reports.get(reportKey);
      if (report && report.tool !== part.tool)
        throw new TypeError('Conflicting report tool identity');
      if (!report) {
        report = { id: part.id, tool: part.tool, cases: new Map() };
        reports.set(reportKey, report);
      }
      for (const testCase of part.cases) {
        const caseKey = JSON.stringify([part.id, testCase.id]);
        const owner = ownership.get(caseKey);
        if (owner !== undefined && owner !== shardKey) {
          const previousOutcome = reports.get(reportKey)?.cases.get(testCase.id);
          if (previousOutcome !== testCase.outcome)
            throw new TypeError('Conflicting case outcomes across shards');
          throw new TypeError('Duplicate case ownership across shards');
        }
        if (owner === shardKey) throw new TypeError('Duplicate report case identity within shard');
        ownership.set(caseKey, shardKey);
        report.cases.set(testCase.id, testCase.outcome);
        totalCases += 1;
        if (totalCases > 2000) throw new TypeError('Snapshot exceeds 2000 total cases');
      }
    }
  }

  return {
    complete: true as const,
    missing: [],
    result: bindApiContractCases({
      scope: value.scope,
      inventory: value.inventory,
      snapshot: {
        scope: value.scope,
        complete: true,
        reports: [...reports.values()].map((report) => ({
          id: report.id,
          tool: report.tool,
          cases: [...report.cases].map(([id, outcome]) => ({ id, outcome })),
        })),
      },
      associations: value.associations,
    }),
  };
}
