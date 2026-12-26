# Install the planner issue form

<!-- ctr-key: CTR-E19-F01-T01 -->

The planner CLI can prepare a “Scope a project” form for a repository that
uses GitHub Issues. The form asks what to build, who will use it and what the
team has already decided. All three answers are required. The
[form definition](../examples/scope-a-project.issue-form.yml) includes example
placeholders so an unanswered question stays empty.

## Prepare and review the change

Use a trusted local build of the engine and a separate, trusted checkout of
the destination repository on a clean topic branch. Confirm you have permission
to propose a change there. The setup command needs no App key, tenant
configuration or database. It writes a new-file patch to standard output.
You choose where to apply it.

From the engine root with workspace dependencies installed, set
`DESTINATION` to the absolute path of the destination checkout and run the
following in Bash.

```sh
(
  set -eu
  : "${DESTINATION:?Set DESTINATION to the repository root}"
  test "$(git -C "$DESTINATION" rev-parse --show-toplevel)" = "$DESTINATION"
  test -z "$(git -C "$DESTINATION" status --porcelain)"
  pnpm --filter @ctr/planner... -r build
  patch=$(mktemp)
  trap 'rm -f "$patch"' EXIT
  node packages/planner/dist/cli.js setup issue-form >"$patch"
  git -C "$DESTINATION" apply --stat "$patch"
  git -C "$DESTINATION" apply --check "$patch"
  git -C "$DESTINATION" apply "$patch"
  cmp docs/examples/scope-a-project.issue-form.yml \
    "$DESTINATION/.github/ISSUE_TEMPLATE/scope-a-project.yml"
  git -C "$DESTINATION" status --short --untracked-files=all
)
```

Expect one new file at `.github/ISSUE_TEMPLATE/scope-a-project.yml`.
If the path already exists, stop and compare the existing form with the
definition. Resolve differences in a separate review. If the status output
does not show the new file, check ignore rules before proceeding.
Keep the default Git path checks enabled.

Read the new file and submit it through the destination repository’s normal
review process. After merge to the default branch, open **New issue** and
check that **Scope a project** offers the three required questions. You can
close the preview without submitting an issue.

## Boundaries and rollback

Until publication, discard only the file you just added if you decide to
cancel. After merge, revert the form change through review. Existing issues
remain in place. The CLI does not stage, commit, push or modify App permissions.
Form installation alone cannot start a planner session, authorize a write
or post a comment. See the
[planner comment runtime](../architecture/planner-comment-runtime.md) for
the separate dry-run workflow. Hosted App setup, customer deployment and
security sign-off remain open.

## Acceptance evidence

The form already asks the three required scope questions. The local form check
in `scripts/tests/test_scope_issue_form.py` verifies their labels, required
answers and example-only placeholders. `packages/planner/test/setup-form.test.ts`
checks that the setup command emits the documented form as a new-file patch,
rejects unsupported arguments and preserves existing or symlinked targets.
It also checks separate output for successful and rejected in-process calls. These checks
cover the offline CLI setup path; they do not establish installation through a
hosted planner App. The planner team must deliver that flow and obtain the
security review before the remaining installation criterion can be accepted.
