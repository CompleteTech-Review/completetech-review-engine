import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export type RuntimeResult = { success: true; data: unknown } | { success: false };
export interface Validators {
  schema(value: unknown): boolean;
  runtime(value: unknown): RuntimeResult;
}

// The inventory is direct children only. Every agent-like name must follow this
// versioned convention; reject symlinks and directories instead of following them.
const filename = /^agent-[a-z0-9]+(?:-[a-z0-9]+)*\.v1\.json(?![\s\S])/;
const label = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, '?').slice(0, 80);

export function validateInventory(
  directory: string,
  expectedNames: readonly string[],
  validators: Validators,
  inspect?: (name: string, value: unknown) => void,
): string[] {
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => /^agent/i.test(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const names = entries.map((entry) => entry.name);
  const expected = [...expectedNames].sort();
  if (new Set(expected).size !== expected.length || expected.length === 0)
    throw new Error('agent inventory: invalid expected inventory');
  const missing = expected.filter((name) => !names.includes(name));
  const unexpected = names.filter((name) => !expected.includes(name));
  if (missing.length || unexpected.length)
    throw new Error(
      `agent inventory mismatch: missing [${missing.map(label).join(', ')}]; unexpected [${unexpected.map(label).join(', ')}]`,
    );
  for (const entry of entries) {
    const name = label(entry.name);
    if (!filename.test(entry.name) || !entry.isFile())
      throw new Error(`${name}: unexpected agent inventory entry`);
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(join(directory, entry.name), 'utf8'));
    } catch {
      throw new Error(`${name}: invalid JSON or unreadable file`);
    }
    const schema = validators.schema(value);
    const runtime = validators.runtime(value);
    if (schema !== runtime.success) throw new Error(`${name}: schema/runtime disagreement`);
    if (!schema || !runtime.success) throw new Error(`${name}: invalid manifest`);
    if (!isDeepStrictEqual(runtime.data, value))
      throw new Error(`${name}: runtime changed manifest`);
    inspect?.(entry.name, value);
  }
  return entries.map((entry) => entry.name);
}
