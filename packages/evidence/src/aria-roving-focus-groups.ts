import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_ROVING_FOCUS_GROUPS_VERSION = '1.0.0';
const LIMIT = 1000;
const ID = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export interface AriaRovingFocusWidget {
  readonly id: string;
  /** Only an explicit roving-tabindex declaration participates in this check. */
  readonly pattern: 'roving-tabindex' | 'aria-activedescendant' | 'other';
}

/** Caller-normalized item membership and effective focus state for one rendered state. */
export interface AriaRovingFocusItem {
  readonly memberships: readonly string[];
  readonly state: string;
  readonly enabled: boolean;
  /** Caller-supplied eligibility for the widget's roving sequence. */
  readonly eligible: boolean;
  /** Whether the item is an enabled sequential tab stop (normally effective tabindex=0). */
  readonly tabStop: boolean;
  readonly membershipComplete: boolean;
  readonly focusabilityComplete: boolean;
  readonly location: AriaLocation;
}

export interface AriaRovingFocusGroupsResult {
  readonly validatorVersion: typeof ARIA_ROVING_FOCUS_GROUPS_VERSION;
  readonly mappingVersion: string;
  readonly status: 'complete' | 'incomplete';
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly incompleteGroups: number;
  readonly evidenceCeiling: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function validLocation(location: AriaLocation | undefined): location is AriaLocation {
  return (
    !!location &&
    typeof location.path === 'string' &&
    location.path.length > 0 &&
    location.path.length <= 512 &&
    !location.path.startsWith('/') &&
    !location.path.includes('\\') &&
    location.path.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
    Number.isSafeInteger(location.line) &&
    location.line > 0 &&
    (location.column === undefined ||
      (Number.isSafeInteger(location.column) && location.column > 0))
  );
}

/** Checks normalized roving-tabindex groups without simulating interaction or inferring eligibility. */
export function evaluateAriaRovingFocusGroups(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  widgets: readonly AriaRovingFocusWidget[],
  items: readonly AriaRovingFocusItem[],
): AriaRovingFocusGroupsResult {
  if (
    !Array.isArray(widgets) ||
    widgets.length > LIMIT ||
    !Array.isArray(items) ||
    items.length > LIMIT
  )
    invalid();
  const widgetIndex = new Map<string, AriaRovingFocusWidget>();
  for (const widget of widgets) {
    if (
      !widget ||
      !identifier(widget.id) ||
      !['roving-tabindex', 'aria-activedescendant', 'other'].includes(widget.pattern) ||
      widgetIndex.has(widget.id)
    )
      invalid();
    widgetIndex.set(widget.id, widget);
  }

  type Member = { item: AriaRovingFocusItem; widgetId: string };
  const groups = new Map<string, Member[]>();
  const locations = new Map<string, string>();
  for (const item of items) {
    if (
      !item ||
      !Array.isArray(item.memberships) ||
      item.memberships.length > LIMIT ||
      typeof item.state !== 'string' ||
      item.state.length < 1 ||
      item.state.length > 128 ||
      typeof item.enabled !== 'boolean' ||
      typeof item.eligible !== 'boolean' ||
      typeof item.tabStop !== 'boolean' ||
      typeof item.membershipComplete !== 'boolean' ||
      typeof item.focusabilityComplete !== 'boolean' ||
      !validLocation(item.location) ||
      item.memberships.some((id: unknown) => !identifier(id))
    )
      invalid();
    const memberships = item.memberships as readonly string[];
    const uniqueMemberships = new Set<string>(memberships);
    const locationKey = JSON.stringify([
      item.location.path,
      item.location.line,
      item.location.column ?? null,
    ]);
    const fingerprint = JSON.stringify([
      item.state,
      [...uniqueMemberships].sort(),
      item.enabled,
      item.eligible,
      item.tabStop,
      item.membershipComplete,
      item.focusabilityComplete,
    ]);
    const prior = locations.get(locationKey);
    if (prior !== undefined && prior !== fingerprint) invalid();
    locations.set(locationKey, fingerprint);
    for (const widgetId of uniqueMemberships) {
      const widget = widgetIndex.get(widgetId);
      if (!widget) invalid();
      if (widget.pattern !== 'roving-tabindex') continue;
      const key = JSON.stringify([widgetId, item.state]);
      const group = groups.get(key) ?? [];
      if (
        !group.some(
          (member) =>
            member.item.location.path === item.location.path &&
            member.item.location.line === item.location.line &&
            member.item.location.column === item.location.column,
        )
      )
        group.push({ item, widgetId });
      groups.set(key, group);
    }
  }

  const findings: { rule: string; location: AriaLocation }[] = [];
  let incompleteGroups = 0;
  for (const group of groups.values()) {
    const complete = group.every(
      ({ item }) => item.membershipComplete && item.focusabilityComplete,
    );
    if (!complete) incompleteGroups++;
    const reachable = group.filter(({ item }) => item.enabled && item.eligible);
    const stops = reachable.filter(({ item }) => item.tabStop);
    if (stops.length > 1) {
      for (const { item } of stops)
        findings.push({ rule: 'multiple-tab-stops', location: item.location });
    } else if (complete && stops.length === 0 && reachable.length > 0) {
      for (const { item } of reachable)
        findings.push({ rule: 'no-reachable-stop', location: item.location });
    }
  }
  findings.sort((a, b) =>
    JSON.stringify([
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.rule,
    ]).localeCompare(
      JSON.stringify([b.location.path, b.location.line, b.location.column ?? 0, b.rule]),
    ),
  );
  const mapped = mapAriaRuleEvidence(provenance, mappings, findings);
  return {
    ...mapped,
    validatorVersion: ARIA_ROVING_FOCUS_GROUPS_VERSION,
    status: incompleteGroups === 0 ? 'complete' : 'incomplete',
    incompleteGroups,
    evidenceCeiling: 'static_tool',
  };
}
