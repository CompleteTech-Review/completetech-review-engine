const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface DocAnchorOccurrence {
  /** Exact ID supplied by the renderer, including any generated suffix. */
  readonly id: string;
  /** One-based source line for this occurrence in the containing file. */
  readonly line: number;
}

export interface DocAnchorFile {
  readonly path: string;
  /** Omitted means the renderer inventory is unavailable; [] means known empty. */
  readonly anchors?: readonly DocAnchorOccurrence[];
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function filePath(value: unknown): value is string {
  return (
    text(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Analyze complete renderer observations without inferring or generating IDs. */
export function analyzeDocAnchorCollisions(input: { readonly files: readonly DocAnchorFile[] }): {
  readonly files: readonly (
    | { readonly path: string; readonly status: 'unavailable' }
    | {
        readonly path: string;
        readonly status: 'clean' | 'collisions';
        readonly collisions: readonly {
          readonly id: string;
          readonly locations: readonly { readonly line: number }[];
        }[];
      }
  )[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (!input || !Array.isArray(input.files) || input.files.length > LIMIT) invalid();

  const seenPaths = new Set<string>();
  let occurrenceCount = 0;
  for (const file of input.files) {
    if (!file || typeof file !== 'object' || !filePath(file.path) || seenPaths.has(file.path))
      invalid();
    seenPaths.add(file.path);
    if (file.anchors === undefined) continue;
    if (!Array.isArray(file.anchors)) invalid();
    occurrenceCount += file.anchors.length;
    if (occurrenceCount > LIMIT) invalid();
    for (const occurrence of file.anchors) {
      if (
        !occurrence ||
        typeof occurrence !== 'object' ||
        !text(occurrence.id) ||
        occurrence.id.length === 0 ||
        !Number.isSafeInteger(occurrence.line) ||
        occurrence.line < 1
      )
        invalid();
    }
  }

  const files = [...input.files].sort((left, right) => compareText(left.path, right.path));
  return {
    files: files.map((file) => {
      if (file.anchors === undefined) return { path: file.path, status: 'unavailable' } as const;
      const locationsById = new Map<string, Set<number>>();
      for (const anchor of file.anchors) {
        const locations = locationsById.get(anchor.id) ?? new Set<number>();
        locations.add(anchor.line);
        locationsById.set(anchor.id, locations);
      }
      const collisions = [...locationsById]
        .filter(([, locations]) => locations.size > 1)
        .sort(([left], [right]) => compareText(left, right))
        .map(([id, locations]) => ({
          id,
          locations: [...locations].sort((left, right) => left - right).map((line) => ({ line })),
        }));
      return {
        path: file.path,
        status: collisions.length ? ('collisions' as const) : ('clean' as const),
        collisions,
      };
    }),
  };
}
