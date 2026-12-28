/** A trusted server caller establishes this context; it is not an authentication API. */
export interface BillingUsageContext {
  readonly verified: true;
  readonly billingAdmin: true;
  readonly tenantId: string;
}

/** One uniquely identified settled contribution, with non-negative integer review units. */
export interface BillingUsageEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly repository: string;
  readonly preset: string;
  readonly units: string;
  readonly settledAt: string;
}
export type BillingUsageReader = (
  tenantId: string,
  query: { readonly limit: number; readonly cursor?: string },
) => Promise<{ readonly events: readonly BillingUsageEvent[]; readonly nextCursor: string | null }>;
export type BillingUsageCsvResult =
  { readonly status: 'complete'; readonly csv: Uint8Array } | { readonly status: 'unavailable' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_SCAN = 10_000;
const timestamp = (value: unknown): number => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))
    return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
};
const label = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !/[\uD800-\uDFFF]/u.test(value) &&
  !value.includes('\0');
const csvField = (value: string): string => {
  const safe =
    value.startsWith("'") || /^\s*[=+@-]/u.test(value) || value.charCodeAt(0) < 32
      ? `'${value}`
      : value;
  return `"${safe.replaceAll('"', '""')}"`;
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The injected reader must supply a complete, stable snapshot of settled contributions. */
export async function exportBillingUsageCsv(
  context: BillingUsageContext,
  range: { readonly from: string; readonly to: string },
  read: BillingUsageReader,
  limits: { readonly scanLimit?: number } = {},
): Promise<BillingUsageCsvResult> {
  const tenantId = context?.tenantId;
  if (
    context?.verified !== true ||
    context.billingAdmin !== true ||
    typeof tenantId !== 'string' ||
    !UUID.test(tenantId)
  )
    throw new Error('Billing usage export unauthorized');
  const from = timestamp(range?.from);
  const to = timestamp(range?.to);
  const scanLimit = limits.scanLimit ?? MAX_SCAN;
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from >= to ||
    !Number.isSafeInteger(scanLimit) ||
    scanLimit < 1 ||
    scanLimit > MAX_SCAN
  )
    throw new Error('Invalid billing usage export');

  const groups = new Map<string, Map<string, bigint>>();
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let scanned = 0;
  try {
    for (;;) {
      const limit = Math.min(200, scanLimit - scanned);
      const page = await read(tenantId, { limit, ...(cursor === undefined ? {} : { cursor }) });
      if (
        !page ||
        !Array.isArray(page.events) ||
        page.events.length > limit ||
        (page.nextCursor !== null &&
          (typeof page.nextCursor !== 'string' ||
            page.nextCursor.length === 0 ||
            page.nextCursor.length > 512 ||
            cursors.has(page.nextCursor) ||
            page.events.length === 0))
      )
        throw new Error();
      for (const event of page.events) {
        if (
          !event ||
          event.tenantId !== tenantId ||
          !label(event.id) ||
          ids.has(event.id) ||
          !label(event.repository) ||
          !label(event.preset) ||
          typeof event.units !== 'string' ||
          !/^(0|[1-9]\d{0,39})$/.test(event.units)
        )
          throw new Error();
        const at = timestamp(event.settledAt);
        if (!Number.isFinite(at)) throw new Error();
        ids.add(event.id);
        scanned++;
        if (at >= from && at < to) {
          let presets = groups.get(event.repository);
          if (!presets) {
            presets = new Map();
            groups.set(event.repository, presets);
          }
          presets.set(event.preset, (presets.get(event.preset) ?? 0n) + BigInt(event.units));
        }
      }
      if (page.nextCursor === null) break;
      if (scanned === scanLimit) throw new Error();
      cursor = page.nextCursor;
      cursors.add(cursor);
    }
    let csv = 'repository,preset,settled_units\r\n';
    for (const repository of [...groups.keys()].sort(compare)) {
      const presets = groups.get(repository)!;
      for (const preset of [...presets.keys()].sort(compare))
        csv += `${csvField(repository)},${csvField(preset)},${presets.get(preset)!.toString()}\r\n`;
    }
    return { status: 'complete', csv: new TextEncoder().encode(csv) };
  } catch {
    return { status: 'unavailable' };
  }
}
