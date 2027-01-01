export const HELM_INIT_RESOURCE_PEAK_LIMITS = {
  maxWorkloads: 2_000,
  maxContainersPerWorkload: 256,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
  maxIdentifierLength: 256,
  maxPathLength: 512,
  maxQuantityLength: 64,
  maxExponentMagnitude: 18,
} as const;

export type HelmResourceKind = 'cpu' | 'memory';
export type HelmPeakContainerKind = 'container' | 'initContainer';
export type HelmPeakLeader = 'regular' | 'init' | 'tie';
export type HelmPeakRenderCompleteness = 'complete' | 'incomplete' | 'failed';

export interface HelmPeakChartIdentity {
  readonly name: string;
  readonly version: string;
}

export interface HelmPeakSourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmPeakWorkloadIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmContainerResourceRequests {
  readonly cpu?: string | null;
  readonly memory?: string | null;
}

export interface HelmPodContainerSpec {
  readonly name: string;
  readonly requests?: HelmContainerResourceRequests;
  readonly restartPolicy?: string;
}

export interface HelmWorkloadResourceObservation {
  readonly workload: HelmPeakWorkloadIdentity;
  readonly source: HelmPeakSourceLocation;
  readonly containers: readonly HelmPodContainerSpec[];
  readonly initContainers?: readonly HelmPodContainerSpec[];
}

export interface HelmResourceRevisionInput {
  readonly chart: HelmPeakChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmPeakRenderCompleteness;
  readonly workloads: readonly HelmWorkloadResourceObservation[];
}

export interface HelmInitResourcePeakInput {
  readonly before: HelmResourceRevisionInput;
  readonly after: HelmResourceRevisionInput;
}

export interface HelmResourceContributor {
  readonly kind: HelmPeakContainerKind;
  readonly name: string;
  readonly request: string;
}

export type HelmResourcePeakEvaluation =
  | {
      readonly status: 'complete';
      readonly regularSum: string;
      readonly initMax: string;
      readonly effectivePeak: string;
      readonly leader: HelmPeakLeader;
      readonly contributors: readonly HelmResourceContributor[];
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'incomplete-requests' | 'restartable-init-unsupported';
    };

export interface HelmWorkloadRevisionAssessment {
  readonly source: HelmPeakSourceLocation;
  readonly cpu: HelmResourcePeakEvaluation;
  readonly memory: HelmResourcePeakEvaluation;
}

export interface HelmWorkloadPeakComparison {
  readonly workload: HelmPeakWorkloadIdentity;
  readonly before: HelmWorkloadRevisionAssessment | null;
  readonly after: HelmWorkloadRevisionAssessment | null;
}

export interface HelmResourcePeakFinding {
  readonly code: 'init-peak-raised' | 'effective-peak-increased' | 'effective-peak-decreased';
  readonly evidenceLevel: 'static_tool';
  readonly workload: HelmPeakWorkloadIdentity;
  readonly resource: HelmResourceKind;
  readonly beforePeak: string;
  readonly afterPeak: string;
  readonly delta: string;
  readonly beforeRegularSum: string;
  readonly afterRegularSum: string;
  readonly beforeInitMax: string;
  readonly afterInitMax: string;
  readonly beforeLeader: HelmPeakLeader;
  readonly afterLeader: HelmPeakLeader;
  readonly regularContainersUnchanged: boolean;
  readonly beforeContributors: readonly HelmResourceContributor[];
  readonly afterContributors: readonly HelmResourceContributor[];
  readonly beforeSource: HelmPeakSourceLocation;
  readonly afterSource: HelmPeakSourceLocation;
}

export type HelmInitResourcePeakDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly revision: 'before' | 'after';
      readonly completeness: 'incomplete' | 'failed';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-requests';
      readonly revision: 'before' | 'after';
      readonly workload: HelmPeakWorkloadIdentity;
      readonly resource: HelmResourceKind;
      readonly container: { readonly kind: HelmPeakContainerKind; readonly name: string };
      readonly source: HelmPeakSourceLocation;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'restartable-init-unsupported';
      readonly revision: 'before' | 'after';
      readonly workload: HelmPeakWorkloadIdentity;
      readonly container: { readonly kind: 'initContainer'; readonly name: string };
      readonly source: HelmPeakSourceLocation;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmInitResourcePeakResult {
  readonly beforeChart: HelmPeakChartIdentity;
  readonly afterChart: HelmPeakChartIdentity;
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly status: 'complete' | 'inconclusive';
  readonly workloads: readonly HelmWorkloadPeakComparison[];
  readonly findings: readonly HelmResourcePeakFinding[];
  readonly diagnostics: readonly HelmInitResourcePeakDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

interface Rational {
  readonly num: bigint;
  readonly den: bigint;
}

interface NormalizedContainer {
  readonly kind: HelmPeakContainerKind;
  readonly name: string;
  readonly restartPolicy?: string;
  readonly cpu: Rational | null;
  readonly memory: Rational | null;
}

interface NormalizedWorkload {
  readonly workload: HelmPeakWorkloadIdentity;
  readonly source: HelmPeakSourceLocation;
  readonly containers: readonly NormalizedContainer[];
  readonly initContainers: readonly NormalizedContainer[];
}

interface InternalResourceEval {
  readonly status: 'complete';
  readonly regularSum: Rational;
  readonly initMax: Rational;
  readonly effectivePeak: Rational;
  readonly leader: HelmPeakLeader;
  readonly contributors: readonly HelmResourceContributor[];
  readonly regularContainerMap: Map<string, Rational>;
}

interface InternalInconclusiveEval {
  readonly status: 'inconclusive';
  readonly reason: 'incomplete-requests' | 'restartable-init-unsupported';
}

type InternalEval = InternalResourceEval | InternalInconclusiveEval;

interface InternalWorkloadAssessment {
  readonly workload: HelmPeakWorkloadIdentity;
  readonly source: HelmPeakSourceLocation;
  readonly cpu: InternalEval;
  readonly memory: InternalEval;
}

const INVALID_INPUT = 'invalid normalized input';
const RESOURCE_LIMIT = 'resource limit';

const FORBIDDEN_KEYS = [
  'overhead',
  'limit',
  'limits',
  'data',
  'binaryData',
  'stringData',
  'content',
  'contents',
  'value',
  'values',
  'secret',
  'secretData',
] as const;

const ZERO: Rational = { num: 0n, den: 1n };

const QUANTITY_PATTERN =
  /^(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))(?:[eE]([+-]?[0-9]+)|(n|u|m|Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E))?$/;

const DECIMAL_SUFFIX_POWERS: Readonly<Record<string, number>> = {
  n: -9,
  u: -6,
  m: -3,
  k: 3,
  M: 6,
  G: 9,
  T: 12,
  P: 15,
  E: 18,
};

const BINARY_SUFFIX_POWERS: Readonly<Record<string, number>> = {
  Ki: 10,
  Mi: 20,
  Gi: 30,
  Ti: 40,
  Pi: 50,
  Ei: 60,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasForbiddenKey = (record: Record<string, unknown>): boolean =>
  FORBIDDEN_KEYS.some((key) => Object.prototype.hasOwnProperty.call(record, key));

const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= HELM_INIT_RESOURCE_PEAK_LIMITS.maxIdentifierLength &&
  /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const templatePathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= HELM_INIT_RESOURCE_PEAK_LIMITS.maxPathLength &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const nonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareWorkload = (a: HelmPeakWorkloadIdentity, b: HelmPeakWorkloadIdentity): number =>
  compareText(a.apiVersion, b.apiVersion) ||
  compareText(a.kind, b.kind) ||
  compareText(a.namespace ?? '', b.namespace ?? '') ||
  compareText(a.name, b.name);

const workloadKeyOf = (workload: HelmPeakWorkloadIdentity): string =>
  JSON.stringify([workload.apiVersion, workload.kind, workload.namespace ?? null, workload.name]);

function failInvalid(): never {
  throw new Error(INVALID_INPUT);
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function reduceRational(num: bigint, den: bigint): Rational {
  if (den === 0n) failInvalid();
  if (num === 0n) return ZERO;
  const normalizedNum = den < 0n ? -num : num;
  const normalizedDen = den < 0n ? -den : den;
  const divisor = gcd(normalizedNum, normalizedDen);
  return { num: normalizedNum / divisor, den: normalizedDen / divisor };
}

function addRational(a: Rational, b: Rational): Rational {
  return reduceRational(a.num * b.den + b.num * a.den, a.den * b.den);
}

function subRational(a: Rational, b: Rational): Rational {
  return reduceRational(a.num * b.den - b.num * a.den, a.den * b.den);
}

function compareRational(a: Rational, b: Rational): number {
  const lhs = a.num * b.den;
  const rhs = b.num * a.den;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function equalRational(a: Rational, b: Rational): boolean {
  return a.num === b.num && a.den === b.den;
}

function pow10(exp: number): bigint {
  return 10n ** BigInt(exp);
}

function parseQuantity(raw: unknown): Rational {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > HELM_INIT_RESOURCE_PEAK_LIMITS.maxQuantityLength
  ) {
    failInvalid();
  }

  const match = QUANTITY_PATTERN.exec(raw);
  if (!match) failInvalid();

  const intPart = match[1] ?? '0';
  const fracPart = match[2] ?? match[3] ?? '';
  const expText = match[4];
  const suffix = match[5];

  const digits = intPart + fracPart;
  const mantissa = BigInt(digits);
  const decimalScale = -fracPart.length;

  let totalDecimalExp = decimalScale;
  let binaryShift = 0;

  if (expText !== undefined) {
    const expValue = Number.parseInt(expText, 10);
    if (
      !Number.isSafeInteger(expValue) ||
      Math.abs(expValue) > HELM_INIT_RESOURCE_PEAK_LIMITS.maxExponentMagnitude
    ) {
      failInvalid();
    }
    totalDecimalExp += expValue;
  } else if (suffix !== undefined) {
    const decimalPow = DECIMAL_SUFFIX_POWERS[suffix];
    const binaryPow = BINARY_SUFFIX_POWERS[suffix];
    if (decimalPow !== undefined) {
      totalDecimalExp += decimalPow;
    } else if (binaryPow !== undefined) {
      binaryShift = binaryPow;
    } else {
      failInvalid();
    }
  }

  let num = mantissa << BigInt(binaryShift);
  let den = 1n;
  if (totalDecimalExp >= 0) {
    num *= pow10(totalDecimalExp);
  } else {
    den = pow10(-totalDecimalExp);
  }

  return reduceRational(num, den);
}

function formatQuantity(resource: HelmResourceKind, value: Rational): string {
  if (resource === 'cpu') {
    const milliNum = value.num * 1000n;
    if (milliNum % value.den === 0n) {
      return `${milliNum / value.den}m`;
    }
    const nanoNum = value.num * 1_000_000_000n;
    if (nanoNum % value.den === 0n) {
      return `${nanoNum / value.den}n`;
    }
    return `${value.num}/${value.den}`;
  }

  if (value.den === 1n) {
    return `${value.num}`;
  }
  return `${value.num}/${value.den}`;
}

function parseContainer(raw: unknown, kind: HelmPeakContainerKind): NormalizedContainer {
  if (
    !isRecord(raw) ||
    hasForbiddenKey(raw) ||
    !identifier(raw.name) ||
    (raw.restartPolicy !== undefined && !identifier(raw.restartPolicy))
  ) {
    failInvalid();
  }

  let cpu: Rational | null = null;
  let memory: Rational | null = null;

  if (raw.requests !== undefined) {
    if (!isRecord(raw.requests) || hasForbiddenKey(raw.requests)) {
      failInvalid();
    }
    if (raw.requests.cpu !== undefined && raw.requests.cpu !== null) {
      cpu = parseQuantity(raw.requests.cpu);
    }
    if (raw.requests.memory !== undefined && raw.requests.memory !== null) {
      memory = parseQuantity(raw.requests.memory);
    }
  }

  return {
    kind,
    name: raw.name,
    ...(raw.restartPolicy === undefined ? {} : { restartPolicy: raw.restartPolicy }),
    cpu,
    memory,
  };
}

function normalizeRevision(raw: unknown): {
  readonly chart: HelmPeakChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmPeakRenderCompleteness;
  readonly workloads: Map<string, NormalizedWorkload>;
} {
  if (
    !isRecord(raw) ||
    hasForbiddenKey(raw) ||
    !isRecord(raw.chart) ||
    hasForbiddenKey(raw.chart) ||
    !identifier(raw.chart.name) ||
    !identifier(raw.chart.version) ||
    !identifier(raw.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(raw.completeness as string) ||
    !Array.isArray(raw.workloads) ||
    raw.workloads.length > HELM_INIT_RESOURCE_PEAK_LIMITS.maxWorkloads
  ) {
    failInvalid();
  }

  const workloads = new Map<string, NormalizedWorkload>();

  for (const item of raw.workloads) {
    if (
      !isRecord(item) ||
      hasForbiddenKey(item) ||
      !isRecord(item.workload) ||
      hasForbiddenKey(item.workload) ||
      !identifier(item.workload.apiVersion) ||
      !identifier(item.workload.kind) ||
      !identifier(item.workload.name) ||
      (item.workload.namespace !== undefined && !identifier(item.workload.namespace)) ||
      !isRecord(item.source) ||
      hasForbiddenKey(item.source) ||
      !templatePathValid(item.source.templatePath) ||
      !nonNegativeSafeInteger(item.source.documentIndex) ||
      !Array.isArray(item.containers) ||
      item.containers.length > HELM_INIT_RESOURCE_PEAK_LIMITS.maxContainersPerWorkload ||
      (item.initContainers !== undefined &&
        (!Array.isArray(item.initContainers) ||
          item.initContainers.length > HELM_INIT_RESOURCE_PEAK_LIMITS.maxContainersPerWorkload))
    ) {
      failInvalid();
    }

    const workload: HelmPeakWorkloadIdentity = {
      apiVersion: item.workload.apiVersion,
      kind: item.workload.kind,
      name: item.workload.name,
      ...(item.workload.namespace === undefined ? {} : { namespace: item.workload.namespace }),
    };
    const key = workloadKeyOf(workload);
    if (workloads.has(key)) failInvalid();

    const regularNames = new Set<string>();
    const containers: NormalizedContainer[] = [];
    for (const rawContainer of item.containers) {
      const container = parseContainer(rawContainer, 'container');
      if (regularNames.has(container.name)) failInvalid();
      regularNames.add(container.name);
      containers.push(container);
    }

    const initNames = new Set<string>();
    const initContainers: NormalizedContainer[] = [];
    for (const rawInit of item.initContainers ?? []) {
      const container = parseContainer(rawInit, 'initContainer');
      if (initNames.has(container.name)) failInvalid();
      initNames.add(container.name);
      initContainers.push(container);
    }

    workloads.set(key, {
      workload,
      source: {
        templatePath: item.source.templatePath,
        documentIndex: item.source.documentIndex,
      },
      containers,
      initContainers,
    });
  }

  return {
    chart: { name: raw.chart.name, version: raw.chart.version },
    renderRevision: raw.renderRevision,
    completeness: raw.completeness as HelmPeakRenderCompleteness,
    workloads,
  };
}

function pushDiagnostic(
  diagnostics: HelmInitResourcePeakDiagnostic[],
  diagnostic: HelmInitResourcePeakDiagnostic,
): void {
  if (diagnostics.length >= HELM_INIT_RESOURCE_PEAK_LIMITS.maxDiagnostics) {
    throw new Error(RESOURCE_LIMIT);
  }
  diagnostics.push(diagnostic);
}

function evaluateResource(
  revision: 'before' | 'after',
  workload: NormalizedWorkload,
  resource: HelmResourceKind,
  diagnostics: HelmInitResourcePeakDiagnostic[],
): InternalEval {
  let missing = false;
  let regularSum: Rational = ZERO;
  const regularContainerMap = new Map<string, Rational>();
  const regularContributors: HelmResourceContributor[] = [];

  for (const container of workload.containers) {
    const qty = container[resource];
    if (qty === null) {
      missing = true;
      pushDiagnostic(diagnostics, {
        code: 'incomplete-requests',
        revision,
        workload: workload.workload,
        resource,
        container: { kind: 'container', name: container.name },
        source: workload.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    regularSum = addRational(regularSum, qty);
    regularContainerMap.set(container.name, qty);
    if (qty.num > 0n) {
      regularContributors.push({
        kind: 'container',
        name: container.name,
        request: formatQuantity(resource, qty),
      });
    }
  }

  let initMax: Rational = ZERO;
  let initLeaders: HelmResourceContributor[] = [];

  for (const initContainer of workload.initContainers) {
    const qty = initContainer[resource];
    if (qty === null) {
      missing = true;
      pushDiagnostic(diagnostics, {
        code: 'incomplete-requests',
        revision,
        workload: workload.workload,
        resource,
        container: { kind: 'initContainer', name: initContainer.name },
        source: workload.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const cmp = compareRational(qty, initMax);
    if (cmp > 0) {
      initMax = qty;
      initLeaders = [
        {
          kind: 'initContainer',
          name: initContainer.name,
          request: formatQuantity(resource, qty),
        },
      ];
    } else if (cmp === 0 && qty.num > 0n) {
      initLeaders.push({
        kind: 'initContainer',
        name: initContainer.name,
        request: formatQuantity(resource, qty),
      });
    }
  }

  if (missing) {
    return { status: 'inconclusive', reason: 'incomplete-requests' };
  }

  regularContributors.sort((a, b) => compareText(a.name, b.name));
  initLeaders.sort((a, b) => compareText(a.name, b.name));

  const cmp = compareRational(initMax, regularSum);
  let leader: HelmPeakLeader;
  let effectivePeak: Rational;
  let contributors: readonly HelmResourceContributor[];

  if (cmp > 0) {
    leader = 'init';
    effectivePeak = initMax;
    contributors = initLeaders;
  } else if (cmp < 0) {
    leader = 'regular';
    effectivePeak = regularSum;
    contributors = regularContributors;
  } else {
    leader = 'tie';
    effectivePeak = regularSum;
    contributors = [...regularContributors, ...initLeaders];
  }

  return {
    status: 'complete',
    regularSum,
    initMax,
    effectivePeak,
    leader,
    contributors,
    regularContainerMap,
  };
}

function assessWorkload(
  revision: 'before' | 'after',
  workload: NormalizedWorkload,
  diagnostics: HelmInitResourcePeakDiagnostic[],
): InternalWorkloadAssessment {
  const restartable = workload.initContainers.filter((c) => c.restartPolicy === 'Always');
  if (restartable.length > 0) {
    for (const container of restartable) {
      pushDiagnostic(diagnostics, {
        code: 'restartable-init-unsupported',
        revision,
        workload: workload.workload,
        container: { kind: 'initContainer', name: container.name },
        source: workload.source,
        evidenceLevel: 'static_tool',
      });
    }
    return {
      workload: workload.workload,
      source: workload.source,
      cpu: { status: 'inconclusive', reason: 'restartable-init-unsupported' },
      memory: { status: 'inconclusive', reason: 'restartable-init-unsupported' },
    };
  }

  return {
    workload: workload.workload,
    source: workload.source,
    cpu: evaluateResource(revision, workload, 'cpu', diagnostics),
    memory: evaluateResource(revision, workload, 'memory', diagnostics),
  };
}

function toPublicEval(
  resource: HelmResourceKind,
  evaluation: InternalEval,
): HelmResourcePeakEvaluation {
  if (evaluation.status === 'inconclusive') {
    return evaluation;
  }
  return {
    status: 'complete',
    regularSum: formatQuantity(resource, evaluation.regularSum),
    initMax: formatQuantity(resource, evaluation.initMax),
    effectivePeak: formatQuantity(resource, evaluation.effectivePeak),
    leader: evaluation.leader,
    contributors: evaluation.contributors,
  };
}

function mapsEqual(a: Map<string, Rational>, b: Map<string, Rational>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, qty] of a.entries()) {
    const other = b.get(name);
    if (!other || !equalRational(qty, other)) return false;
  }
  return true;
}

/**
 * Compares rendered Pod template effective CPU and memory requests across two
 * offline Helm revisions, accounting for sequential ordinary init containers.
 *
 * Computes each resource independently as `max(sum(regular containers), max(ordinary init containers))`
 * using exact BigInt rational arithmetic. Flags init-driven peak increases when
 * regular containers remain unchanged, keeps incomplete explicit requests and
 * restartable init containers (`restartPolicy: 'Always'`) inconclusive, and caps
 * all output at `static_tool` without scheduling predictions.
 */
export function compareHelmInitResourcePeaks(
  input: HelmInitResourcePeakInput,
): HelmInitResourcePeakResult {
  if (!isRecord(input) || hasForbiddenKey(input)) {
    failInvalid();
  }

  const before = normalizeRevision(input.before);
  const after = normalizeRevision(input.after);
  const diagnostics: HelmInitResourcePeakDiagnostic[] = [];

  if (before.completeness !== 'complete') {
    pushDiagnostic(diagnostics, {
      code: 'render-unavailable',
      revision: 'before',
      completeness: before.completeness,
      evidenceLevel: 'static_tool',
    });
  }
  if (after.completeness !== 'complete') {
    pushDiagnostic(diagnostics, {
      code: 'render-unavailable',
      revision: 'after',
      completeness: after.completeness,
      evidenceLevel: 'static_tool',
    });
  }

  if (diagnostics.length > 0) {
    return {
      beforeChart: before.chart,
      afterChart: after.chart,
      beforeRevision: before.renderRevision,
      afterRevision: after.renderRevision,
      status: 'inconclusive',
      workloads: [],
      findings: [],
      diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const allKeys = [...new Set([...before.workloads.keys(), ...after.workloads.keys()])];
  const workloads: HelmWorkloadPeakComparison[] = [];
  const findings: HelmResourcePeakFinding[] = [];

  for (const key of allKeys) {
    const beforeWorkload = before.workloads.get(key);
    const afterWorkload = after.workloads.get(key);
    const identity = (beforeWorkload ?? afterWorkload)!.workload;

    const beforeAssessment = beforeWorkload
      ? assessWorkload('before', beforeWorkload, diagnostics)
      : null;
    const afterAssessment = afterWorkload
      ? assessWorkload('after', afterWorkload, diagnostics)
      : null;

    workloads.push({
      workload: identity,
      before: beforeAssessment
        ? {
            source: beforeAssessment.source,
            cpu: toPublicEval('cpu', beforeAssessment.cpu),
            memory: toPublicEval('memory', beforeAssessment.memory),
          }
        : null,
      after: afterAssessment
        ? {
            source: afterAssessment.source,
            cpu: toPublicEval('cpu', afterAssessment.cpu),
            memory: toPublicEval('memory', afterAssessment.memory),
          }
        : null,
    });

    if (!beforeAssessment || !afterAssessment) continue;

    for (const resource of ['cpu', 'memory'] as const) {
      const bEval = beforeAssessment[resource];
      const aEval = afterAssessment[resource];
      if (bEval.status !== 'complete' || aEval.status !== 'complete') continue;

      const cmp = compareRational(aEval.effectivePeak, bEval.effectivePeak);
      if (cmp === 0) continue;

      const regularContainersUnchanged = mapsEqual(
        bEval.regularContainerMap,
        aEval.regularContainerMap,
      );
      const regularSumUnchanged = equalRational(bEval.regularSum, aEval.regularSum);

      let code: HelmResourcePeakFinding['code'];
      if (cmp > 0 && aEval.leader === 'init' && regularSumUnchanged) {
        code = 'init-peak-raised';
      } else if (cmp > 0) {
        code = 'effective-peak-increased';
      } else {
        code = 'effective-peak-decreased';
      }

      if (findings.length >= HELM_INIT_RESOURCE_PEAK_LIMITS.maxFindings) {
        throw new Error(RESOURCE_LIMIT);
      }

      const delta = subRational(aEval.effectivePeak, bEval.effectivePeak);
      findings.push({
        code,
        evidenceLevel: 'static_tool',
        workload: identity,
        resource,
        beforePeak: formatQuantity(resource, bEval.effectivePeak),
        afterPeak: formatQuantity(resource, aEval.effectivePeak),
        delta: formatQuantity(resource, delta),
        beforeRegularSum: formatQuantity(resource, bEval.regularSum),
        afterRegularSum: formatQuantity(resource, aEval.regularSum),
        beforeInitMax: formatQuantity(resource, bEval.initMax),
        afterInitMax: formatQuantity(resource, aEval.initMax),
        beforeLeader: bEval.leader,
        afterLeader: aEval.leader,
        regularContainersUnchanged,
        beforeContributors: bEval.contributors,
        afterContributors: aEval.contributors,
        beforeSource: beforeAssessment.source,
        afterSource: afterAssessment.source,
      });
    }
  }

  workloads.sort((a, b) => compareWorkload(a.workload, b.workload));
  findings.sort(
    (a, b) =>
      compareWorkload(a.workload, b.workload) ||
      compareText(a.resource, b.resource) ||
      compareText(a.code, b.code),
  );
  diagnostics.sort((a, b) => {
    const aWorkload = a.code === 'render-unavailable' ? '' : workloadKeyOf(a.workload);
    const bWorkload = b.code === 'render-unavailable' ? '' : workloadKeyOf(b.workload);
    return (
      compareText(a.code, b.code) ||
      compareText(a.revision, b.revision) ||
      compareText(aWorkload, bWorkload)
    );
  });

  return {
    beforeChart: before.chart,
    afterChart: after.chart,
    beforeRevision: before.renderRevision,
    afterRevision: after.renderRevision,
    status: diagnostics.length > 0 ? 'inconclusive' : 'complete',
    workloads,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
