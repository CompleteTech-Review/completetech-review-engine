import { z } from 'zod';

const alias = z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,63}$/);
const model = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      value === value.trim() &&
      !Array.from(value).some((character) => {
        const code = character.codePointAt(0)!;
        return code <= 31 || (code >= 127 && code <= 159);
      }),
  );
const capability = z.enum(['streaming', 'structuredOutput']);
const requirement = z.strictObject({ alias, capabilities: z.array(capability).max(2) });
const availableModel = z.strictObject({
  alias,
  model,
  capabilities: z.strictObject({ streaming: z.boolean(), structuredOutput: z.boolean() }),
});

export type ModelAliasRequirement = {
  readonly alias: string;
  readonly capabilities: readonly z.infer<typeof capability>[];
};
export type AvailableAliasModel = z.input<typeof availableModel>;

/** Pure validation of an explicit, trusted tenant-bound snapshot; does not authorize activation. */
export function validateModelAliases(
  requirements: readonly ModelAliasRequirement[],
  models: readonly AvailableAliasModel[],
): readonly Readonly<{ alias: string; model: string }>[] {
  const requested = z.array(requirement).max(128).parse(requirements);
  const available = z.array(availableModel).max(128).parse(models);
  const byAlias = new Map<string, (typeof available)[number]>();
  for (const entry of available) {
    if (byAlias.has(entry.alias)) throw new TypeError('Duplicate model alias');
    byAlias.set(entry.alias, entry);
  }
  const seen = new Set<string>();
  const result: Readonly<{ alias: string; model: string }>[] = [];
  for (const entry of requested) {
    if (seen.has(entry.alias) || new Set(entry.capabilities).size !== entry.capabilities.length)
      throw new TypeError('Duplicate alias or capability requirement');
    seen.add(entry.alias);
    const selected = byAlias.get(entry.alias);
    if (!selected) throw new TypeError(`Missing model alias: ${entry.alias}`);
    for (const needed of entry.capabilities) {
      if (!selected.capabilities[needed])
        throw new TypeError(`Model ${selected.model} lacks capability ${needed}`);
    }
    result.push(Object.freeze({ alias: entry.alias, model: selected.model }));
  }
  return Object.freeze(result);
}
