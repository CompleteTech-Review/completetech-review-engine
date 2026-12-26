import type { ReviewFile } from './types.js';

const MAX_FILES = 4096;
const MAX_BYTES = 4 * 1024 * 1024;

function validPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !path.includes('\\') &&
    !Array.from(path).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

/** Trusted callers must supply an already-authorized, complete snapshot for one run. */
export function createSnapshotRetrieval(files: readonly ReviewFile[]) {
  if (!Array.isArray(files) || files.length > MAX_FILES) throw new Error('Invalid snapshot');
  const entries = new Map<string, string>();
  let bytes = 0;
  for (const file of files) {
    if (
      !file ||
      typeof file.path !== 'string' ||
      typeof file.content !== 'string' ||
      !validPath(file.path) ||
      entries.has(file.path)
    ) {
      throw new Error('Invalid snapshot');
    }
    bytes += Buffer.byteLength(file.path, 'utf8') + Buffer.byteLength(file.content, 'utf8');
    if (bytes > MAX_BYTES) throw new Error('Invalid snapshot');
    entries.set(file.path, file.content);
  }
  const paths = Object.freeze([...entries.keys()].sort());
  return Object.freeze({
    list: (): readonly string[] => paths,
    read: (path: string): string | undefined =>
      typeof path === 'string' && validPath(path) ? entries.get(path) : undefined,
  });
}
