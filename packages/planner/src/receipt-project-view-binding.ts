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

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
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
    !validText(input.expectedProjectId) ||
    !validText(input.approvedFirstViewName) ||
    !input.approvedBinding ||
    !sameBinding(input.binding, input.approvedBinding)
  )
    throw new Error('approved receipt binding mismatch');

  const { inventory } = input;
  if (
    !inventory ||
    inventory.complete !== true ||
    inventory.projectId !== input.expectedProjectId ||
    !Array.isArray(inventory.views)
  )
    throw new Error('incomplete or mismatched Project inventory');

  const matchingViews = inventory.views.filter(
    (view) => view?.name === input.approvedFirstViewName,
  );
  if (matchingViews.length !== 1 || !validText(matchingViews[0]?.id))
    throw new Error('approved first view is absent or ambiguous');
  const viewId = matchingViews[0]!.id;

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
