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

/** Compare supplied evidence offline; the caller authenticates and authorizes all inputs. */
export function evaluateToolUpdate(input: ToolUpdateInput): ToolUpdateResult {
  const { before, after, evaluations, bindings, policy } = input;
  const beforeDigest = evaluationDocumentDigest(before);
  const afterDigest = evaluationDocumentDigest(after);
  const ids = [...new Set([...Object.keys(before.tools), ...Object.keys(after.tools)])].sort();
  const changes: ToolChange[] = [];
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
    const pairs = evaluations.filter((entry) => entry.toolId === toolId);
    const associations = bindings.filter((entry) => entry.toolId === toolId);
    let comparison: PrecisionComparison | null = null;
    if (policy !== undefined && pairs.length === 1 && associations.length === 1) {
      const pair = pairs[0]!;
      const binding = associations[0]!;
      try {
        if (
          binding.baseline.inventoryDigest === beforeDigest &&
          binding.candidate.inventoryDigest === afterDigest &&
          binding.baseline.receiptDigest === evaluationDocumentDigest(pair.baseline) &&
          binding.candidate.receiptDigest === evaluationDocumentDigest(pair.candidate)
        ) {
          comparison = comparePrecision(pair.candidate, pair.baseline, policy);
        }
      } catch {
        // Invalid evidence or policy cannot produce a passing decision.
      }
    }
    changes.push({ toolId, kind, comparison });
  }
  return {
    status:
      changes.length === 0
        ? 'unchanged'
        : changes.every((change) => change.comparison?.status === 'passed')
          ? 'passed'
          : 'failed',
    changes,
  };
}
