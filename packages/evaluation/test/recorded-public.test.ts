import { describe, expect, it } from 'vitest';
import { runRecordedEvaluation, type RecordedRunRequest } from '../src/index.js';

describe('evaluation package API', () => {
  it('exports the recorded runner and its request type from the package root', () => {
    const runner: (
      request: RecordedRunRequest,
      ...rest: Parameters<typeof runRecordedEvaluation> extends [unknown, ...infer R] ? R : never
    ) => ReturnType<typeof runRecordedEvaluation> = runRecordedEvaluation;
    expect(runner).toBeTypeOf('function');
  });
});
