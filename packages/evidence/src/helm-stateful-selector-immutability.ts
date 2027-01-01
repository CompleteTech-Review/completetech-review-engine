import { projectHelmRenderInventory } from './helm-render-inventory.js';
import type { ManifestResource } from './manifest-validation-evidence.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Source = Inventory['resources'][number]['source'];
type Render = Omit<InventoryInput, 'templates'> & {
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly (ManifestResource & { readonly selector?: unknown })[];
  }[];
};

type Identity = Omit<ManifestResource, 'documentIndex'>;
type Finding = {
  code: 'statefulset-selector-changed';
  resource: Identity;
  source: { before: Source; after: Source };
  changedKeys: string[];
  evidenceLevel: 'static_tool';
};
type Diagnostic =
  | { code: 'render-unavailable' | 'incomparable-render-context'; evidenceLevel: 'static_tool' }
  | {
      code: 'ambiguous-statefulset' | 'unsupported-selector';
      side: 'before' | 'after';
      resource: Identity;
      sources: Source[];
      evidenceLevel: 'static_tool';
    };

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const labelValue = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 256;

function record(value: unknown, fields?: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (fields) {
    for (const key in value) if (Object.hasOwn(value, key) && !fields.includes(key)) return false;
  }
  return true;
}

// Keep every requirement for a key. Only the values within a requirement form a set.
type Selector = Map<string, string[]>;
type Budget = { labels: number; expressions: number; values: number };

function canonicalSelector(raw: unknown, budget: Budget): Selector | undefined {
  if (!record(raw, ['matchLabels', 'matchExpressions'])) return;
  const { matchLabels, matchExpressions } = raw;
  const byKey: Selector = new Map();
  if (matchLabels !== undefined) {
    if (!record(matchLabels)) return;
    for (const key in matchLabels) {
      if (!Object.hasOwn(matchLabels, key)) continue;
      if (++budget.labels > LIMIT) throw new Error('invalid normalized input');
      const value = matchLabels[key];
      if (!identifier(key) || !labelValue(value)) return;
      byKey.set(key, [JSON.stringify(['matchLabels', value])]);
    }
  }
  if (matchExpressions !== undefined) {
    if (!Array.isArray(matchExpressions)) return;
    budget.expressions += matchExpressions.length;
    if (budget.expressions > LIMIT) throw new Error('invalid normalized input');
    for (const expression of matchExpressions) {
      if (!record(expression, ['key', 'operator', 'values'])) return;
      const { key, operator, values = [] } = expression;
      if (!identifier(key) || !Array.isArray(values)) return;
      budget.values += values.length;
      if (budget.values > LIMIT) throw new Error('invalid normalized input');
      if (operator === 'In' || operator === 'NotIn') {
        if (values.length === 0) return;
      } else if (operator === 'Exists' || operator === 'DoesNotExist') {
        if (values.length !== 0) return;
      } else return;
      const unique = new Set<string>();
      for (const value of values) {
        if (!labelValue(value)) return;
        unique.add(value);
      }
      const requirements = byKey.get(key) ?? [];
      requirements.push(JSON.stringify([operator, [...unique].sort()]));
      byKey.set(key, requirements);
    }
  }
  if (!byKey.size) return;
  for (const requirements of byKey.values()) requirements.sort();
  return byKey;
}

interface Group {
  resource: Identity;
  sources: Source[];
  rawSelector: unknown;
}

const coordinate = (path: string, index: number) => JSON.stringify([path, index]);

function index(render: Render, inventory: Inventory) {
  const selectors = new Map<string, unknown>();
  for (const template of render.templates) {
    for (const doc of template.documents) {
      selectors.set(coordinate(template.path, doc.documentIndex), doc.selector);
    }
  }

  const groups = new Map<string, Group>();
  for (const { apiVersion, kind, namespace, name, source } of inventory.resources) {
    if (apiVersion !== 'apps/v1' || kind !== 'StatefulSet') continue;
    const id = JSON.stringify([namespace ?? '', kind, name]);
    const existing = groups.get(id);
    if (existing) {
      existing.sources.push(source);
      continue;
    }
    groups.set(id, {
      resource: { apiVersion, kind, name, ...(namespace === undefined ? {} : { namespace }) },
      sources: [source],
      rawSelector: selectors.get(coordinate(source.templatePath, source.documentIndex)),
    });
  }
  return { groups, budget: { labels: 0, expressions: 0, values: 0 } };
}

function assess(group: Group, budget: Budget, side: 'before' | 'after', diagnostics: Diagnostic[]) {
  const { resource, sources, rawSelector } = group;
  if (sources.length === 1) {
    const selector = canonicalSelector(rawSelector, budget);
    if (selector) return { source: sources[0]!, selector };
  }
  diagnostics.push({
    code: sources.length > 1 ? 'ambiguous-statefulset' : 'unsupported-selector',
    side,
    resource,
    sources: sources.sort((a, b) =>
      a.templatePath < b.templatePath
        ? -1
        : a.templatePath > b.templatePath
          ? 1
          : a.documentIndex - b.documentIndex,
    ),
    evidenceLevel: 'static_tool',
  });
  return undefined;
}

/** Compare the immutable spec.selector structure only, independently of pod and Service labels. */
export function compareHelmStatefulSelectorImmutability(input: {
  readonly before: Render;
  readonly after: Render;
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (!identifier(input?.renderContext?.before) || !identifier(input.renderContext.after))
    throw new Error('invalid normalized input');
  const before = projectHelmRenderInventory(input.before);
  const after = projectHelmRenderInventory(input.after);
  if (before.chart.name !== after.chart.name) throw new Error('invalid normalized input');

  const findings: Finding[] = [];
  const diagnostics: Diagnostic[] = [];
  const result = {
    findings,
    diagnostics,
    validationDiagnostics: { before: before.diagnostics, after: after.diagnostics },
    evidenceCeiling: 'static_tool' as const,
  };
  if (input.renderContext.before !== input.renderContext.after) {
    diagnostics.push({ code: 'incomparable-render-context', evidenceLevel: 'static_tool' });
    return result;
  }
  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });
    return result;
  }

  const prior = index(input.before, before);
  const current = index(input.after, after);
  for (const id of [...prior.groups.keys()].sort()) {
    const next = current.groups.get(id);
    if (!next) continue;
    const left = assess(prior.groups.get(id)!, prior.budget, 'before', diagnostics);
    const right = assess(next, current.budget, 'after', diagnostics);
    if (!left || !right) continue;
    const keys = new Set([...left.selector.keys(), ...right.selector.keys()]);
    const changedKeys = [...keys]
      .filter((key) => {
        const a = left.selector.get(key);
        const b = right.selector.get(key);
        return !a || !b || a.length !== b.length || a.some((item, i) => item !== b[i]);
      })
      .sort();
    if (changedKeys.length)
      findings.push({
        code: 'statefulset-selector-changed',
        resource: next.resource,
        source: { before: left.source, after: right.source },
        changedKeys,
        evidenceLevel: 'static_tool',
      });
  }
  return result;
}
