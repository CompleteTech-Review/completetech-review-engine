export interface HelmLifecycleContainer {
  readonly name: string;
  readonly ports: readonly { readonly name?: string; readonly containerPort: number }[];
  readonly lifecycle?: {
    readonly postStart?: Readonly<Record<string, unknown>>;
    readonly preStop?: Readonly<Record<string, unknown>>;
  };
}

export interface HelmLifecycleDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly containers: readonly HelmLifecycleContainer[];
}

export interface HelmLifecycleRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmLifecycleDocument[];
  }[];
}

interface Reference {
  readonly key: string;
  readonly workload: string;
  readonly namespace?: string;
  readonly container: string;
  readonly hook: string;
  readonly port: string | number;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly declared: ReadonlySet<string>;
}

const LIMIT = 10_000;
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

function collect(render: HelmLifecycleRender): {
  references: Reference[];
  unsupported: Omit<Reference, 'declared'>[];
} {
  if (
    !render ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  let containerCount = 0;
  let portCount = 0;
  let itemCount = 0;
  const references: Reference[] = [];
  const unsupported: Omit<Reference, 'declared'>[] = [];
  const documents = new Set<string>();
  const workloadContainers = new Set<string>();

  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');
    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !id(document.apiVersion) ||
        !id(document.kind) ||
        !id(document.name) ||
        (document.namespace !== undefined && !id(document.namespace)) ||
        !Array.isArray(document.containers) ||
        document.containers.length > LIMIT
      )
        throw new Error('invalid normalized input');
      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (documents.has(docKey)) throw new Error('invalid normalized input');
      documents.add(docKey);
      const workload = `${document.kind}/${document.name}`;
      const base = [document.apiVersion, document.kind, document.name, document.namespace ?? null];
      for (const container of document.containers) {
        if (
          !container ||
          !id(container.name) ||
          !Array.isArray(container.ports) ||
          container.ports.length > LIMIT
        )
          throw new Error('invalid normalized input');
        const containerKey = JSON.stringify([...base, container.name]);
        if (workloadContainers.has(containerKey)) throw new Error('invalid normalized input');
        workloadContainers.add(containerKey);
        containerCount += 1;
        portCount += container.ports.length;
        if (containerCount > LIMIT || portCount > LIMIT)
          throw new Error('invalid normalized input');
        const declared = new Set<string>();
        for (const port of container.ports) {
          if (
            !port ||
            !Number.isSafeInteger(port.containerPort) ||
            port.containerPort < 1 ||
            port.containerPort > 65535 ||
            (port.name !== undefined && !id(port.name))
          )
            throw new Error('invalid normalized input');
          if (port.name) declared.add(port.name);
        }
        for (const hookType of ['postStart', 'preStop'] as const) {
          const action = container.lifecycle?.[hookType];
          if (action === undefined) continue;
          if (!action || typeof action !== 'object' || Array.isArray(action))
            throw new Error('invalid normalized input');
          const actionEntries = Object.entries(action);
          if (itemCount + actionEntries.length > LIMIT) throw new Error('invalid normalized input');
          for (const [actionType, actionValue] of actionEntries) {
            itemCount += 1;
            if (
              itemCount > LIMIT ||
              !actionValue ||
              typeof actionValue !== 'object' ||
              Array.isArray(actionValue)
            )
              throw new Error('invalid normalized input');
            const actionData = actionValue as Record<string, unknown>;
            const port = actionData.port;
            const key = JSON.stringify([...base, container.name, hookType, actionType]);
            const metadata = {
              key,
              workload,
              ...(document.namespace ? { namespace: document.namespace } : {}),
              container: container.name,
              hook: `${hookType}.${actionType}`,
              templatePath: template.path,
              documentIndex: document.documentIndex,
            };
            if (actionType === 'httpGet' || actionType === 'tcpSocket') {
              if (
                !(typeof port === 'string' && id(port)) &&
                !(Number.isSafeInteger(port) && (port as number) > 0 && (port as number) <= 65535)
              )
                throw new Error('invalid normalized input');
              references.push({ ...metadata, port: port as string | number, declared });
            } else {
              unsupported.push({
                ...metadata,
                port: typeof port === 'string' || typeof port === 'number' ? port : '',
              });
            }
          }
        }
      }
    }
  }
  return { references, unsupported };
}

/** Compares normalized lifecycle hooks and named ports without executing or rendering Helm. */
export function findHelmContainerPortReferenceRegressions(input: {
  readonly before: HelmLifecycleRender;
  readonly after: HelmLifecycleRender;
}) {
  if (!input?.before || !input?.after) throw new Error('invalid normalized input');
  const before = collect(input.before);
  const after = collect(input.after);
  const prior = new Map(before.references.map((reference) => [reference.key, reference]));
  const complete =
    input.before.completeness === 'complete' && input.after.completeness === 'complete';
  const findings = complete
    ? after.references
        .filter((reference) => {
          const previous = prior.get(reference.key);
          return (
            typeof reference.port === 'string' &&
            !reference.declared.has(reference.port) &&
            previous !== undefined &&
            (typeof previous.port === 'number' || previous.declared.has(previous.port))
          );
        })
        .map(({ declared: _declared, port, ...reference }) => ({
          ...reference,
          portName: port as string,
        }))
    : [];
  const numericReferences = after.references
    .filter((reference) => typeof reference.port === 'number')
    .map(({ declared: _declared, ...reference }) => reference);
  return {
    status: complete ? ('complete' as const) : ('inconclusive' as const),
    findings,
    numericReferences,
    unsupportedActions: after.unsupported,
  };
}
