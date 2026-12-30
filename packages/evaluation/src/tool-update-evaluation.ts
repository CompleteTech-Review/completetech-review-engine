import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  comparePrecision,
  type PrecisionComparison,
  type RegressionPolicy,
} from './regression-policy.js';

/** The caller must validate both inventories against the v1 tool-pack schema. */
export interface ToolInventory {
  readonly schemaVersion: 1;
  readonly tools: Readonly<
    Record<string, { readonly version: string; readonly normalizer: string }>
  >;
}
export interface ToolEvaluation {
  readonly toolId: string;
  readonly baseline: EvaluationReceipt;
  readonly candidate: EvaluationReceipt;
}
/** Independently trusted associations, not derived from the evaluations being checked. */
export interface ToolEvaluationBinding {
  readonly toolId: string;
  readonly baseline: { readonly inventoryDigest: string; readonly receiptDigest: string };
  readonly candidate: { readonly inventoryDigest: string; readonly receiptDigest: string };
}
export interface ToolUpdateInput {
  readonly before: ToolInventory;
  readonly after: ToolInventory;
  readonly evaluations: readonly ToolEvaluation[];
  readonly bindings: readonly ToolEvaluationBinding[];
  readonly policy: RegressionPolicy;
}
export interface ToolChange {
  readonly toolId: string;
  readonly kind: 'added' | 'removed' | 'changed';
  readonly comparison: PrecisionComparison | null;
}
export interface ToolUpdateResult {
  readonly status: 'unchanged' | 'passed' | 'failed';
  readonly changes: readonly ToolChange[];
}

function matchingCaseInventory(baseline: EvaluationReceipt, candidate: EvaluationReceipt): boolean {
  if (baseline.results.length === 0 || candidate.results.length === 0) return false;
  const cases = new Map<
    string,
    { caseDigest: string; headDigest: string; expectedFindings: number; clean: boolean }
  >();
  const isDigest = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-fA-F0-9]{64}$/.test(value);
  for (const item of baseline.results) {
    if (
      typeof item.caseId !== 'string' ||
      item.caseId.length === 0 ||
      cases.has(item.caseId) ||
      !isDigest(item.caseDigest) ||
      !isDigest(item.headDigest) ||
      !Number.isSafeInteger(item.expectedFindings) ||
      item.expectedFindings < 0 ||
      typeof item.clean !== 'boolean'
    )
      return false;
    cases.set(item.caseId, {
      caseDigest: item.caseDigest,
      headDigest: item.headDigest,
      expectedFindings: item.expectedFindings,
      clean: item.clean,
    });
  }
  if (candidate.results.length !== cases.size) return false;
  const seen = new Set<string>();
  for (const item of candidate.results) {
    const expected = cases.get(item.caseId);
    if (
      !expected ||
      seen.has(item.caseId) ||
      !isDigest(item.caseDigest) ||
      !isDigest(item.headDigest) ||
      !Number.isSafeInteger(item.expectedFindings) ||
      item.expectedFindings < 0 ||
      typeof item.clean !== 'boolean' ||
      item.caseDigest !== expected.caseDigest ||
      item.headDigest !== expected.headDigest ||
      item.expectedFindings !== expected.expectedFindings ||
      item.clean !== expected.clean
    )
      return false;
    seen.add(item.caseId);
  }
  return seen.size === cases.size;
}

/** Compare supplied evidence offline; the caller authenticates and authorizes all inputs. */
export function evaluateToolUpdate(input: ToolUpdateInput): ToolUpdateResult {
  const { before, after, evaluations, bindings, policy } = input;
  const ids = [...new Set([...Object.keys(before.tools), ...Object.keys(after.tools)])].sort();
  const changes: { -readonly [K in keyof ToolChange]: ToolChange[K] }[] = [];
  for (const toolId of ids) {
    const oldTool = Object.hasOwn(before.tools, toolId) ? before.tools[toolId] : undefined;
    const newTool = Object.hasOwn(after.tools, toolId) ? after.tools[toolId] : undefined;
    if (
      oldTool &&
      newTool &&
      oldTool.version === newTool.version &&
      oldTool.normalizer === newTool.normalizer
    )
      continue;
    const kind = !oldTool ? 'added' : !newTool ? 'removed' : 'changed';
    changes.push({ toolId, kind, comparison: null });
  }
  if (changes.length === 0) return { status: 'unchanged', changes };

  let beforeDigest: string;
  let afterDigest: string;
  try {
    beforeDigest = evaluationDocumentDigest(before);
    afterDigest = evaluationDocumentDigest(after);
  } catch {
    // Inventories that cannot be digested cannot be bound to trusted evidence.
    return { status: 'failed', changes };
  }

  for (const change of changes) {
    const { toolId } = change;
    const pairs = evaluations.filter((entry) => entry.toolId === toolId);
    const associations = bindings.filter((entry) => entry.toolId === toolId);
    let comparison: PrecisionComparison | null = null;
    if (policy !== undefined && pairs.length === 1 && associations.length === 1) {
      const pair = pairs[0]!;
      const binding = associations[0]!;
      try {
        const baseline = pair.baseline;
        const candidate = pair.candidate;
        if (
          typeof baseline.runId === 'string' &&
          baseline.runId.trim().length > 0 &&
          typeof candidate.runId === 'string' &&
          candidate.runId.trim().length > 0 &&
          baseline.runId !== candidate.runId &&
          matchingCaseInventory(baseline, candidate) &&
          binding.baseline.inventoryDigest === beforeDigest &&
          binding.candidate.inventoryDigest === afterDigest &&
          binding.baseline.receiptDigest === evaluationDocumentDigest(baseline) &&
          binding.candidate.receiptDigest === evaluationDocumentDigest(candidate)
        ) {
          comparison = comparePrecision(candidate, baseline, policy);
        }
      } catch {
        // Invalid evidence or policy cannot produce a passing decision.
      }
    }
    change.comparison = comparison;
  }
  return {
    status: changes.every((change) => change.comparison?.status === 'passed') ? 'passed' : 'failed',
    changes,
  };
}
