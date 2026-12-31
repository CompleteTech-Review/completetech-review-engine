/** Offline review of caller-declared structured log field moves and producer emissions. */
import {
  validateStructuredLogContract,
  type NormalizedLogEvent,
  type StructuredLogDiagnostic,
} from './structured-log-contract.js';
import type { StructuredLogContractInventory } from './structured-log-schema-delta.js';

export const STRUCTURED_LOG_FIELD_RENAMES_VERSION = '1.0.0';

export interface StructuredLogFieldRenameSite {
  readonly id: string;
  readonly event: string;
  readonly location: { readonly path: string; readonly line: number };
  readonly fields: NormalizedLogEvent['fields'];
}
export interface StructuredLogFieldRenamesInput {
  readonly before: StructuredLogContractInventory;
  readonly after: StructuredLogContractInventory;
  readonly beforeSites: readonly StructuredLogFieldRenameSite[];
  readonly afterSites: readonly StructuredLogFieldRenameSite[];
  readonly mappings: readonly {
    readonly event: string;
    readonly from: string;
    readonly to: string;
  }[];
}
export type StructuredLogFieldRenameDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly event: string;
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly code: 'missing-evidence' | 'stale-producer' | 'dual-emission';
      readonly event: string;
      readonly from: string;
      readonly to: string;
      readonly siteId?: string;
      readonly location?: { readonly path: string; readonly line: number };
    }
  | {
      readonly code: 'replacement-invalid';
      readonly event: string;
      readonly from: string;
      readonly to: string;
      readonly siteId: string;
      readonly location: { readonly path: string; readonly line: number };
      readonly validation: StructuredLogDiagnostic['code'];
    };
export interface StructuredLogFieldRenamesResult {
  readonly version: typeof STRUCTURED_LOG_FIELD_RENAMES_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly StructuredLogFieldRenameDiagnostic[];
}

const MAX_SITES = 1_000;
const MAX_FIELDS = 10_000;
const MAX_MAPPINGS = 1_000;
const MAX_DIAGNOSTICS = 20_000;
const ID = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
function fail(): never {
  throw new Error('invalid input');
}
function plain(x: unknown): x is Record<string, unknown> {
  if (x === null || typeof x !== 'object' || Array.isArray(x)) return false;
  const p = Object.getPrototypeOf(x);
  return p === Object.prototype || p === null;
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function siteKey(site: StructuredLogFieldRenameSite): string {
  return `${site.event}\0${site.id}`;
}
function validateSites(value: unknown): readonly StructuredLogFieldRenameSite[] {
  if (!Array.isArray(value) || value.length > MAX_SITES) fail();
  const ids = new Set<string>();
  let count = 0;
  for (const site of value) {
    if (
      !plain(site) ||
      typeof site.id !== 'string' ||
      !ID.test(site.id) ||
      typeof site.event !== 'string' ||
      !ID.test(site.event) ||
      !plain(site.location) ||
      typeof site.location.path !== 'string' ||
      site.location.path.length > 512 ||
      !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(site.location.path) ||
      !Number.isSafeInteger(site.location.line) ||
      (site.location.line as number) < 1 ||
      !Array.isArray(site.fields)
    )
      fail();
    const key = siteKey(site as unknown as StructuredLogFieldRenameSite);
    if (ids.has(key)) fail();
    ids.add(key);
    count += site.fields.length;
    if (count > MAX_FIELDS) fail();
    const names = new Set<string>();
    for (const f of site.fields) {
      if (
        !plain(f) ||
        typeof f.name !== 'string' ||
        !ID.test(f.name) ||
        names.has(f.name) ||
        !plain(f.value) ||
        !['known', 'unknown'].includes(String(f.value.kind))
      )
        fail();
      names.add(f.name);
      if (f.value.kind === 'known') {
        const v = f.value.value;
        if (
          v !== null &&
          !(typeof v === 'string' && v.length <= 100_000) &&
          !(typeof v === 'number' && Number.isFinite(v)) &&
          typeof v !== 'boolean'
        )
          fail();
      }
    }
  }
  return value as readonly StructuredLogFieldRenameSite[];
}
/** Checks only explicit field mappings and normalized producer inventories; never infers a rename. */
export function compareStructuredLogFieldRenames(
  input: StructuredLogFieldRenamesInput,
): StructuredLogFieldRenamesResult {
  if (
    !plain(input) ||
    !plain(input.before) ||
    !plain(input.after) ||
    typeof input.before.complete !== 'boolean' ||
    typeof input.after.complete !== 'boolean' ||
    !Array.isArray(input.mappings) ||
    input.mappings.length > MAX_MAPPINGS
  )
    fail();
  // Reuse the established contract validator to validate contracts before producer comparisons.
  const empty = [] as const;
  const beforeCheck = validateStructuredLogContract(input.before.contract, empty);
  const afterCheck = validateStructuredLogContract(input.after.contract, empty);
  const before = validateSites(input.beforeSites);
  const after = validateSites(input.afterSites);
  const mappings = new Set<string>();
  for (const m of input.mappings) {
    if (
      !plain(m) ||
      typeof m.event !== 'string' ||
      !ID.test(m.event) ||
      typeof m.from !== 'string' ||
      !ID.test(m.from) ||
      typeof m.to !== 'string' ||
      !ID.test(m.to) ||
      m.from === m.to
    )
      fail();
    const key = `${m.event}\0${m.from}`;
    if (mappings.has(key)) fail();
    mappings.add(key);
  }
  const afterEvents = new Map(input.after.contract.events.map((event) => [event.name, event]));
  for (const mapping of input.mappings) {
    const event = afterEvents.get(mapping.event);
    if (!event || !event.fields.some((field) => field.name === mapping.to)) fail();
  }
  if (!input.before.complete || !input.after.complete)
    return {
      version: STRUCTURED_LOG_FIELD_RENAMES_VERSION,
      beforeVersion: beforeCheck.contractVersion,
      afterVersion: afterCheck.contractVersion,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [...mappings]
        .map((key) => {
          const [event, from] = key.split('\0') as [string, string];
          const m = input.mappings.find((x) => x.event === event && x.from === from)!;
          return { code: 'inconclusive' as const, event, from, to: m.to };
        })
        .sort((a, b) => cmp(a.event, b.event) || cmp(a.from, b.from) || cmp(a.to, b.to)),
    };
  const diagnostics: StructuredLogFieldRenameDiagnostic[] = [];
  const push = (d: StructuredLogFieldRenameDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) fail();
    diagnostics.push(d);
  };
  for (const mapping of input.mappings) {
    const replacement = afterEvents.get(mapping.event)!.fields.find((f) => f.name === mapping.to)!;
    const oldSites = before.filter(
      (s) => s.event === mapping.event && s.fields.some((f) => f.name === mapping.from),
    );
    if (oldSites.length === 0) {
      push({ code: 'missing-evidence', event: mapping.event, from: mapping.from, to: mapping.to });
      continue;
    }
    const afterById = new Map(
      after.filter((site) => site.event === mapping.event).map((site) => [siteKey(site), site]),
    );
    for (const priorSite of oldSites) {
      const site = afterById.get(siteKey(priorSite));
      if (!site) {
        push({
          code: 'missing-evidence',
          event: mapping.event,
          from: mapping.from,
          to: mapping.to,
          siteId: priorSite.id,
          location: { ...priorSite.location },
        });
        continue;
      }
      const names = new Set(site.fields.map((f) => f.name));
      if (!names.has(mapping.from) && !names.has(mapping.to)) {
        push({
          code: 'missing-evidence',
          event: mapping.event,
          from: mapping.from,
          to: mapping.to,
          siteId: site.id,
          location: { ...site.location },
        });
        continue;
      }
      if (!names.has(mapping.to)) {
        if (replacement?.required)
          push({
            code: 'stale-producer',
            event: mapping.event,
            from: mapping.from,
            to: mapping.to,
            siteId: site.id,
            location: { ...site.location },
          });
        continue;
      }
      if (names.has(mapping.from))
        push({
          code: 'dual-emission',
          event: mapping.event,
          from: mapping.from,
          to: mapping.to,
          siteId: site.id,
          location: { ...site.location },
        });
      const event: NormalizedLogEvent = {
        type: site.event,
        location: { ...site.location },
        fields: site.fields,
      };
      const checked = validateStructuredLogContract(input.after.contract, [event]);
      const failures = checked.diagnostics.filter(
        (d) =>
          d.event === mapping.event &&
          (d.code === 'unknown-event' ||
            (d.field === mapping.to &&
              (d.code === 'missing-field' ||
                d.code === 'extra-field' ||
                d.code === 'type-mismatch' ||
                d.code === 'unknown-value'))),
      );
      for (const validation of failures)
        push({
          code: 'replacement-invalid',
          event: mapping.event,
          from: mapping.from,
          to: mapping.to,
          siteId: site.id,
          location: { ...site.location },
          validation: validation.code,
        });
    }
  }
  diagnostics.sort((a, b) => {
    const aSite = 'siteId' in a ? (a.siteId ?? '') : '';
    const bSite = 'siteId' in b ? (b.siteId ?? '') : '';
    const aPath = 'location' in a ? (a.location?.path ?? '') : '';
    const bPath = 'location' in b ? (b.location?.path ?? '') : '';
    const aLine = 'location' in a ? (a.location?.line ?? 0) : 0;
    const bLine = 'location' in b ? (b.location?.line ?? 0) : 0;
    return (
      cmp(a.event, b.event) ||
      cmp(a.from, b.from) ||
      cmp(a.to, b.to) ||
      cmp(aSite, bSite) ||
      cmp(aPath, bPath) ||
      aLine - bLine ||
      cmp(a.code, b.code)
    );
  });
  return {
    version: STRUCTURED_LOG_FIELD_RENAMES_VERSION,
    beforeVersion: beforeCheck.contractVersion,
    afterVersion: afterCheck.contractVersion,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
