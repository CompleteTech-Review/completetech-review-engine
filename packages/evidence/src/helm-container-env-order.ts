import type { HelmRenderCompleteness } from './helm-render-inventory.js';

export type HelmContainerScope = 'container' | 'initContainer';

export interface HelmEnvOrderEntry {
  readonly name: string;
  readonly value?: string;
  readonly valueFrom?: Readonly<Record<string, unknown>>;
}

export interface HelmEnvOrderContainer {
  readonly name: string;
  readonly env?: readonly HelmEnvOrderEntry[];
  readonly envFrom?: readonly Readonly<Record<string, unknown>>[];
  readonly hasImplicitEnv?: boolean;
  readonly implicitEnvNames?: readonly string[];
  readonly envComplete?: boolean;
}

export interface HelmEnvOrderDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly containers: readonly HelmEnvOrderContainer[];
  readonly initContainers?: readonly HelmEnvOrderContainer[];
}

export interface HelmEnvOrderTemplate {
  readonly path: string;
  readonly documents: readonly HelmEnvOrderDocument[];
}

export interface HelmEnvOrderRender {
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmEnvOrderTemplate[];
}

export type HelmEnvOrderLimitationCode =
  | 'incomplete-render'
  | 'failed-render'
  | 'duplicate-env-declaration'
  | 'env-from-present'
  | 'implicit-env-source'
  | 'incomplete-container-env';

export interface HelmEnvOrderFinding {
  readonly workload: string;
  readonly namespace?: string;
  readonly container: string;
  readonly containerScope: HelmContainerScope;
  readonly consumerName: string;
  readonly sourceName: string;
  readonly sourceKind: 'value' | 'valueFrom';
  readonly consumerIndex: number;
  readonly sourceIndex: number;
  readonly previousConsumerIndex: number;
  readonly previousSourceIndex: number;
  readonly useCount: number;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmEnvOrderReference {
  readonly workload: string;
  readonly namespace?: string;
  readonly container: string;
  readonly containerScope: HelmContainerScope;
  readonly consumerName: string;
  readonly sourceName: string;
  readonly sourceKind?: 'value' | 'valueFrom';
  readonly consumerIndex: number;
  readonly sourceIndex?: number;
  readonly useCount: number;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmEnvOrderLimitation {
  readonly code: HelmEnvOrderLimitationCode;
  readonly workload?: string;
  readonly namespace?: string;
  readonly container?: string;
  readonly containerScope?: HelmContainerScope;
  readonly templatePath?: string;
  readonly documentIndex?: number;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmEnvOrderCheckResult {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmEnvOrderFinding[];
  readonly preExistingOutOfOrder: readonly HelmEnvOrderReference[];
  readonly unresolvedReferences: readonly HelmEnvOrderReference[];
  readonly limitations: readonly HelmEnvOrderLimitation[];
  readonly evidenceCeiling: 'static_tool';
}

interface ParsedRef {
  readonly consumerName: string;
  readonly sourceName: string;
  readonly consumerIndex: number;
  readonly useCount: number;
  readonly sourceIndex?: number;
  readonly sourceKind?: 'value' | 'valueFrom';
  readonly state: 'resolved' | 'out-of-order' | 'unresolved';
}

interface ContainerRecord {
  readonly key: string;
  readonly workload: string;
  readonly namespace?: string;
  readonly container: string;
  readonly containerScope: HelmContainerScope;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly limitations: readonly HelmEnvOrderLimitationCode[];
  readonly refs: ReadonlyMap<string, ParsedRef>;
}

const LIMIT = 10_000;
const MAX_VALUE_LENGTH = 65_536;
const COMPLETENESS_VALUES = new Set<string>(['complete', 'incomplete', 'failed']);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const envVarNameValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,252}$/.test(value);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const refPairKey = (consumerName: string, sourceName: string): string =>
  JSON.stringify([consumerName, sourceName]);

const containerIdentityKey = (
  apiVersion: string,
  kind: string,
  namespace: string | undefined,
  name: string,
  scope: HelmContainerScope,
  containerName: string,
): string => JSON.stringify([apiVersion, kind, namespace ?? null, name, scope, containerName]);

/**
 * Extracts literal Kubernetes `$(NAME)` variable expansions from a container env value.
 * Escaped `$$` sequences produce a literal `$` and do not start an expansion.
 * Uses a single linear scan without backtracking.
 */
function parseExpansions(value: string): Map<string, number> {
  const counts = new Map<string, number>();
  let i = 0;
  while (i < value.length) {
    if (value[i] !== '$') {
      i += 1;
      continue;
    }
    const next = value[i + 1];
    if (next === '$') {
      i += 2;
      continue;
    }
    if (next === '(') {
      const close = value.indexOf(')', i + 2);
      if (close !== -1) {
        const candidate = value.slice(i + 2, close);
        if (envVarNameValid(candidate)) {
          counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
          i = close + 1;
          continue;
        }
      }
      i += 2;
      continue;
    }
    i += 1;
  }
  return counts;
}

function collectContainer(
  document: HelmEnvOrderDocument,
  templatePath: string,
  scope: HelmContainerScope,
  container: HelmEnvOrderContainer,
  seenContainers: Set<string>,
  counters: { containers: number; envEntries: number; envFromEntries: number; implicit: number },
): ContainerRecord {
  if (
    !container ||
    typeof container !== 'object' ||
    !identifier(container.name) ||
    (container.env !== undefined && !Array.isArray(container.env)) ||
    (container.envFrom !== undefined && !Array.isArray(container.envFrom)) ||
    (container.hasImplicitEnv !== undefined && typeof container.hasImplicitEnv !== 'boolean') ||
    (container.implicitEnvNames !== undefined && !Array.isArray(container.implicitEnvNames)) ||
    (container.envComplete !== undefined && typeof container.envComplete !== 'boolean')
  ) {
    throw new Error('invalid normalized input');
  }

  counters.containers += 1;
  if (counters.containers > LIMIT) throw new Error('invalid normalized input');

  const key = containerIdentityKey(
    document.apiVersion,
    document.kind,
    document.namespace,
    document.name,
    scope,
    container.name,
  );
  if (seenContainers.has(key)) throw new Error('invalid normalized input');
  seenContainers.add(key);

  const env = container.env ?? [];
  const envFrom = container.envFrom ?? [];
  const implicitEnvNames = container.implicitEnvNames ?? [];

  counters.envEntries += env.length;
  counters.envFromEntries += envFrom.length;
  counters.implicit += implicitEnvNames.length;
  if (
    env.length > LIMIT ||
    envFrom.length > LIMIT ||
    implicitEnvNames.length > LIMIT ||
    counters.envEntries > LIMIT ||
    counters.envFromEntries > LIMIT ||
    counters.implicit > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  for (const name of implicitEnvNames) {
    if (!envVarNameValid(name)) throw new Error('invalid normalized input');
  }
  for (const entry of envFrom) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid normalized input');
    }
  }

  const limitations: HelmEnvOrderLimitationCode[] = [];
  if (envFrom.length > 0) limitations.push('env-from-present');
  if (container.hasImplicitEnv === true || implicitEnvNames.length > 0) {
    limitations.push('implicit-env-source');
  }
  if (container.envComplete === false) limitations.push('incomplete-container-env');

  const declarations = new Map<string, { index: number; kind: 'value' | 'valueFrom' }>();
  let hasDuplicate = false;

  const validatedEnv: { name: string; value?: string; kind: 'value' | 'valueFrom' }[] = [];
  for (const entry of env) {
    if (!entry || typeof entry !== 'object' || !envVarNameValid(entry.name)) {
      throw new Error('invalid normalized input');
    }
    const hasValue = entry.value !== undefined;
    const hasValueFrom = entry.valueFrom !== undefined;
    if (hasValue && hasValueFrom) throw new Error('invalid normalized input');
    if (hasValue && (typeof entry.value !== 'string' || entry.value.length > MAX_VALUE_LENGTH)) {
      throw new Error('invalid normalized input');
    }
    if (
      hasValueFrom &&
      (!entry.valueFrom || typeof entry.valueFrom !== 'object' || Array.isArray(entry.valueFrom))
    ) {
      throw new Error('invalid normalized input');
    }
    const kind: 'value' | 'valueFrom' = hasValueFrom ? 'valueFrom' : 'value';
    if (declarations.has(entry.name)) {
      hasDuplicate = true;
    } else {
      declarations.set(entry.name, { index: validatedEnv.length, kind });
    }
    validatedEnv.push({
      name: entry.name,
      ...(hasValue ? { value: entry.value } : {}),
      kind,
    });
  }

  if (hasDuplicate) limitations.push('duplicate-env-declaration');

  const refs = new Map<string, ParsedRef>();
  for (let consumerIndex = 0; consumerIndex < validatedEnv.length; consumerIndex += 1) {
    const entry = validatedEnv[consumerIndex]!;
    if (entry.value === undefined) continue;
    const expansions = parseExpansions(entry.value);
    for (const [sourceName, useCount] of expansions) {
      const source = declarations.get(sourceName);
      const pairKey = refPairKey(entry.name, sourceName);
      if (!source) {
        refs.set(pairKey, {
          consumerName: entry.name,
          sourceName,
          consumerIndex,
          useCount,
          state: 'unresolved',
        });
      } else if (source.index < consumerIndex) {
        refs.set(pairKey, {
          consumerName: entry.name,
          sourceName,
          consumerIndex,
          sourceIndex: source.index,
          sourceKind: source.kind,
          useCount,
          state: 'resolved',
        });
      } else {
        refs.set(pairKey, {
          consumerName: entry.name,
          sourceName,
          consumerIndex,
          sourceIndex: source.index,
          sourceKind: source.kind,
          useCount,
          state: 'out-of-order',
        });
      }
    }
  }

  return {
    key,
    workload: `${document.kind}/${document.name}`,
    ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
    container: container.name,
    containerScope: scope,
    templatePath,
    documentIndex: document.documentIndex,
    limitations,
    refs,
  };
}

function collectRender(render: HelmEnvOrderRender): Map<string, ContainerRecord> {
  if (
    !render ||
    typeof render !== 'object' ||
    !COMPLETENESS_VALUES.has(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  let documentCount = 0;
  const seenDocuments = new Set<string>();
  const seenContainers = new Set<string>();
  const counters = { containers: 0, envEntries: 0, envFromEntries: 0, implicit: 0 };
  const records = new Map<string, ContainerRecord>();

  for (const template of render.templates) {
    if (!template || typeof template !== 'object' || !pathValid(template.path)) {
      throw new Error('invalid normalized input');
    }
    if (!Array.isArray(template.documents)) throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');

    for (const document of template.documents) {
      if (
        !document ||
        typeof document !== 'object' ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !identifier(document.apiVersion) ||
        !identifier(document.kind) ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace)) ||
        !Array.isArray(document.containers) ||
        document.containers.length > LIMIT ||
        (document.initContainers !== undefined &&
          (!Array.isArray(document.initContainers) || document.initContainers.length > LIMIT))
      ) {
        throw new Error('invalid normalized input');
      }

      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (seenDocuments.has(docKey)) throw new Error('invalid normalized input');
      seenDocuments.add(docKey);

      for (const container of document.containers) {
        const record = collectContainer(
          document,
          template.path,
          'container',
          container,
          seenContainers,
          counters,
        );
        records.set(record.key, record);
      }

      for (const container of document.initContainers ?? []) {
        const record = collectContainer(
          document,
          template.path,
          'initContainer',
          container,
          seenContainers,
          counters,
        );
        records.set(record.key, record);
      }
    }
  }

  return records;
}

const findingSortKey = (item: {
  workload: string;
  namespace?: string;
  containerScope: HelmContainerScope;
  container: string;
  consumerName: string;
  sourceName: string;
}): string =>
  JSON.stringify([
    item.workload,
    item.namespace ?? null,
    item.containerScope,
    item.container,
    item.consumerName,
    item.sourceName,
  ]);

const limitationSortKey = (item: HelmEnvOrderLimitation): string =>
  JSON.stringify([
    item.workload ?? null,
    item.namespace ?? null,
    item.containerScope ?? null,
    item.container ?? null,
    item.code,
  ]);

/**
 * Compares ordered container environment variable declarations between two decoded
 * Helm renders without rendering charts, reading secrets, or copying variable values.
 */
export function findHelmContainerEnvOrderRegressions(input: {
  readonly before: HelmEnvOrderRender;
  readonly after: HelmEnvOrderRender;
}): HelmEnvOrderCheckResult {
  if (!input || typeof input !== 'object' || !input.before || !input.after) {
    throw new Error('invalid normalized input');
  }

  const beforeRecords = collectRender(input.before);
  const afterRecords = collectRender(input.after);

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    const code: HelmEnvOrderLimitationCode =
      input.before.completeness === 'failed' || input.after.completeness === 'failed'
        ? 'failed-render'
        : 'incomplete-render';
    return {
      status: 'inconclusive',
      findings: [],
      preExistingOutOfOrder: [],
      unresolvedReferences: [],
      limitations: [{ code, evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const findings: HelmEnvOrderFinding[] = [];
  const preExistingOutOfOrder: HelmEnvOrderReference[] = [];
  const unresolvedReferences: HelmEnvOrderReference[] = [];
  const limitations: HelmEnvOrderLimitation[] = [];

  for (const [key, after] of afterRecords) {
    const before = beforeRecords.get(key);
    const containerLimitations = new Set<HelmEnvOrderLimitationCode>(after.limitations);
    if (before) {
      for (const code of before.limitations) containerLimitations.add(code);
    }

    if (containerLimitations.size > 0) {
      for (const code of containerLimitations) {
        limitations.push({
          code,
          workload: after.workload,
          ...(after.namespace === undefined ? {} : { namespace: after.namespace }),
          container: after.container,
          containerScope: after.containerScope,
          templatePath: after.templatePath,
          documentIndex: after.documentIndex,
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }

    for (const [pairKey, afterRef] of after.refs) {
      const baseRef: HelmEnvOrderReference = {
        workload: after.workload,
        ...(after.namespace === undefined ? {} : { namespace: after.namespace }),
        container: after.container,
        containerScope: after.containerScope,
        consumerName: afterRef.consumerName,
        sourceName: afterRef.sourceName,
        ...(afterRef.sourceKind === undefined ? {} : { sourceKind: afterRef.sourceKind }),
        consumerIndex: afterRef.consumerIndex,
        ...(afterRef.sourceIndex === undefined ? {} : { sourceIndex: afterRef.sourceIndex }),
        useCount: afterRef.useCount,
        templatePath: after.templatePath,
        documentIndex: after.documentIndex,
        evidenceLevel: 'static_tool',
      };

      if (afterRef.state === 'unresolved') {
        unresolvedReferences.push(baseRef);
        continue;
      }

      if (afterRef.state === 'out-of-order') {
        const beforeRef = before?.refs.get(pairKey);
        if (beforeRef && beforeRef.state === 'resolved' && beforeRef.sourceIndex !== undefined) {
          findings.push({
            workload: after.workload,
            ...(after.namespace === undefined ? {} : { namespace: after.namespace }),
            container: after.container,
            containerScope: after.containerScope,
            consumerName: afterRef.consumerName,
            sourceName: afterRef.sourceName,
            sourceKind: afterRef.sourceKind!,
            consumerIndex: afterRef.consumerIndex,
            sourceIndex: afterRef.sourceIndex!,
            previousConsumerIndex: beforeRef.consumerIndex,
            previousSourceIndex: beforeRef.sourceIndex,
            useCount: afterRef.useCount,
            templatePath: after.templatePath,
            documentIndex: after.documentIndex,
            evidenceLevel: 'static_tool',
          });
        } else {
          preExistingOutOfOrder.push(baseRef);
        }
      }
    }
  }

  findings.sort((a, b) => compare(findingSortKey(a), findingSortKey(b)));
  preExistingOutOfOrder.sort((a, b) => compare(findingSortKey(a), findingSortKey(b)));
  unresolvedReferences.sort((a, b) => compare(findingSortKey(a), findingSortKey(b)));
  limitations.sort((a, b) => compare(limitationSortKey(a), limitationSortKey(b)));

  return {
    status: 'complete',
    findings,
    preExistingOutOfOrder,
    unresolvedReferences,
    limitations,
    evidenceCeiling: 'static_tool',
  };
}
