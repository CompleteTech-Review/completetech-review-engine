/** Bounded offline review of normalized prompt template branches for newly unguarded optional variable reads. */
export const MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION = '1.0.0';

export const MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS = {
  maxTemplates: 256,
  maxInputsPerTemplate: 256,
  maxNodesPerTemplate: 2_000,
  maxChildrenPerBlock: 1_000,
  maxBranchDepth: 12,
  maxObjectDepth: 36,
  maxWidth: 1_000,
  maxTotalValues: 20_000,
  maxIdentifierLength: 128,
  maxDiagnostics: 512,
} as const;

export type ModelTemplateVariablePresence = 'present' | 'absent';
export type ModelTemplateBranchSide = 'then' | 'else';

export interface ModelTemplateVariableDeclaration {
  readonly variableId: string;
  readonly optional: boolean;
}

export type ModelTemplateBranchCondition =
  | { readonly kind: 'present'; readonly variableId: string }
  | { readonly kind: 'absent'; readonly variableId: string }
  | { readonly kind: 'unknown' };

export interface ModelTemplateLiteralNode {
  readonly kind: 'literal';
  readonly line?: number;
}

export interface ModelTemplateSubstitutionNode {
  readonly kind: 'substitution';
  readonly useSiteId: string;
  readonly variableId: string;
  readonly line: number;
  readonly hasFallback: boolean;
}

export interface ModelTemplateConditionalNode {
  readonly kind: 'conditional';
  readonly condition: ModelTemplateBranchCondition;
  readonly thenBranch: readonly ModelTemplateBranchNode[];
  readonly elseBranch?: readonly ModelTemplateBranchNode[];
}

export type ModelTemplateBranchNode =
  ModelTemplateLiteralNode | ModelTemplateSubstitutionNode | ModelTemplateConditionalNode;

export interface ModelTemplateBranchDocument {
  readonly templateId: string;
  readonly inputs: readonly ModelTemplateVariableDeclaration[];
  readonly body: readonly ModelTemplateBranchNode[];
}

export interface ModelTemplateOptionalBranchInventory {
  readonly templates: readonly ModelTemplateBranchDocument[];
}

export interface ModelTemplateConditionStep {
  readonly variableId: string;
  readonly test: ModelTemplateVariablePresence;
  readonly branch: ModelTemplateBranchSide;
  readonly outcome: ModelTemplateVariablePresence;
}

export type ModelTemplateOptionalBranchDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'unguarded-optional-variable-read';
      readonly templateId: string;
      readonly useSiteId: string;
      readonly variableId: string;
      readonly line: number;
      readonly conditionPath: readonly ModelTemplateConditionStep[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateOptionalBranchesResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateOptionalBranchDiagnostic[];
}

type RecordValue = Record<string, unknown>;

interface ParsedLiteralNode {
  readonly kind: 'literal';
}

interface ParsedSubstitutionNode {
  readonly kind: 'substitution';
  readonly useSiteId: string;
  readonly variableId: string;
  readonly line: number;
  readonly hasFallback: boolean;
}

interface ParsedConditionalNode {
  readonly kind: 'conditional';
  readonly condition: {
    readonly kind: ModelTemplateVariablePresence;
    readonly variableId: string;
  };
  readonly thenBranch: readonly ParsedNode[];
  readonly elseBranch: readonly ParsedNode[];
}

type ParsedNode = ParsedLiteralNode | ParsedSubstitutionNode | ParsedConditionalNode;

interface ParsedTemplate {
  readonly templateId: string;
  readonly inputs: ReadonlyMap<string, boolean>;
  readonly body: readonly ParsedNode[];
}

interface UnguardedRead {
  readonly templateId: string;
  readonly useSiteId: string;
  readonly variableId: string;
  readonly line: number;
  readonly conditionPath: readonly ModelTemplateConditionStep[];
}

const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

function isPlainRecord(value: unknown): value is RecordValue {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasOnlyKeys(value: RecordValue, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxIdentifierLength &&
    IDENTIFIER.test(value)
  );
}

function isPositiveLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function withinStructuralLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();

  function visit(node: unknown, depth: number): boolean {
    if (
      ++count > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxTotalValues ||
      depth > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxObjectDepth
    ) {
      return false;
    }
    if (typeof node === 'string') {
      return node.length <= MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxIdentifierLength;
    }
    if (node === null || node === undefined || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) return false;

    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxWidth + (array ? 1 : 0) ||
      (array &&
        (node.length > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxWidth ||
          keys.length !== node.length + 1))
    ) {
      return false;
    }

    for (const key of keys) {
      if (array && key === 'length') continue;
      if (
        typeof key !== 'string' ||
        key.length > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxIdentifierLength
      ) {
        return false;
      }
      if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) {
        return false;
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        !visit(descriptor.value, depth + 1)
      ) {
        return false;
      }
    }

    active.delete(node);
    return true;
  }

  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function parseTemplate(raw: unknown): ParsedTemplate | null {
  if (
    !isPlainRecord(raw) ||
    !hasOnlyKeys(raw, ['templateId', 'inputs', 'body']) ||
    !isIdentifier(raw.templateId) ||
    !Array.isArray(raw.inputs) ||
    raw.inputs.length > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxInputsPerTemplate ||
    !Array.isArray(raw.body)
  ) {
    return null;
  }

  const inputs = new Map<string, boolean>();
  for (const entry of raw.inputs) {
    if (
      !isPlainRecord(entry) ||
      !hasOnlyKeys(entry, ['variableId', 'optional']) ||
      !isIdentifier(entry.variableId) ||
      typeof entry.optional !== 'boolean' ||
      inputs.has(entry.variableId)
    ) {
      return null;
    }
    inputs.set(entry.variableId, entry.optional);
  }

  const useSiteIds = new Set<string>();
  let nodeCount = 0;

  function parseBlock(rawNodes: unknown, branchDepth: number): readonly ParsedNode[] | null {
    if (
      !Array.isArray(rawNodes) ||
      rawNodes.length > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxChildrenPerBlock
    ) {
      return null;
    }

    const parsed: ParsedNode[] = [];
    for (const rawNode of rawNodes) {
      if (++nodeCount > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxNodesPerTemplate) return null;
      if (!isPlainRecord(rawNode) || typeof rawNode.kind !== 'string') return null;

      if (rawNode.kind === 'literal') {
        if (!hasOnlyKeys(rawNode, ['kind', 'line'])) return null;
        if (rawNode.line !== undefined && !isPositiveLine(rawNode.line)) return null;
        parsed.push({ kind: 'literal' });
        continue;
      }

      if (rawNode.kind === 'substitution') {
        if (
          !hasOnlyKeys(rawNode, ['kind', 'useSiteId', 'variableId', 'line', 'hasFallback']) ||
          !isIdentifier(rawNode.useSiteId) ||
          !isIdentifier(rawNode.variableId) ||
          !inputs.has(rawNode.variableId) ||
          !isPositiveLine(rawNode.line) ||
          typeof rawNode.hasFallback !== 'boolean' ||
          useSiteIds.has(rawNode.useSiteId)
        ) {
          return null;
        }
        useSiteIds.add(rawNode.useSiteId);
        parsed.push({
          kind: 'substitution',
          useSiteId: rawNode.useSiteId,
          variableId: rawNode.variableId,
          line: rawNode.line,
          hasFallback: rawNode.hasFallback,
        });
        continue;
      }

      if (rawNode.kind === 'conditional') {
        const nextDepth = branchDepth + 1;
        if (
          nextDepth > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxBranchDepth ||
          !hasOnlyKeys(rawNode, ['kind', 'condition', 'thenBranch', 'elseBranch']) ||
          !isPlainRecord(rawNode.condition) ||
          !hasOnlyKeys(rawNode.condition, ['kind', 'variableId']) ||
          (rawNode.condition.kind !== 'present' && rawNode.condition.kind !== 'absent') ||
          !isIdentifier(rawNode.condition.variableId) ||
          !inputs.has(rawNode.condition.variableId)
        ) {
          return null;
        }

        const thenBranch = parseBlock(rawNode.thenBranch, nextDepth);
        if (!thenBranch) return null;

        let elseBranch: readonly ParsedNode[] = [];
        if (rawNode.elseBranch !== undefined) {
          const parsedElse = parseBlock(rawNode.elseBranch, nextDepth);
          if (!parsedElse) return null;
          elseBranch = parsedElse;
        }

        parsed.push({
          kind: 'conditional',
          condition: {
            kind: rawNode.condition.kind,
            variableId: rawNode.condition.variableId,
          },
          thenBranch,
          elseBranch,
        });
        continue;
      }

      return null;
    }

    return parsed;
  }

  const body = parseBlock(raw.body, 0);
  if (!body) return null;

  return {
    templateId: raw.templateId,
    inputs,
    body,
  };
}

function parseInventory(raw: unknown): ReadonlyMap<string, ParsedTemplate> | null {
  if (
    !withinStructuralLimits(raw) ||
    !isPlainRecord(raw) ||
    !hasOnlyKeys(raw, ['templates']) ||
    !Array.isArray(raw.templates) ||
    raw.templates.length > MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxTemplates
  ) {
    return null;
  }

  const templates = new Map<string, ParsedTemplate>();
  for (const rawTemplate of raw.templates) {
    const template = parseTemplate(rawTemplate);
    if (!template || templates.has(template.templateId)) return null;
    templates.set(template.templateId, template);
  }
  return templates;
}

function collectUnguardedReads(template: ParsedTemplate): readonly UnguardedRead[] {
  const reads: UnguardedRead[] = [];
  const rootKnown = new Map<string, ModelTemplateVariablePresence>();
  for (const [variableId, optional] of template.inputs) {
    if (!optional) rootKnown.set(variableId, 'present');
  }

  function walk(
    nodes: readonly ParsedNode[],
    known: ReadonlyMap<string, ModelTemplateVariablePresence>,
    conditionPath: readonly ModelTemplateConditionStep[],
  ): void {
    for (const node of nodes) {
      if (node.kind === 'literal') continue;

      if (node.kind === 'substitution') {
        const isOptional = template.inputs.get(node.variableId) === true;
        if (isOptional && !node.hasFallback && known.get(node.variableId) !== 'present') {
          reads.push({
            templateId: template.templateId,
            useSiteId: node.useSiteId,
            variableId: node.variableId,
            line: node.line,
            conditionPath,
          });
        }
        continue;
      }

      const { kind: test, variableId } = node.condition;
      const thenOutcome: ModelTemplateVariablePresence = test === 'present' ? 'present' : 'absent';
      const elseOutcome: ModelTemplateVariablePresence = test === 'present' ? 'absent' : 'present';
      const existing = known.get(variableId);

      if (existing === undefined || existing === thenOutcome) {
        const thenKnown = new Map(known);
        thenKnown.set(variableId, thenOutcome);
        walk(node.thenBranch, thenKnown, [
          ...conditionPath,
          { variableId, test, branch: 'then', outcome: thenOutcome },
        ]);
      }

      if (node.elseBranch.length > 0 && (existing === undefined || existing === elseOutcome)) {
        const elseKnown = new Map(known);
        elseKnown.set(variableId, elseOutcome);
        walk(node.elseBranch, elseKnown, [
          ...conditionPath,
          { variableId, test, branch: 'else', outcome: elseOutcome },
        ]);
      }
    }
  }

  walk(template.body, rootKnown, []);
  return reads;
}

function readKey(templateId: string, useSiteId: string, variableId: string): string {
  return JSON.stringify([templateId, useSiteId, variableId]);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareConditionPath(
  a: readonly ModelTemplateConditionStep[],
  b: readonly ModelTemplateConditionStep[],
): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    const diff =
      compareText(left.variableId, right.variableId) ||
      compareText(left.test, right.test) ||
      compareText(left.branch, right.branch) ||
      compareText(left.outcome, right.outcome);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function inconclusive(): ModelTemplateOptionalBranchesResult {
  return {
    validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/**
 * Compares normalized prompt template branch trees across two revisions and reports
 * newly reachable uses of optional variables outside a presence guard.
 * Templates are never rendered and raw prompt content is never accepted or retained.
 */
export function reviewModelTemplateOptionalBranches(
  before: ModelTemplateOptionalBranchInventory,
  after: ModelTemplateOptionalBranchInventory,
): ModelTemplateOptionalBranchesResult {
  const oldTemplates = parseInventory(before);
  const newTemplates = parseInventory(after);
  if (!oldTemplates || !newTemplates) return inconclusive();

  const previousUnguarded = new Set<string>();
  for (const template of oldTemplates.values()) {
    for (const read of collectUnguardedReads(template)) {
      previousUnguarded.add(readKey(read.templateId, read.useSiteId, read.variableId));
    }
  }

  const diagnostics: Extract<
    ModelTemplateOptionalBranchDiagnostic,
    { code: 'unguarded-optional-variable-read' }
  >[] = [];

  for (const template of newTemplates.values()) {
    for (const read of collectUnguardedReads(template)) {
      if (previousUnguarded.has(readKey(read.templateId, read.useSiteId, read.variableId))) {
        continue;
      }
      if (diagnostics.length >= MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxDiagnostics) {
        return inconclusive();
      }
      diagnostics.push({
        code: 'unguarded-optional-variable-read',
        templateId: read.templateId,
        useSiteId: read.useSiteId,
        variableId: read.variableId,
        line: read.line,
        conditionPath: read.conditionPath,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareText(a.templateId, b.templateId) ||
      a.line - b.line ||
      compareText(a.useSiteId, b.useSiteId) ||
      compareText(a.variableId, b.variableId) ||
      compareConditionPath(a.conditionPath, b.conditionPath),
  );

  return {
    validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
