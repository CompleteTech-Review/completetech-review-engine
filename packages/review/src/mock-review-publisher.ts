import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DryRunPayload } from './publisher.js';
import { assertPublicationOutputs } from './publication-schema.js';

/** A local-only review record used to exercise retry behavior without GitHub writes. */
export interface MockPublishedReview {
  readonly reviewKey: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly review: DryRunPayload['review'];
}

/**
 * Persist mock reviews in an isolated directory. This is a single-writer test adapter,
 * not a GitHub transport or a concurrency-safe production receipt store.
 */
export class MockReviewPublisher {
  constructor(private readonly directory: string) {}

  publish(payload: DryRunPayload): MockPublishedReview {
    assertPublicationOutputs(payload);
    if (payload.summary.reviewKey !== `run:${payload.runId}`) throw new Error('invalid review key');
    const record: MockPublishedReview = {
      reviewKey: payload.summary.reviewKey,
      repository: payload.repository,
      pullRequestNumber: payload.pullRequestNumber,
      review: payload.review,
    };
    mkdirSync(this.directory, { recursive: true });
    const path = this.recordPath(record.repository, record.pullRequestNumber, record.reviewKey);
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    renameSync(temporary, path);
    return record;
  }

  read(repository: string, pullRequestNumber: number, reviewKey: string): MockPublishedReview {
    const path = this.recordPath(repository, pullRequestNumber, reviewKey);
    return JSON.parse(readFileSync(path, 'utf8')) as MockPublishedReview;
  }

  private recordPath(repository: string, pullRequestNumber: number, reviewKey: string): string {
    // Match the repository normalization used by buildRunId.
    const identity = JSON.stringify([repository.toLowerCase(), pullRequestNumber, reviewKey]);
    const filename = `${createHash('sha256').update(identity).digest('hex')}.json`;
    return join(this.directory, filename);
  }
}
