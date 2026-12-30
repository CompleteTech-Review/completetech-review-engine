import { z } from 'zod';
import {
  evaluateAccessFirstCi,
  type AccessFirstCiFinding,
  type AccessFirstCiScope,
} from './access-first-ci.js';

const identifier = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\w.-]+$/);
const targetPath = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
  );
const nodeSchema = z.object({ targets: z.array(targetPath).min(1).max(20) }).strict();
const ruleSchema = z.object({ id: identifier, nodes: z.array(nodeSchema).max(100) }).strict();
const reportSchema = z
  .object({
    violations: z.array(ruleSchema).max(100),
    passes: z.array(ruleSchema).max(100),
    incomplete: z.array(ruleSchema).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    const rules = [...value.violations, ...value.passes, ...value.incomplete];
    const nodeCount = rules.reduce((count, rule) => count + rule.nodes.length, 0);
    const targetCount = rules.reduce(
      (count, rule) => count + rule.nodes.reduce((nodes, node) => nodes + node.targets.length, 0),
      0,
    );
    if (nodeCount > 200 || targetCount > 1000)
      ctx.addIssue({ code: 'custom', message: 'Axe subset exceeds its bound' });
  });
const trustSchema = z
  .object({
    scope: z
      .object({
        installationId: z.number().int().positive().safe(),
        repositoryId: z.number().int().positive().safe(),
        headSha: z.string().regex(/^[a-f0-9]{40}$/),
      })
      .strict(),
    source: z.enum(['test', 'runtime']),
    tier: z.union([z.literal(1), z.literal(2)]),
    execution: z.enum(['completed', 'skipped']),
  })
  .strict();
const mappingSchema = z.object({ axeTarget: targetPath, findingTarget: targetPath }).strict();

export type AccessFirstAxeReport = z.infer<typeof reportSchema>;
export type AccessFirstAxeTrust = z.infer<typeof trustSchema>;
export type AccessFirstAxeTargetMapping = z.infer<typeof mappingSchema>;

/** Adapts a small sanitized axe subset. Provenance and exact identity are caller assertions. */
export function evaluateAccessFirstAxeObservations(
  finding: AccessFirstCiFinding,
  reportInput: AccessFirstAxeReport,
  trustInput: AccessFirstAxeTrust,
  mappingsInput: readonly AccessFirstAxeTargetMapping[],
) {
  const report = reportSchema.parse(reportInput);
  const trust = trustSchema.parse(trustInput);
  const mappings = z.array(mappingSchema).max(500).parse(mappingsInput);
  const scope: AccessFirstCiScope = trust.scope;
  if (
    finding.installationId !== scope.installationId ||
    finding.repositoryId !== scope.repositoryId ||
    finding.headSha !== scope.headSha
  )
    throw new TypeError('AccessFirst axe scope mismatch');

  const targetMap = new Map<string, string>();
  for (const mapping of mappings) {
    const previous = targetMap.get(mapping.axeTarget);
    if (previous !== undefined && previous !== mapping.findingTarget)
      throw new TypeError('Ambiguous AccessFirst axe target mapping');
    targetMap.set(mapping.axeTarget, mapping.findingTarget);
  }

  const stats = { violations: 0, mappedViolations: 0, passes: 0, incomplete: 0 };
  const evidence = [] as Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    tool: 'axe-core';
    tier: 1 | 2;
    rule: string;
    target: string;
    outcome: 'failed' | 'passed';
    source: 'test' | 'runtime';
  }>;
  for (const [kind, rules] of [
    ['violation', report.violations],
    ['pass', report.passes],
    ['incomplete', report.incomplete],
  ] as const) {
    for (const rule of rules) {
      for (const node of rule.nodes) {
        if (kind === 'incomplete') stats.incomplete++;
        else if (kind === 'pass') stats.passes++;
        else stats.violations++;
        if (kind === 'incomplete' || trust.execution === 'skipped') continue;
        for (const axeTarget of node.targets) {
          const findingTarget = targetMap.get(axeTarget);
          if (findingTarget === undefined) continue;
          if (kind === 'violation' && rule.id === finding.rule && findingTarget === finding.target)
            stats.mappedViolations++;
          evidence.push({
            ...scope,
            tool: 'axe-core',
            tier: trust.tier,
            rule: rule.id,
            target: findingTarget,
            outcome: kind === 'violation' ? 'failed' : 'passed',
            source: trust.source,
          });
        }
      }
    }
  }
  const result = evaluateAccessFirstCi(scope, finding, evidence);
  const status =
    trust.execution === 'skipped'
      ? 'Axe check was skipped; its observations are incomplete.'
      : stats.incomplete > 0
        ? `Axe reported ${stats.incomplete} incomplete node observation(s).`
        : stats.mappedViolations > 0
          ? 'Axe reported a mapped violation for this finding.'
          : stats.violations > 0
            ? 'Axe reported violations, but none mapped to this finding.'
            : stats.passes > 0
              ? 'Axe reported passing nodes; no failure was confirmed for this finding.'
              : 'Axe supplied no node observations.';
  const message = `${result.card} ${status}`;
  return Object.freeze({
    ...result,
    card: message,
    summary: message,
    observations: Object.freeze({ ...stats }),
  });
}
