import { projectHelmRenderInventory } from './helm-render-inventory.js';

type RenderInput = Parameters<typeof projectHelmRenderInventory>[0];
type Projection = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Projection['resources'][number];
type Source = Resource['source'];
type Workload = Resource & { kind: 'StatefulSet' };
type Service = Resource & { kind: 'Service' };

export interface HelmPublishUnreadyObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly serviceName?: string;
  readonly publishNotReadyAddresses?: boolean;
  readonly clusterIP?: string;
}

export interface HelmPublishUnreadyRender extends RenderInput {
  readonly observations: readonly HelmPublishUnreadyObservation[];
}

interface StatefulSetIdentity {
  readonly apiVersion: string;
  readonly kind: 'StatefulSet';
  readonly name: string;
  readonly namespace?: string;
}

interface Finding extends StatefulSetIdentity {
  readonly code: 'publish-not-ready-disabled';
  readonly beforeSource: Source;
  readonly afterSource: Source;
  readonly beforeServiceSource: Source;
  readonly afterServiceSource: Source;
  readonly beforeSetting: boolean | 'omitted';
  readonly afterSetting: boolean | 'omitted';
  readonly evidenceLevel: 'static_tool';
}

interface Unassessed extends StatefulSetIdentity {
  readonly code:
    'missing-service' | 'changed-binding' | 'ambiguous-render-identity' | 'observation-unavailable';
  readonly beforeSource?: Source;
  readonly afterSource?: Source;
  readonly beforeServiceName?: string;
  readonly afterServiceName?: string;
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10000;
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const pathValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const locationKey = (path: string, index: number) => JSON.stringify([path, index]);
const identityKey = (r: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([r.apiVersion, r.kind, r.name, r.namespace ?? null]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sourceOf = (r: Resource): Source => ({
  templatePath: r.source.templatePath,
  documentIndex: r.source.documentIndex,
});
const isSts = (r: Resource): r is Workload =>
  r.apiVersion === 'apps/v1' && r.kind === 'StatefulSet';
const isSvc = (r: Resource): r is Service => r.apiVersion === 'v1' && r.kind === 'Service';
const fail = (): never => {
  throw new Error('invalid normalized input');
};

function project(input: HelmPublishUnreadyRender): {
  projection: Projection;
  observations: Map<string, HelmPublishUnreadyObservation>;
} {
  const { observations, ...render } = input;
  const projection = projectHelmRenderInventory(render);
  if (!Array.isArray(observations) || observations.length > LIMIT) fail();
  const byLocation = new Map(
    projection.resources.map((r) => [
      locationKey(r.source.templatePath, r.source.documentIndex),
      r,
    ]),
  );
  const indexed = new Map<string, HelmPublishUnreadyObservation>();
  for (const o of observations) {
    if (
      !o ||
      !pathValid(o.templatePath) ||
      !Number.isSafeInteger(o.documentIndex) ||
      o.documentIndex < 0 ||
      (o.serviceName !== undefined && !identifier(o.serviceName)) ||
      (o.publishNotReadyAddresses !== undefined &&
        typeof o.publishNotReadyAddresses !== 'boolean') ||
      (o.clusterIP !== undefined &&
        (typeof o.clusterIP !== 'string' ||
          o.clusterIP.length > 256 ||
          (o.clusterIP !== '' && !/^[A-Za-z0-9.:-]+$/.test(o.clusterIP))))
    )
      fail();
    const key = locationKey(o.templatePath, o.documentIndex);
    const target = byLocation.get(key);
    if (!target || (!isSts(target) && !isSvc(target)) || indexed.has(key)) fail();
    indexed.set(key, {
      templatePath: o.templatePath,
      documentIndex: o.documentIndex,
      ...(o.serviceName === undefined ? {} : { serviceName: o.serviceName }),
      ...(o.publishNotReadyAddresses === undefined
        ? {}
        : { publishNotReadyAddresses: o.publishNotReadyAddresses }),
      ...(o.clusterIP === undefined ? {} : { clusterIP: o.clusterIP }),
    });
  }
  return { projection, observations: indexed };
}

function statefulIdentity(r: Workload): StatefulSetIdentity {
  return {
    apiVersion: r.apiVersion,
    kind: 'StatefulSet',
    name: r.name,
    ...(r.namespace === undefined ? {} : { namespace: r.namespace }),
  };
}

/** Compares offline Helm renders for a governing headless Service losing publishNotReadyAddresses. */
export function compareHelmServicePublishUnready(input: {
  readonly before: HelmPublishUnreadyRender;
  readonly after: HelmPublishUnreadyRender;
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input?.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    input.before.chart.name !== input.after.chart.name
  )
    fail();
  const empty = (code: 'incomparable-render-context' | 'render-unavailable') => ({
    findings: [] as Finding[],
    unassessed: [] as Unassessed[],
    diagnostics: [{ code, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after)
    return empty('incomparable-render-context');
  const before = project(input.before);
  const after = project(input.after);
  if (before.projection.completeness !== 'complete' || after.projection.completeness !== 'complete')
    return empty('render-unavailable');

  const sides = [before, after] as const;
  const indexes = sides.map(({ projection }) => {
    const grouped = new Map<string, Resource[]>();
    for (const r of projection.resources)
      if (isSts(r)) grouped.set(identityKey(r), [...(grouped.get(identityKey(r)) ?? []), r]);
    return grouped;
  });
  const identities = new Set([...indexes[0]!.keys(), ...indexes[1]!.keys()]);
  const findings: Finding[] = [];
  const unassessed: Unassessed[] = [];
  for (const id of [...identities].sort(cmp)) {
    const priorGroup = indexes[0]!.get(id) ?? [];
    const currentGroup = indexes[1]!.get(id) ?? [];
    const prior = priorGroup[0] as Workload | undefined;
    const current = currentGroup[0] as Workload | undefined;
    const identityResource = current ?? prior!;
    const base = statefulIdentity(identityResource);
    if (priorGroup.length > 1 || currentGroup.length > 1) {
      unassessed.push({
        ...base,
        code: 'ambiguous-render-identity',
        ...(prior ? { beforeSource: sourceOf(prior) } : {}),
        ...(current ? { afterSource: sourceOf(current) } : {}),
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (!prior || !current) continue;
    const priorObs = before.observations.get(
      locationKey(prior.source.templatePath, prior.source.documentIndex),
    );
    const currentObs = after.observations.get(
      locationKey(current.source.templatePath, current.source.documentIndex),
    );
    if (!priorObs?.serviceName || !currentObs?.serviceName) {
      unassessed.push({
        ...base,
        code: 'observation-unavailable',
        beforeSource: sourceOf(prior),
        afterSource: sourceOf(current),
        ...(priorObs?.serviceName ? { beforeServiceName: priorObs.serviceName } : {}),
        ...(currentObs?.serviceName ? { afterServiceName: currentObs.serviceName } : {}),
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (priorObs.serviceName !== currentObs.serviceName) {
      unassessed.push({
        ...base,
        code: 'changed-binding',
        beforeSource: sourceOf(prior),
        afterSource: sourceOf(current),
        beforeServiceName: priorObs.serviceName,
        afterServiceName: currentObs.serviceName,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (prior.namespace === undefined || current.namespace === undefined) {
      unassessed.push({
        ...base,
        code: 'missing-service',
        beforeSource: sourceOf(prior),
        afterSource: sourceOf(current),
        beforeServiceName: priorObs.serviceName,
        afterServiceName: currentObs.serviceName,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const locate = (side: typeof before, workload: Workload, obs: HelmPublishUnreadyObservation) =>
      side.projection.resources
        .filter(isSvc)
        .filter((s) => s.namespace === workload.namespace && s.name === obs.serviceName);
    const priorServices = locate(before, prior, priorObs);
    const currentServices = locate(after, current, currentObs);
    if (priorServices.length !== 1 || currentServices.length !== 1) {
      unassessed.push({
        ...base,
        code:
          priorServices.length > 1 || currentServices.length > 1
            ? 'ambiguous-render-identity'
            : 'missing-service',
        beforeSource: sourceOf(prior),
        afterSource: sourceOf(current),
        beforeServiceName: priorObs.serviceName,
        afterServiceName: currentObs.serviceName,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const priorSvc = priorServices[0]!;
    const currentSvc = currentServices[0]!;
    const priorServiceObs = before.observations.get(
      locationKey(priorSvc.source.templatePath, priorSvc.source.documentIndex),
    );
    const currentServiceObs = after.observations.get(
      locationKey(currentSvc.source.templatePath, currentSvc.source.documentIndex),
    );
    if (
      !priorServiceObs ||
      !currentServiceObs ||
      priorServiceObs.clusterIP === undefined ||
      currentServiceObs.clusterIP === undefined
    ) {
      unassessed.push({
        ...base,
        code: 'observation-unavailable',
        beforeSource: sourceOf(prior),
        afterSource: sourceOf(current),
        beforeServiceName: priorObs.serviceName,
        afterServiceName: currentObs.serviceName,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (priorServiceObs.clusterIP !== 'None' || currentServiceObs.clusterIP !== 'None') continue;
    const oldSetting = priorServiceObs.publishNotReadyAddresses;
    const newSetting = currentServiceObs.publishNotReadyAddresses;
    if (oldSetting !== true) continue;
    if (newSetting === true) continue;
    findings.push({
      ...base,
      code: 'publish-not-ready-disabled',
      beforeSource: sourceOf(prior),
      afterSource: sourceOf(current),
      beforeServiceSource: sourceOf(priorSvc),
      afterServiceSource: sourceOf(currentSvc),
      beforeSetting: oldSetting,
      afterSetting: newSetting ?? 'omitted',
      evidenceLevel: 'static_tool',
    });
  }
  const order = (a: StatefulSetIdentity, b: StatefulSetIdentity) =>
    cmp(a.namespace ?? '', b.namespace ?? '') ||
    cmp(a.name, b.name) ||
    cmp(a.apiVersion, b.apiVersion);
  findings.sort(order);
  unassessed.sort((a, b) => order(a, b) || cmp(a.code, b.code));
  return { findings, unassessed, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
