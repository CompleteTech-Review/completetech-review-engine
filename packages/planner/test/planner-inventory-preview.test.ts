import { describe, expect, it } from 'vitest';
import { previewPlannerInventory } from '../src/planner-inventory-preview.js';
import type { ExpectedField } from '../src/project-additions.js';
import type { ProjectInventorySource } from '../src/project-inventory-reader.js';
import type { RepositoryInventorySource } from '../src/repository-inventory-reader.js';

const fields: ExpectedField[] = [
  { name: 'Level', type: 'single_select', options: [] },
  { name: 'Component', type: 'single_select', options: [] },
  { name: 'Priority', type: 'single_select', options: [] },
  { name: 'Readiness', type: 'single_select', options: [] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: [] },
  { name: 'Release', type: 'single_select', options: ['M1'] },
  { name: 'Specialists', type: 'multi_select', options: ['Security', 'QA'] },
];

function sources(revision = 'draft-r1') {
  let labelPages = 0;
  const repository: RepositoryInventorySource = {
    async readLabels(repo, after) {
      labelPages += 1;
      return after === null
        ? { repository: repo, nodes: [], hasNextPage: true, endCursor: 'labels-2' }
        : {
            repository: repo,
            nodes: [{ key: 'label:existing', digest: 'same', id: 'label-id' }],
            hasNextPage: false,
            endCursor: null,
          };
    },
    async readIssues(repo) {
      return { repository: repo, nodes: [], hasNextPage: false, endCursor: null };
    },
    async readMilestones(repo) {
      return { repository: repo, nodes: [], hasNextPage: false, endCursor: null };
    },
    async readIssueTypes(repo) {
      return {
        repository: repo,
        nodes: [{ id: `type-${revision}`, name: 'Task' }],
        hasNextPage: false,
        endCursor: null,
      };
    },
  };
  const project: ProjectInventorySource = {
    async readProject(projectId) {
      return { id: projectId };
    },
    async readFields(projectId) {
      return {
        projectId,
        nodes: [{ id: `specialists-${revision}`, name: 'Specialists', type: 'multi_select' }],
        hasNextPage: false,
        endCursor: null,
      };
    },
    async readOptions(projectId, fieldId, after) {
      return {
        projectId,
        fieldId,
        nodes: after
          ? [{ id: `legacy-${revision}`, name: 'Legacy' }]
          : [{ id: `qa-${revision}`, name: 'QA' }],
        hasNextPage: after === null,
        endCursor: after === null ? 'options-2' : null,
      };
    },
    async readViews(projectId) {
      return {
        projectId,
        nodes: [{ id: `view-${revision}`, name: 'Hierarchy', settings: { layout: 'customer' } }],
        hasNextPage: false,
        endCursor: null,
      };
    },
  };
  return { repository, project, labelPages: () => labelPages };
}

const input = (draftRevision: string) => ({
  repository: 'owner/repo',
  projectId: 'project-1',
  draftRevision,
  approvedObjects: [
    { key: 'label:existing', digest: 'same' },
    { key: 'issue:new', digest: 'issue-v1' },
  ] as const,
  projectPlan: {
    projectId: 'project-1',
    fields,
    milestone: 'M1',
    release: 'M1',
    specialists: ['Security', 'QA'],
  },
});

describe('private planner inventory preview', () => {
  it('reads all pages and separates repository counts from Project proposals', async () => {
    const source = sources();
    const preview = await previewPlannerInventory(input('draft-r1'), source);
    expect(source.labelPages()).toBe(2);
    expect(preview.binding).toEqual({
      repository: 'owner/repo',
      projectId: 'project-1',
      draftRevision: 'draft-r1',
    });
    expect(preview.repository.counts).toEqual({ create: 1, update: 0, noOp: 1 });
    expect(preview.project.fields).toEqual({ create: 7, option: 1, conflict: 0 });
    expect(preview.project.views).toEqual({ create: 5, preserved: 1 });
    expect(preview.repository.issueTypes).toEqual([{ id: 'type-draft-r1', name: 'Task' }]);
    expect(preview.project.proposal.operations).toContainEqual({
      kind: 'create_option',
      fieldId: 'specialists-draft-r1',
      name: 'Security',
    });
    expect(preview.project.proposal.operations).not.toContainEqual({
      kind: 'create_view',
      name: 'Hierarchy',
    });
  });

  it('rebuilds the preview from refreshed inventory on a second call', async () => {
    const first = await previewPlannerInventory(input('draft-r1'), sources('old'));
    const second = await previewPlannerInventory(input('draft-r2'), sources('fresh'));
    expect(first.binding.draftRevision).toBe('draft-r1');
    expect(second.binding.draftRevision).toBe('draft-r2');
    expect(second.repository.issueTypes[0]?.id).toBe('type-fresh');
    expect(second.project.proposal.fields.Specialists).toMatchObject({ id: 'specialists-fresh' });
    expect(second.project.proposal.operations).toContainEqual({
      kind: 'create_option',
      fieldId: 'specialists-fresh',
      name: 'Security',
    });
  });

  it('rejects repository or Project identity mismatches and failed inventory streams', async () => {
    const wrongRepository = sources();
    const repository = {
      ...wrongRepository.repository,
      async readLabels() {
        throw new Error('label stream failed');
      },
    } satisfies RepositoryInventorySource;
    await expect(
      previewPlannerInventory(input('draft-r1'), { ...wrongRepository, repository }),
    ).rejects.toThrow('label stream failed');

    const wrongProject = sources();
    const project = {
      ...wrongProject.project,
      async readProject() {
        return { id: 'different-project' };
      },
    } satisfies ProjectInventorySource;
    await expect(
      previewPlannerInventory(input('draft-r1'), { ...wrongProject, project }),
    ).rejects.toThrow('Project identity changed');
  });
});
