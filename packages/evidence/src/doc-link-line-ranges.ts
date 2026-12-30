/** Pure validation of extracted source-line links against caller supplied counts. */
export const DOC_LINK_LINE_RANGES_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface DocLineFile {
  readonly path: string;
  /** Caller supplied classification; never inferred from the path. */
  readonly kind: string;
  /** Exact count for the link's revision; omitted means unavailable. */
  readonly lineCount?: number;
}
export interface DocLineLink {
  readonly sourcePath: string;
  readonly sourceLine: number;
  readonly destination: string;
}
export type DocLineRangeDiagnosticCode =
  | 'invalid-reference'
  | 'reversed-range'
  | 'out-of-range'
  | 'line-count-unavailable'
  | 'target-missing'
  | 'inventory-incomplete';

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
function path(value: unknown): value is string {
  return (
    text(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Caller authenticates inventory, revision and extraction completeness separately. */
export function validateDocLinkLineRanges(input: {
  readonly files: readonly DocLineFile[];
  readonly links: readonly DocLineLink[];
  readonly inventoryComplete: boolean;
}): {
  readonly validatorVersion: typeof DOC_LINK_LINE_RANGES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly code: DocLineRangeDiagnosticCode;
    readonly linkIndex: number;
    readonly sourcePath: string;
    readonly sourceLine: number;
    readonly targetPath?: string;
  }[];
} {
  const invalid = (): never => {
    throw new Error('invalid normalized input');
  };
  if (
    !input ||
    !Array.isArray(input.files) ||
    !Array.isArray(input.links) ||
    input.files.length > LIMIT ||
    input.links.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    invalid();
  const files = new Map<string, number | undefined>();
  for (const file of input.files) {
    if (
      !file ||
      typeof file !== 'object' ||
      !path(file.path) ||
      files.has(file.path) ||
      !text(file.kind) ||
      file.kind.length === 0 ||
      (file.lineCount !== undefined &&
        (!Number.isSafeInteger(file.lineCount) || file.lineCount < 0))
    )
      invalid();
    files.set(file.path, file.lineCount);
  }
  for (const link of input.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !path(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.sourceLine) ||
      link.sourceLine < 1 ||
      !text(link.destination)
    )
      invalid();
  }
  const diagnostics: {
    code: DocLineRangeDiagnosticCode;
    linkIndex: number;
    sourcePath: string;
    sourceLine: number;
    targetPath?: string;
  }[] = [];
  for (const [linkIndex, link] of input.links.entries()) {
    const destination = link.destination;
    if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) continue;
    const hash = destination.indexOf('#');
    if (hash < 0) continue;
    const fragmentRaw = destination.slice(hash + 1);
    // Only line-shaped anchors are in scope; ordinary heading IDs are ignored.
    if (!/^L(?:\d|-|$)/.test(fragmentRaw)) continue;
    const beforeHash = destination.slice(0, hash);
    const query = beforeHash.indexOf('?');
    const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
    let target: string;
    let fragment: string;
    try {
      target = decodeURIComponent(rawPath);
      fragment = decodeURIComponent(fragmentRaw);
    } catch {
      diagnostics.push({
        code: 'invalid-reference',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
      });
      continue;
    }
    if (!text(target) || !text(fragment) || target.startsWith('/') || target.includes('\\')) {
      diagnostics.push({
        code: 'invalid-reference',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
      });
      continue;
    }
    const parts = link.sourcePath.split('/');
    if (target) {
      const segments = target.split('/');
      const lastSegment = segments[segments.length - 1];
      if (lastSegment === '' || lastSegment === '.' || lastSegment === '..') {
        diagnostics.push({
          code: 'invalid-reference',
          linkIndex,
          sourcePath: link.sourcePath,
          sourceLine: link.sourceLine,
        });
        continue;
      }
      parts.pop();
      let escaped = false;
      for (const segment of segments) {
        if (segment === '..') {
          if (!parts.length) {
            escaped = true;
            break;
          }
          parts.pop();
        } else if (segment !== '' && segment !== '.') parts.push(segment);
      }
      if (escaped || !parts.length || parts.join('/').length > PATH_LIMIT) {
        diagnostics.push({
          code: 'invalid-reference',
          linkIndex,
          sourcePath: link.sourcePath,
          sourceLine: link.sourceLine,
        });
        continue;
      }
    }
    const targetPath = parts.join('/');
    const match = /^L([0-9]+)(?:-L([0-9]+))?$/.exec(fragment);
    if (!match) {
      diagnostics.push({
        code: 'invalid-reference',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
        targetPath,
      });
      continue;
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
      diagnostics.push({
        code: 'invalid-reference',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
        targetPath,
      });
      continue;
    }
    if (end < start) {
      diagnostics.push({
        code: 'reversed-range',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
        targetPath,
      });
      continue;
    }
    if (!files.has(targetPath)) {
      diagnostics.push({
        code: input.inventoryComplete ? 'target-missing' : 'inventory-incomplete',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
        targetPath,
      });
      continue;
    }
    const count = files.get(targetPath);
    if (count === undefined) {
      diagnostics.push({
        code: 'line-count-unavailable',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
        targetPath,
      });
      continue;
    }
    if (start > count || end > count)
      diagnostics.push({
        code: 'out-of-range',
        linkIndex,
        sourcePath: link.sourcePath,
        sourceLine: link.sourceLine,
        targetPath,
      });
  }
  return {
    validatorVersion: DOC_LINK_LINE_RANGES_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
