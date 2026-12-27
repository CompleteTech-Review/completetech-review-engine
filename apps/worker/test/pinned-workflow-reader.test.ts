import {
  readPinnedWorkflow,
  type PinnedWorkflow,
  type PinnedWorkflowSelection,
  type TenantDatabase,
} from '@ctr/db';
import { expect, expectTypeOf, it } from 'vitest';

it('exposes the pinned workflow reader and its contract through @ctr/db', () => {
  expect(readPinnedWorkflow).toBeTypeOf('function');
  expectTypeOf(readPinnedWorkflow).toEqualTypeOf<
    (database: TenantDatabase, selection: PinnedWorkflowSelection) => Promise<PinnedWorkflow>
  >();
});
