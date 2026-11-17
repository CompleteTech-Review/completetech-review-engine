import { describe, expect, it } from 'vitest';
import { executeMockStage as publicStage } from '@ctr/review';
import { executeMockStage as activityStage } from '../src/mock-stage.js';

describe('worker stage compatibility', () => {
  it('uses the same public bounded review runtime consumed by evaluation', () => {
    expect(activityStage).toBe(publicStage);
  });
});
