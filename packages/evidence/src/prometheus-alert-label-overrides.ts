/** Offline comparison of effective Prometheus alert labels and their declarations. */
export const PROMETHEUS_ALERT_LABEL_OVERRIDES_VERSION = '1.0.0';

export interface PrometheusAlertLabelOverrideDeclaration {
  readonly name: string;
  readonly value: string;
  readonly dynamic: boolean;
  readonly location: { readonly line: number; readonly column: number };
}

export interface PrometheusAlertLabelOverrideGroup {
  readonly file: string;
  readonly group: string;
  readonly complete: boolean;
  readonly labels: readonly PrometheusAlertLabelOverrideDeclaration[];
}

export interface PrometheusAlertLabelOverrideRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly complete: boolean;
  readonly labels: readonly PrometheusAlertLabelOverrideDeclaration[];
}

export interface PrometheusAlertLabelOverrideInventory {
  readonly complete: boolean;
  readonly groups: readonly PrometheusAlertLabelOverrideGroup[];
  readonly alerts: readonly PrometheusAlertLabelOverrideRule[];
}

export interface PrometheusAlertLabelOverridesInput {
  readonly before: PrometheusAlertLabelOverrideInventory;
  readonly after: PrometheusAlertLabelOverrideInventory;
  readonly routingKeys: readonly string[];
}

export interface PrometheusAlertLabelOverrideSource {
  readonly level: 'group' | 'alert';
  readonly file: string;
  readonly group: string;
  readonly alert?: string;
  readonly location: { readonly line: number; readonly column: number };
}

export type PrometheusAlertLabelOverrideChange = {
  readonly code: 'routing-change' | 'shadowed-group-change';
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly label: string;
  readonly beforeWinner?: PrometheusAlertLabelOverrideSource;
  readonly afterWinner?: PrometheusAlertLabelOverrideSource;
  readonly groupBefore?: PrometheusAlertLabelOverrideSource;
  readonly groupAfter?: PrometheusAlertLabelOverrideSource;
};

const MAX_RULES = 2_000;
const MAX_LABELS = 20_000;
const MAX_KEYS = 100;
const MAX_CHANGES = 10_000;
const MAX_TEXT = 1_024;
const KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;

function order(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validLocation(value: unknown): value is { line: number; column: number } {
  if (!value || typeof value !== 'object') return false;
  const location = value as { line?: unknown; column?: unknown };
  return (
    Number.isSafeInteger(location.line) &&
    (location.line as number) > 0 &&
    Number.isSafeInteger(location.column) &&
    (location.column as number) > 0
  );
}

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function validateLabels(
  value: unknown,
  count: { value: number },
): Map<string, PrometheusAlertLabelOverrideDeclaration> {
  if (!Array.isArray(value)) throw new Error('invalid labels');
  const result = new Map<string, PrometheusAlertLabelOverrideDeclaration>();
  for (const label of value) {
    if (++count.value > MAX_LABELS) throw new Error('invalid or oversized input');
    if (
      !label ||
      typeof label !== 'object' ||
      typeof label.name !== 'string' ||
      !KEY.test(label.name) ||
      typeof label.value !== 'string' ||
      label.value.length > MAX_TEXT ||
      hasControlCharacters(label.value) ||
      typeof label.dynamic !== 'boolean' ||
      !validLocation(label.location)
    )
      throw new Error('invalid label declaration');
    if (result.has(label.name)) throw new Error('duplicate label declaration');
    result.set(label.name, label as PrometheusAlertLabelOverrideDeclaration);
  }
  return result;
}

function validateInventory(inventory: PrometheusAlertLabelOverrideInventory) {
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.groups) ||
    !Array.isArray(inventory.alerts)
  )
    throw new Error('invalid inventory');
  if (inventory.groups.length > MAX_RULES || inventory.alerts.length > MAX_RULES) {
    throw new Error('invalid or oversized input');
  }
  const count = { value: 0 };
  const groups = new Map<
    string,
    {
      declaration: PrometheusAlertLabelOverrideGroup;
      labels: Map<string, PrometheusAlertLabelOverrideDeclaration>;
    }
  >();
  const alerts = new Map<
    string,
    {
      declaration: PrometheusAlertLabelOverrideRule;
      labels: Map<string, PrometheusAlertLabelOverrideDeclaration>;
    }
  >();
  const fileGroup = (file: string, group: string) => JSON.stringify([file, group]);
  const alertId = (file: string, group: string, alert: string) =>
    JSON.stringify([file, group, alert]);
  for (const declaration of inventory.groups) {
    if (
      !declaration ||
      typeof declaration !== 'object' ||
      typeof declaration.file !== 'string' ||
      !FILE.test(declaration.file) ||
      declaration.file.includes('..') ||
      typeof declaration.group !== 'string' ||
      !declaration.group ||
      declaration.group.length > MAX_TEXT ||
      typeof declaration.complete !== 'boolean'
    )
      throw new Error('invalid group declaration');
    const id = fileGroup(declaration.file, declaration.group);
    if (groups.has(id)) throw new Error('duplicate group declaration');
    groups.set(id, { declaration, labels: validateLabels(declaration.labels, count) });
  }
  for (const declaration of inventory.alerts) {
    if (
      !declaration ||
      typeof declaration !== 'object' ||
      typeof declaration.file !== 'string' ||
      !FILE.test(declaration.file) ||
      declaration.file.includes('..') ||
      typeof declaration.group !== 'string' ||
      !declaration.group ||
      declaration.group.length > MAX_TEXT ||
      typeof declaration.alert !== 'string' ||
      !declaration.alert ||
      declaration.alert.length > MAX_TEXT ||
      typeof declaration.complete !== 'boolean'
    )
      throw new Error('invalid alert declaration');
    const id = alertId(declaration.file, declaration.group, declaration.alert);
    if (alerts.has(id)) throw new Error('duplicate alert declaration');
    alerts.set(id, { declaration, labels: validateLabels(declaration.labels, count) });
  }
  return { groups, alerts, fileGroup, alertId };
}

/** Compares retained alerts without returning label contents or modeling Alertmanager. */
export function comparePrometheusAlertLabelOverrides(input: PrometheusAlertLabelOverridesInput): {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_LABEL_OVERRIDES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly changes: readonly PrometheusAlertLabelOverrideChange[];
  readonly truncated: boolean;
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.routingKeys) ||
    input.routingKeys.length > MAX_KEYS
  )
    throw new Error('invalid input');
  const keys = new Set<string>();
  for (const key of input.routingKeys) {
    if (typeof key !== 'string' || !KEY.test(key) || keys.has(key))
      throw new Error('invalid routing keys');
    keys.add(key);
  }
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: PROMETHEUS_ALERT_LABEL_OVERRIDES_VERSION,
      status: 'inconclusive',
      changes: [],
      truncated: false,
    };
  }
  const changes: PrometheusAlertLabelOverrideChange[] = [];
  let truncated = false;
  let inconclusive = false;
  const ids = [...new Set([...before.alerts.keys(), ...after.alerts.keys()])].sort(order);
  for (const id of ids) {
    const oldAlert = before.alerts.get(id);
    const newAlert = after.alerts.get(id);
    if (!oldAlert || !newAlert) continue;
    if (!oldAlert.declaration.complete || !newAlert.declaration.complete) {
      inconclusive = true;
      continue;
    }
    const oldGroup = before.groups.get(
      before.fileGroup(oldAlert.declaration.file, oldAlert.declaration.group),
    );
    const newGroup = after.groups.get(
      after.fileGroup(newAlert.declaration.file, newAlert.declaration.group),
    );
    if (
      !oldGroup ||
      !newGroup ||
      !oldGroup.declaration.complete ||
      !newGroup.declaration.complete
    ) {
      inconclusive = true;
      continue;
    }
    for (const key of [...keys].sort(order)) {
      const oldGroupLabel = oldGroup.labels.get(key);
      const newGroupLabel = newGroup.labels.get(key);
      const oldAlertLabel = oldAlert.labels.get(key);
      const newAlertLabel = newAlert.labels.get(key);
      const oldWinner = oldAlertLabel ?? oldGroupLabel;
      const newWinner = newAlertLabel ?? newGroupLabel;
      if (oldWinner?.dynamic || newWinner?.dynamic) {
        inconclusive = true;
        continue;
      }
      const oldSource = oldWinner && {
        level: oldAlertLabel ? ('alert' as const) : ('group' as const),
        file: oldAlert.declaration.file,
        group: oldAlert.declaration.group,
        ...(oldAlertLabel ? { alert: oldAlert.declaration.alert } : {}),
        location: oldWinner.location,
      };
      const newSource = newWinner && {
        level: newAlertLabel ? ('alert' as const) : ('group' as const),
        file: newAlert.declaration.file,
        group: newAlert.declaration.group,
        ...(newAlertLabel ? { alert: newAlert.declaration.alert } : {}),
        location: newWinner.location,
      };
      const groupChanged =
        oldGroupLabel?.value !== newGroupLabel?.value ||
        oldGroupLabel?.dynamic !== newGroupLabel?.dynamic;
      if (groupChanged && oldWinner?.value === newWinner?.value && !!oldWinner === !!newWinner) {
        if (changes.length < MAX_CHANGES)
          changes.push({
            code: 'shadowed-group-change',
            file: oldAlert.declaration.file,
            group: oldAlert.declaration.group,
            alert: oldAlert.declaration.alert,
            label: key,
            ...(oldSource ? { beforeWinner: oldSource } : {}),
            ...(newSource ? { afterWinner: newSource } : {}),
            ...(oldGroupLabel
              ? {
                  groupBefore: {
                    level: 'group',
                    file: oldAlert.declaration.file,
                    group: oldAlert.declaration.group,
                    location: oldGroupLabel.location,
                  },
                }
              : {}),
            ...(newGroupLabel
              ? {
                  groupAfter: {
                    level: 'group',
                    file: newAlert.declaration.file,
                    group: newAlert.declaration.group,
                    location: newGroupLabel.location,
                  },
                }
              : {}),
          });
        else truncated = true;
      } else if (oldWinner?.value !== newWinner?.value || !!oldWinner !== !!newWinner) {
        if (changes.length < MAX_CHANGES)
          changes.push({
            code: 'routing-change',
            file: oldAlert.declaration.file,
            group: oldAlert.declaration.group,
            alert: oldAlert.declaration.alert,
            label: key,
            ...(oldSource ? { beforeWinner: oldSource } : {}),
            ...(newSource ? { afterWinner: newSource } : {}),
          });
        else truncated = true;
      }
    }
  }
  changes.sort((a, b) =>
    order(
      JSON.stringify([a.file, a.group, a.alert, a.label, a.code]),
      JSON.stringify([b.file, b.group, b.alert, b.label, b.code]),
    ),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_LABEL_OVERRIDES_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    changes,
    truncated,
  };
}
