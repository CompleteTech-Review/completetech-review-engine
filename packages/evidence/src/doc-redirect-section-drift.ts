import {
  resolveMarkdownRedirectDetails,
  type MarkdownRouteLink,
} from './markdown-redirect-chains.js';
import type { DocFile } from './internal-doc-links.js';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface MarkdownLinkLocation {
  readonly sourcePath: string;
  readonly line: number;
}
export interface MarkdownLinkCorrespondence {
  readonly before: MarkdownLinkLocation;
  readonly after: MarkdownLinkLocation;
}
export interface MarkdownSectionIdentity {
  readonly route: string;
  readonly anchor: string;
  readonly identity: string;
}
export interface MarkdownSectionDriftInput {
  readonly before: {
    readonly complete: boolean;
    readonly files: readonly DocFile[];
    readonly routes: readonly { readonly route: string; readonly filePath: string }[];
    readonly redirects: readonly { readonly from: string; readonly to: string }[];
    readonly links: readonly MarkdownRouteLink[];
    readonly sectionIdentities: readonly MarkdownSectionIdentity[];
  };
  readonly after: MarkdownSectionDriftInput['before'];
  readonly correspondences: readonly MarkdownLinkCorrespondence[];
}
export interface MarkdownSectionDrift {
  readonly before: MarkdownLinkLocation;
  readonly after: MarkdownLinkLocation;
  readonly beforeRoute: string;
  readonly beforeAnchor: string;
  readonly afterRoute: string;
  readonly afterAnchor: string;
  readonly beforeIdentity: string;
  readonly afterIdentity: string;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}
function path(value: unknown): value is string {
  return (
    text(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function locationKey(location: MarkdownLinkLocation): string {
  return `${location.sourcePath}\0${location.line}`;
}
function indexLinks(links: readonly MarkdownRouteLink[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const [index, link] of links.entries()) {
    const key = locationKey(link);
    if (result.has(key)) result.set(key, -1);
    else result.set(key, index);
  }
  return result;
}
function identityMap(values: readonly MarkdownSectionIdentity[]): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>();
  const counts = new Map<string, number>();
  const targetCounts = new Map<string, number>();
  for (const item of values) {
    counts.set(item.identity, (counts.get(item.identity) ?? 0) + 1);
    const target = `${item.route}\0${item.anchor}`;
    targetCounts.set(target, (targetCounts.get(target) ?? 0) + 1);
  }
  for (const item of values) {
    const target = `${item.route}\0${item.anchor}`;
    result.set(
      target,
      counts.get(item.identity) === 1 && targetCounts.get(target) === 1 ? item.identity : undefined,
    );
  }
  return result;
}

/** Compare only explicitly paired links whose bounded redirect resolutions both succeed. */
export function compareMarkdownRedirectSectionDrift(
  input: MarkdownSectionDriftInput,
): readonly MarkdownSectionDrift[] {
  if (
    !record(input) ||
    !record(input.before) ||
    !record(input.after) ||
    !Array.isArray(input.correspondences) ||
    input.correspondences.length > LIMIT
  ) invalid();
  for (const side of [input.before, input.after]) {
    if (!Array.isArray(side.sectionIdentities) || side.sectionIdentities.length > LIMIT) invalid();
    let identitySize = 0;
    for (const item of side.sectionIdentities) {
      if (!record(item) || !path(item.route) || !text(item.anchor) || !text(item.identity)) invalid();
      identitySize += item.identity.length;
      if (identitySize > LIMIT * TEXT_LIMIT) invalid();
    }
  }
  const beforeResolved = resolveMarkdownRedirectDetails(input.before);
  const afterResolved = resolveMarkdownRedirectDetails(input.after);
  const beforeLinks = indexLinks(input.before.links);
  const afterLinks = indexLinks(input.after.links);
  const beforeIdentities = identityMap(input.before.sectionIdentities);
  const afterIdentities = identityMap(input.after.sectionIdentities);
  const seen = new Set<string>();
  const drift: MarkdownSectionDrift[] = [];
  for (const pair of input.correspondences) {
    if (
      !record(pair) ||
      !record(pair.before) ||
      !record(pair.after) ||
      !path(pair.before.sourcePath) ||
      !Number.isSafeInteger(pair.before.line) ||
      pair.before.line < 1 ||
      !path(pair.after.sourcePath) ||
      !Number.isSafeInteger(pair.after.line) ||
      pair.after.line < 1
    ) invalid();
    const pairKey = `${locationKey(pair.before)}\1${locationKey(pair.after)}`;
    if (seen.has(pairKey)) invalid();
    seen.add(pairKey);
    const beforeIndex = beforeLinks.get(locationKey(pair.before));
    const afterIndex = afterLinks.get(locationKey(pair.after));
    if (beforeIndex === undefined || beforeIndex < 0 || afterIndex === undefined || afterIndex < 0)
      invalid();
    const before = beforeResolved.successful[beforeIndex];
    const after = afterResolved.successful[afterIndex];
    if (!before || !after || !before.fragment || !after.fragment) continue;
    const beforeIdentity = beforeIdentities.get(`${before.route}\0${before.fragment}`);
    const afterIdentity = afterIdentities.get(`${after.route}\0${after.fragment}`);
    if (!beforeIdentity || !afterIdentity || beforeIdentity === afterIdentity) continue;
    drift.push({
      before: pair.before,
      after: pair.after,
      beforeRoute: before.route,
      beforeAnchor: before.fragment,
      afterRoute: after.route,
      afterAnchor: after.fragment,
      beforeIdentity,
      afterIdentity,
    });
  }
  return drift.sort((left, right) => {
    const beforePath = left.before.sourcePath < right.before.sourcePath ? -1 : left.before.sourcePath > right.before.sourcePath ? 1 : 0;
    const afterPath = left.after.sourcePath < right.after.sourcePath ? -1 : left.after.sourcePath > right.after.sourcePath ? 1 : 0;
    return beforePath || left.before.line - right.before.line || afterPath || left.after.line - right.after.line;
  });
}
