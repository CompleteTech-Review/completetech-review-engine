import type { ProjectInventory } from './project-additions.js';
import {
  renderReceiptNumberReadbackComment,
  type ReceiptNumberReadbackInput,
} from './receipt-number-readback.js';
import type { ReceiptBinding } from './partial-write-receipt.js';

type ProjectUrlObservation = Readonly<{
  binding: ReceiptBinding;
  projectId: string;
  url: string;
}>;
type FirstViewUrlObservation = Readonly<{
  binding: ReceiptBinding;
  projectId: string;
  viewName: string;
  viewId: string;
  url: string;
}>;
type ReceiptProjectViewBindingInput = Omit<
  ReceiptNumberReadbackInput,
  'projectUrl' | 'firstViewUrl'
> &
  Readonly<{
    expectedProjectId: string;
    approvedFirstViewName: string;
    inventory: ProjectInventory;
    projectReadbacks: readonly ProjectUrlObservation[];
    firstViewReadbacks: readonly FirstViewUrlObservation[];
  }>;

function sameBinding(a: ReceiptBinding | undefined, b: ReceiptBinding): boolean {
  return Boolean(
    a &&
    a.repository === b.repository &&
    a.session === b.session &&
    a.version === b.version &&
    a.digest === b.digest,
  );
}

function valid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function list(value: unknown, max: number): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > max || Array.from(value).some((v) => v === undefined))
    throw new Error('invalid or oversized list');
}

function oneUrl(values: readonly string[], message: string): string {
  if (!values.length || values.some((value) => !validText(value)) || new Set(values).size !== 1)
    throw new Error(message);
  return values[0]!;
}

/** Bind trusted URL readbacks to the approved Project and exact first view before rendering. */
export function renderReceiptProjectViewBindingComment(
  input: ReceiptProjectViewBindingInput,
): string {
  if (
    !input ||
    !valid(input.expectedProjectId) ||
    !valid(input.approvedFirstViewName) ||
    !input.approvedBinding ||
    !sameBinding(input.binding, input.approvedBinding)
  )
    throw new Error('approved receipt binding mismatch');

  const { inventory } = input;
  if (!inventory || inventory.complete !== true || inventory.projectId !== input.expectedProjectId)
    throw new Error('incomplete or mismatched Project inventory');

  list(inventory.fields, 500);
  list(inventory.views, 500);

  const ids = new Set<string>([inventory.projectId]);
  const addId = (id: unknown) => {
    if (!valid(id) || ids.has(id)) throw new Error('invalid or duplicate inventory ID');
    ids.add(id);
  };
  const observedFields = new Set<string>();
  for (const field of inventory.fields) {
    if (!field || !valid(field.name) || !valid(field.type) || observedFields.has(field.name))
      throw new Error('invalid or duplicate inventory field');
    addId(field.id);
    list(field.options, 500);
    const optionNames = new Set<string>();
    for (const option of field.options) {
      if (!option || !valid(option.name) || optionNames.has(option.name))
        throw new Error('invalid or duplicate inventory option');
      addId(option.id);
      optionNames.add(option.name);
    }
    observedFields.add(field.name);
  }
  const views = new Map<string, string>();
  for (const view of inventory.views) {
    if (!view || !valid(view.name) || views.has(view.name))
      throw new Error('invalid or duplicate inventory view');
    addId(view.id);
    views.set(view.name, view.id);
  }

  const viewId = views.get(input.approvedFirstViewName);
  if (!viewId) throw new Error('approved first view is absent or ambiguous');

  if (!Array.isArray(input.projectReadbacks) || !input.projectReadbacks.length)
    throw new Error('missing Project URL readback');
  for (const observation of input.projectReadbacks) {
    if (!observation || !sameBinding(observation.binding, input.approvedBinding))
      throw new Error('Project URL readback binding mismatch');
    if (observation.projectId !== input.expectedProjectId)
      throw new Error('Project URL readback Project mismatch');
  }
  const projectUrl = oneUrl(
    input.projectReadbacks.map(({ url }) => url),
    'conflicting Project URL readbacks',
  );

  if (!Array.isArray(input.firstViewReadbacks) || !input.firstViewReadbacks.length)
    throw new Error('missing first view URL readback');
  for (const observation of input.firstViewReadbacks) {
    if (!observation || !sameBinding(observation.binding, input.approvedBinding))
      throw new Error('first view URL readback binding mismatch');
    if (
      observation.projectId !== input.expectedProjectId ||
      observation.viewName !== input.approvedFirstViewName ||
      observation.viewId !== viewId
    )
      throw new Error('first view URL readback identity mismatch');
  }
  const firstViewUrl = oneUrl(
    input.firstViewReadbacks.map(({ url }) => url),
    'conflicting first view URL readbacks',
  );

  const {
    expectedProjectId: _expectedProjectId,
    approvedFirstViewName: _approvedFirstViewName,
    inventory: _inventory,
    projectReadbacks: _projectReadbacks,
    firstViewReadbacks: _firstViewReadbacks,
    ...receiptInput
  } = input;
  return renderReceiptNumberReadbackComment({ ...receiptInput, projectUrl, firstViewUrl });
}
