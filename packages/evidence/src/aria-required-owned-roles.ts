/** Checks explicit required-owned-role alternatives against resolved ownership only. */
export const ARIA_REQUIRED_OWNED_ROLES_VERSION = '1.0.0';
const LIMIT = 1000;

export interface AriaOwnedRoleAlternative {
  readonly roles: readonly string[];
  readonly wcag: readonly string[];
}
export interface AriaRequiredOwnedRolesInput {
  readonly mapping: {
    readonly version: string;
    readonly composites: readonly {
      readonly role: string;
      readonly alternatives: readonly AriaOwnedRoleAlternative[];
    }[];
  };
  readonly tree: {
    readonly rootId: string;
    readonly nodes: readonly {
      readonly id: string;
      readonly role: string;
      readonly ownedChildren: readonly string[];
      readonly childrenComplete: boolean;
      readonly busy?: boolean;
    }[];
  };
}
export interface AriaRequiredOwnedRolesResult {
  readonly validatorVersion: typeof ARIA_REQUIRED_OWNED_ROLES_VERSION;
  readonly mappingVersion: string;
  readonly status: 'complete' | 'incomplete';
  readonly diagnostics: readonly {
    readonly ownerId: string;
    readonly role: string;
    readonly alternative: readonly string[];
    readonly wcag: readonly string[];
    readonly evidenceLevel: 'static_tool';
    readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
  }[];
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

/** The caller supplies normalized roles, resolved ownership and completeness signals. */
export function evaluateAriaRequiredOwnedRoles(
  input: AriaRequiredOwnedRolesInput,
): AriaRequiredOwnedRolesResult {
  if (
    !input?.mapping ||
    !version(input.mapping.version) ||
    !Array.isArray(input.mapping.composites) ||
    input.mapping.composites.length > LIMIT ||
    !input.tree ||
    !identifier(input.tree.rootId) ||
    !Array.isArray(input.tree.nodes) ||
    input.tree.nodes.length < 1 ||
    input.tree.nodes.length > LIMIT
  )
    invalid();

  const rules = new Map<string, readonly AriaOwnedRoleAlternative[]>();
  for (const composite of input.mapping.composites) {
    if (
      !composite ||
      !identifier(composite.role) ||
      rules.has(composite.role) ||
      !Array.isArray(composite.alternatives) ||
      composite.alternatives.length < 1 ||
      composite.alternatives.length > LIMIT
    )
      invalid();
    const alternatives = new Set<string>();
    for (const alternative of composite.alternatives) {
      if (
        !alternative ||
        !Array.isArray(alternative.roles) ||
        alternative.roles.length < 1 ||
        alternative.roles.length > 32 ||
        alternative.roles.some((role) => !identifier(role)) ||
        !Array.isArray(alternative.wcag) ||
        alternative.wcag.length > 20 ||
        alternative.wcag.some(
          (criterion) => typeof criterion !== 'string' || !/^[1-4]\.\d+\.\d+$/.test(criterion),
        )
      )
        invalid();
      const key = JSON.stringify(alternative.roles);
      if (alternatives.has(key) || new Set(alternative.wcag).size !== alternative.wcag.length)
        invalid();
      alternatives.add(key);
    }
    rules.set(composite.role, composite.alternatives);
  }

  const nodes = new Map<string, (typeof input.tree.nodes)[number]>();
  const parent = new Map<string, string>();
  for (const node of input.tree.nodes) {
    if (
      !node ||
      !identifier(node.id) ||
      !identifier(node.role) ||
      nodes.has(node.id) ||
      !Array.isArray(node.ownedChildren) ||
      node.ownedChildren.length > LIMIT ||
      new Set(node.ownedChildren).size !== node.ownedChildren.length ||
      node.ownedChildren.some((id) => !identifier(id)) ||
      typeof node.childrenComplete !== 'boolean' ||
      (node.busy !== undefined && typeof node.busy !== 'boolean')
    )
      invalid();
    nodes.set(node.id, node);
  }
  if (!nodes.has(input.tree.rootId)) invalid();
  for (const node of nodes.values()) {
    for (const id of node.ownedChildren) {
      if (!nodes.has(id) || parent.has(id)) invalid();
      parent.set(id, node.id);
    }
  }
  if (parent.has(input.tree.rootId) || parent.size !== nodes.size - 1) invalid();

  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) invalid();
    seen.add(id);
    const current = nodes.get(id)!;
    for (const child of current.ownedChildren) walk(child);
  };
  walk(input.tree.rootId);
  if (seen.size !== nodes.size) invalid();

  const diagnostics: AriaRequiredOwnedRolesResult['diagnostics'][number][] = [];
  let incomplete = false;
  for (const owner of nodes.values()) {
    const alternatives = rules.get(owner.role);
    if (!alternatives) continue;
    const matched = new Set<string>();
    const uncertain = new Set<string>();
    const search = (id: string, alternative: AriaOwnedRoleAlternative, depth: number): void => {
      const current = nodes.get(id)!;
      if (alternative.roles[depth] !== current.role) return;
      if (!current.childrenComplete || current.busy)
        uncertain.add(JSON.stringify(alternative.roles));
      if (depth === alternative.roles.length - 1) {
        matched.add(JSON.stringify(alternative.roles));
        return;
      }
      if (rules.has(current.role)) return;
      for (const child of current.ownedChildren) search(child, alternative, depth + 1);
    };
    if (!owner.childrenComplete || owner.busy) incomplete = true;
    for (const alternative of alternatives)
      for (const child of owner.ownedChildren) search(child, alternative, 0);
    if (matched.size > 0) continue;
    if (
      !owner.childrenComplete ||
      owner.busy ||
      alternatives.some((item) => uncertain.has(JSON.stringify(item.roles)))
    ) {
      incomplete = true;
      continue;
    }
    for (const alternative of alternatives) {
      diagnostics.push({
        ownerId: owner.id,
        role: owner.role,
        alternative: [...alternative.roles],
        wcag: [...alternative.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }
  diagnostics.sort((a, b) => {
    const left = JSON.stringify([a.ownerId, a.role, a.alternative]);
    const right = JSON.stringify([b.ownerId, b.role, b.alternative]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    validatorVersion: ARIA_REQUIRED_OWNED_ROLES_VERSION,
    mappingVersion: input.mapping.version,
    status: incomplete ? 'incomplete' : 'complete',
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
