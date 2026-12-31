import { describe, expect, it } from 'vitest';
import { buildTriagedPlan } from '../src/triaged-plan.js';
import {
  proposeProjectTriageValues,
  type ProjectTriageValuesInput,
} from '../src/project-triage-values.js';
import type { ProjectInventory } from '../src/project-additions.js';

const plan = buildTriagedPlan({
  hierarchy: { scopeIssue: { id: 'scope', title: 'Scope' }, releases: [], candidates: [] },
  triage: [
    {
      key: 'issue:scope',
      priority: 'P1',
      readiness: 'Blocked',
      readinessNote: '  waiting as supplied  ',
      size: 'S',
      blockedBy: [],
    },
  ],
  requirements: [],
  taskMappings: [],
  coverageTasks: [],
});
const inventory: ProjectInventory = {
  projectId: 'project-a',
  complete: true,
  views: [],
  fields: [
    {
      id: 'priority-field',
      name: 'Priority',
      type: 'single_select',
      options: [
        { id: 'p1-id', name: 'P1' },
        { id: 'p2-id', name: 'P2' },
      ],
    },
    {
      id: 'readiness-field',
      name: 'Readiness',
      type: 'single_select',
      options: [
        { id: 'ready-id', name: 'Ready' },
        { id: 'blocked-id', name: 'Blocked' },
        { id: 'needs-input-id', name: 'Needs input' },
      ],
    },
    { id: 'note-field', name: 'Readiness Note', type: 'text', options: [] },
    {
      id: 'size-field',
      name: 'Size',
      type: 'single_select',
      options: [
        { id: 's-id', name: 'S' },
        { id: 'm-id', name: 'M' },
      ],
    },
  ],
};
const fields: ProjectTriageValuesInput['fields'] = [
  { name: 'Priority', type: 'single_select', options: ['P1', 'P2'] },
  { name: 'Readiness', type: 'single_select', options: ['Ready', 'Blocked', 'Needs input'] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: ['S', 'M'] },
];
const input: ProjectTriageValuesInput = {
  projectId: 'project-a',
  fields,
  bindings: [
    { projectId: 'project-a', issueKey: 'issue:scope', itemId: 'item-scope', approved: true },
  ],
};

describe('Project triage field values', () => {
  it('projects Ready, Blocked and Needs input using observed option IDs and exact non-Ready notes', () => {
    const triaged = buildTriagedPlan({
      hierarchy: {
        scopeIssue: { id: 'scope', title: 'Scope' },
        releases: [],
        candidates: [
          { id: 'a', title: 'A', level: 'epic', parent: 'scope' },
          { id: 'b', title: 'B', level: 'epic', parent: 'scope' },
        ],
      },
      triage: [
        { key: 'issue:scope', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
        {
          key: 'issue:a',
          priority: 'P2',
          readiness: 'Blocked',
          readinessNote: '  exact note  ',
          size: 'M',
          blockedBy: [],
        },
        {
          key: 'issue:b',
          priority: 'P1',
          readiness: 'Needs input',
          readinessNote: 'Need customer detail',
          size: 'S',
          blockedBy: [],
        },
      ],
      requirements: [],
      taskMappings: [],
      coverageTasks: [],
    });
    const bindings = ['issue:scope', 'issue:a', 'issue:b'].map((issueKey) => ({
      projectId: 'project-a',
      issueKey,
      itemId: `item-${issueKey}`,
      approved: true as const,
    }));
    const result = proposeProjectTriageValues({ ...input, bindings }, triaged, inventory);
    expect(result.unresolved).toEqual([]);
    expect(result.proposals.filter((proposal) => proposal.field === 'Readiness')).toEqual([
      {
        issueKey: 'issue:a',
        itemId: 'item-issue:a',
        field: 'Readiness',
        fieldId: 'readiness-field',
        value: 'blocked-id',
      },
      {
        issueKey: 'issue:b',
        itemId: 'item-issue:b',
        field: 'Readiness',
        fieldId: 'readiness-field',
        value: 'needs-input-id',
      },
      {
        issueKey: 'issue:scope',
        itemId: 'item-issue:scope',
        field: 'Readiness',
        fieldId: 'readiness-field',
        value: 'ready-id',
      },
    ]);
    expect(
      result.proposals.find(
        (proposal) => proposal.field === 'Readiness Note' && proposal.issueKey === 'issue:a',
      )?.value,
    ).toBe('  exact note  ');
    expect(
      result.proposals.some(
        (proposal) => proposal.field === 'Readiness Note' && proposal.issueKey === 'issue:scope',
      ),
    ).toBe(false);
  });

  it('leaves omitted notes alone, reports conflicting types and missing observed choices', () => {
    const changed: ProjectInventory = {
      ...inventory,
      fields: inventory.fields.map((field) =>
        field.name === 'Priority'
          ? { ...field, type: 'text', options: [] }
          : field.name === 'Size'
            ? { ...field, options: [{ id: 'm-id', name: 'M' }] }
            : field,
      ),
    };
    const result = proposeProjectTriageValues(input, plan, changed);
    expect(result.proposals.some((proposal) => proposal.field === 'Readiness Note')).toBe(true);
    expect(result.unresolved).toContainEqual({
      issueKey: 'issue:scope',
      itemId: 'item-scope',
      field: 'Priority',
      reason: 'conflicting_type',
      expectedType: 'single_select',
      actualType: 'text',
    });
    expect(result.unresolved).toContainEqual({
      issueKey: 'issue:scope',
      itemId: 'item-scope',
      field: 'Size',
      reason: 'missing_option',
      option: 'S',
    });
  });

  it('rejects missing, unapproved, cross-Project and duplicate item bindings', () => {
    for (const bindings of [
      [],
      [{ ...input.bindings[0]!, approved: false }],
      [{ ...input.bindings[0]!, projectId: 'project-b' }],
    ])
      expect(() => proposeProjectTriageValues({ ...input, bindings }, plan, inventory)).toThrow();
    const two = buildTriagedPlan({
      hierarchy: {
        scopeIssue: { id: 'scope', title: 'Scope' },
        releases: [],
        candidates: [{ id: 'a', title: 'A', level: 'epic', parent: 'scope' }],
      },
      triage: [
        { key: 'issue:scope', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
        { key: 'issue:a', priority: 'P2', readiness: 'Ready', size: 'M', blockedBy: [] },
      ],
      requirements: [],
      taskMappings: [],
      coverageTasks: [],
    });
    const sameOwner = ['issue:scope', 'issue:a'].map((issueKey) => ({
      projectId: 'project-a',
      issueKey,
      itemId: 'same-item',
      approved: true as const,
    }));
    expect(() =>
      proposeProjectTriageValues({ ...input, bindings: sameOwner }, two, inventory),
    ).toThrow(/duplicate/);
  });

  it('is stable when bindings are shuffled and when the same proposal is repeated', () => {
    const expected = proposeProjectTriageValues(input, plan, inventory);
    expect(proposeProjectTriageValues(input, plan, inventory)).toEqual(expected);
    const two = buildTriagedPlan({
      hierarchy: {
        scopeIssue: { id: 'scope', title: 'Scope' },
        releases: [],
        candidates: [{ id: 'a', title: 'A', level: 'epic', parent: 'scope' }],
      },
      triage: [
        { key: 'issue:scope', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
        {
          key: 'issue:a',
          priority: 'P2',
          readiness: 'Blocked',
          readinessNote: 'wait',
          size: 'M',
          blockedBy: [],
        },
      ],
      requirements: [],
      taskMappings: [],
      coverageTasks: [],
    });
    const bindings = ['issue:a', 'issue:scope'].map((issueKey) => ({
      projectId: 'project-a',
      issueKey,
      itemId: `item-${issueKey}`,
      approved: true as const,
    }));
    const sorted = proposeProjectTriageValues({ ...input, bindings }, two, inventory);
    expect(
      proposeProjectTriageValues({ ...input, bindings: [...bindings].reverse() }, two, inventory),
    ).toEqual(sorted);
  });
});
