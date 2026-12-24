import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = process.env['CTR_PLANNER_DATABASE_TESTS'] === '1';

describe.skipIf(!enabled)('actual planner store and owned GitHub HTTP protocol', () => {
  it('confirms durable receipts, replay and authority failures through real services', async () => {
    const loader = fileURLToPath(
      new URL('../../db/node_modules/tsx/dist/loader.mjs', import.meta.url),
    );
    const run = promisify(execFile);
    const script = fileURLToPath(new URL('./support/planner-service-owned.mjs', import.meta.url));
    const result = await run(process.execPath, ['--import', loader, script], {
      env: process.env,
      timeout: 150_000,
      maxBuffer: 64 * 1024,
    });
    expect(JSON.parse(result.stdout)).toEqual({
      passed: [
        'registration_edit-before-seal',
        'registration_seal-before-ignore',
        'registration_seal-before-command',
        'interview_registration_answers_denial_replay',
        'verified_receipt_and_replay',
        'lost_response_reconciliation',
        'uncertain_absent_marker',
        'uncertain_duplicate_marker',
        'uncertain_conflicting_marker',
        'rate_limit_deferred_without_remote_retry',
        'edited_comment_rate_race_and_independent_retry',
        'newer_denied_supersedes_old_command',
        'newer_unavailable_supersedes_old_command',
        'acquired_old_allow_fenced_by_denied',
        'acquired_old_allow_fenced_by_unavailable',
        'edited_ignored_invalidates_old',
        'edited_sender_mismatch_invalidates_old',
        'current_permission_denial',
        'stale_preview_denial',
        'wrong_tenant_and_unknown_reference',
        'wrong_app_namespace',
        'suspended_installation',
        'real_http_cancellation',
      ],
      liveGitHub: false,
      realPostgres: true,
      realHttp: true,
    });

    // The planner operator job expects a single test result for the owned fixtures.
    const draftApprovalScript = fileURLToPath(
      new URL('./support/planner-draft-approval-owned.mjs', import.meta.url),
    );
    const draftApproval = await run(process.execPath, ['--import', loader, draftApprovalScript], {
      env: process.env,
      timeout: 75_000,
      maxBuffer: 64 * 1024,
    });
    expect(JSON.parse(draftApproval.stdout)).toEqual({
      verifiedDrafts: 2,
      liveGitHub: false,
      realPostgres: true,
    });
  }, 235_000);
});
