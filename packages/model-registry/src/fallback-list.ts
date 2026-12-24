import type { RegistryModelReference } from '@ctr/db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reference(value: unknown): RegistryModelReference {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError('Invalid model reference');
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2 ||
    !Object.hasOwn(record, 'modelId') ||
    !Object.hasOwn(record, 'modelVersion') ||
    typeof record.modelId !== 'string' ||
    !UUID.test(record.modelId) ||
    typeof record.modelVersion !== 'number' ||
    !Number.isInteger(record.modelVersion) ||
    record.modelVersion < 1 ||
    record.modelVersion > 2_147_483_647
  ) {
    throw new TypeError('Invalid model reference');
  }
  return { modelId: record.modelId, modelVersion: record.modelVersion };
}

const key = (ref: RegistryModelReference): string => `${ref.modelId}:${ref.modelVersion}`;

/** Validates explicit order against a caller-supplied snapshot of existing tenant model versions. */
export function validateFallbackList(
  ordered: readonly RegistryModelReference[],
  existing: readonly RegistryModelReference[],
): readonly Readonly<RegistryModelReference>[] {
  if (!Array.isArray(ordered) || !Array.isArray(existing))
    throw new TypeError('Invalid model list');
  const available = new Set<string>();
  for (const item of existing) available.add(key(reference(item)));
  const seen = new Set<string>();
  const result: Readonly<RegistryModelReference>[] = [];
  for (const item of ordered) {
    const ref = reference(item);
    const identity = key(ref);
    if (seen.has(identity) || !available.has(identity))
      throw new TypeError('Invalid fallback list');
    seen.add(identity);
    result.push(Object.freeze(ref));
  }
  return Object.freeze(result);
}
