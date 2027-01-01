import { describe, expect, it } from 'vitest';
import {
  JOURNEY_DRAFT_RESUME_TARGET_VERSION,
  compareJourneyDraftResumeTargets,
  type JourneyDraftResumeFlow,
  type JourneyDraftResumeRevision,
} from '../src/journey-draft-resume-target.js';

const flow = (
  overrides: Partial<JourneyDraftResumeFlow> & Pick<JourneyDraftResumeFlow, 'id'>,
): JourneyDraftResumeFlow => ({
  status: 'complete',
  inventoryStatus: 'complete',
  states: [],
  checkpoints: [],
  ...overrides,
});

const revision = (flows: readonly JourneyDraftResumeFlow[]): JourneyDraftResumeRevision => ({
  flows,
});

describe('journey draft resume targets', () => {
  it('flags swapped checkpoint destinations when a retained draft lacks required inputs', () => {
    const previous = revision([
      flow({
        id: 'onboarding',
        states: [
          { id: 'step_account', requiredFields: [] },
          { id: 'step_profile', requiredFields: ['displayName'] },
          { id: 'step_billing', requiredFields: ['displayName', 'taxId'] },
        ],
        checkpoints: [
          {
            id: 'cp_after_account',
            draftVersion: 'v1',
            saveStateId: 'step_account',
            savedFields: ['displayName'],
            restoreStateId: 'step_profile',
          },
          {
            id: 'cp_after_profile',
            draftVersion: 'v1',
            saveStateId: 'step_profile',
            savedFields: ['displayName', 'taxId'],
            restoreStateId: 'step_billing',
          },
        ],
      }),
    ]);

    const head = revision([
      flow({
        id: 'onboarding',
        states: [
          { id: 'step_account', requiredFields: [] },
          { id: 'step_profile', requiredFields: ['displayName'] },
          { id: 'step_billing', requiredFields: ['displayName', 'taxId'] },
        ],
        checkpoints: [
          {
            id: 'cp_after_account',
            draftVersion: 'v1',
            saveStateId: 'step_account',
            savedFields: ['displayName'],
            restoreStateId: 'step_billing',
            source: { path: 'apps/web/onboarding.tsx', line: 84, column: 5 },
          },
          {
            id: 'cp_after_profile',
            draftVersion: 'v1',
            saveStateId: 'step_profile',
            savedFields: ['displayName', 'taxId'],
            restoreStateId: 'step_profile',
          },
        ],
      }),
    ]);

    expect(compareJourneyDraftResumeTargets({ previous, head })).toEqual({
      version: JOURNEY_DRAFT_RESUME_TARGET_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [
        {
          code: 'draft-resume-missing-required-inputs',
          flowId: 'onboarding',
          draftVersion: 'v1',
          checkpointId: 'cp_after_account',
          saveStateId: 'step_account',
          restoredStateId: 'step_billing',
          missingFields: ['taxId'],
          witness: {
            saveStateId: 'step_account',
            restoredStateId: 'step_billing',
            missingFields: ['taxId'],
          },
          source: { path: 'apps/web/onboarding.tsx', line: 84, column: 5 },
          evidenceLevel: 'model_inferred',
        },
      ],
      inconclusive: [],
    });
  });

  it('flags when an optional field becomes required on the restored destination', () => {
    const previous = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'contact', requiredFields: [] },
          { id: 'review', requiredFields: ['email'] },
        ],
        checkpoints: [
          {
            id: 'cp_contact',
            draftVersion: 'v2',
            saveStateId: 'contact',
            savedFields: ['email'],
            restoreStateId: 'review',
          },
        ],
      }),
    ]);

    const head = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'contact', requiredFields: [] },
          { id: 'review', requiredFields: ['email', 'postalCode', 'country'] },
        ],
        checkpoints: [
          {
            id: 'cp_contact',
            draftVersion: 'v2',
            saveStateId: 'contact',
            // Even if new drafts in head save these fields, retained drafts from previous did not.
            savedFields: ['email', 'postalCode', 'country'],
            restoreStateId: 'review',
          },
        ],
      }),
    ]);

    const result = compareJourneyDraftResumeTargets({ previous, head });
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'draft-resume-missing-required-inputs',
        flowId: 'checkout',
        draftVersion: 'v2',
        checkpointId: 'cp_contact',
        saveStateId: 'contact',
        restoredStateId: 'review',
        missingFields: ['country', 'postalCode'],
        witness: {
          saveStateId: 'contact',
          restoredStateId: 'review',
          missingFields: ['country', 'postalCode'],
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accepts a retained checkpoint when an explicit migration supplies the newly required field', () => {
    const previous = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'contact', requiredFields: [] },
          { id: 'review', requiredFields: ['email'] },
        ],
        checkpoints: [
          {
            id: 'cp_contact',
            draftVersion: 'v1',
            saveStateId: 'contact',
            savedFields: ['email'],
            restoreStateId: 'review',
          },
        ],
      }),
    ]);

    const head = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'contact', requiredFields: [] },
          { id: 'review', requiredFields: ['email', 'currency'] },
        ],
        checkpoints: [
          {
            id: 'cp_contact',
            draftVersion: 'v1',
            saveStateId: 'contact',
            savedFields: ['email'],
            restoreStateId: 'review',
            migratedFields: ['currency'],
          },
        ],
      }),
    ]);

    expect(compareJourneyDraftResumeTargets({ previous, head })).toEqual({
      version: JOURNEY_DRAFT_RESUME_TARGET_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [],
    });
  });

  it('scopes saved fields strictly to the same flow and draft version', () => {
    const previous = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'start', requiredFields: [] },
          { id: 'confirm', requiredFields: ['email'] },
        ],
        checkpoints: [
          {
            id: 'cp_1',
            draftVersion: 'v1',
            saveStateId: 'start',
            savedFields: ['email'],
            restoreStateId: 'confirm',
          },
          {
            id: 'cp_1',
            draftVersion: 'v2',
            saveStateId: 'start',
            savedFields: ['email', 'region'],
            restoreStateId: 'confirm',
          },
        ],
      }),
      flow({
        id: 'signup',
        states: [
          { id: 'start', requiredFields: [] },
          { id: 'confirm', requiredFields: ['email', 'region'] },
        ],
        checkpoints: [
          {
            id: 'cp_1',
            draftVersion: 'v1',
            saveStateId: 'start',
            savedFields: ['email', 'region'],
            restoreStateId: 'confirm',
          },
        ],
      }),
    ]);

    const head = revision([
      flow({
        id: 'checkout',
        states: [
          { id: 'start', requiredFields: [] },
          { id: 'confirm', requiredFields: ['email', 'region'] },
        ],
        checkpoints: [
          {
            id: 'cp_1',
            draftVersion: 'v1',
            saveStateId: 'start',
            savedFields: ['email'],
            restoreStateId: 'confirm',
          },
          {
            id: 'cp_1',
            draftVersion: 'v2',
            saveStateId: 'start',
            savedFields: ['email', 'region'],
            restoreStateId: 'confirm',
          },
        ],
      }),
      flow({
        id: 'signup',
        states: [
          { id: 'start', requiredFields: [] },
          { id: 'confirm', requiredFields: ['email', 'region'] },
        ],
        checkpoints: [
          {
            id: 'cp_1',
            draftVersion: 'v1',
            saveStateId: 'start',
            savedFields: ['email', 'region'],
            restoreStateId: 'confirm',
          },
        ],
      }),
    ]);

    const result = compareJourneyDraftResumeTargets({ previous, head });
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'draft-resume-missing-required-inputs',
        flowId: 'checkout',
        draftVersion: 'v1',
        checkpointId: 'cp_1',
        saveStateId: 'start',
        restoredStateId: 'confirm',
        missingFields: ['region'],
        witness: {
          saveStateId: 'start',
          restoredStateId: 'confirm',
          missingFields: ['region'],
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports incomplete inventories and non-complete flows as inconclusive without false findings', () => {
    const previous = revision([
      flow({
        id: 'unknown_inventory',
        inventoryStatus: 'unknown',
        states: [
          { id: 's1', requiredFields: [] },
          { id: 's2', requiredFields: ['a'] },
        ],
        checkpoints: [
          {
            id: 'cp1',
            draftVersion: 'v1',
            saveStateId: 's1',
            savedFields: [],
            restoreStateId: 's2',
          },
        ],
      }),
      flow({
        id: 'ambiguous_flow',
        status: 'ambiguous',
        states: [{ id: 's1' }],
        checkpoints: [],
      }),
      flow({
        id: 'missing_saved',
        states: [
          { id: 's1', requiredFields: [] },
          { id: 's2', requiredFields: [] },
        ],
        checkpoints: [
          {
            id: 'cp_no_fields',
            draftVersion: 'v1',
            saveStateId: 's1',
            restoreStateId: 's2',
          },
        ],
      }),
      flow({
        id: 'only_in_previous',
        states: [{ id: 's1' }],
        checkpoints: [],
      }),
    ]);

    const head = revision([
      flow({
        id: 'unknown_inventory',
        inventoryStatus: 'complete',
        states: [
          { id: 's1', requiredFields: [] },
          { id: 's2', requiredFields: ['a', 'b'] },
        ],
        checkpoints: [
          {
            id: 'cp1',
            draftVersion: 'v1',
            saveStateId: 's1',
            savedFields: [],
            restoreStateId: 's2',
          },
        ],
      }),
      flow({
        id: 'ambiguous_flow',
        status: 'complete',
        states: [{ id: 's1' }],
        checkpoints: [],
      }),
      flow({
        id: 'missing_saved',
        states: [
          { id: 's1', requiredFields: [] },
          { id: 's2', requiredFields: ['needed'] },
        ],
        checkpoints: [
          {
            id: 'cp_no_fields',
            draftVersion: 'v1',
            saveStateId: 's1',
            savedFields: [],
            restoreStateId: 's2',
          },
        ],
      }),
    ]);

    const result = compareJourneyDraftResumeTargets({ previous, head });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        flowId: 'ambiguous_flow',
        reason: 'incomplete-flow',
        evidenceLevel: 'model_inferred',
      },
      {
        flowId: 'missing_saved',
        draftVersion: 'v1',
        checkpointId: 'cp_no_fields',
        reason: 'missing-saved-fields',
        evidenceLevel: 'model_inferred',
      },
      {
        flowId: 'only_in_previous',
        reason: 'missing-flow',
        evidenceLevel: 'model_inferred',
      },
      {
        flowId: 'unknown_inventory',
        reason: 'incomplete-inventory',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not re-report fields that were already missing in previous', () => {
    const previous = revision([
      flow({
        id: 'billing',
        states: [
          { id: 'step1', requiredFields: [] },
          { id: 'step2', requiredFields: ['legacyMissing'] },
        ],
        checkpoints: [
          {
            id: 'cp1',
            draftVersion: 'v1',
            saveStateId: 'step1',
            savedFields: [],
            restoreStateId: 'step2',
          },
        ],
      }),
    ]);

    const head = revision([
      flow({
        id: 'billing',
        states: [
          { id: 'step1', requiredFields: [] },
          { id: 'step2', requiredFields: ['legacyMissing', 'newMissing'] },
        ],
        checkpoints: [
          {
            id: 'cp1',
            draftVersion: 'v1',
            saveStateId: 'step1',
            savedFields: [],
            restoreStateId: 'step2',
          },
        ],
      }),
    ]);

    const result = compareJourneyDraftResumeTargets({ previous, head });
    expect(result.findings).toEqual([
      {
        code: 'draft-resume-missing-required-inputs',
        flowId: 'billing',
        draftVersion: 'v1',
        checkpointId: 'cp1',
        saveStateId: 'step1',
        restoredStateId: 'step2',
        missingFields: ['newMissing'],
        witness: {
          saveStateId: 'step1',
          restoredStateId: 'step2',
          missingFields: ['newMissing'],
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects duplicate identifiers, invalid paths, and malformed inputs', () => {
    expect(() =>
      compareJourneyDraftResumeTargets({
        previous: revision([
          flow({
            id: 'dup_cp',
            states: [{ id: 's1' }],
            checkpoints: [
              { id: 'c1', draftVersion: 'v1', saveStateId: 's1', restoreStateId: 's1' },
              { id: 'c1', draftVersion: 'v1', saveStateId: 's1', restoreStateId: 's1' },
            ],
          }),
        ]),
        head: revision([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareJourneyDraftResumeTargets({
        previous: revision([
          flow({
            id: 'bad_source',
            states: [{ id: 's1', source: { path: '../secret.ts', line: 1 } }],
            checkpoints: [],
          }),
        ]),
        head: revision([]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('records incompatible checkpoint origins and missing states as inconclusive', () => {
    const previous = revision([
      flow({
        id: 'wizard',
        states: [
          { id: 's1', requiredFields: [] },
          { id: 's2', requiredFields: [] },
        ],
        checkpoints: [
          {
            id: 'moved_save',
            draftVersion: 'v1',
            saveStateId: 's1',
            savedFields: [],
            restoreStateId: 's2',
          },
          {
            id: 'dangling_dest',
            draftVersion: 'v1',
            saveStateId: 's1',
            savedFields: [],
            restoreStateId: 's2',
          },
        ],
      }),
    ]);

    const head = revision([
      flow({
        id: 'wizard',
        states: [
          { id: 's1', requiredFields: [] },
          { id: 's2', requiredFields: ['x'] },
        ],
        checkpoints: [
          {
            id: 'moved_save',
            draftVersion: 'v1',
            saveStateId: 's2',
            savedFields: [],
            restoreStateId: 's2',
          },
          {
            id: 'dangling_dest',
            draftVersion: 'v1',
            saveStateId: 's1',
            savedFields: [],
            restoreStateId: 'missing_state',
          },
        ],
      }),
    ]);

    const result = compareJourneyDraftResumeTargets({ previous, head });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        flowId: 'wizard',
        draftVersion: 'v1',
        checkpointId: 'dangling_dest',
        reason: 'missing-state',
        evidenceLevel: 'model_inferred',
      },
      {
        flowId: 'wizard',
        draftVersion: 'v1',
        checkpointId: 'moved_save',
        reason: 'incompatible-checkpoint-origin',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });
});
