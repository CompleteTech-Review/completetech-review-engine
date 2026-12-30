import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from './posted-fingerprint-history.js';
import type { PostedFingerprintHistory } from './publisher.js';

export const DEFAULT_MAX_RECEIPT_PAGES = 100;
export const DEFAULT_MAX_RECEIPT_OBSERVATIONS = 10_000;

export interface PostedFingerprintReceiptPage {
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly algorithm: string;
  readonly anchorCodec: string;
  readonly pageNumber: number;
  readonly nextPageNumber: number | null;
  readonly truncated: boolean;
  readonly observations: readonly PostedFingerprintReceiptObservation[];
}

export interface PostedFingerprintHistoryPageSet {
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly algorithm: string;
  readonly anchorCodec: string;
  readonly pages: readonly PostedFingerprintReceiptPage[];
  readonly maxPages?: number;
  readonly maxObservations?: number;
}

export type PostedFingerprintHistoryPageBlockReason =
  | 'incomplete'
  | 'truncated'
  | 'snapshot_mismatch'
  | 'scope_mismatch'
  | 'non_contiguous'
  | 'ambiguous'
  | 'conflict'
  | 'invalid';

export type PostedFingerprintHistoryPageProjection =
  | { readonly status: 'projected'; readonly history: PostedFingerprintHistory }
  | { readonly status: 'blocked'; readonly reason: PostedFingerprintHistoryPageBlockReason };

interface PageSnapshot {
  readonly snapshotId: unknown;
  readonly tenantId: unknown;
  readonly repository: unknown;
  readonly pullRequestNumber: unknown;
  readonly algorithm: unknown;
  readonly anchorCodec: unknown;
  readonly pageNumber: unknown;
  readonly nextPageNumber: unknown;
  readonly truncated: unknown;
  readonly observations: PostedFingerprintReceiptObservation[];
}

/**
 * Assemble bounded caller-supplied local receipt pages into a complete PR-scoped
 * batch before delegating to {@link projectPostedFingerprintHistory}.
 */
export function assemblePostedFingerprintHistoryFromPages(
  pageSet: PostedFingerprintHistoryPageSet,
): PostedFingerprintHistoryPageProjection {
  if (!pageSet || typeof pageSet !== 'object') {
    return { status: 'blocked', reason: 'incomplete' };
  }

  let snapshotId: unknown;
  let tenantId: unknown;
  let repository: unknown;
  let pullRequestNumber: unknown;
  let algorithm: unknown;
  let anchorCodec: unknown;
  let pages: unknown;
  let rawMaxPages: unknown;
  let rawMaxObservations: unknown;
  try {
    snapshotId = pageSet.snapshotId;
    tenantId = pageSet.tenantId;
    repository = pageSet.repository;
    pullRequestNumber = pageSet.pullRequestNumber;
    algorithm = pageSet.algorithm;
    anchorCodec = pageSet.anchorCodec;
    pages = pageSet.pages;
    rawMaxPages = pageSet.maxPages;
    rawMaxObservations = pageSet.maxObservations;
  } catch {
    return { status: 'blocked', reason: 'invalid' };
  }

  const maxPages = rawMaxPages === undefined ? DEFAULT_MAX_RECEIPT_PAGES : rawMaxPages;
  const maxObservations =
    rawMaxObservations === undefined ? DEFAULT_MAX_RECEIPT_OBSERVATIONS : rawMaxObservations;

  if (
    !nonempty(snapshotId) ||
    !nonempty(tenantId) ||
    !nonempty(repository) ||
    !isPositiveSafeInteger(pullRequestNumber) ||
    !nonempty(algorithm) ||
    !nonempty(anchorCodec) ||
    !Array.isArray(pages) ||
    !isPositiveSafeInteger(maxPages) ||
    !isPositiveSafeInteger(maxObservations)
  ) {
    return { status: 'blocked', reason: 'invalid' };
  }

  if (pages.length === 0) {
    return { status: 'blocked', reason: 'incomplete' };
  }
  if (pages.length > maxPages) {
    return { status: 'blocked', reason: 'truncated' };
  }

  const snapshots: PageSnapshot[] = [];
  let totalObservations = 0;

  try {
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
      if (!Object.hasOwn(pages, pageIndex)) {
        return { status: 'blocked', reason: 'invalid' };
      }
      const page = pages[pageIndex] as PostedFingerprintReceiptPage | null;
      if (!page || typeof page !== 'object') {
        return { status: 'blocked', reason: 'invalid' };
      }

      const pageSnapshotId = page.snapshotId;
      const pageTenantId = page.tenantId;
      const pageRepository = page.repository;
      const pagePullRequestNumber = page.pullRequestNumber;
      const pageAlgorithm = page.algorithm;
      const pageAnchorCodec = page.anchorCodec;
      const pageNumber = page.pageNumber;
      const nextPageNumber = page.nextPageNumber;
      const truncated = page.truncated;
      const rawObservations = page.observations;

      if (typeof truncated !== 'boolean') {
        return { status: 'blocked', reason: 'invalid' };
      }
      if (truncated) {
        return { status: 'blocked', reason: 'truncated' };
      }
      if (!Array.isArray(rawObservations)) {
        return { status: 'blocked', reason: 'invalid' };
      }
      if (totalObservations + rawObservations.length > maxObservations) {
        return { status: 'blocked', reason: 'truncated' };
      }

      const observations: PostedFingerprintReceiptObservation[] = [];
      for (let obsIndex = 0; obsIndex < rawObservations.length; obsIndex += 1) {
        if (!Object.hasOwn(rawObservations, obsIndex)) {
          return { status: 'blocked', reason: 'invalid' };
        }
        const observation = rawObservations[obsIndex] as PostedFingerprintReceiptObservation | null;
        if (!observation || typeof observation !== 'object') {
          return { status: 'blocked', reason: 'invalid' };
        }
        observations.push({
          receiptId: observation.receiptId,
          tenantId: observation.tenantId,
          repository: observation.repository,
          pullRequestNumber: observation.pullRequestNumber,
          algorithm: observation.algorithm,
          anchorCodec: observation.anchorCodec,
          fingerprint: observation.fingerprint,
          placement: observation.placement,
          outcome: observation.outcome,
        });
      }
      totalObservations += observations.length;

      snapshots.push({
        snapshotId: pageSnapshotId,
        tenantId: pageTenantId,
        repository: pageRepository,
        pullRequestNumber: pagePullRequestNumber,
        algorithm: pageAlgorithm,
        anchorCodec: pageAnchorCodec,
        pageNumber,
        nextPageNumber,
        truncated,
        observations,
      });
    }
  } catch {
    return { status: 'blocked', reason: 'invalid' };
  }

  const allObservations: PostedFingerprintReceiptObservation[] = [];
  for (let pageIndex = 0; pageIndex < snapshots.length; pageIndex += 1) {
    const page = snapshots[pageIndex]!;

    if (!nonempty(page.snapshotId)) {
      return { status: 'blocked', reason: 'invalid' };
    }
    if (page.snapshotId !== snapshotId) {
      return { status: 'blocked', reason: 'snapshot_mismatch' };
    }

    if (
      !nonempty(page.tenantId) ||
      !nonempty(page.repository) ||
      !isPositiveSafeInteger(page.pullRequestNumber) ||
      !nonempty(page.algorithm) ||
      !nonempty(page.anchorCodec)
    ) {
      return { status: 'blocked', reason: 'invalid' };
    }
    if (
      page.tenantId !== tenantId ||
      !sameRepository(page.repository, repository) ||
      page.pullRequestNumber !== pullRequestNumber ||
      page.algorithm !== algorithm ||
      page.anchorCodec !== anchorCodec
    ) {
      return { status: 'blocked', reason: 'scope_mismatch' };
    }

    if (!isPositiveSafeInteger(page.pageNumber)) {
      return { status: 'blocked', reason: 'invalid' };
    }
    if (page.nextPageNumber !== null && !isPositiveSafeInteger(page.nextPageNumber)) {
      return { status: 'blocked', reason: 'invalid' };
    }

    const expectedPageNumber = pageIndex + 1;
    if (page.pageNumber !== expectedPageNumber) {
      return { status: 'blocked', reason: 'non_contiguous' };
    }

    const isLastPage = pageIndex === snapshots.length - 1;
    if (isLastPage) {
      if (page.nextPageNumber !== null) {
        return { status: 'blocked', reason: 'incomplete' };
      }
    } else if (page.nextPageNumber !== expectedPageNumber + 1) {
      return { status: 'blocked', reason: 'non_contiguous' };
    }

    for (const observation of page.observations) {
      allObservations.push(observation);
    }
  }

  return projectPostedFingerprintHistory({
    tenantId,
    repository,
    pullRequestNumber,
    algorithm,
    anchorCodec,
    complete: true,
    observations: allObservations,
  });
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function sameRepository(left: unknown, right: string): boolean {
  return typeof left === 'string' && left.toLowerCase() === right.toLowerCase();
}
