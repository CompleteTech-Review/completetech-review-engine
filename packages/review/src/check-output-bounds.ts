/** Limits used when preparing check output. These helpers do not send updates. */
export const CHECK_OUTPUT_TEXT_LIMIT = 65_535;
export const CHECK_ANNOTATION_BATCH_SIZE = 50;
const TRUNCATION_NOTICE = '\n… [truncated]';

/** Bound text by Unicode code points, leaving a visible notice when content is omitted. */
export function boundCheckOutputText(value: string): string {
  const points: string[] = [];
  for (const point of value) {
    if (points.length === CHECK_OUTPUT_TEXT_LIMIT) {
      return (
        points.slice(0, CHECK_OUTPUT_TEXT_LIMIT - Array.from(TRUNCATION_NOTICE).length).join('') +
        TRUNCATION_NOTICE
      );
    }
    points.push(point);
  }
  return value;
}

/** Preserve order and multiplicity while partitioning supplied items into request-sized batches. */
export function batchCheckAnnotations<T>(items: readonly T[]): T[][] {
  const batches: T[][] = [];
  for (let offset = 0; offset < items.length; offset += CHECK_ANNOTATION_BATCH_SIZE) {
    batches.push(items.slice(offset, offset + CHECK_ANNOTATION_BATCH_SIZE));
  }
  return batches;
}
