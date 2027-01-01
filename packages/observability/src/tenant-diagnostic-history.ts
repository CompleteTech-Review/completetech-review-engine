import {
  projectTenantDiagnostics,
  type DiagnosticLink,
  type DiagnosticKind,
  type TenantDiagnosticFilter,
} from './tenant-diagnostics.js';

export type DiagnosticInventoryCoverage = 'complete' | 'partial';

export interface DiagnosticOccurrence {
  readonly kind: DiagnosticKind;
  readonly occurredAt: string;
}

export interface DeliveryDiagnosticHistory {
  readonly appId: string;
  readonly deliveryId: string;
  readonly occurrences: readonly DiagnosticOccurrence[];
}

export interface RunDiagnosticHistory {
  readonly runId: string;
  readonly occurrences: readonly DiagnosticOccurrence[];
}

export interface TenantDiagnosticHistory {
  readonly tenantId: string;
  readonly start: string;
  readonly end: string;
  readonly coverage: DiagnosticInventoryCoverage;
  readonly deliveries: readonly DeliveryDiagnosticHistory[];
  readonly runs: readonly RunDiagnosticHistory[];
  readonly uncorrelated: readonly DiagnosticOccurrence[];
}

/** Groups only explicit references from projected, caller-authorized tenant summaries. */
export function projectTenantDiagnosticHistory(
  events: readonly Readonly<Record<string, unknown>>[],
  filter: TenantDiagnosticFilter,
  coverage: DiagnosticInventoryCoverage,
): TenantDiagnosticHistory {
  if (coverage !== 'complete' && coverage !== 'partial') {
    throw new Error('Invalid diagnostic inventory coverage');
  }

  const projected = projectTenantDiagnostics(events, filter)
    .map((event, index) => ({ event, index }))
    .sort(
      (left, right) =>
        left.event.occurredAt.localeCompare(right.event.occurredAt) || left.index - right.index,
    );

  const deliveries = new Map<
    string,
    DeliveryDiagnosticHistory & { occurrences: DiagnosticOccurrence[] }
  >();
  const runs = new Map<string, RunDiagnosticHistory & { occurrences: DiagnosticOccurrence[] }>();
  const uncorrelated: DiagnosticOccurrence[] = [];
  for (const { event } of projected) {
    const occurrence: DiagnosticOccurrence = { kind: event.kind, occurredAt: event.occurredAt };
    const link: DiagnosticLink = event.link;
    if (link.type === 'delivery') {
      const key = JSON.stringify([link.appId, link.deliveryId]);
      let group = deliveries.get(key);
      if (!group) {
        group = { appId: link.appId, deliveryId: link.deliveryId, occurrences: [] };
        deliveries.set(key, group);
      }
      group.occurrences.push(occurrence);
    } else if (link.type === 'run') {
      let group = runs.get(link.runId);
      if (!group) {
        group = { runId: link.runId, occurrences: [] };
        runs.set(link.runId, group);
      }
      group.occurrences.push(occurrence);
    } else {
      uncorrelated.push(occurrence);
    }
  }

  return {
    tenantId: filter.tenantId,
    start: filter.start,
    end: filter.end,
    coverage,
    deliveries: [...deliveries.values()],
    runs: [...runs.values()],
    uncorrelated,
  };
}
