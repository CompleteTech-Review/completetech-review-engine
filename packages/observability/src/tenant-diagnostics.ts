export type DiagnosticKind =
  'webhook_delivery' | 'webhook_redelivery' | 'review_failure' | 'secret_access';

export type DiagnosticLink =
  | { readonly type: 'delivery'; readonly appId: string; readonly deliveryId: string }
  | { readonly type: 'run'; readonly runId: string }
  | { readonly type: 'unavailable' };

export interface TenantDiagnostic {
  readonly kind: DiagnosticKind;
  readonly occurredAt: string;
  readonly link: DiagnosticLink;
}

export interface TenantDiagnosticFilter {
  readonly tenantId: string;
  readonly start: string;
  readonly end: string;
}

// Identifiers are trusted, already-attributed opaque references, never arbitrary text.
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function timestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))
    return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function kind(value: unknown): value is DiagnosticKind {
  return (
    value === 'webhook_delivery' ||
    value === 'webhook_redelivery' ||
    value === 'review_failure' ||
    value === 'secret_access'
  );
}

/** Projects already-attributed summaries. The caller must authorize and supply trusted inputs. */
export function projectTenantDiagnostics(
  events: readonly Readonly<Record<string, unknown>>[],
  filter: TenantDiagnosticFilter,
): TenantDiagnostic[] {
  if (
    !identifier(filter.tenantId) ||
    !timestamp(filter.start) ||
    !timestamp(filter.end) ||
    filter.start >= filter.end
  ) {
    throw new Error('Invalid diagnostic filter');
  }
  const result: TenantDiagnostic[] = [];
  for (const event of events) {
    if (
      event['tenantId'] !== filter.tenantId ||
      !kind(event['kind']) ||
      !timestamp(event['occurredAt']) ||
      event['occurredAt'] < filter.start ||
      event['occurredAt'] >= filter.end
    )
      continue;
    const eventKind = event['kind'];
    let link: DiagnosticLink = { type: 'unavailable' };
    if (
      (eventKind === 'webhook_delivery' || eventKind === 'webhook_redelivery') &&
      identifier(event['appId']) &&
      identifier(event['deliveryId'])
    ) {
      link = { type: 'delivery', appId: event['appId'], deliveryId: event['deliveryId'] };
    } else if (
      (eventKind === 'review_failure' || eventKind === 'secret_access') &&
      identifier(event['runId'])
    ) {
      link = { type: 'run', runId: event['runId'] };
    }
    result.push({ kind: eventKind, occurredAt: event['occurredAt'], link });
  }
  return result;
}
