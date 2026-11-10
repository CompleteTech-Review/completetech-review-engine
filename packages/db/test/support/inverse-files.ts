import { readdirSync } from 'node:fs';
import { discoverMigrations } from '../../src/migrations.js';

// Test-only inventory check; production discovery remains forward-only.
export function validateInverseFiles(directory: string): void {
  const expected = discoverMigrations(directory)
    .map((migration) => migration.name.replace(/\.sql$/, '.down.sql'))
    .sort();
  const actual = readdirSync(directory)
    .filter((name) => name.endsWith('.down.sql'))
    .sort();
  const missing = expected.filter((name) => !actual.includes(name));
  const orphan = actual.filter((name) => !expected.includes(name));
  if (missing.length || orphan.length) {
    throw new Error(
      `inverse file mismatch: missing [${missing.join(', ')}]; orphan [${orphan.join(', ')}]`,
    );
  }
}
