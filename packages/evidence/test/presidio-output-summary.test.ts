import { describe, expect, it } from 'vitest';
import {
  PRESIDIO_OUTPUT_SUMMARY_VERSION,
  summarizePresidioOutput,
  type PresidioOutputSummaryInput,
} from '../src/presidio-output-summary.js';

const base: PresidioOutputSummaryInput = {
  authorizedOutputIds: ['completion-7'],
  outputId: 'completion-7',
  reviewedRevision: 'rev-12',
  analysisRevision: 'rev-12',
  coordinateSystem: 'utf16_code_unit',
  characterLength: 10,
};

const run = (input: unknown) => summarizePresidioOutput(input as PresidioOutputSummaryInput);

describe('presidio-output-summary', () => {
  it('counts distinct overlapping spans per entity, drops duplicates and binds the reviewed output', () => {
    const result = summarizePresidioOutput({
      ...base,
      analysis: {
        state: 'completed',
        spans: [
          { entity: 'PERSON', start: 1, end: 5 },
          { entity: 'PERSON', start: 1, end: 5 },
          { entity: 'PERSON', start: 3, end: 7 },
          { entity: 'EMAIL', start: 9, end: 10 },
        ],
      },
    });

    expect(result).toEqual({
      summaryVersion: PRESIDIO_OUTPUT_SUMMARY_VERSION,
      outputId: 'completion-7',
      reviewedRevision: 'rev-12',
      coordinateSystem: 'utf16_code_unit',
      characterLength: 10,
      analysisState: 'completed',
      entityCounts: [
        { entity: 'EMAIL', count: 1 },
        { entity: 'PERSON', count: 2 },
      ],
      evidenceLevel: 'model_inferred',
      evidence: { source: 'model', tier: 0 },
    });
  });

  it('distinguishes missing, incomplete and explicitly completed empty analysis', () => {
    expect(summarizePresidioOutput(base)).toMatchObject({
      analysisState: 'missing',
      entityCounts: [],
    });
    expect(
      summarizePresidioOutput({ ...base, analysis: { state: 'incomplete', spans: [] } }),
    ).toMatchObject({ analysisState: 'incomplete', entityCounts: [] });
    expect(
      summarizePresidioOutput({ ...base, analysis: { state: 'completed', spans: [] } }),
    ).toMatchObject({ analysisState: 'completed', entityCounts: [] });
  });

  it('rejects unauthorized output IDs and stale analysis revisions without side effects', () => {
    const denied = { ...base, outputId: 'other-output' };
    expect(() => run(denied)).toThrow('invalid normalized input');
    expect(denied).toEqual({ ...base, outputId: 'other-output' });

    expect(() => run({ ...base, analysisRevision: 'stale-rev' })).toThrow(
      'invalid normalized input',
    );
  });

  it('rejects invalid half-open offsets, including zero width and beyond the known length', () => {
    for (const [start, end] of [
      [-1, 1],
      [0, 0],
      [5, 4],
      [9, 11],
      [0.5, 1],
      [0, Number.MAX_SAFE_INTEGER + 1],
    ]) {
      expect(() =>
        run({
          ...base,
          analysis: { state: 'completed', spans: [{ entity: 'PERSON', start, end }] },
        }),
      ).toThrow('invalid normalized input');
    }
  });

  it('never returns supplied text, explanations, matched values or unknown metadata', () => {
    const sentinel = 'SENTINEL PRIVATE VALUE 91f3';
    const result = run({
      ...base,
      explanation: sentinel,
      analysis: {
        state: 'completed',
        matchedText: sentinel,
        spans: [
          {
            entity: 'PERSON',
            start: 0,
            end: 3,
            text: sentinel,
            explanation: sentinel,
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain(sentinel);
    expect(JSON.stringify(result)).toContain('model_inferred');

    expect(() => run({ ...base, outputId: sentinel, authorizedOutputIds: [sentinel] })).toThrow(
      'invalid normalized input',
    );
  });

  it('bounds entity IDs, input sizes and sparse span arrays with non-echoing errors', () => {
    const sentinel = 'SENTINEL PRIVATE VALUE 91f3';
    expect(() =>
      run({
        ...base,
        analysis: {
          state: 'completed',
          spans: [{ entity: sentinel, start: 0, end: 1 }],
        },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({ ...base, analysis: { state: 'completed', spans: Array(10001).fill({}) } }),
    ).toThrow('invalid normalized input');
    expect(() => run({ ...base, analysis: { state: 'completed', spans: new Array(1) } })).toThrow(
      'invalid normalized input',
    );
  });
});
