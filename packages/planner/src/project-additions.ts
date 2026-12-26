/** Offline proposal for one caller-approved Project and a complete bounded observation. */
export const FIELD_NAMES = [
  'Level',
  'Component',
  'Priority',
  'Readiness',
  'Readiness Note',
  'Size',
  'Release',
  'Specialists',
] as const;
export const VIEW_NAMES = [
  'Hierarchy',
  'Release Plan',
  'Status Board',
  'Ready Queue',
  'Blocked and Needs Input',
  'By Component',
] as const;
type FieldName = (typeof FIELD_NAMES)[number];
export type FieldType = 'text' | 'single_select' | 'multi_select';
export type ExpectedField = Readonly<{
  name: FieldName;
  type: FieldType;
  options: readonly string[];
}>;
type ObservedField = Readonly<{
  name: string;
  type: string;
  id: string;
  options: readonly Readonly<{ name: string; id: string }>[];
}>;
export type ProjectInventory = Readonly<{
  projectId: string;
  complete: true;
  fields: readonly ObservedField[];
  views: readonly Readonly<{ name: string; id: string; settings?: unknown }>[];
}>;
type Input = Readonly<{
  projectId: string;
  fields: readonly ExpectedField[];
  milestone: string;
  release: string;
  specialists: readonly string[];
}>;
type Operation =
  | { kind: 'create_field'; field: ExpectedField }
  | { kind: 'create_option'; fieldId: string; name: string }
  | { kind: 'create_view'; name: string };
type FieldResolution =
  | { status: 'missing' }
  | { status: 'conflict'; id: string; expectedType: FieldType; actualType: string }
  | { status: 'existing'; id: string; options: Record<string, string> };
type Specialists =
  | { status: 'resolved'; optionIds: string[] }
  | { status: 'resolved'; text: string }
  | { status: 'unresolved'; missing: string[] };

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}
function list(value: unknown, max: number): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > max || Array.from(value).some((v) => v === undefined))
    throw new Error('invalid or oversized list');
}
function uniqueNames(values: readonly string[]): void {
  if (values.some((v) => !valid(v)) || new Set(values).size !== values.length)
    throw new Error('invalid or duplicate name');
}

/** Approval, freshness, completeness and Project identity are caller assertions, not authorization. */
export function planProjectAdditions(
  input: Input,
  inventory: ProjectInventory,
): {
  operations: Operation[];
  fields: Record<FieldName, FieldResolution>;
  specialists: Specialists;
  views: Partial<Record<(typeof VIEW_NAMES)[number], string>>;
} {
  if (
    !input ||
    !inventory ||
    !valid(input.projectId) ||
    inventory.projectId !== input.projectId ||
    inventory.complete !== true
  )
    throw new Error('invalid Project inventory binding');
  list(input.fields, 8);
  list(input.specialists, 100);
  list(inventory.fields, 500);
  list(inventory.views, 500);
  if (!valid(input.milestone) || input.release !== input.milestone)
    throw new Error('release must match milestone');
  uniqueNames(input.specialists);
  const expected = new Map<FieldName, ExpectedField>();
  for (const field of input.fields) {
    if (
      !field ||
      !FIELD_NAMES.includes(field.name) ||
      !['text', 'single_select', 'multi_select'].includes(field.type) ||
      expected.has(field.name)
    )
      throw new Error('invalid expected field');
    list(field.options, 500);
    uniqueNames(field.options);
    if (field.type === 'text' && field.options.length)
      throw new Error('text fields cannot have options');
    expected.set(field.name, field);
  }
  if (expected.size !== FIELD_NAMES.length) throw new Error('all expected fields are required');
  const release = expected.get('Release')!;
  if (release.type !== 'text' && !release.options.includes(input.release))
    throw new Error('release option is not expected');
  const ids = new Set<string>([inventory.projectId]);
  const addId = (id: string) => {
    if (!valid(id) || ids.has(id)) throw new Error('invalid or duplicate inventory ID');
    ids.add(id);
  };
  const observed = new Map<string, ObservedField>();
  for (const field of inventory.fields) {
    if (!field || !valid(field.name) || !valid(field.type) || observed.has(field.name))
      throw new Error('invalid or duplicate inventory field');
    addId(field.id);
    list(field.options, 500);
    const optionNames: string[] = [];
    for (const option of field.options) {
      if (!option || !valid(option.name)) throw new Error('invalid option');
      addId(option.id);
      optionNames.push(option.name);
    }
    uniqueNames(optionNames);
    observed.set(field.name, field);
  }
  const views = new Map<string, string>();
  for (const view of inventory.views) {
    if (!view || !valid(view.name) || views.has(view.name))
      throw new Error('invalid or duplicate inventory view');
    addId(view.id);
    views.set(view.name, view.id);
  }
  const operations: Operation[] = [];
  const resolutions = new Map<FieldName, FieldResolution>();
  for (const name of FIELD_NAMES) {
    const field = expected.get(name)!;
    const found = observed.get(name);
    if (!found) {
      operations.push({ kind: 'create_field', field: { ...field, options: [...field.options] } });
      resolutions.set(name, { status: 'missing' });
      continue;
    }
    if (found.type !== field.type) {
      resolutions.set(name, {
        status: 'conflict',
        id: found.id,
        expectedType: field.type,
        actualType: found.type,
      });
      continue;
    }
    const options = new Map(found.options.map((option) => [option.name, option.id]));
    resolutions.set(name, {
      status: 'existing',
      id: found.id,
      options: Object.fromEntries(options),
    });
    for (const option of field.options)
      if (!options.has(option))
        operations.push({ kind: 'create_option', fieldId: found.id, name: option });
  }
  for (const name of VIEW_NAMES)
    if (!views.has(name)) operations.push({ kind: 'create_view', name });
  const specialistField = expected.get('Specialists')!;
  const resolution = resolutions.get('Specialists')!;
  let specialists: Specialists;
  if (resolution.status !== 'existing')
    specialists = { status: 'unresolved', missing: [...input.specialists] };
  else if (specialistField.type === 'text')
    specialists = { status: 'resolved', text: JSON.stringify(input.specialists) };
  else {
    const options = new Map(
      observed.get('Specialists')!.options.map((option) => [option.name, option.id]),
    );
    const missing = input.specialists.filter((name) => !options.has(name));
    specialists =
      missing.length || (specialistField.type === 'single_select' && input.specialists.length > 1)
        ? { status: 'unresolved', missing }
        : { status: 'resolved', optionIds: input.specialists.map((name) => options.get(name)!) };
  }
  return {
    operations,
    fields: Object.fromEntries(resolutions) as Record<FieldName, FieldResolution>,
    specialists,
    views: Object.fromEntries(
      VIEW_NAMES.filter((name) => views.has(name)).map((name) => [name, views.get(name)!]),
    ),
  };
}
