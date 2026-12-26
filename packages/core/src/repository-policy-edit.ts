import { z } from 'zod';
import type { PolicyLayer } from './policy-resolution.js';
import { resolveRepositoryPolicy } from './repository-policy.js';

const editChoice = z.enum(['pull-request', 'server-override']);
const allowedChoices = z
  .array(editChoice)
  .max(2)
  .refine((choices) => new Set(choices).size === choices.length);

/**
 * Prepare an edit using modes supplied by trusted policy. This pure function does
 * not authorize the caller, persist an audit or apply the edit.
 */
export function prepareRepositoryPolicyEdit(
  choice: unknown,
  allowed: unknown,
  configuration: unknown,
  sourceVersion: string,
  inheritedLayers: readonly PolicyLayer[],
) {
  const selected = editChoice.parse(choice);
  if (!allowedChoices.parse(allowed).includes(selected)) {
    throw new Error('Repository policy edit choice is not permitted');
  }
  return {
    choice: selected,
    ...resolveRepositoryPolicy(configuration, sourceVersion, inheritedLayers),
  };
}
