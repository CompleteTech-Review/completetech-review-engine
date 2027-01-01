const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const templatePathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

type RenderedIngress = {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly spec: Record<string, unknown>;
};

function checkIngress(value: unknown): asserts value is RenderedIngress {
  if (
    !record(value) ||
    !templatePathValid(value.templatePath) ||
    !Number.isSafeInteger(value.documentIndex) ||
    (value.documentIndex as number) < 0 ||
    !identifier(value.apiVersion) ||
    value.kind !== 'Ingress' ||
    !identifier(value.name) ||
    (value.namespace !== undefined && !identifier(value.namespace)) ||
    !record(value.spec)
  )
    throw new Error('invalid normalized input');
}

/** Checks path and pathType contracts on normalized, offline rendered Ingress resources. */
export function inspectHelmIngressPathContracts(input: {
  readonly renderRevision: string;
  readonly resources: readonly unknown[];
}) {
  if (
    !input ||
    !identifier(input.renderRevision) ||
    !Array.isArray(input.resources) ||
    input.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const diagnostics: {
    code:
      | 'unsupported-api-version'
      | 'path-missing'
      | 'path-empty'
      | 'path-invalid'
      | 'path-type-missing'
      | 'path-type-unsupported'
      | 'path-must-start-with-slash';
    renderRevision: string;
    resource: {
      apiVersion: string;
      name: string;
      namespace?: string;
    };
    source: { templatePath: string; documentIndex: number };
    routeIndex?: number;
    path?: string;
    pathType?: string;
    evidenceLevel: 'static_tool';
  }[] = [];
  const add = (
    code: (typeof diagnostics)[number]['code'],
    ingress: RenderedIngress,
    routeIndex?: number,
    path?: string,
    pathType?: string,
  ) => {
    if (diagnostics.length >= LIMIT) throw new Error('invalid normalized input');
    diagnostics.push({
      code,
      renderRevision: input.renderRevision,
      resource: {
        apiVersion: ingress.apiVersion,
        name: ingress.name,
        ...(ingress.namespace === undefined ? {} : { namespace: ingress.namespace }),
      },
      source: { templatePath: ingress.templatePath, documentIndex: ingress.documentIndex },
      ...(routeIndex === undefined ? {} : { routeIndex }),
      ...(path === undefined ? {} : { path }),
      ...(pathType === undefined ? {} : { pathType }),
      evidenceLevel: 'static_tool',
    });
  };

  const seen = new Set<string>();
  for (const ingress of input.resources) {
    checkIngress(ingress);
    const sourceKey = JSON.stringify([ingress.templatePath, ingress.documentIndex]);
    if (seen.has(sourceKey)) throw new Error('invalid normalized input');
    seen.add(sourceKey);
    if (ingress.apiVersion !== 'networking.k8s.io/v1') {
      add('unsupported-api-version', ingress);
      continue;
    }

    const rules = ingress.spec.rules;
    if (rules === undefined) continue;
    if (!Array.isArray(rules) || rules.length > LIMIT) throw new Error('invalid normalized input');
    let routeIndex = 0;
    for (const rule of rules) {
      if (!record(rule)) throw new Error('invalid normalized input');
      if (rule.http === undefined) continue;
      if (!record(rule.http) || !Array.isArray(rule.http.paths) || rule.http.paths.length > LIMIT)
        throw new Error('invalid normalized input');
      for (const route of rule.http.paths) {
        if (!record(route)) throw new Error('invalid normalized input');
        const index = routeIndex++;
        const path = route.path;
        const pathType = route.pathType;
        if (path === undefined || path === null) {
          add('path-missing', ingress, index);
        } else if (typeof path !== 'string') {
          add('path-invalid', ingress, index);
        } else if (path.length > 2048) {
          throw new Error('invalid normalized input');
        } else if (path.length === 0) {
          add('path-empty', ingress, index, path);
        }

        if (pathType === undefined || pathType === null || pathType === '') {
          add('path-type-missing', ingress, index, typeof path === 'string' ? path : undefined);
        } else if (
          typeof pathType !== 'string' ||
          !['Exact', 'Prefix', 'ImplementationSpecific'].includes(pathType)
        ) {
          add(
            'path-type-unsupported',
            ingress,
            index,
            typeof path === 'string' ? path : undefined,
            typeof pathType === 'string' ? pathType : undefined,
          );
        } else if (
          (pathType === 'Prefix' || pathType === 'Exact') &&
          typeof path === 'string' &&
          path.length > 0 &&
          !path.startsWith('/')
        ) {
          add('path-must-start-with-slash', ingress, index, path, pathType);
        }
      }
    }
  }

  return { diagnostics, evidenceCeiling: 'static_tool' as const };
}
