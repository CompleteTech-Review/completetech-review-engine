import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DryRunPayload } from './publisher.js';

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
    const record: MockPublishedReview = {
      reviewKey: payload.summary.reviewKey,
      repository: payload.repository,
      pullRequestNumber: payload.pullRequestNumber,
      review: payload.review,
    };
    const identity = JSON.stringify([
      record.repository,
      record.pullRequestNumber,
      record.reviewKey,
    ]);
    const filename = `${createHash('sha256').update(identity).digest('hex')}.json`;
    mkdirSync(this.directory, { recursive: true });
    const path = join(this.directory, filename);
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    renameSync(temporary, path);
    return record;
  }

  read(repository: string, pullRequestNumber: number, reviewKey: string): MockPublishedReview {
    const identity = JSON.stringify([repository, pullRequestNumber, reviewKey]);
    const filename = `${createHash('sha256').update(identity).digest('hex')}.json`;
    return JSON.parse(readFileSync(join(this.directory, filename), 'utf8')) as MockPublishedReview;
  }
}
