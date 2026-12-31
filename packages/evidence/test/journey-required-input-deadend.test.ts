import { describe, expect, it } from 'vitest';
import {
  JOURNEY_REQUIRED_INPUT_DEADEND_VERSION,
  compareJourneyRequiredInputDeadends,
  type JourneyRequiredInputFlow,
  type JourneyRequiredInputRevision,
} from '../src/journey-required-input-deadend.js';

const flow = (
  overrides: Partial<JourneyRequiredInputFlow> & Pick<JourneyRequiredInputFlow, 'id'>,
): JourneyRequiredInputFlow => ({
  status: 'complete',
  fieldInventoryStatus: 'complete',
  startStateId: 'start',
  initialFields: [],
  states: [],
  edges: [],
  ...overrides,
});

const revision = (flows: readonly JourneyRequiredInputFlow[]): JourneyRequiredInputRevision => ({
  flows,
});

describe('journey required input dead-ends', () => {
  it('flags a reachable step where an action newly requires a missing field and retains a witness path', () => {
    const previous = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'start' },
          { id: 'review', actions: [{ id: 'submit', requiredFields: [] }] },
        ],
        edges: [{ from: 'start', to: 'review' }],
      }),
    ]);
    const head = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'start' },
          {
            id: 'review',
            source: { path: 'apps/web/checkout.tsx', line: 42, column: 3 },
            actions: [{ id: 'submit', requiredFields: ['taxId'] }],
          },
        ],
        edges: [{ from: 'start', to: 'review' }],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head })).toEqual({
      version: JOURNEY_REQUIRED_INPUT_DEADEND_VERSION,
      findings: [
        {
          code: 'required-input-unreachable',
          flowId: 'checkout',
          stateId: 'review',
          actionId: 'submit',
          field: 'taxId',
          witnessPath: ['start', 'review'],
          source: { path: 'apps/web/checkout.tsx', line: 42, column: 3 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not re-flag a dead-end that already existed in previous', () => {
    const shared = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'start' },
          { id: 'review', actions: [{ id: 'submit', requiredFields: ['taxId'] }] },
        ],
        edges: [{ from: 'start', to: 'review' }],
      }),
    ]);

    expect(
      compareJourneyRequiredInputDeadends({ previous: shared, head: shared }).findings,
    ).toEqual([]);
  });

  it('suppresses findings when an alternate setup path supplies the field', () => {
    const previous = revision([
      flow({
        id: 'signup',
        states: [
          { id: 'start' },
          { id: 'short' },
          { id: 'full', providedFields: ['phone'] },
          { id: 'confirm', actions: [{ id: 'verify', requiredFields: ['phone'] }] },
        ],
        edges: [
          { from: 'start', to: 'full' },
          { from: 'full', to: 'confirm' },
        ],
      }),
    ]);
    const head = revision([
      flow({
        id: 'signup',
        states: [
          { id: 'start' },
          { id: 'short' },
          { id: 'full', providedFields: ['phone'] },
          { id: 'confirm', actions: [{ id: 'verify', requiredFields: ['phone'] }] },
        ],
        edges: [
          { from: 'start', to: 'short' },
          { from: 'short', to: 'confirm' },
          { from: 'start', to: 'full', conditional: true },
          { from: 'full', to: 'confirm' },
        ],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([]);
  });

  it('honors initial values unless every path to the step clears them', () => {
    const previous = revision([
      flow({
        id: 'onboarding',
        initialFields: ['token'],
        states: [
          { id: 'start' },
          { id: 'reset' },
          { id: 'finish', actions: [{ id: 'complete', requiredFields: ['token'] }] },
        ],
        edges: [
          { from: 'start', to: 'reset' },
          { from: 'reset', to: 'finish' },
        ],
      }),
    ]);
    const head = revision([
      flow({
        id: 'onboarding',
        initialFields: ['token'],
        states: [
          { id: 'start' },
          { id: 'reset' },
          { id: 'finish', actions: [{ id: 'complete', requiredFields: ['token'] }] },
        ],
        edges: [
          { from: 'start', to: 'reset', clearedFields: ['token'] },
          { from: 'reset', to: 'finish' },
        ],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([
      {
        code: 'required-input-unreachable',
        flowId: 'onboarding',
        stateId: 'finish',
        actionId: 'complete',
        field: 'token',
        witnessPath: ['start', 'reset', 'finish'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('allows a field provided directly on the step even after a clearing transition', () => {
    const previous = revision([
      flow({
        id: 'retry',
        initialFields: ['otp'],
        states: [
          { id: 'start' },
          { id: 'verify', actions: [{ id: 'submit', requiredFields: ['otp'] }] },
        ],
        edges: [{ from: 'start', to: 'verify' }],
      }),
    ]);
    const head = revision([
      flow({
        id: 'retry',
        initialFields: ['otp'],
        states: [
          { id: 'start' },
          {
            id: 'verify',
            providedFields: ['otp'],
            actions: [{ id: 'submit', requiredFields: ['otp'] }],
          },
        ],
        edges: [{ from: 'start', to: 'verify', clearedFields: ['otp'] }],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([]);
  });

  it('flags a field cleared on return when no uncleared path reaches the later step', () => {
    const previous = revision([
      flow({
        id: 'wizard',
        states: [
          { id: 'start' },
          { id: 'details', providedFields: ['email'] },
          { id: 'back' },
          { id: 'send', actions: [{ id: 'deliver', requiredFields: ['email'] }] },
        ],
        edges: [
          { from: 'start', to: 'details' },
          { from: 'details', to: 'back' },
          { from: 'back', to: 'send' },
        ],
      }),
    ]);
    const head = revision([
      flow({
        id: 'wizard',
        states: [
          { id: 'start' },
          { id: 'details', providedFields: ['email'] },
          { id: 'back' },
          { id: 'send', actions: [{ id: 'deliver', requiredFields: ['email'] }] },
        ],
        edges: [
          { from: 'start', to: 'details' },
          { from: 'details', to: 'back', clearedFields: ['email'] },
          { from: 'back', to: 'send' },
        ],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([
      {
        code: 'required-input-unreachable',
        flowId: 'wizard',
        stateId: 'send',
        actionId: 'deliver',
        field: 'email',
        witnessPath: ['start', 'details', 'back', 'send'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves reachability across parallel edges when one edge does not clear the field', () => {
    const previous = revision([
      flow({
        id: 'parallel',
        states: [
          { id: 'start', providedFields: ['card'] },
          { id: 'pay', actions: [{ id: 'charge', requiredFields: ['card'] }] },
        ],
        edges: [{ from: 'start', to: 'pay' }],
      }),
    ]);
    const head = revision([
      flow({
        id: 'parallel',
        states: [
          { id: 'start', providedFields: ['card'] },
          { id: 'pay', actions: [{ id: 'charge', requiredFields: ['card'] }] },
        ],
        edges: [
          { from: 'start', to: 'pay', clearedFields: ['card'] },
          { from: 'start', to: 'pay' },
        ],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([]);
  });

  it('terminates on loops and handles fields provided inside or absent from loops', () => {
    const previous = revision([
      flow({
        id: 'looping',
        states: [
          { id: 'start' },
          { id: 'edit', actions: [{ id: 'save', requiredFields: [] }] },
          { id: 'review', actions: [{ id: 'approve', requiredFields: ['reason'] }] },
        ],
        edges: [
          { from: 'start', to: 'edit' },
          { from: 'edit', to: 'edit' },
          { from: 'edit', to: 'review' },
          { from: 'review', to: 'edit' },
        ],
      }),
    ]);
    const head = revision([
      flow({
        id: 'looping',
        states: [
          { id: 'start' },
          { id: 'edit', actions: [{ id: 'save', requiredFields: ['note'] }] },
          {
            id: 'review',
            providedFields: ['reason'],
            actions: [{ id: 'approve', requiredFields: ['reason'] }],
          },
        ],
        edges: [
          { from: 'start', to: 'edit' },
          { from: 'edit', to: 'edit' },
          { from: 'edit', to: 'review' },
          { from: 'review', to: 'edit' },
        ],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([
      {
        code: 'required-input-unreachable',
        flowId: 'looping',
        stateId: 'edit',
        actionId: 'save',
        field: 'note',
        witnessPath: ['start', 'edit'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unreachable steps', () => {
    const previous = revision([
      flow({
        id: 'unreachable',
        states: [
          { id: 'start' },
          { id: 'orphan', actions: [{ id: 'submit', requiredFields: [] }] },
        ],
        edges: [],
      }),
    ]);
    const head = revision([
      flow({
        id: 'unreachable',
        states: [
          { id: 'start' },
          { id: 'orphan', actions: [{ id: 'submit', requiredFields: ['secret'] }] },
        ],
        edges: [],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([]);
  });

  it('skips flows with unknown field inventories, incomplete status, or dangling edges', () => {
    const complete = flow({
      id: 'checkout',
      states: [{ id: 'start' }, { id: 'review', actions: [{ id: 'submit', requiredFields: [] }] }],
      edges: [{ from: 'start', to: 'review' }],
    });
    const brokenHead = flow({
      id: 'checkout',
      states: [
        { id: 'start' },
        { id: 'review', actions: [{ id: 'submit', requiredFields: ['taxId'] }] },
      ],
      edges: [{ from: 'start', to: 'review' }],
    });

    expect(
      compareJourneyRequiredInputDeadends({
        previous: revision([complete]),
        head: revision([{ ...brokenHead, fieldInventoryStatus: 'unknown' }]),
      }).findings,
    ).toEqual([]);
    expect(
      compareJourneyRequiredInputDeadends({
        previous: revision([{ ...complete, fieldInventoryStatus: 'unknown' }]),
        head: revision([brokenHead]),
      }).findings,
    ).toEqual([]);
    expect(
      compareJourneyRequiredInputDeadends({
        previous: revision([complete]),
        head: revision([{ ...brokenHead, status: 'incomplete' }]),
      }).findings,
    ).toEqual([]);
    expect(
      compareJourneyRequiredInputDeadends({
        previous: revision([complete]),
        head: revision([
          {
            ...brokenHead,
            edges: [
              { from: 'start', to: 'review' },
              { from: 'ghost', to: 'review' },
            ],
          },
        ]),
      }).findings,
    ).toEqual([]);
  });

  it('evaluates each required field independently without claiming combination satisfiability', () => {
    const previous = revision([
      flow({
        id: 'combo',
        states: [
          { id: 'start' },
          { id: 'left', providedFields: ['a'] },
          { id: 'right', providedFields: ['b'] },
          { id: 'submit', actions: [{ id: 'go', requiredFields: [] }] },
        ],
        edges: [
          { from: 'start', to: 'left' },
          { from: 'left', to: 'submit' },
          { from: 'start', to: 'right' },
          { from: 'right', to: 'submit' },
        ],
      }),
    ]);
    const head = revision([
      flow({
        id: 'combo',
        states: [
          { id: 'start' },
          { id: 'left', providedFields: ['a'] },
          { id: 'right', providedFields: ['b'] },
          { id: 'submit', actions: [{ id: 'go', requiredFields: ['a', 'b'] }] },
        ],
        edges: [
          { from: 'start', to: 'left' },
          { from: 'left', to: 'submit' },
          { from: 'start', to: 'right' },
          { from: 'right', to: 'submit' },
        ],
      }),
    ]);

    expect(compareJourneyRequiredInputDeadends({ previous, head }).findings).toEqual([]);
  });

  it('produces deterministic diagnostics independent of declaration order and does not mutate inputs', () => {
    const previous = revision([
      flow({
        id: 'beta',
        states: [{ id: 'start' }, { id: 'end', actions: [{ id: 'go', requiredFields: [] }] }],
        edges: [{ from: 'start', to: 'end' }],
      }),
      flow({
        id: 'alpha',
        states: [
          { id: 'start' },
          { id: 'mid-b' },
          { id: 'mid-a' },
          { id: 'end', actions: [{ id: 'go', requiredFields: [] }] },
        ],
        edges: [
          { from: 'start', to: 'mid-b' },
          { from: 'mid-b', to: 'end' },
          { from: 'start', to: 'mid-a' },
          { from: 'mid-a', to: 'end' },
        ],
      }),
    ]);
    const head = revision([
      flow({
        id: 'beta',
        states: [
          { id: 'start' },
          { id: 'end', actions: [{ id: 'go', requiredFields: ['zField', 'aField'] }] },
        ],
        edges: [{ from: 'start', to: 'end' }],
      }),
      flow({
        id: 'alpha',
        states: [
          { id: 'start' },
          { id: 'mid-b' },
          { id: 'mid-a' },
          { id: 'end', actions: [{ id: 'go', requiredFields: ['xField'] }] },
        ],
        edges: [
          { from: 'start', to: 'mid-b' },
          { from: 'mid-b', to: 'end' },
          { from: 'start', to: 'mid-a' },
          { from: 'mid-a', to: 'end' },
        ],
      }),
    ]);
    const reorderedHead = revision(
      [...head.flows].reverse().map((entry) => ({
        ...entry,
        states: [...entry.states].reverse(),
        edges: [...entry.edges].reverse(),
      })),
    );
    const snapshot = structuredClone({ previous, head });

    const first = compareJourneyRequiredInputDeadends({ previous, head });
    const second = compareJourneyRequiredInputDeadends({ previous, head: reorderedHead });

    expect(first).toEqual(second);
    expect({ previous, head }).toEqual(snapshot);
    expect(first.findings.map((f) => `${f.flowId}:${f.field}`)).toEqual([
      'alpha:xField',
      'beta:aField',
      'beta:zField',
    ]);
    expect(first.findings[0]?.witnessPath).toEqual(['start', 'mid-a', 'end']);
  });

  it('keeps the final flow finding when many flows exceed the combined traversal budget', () => {
    const makeFlow = (index: number, addNewField = false): JourneyRequiredInputFlow => {
      const states = Array.from({ length: 50 }, (_, stateIndex) => ({
        id: `s${stateIndex}`,
        ...(stateIndex < 30
          ? { actions: [{ id: 'check', requiredFields: [`field${stateIndex}`] }] }
          : {}),
      }));
      if (addNewField) {
        states[49] = {
          id: 's49',
          actions: [{ id: 'last', requiredFields: ['NEW'] }],
        };
      }
      return flow({
        id: `flow${String(index).padStart(3, '0')}`,
        startStateId: 's0',
        states,
        edges: Array.from({ length: 49 }, (_, edgeIndex) => ({
          from: `s${edgeIndex}`,
          to: `s${edgeIndex + 1}`,
        })),
      });
    };
    const previous = revision(Array.from({ length: 100 }, (_, index) => makeFlow(index)));
    const head = revision(Array.from({ length: 100 }, (_, index) => makeFlow(index, index === 99)));

    expect(
      compareJourneyRequiredInputDeadends({ previous, head }).findings.map(
        ({ flowId, field }) => `${flowId}:${field}`,
      ),
    ).toEqual(['flow099:NEW']);
  });

  it('rejects malformed, duplicate, and invalid source location inputs', () => {
    const empty = revision([]);
    const badInputs = [
      () =>
        compareJourneyRequiredInputDeadends(
          null as unknown as {
            previous: JourneyRequiredInputRevision;
            head: JourneyRequiredInputRevision;
          },
        ),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: { flows: 'bad' } as unknown as JourneyRequiredInputRevision,
        }),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: revision([flow({ id: 'dup' }), flow({ id: 'dup' })]),
        }),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: revision([flow({ id: 'f', status: 'partial' as 'complete' })]),
        }),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: revision([flow({ id: 'f', fieldInventoryStatus: 'partial' as 'complete' })]),
        }),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: revision([
            flow({
              id: 'f',
              states: [{ id: 'start', source: { path: '../escape.ts', line: 1 } }],
            }),
          ]),
        }),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: revision([
            flow({
              id: 'f',
              states: [{ id: 'start', providedFields: ['a', 'a'] }],
            }),
          ]),
        }),
      () =>
        compareJourneyRequiredInputDeadends({
          previous: empty,
          head: revision([
            flow({
              id: 'f',
              states: [{ id: 'start', actions: [{ id: 'go', requiredFields: [''] }] }],
            }),
          ]),
        }),
    ];

    for (const invoke of badInputs) {
      expect(invoke).toThrow('invalid normalized input');
    }
  });
});
