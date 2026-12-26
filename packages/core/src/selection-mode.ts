import { types } from 'node:util';
import { z } from 'zod';

export const SELECTION_MODES = [
  'locked',
  'preset_choice',
  'model_choice',
  'agent_customization',
  'workflow_builder',
  'advanced',
] as const;
export type SelectionMode = (typeof SELECTION_MODES)[number];

const actionSchema = z.enum([
  'choose_preset',
  'choose_model',
  'customize_agent',
  'build_workflow',
  'advanced_configuration',
]);
const inputSchema = z
  .object({
    mode: z.enum(SELECTION_MODES),
    action: actionSchema,
    grants: z.partialRecord(z.enum(SELECTION_MODES), z.array(actionSchema)),
  })
  .strict();

// Keep ordinary property reads during schema validation off the caller's grants.
function snapshotGrants(grants: unknown): Record<string, string[]> | undefined {
  if (
    typeof grants !== 'object' ||
    grants === null ||
    types.isProxy(grants) ||
    Array.isArray(grants)
  )
    return undefined;

  const entries: [string, string[]][] = [];
  for (const key of Reflect.ownKeys(grants)) {
    if (typeof key !== 'string' || !(SELECTION_MODES as readonly string[]).includes(key)) {
      return undefined;
    }
    const entry = Object.getOwnPropertyDescriptor(grants, key);
    if (!entry?.enumerable || !Object.hasOwn(entry, 'value')) return undefined;
    const actions: unknown = entry.value;
    if (types.isProxy(actions) || !Array.isArray(actions)) return undefined;

    const copy: string[] = [];
    for (let index = 0; index < actions.length; index++) {
      const item = Object.getOwnPropertyDescriptor(actions, index);
      if (!item || !Object.hasOwn(item, 'value') || typeof item.value !== 'string') {
        return undefined;
      }
      copy.push(item.value);
    }
    entries.push([key, copy]);
  }
  return Object.fromEntries(entries);
}

/** A local decision only. The caller must supply trusted, current admin grants and enforce all other authorization and policy checks. */
export function authorizeSelection(input: unknown): boolean {
  try {
    if (typeof input !== 'object' || input === null || types.isProxy(input)) return false;
    const keys = Reflect.ownKeys(input);
    if (keys.length !== 3 || !['mode', 'action', 'grants'].every((key) => keys.includes(key))) {
      return false;
    }
    const descriptors = Object.getOwnPropertyDescriptors(input);
    if (
      !['mode', 'action', 'grants'].every((key) => Object.hasOwn(descriptors[key] ?? {}, 'value'))
    ) {
      return false;
    }
    const parsed = inputSchema.safeParse({
      mode: descriptors.mode!.value,
      action: descriptors.action!.value,
      grants: snapshotGrants(descriptors.grants!.value),
    });
    if (!parsed.success || parsed.data.mode === 'locked') return false;
    return (
      Object.hasOwn(parsed.data.grants, parsed.data.mode) &&
      parsed.data.grants[parsed.data.mode]?.includes(parsed.data.action) === true
    );
  } catch {
    return false;
  }
}
