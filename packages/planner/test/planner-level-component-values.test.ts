import { describe, expect, it } from 'vitest';
import {
  compareLevelComponentReadback,
  proposeLevelComponentFieldValues,
  type ComponentAssignment,
  type LevelComponentFieldInput,
  type LevelComponentFieldObservation,
  type LevelComponentProjectInventory,
} from '../src/planner-level-component-values.js';

const projectId = 'project-alpha';

const baseInventory: LevelComponentProjectInventory = {
  projectId,
  complete: true,
  views: [
    { id: 'view-hierarchy', name: 'Hierarchy', settings: { layout: 'table' } },
    { id: 'view-customer', name: 'Customer View', settings: { filter: 'is:open' } },
  ],
  fields: [
    {
      id: 'field-level',
      name: 'Level',
      type: 'single_select',
      options: [
        { id: 'opt-level-program', name: 'Program' },
        { id: 'opt-level-epic', name: 'Epic' },
        { id: 'opt-level-feature', name: 'Feature' },
        { id: 'opt-level-task', name: 'Task' },
        { id: 'opt-level-customer', name: 'Customer Custom Level' },
      ],
    },
    {
      id: 'field-component',
      name: 'Component',
      type: 'single_select',
      options: [
        { id: 'opt-comp-planner', name: 'Planner' },
        { id: 'opt-comp-routing', name: 'Routing' },
        { id: 'opt-comp-program', name: 'Program' },
        { id: 'opt-comp-customer', name: 'Legacy Customer Component' },
      ],
    },
    {
      id: 'field-area',
      name: 'Area',
      type: 'single_select',
      options: [
        { id: 'opt-area-planner', name: 'Planner' },
        { id: 'opt-area-task', name: 'Task' },
      ],
    },
  ],
  items: [
    { id: 'item-90', issueKey: 'issue:prog-1' },
    { id: 'item-10', issueKey: 'issue:epic-1' },
    { id: 'item-50', issueKey: 'issue:feat-1' },
    { id: 'item-20', issueKey: 'issue:task-1' },
    { id: 'item-30', issueKey: 'issue:task-2' },
    { id: 'item-customer', issueKey: 'issue:customer-unrelated' },
  ],
};

const baseInput: LevelComponentFieldInput = {
  projectId,
  hierarchy: {
    scopeIssue: { id: 'prog-1', title: 'CompleteTech Planner Rollout' },
    releases: [{ id: 'm4', title: 'M4' }],
    candidates: [
      { id: 'task-2', title: 'Read back Project fields', level: 'task', parent: 'feat-1' },
      {
        id: 'feat-1',
        title: 'Project field proposals',
        level: 'feature',
        parent: 'epic-1',
        release: 'm4',
      },
      { id: 'epic-1', title: 'Planner writes', level: 'epic', parent: 'prog-1', release: 'm4' },
      {
        id: 'task-1',
        title: 'Propose Level and Component values',
        level: 'task',
        parent: 'feat-1',
        release: 'm4',
      },
    ],
  },
  componentAssignments: [
    { issueKey: 'issue:epic-1', components: ['Planner'] },
    { issueKey: 'issue:feat-1', components: ['Planner'] },
    { issueKey: 'issue:task-1', components: ['Routing'] },
  ],
  fields: {
    level: {
      name: 'Level',
      type: 'single_select',
      options: ['Program', 'Epic', 'Feature', 'Task'],
    },
    component: {
      name: 'Component',
      type: 'single_select',
      options: ['Planner', 'Routing', 'Program'],
    },
  },
};

const obs = (
  itemId: string,
  fieldId: string,
  value: string | readonly string[],
  obsProjectId = projectId,
): LevelComponentFieldObservation => ({
  projectId: obsProjectId,
  itemId,
  fieldId,
  value,
});

describe('Level and Component item proposals', () => {
  it('derives Level from buildPlanHierarchy including the Program issue and never guesses missing components', () => {
    const before = structuredClone({ baseInput, baseInventory });
    const result = proposeLevelComponentFieldValues(baseInput, baseInventory);

    expect(result).toEqual({
      status: 'ready',
      projectId,
      fields: {
        level: { fieldId: 'field-level', type: 'single_select' },
        component: { fieldId: 'field-component', type: 'single_select' },
      },
      proposals: [
        {
          issueKey: 'issue:epic-1',
          itemId: 'item-10',
          fieldName: 'Level',
          fieldId: 'field-level',
          value: 'opt-level-epic',
        },
        {
          issueKey: 'issue:epic-1',
          itemId: 'item-10',
          fieldName: 'Component',
          fieldId: 'field-component',
          value: 'opt-comp-planner',
        },
        {
          issueKey: 'issue:task-1',
          itemId: 'item-20',
          fieldName: 'Level',
          fieldId: 'field-level',
          value: 'opt-level-task',
        },
        {
          issueKey: 'issue:task-1',
          itemId: 'item-20',
          fieldName: 'Component',
          fieldId: 'field-component',
          value: 'opt-comp-routing',
        },
        {
          issueKey: 'issue:task-2',
          itemId: 'item-30',
          fieldName: 'Level',
          fieldId: 'field-level',
          value: 'opt-level-task',
        },
        {
          issueKey: 'issue:feat-1',
          itemId: 'item-50',
          fieldName: 'Level',
          fieldId: 'field-level',
          value: 'opt-level-feature',
        },
        {
          issueKey: 'issue:feat-1',
          itemId: 'item-50',
          fieldName: 'Component',
          fieldId: 'field-component',
          value: 'opt-comp-planner',
        },
        {
          issueKey: 'issue:prog-1',
          itemId: 'item-90',
          fieldName: 'Level',
          fieldId: 'field-level',
          value: 'opt-level-program',
        },
      ],
      unassignedComponentIssueKeys: ['issue:prog-1', 'issue:task-2'],
    });

    // Neither input nor inventory is mutated; unrelated items/fields/options/views remain preserved.
    expect({ baseInput, baseInventory }).toEqual(before);
  });

  it('produces identical proposals when item IDs, assignments, candidates, fields and options are shuffled', () => {
    const baseline = proposeLevelComponentFieldValues(baseInput, baseInventory);
    const shuffledInput: LevelComponentFieldInput = {
      ...baseInput,
      hierarchy: {
        ...baseInput.hierarchy,
        candidates: [...baseInput.hierarchy.candidates].reverse(),
      },
      componentAssignments: [...baseInput.componentAssignments].reverse(),
    };
    const shuffledInventory: LevelComponentProjectInventory = {
      ...baseInventory,
      fields: [...baseInventory.fields].reverse().map((field) => ({
        ...field,
        options: [...field.options].reverse(),
      })),
      items: [
        baseInventory.items[3]!,
        baseInventory.items[0]!,
        baseInventory.items[5]!,
        baseInventory.items[2]!,
        baseInventory.items[4]!,
        baseInventory.items[1]!,
      ],
    };

    expect(proposeLevelComponentFieldValues(shuffledInput, shuffledInventory)).toEqual(baseline);
  });

  it('keeps equal option labels isolated to their own field identities', () => {
    const sharedLabelInput: LevelComponentFieldInput = {
      ...baseInput,
      componentAssignments: [
        { issueKey: 'issue:prog-1', components: ['Program'] },
        { issueKey: 'issue:epic-1', components: ['Planner'] },
      ],
    };

    const result = proposeLevelComponentFieldValues(sharedLabelInput, baseInventory);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;

    const programProposals = result.proposals.filter((p) => p.issueKey === 'issue:prog-1');
    expect(programProposals).toEqual([
      {
        issueKey: 'issue:prog-1',
        itemId: 'item-90',
        fieldName: 'Level',
        fieldId: 'field-level',
        value: 'opt-level-program',
      },
      {
        issueKey: 'issue:prog-1',
        itemId: 'item-90',
        fieldName: 'Component',
        fieldId: 'field-component',
        value: 'opt-comp-program',
      },
    ]);

    const epicComponent = result.proposals.find(
      (p) => p.issueKey === 'issue:epic-1' && p.fieldName === 'Component',
    );
    expect(epicComponent?.value).toBe('opt-comp-planner');
    expect(epicComponent?.value).not.toBe('opt-area-planner');
  });

  it('supports custom exact Level labels, text fields and multi-select Component fields', () => {
    const multiTextInventory: LevelComponentProjectInventory = {
      ...baseInventory,
      fields: [
        {
          id: 'field-level-text',
          name: 'Level',
          type: 'text',
          options: [],
        },
        {
          id: 'field-comp-multi',
          name: 'Component',
          type: 'multi_select',
          options: [
            { id: 'opt-comp-z', name: 'Routing' },
            { id: 'opt-comp-a', name: 'Planner' },
          ],
        },
      ],
    };
    const customInput: LevelComponentFieldInput = {
      ...baseInput,
      componentAssignments: [
        { issueKey: 'issue:prog-1', components: [] },
        { issueKey: 'issue:epic-1', components: ['Routing', 'Planner'] },
      ],
      fields: {
        level: {
          name: 'Level',
          type: 'text',
          options: [],
          labels: {
            program: 'Initiative',
            epic: 'Epic',
            feature: 'Capability',
            task: 'Work Item',
          },
        },
        component: {
          name: 'Component',
          type: 'multi_select',
          options: ['Planner', 'Routing'],
        },
      },
    };

    const result = proposeLevelComponentFieldValues(customInput, multiTextInventory);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;

    expect(result.proposals).toContainEqual({
      issueKey: 'issue:prog-1',
      itemId: 'item-90',
      fieldName: 'Level',
      fieldId: 'field-level-text',
      value: 'Initiative',
    });
    expect(result.proposals).toContainEqual({
      issueKey: 'issue:prog-1',
      itemId: 'item-90',
      fieldName: 'Component',
      fieldId: 'field-comp-multi',
      value: [],
    });
    expect(result.proposals).toContainEqual({
      issueKey: 'issue:epic-1',
      itemId: 'item-10',
      fieldName: 'Component',
      fieldId: 'field-comp-multi',
      value: ['opt-comp-a', 'opt-comp-z'],
    });
  });

  it('supports a Program-only hierarchy, multi-select Level, and text Component', () => {
    const programOnlyInput: LevelComponentFieldInput = {
      projectId,
      hierarchy: {
        scopeIssue: { id: 'prog-1', title: 'Standalone Program' },
        releases: [],
        candidates: [],
      },
      componentAssignments: [{ issueKey: 'issue:prog-1', components: ['Platform Core'] }],
      fields: {
        level: {
          name: 'Level',
          type: 'multi_select',
          options: ['Program'],
        },
        component: {
          name: 'Component',
          type: 'text',
          options: [],
        },
      },
    };
    const programOnlyInventory: LevelComponentProjectInventory = {
      projectId,
      complete: true,
      views: [],
      fields: [
        {
          id: 'field-level-multi',
          name: 'Level',
          type: 'multi_select',
          options: [{ id: 'opt-level-program', name: 'Program' }],
        },
        {
          id: 'field-comp-text',
          name: 'Component',
          type: 'text',
          options: [],
        },
      ],
      items: [{ id: 'item-90', issueKey: 'issue:prog-1' }],
    };

    const result = proposeLevelComponentFieldValues(programOnlyInput, programOnlyInventory);
    expect(result).toEqual({
      status: 'ready',
      projectId,
      fields: {
        level: { fieldId: 'field-level-multi', type: 'multi_select' },
        component: { fieldId: 'field-comp-text', type: 'text' },
      },
      proposals: [
        {
          issueKey: 'issue:prog-1',
          itemId: 'item-90',
          fieldName: 'Level',
          fieldId: 'field-level-multi',
          value: ['opt-level-program'],
        },
        {
          issueKey: 'issue:prog-1',
          itemId: 'item-90',
          fieldName: 'Component',
          fieldId: 'field-comp-text',
          value: 'Platform Core',
        },
      ],
      unassignedComponentIssueKeys: [],
    });
  });

  it('rejects invalid hierarchies and invalid supplied field definitions before proposing', () => {
    expect(() =>
      proposeLevelComponentFieldValues(
        {
          ...baseInput,
          hierarchy: {
            ...baseInput.hierarchy,
            candidates: [
              {
                id: 'bad-task',
                title: 'Direct task under program',
                level: 'task',
                parent: 'prog-1',
              },
            ],
          },
          componentAssignments: [],
        },
        baseInventory,
      ),
    ).toThrow(/parent level/i);

    expect(() =>
      proposeLevelComponentFieldValues(
        {
          ...baseInput,
          fields: {
            ...baseInput.fields,
            level: {
              name: 'Level',
              type: 'single_select',
              options: ['Program', 'Epic', 'Feature'],
            },
          },
        },
        baseInventory,
      ),
    ).toThrow(/expected option/i);

    expect(() =>
      proposeLevelComponentFieldValues(
        {
          ...baseInput,
          fields: {
            ...baseInput.fields,
            component: {
              name: 'Component',
              type: 'text',
              options: ['Planner'],
            },
          },
        },
        baseInventory,
      ),
    ).toThrow(/cannot have options/i);
  });

  it('returns unresolved instead of a usable proposal when fields, options, types or items are missing or mismatched', () => {
    // Missing Level and Component fields: never creates fields implicitly.
    const missingFields = proposeLevelComponentFieldValues(baseInput, {
      ...baseInventory,
      fields: [baseInventory.fields[2]!],
    });
    expect(missingFields).toEqual({
      status: 'unresolved',
      projectId,
      issues: [
        { kind: 'missing_field', fieldName: 'Level' },
        { kind: 'missing_field', fieldName: 'Component' },
      ],
      unassignedComponentIssueKeys: ['issue:prog-1', 'issue:task-2'],
    });
    expect('proposals' in missingFields).toBe(false);

    // Type conflict on existing field preserves existing field without proposing writes.
    const typeConflict = proposeLevelComponentFieldValues(baseInput, {
      ...baseInventory,
      fields: [
        { ...baseInventory.fields[0]!, type: 'text', options: [] },
        baseInventory.fields[1]!,
      ],
    });
    expect(typeConflict).toEqual({
      status: 'unresolved',
      projectId,
      issues: [
        {
          kind: 'field_type_conflict',
          fieldName: 'Level',
          fieldId: 'field-level',
          expectedType: 'single_select',
          actualType: 'text',
        },
      ],
      unassignedComponentIssueKeys: ['issue:prog-1', 'issue:task-2'],
    });

    // Missing options (including exact case mismatch like 'task' vs 'Task') and missing item identity.
    const missingOptionsAndItem = proposeLevelComponentFieldValues(baseInput, {
      ...baseInventory,
      fields: [
        {
          ...baseInventory.fields[0]!,
          options: [
            { id: 'opt-level-program', name: 'Program' },
            { id: 'opt-level-epic', name: 'Epic' },
            { id: 'opt-level-feature', name: 'Feature' },
            { id: 'opt-level-task-lower', name: 'task' },
          ],
        },
        {
          ...baseInventory.fields[1]!,
          options: [{ id: 'opt-comp-planner', name: 'Planner' }],
        },
      ],
      items: baseInventory.items.filter((item) => item.issueKey !== 'issue:task-2'),
    });
    expect(missingOptionsAndItem).toEqual({
      status: 'unresolved',
      projectId,
      issues: [
        {
          kind: 'missing_option',
          fieldName: 'Level',
          fieldId: 'field-level',
          optionName: 'Task',
        },
        {
          kind: 'missing_option',
          fieldName: 'Component',
          fieldId: 'field-component',
          optionName: 'Routing',
        },
        { kind: 'missing_item', issueKey: 'issue:task-2' },
      ],
      unassignedComponentIssueKeys: ['issue:prog-1', 'issue:task-2'],
    });
  });

  it('rejects ambiguous options, duplicate fields, duplicate IDs and ambiguous item identities', () => {
    const levelField = baseInventory.fields[0]!;
    const componentField = baseInventory.fields[1]!;

    const ambiguousInventories: LevelComponentProjectInventory[] = [
      // Duplicate option label within the same field (ambiguous option).
      {
        ...baseInventory,
        fields: [
          levelField,
          {
            ...componentField,
            options: [...componentField.options, { id: 'opt-comp-planner-dup', name: 'Planner' }],
          },
        ],
      },
      // Duplicate field name.
      {
        ...baseInventory,
        fields: [levelField, { ...levelField, id: 'field-level-dup', options: [] }, componentField],
      },
      // Reused option ID across two fields.
      {
        ...baseInventory,
        fields: [
          levelField,
          {
            ...componentField,
            options: [
              { id: 'opt-level-program', name: 'Planner' },
              { id: 'opt-comp-routing', name: 'Routing' },
            ],
          },
        ],
      },
      // Duplicate issueKey in inventory items.
      {
        ...baseInventory,
        items: [...baseInventory.items, { id: 'item-99', issueKey: 'issue:prog-1' }],
      },
      // Item ID colliding with projectId.
      {
        ...baseInventory,
        items: [...baseInventory.items, { id: projectId, issueKey: 'issue:other' }],
      },
    ];

    for (const invalidInventory of ambiguousInventories) {
      expect(() => proposeLevelComponentFieldValues(baseInput, invalidInventory)).toThrow();
    }
  });

  it('rejects unknown issue keys, duplicate or invalid component assignments and cross-project or incomplete inputs', () => {
    const badInputs: LevelComponentFieldInput[] = [
      // Unknown issue key in explicit component assignments.
      {
        ...baseInput,
        componentAssignments: [
          ...baseInput.componentAssignments,
          { issueKey: 'issue:does-not-exist', components: ['Planner'] },
        ],
      },
      // Duplicate component assignment for the same issue key.
      {
        ...baseInput,
        componentAssignments: [
          ...baseInput.componentAssignments,
          { issueKey: 'issue:epic-1', components: ['Routing'] },
        ],
      },
      // Multiple components for a single_select field.
      {
        ...baseInput,
        componentAssignments: [{ issueKey: 'issue:epic-1', components: ['Planner', 'Routing'] }],
      },
      // Empty components list for a single_select field.
      {
        ...baseInput,
        componentAssignments: [{ issueKey: 'issue:epic-1', components: [] }],
      },
      // Component value not present in supplied Component field definition options.
      {
        ...baseInput,
        componentAssignments: [{ issueKey: 'issue:epic-1', components: ['Undeclared'] }],
      },
      // Ambiguous duplicate labels on Level field definition.
      {
        ...baseInput,
        fields: {
          ...baseInput.fields,
          level: {
            ...baseInput.fields.level,
            labels: { program: 'Program', epic: 'Same', feature: 'Same', task: 'Task' },
          },
        },
      },
    ];

    for (const badInput of badInputs) {
      expect(() => proposeLevelComponentFieldValues(badInput, baseInventory)).toThrow();
    }

    // Cross-project inventory and incomplete inventory are rejected.
    expect(() =>
      proposeLevelComponentFieldValues(baseInput, {
        ...baseInventory,
        projectId: 'project-other',
      }),
    ).toThrow(/Project inventory binding/i);

    expect(() =>
      proposeLevelComponentFieldValues(baseInput, {
        ...baseInventory,
        complete: false,
      } as unknown as LevelComponentProjectInventory),
    ).toThrow(/Project inventory binding/i);

    // Cross-project item inside inventory items is rejected.
    expect(() =>
      proposeLevelComponentFieldValues(baseInput, {
        ...baseInventory,
        items: [
          { id: 'item-90', issueKey: 'issue:prog-1', projectId: 'project-other' },
          ...baseInventory.items.slice(1),
        ],
      }),
    ).toThrow(/cross-project/i);

    // Duplicate component values inside one assignment are rejected.
    const dupComponent: ComponentAssignment = {
      issueKey: 'issue:epic-1',
      components: ['Planner', 'Planner'],
    };
    expect(() =>
      proposeLevelComponentFieldValues(
        {
          ...baseInput,
          fields: {
            ...baseInput.fields,
            component: { ...baseInput.fields.component, type: 'multi_select' },
          },
          componentAssignments: [dupComponent],
        },
        {
          ...baseInventory,
          fields: baseInventory.fields.map((f) =>
            f.name === 'Component' ? { ...f, type: 'multi_select' } : f,
          ),
        },
      ),
    ).toThrow();
  });
});

describe('Level and Component readback comparison', () => {
  const fullMatchingObservations: LevelComponentFieldObservation[] = [
    obs('item-90', 'field-level', 'opt-level-program'),
    obs('item-10', 'field-level', 'opt-level-epic'),
    obs('item-10', 'field-component', 'opt-comp-planner'),
    obs('item-50', 'field-level', 'opt-level-feature'),
    obs('item-50', 'field-component', 'opt-comp-planner'),
    obs('item-20', 'field-level', 'opt-level-task'),
    obs('item-20', 'field-component', 'opt-comp-routing'),
    obs('item-30', 'field-level', 'opt-level-task'),
  ];

  it('verifies all proposed Level and Component items when readback matches exact observed IDs', () => {
    const result = compareLevelComponentReadback(
      baseInput,
      baseInventory,
      [...fullMatchingObservations].reverse(),
    );

    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.complete).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.pendingEntries).toEqual([]);
    expect(result.mismatchedEntries).toEqual([]);
    expect(result.verifiedEntries).toHaveLength(8);
    expect(result.unassignedComponentIssueKeys).toEqual(['issue:prog-1', 'issue:task-2']);
  });

  it('identifies mismatched and pending items separately', () => {
    const result = compareLevelComponentReadback(baseInput, baseInventory, [
      // Program Level matches
      obs('item-90', 'field-level', 'opt-level-program'),
      // Epic Level matches, Epic Component mismatched (wrong option ID from Area field)
      obs('item-10', 'field-level', 'opt-level-epic'),
      obs('item-10', 'field-component', 'opt-area-planner'),
      // Task 1 Level mismatched, Task 1 Component matches
      obs('item-20', 'field-level', 'opt-level-feature'),
      obs('item-20', 'field-component', 'opt-comp-routing'),
      // Feature 1 Level/Component and Task 2 Level are omitted -> pending
    ]);

    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.complete).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.verifiedEntries.map((e) => `${e.issueKey}:${e.fieldName}`)).toEqual([
      'issue:epic-1:Level',
      'issue:task-1:Component',
      'issue:prog-1:Level',
    ]);
    expect(result.mismatchedEntries).toEqual([
      {
        issueKey: 'issue:epic-1',
        itemId: 'item-10',
        fieldName: 'Component',
        fieldId: 'field-component',
        status: 'mismatch',
        expected: 'opt-comp-planner',
        observed: 'opt-area-planner',
      },
      {
        issueKey: 'issue:task-1',
        itemId: 'item-20',
        fieldName: 'Level',
        fieldId: 'field-level',
        status: 'mismatch',
        expected: 'opt-level-task',
        observed: 'opt-level-feature',
      },
    ]);
    expect(result.pendingEntries).toEqual([
      {
        issueKey: 'issue:task-2',
        itemId: 'item-30',
        fieldName: 'Level',
        fieldId: 'field-level',
        status: 'pending',
        expected: 'opt-level-task',
      },
      {
        issueKey: 'issue:feat-1',
        itemId: 'item-50',
        fieldName: 'Level',
        fieldId: 'field-level',
        status: 'pending',
        expected: 'opt-level-feature',
      },
      {
        issueKey: 'issue:feat-1',
        itemId: 'item-50',
        fieldName: 'Component',
        fieldId: 'field-component',
        status: 'pending',
        expected: 'opt-comp-planner',
      },
    ]);
  });

  it('compares multi-select values independent of order and distinguishes confirmed empty from pending', () => {
    const multiInventory: LevelComponentProjectInventory = {
      ...baseInventory,
      fields: baseInventory.fields.map((f) =>
        f.name === 'Component' ? { ...f, type: 'multi_select' } : f,
      ),
    };
    const multiInput: LevelComponentFieldInput = {
      ...baseInput,
      fields: {
        ...baseInput.fields,
        component: { ...baseInput.fields.component, type: 'multi_select' },
      },
      componentAssignments: [
        { issueKey: 'issue:prog-1', components: [] },
        { issueKey: 'issue:epic-1', components: ['Routing', 'Planner'] },
        { issueKey: 'issue:feat-1', components: [] },
      ],
    };

    const result = compareLevelComponentReadback(multiInput, multiInventory, [
      obs('item-90', 'field-level', 'opt-level-program'),
      obs('item-90', 'field-component', []),
      obs('item-10', 'field-level', 'opt-level-epic'),
      obs('item-10', 'field-component', ['opt-comp-routing', 'opt-comp-planner']),
      obs('item-50', 'field-level', 'opt-level-feature'),
      // item-50 Component omitted -> pending even though expected is []
      obs('item-20', 'field-level', 'opt-level-task'),
      obs('item-30', 'field-level', 'opt-level-task'),
    ]);

    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.complete).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.mismatchedEntries).toEqual([]);
    expect(result.pendingEntries).toEqual([
      {
        issueKey: 'issue:feat-1',
        itemId: 'item-50',
        fieldName: 'Component',
        fieldId: 'field-component',
        status: 'pending',
        expected: [],
      },
    ]);
    expect(result.verifiedEntries).toContainEqual({
      issueKey: 'issue:prog-1',
      itemId: 'item-90',
      fieldName: 'Component',
      fieldId: 'field-component',
      status: 'verified',
      expected: [],
      observed: [],
    });
    expect(result.verifiedEntries).toContainEqual({
      issueKey: 'issue:epic-1',
      itemId: 'item-10',
      fieldName: 'Component',
      fieldId: 'field-component',
      status: 'verified',
      expected: ['opt-comp-planner', 'opt-comp-routing'],
      observed: ['opt-comp-planner', 'opt-comp-routing'],
    });
  });

  it('propagates unresolved configuration without claiming verified readback and still rejects cross-project observations', () => {
    const missingComponentInventory = { ...baseInventory, fields: [baseInventory.fields[0]!] };
    const result = compareLevelComponentReadback(baseInput, missingComponentInventory, []);
    expect(result).toEqual({
      status: 'unresolved',
      projectId,
      issues: [{ kind: 'missing_field', fieldName: 'Component' }],
      unassignedComponentIssueKeys: ['issue:prog-1', 'issue:task-2'],
    });

    expect(() =>
      compareLevelComponentReadback(baseInput, missingComponentInventory, [
        obs('item-90', 'field-level', 'opt-level-program', 'project-other'),
      ]),
    ).toThrow(/cross-project/i);
  });

  it('reports unusual observed text and shape mismatches without hiding verified items', () => {
    const textInventory: LevelComponentProjectInventory = {
      ...baseInventory,
      fields: [
        { id: 'field-level-text', name: 'Level', type: 'text', options: [] },
        { id: 'field-comp-text', name: 'Component', type: 'text', options: [] },
      ],
    };
    const textInput: LevelComponentFieldInput = {
      ...baseInput,
      componentAssignments: [{ issueKey: 'issue:epic-1', components: ['Planner'] }],
      fields: {
        level: { name: 'Level', type: 'text', options: [] },
        component: { name: 'Component', type: 'text', options: [] },
      },
    };

    for (const unusual of ['Program ', '', 'x'.repeat(257)]) {
      const result = compareLevelComponentReadback(textInput, textInventory, [
        obs('item-90', 'field-level-text', unusual),
        obs('item-10', 'field-level-text', 'Epic'),
        obs('item-10', 'field-comp-text', 'Planner'),
        obs('item-50', 'field-level-text', 'Feature'),
        obs('item-20', 'field-level-text', 'Task'),
        obs('item-30', 'field-level-text', 'Task'),
      ]);
      expect(result.status).toBe('ready');
      if (result.status !== 'ready') return;
      expect(result.complete).toBe(true);
      expect(result.verified).toBe(false);
      expect(result.verifiedEntries).toHaveLength(5);
      expect(result.mismatchedEntries).toEqual([
        {
          issueKey: 'issue:prog-1',
          itemId: 'item-90',
          fieldName: 'Level',
          fieldId: 'field-level-text',
          status: 'mismatch',
          expected: 'Program',
          observed: unusual,
        },
      ]);
    }
  });

  it('rejects cross-project, duplicate, unknown-item, stale-field and duplicate-option readback observations', () => {
    // Cross-project readback observation
    expect(() =>
      compareLevelComponentReadback(baseInput, baseInventory, [
        obs('item-90', 'field-level', 'opt-level-program', 'project-other'),
      ]),
    ).toThrow(/cross-project/i);

    // Unknown item in readback
    expect(() =>
      compareLevelComponentReadback(baseInput, baseInventory, [
        obs('item-unknown', 'field-level', 'opt-level-program'),
      ]),
    ).toThrow(/unknown item/i);

    // Stale or recreated field ID
    expect(() =>
      compareLevelComponentReadback(baseInput, baseInventory, [
        obs('item-90', 'field-level-recreated', 'opt-level-program'),
      ]),
    ).toThrow(/stale|unexpected field/i);

    // Duplicate observation for the same item and field
    expect(() =>
      compareLevelComponentReadback(baseInput, baseInventory, [
        obs('item-90', 'field-level', 'opt-level-program'),
        obs('item-90', 'field-level', 'opt-level-program'),
      ]),
    ).toThrow(/duplicate/i);

    // Observation for Component on an issue that had no approved Component proposal
    expect(() =>
      compareLevelComponentReadback(baseInput, baseInventory, [
        obs('item-90', 'field-component', 'opt-comp-planner'),
      ]),
    ).toThrow(/unassigned/i);

    // Duplicate observed options in a multi-select value
    expect(() =>
      compareLevelComponentReadback(baseInput, baseInventory, [
        obs('item-10', 'field-component', ['opt-comp-planner', 'opt-comp-planner']),
      ]),
    ).toThrow(/duplicate observed option/i);
  });
});
