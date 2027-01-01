import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinDocStringMediaDrift,
  GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS,
  GHERKIN_DOCSTRING_MEDIA_DRIFT_VERSION,
  type GherkinDocStringStepCorrespondence,
  type GherkinMediaRevisionInput,
  type GherkinMediaScenario,
} from '../src/gherkin-docstring-media-drift.js';

function makeScenario(overrides: Partial<GherkinMediaScenario> = {}): GherkinMediaScenario {
  return {
    id: 'scen-1',
    path: 'features/payload.feature',
    line: 4,
    name: 'submits structured payload',
    references: [{ kind: 'issue', identifier: 'acme/api#101' }],
    steps: [
      {
        id: 'step-1',
        line: 5,
        docString: {
          status: 'parsed',
          line: 6,
          endLine: 10,
          mediaType: 'json',
          placeholders: [{ name: 'payloadId', line: 8 }],
        },
      },
    ],
    ...overrides,
  };
}

function makeRevision(
  scenarios: readonly GherkinMediaScenario[],
  overrides: Partial<Omit<GherkinMediaRevisionInput, 'scenarios'>> = {},
): GherkinMediaRevisionInput {
  return {
    scenarios,
    authorizedTargets: [{ kind: 'issue', identifier: 'acme/api#101', source: 'github' }],
    inventoryComplete: true,
    ...overrides,
  };
}

const defaultCorrespondence: GherkinDocStringStepCorrespondence = {
  beforeScenarioId: 'scen-1',
  beforeStepId: 'step-1',
  afterScenarioId: 'scen-1',
  afterStepId: 'step-1',
};

describe('gherkin doc string media drift', () => {
  it('detects a changed media label without copying doc string bodies or step text', () => {
    const beforeScenario = {
      ...makeScenario({
        steps: [
          {
            id: 'step-1',
            line: 5,
            text: 'When I submit payload with <payloadId>',
            docString: {
              status: 'parsed',
              line: 6,
              endLine: 10,
              mediaType: 'json',
              content: '{"id":"<payloadId>","secret":"BEFORE_RAW_BODY"}',
              placeholders: [{ name: 'payloadId', line: 8 }],
            },
          } as never,
        ],
      }),
    };
    const afterScenario = {
      ...makeScenario({
        steps: [
          {
            id: 'step-1',
            line: 5,
            text: 'When I submit payload with <payloadId>',
            docString: {
              status: 'parsed',
              line: 6,
              endLine: 10,
              mediaType: 'yaml',
              content: 'id: <payloadId>\nsecret: AFTER_RAW_BODY',
              placeholders: [{ name: 'payloadId', line: 8 }],
            },
          } as never,
        ],
      }),
    };

    const result = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([beforeScenario], {
        authorizedTargets: [
          {
            kind: 'issue',
            identifier: 'acme/api#101',
            source: 'github',
            body: 'PRIVATE_ISSUE_BODY',
          } as never,
        ],
      }),
      after: makeRevision([afterScenario]),
      correspondences: [defaultCorrespondence],
    });

    expect(result.version).toBe(GHERKIN_DOCSTRING_MEDIA_DRIFT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.comparisonStatus).toBe('complete');
    expect(result.unchangedPairCount).toBe(0);
    expect(result.totalDrifts).toBe(1);
    expect(result.totalUnassessed).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.drifts).toEqual([
      {
        changeKind: 'changed',
        beforeMediaType: 'json',
        afterMediaType: 'yaml',
        beforeLocation: {
          scenarioId: 'scen-1',
          stepId: 'step-1',
          path: 'features/payload.feature',
          scenarioLine: 4,
          scenarioName: 'submits structured payload',
          stepLine: 5,
          docStringLine: 6,
          docStringEndLine: 10,
        },
        afterLocation: {
          scenarioId: 'scen-1',
          stepId: 'step-1',
          path: 'features/payload.feature',
          scenarioLine: 4,
          scenarioName: 'submits structured payload',
          stepLine: 5,
          docStringLine: 6,
          docStringEndLine: 10,
        },
        affectedRequirements: [{ kind: 'issue', identifier: 'acme/api#101', source: 'github' }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('BEFORE_RAW_BODY');
    expect(serialized).not.toContain('AFTER_RAW_BODY');
    expect(serialized).not.toContain('When I submit payload');
    expect(serialized).not.toContain('PRIVATE_ISSUE_BODY');
  });

  it('compares declared media labels exactly without case folding or trimming', () => {
    const result = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'json' },
            },
          ],
        }),
      ]),
      after: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'JSON' },
            },
          ],
        }),
      ]),
      correspondences: [defaultCorrespondence],
    });

    expect(result.comparisonStatus).toBe('complete');
    expect(result.drifts).toHaveLength(1);
    expect(result.drifts[0]).toMatchObject({
      changeKind: 'changed',
      beforeMediaType: 'json',
      afterMediaType: 'JSON',
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes a removed media label from an unavailable attachment', () => {
    const removedResult = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'application/json' },
            },
          ],
        }),
      ]),
      after: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6 },
            },
          ],
        }),
      ]),
      correspondences: [defaultCorrespondence],
    });

    expect(removedResult.comparisonStatus).toBe('complete');
    expect(removedResult.unassessed).toEqual([]);
    expect(removedResult.drifts).toHaveLength(1);
    expect(removedResult.drifts[0]).toMatchObject({
      changeKind: 'removed',
      beforeMediaType: 'application/json',
      afterMediaType: null,
      evidenceLevel: 'model_inferred',
    });

    const unavailableResult = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'application/json' },
            },
          ],
        }),
      ]),
      after: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'unavailable', line: 6, reason: 'parser_unavailable' },
            },
          ],
        }),
      ]),
      correspondences: [defaultCorrespondence],
    });

    expect(unavailableResult.comparisonStatus).toBe('incomplete');
    expect(unavailableResult.drifts).toEqual([]);
    expect(unavailableResult.unchangedPairCount).toBe(0);
    expect(unavailableResult.unassessed).toEqual([
      expect.objectContaining({
        reason: 'doc_string_unavailable',
        stage: 'after',
        beforeScenarioId: 'scen-1',
        beforeStepId: 'step-1',
        afterScenarioId: 'scen-1',
        afterStepId: 'step-1',
        unavailableReason: 'parser_unavailable',
      }),
    ]);
  });

  it('detects added media labels and ignores unchanged labels', () => {
    const addedResult = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: null },
            },
          ],
        }),
      ]),
      after: makeRevision([
        makeScenario({
          steps: [
            {
              id: 'step-1',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'text/plain' },
            },
          ],
        }),
      ]),
      correspondences: [defaultCorrespondence],
    });

    expect(addedResult.comparisonStatus).toBe('complete');
    expect(addedResult.drifts).toHaveLength(1);
    expect(addedResult.drifts[0]).toMatchObject({
      changeKind: 'added',
      beforeMediaType: null,
      afterMediaType: 'text/plain',
    });

    const unchangedResult = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([
        makeScenario({
          id: 'scen-a',
          steps: [
            {
              id: 'step-a',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'json' },
            },
            {
              id: 'step-b',
              line: 12,
              docString: { status: 'parsed', line: 13 },
            },
          ],
        }),
      ]),
      after: makeRevision([
        makeScenario({
          id: 'scen-a',
          steps: [
            {
              id: 'step-a',
              line: 5,
              docString: { status: 'parsed', line: 6, mediaType: 'json' },
            },
            {
              id: 'step-b',
              line: 12,
              docString: { status: 'parsed', line: 13, mediaType: '' },
            },
          ],
        }),
      ]),
      correspondences: [
        {
          beforeScenarioId: 'scen-a',
          beforeStepId: 'step-a',
          afterScenarioId: 'scen-a',
          afterStepId: 'step-a',
        },
        {
          beforeScenarioId: 'scen-a',
          beforeStepId: 'step-b',
          afterScenarioId: 'scen-a',
          afterStepId: 'step-b',
        },
      ],
    });

    expect(unchangedResult.comparisonStatus).toBe('complete');
    expect(unchangedResult.drifts).toEqual([]);
    expect(unchangedResult.unassessed).toEqual([]);
    expect(unchangedResult.unchangedPairCount).toBe(2);
  });

  it('produces identical deterministically ordered output when scenarios are reordered', () => {
    const scenA = makeScenario({
      id: 'scen-a',
      path: 'features/alpha.feature',
      line: 3,
      name: 'alpha scenario',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      steps: [
        {
          id: 'step-a',
          line: 4,
          docString: { status: 'parsed', line: 5, mediaType: 'json' },
        },
      ],
    });
    const scenB = makeScenario({
      id: 'scen-b',
      path: 'features/beta.feature',
      line: 7,
      name: 'beta scenario',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
      steps: [
        {
          id: 'step-b',
          line: 8,
          docString: { status: 'parsed', line: 9, mediaType: 'xml' },
        },
      ],
    });
    const targets = [
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' },
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-2' },
    ];
    const correspondences: GherkinDocStringStepCorrespondence[] = [
      {
        beforeScenarioId: 'scen-a',
        beforeStepId: 'step-a',
        afterScenarioId: 'scen-a',
        afterStepId: 'step-a',
      },
      {
        beforeScenarioId: 'scen-b',
        beforeStepId: 'step-b',
        afterScenarioId: 'scen-b',
        afterStepId: 'step-b',
      },
    ];

    const forward = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([scenA, scenB], { authorizedTargets: targets }),
      after: makeRevision(
        [
          {
            ...scenA,
            line: 20,
            steps: [
              {
                id: 'step-a',
                line: 21,
                docString: { status: 'parsed', line: 22, mediaType: 'yaml' },
              },
            ],
          },
          {
            ...scenB,
            line: 2,
            steps: [
              {
                id: 'step-b',
                line: 3,
                docString: { status: 'parsed', line: 4, mediaType: 'json' },
              },
            ],
          },
        ],
        { authorizedTargets: targets },
      ),
      correspondences,
    });

    const reversed = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([scenB, scenA], { authorizedTargets: [...targets].reverse() }),
      after: makeRevision(
        [
          {
            ...scenB,
            line: 2,
            steps: [
              {
                id: 'step-b',
                line: 3,
                docString: { status: 'parsed', line: 4, mediaType: 'json' },
              },
            ],
          },
          {
            ...scenA,
            line: 20,
            steps: [
              {
                id: 'step-a',
                line: 21,
                docString: { status: 'parsed', line: 22, mediaType: 'yaml' },
              },
            ],
          },
        ],
        { authorizedTargets: [...targets].reverse() },
      ),
      correspondences: [...correspondences].reverse(),
    });

    expect(reversed).toEqual(forward);
    expect(forward.drifts.map((d) => d.beforeLocation.scenarioId)).toEqual(['scen-a', 'scen-b']);
  });

  it('keeps identical step text in different rules separate using explicit correspondences', () => {
    const sharedStepText = 'When I send the request body';
    const beforeRule1 = makeScenario({
      id: 'rule-1-scen',
      path: 'features/rules.feature',
      line: 5,
      rule: 'Rule: Billing',
      name: 'sends payload',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-BILL' }],
      steps: [
        {
          id: 'r1-s1',
          line: 6,
          text: sharedStepText,
          docString: { status: 'parsed', line: 7, mediaType: 'json' },
        } as never,
      ],
    });
    const beforeRule2 = makeScenario({
      id: 'rule-2-scen',
      path: 'features/rules.feature',
      line: 15,
      rule: 'Rule: Shipping',
      name: 'sends payload',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-SHIP' }],
      steps: [
        {
          id: 'r2-s1',
          line: 16,
          text: sharedStepText,
          docString: { status: 'parsed', line: 17, mediaType: 'xml' },
        } as never,
      ],
    });
    const afterRule1 = {
      ...beforeRule1,
      steps: [
        {
          id: 'r1-s1',
          line: 6,
          text: sharedStepText,
          docString: { status: 'parsed', line: 7, mediaType: 'json' },
        } as never,
      ],
    };
    const afterRule2 = {
      ...beforeRule2,
      steps: [
        {
          id: 'r2-s1',
          line: 16,
          text: sharedStepText,
          docString: { status: 'parsed', line: 17, mediaType: 'json' },
        } as never,
      ],
    };
    const targets = [
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-BILL' },
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-SHIP' },
    ];

    const result = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([beforeRule1, beforeRule2], { authorizedTargets: targets }),
      after: makeRevision([afterRule1, afterRule2], { authorizedTargets: targets }),
      correspondences: [
        {
          beforeScenarioId: 'rule-1-scen',
          beforeStepId: 'r1-s1',
          afterScenarioId: 'rule-1-scen',
          afterStepId: 'r1-s1',
        },
        {
          beforeScenarioId: 'rule-2-scen',
          beforeStepId: 'r2-s1',
          afterScenarioId: 'rule-2-scen',
          afterStepId: 'r2-s1',
        },
      ],
    });

    expect(result.comparisonStatus).toBe('complete');
    expect(result.unchangedPairCount).toBe(1);
    expect(result.drifts).toHaveLength(1);
    expect(result.drifts[0]).toMatchObject({
      changeKind: 'changed',
      beforeMediaType: 'xml',
      afterMediaType: 'json',
      beforeLocation: {
        scenarioId: 'rule-2-scen',
        rule: 'Rule: Shipping',
      },
      affectedRequirements: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-SHIP' }],
    });
    expect(JSON.stringify(result)).not.toContain(sharedStepText);
  });

  it('reports incomplete pairs, conflicting correspondences, and incomplete parse metadata', () => {
    const beforeScen = makeScenario({
      id: 'scen-1',
      steps: [
        {
          id: 'step-present',
          line: 5,
          docString: { status: 'parsed', line: 6, mediaType: 'json' },
        },
        {
          id: 'step-missing-after-ds',
          line: 12,
          docString: { status: 'parsed', line: 13, mediaType: 'json' },
        },
      ],
    });
    const afterScen = makeScenario({
      id: 'scen-1',
      steps: [
        {
          id: 'step-missing-after-ds',
          line: 12,
        },
      ],
    });

    const result = analyzeGherkinDocStringMediaDrift({
      before: makeRevision([beforeScen]),
      after: makeRevision([afterScen]),
      correspondences: [
        {
          beforeScenarioId: 'scen-1',
          beforeStepId: 'step-present',
          afterScenarioId: 'scen-1',
          afterStepId: 'step-missing',
        },
        {
          beforeScenarioId: 'scen-1',
          beforeStepId: 'step-missing-after-ds',
          afterScenarioId: 'scen-1',
          afterStepId: 'step-missing-after-ds',
        },
        {
          beforeScenarioId: 'unknown-scen',
          beforeStepId: 'step-x',
          afterScenarioId: 'scen-1',
          afterStepId: 'step-missing-after-ds',
        },
      ],
    });

    expect(result.comparisonStatus).toBe('incomplete');
    expect(result.drifts).toEqual([]);
    expect(result.unassessed.map((u) => u.reason)).toContain('incomplete_pair');
    expect(result.unassessed.map((u) => u.reason)).toContain('ambiguous_correspondence');
  });

  it('reports ambiguous trace targets and excludes them from affectedRequirements', () => {
    const conflictingTargets = [
      { kind: 'issue' as const, identifier: 'acme/api#101', source: 'github' },
      { kind: 'issue' as const, identifier: 'acme/api#101', source: 'jira-mirror' },
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-OK', source: 'spec' },
    ];

    const result = analyzeGherkinDocStringMediaDrift({
      before: makeRevision(
        [
          makeScenario({
            references: [
              { kind: 'issue', identifier: 'acme/api#101' },
              { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-OK' },
              { kind: 'issue', identifier: 'acme/api#999' },
            ],
            steps: [
              {
                id: 'step-1',
                line: 5,
                docString: { status: 'parsed', line: 6, mediaType: 'json' },
              },
            ],
          }),
        ],
        { authorizedTargets: conflictingTargets, inventoryComplete: true },
      ),
      after: makeRevision(
        [
          makeScenario({
            references: [
              { kind: 'issue', identifier: 'acme/api#101' },
              { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-OK' },
            ],
            steps: [
              {
                id: 'step-1',
                line: 5,
                docString: { status: 'parsed', line: 6, mediaType: 'yaml' },
              },
            ],
          }),
        ],
        { authorizedTargets: conflictingTargets, inventoryComplete: true },
      ),
      correspondences: [defaultCorrespondence],
    });

    expect(result.comparisonStatus).toBe('incomplete');
    expect(result.drifts).toHaveLength(1);
    expect(result.drifts[0]?.affectedRequirements).toEqual([
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-OK', source: 'spec' },
    ]);
    expect(JSON.stringify(result.drifts[0])).not.toContain('acme/api#999');
    expect(result.unassessed.filter((u) => u.reason === 'ambiguous_trace_target')).toHaveLength(2);
    expect(result.unassessed.find((u) => u.reason === 'ambiguous_trace_target')).toMatchObject({
      reason: 'ambiguous_trace_target',
      kind: 'issue',
      identifier: 'acme/api#101',
      candidates: [
        { kind: 'issue', identifier: 'acme/api#101', source: 'github' },
        { kind: 'issue', identifier: 'acme/api#101', source: 'jira-mirror' },
      ],
    });
  });

  it('reports incomplete_inventory when inventoryComplete is false and references are unresolved', () => {
    const result = analyzeGherkinDocStringMediaDrift({
      before: makeRevision(
        [
          makeScenario({
            references: [{ kind: 'issue', identifier: 'acme/api#555' }],
          }),
        ],
        { authorizedTargets: [], inventoryComplete: false },
      ),
      after: makeRevision(
        [
          makeScenario({
            references: [{ kind: 'issue', identifier: 'acme/api#555' }],
            steps: [
              {
                id: 'step-1',
                line: 5,
                docString: { status: 'parsed', line: 6, mediaType: 'yaml' },
              },
            ],
          }),
        ],
        { authorizedTargets: [], inventoryComplete: false },
      ),
      correspondences: [defaultCorrespondence],
    });

    expect(result.comparisonStatus).toBe('incomplete');
    expect(result.drifts).toHaveLength(1);
    expect(result.drifts[0]?.affectedRequirements).toEqual([]);
    expect(result.unassessed.some((u) => u.reason === 'incomplete_inventory')).toBe(true);
  });

  it('rejects invalid paths, ranges, media labels, and oversized inputs', () => {
    expect(() =>
      analyzeGherkinDocStringMediaDrift({
        before: makeRevision([makeScenario({ path: '../escape.feature' })]),
        after: makeRevision([makeScenario()]),
        correspondences: [defaultCorrespondence],
      }),
    ).toThrow('Invalid gherkin doc string media drift input');

    expect(() =>
      analyzeGherkinDocStringMediaDrift({
        before: makeRevision([
          makeScenario({
            steps: [
              {
                id: 'step-1',
                line: 5,
                docString: { status: 'parsed', line: 10, endLine: 8, mediaType: 'json' },
              },
            ],
          }),
        ]),
        after: makeRevision([makeScenario()]),
        correspondences: [defaultCorrespondence],
      }),
    ).toThrow('Invalid gherkin doc string media drift input');

    expect(() =>
      analyzeGherkinDocStringMediaDrift({
        before: makeRevision([
          makeScenario({
            steps: [
              {
                id: 'step-1',
                line: 5,
                docString: { status: 'parsed', line: 6, mediaType: 'json\ninjected' },
              },
            ],
          }),
        ]),
        after: makeRevision([makeScenario()]),
        correspondences: [defaultCorrespondence],
      }),
    ).toThrow('Invalid gherkin doc string media drift input');

    expect(() =>
      analyzeGherkinDocStringMediaDrift({
        before: makeRevision([
          makeScenario({
            steps: [
              {
                id: 'step-1',
                line: 5,
                docString: {
                  status: 'parsed',
                  line: 6,
                  endLine: 10,
                  mediaType: 'json',
                  placeholders: [{ name: 'p', line: 12 }],
                },
              },
            ],
          }),
        ]),
        after: makeRevision([makeScenario()]),
        correspondences: [defaultCorrespondence],
      }),
    ).toThrow('Invalid gherkin doc string media drift input');

    expect(() =>
      analyzeGherkinDocStringMediaDrift({
        before: makeRevision([]),
        after: makeRevision([]),
        correspondences: Array.from(
          { length: GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxCorrespondences + 1 },
          (_, i) => ({
            beforeScenarioId: `s${i}`,
            beforeStepId: 'st',
            afterScenarioId: `s${i}`,
            afterStepId: 'st',
          }),
        ),
      }),
    ).toThrow('Invalid gherkin doc string media drift input');
  });
});
