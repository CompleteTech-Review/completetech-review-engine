import { repositoryRelativePath } from './changed-lines.js';

/** Bounded static checks for required ARIA ancestor roles. */
export const ARIA_REQUIRED_CONTEXT_VERSION = '1.0.0';
export const ARIA_REQUIRED_CONTEXT_MAX_DOCUMENTS = 200;
export const ARIA_REQUIRED_CONTEXT_MAX_NODES = 20_000;
export const ARIA_REQUIRED_CONTEXT_MAX_ANCESTORS = 128;

export interface AriaRequiredContextRule {
  readonly role: string;
  readonly allowedAncestorRoles: readonly string[];
  readonly wcag: readonly string[];
}
export interface AriaRequiredContextNode {
  /** Stable identity assigned by the caller, unique within a document when ownership is clear. */
  readonly identity: string;
  readonly role: string;
  /** Explicit caller-resolved parent identity; null means a known root. */
  readonly parentIdentity: string | null;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
}
export interface AriaRequiredContextDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaRequiredContextNode[];
}
export interface AriaRequiredContextInput {
  readonly mapping: {
    readonly version: string;
    readonly roles: readonly AriaRequiredContextRule[];
  };
  readonly documents: readonly AriaRequiredContextDocument[];
}
export interface AriaRequiredContextDiagnostic {
  readonly code: 'missing_required_context';
  readonly document: string;
  readonly identity: string;
  readonly role: string;
  readonly allowedAncestorRoles: readonly string[];
  readonly location: AriaRequiredContextNode['location'];
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function invalid(): never {
  throw new Error('invalid normalized input');
}
function validLocation(value: unknown): value is AriaRequiredContextNode['location'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaRequiredContextNode['location'];
  if (
    typeof location.path !== 'string' ||
    location.path.length > 512 ||
    !positive(location.line) ||
    (location.column !== undefined && !positive(location.column))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

/** Evaluates only explicit roles and caller-resolved ancestry; it does not infer implicit roles or run a browser. */
export function evaluateAriaRequiredContext(input: AriaRequiredContextInput): {
  readonly validatorVersion: typeof ARIA_REQUIRED_CONTEXT_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRequiredContextDiagnostic[];
  readonly inconclusive: number;
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    !version(input.mapping.version) ||
    !Array.isArray(input.mapping.roles) ||
    input.mapping.roles.length > 1000 ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_REQUIRED_CONTEXT_MAX_DOCUMENTS
  )
    invalid();

  const rules = new Map<string, AriaRequiredContextRule>();
  for (const rule of input.mapping.roles) {
    if (
      !rule ||
      !identifier(rule.role) ||
      !Array.isArray(rule.allowedAncestorRoles) ||
      rule.allowedAncestorRoles.length < 1 ||
      rule.allowedAncestorRoles.length > 32 ||
      !Array.isArray(rule.wcag) ||
      rule.wcag.length > 10
    )
      invalid();
    const allowed = new Set<string>();
    for (const role of rule.allowedAncestorRoles) {
      if (!identifier(role) || allowed.has(role) || role === rule.role) invalid();
      allowed.add(role);
    }
    const criteria = new Set<string>();
    for (const criterion of rule.wcag) {
      if (
        typeof criterion !== 'string' ||
        criterion.length > 32 ||
        !/^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/.test(criterion) ||
        criteria.has(criterion)
      )
        invalid();
      criteria.add(criterion);
    }
    if (rules.has(rule.role)) invalid();
    rules.set(rule.role, rule);
  }

  let nodeCount = 0;
  let characterCount = 0;
  const documentIds = new Set<string>();
  const diagnostics: AriaRequiredContextDiagnostic[] = [];
  let inconclusive = 0;
  for (const document of input.documents) {
    if (
      !document ||
      !identifier(document.id) ||
      documentIds.has(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes)
    )
      invalid();
    documentIds.add(document.id);
    nodeCount += document.nodes.length;
    if (nodeCount > ARIA_REQUIRED_CONTEXT_MAX_NODES) invalid();
    const owners = new Map<string, AriaRequiredContextNode[]>();
    for (const node of document.nodes) {
      if (
        !node ||
        !identifier(node.identity) ||
        !identifier(node.role) ||
        !(node.parentIdentity === null || identifier(node.parentIdentity)) ||
        !validLocation(node.location)
      )
        invalid();
      characterCount +=
        node.identity.length +
        node.role.length +
        (node.parentIdentity?.length ?? 0) +
        node.location.path.length;
      if (characterCount > 1_000_000) invalid();
      const matches = owners.get(node.identity) ?? [];
      matches.push(node);
      owners.set(node.identity, matches);
    }

    for (const node of document.nodes) {
      const rule = rules.get(node.role);
      if (!rule) continue;
      if (
        !document.complete ||
        document.dynamicContent ||
        owners.get(node.identity)?.length !== 1
      ) {
        inconclusive++;
        continue;
      }
      const visited = new Set([node.identity]);
      let parent = node.parentIdentity;
      let found = false;
      let completeWalk = true;
      let depth = 0;
      while (parent !== null) {
        if (++depth > ARIA_REQUIRED_CONTEXT_MAX_ANCESTORS || visited.has(parent)) {
          completeWalk = false;
          break;
        }
        visited.add(parent);
        const matches = owners.get(parent);
        if (!matches || matches.length !== 1) {
          completeWalk = false;
          break;
        }
        const ancestor = matches[0]!;
        if (rule.allowedAncestorRoles.includes(ancestor.role)) {
          found = true;
          break;
        }
        parent = ancestor.parentIdentity;
      }
      if (!found && completeWalk) {
        diagnostics.push({
          code: 'missing_required_context',
          document: document.id,
          identity: node.identity,
          role: node.role,
          allowedAncestorRoles: [...rule.allowedAncestorRoles],
          location: { ...node.location },
          wcag: [...rule.wcag],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      } else if (!found) inconclusive++;
    }
  }
  diagnostics.sort((a, b) => {
    const left = JSON.stringify([
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.document,
      a.identity,
      a.role,
    ]);
    const right = JSON.stringify([
      b.location.path,
      b.location.line,
      b.location.column ?? 0,
      b.document,
      b.identity,
      b.role,
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    validatorVersion: ARIA_REQUIRED_CONTEXT_VERSION,
    mappingVersion: input.mapping.version,
    diagnostics,
    inconclusive,
    evidenceCeiling: 'static_tool',
  };
}
