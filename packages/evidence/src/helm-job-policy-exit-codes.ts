import { projectHelmRenderInventory } from './helm-render-inventory.js';
import type { ManifestResource } from './manifest-validation-evidence.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];

export interface HelmJobPolicyExitCodesInput extends InventoryInput {
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly (ManifestResource & { readonly podFailurePolicy?: unknown })[];
  }[];
}

interface JobSource {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly job: string;
  readonly namespace?: string;
  readonly evidenceLevel: 'static_tool';
}

type Action = 'Ignore' | 'Count' | 'FailJob' | 'FailIndex';

interface ExitRule {
  readonly action: Action;
  readonly containerName: string;
  readonly codes: readonly number[];
}

type RuleProblem =
  | 'invalid-rule'
  | 'unsupported-action'
  | 'unsupported-predicate'
  | 'unsupported-operator'
  | 'unknown-container'
  | 'invalid-exit-codes';

interface Assessment extends JobSource {
  readonly ruleIndex: number;
  readonly action: Action;
  readonly containerName: string;
  readonly status: 'no-overlap' | 'partial-overlap' | 'shadowed';
  readonly coveredCodes: readonly number[];
  readonly uncoveredCodes: readonly number[];
  readonly coveringRuleIndexes: readonly number[];
}

type Diagnostic =
  | { code: 'render-unavailable'; evidenceLevel: 'static_tool'; ruleIndex?: never }
  | (JobSource & { code: 'invalid-policy'; ruleIndex?: never })
  | (JobSource & { code: RuleProblem; ruleIndex: number });

const MAX_RULES = 10_000;
const MAX_RULES_PER_JOB = 20;
const MAX_VALUES_PER_RULE = 255;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ascending = (a: number, b: number) => a - b;

function readRule(rule: unknown): ExitRule | RuleProblem {
  if (!isRecord(rule)) return 'invalid-rule';
  const { action, onExitCodes, onPodConditions } = rule;
  if (action !== 'Ignore' && action !== 'Count' && action !== 'FailJob' && action !== 'FailIndex')
    return 'unsupported-action';
  if (onPodConditions !== undefined || !isRecord(onExitCodes)) return 'unsupported-predicate';
  const { operator, containerName, values } = onExitCodes;
  if (operator !== 'In') return 'unsupported-operator';
  if (
    typeof containerName !== 'string' ||
    containerName.length > 63 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(containerName)
  )
    return 'unknown-container';

  if (!Array.isArray(values) || values.length === 0) return 'invalid-exit-codes';
  if (values.length > MAX_VALUES_PER_RULE) throw new Error('invalid normalized input');
  const codes = new Set<number>();
  for (const value of values) {
    if (!Number.isInteger(value) || value === 0 || value < -(2 ** 31) || value >= 2 ** 31)
      return 'invalid-exit-codes';
    codes.add(value);
  }
  return { action, containerName, codes: [...codes].sort(ascending) };
}

function assessRules(
  source: JobSource,
  rules: readonly unknown[],
  assessments: Assessment[],
  diagnostics: Diagnostic[],
) {
  // A later overlap cannot replace the first supported match for a code.
  const byContainer = new Map<string, Map<number, number>>();
  for (const [ruleIndex, raw] of rules.entries()) {
    const rule = readRule(raw);
    if (typeof rule === 'string') {
      diagnostics.push({ ...source, ruleIndex, code: rule });
      continue;
    }

    const { action, containerName, codes } = rule;
    const firstMatch = byContainer.get(containerName) ?? new Map<number, number>();
    byContainer.set(containerName, firstMatch);
    const covering = new Set<number>();
    const coveredCodes: number[] = [];
    const uncoveredCodes: number[] = [];
    for (const code of codes) {
      const earlier = firstMatch.get(code);
      if (earlier === undefined) {
        uncoveredCodes.push(code);
        firstMatch.set(code, ruleIndex);
      } else {
        coveredCodes.push(code);
        covering.add(earlier);
      }
    }
    assessments.push({
      ...source,
      ruleIndex,
      action,
      containerName,
      status:
        uncoveredCodes.length === 0
          ? 'shadowed'
          : coveredCodes.length === 0
            ? 'no-overlap'
            : 'partial-overlap',
      coveredCodes,
      uncoveredCodes,
      coveringRuleIndexes: [...covering].sort(ascending),
    });
  }
}

/** Reviews explicit predicates in a single normalized render, without running Helm or a Job. */
export function inspectHelmJobPolicyExitCodes(input: HelmJobPolicyExitCodesInput) {
  const { chart, renderRevision, completeness } = projectHelmRenderInventory(input);
  const ruleAssessments: Assessment[] = [];
  const diagnostics: Diagnostic[] = [];
  const result = {
    chart,
    renderRevision,
    completeness,
    ruleAssessments,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
  if (completeness !== 'complete') {
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });
    return { ...result, status: 'inconclusive' as const, findings: [] };
  }

  let ruleCount = 0;
  for (const template of input.templates.toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )) {
    for (const document of template.documents.toSorted(
      (a, b) => a.documentIndex - b.documentIndex,
    )) {
      if (document.apiVersion !== 'batch/v1' || document.kind !== 'Job') continue;
      const { podFailurePolicy, name, namespace, documentIndex } = document;
      if (podFailurePolicy === undefined) continue;
      const source: JobSource = {
        templatePath: template.path,
        documentIndex,
        job: name,
        ...(namespace === undefined ? {} : { namespace }),
        evidenceLevel: 'static_tool',
      };
      const rules = isRecord(podFailurePolicy) ? podFailurePolicy.rules : undefined;
      if (!Array.isArray(rules) || rules.length === 0) {
        diagnostics.push({ ...source, code: 'invalid-policy' });
        continue;
      }
      ruleCount += rules.length;
      if (rules.length > MAX_RULES_PER_JOB || ruleCount > MAX_RULES)
        throw new Error('invalid normalized input');
      assessRules(source, rules, ruleAssessments, diagnostics);
    }
  }
  return {
    ...result,
    status: 'complete' as const,
    findings: ruleAssessments.filter((item) => item.status === 'shadowed'),
  };
}
