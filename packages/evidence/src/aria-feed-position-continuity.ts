import type { AriaLocation } from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_FEED_POSITION_CONTINUITY_VERSION = '1.0.0';
const RULE = 'accessfirst/feed-position-continuity';
const MAX_ARTICLES = 1000;
const MAX_DIAGNOSTICS = 1000;

/** One visible article. Null marks unresolved membership, logical order or position. */
export interface AriaFeedArticle {
  readonly feedId: string | null;
  readonly articleId: string;
  readonly logicalOrder: number | null;
  readonly position: number | null;
  /** Explicit aria-setsize, or -1 for an unknown total. */
  readonly setSize: number;
  readonly location: AriaLocation;
}

export interface AriaFeedSnapshot {
  readonly complete: boolean;
  readonly articles: readonly AriaFeedArticle[];
}

interface RetainedArticle {
  readonly before: AriaFeedArticle;
  readonly after: AriaFeedArticle;
}

interface FeedInversion {
  readonly rule: typeof RULE;
  readonly earlier: RetainedArticle;
  readonly later: RetainedArticle;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function identifier(value: unknown): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u.test(value);
}

function positive(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeLocation(location: AriaLocation): AriaLocation {
  if (!location || typeof location !== 'object' || Array.isArray(location))
    throw new Error('invalid normalized input');
  const { path, line, column, endLine, endColumn } = location;
  if (
    typeof path !== 'string' ||
    path.length > 512 ||
    !positive(line) ||
    (column !== undefined && !positive(column)) ||
    (endLine !== undefined && (!positive(endLine) || endLine < line)) ||
    (endColumn !== undefined &&
      (!positive(endColumn) ||
        endLine === undefined ||
        (endLine === line && column !== undefined && endColumn < column)))
  )
    throw new Error('invalid normalized input');

  try {
    return {
      path: repositoryRelativePath(path, 'invalid_input'),
      line,
      ...(column === undefined ? {} : { column }),
      ...(endLine === undefined ? {} : { endLine }),
      ...(endColumn === undefined ? {} : { endColumn }),
    };
  } catch {
    throw new Error('invalid normalized input');
  }
}

function indexSnapshot(snapshot: AriaFeedSnapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw new Error('invalid normalized input');
  const { complete, articles } = snapshot;
  if (typeof complete !== 'boolean' || !Array.isArray(articles))
    throw new Error('invalid normalized input');
  const count = articles.length;
  if (count > MAX_ARTICLES) throw new Error('invalid normalized input');

  const feeds = new Map<string, Map<string, AriaFeedArticle>>();
  let unresolvedMemberships = 0;
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(articles, i)) throw new Error('invalid normalized input');
    const article: AriaFeedArticle | undefined = articles[i];
    if (!article || typeof article !== 'object' || Array.isArray(article))
      throw new Error('invalid normalized input');
    const { feedId, articleId, logicalOrder, position, setSize, location } = article;
    if (
      (feedId !== null && !identifier(feedId)) ||
      !identifier(articleId) ||
      (logicalOrder !== null && !positive(logicalOrder)) ||
      (position !== null && !positive(position)) ||
      (setSize !== -1 && (!positive(setSize) || (position !== null && position > setSize)))
    )
      throw new Error('invalid normalized input');
    const source = normalizeLocation(location);
    if (feedId === null) {
      unresolvedMemberships++;
      continue;
    }

    const members = feeds.get(feedId) ?? new Map<string, AriaFeedArticle>();
    if (members.has(articleId)) throw new Error('invalid normalized input');
    members.set(articleId, {
      feedId,
      articleId,
      logicalOrder,
      position,
      setSize,
      location: source,
    });
    feeds.set(feedId, members);
  }
  return { complete, feeds, unresolvedMemberships };
}

function compareBaseline(left: RetainedArticle, right: RetainedArticle): number {
  const order = (left.before.logicalOrder ?? 0) - (right.before.logicalOrder ?? 0);
  if (order !== 0) return order;
  return left.before.articleId < right.before.articleId
    ? -1
    : left.before.articleId > right.before.articleId
      ? 1
      : 0;
}

function relation(left: number | null, right: number | null): number {
  return left === null || right === null ? 0 : Math.sign(left - right);
}

function comparePair(earlier: RetainedArticle, later: RetainedArticle) {
  const oldOrder = relation(earlier.before.logicalOrder, later.before.logicalOrder);
  const newOrder = relation(earlier.after.logicalOrder, later.after.logicalOrder);
  const oldPosition = relation(earlier.before.position, later.before.position);
  const newPosition = relation(earlier.after.position, later.after.position);
  if (!oldOrder || !newOrder || !oldPosition || !newPosition) return 'inconclusive';
  if (oldOrder !== newOrder) return 'reordered';
  // Report only a newly reversed declaration, excluding repairs and existing errors.
  return oldPosition === oldOrder && newPosition !== newOrder ? 'inversion' : 'no_regression';
}

/** Compares only stable pairs in complete, caller-normalized visible windows. */
export function evaluateAriaFeedPositionContinuity(
  baseline: AriaFeedSnapshot,
  current: AriaFeedSnapshot,
) {
  const before = indexSnapshot(baseline);
  const after = indexSnapshot(current);
  const complete = before.complete && after.complete;
  const diagnostics: FeedInversion[] = [];
  let retained = 0;
  let comparedPairs = 0;
  let reorderedPairs = 0;
  let inconclusivePairs = 0;
  let inversionCount = 0;

  for (const feedId of [...before.feeds.keys()].sort()) {
    const currentMembers = after.feeds.get(feedId);
    if (!currentMembers) continue;
    const matches: RetainedArticle[] = [];
    for (const article of before.feeds.get(feedId)!.values()) {
      const match = currentMembers.get(article.articleId);
      if (match) matches.push({ before: article, after: match });
    }
    retained += matches.length;
    if (!complete) continue;
    matches.sort(compareBaseline);

    // Compare all pairs: a caller reorder can separate two still comparable articles.
    for (let i = 0; i < matches.length; i++) {
      const earlier = matches[i]!;
      for (let j = i + 1; j < matches.length; j++) {
        const later = matches[j]!;
        const status = comparePair(earlier, later);
        if (status === 'inconclusive') {
          inconclusivePairs++;
          continue;
        }
        if (status === 'reordered') {
          reorderedPairs++;
          continue;
        }
        comparedPairs++;
        if (status !== 'inversion') continue;
        inversionCount++;
        if (diagnostics.length < MAX_DIAGNOSTICS) {
          diagnostics.push({
            rule: RULE,
            earlier,
            later,
            evidenceLevel: 'static_tool',
            evidence: { source: 'static_tool', tier: 0 },
          });
        }
      }
    }
  }

  return {
    validatorVersion: ARIA_FEED_POSITION_CONTINUITY_VERSION,
    evidenceLevel: 'static_tool',
    complete,
    unresolvedMemberships: before.unresolvedMemberships + after.unresolvedMemberships,
    retained,
    comparedPairs,
    reorderedPairs,
    inconclusivePairs,
    inversionCount,
    diagnostics,
  } as const;
}
