export const HELM_POD_DNS_POLICY_LIMIT = 10_000;

export type HelmPodDnsPolicy = 'ClusterFirst' | 'ClusterFirstWithHostNet' | 'Default' | 'None';

export interface HelmPodDnsPolicyLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmPodDnsPolicyWorkloadRef {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmPodDnsPolicyDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly podTemplate: {
      readonly hostNetwork?: boolean;
      readonly dnsPolicy?: HelmPodDnsPolicy;
    };
  };
}

export interface HelmPodDnsPolicyRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmPodDnsPolicyDocument[];
  }[];
}

export interface HelmPodDnsPolicyState {
  readonly hostNetwork: boolean;
  readonly dnsPolicy: HelmPodDnsPolicy;
  readonly hostNetworkDefaulted: boolean;
  readonly dnsPolicyDefaulted: boolean;
}

export interface HelmPodDnsPolicyFinding {
  readonly code: 'cluster-first-host-network-fallback';
  readonly workload: HelmPodDnsPolicyWorkloadRef;
  readonly beforeLocation: HelmPodDnsPolicyLocation;
  readonly afterLocation: HelmPodDnsPolicyLocation;
  readonly from: HelmPodDnsPolicyState;
  readonly to: HelmPodDnsPolicyState;
  readonly message: string;
  readonly evidenceLevel: 'static_tool';
}

export type HelmPodDnsPolicyDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly side: 'before' | 'after';
      readonly completeness: 'incomplete' | 'failed';
    }
  | {
      readonly code: 'ambiguous-workload';
      readonly side: 'before' | 'after';
      readonly workload: HelmPodDnsPolicyWorkloadRef;
      readonly locations: readonly HelmPodDnsPolicyLocation[];
    };

export type HelmPodDnsPolicyComparisonResult =
  | {
      readonly status: 'complete';
      readonly findings: readonly HelmPodDnsPolicyFinding[];
      readonly diagnostics: readonly HelmPodDnsPolicyDiagnostic[];
      readonly evidenceCeiling: 'static_tool';
    }
  | {
      readonly status: 'inconclusive';
      readonly findings: readonly [];
      readonly diagnostics: readonly HelmPodDnsPolicyDiagnostic[];
      readonly evidenceCeiling: 'static_tool';
    };

const INVALID_INPUT = 'invalid normalized input';
const DNS_POLICIES: readonly HelmPodDnsPolicy[] = [
  'ClusterFirst',
  'ClusterFirstWithHostNet',
  'Default',
  'None',
];

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (a: HelmPodDnsPolicyLocation, b: HelmPodDnsPolicyLocation): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareWorkloads = (a: HelmPodDnsPolicyWorkloadRef, b: HelmPodDnsPolicyWorkloadRef): number =>
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.kind, b.kind) ||
  compareStrings(a.name, b.name);

const isDnsPolicy = (value: unknown): value is HelmPodDnsPolicy =>
  typeof value === 'string' && (DNS_POLICIES as readonly string[]).includes(value);

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

interface WorkloadEntry {
  readonly workloadKey: string;
  readonly workload: HelmPodDnsPolicyWorkloadRef;
  readonly location: HelmPodDnsPolicyLocation;
  readonly state: HelmPodDnsPolicyState;
}

const isClusterFirstFallback = (state: HelmPodDnsPolicyState): boolean =>
  state.hostNetwork && state.dnsPolicy === 'ClusterFirst';

function collect(render: HelmPodDnsPolicyRender) {
  if (
    !render ||
    typeof render !== 'object' ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > HELM_POD_DNS_POLICY_LIMIT
  ) {
    fail();
  }

  let documentCount = 0;
  const documentKeys = new Set<string>();
  const workloads = new Map<string, WorkloadEntry>();
  const workloadLocations = new Map<string, HelmPodDnsPolicyLocation[]>();
  const workloadRefs = new Map<string, HelmPodDnsPolicyWorkloadRef>();
  const duplicateWorkloads = new Set<string>();

  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents)) fail();
    documentCount += template.documents.length;
    if (documentCount > HELM_POD_DNS_POLICY_LIMIT) fail();

    for (const document of template.documents) {
      const workload = document?.workload;
      const podTemplate = workload?.podTemplate;
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        typeof workload !== 'object' ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace)) ||
        !podTemplate ||
        typeof podTemplate !== 'object' ||
        Array.isArray(podTemplate) ||
        (podTemplate.hostNetwork !== undefined && typeof podTemplate.hostNetwork !== 'boolean') ||
        (podTemplate.dnsPolicy !== undefined && !isDnsPolicy(podTemplate.dnsPolicy))
      ) {
        fail();
      }

      const documentKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(documentKey)) fail();
      documentKeys.add(documentKey);

      const workloadRef: HelmPodDnsPolicyWorkloadRef = {
        kind: workload.kind,
        name: workload.name,
        ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      };
      const workloadKey = JSON.stringify([
        workload.namespace ?? null,
        workload.kind,
        workload.name,
      ]);
      const location: HelmPodDnsPolicyLocation = {
        templatePath: template.path,
        documentIndex: document.documentIndex,
      };

      const locations = workloadLocations.get(workloadKey) ?? [];
      locations.push(location);
      workloadLocations.set(workloadKey, locations);
      workloadRefs.set(workloadKey, workloadRef);
      if (locations.length > 1) {
        duplicateWorkloads.add(workloadKey);
        continue;
      }

      const hostNetworkDefaulted = podTemplate.hostNetwork === undefined;
      const dnsPolicyDefaulted = podTemplate.dnsPolicy === undefined;
      workloads.set(workloadKey, {
        workloadKey,
        workload: workloadRef,
        location,
        state: {
          hostNetwork: podTemplate.hostNetwork ?? false,
          dnsPolicy: podTemplate.dnsPolicy ?? 'ClusterFirst',
          hostNetworkDefaulted,
          dnsPolicyDefaulted,
        },
      });
    }
  }

  return { workloads, workloadLocations, workloadRefs, duplicateWorkloads };
}

/**
 * Compares retained workload pod templates between two normalized Helm renders
 * and reports newly introduced hostNetwork + ClusterFirst DNS combinations.
 */
export function compareHelmPodDnsPolicies(input: {
  readonly before: HelmPodDnsPolicyRender;
  readonly after: HelmPodDnsPolicyRender;
}): HelmPodDnsPolicyComparisonResult {
  if (!input || !input.before || !input.after) fail();
  const before = collect(input.before);
  const after = collect(input.after);

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    const diagnostics: HelmPodDnsPolicyDiagnostic[] = [];
    for (const [side, render] of [
      ['before', input.before],
      ['after', input.after],
    ] as const) {
      if (render.completeness !== 'complete') {
        diagnostics.push({
          code: 'render-unavailable',
          side,
          completeness: render.completeness,
        });
      }
    }
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const diagnostics: HelmPodDnsPolicyDiagnostic[] = [];
  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const workloadKey of inventory.duplicateWorkloads) {
      const workload = inventory.workloadRefs.get(workloadKey)!;
      const locations = [...(inventory.workloadLocations.get(workloadKey) ?? [])].sort(
        compareLocations,
      );
      diagnostics.push({
        code: 'ambiguous-workload',
        side,
        workload,
        locations,
      });
    }
  }

  const ambiguousWorkloads = new Set([...before.duplicateWorkloads, ...after.duplicateWorkloads]);
  const findings: HelmPodDnsPolicyFinding[] = [];
  for (const [workloadKey, prior] of before.workloads) {
    const current = after.workloads.get(workloadKey);
    if (!current || ambiguousWorkloads.has(workloadKey)) continue;
    if (!isClusterFirstFallback(prior.state) && isClusterFirstFallback(current.state)) {
      findings.push({
        code: 'cluster-first-host-network-fallback',
        workload: prior.workload,
        beforeLocation: prior.location,
        afterLocation: current.location,
        from: prior.state,
        to: current.state,
        message:
          'Workload pod template enables hostNetwork with effective dnsPolicy ClusterFirst, which falls back to node DNS; host configuration and runtime name resolution were not inspected.',
        evidenceLevel: 'static_tool',
      });
    }
  }

  findings.sort((a, b) => compareWorkloads(a.workload, b.workload));
  diagnostics.sort((a, b) => {
    const base = compareStrings(a.code, b.code) || compareStrings(a.side, b.side);
    if (base !== 0) return base;
    if (a.code === 'ambiguous-workload' && b.code === 'ambiguous-workload') {
      return compareWorkloads(a.workload, b.workload);
    }
    return 0;
  });

  return {
    status: 'complete',
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
