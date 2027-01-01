type Resource = {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
type Source = { readonly path: string; readonly resource: Resource };

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceValid = (source: Source): boolean =>
  Boolean(
    source &&
    pathValid(source.path) &&
    source.resource &&
    Number.isSafeInteger(source.resource.documentIndex) &&
    source.resource.documentIndex >= 0 &&
    identifier(source.resource.apiVersion) &&
    identifier(source.resource.kind) &&
    identifier(source.resource.name) &&
    (source.resource.namespace === undefined || identifier(source.resource.namespace)),
  );
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sourceOrder = (a: Source, b: Source) =>
  compareText(a.path, b.path) ||
  a.resource.documentIndex - b.resource.documentIndex ||
  compareText(a.resource.name, b.resource.name);

/** Checks normalized rendered Ingress class selections against caller-scoped cluster inventory. */
export function inspectHelmIngressClassLinks(input: {
  readonly inventory: readonly Source[];
  readonly completeClassInventory: boolean;
  readonly ingresses: readonly (Source & { readonly spec: Record<string, unknown> })[];
}) {
  if (
    !input ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.ingresses) ||
    input.inventory.length > LIMIT ||
    input.ingresses.length > LIMIT ||
    typeof input.completeClassInventory !== 'boolean'
  )
    throw new Error('invalid normalized input');

  const classes = new Map<string, Source[]>();
  for (const item of input.inventory) {
    if (!sourceValid(item)) throw new Error('invalid normalized input');
    if (
      item.resource.apiVersion !== 'networking.k8s.io/v1' ||
      item.resource.kind !== 'IngressClass'
    )
      continue;
    if (item.resource.namespace !== undefined) throw new Error('invalid normalized input');
    classes.set(item.resource.name, [...(classes.get(item.resource.name) ?? []), item]);
  }

  const observations = input.ingresses.map((item) => {
    if (
      !sourceValid(item) ||
      item.resource.apiVersion !== 'networking.k8s.io/v1' ||
      item.resource.kind !== 'Ingress' ||
      !item.spec ||
      typeof item.spec !== 'object' ||
      Array.isArray(item.spec)
    )
      throw new Error('invalid normalized input');
    if (
      Object.prototype.hasOwnProperty.call(item.spec, 'ingressClassName') &&
      !identifier(item.spec.ingressClassName)
    )
      throw new Error('invalid normalized input');

    const source = { path: item.path, resource: item.resource };
    const className = item.spec.ingressClassName as string | undefined;
    const candidates = className === undefined ? [] : (classes.get(className) ?? []);
    const status =
      className === undefined
        ? 'missing-explicit-selection'
        : candidates.length > 1
          ? 'duplicate-class'
          : candidates.length === 1
            ? 'resolved'
            : input.completeClassInventory
              ? 'missing-class'
              : 'unknown-external-dependency';
    return {
      code: 'ingress-class-link' as const,
      status,
      source,
      ...(className === undefined ? {} : { className }),
      ...(candidates.length === 1 ? { classSource: candidates[0] } : {}),
      evidenceLevel: 'static_tool' as const,
    };
  });

  observations.sort((a, b) => sourceOrder(a.source, b.source));
  return { observations };
}
