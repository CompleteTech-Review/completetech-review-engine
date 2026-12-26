import { describe, expect, it } from 'vitest';
import { assessDataStewardCi, assessScaleArchitectEvidence } from '../src/index.js';

describe('CI assessment exports', () => {
  it('exposes both DataSteward and ScaleArchitect assessments', () => {
    expect(assessDataStewardCi).toBeTypeOf('function');
    expect(assessScaleArchitectEvidence).toBeTypeOf('function');
  });
});
