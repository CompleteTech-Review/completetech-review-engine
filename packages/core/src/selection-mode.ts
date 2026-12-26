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

/** A local decision only. The caller must supply trusted, current admin grants and enforce all other authorization and policy checks. */
export function authorizeSelection(input: unknown): boolean {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success || parsed.data.mode === 'locked') return false;
  return parsed.data.grants[parsed.data.mode]?.includes(parsed.data.action) === true;
}
