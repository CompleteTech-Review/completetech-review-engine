import { validateInternalDocLinks, type DocLink } from './internal-doc-links.js';

export const DOC_IMAGE_TARGETS_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;

export interface DocImageAsset {
  readonly path: string;
  /** Omitted or unknown means the caller cannot establish whether this is an image. */
  readonly kind?: 'image' | 'other' | 'unknown';
}
export type DocImageLink = DocLink;
export type DocImageTargetDiagnosticCode =
  | 'missing-file'
  | 'non-image-target'
  | 'unknown-kind'
  | 'incomplete-inventory'
  | 'invalid-destination';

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

/** Checks extracted local image references against a caller-owned repository inventory. */
export function validateDocImageTargets(input: {
  readonly inventory: {
    readonly complete: boolean;
    readonly files: readonly DocImageAsset[];
  };
  readonly links: readonly DocImageLink[];
}): {
  readonly validatorVersion: typeof DOC_IMAGE_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly code: DocImageTargetDiagnosticCode;
    readonly linkIndex: number;
    readonly sourcePath: string;
    readonly line: number;
  }[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !input ||
    !input.inventory ||
    typeof input.inventory.complete !== 'boolean' ||
    !Array.isArray(input.inventory.files) ||
    !Array.isArray(input.links) ||
    input.inventory.files.length > LIMIT ||
    input.links.length > LIMIT
  )
    invalid();

  const assets = new Map<string, DocImageAsset>();
  for (const asset of input.inventory.files) {
    if (
      !asset ||
      typeof asset !== 'object' ||
      !filePath(asset.path) ||
      assets.has(asset.path) ||
      (asset.kind !== undefined && !['image', 'other', 'unknown'].includes(asset.kind))
    )
      invalid();
    assets.set(asset.path, asset);
  }
  for (const link of input.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !filePath(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !text(link.destination)
    )
      invalid();
  }

  // The shared validator owns all URI classification, decoding and repository path rules.
  const diagnostics: {
    code: DocImageTargetDiagnosticCode;
    linkIndex: number;
    sourcePath: string;
    line: number;
  }[] = [];
  const add = (linkIndex: number, code: DocImageTargetDiagnosticCode) => {
    const link = input.links[linkIndex]!;
    diagnostics.push({ code, linkIndex, sourcePath: link.sourcePath, line: link.line });
  };

  for (const [linkIndex, link] of input.links.entries()) {
    if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(link.destination)) continue;
    const validity = validateInternalDocLinks({
      files: [{ path: link.sourcePath }],
      links: [link],
    });
    if (validity.diagnostics.some(({ code }) => code === 'invalid-destination')) {
      add(linkIndex, 'invalid-destination');
      continue;
    }

    // The resolver always includes the source document, so test for a self-target before
    // probing inventory candidates. Otherwise a self-reference can match the first unrelated
    // inventory entry and inherit its kind.
    let target: DocImageAsset | undefined;
    const sourceProbe = validateInternalDocLinks({
      files: [{ path: link.sourcePath }],
      links: [link],
    });
    const resolvesToSource = !sourceProbe.diagnostics.some(
      ({ code }) => code === 'missing-file' || code === 'invalid-destination',
    );
    if (resolvesToSource) {
      target = assets.get(link.sourcePath);
    } else {
      for (const candidate of assets.values()) {
        if (candidate.path === link.sourcePath) continue;
        const probe = validateInternalDocLinks({
          files: [{ path: link.sourcePath }, { path: candidate.path }],
          links: [link],
        });
        if (
          !probe.diagnostics.some(
            ({ code }) => code === 'missing-file' || code === 'invalid-destination',
          )
        ) {
          target = candidate;
          break;
        }
      }
    }
    if (!target) {
      add(linkIndex, input.inventory.complete ? 'missing-file' : 'incomplete-inventory');
    } else if (target.kind === 'other') {
      add(linkIndex, 'non-image-target');
    } else if (target.kind !== 'image') {
      add(linkIndex, 'unknown-kind');
    }
  }

  return { validatorVersion: DOC_IMAGE_TARGETS_VERSION, evidenceLevel: 'static_tool', diagnostics };
}
