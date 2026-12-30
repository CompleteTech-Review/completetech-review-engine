import { planObjectDiff, type ApprovedObject, type DiffEntry } from './plan-object-diff.js';
import { planProjectAdditions, type ExpectedField } from './project-additions.js';
import { readProjectInventory, type ProjectInventorySource } from './project-inventory-reader.js';
import {
  readRepositoryInventory,
  type RepositoryInventorySource,
} from './repository-inventory-reader.js';

type PreviewInput = Readonly<{
  repository: string;
  projectId: string;
  draftRevision: string;
  approvedObjects: readonly ApprovedObject[];
  projectPlan: Readonly<{
    projectId: string;
    fields: readonly ExpectedField[];
    milestone: string;
    release: string;
    specialists: readonly string[];
  }>;
}>;

type Sources = Readonly<{
  repository: RepositoryInventorySource;
  project: ProjectInventorySource;
  maxPages?: number;
  signal?: AbortSignal;
}>;

function validBinding(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function countRepository(entries: readonly DiffEntry[]) {
  return {
    create: entries.filter((entry) => entry.action === 'create').length,
    update: entries.filter((entry) => entry.action === 'update').length,
    noOp: entries.filter((entry) => entry.action === 'no_op').length,
  };
}

/** Builds an offline proposal from fresh local inventory sources; performs no writes. */
export async function previewPlannerInventory(input: PreviewInput, sources: Sources) {
  if (
    !input ||
    !sources ||
    !validBinding(input.repository) ||
    !validBinding(input.projectId) ||
    !validBinding(input.draftRevision) ||
    input.projectPlan?.projectId !== input.projectId
  )
    throw new Error('invalid preview binding');

  const [repositoryInventory, projectInventory] = await Promise.all([
    readRepositoryInventory(sources.repository, input.repository, {
      ...(sources.maxPages === undefined ? {} : { maxPages: sources.maxPages }),
      ...(sources.signal === undefined ? {} : { signal: sources.signal }),
    }),
    readProjectInventory(sources.project, input.projectId, {
      ...(sources.maxPages === undefined ? {} : { maxPages: sources.maxPages }),
      ...(sources.signal === undefined ? {} : { signal: sources.signal }),
    }),
  ]);
  if (repositoryInventory.repository !== input.repository)
    throw new Error('repository identity changed during preview');
  if (projectInventory.projectId !== input.projectId)
    throw new Error('Project identity changed during preview');

  const repositoryDiff = planObjectDiff(
    input.repository,
    input.approvedObjects,
    repositoryInventory,
  );
  const projectProposal = planProjectAdditions(input.projectPlan, projectInventory);
  const createFields = projectProposal.operations.filter(
    (operation) => operation.kind === 'create_field',
  );
  const createOptions = projectProposal.operations.filter(
    (operation) => operation.kind === 'create_option',
  );
  const createViews = projectProposal.operations.filter(
    (operation) => operation.kind === 'create_view',
  );
  const preservedViews = Object.keys(projectProposal.views).length;

  return {
    binding: {
      repository: input.repository,
      projectId: input.projectId,
      draftRevision: input.draftRevision,
    },
    repository: {
      counts: countRepository(repositoryDiff),
      diff: repositoryDiff,
      issueTypes: repositoryInventory.issueTypes,
    },
    project: {
      fields: {
        create: createFields.length,
        option: createOptions.length,
        conflict: Object.values(projectProposal.fields).filter(
          (field) => field.status === 'conflict',
        ).length,
      },
      views: { create: createViews.length, preserved: preservedViews },
      proposal: projectProposal,
    },
    status: 'proposal' as const,
  };
}
