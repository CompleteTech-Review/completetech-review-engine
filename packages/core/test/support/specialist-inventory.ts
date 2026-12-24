import { readdirSync } from 'node:fs';
import { validateInventory, type Validators } from './agent-manifest-conformance.js';

export interface SpecialistIdentity {
  readonly key: string;
  readonly name: string;
}

/** Validate a complete catalog, including filenames and the identity of each declaration. */
export function validateSpecialistInventory(
  directory: string,
  catalog: readonly SpecialistIdentity[],
  count: number,
  validators: Validators,
): string[] {
  const keys = catalog.map(({ key }) => key);
  const names = catalog.map(({ name }) => name);
  if (
    catalog.length !== count ||
    count < 1 ||
    new Set(keys).size !== count ||
    new Set(names).size !== count
  )
    throw new Error('specialist inventory: invalid catalog');

  const expected = keys.map((key) => `agent-${key}.v1.json`).sort();
  const entries = readdirSync(directory).sort();
  // Unlike the examples directory, this directory is exclusively the inventory.
  // An unrecognized file must never be silently ignored.
  if (entries.length !== expected.length || entries.some((name, i) => name !== expected[i]))
    throw new Error('specialist inventory: filenames do not match catalog');

  const byFilename = new Map<string, SpecialistIdentity>(
    catalog.map((entry) => [`agent-${entry.key}.v1.json`, entry] as const),
  );
  validateInventory(directory, expected, validators, (filename, value) => {
    const entry = byFilename.get(filename);
    if (!entry || typeof value !== 'object' || value === null)
      throw new Error(`${filename}: invalid identity`);
    const manifest = value as { key?: unknown; name?: unknown; disciplines?: unknown };
    if (
      manifest.key !== entry.key ||
      manifest.name !== entry.name ||
      !Array.isArray(manifest.disciplines) ||
      manifest.disciplines.length !== 1 ||
      manifest.disciplines[0] !== entry.key
    )
      throw new Error(`${filename}: catalog identity or discipline mismatch`);
  });
  return expected;
}
