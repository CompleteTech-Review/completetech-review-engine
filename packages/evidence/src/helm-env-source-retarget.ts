import {
  checkHelmEnvReferences,
  type HelmEnvKeyReference,
  type HelmEnvRenderSnapshot,
  type HelmEnvSource,
  type HelmEnvWorkloadRef,
} from './helm-env-references.js';

export interface HelmEnvSourceRetargetIdentity {
  readonly workload: HelmEnvWorkloadRef;
  readonly container: string;
  readonly envName: string;
}

export interface HelmEnvResolvedBinding {
  readonly kind: HelmEnvKeyReference['targetKind'];
  readonly name: string;
  readonly namespace?: string;
  readonly key: string;
}

export interface HelmEnvSourceRetarget {
  readonly identity: HelmEnvSourceRetargetIdentity;
  readonly before: { readonly source: HelmEnvSource; readonly binding: HelmEnvResolvedBinding };
  readonly after: { readonly source: HelmEnvSource; readonly binding: HelmEnvResolvedBinding };
  readonly evidenceLevel: 'static_tool';
}

export interface HelmEnvSourceRetargetUncertainty {
  readonly identity?: HelmEnvSourceRetargetIdentity;
  readonly reason:
    | 'incomparable-render-context'
    | 'render-unavailable'
    | 'non-authoritative-inventory'
    | 'ambiguous-variable'
    | 'unmatched-variable'
    | 'unresolved-target';
  readonly evidenceLevel: 'static_tool';
}

export interface HelmEnvSourceRetargetResult {
  readonly retargets: readonly HelmEnvSourceRetarget[];
  readonly uncertain: readonly HelmEnvSourceRetargetUncertainty[];
  readonly evidenceCeiling: 'static_tool';
}

interface VariableEntry {
  readonly identity: HelmEnvSourceRetargetIdentity;
  readonly source: HelmEnvSource;
  readonly reference: HelmEnvKeyReference;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const workloadKey = (w: HelmEnvWorkloadRef) =>
  JSON.stringify([w.apiVersion, w.kind, w.namespace ?? null, w.name]);
const identityKey = (i: HelmEnvSourceRetargetIdentity) =>
  JSON.stringify([workloadKey(i.workload), i.container, i.envName]);
function collect(snapshot: HelmEnvRenderSnapshot): Map<string, VariableEntry[]> {
  const entries = new Map<string, VariableEntry[]>();
  for (const item of snapshot.workloads) {
    const workload: HelmEnvWorkloadRef = {
      apiVersion: item.workload.apiVersion,
      kind: item.workload.kind,
      name: item.workload.name,
      ...(item.workload.namespace === undefined ? {} : { namespace: item.workload.namespace }),
      source: {
        templatePath: item.workload.source.templatePath,
        documentIndex: item.workload.source.documentIndex,
      },
    };
    for (const container of item.containers) {
      for (const reference of container.references) {
        if (reference.refType !== 'valueFrom') continue;
        const identity: HelmEnvSourceRetargetIdentity = {
          workload,
          container: container.name,
          envName: reference.envName,
        };
        const key = identityKey(identity);
        const list = entries.get(key) ?? [];
        list.push({ identity, source: workload.source, reference });
        entries.set(key, list);
      }
    }
  }
  return entries;
}

function targetResolved(snapshot: HelmEnvRenderSnapshot, entry: VariableEntry): boolean {
  const { reference, identity } = entry;
  if ((reference.origin ?? 'render') !== 'render') return false;
  const object = snapshot.objects.find(
    (candidate) =>
      candidate.kind === reference.targetKind &&
      candidate.name === reference.targetName &&
      candidate.namespace === identity.workload.namespace,
  );
  return object !== undefined && object.keys.includes(reference.key);
}

/** Finds retained valueFrom variables whose render-local, valid targets changed. */
export function detectHelmEnvSourceRetargets(input: {
  readonly before: HelmEnvRenderSnapshot;
  readonly after: HelmEnvRenderSnapshot;
  readonly renderContext: { readonly before: string; readonly after: string };
}): HelmEnvSourceRetargetResult {
  const checked = checkHelmEnvReferences({
    baseline: input.before,
    render: input.after,
    renderContext: input.renderContext,
  });
  if (checked.diagnostics.length > 0) {
    return {
      retargets: [],
      uncertain: checked.diagnostics.map(({ code }) => ({
        reason: code,
        evidenceLevel: 'static_tool',
      })),
      evidenceCeiling: 'static_tool',
    };
  }

  const before = collect(input.before);
  const after = collect(input.after);
  const retargets: HelmEnvSourceRetarget[] = [];
  const uncertain: HelmEnvSourceRetargetUncertainty[] = [];
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compare);

  for (const key of keys) {
    const prior = before.get(key) ?? [];
    const next = after.get(key) ?? [];
    if (prior.length > 1 || next.length > 1) {
      uncertain.push({
        identity: (prior[0] ?? next[0])!.identity,
        reason: 'ambiguous-variable',
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (prior.length === 0 || next.length === 0) {
      const item = prior[0] ?? next[0];
      if (item && (prior.length > 0 || next.length > 0)) {
        uncertain.push({
          identity: item.identity,
          reason: 'unmatched-variable',
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }
    const oldEntry = prior[0]!;
    const newEntry = next[0]!;
    if (!targetResolved(input.before, oldEntry) || !targetResolved(input.after, newEntry)) {
      uncertain.push({
        identity: oldEntry.identity,
        reason: 'unresolved-target',
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const oldRef = oldEntry.reference;
    const newRef = newEntry.reference;
    if (
      oldRef.targetKind === newRef.targetKind &&
      oldRef.targetName === newRef.targetName &&
      oldRef.key === newRef.key
    )
      continue;
    retargets.push({
      identity: oldEntry.identity,
      before: {
        source: oldEntry.source,
        binding: {
          kind: oldRef.targetKind,
          name: oldRef.targetName,
          ...(oldEntry.identity.workload.namespace === undefined
            ? {}
            : { namespace: oldEntry.identity.workload.namespace }),
          key: oldRef.key,
        },
      },
      after: {
        source: newEntry.source,
        binding: {
          kind: newRef.targetKind,
          name: newRef.targetName,
          ...(newEntry.identity.workload.namespace === undefined
            ? {}
            : { namespace: newEntry.identity.workload.namespace }),
          key: newRef.key,
        },
      },
      evidenceLevel: 'static_tool',
    });
  }

  retargets.sort((a, b) => compare(identityKey(a.identity), identityKey(b.identity)));
  uncertain.sort((a, b) =>
    compare(
      a.identity ? identityKey(a.identity) : a.reason,
      b.identity ? identityKey(b.identity) : b.reason,
    ),
  );
  return { retargets, uncertain, evidenceCeiling: 'static_tool' };
}
