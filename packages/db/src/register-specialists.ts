import { readFile, readdir } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { AGENT_CATALOG, AGENT_COUNT, AgentManifestV1Schema } from '@ctr/core';
import { canonicalManifest } from './agent-manifest-canonical.js';
import type {
  ValidatedAgentManifestRecord,
  createAgentManifestRegistry,
} from './agent-manifest-registry.js';

const inventory = new URL('../../../schemas/specialists/', import.meta.url);
const version = '0.2.0';

/** Register the repository's fixed V1 inventory using a trusted internal registry capability. */
export async function registerSpecialists(
  registry: ReturnType<typeof createAgentManifestRegistry>,
): Promise<readonly ValidatedAgentManifestRecord[]> {
  const expected = AGENT_CATALOG.map(({ key }) => `agent-${key}.v1.json`).sort();
  if (AGENT_COUNT !== 30 || expected.length !== 30 || new Set(expected).size !== 30)
    throw new Error('Invalid specialist catalog');
  const entries = await readdir(inventory, { withFileTypes: true });
  const actual = entries.map((entry) => entry.name).sort();
  if (!isDeepStrictEqual(actual, expected) || entries.some((entry) => !entry.isFile()))
    throw new Error('Invalid specialist inventory');
  // Snapshot and validate every declaration before making the first registry write.
  const manifests = await Promise.all(
    AGENT_CATALOG.map(async ({ key, name }) => {
      const input: unknown = JSON.parse(
        await readFile(new URL(`agent-${key}.v1.json`, inventory), 'utf8'),
      );
      const canonical = canonicalManifest(input);
      const parsed = AgentManifestV1Schema.parse(canonical.snapshot);
      if (
        canonicalManifest(parsed).canonical !== canonical.canonical ||
        parsed.key !== key ||
        parsed.name !== name ||
        parsed.version !== version ||
        !isDeepStrictEqual(parsed.disciplines, [key])
      )
        throw new Error(`Invalid specialist declaration: ${key}`);
      return parsed;
    }),
  );
  const records: ValidatedAgentManifestRecord[] = [];
  for (const manifest of manifests) records.push(await registry.register(manifest));
  return Object.freeze(records);
}
