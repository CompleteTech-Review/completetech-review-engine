import { existsSync } from 'node:fs';

/**
 * Load a `.env` file into `process.env` when it exists.
 *
 * Returns false when the file is absent so callers can fall back to the ambient
 * environment (CI, containers). Node's native loader is used, so no dependency
 * parses or rewrites values.
 */
export function loadEnvFile(path: string): boolean {
  if (!existsSync(path)) {
    return false;
  }
  process.loadEnvFile(path);
  return true;
}
