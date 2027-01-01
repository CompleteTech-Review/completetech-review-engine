import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Location = { readonly templatePath: string; readonly documentIndex: number };

/** Effective values bound to one rendered CronJob document. */
export interface HelmCronJobHistoryDocument extends Location {
  readonly successfulJobsHistoryLimit?: unknown;
  readonly failedJobsHistoryLimit?: unknown;
}

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const identityKey = (namespace: string | undefined, name: string) =>
  JSON.stringify([namespace ?? null, name]);
const validLimit = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** Compares static effective CronJob history settings; it says nothing about actual Jobs. */
export function compareHelmCronJobHistoryRetention(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeDocuments: readonly HelmCronJobHistoryDocument[];
  readonly afterDocuments: readonly HelmCronJobHistoryDocument[];
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    typeof input.renderContext.before !== 'string' ||
    input.renderContext.before.length === 0 ||
    typeof input.renderContext.after !== 'string' ||
    input.renderContext.after.length === 0 ||
    !Array.isArray(input.beforeDocuments) ||
    !Array.isArray(input.afterDocuments) ||
    input.beforeDocuments.length > 10000 ||
    input.afterDocuments.length > 10000
  )
    throw new Error('invalid normalized input');

  const before = input.before;
  const after = input.after;
  const unresolved: {
    readonly code: string;
    readonly side?: 'before' | 'after';
    readonly location?: Location;
    readonly field?: 'successfulJobsHistoryLimit' | 'failedJobsHistoryLimit';
  }[] = [];
  if (
    before.chart.name !== after.chart.name ||
    input.renderContext.before !== input.renderContext.after
  ) {
    return {
      status: 'inconclusive' as const,
      changes: [],
      unresolved: [{ code: 'incomparable-render-context' as const }],
      evidenceCeiling: 'static_tool' as const,
    };
  }
  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    return {
      status: 'inconclusive' as const,
      changes: [],
      unresolved: [{ code: 'render-unavailable' as const }],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const resolve = (
    side: 'before' | 'after',
    inventory: typeof before,
    documents: readonly HelmCronJobHistoryDocument[],
  ) => {
    const bound = new Map<string, HelmCronJobHistoryDocument>();
    for (const document of documents) {
      if (
        !document ||
        !pathValid(document.templatePath) ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0
      )
        throw new Error('invalid normalized input');
      const key = sourceKey(document.templatePath, document.documentIndex);
      if (bound.has(key)) throw new Error('invalid normalized input');
      bound.set(key, document);
    }
    const grouped = new Map<string, typeof inventory.resources>();
    for (const resource of inventory.resources) {
      if (resource.apiVersion !== 'batch/v1' || resource.kind !== 'CronJob') continue;
      const key = identityKey(resource.namespace, resource.name);
      grouped.set(key, [...(grouped.get(key) ?? []), resource]);
    }
    const records = new Map<
      string,
      {
        resource: (typeof inventory.resources)[number];
        location: Location;
        success: number;
        failure: number;
      }
    >();
    for (const [key, resources] of grouped) {
      if (resources.length !== 1) {
        for (const resource of resources)
          unresolved.push({ code: 'duplicate-cronjob-identity', side, location: resource.source });
        continue;
      }
      const resource = resources[0]!;
      const location = {
        templatePath: resource.source.templatePath,
        documentIndex: resource.source.documentIndex,
      };
      const document = bound.get(sourceKey(location.templatePath, location.documentIndex));
      if (!document) {
        unresolved.push({ code: 'missing-effective-values', side, location });
        continue;
      }
      let valid = true;
      for (const [field, value] of [
        ['successfulJobsHistoryLimit', document.successfulJobsHistoryLimit],
        ['failedJobsHistoryLimit', document.failedJobsHistoryLimit],
      ] as const) {
        if (value === undefined) {
          unresolved.push({ code: 'missing-effective-value', side, location, field });
          valid = false;
        } else if (!validLimit(value)) {
          unresolved.push({ code: 'invalid-effective-value', side, location, field });
          valid = false;
        }
      }
      if (!valid) continue;
      records.set(key, {
        resource,
        location,
        success: document.successfulJobsHistoryLimit as number,
        failure: document.failedJobsHistoryLimit as number,
      });
    }
    return records;
  };

  const oldRecords = resolve('before', before, input.beforeDocuments);
  const newRecords = resolve('after', after, input.afterDocuments);
  const changes: {
    readonly code: 'history-retention-reduced-to-zero' | 'history-retention-reduced';
    readonly resource: {
      readonly apiVersion: 'batch/v1';
      readonly kind: 'CronJob';
      readonly namespace?: string;
      readonly name: string;
    };
    readonly field: 'successfulJobsHistoryLimit' | 'failedJobsHistoryLimit';
    readonly before: number;
    readonly after: number;
    readonly beforeLocation: Location;
    readonly afterLocation: Location;
    readonly evidenceLevel: 'static_tool';
  }[] = [];
  for (const [key, oldRecord] of oldRecords) {
    const newRecord = newRecords.get(key);
    if (!newRecord) continue;
    for (const [field, oldValue, newValue] of [
      ['successfulJobsHistoryLimit', oldRecord.success, newRecord.success],
      ['failedJobsHistoryLimit', oldRecord.failure, newRecord.failure],
    ] as const) {
      if (newValue >= oldValue) continue;
      changes.push({
        code:
          newValue === 0 && oldValue > 0
            ? 'history-retention-reduced-to-zero'
            : 'history-retention-reduced',
        resource: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: oldRecord.resource.name,
          ...(oldRecord.resource.namespace === undefined
            ? {}
            : { namespace: oldRecord.resource.namespace }),
        },
        field,
        before: oldValue,
        after: newValue,
        beforeLocation: oldRecord.location,
        afterLocation: newRecord.location,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    status: 'complete' as const,
    changes,
    unresolved,
    evidenceCeiling: 'static_tool' as const,
  };
}
