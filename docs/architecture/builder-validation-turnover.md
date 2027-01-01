# Builder validation turnover (JSON)

`apps/web/test/builder-validation-turnover.test.tsx` exercises the unmounted
`WorkflowBuilder` component together with the real `WorkflowEditor` in the web
package's existing `jsdom` test environment.

## What this demonstrates for JSON

Using a stateful React harness and controlled `fetch` responses, the test
verifies three JSON behaviors during overlapping edits and validation:

1. **Stale response suppression across reorder and validation.** When a
   validation request is in flight for a well-formed JSON workflow and the user
   reorders nodes (by move button or drag and drop), the builder updates the
   draft and increments the editor `key` revision. The previous
   `WorkflowEditor` instance aborts its `AbortController` signal and clears its
   preview and diagnostics. When a new validation request runs for the reordered
   JSON and resolves before the old request finishes, only the current
   diagnostics and formatted preview remain visible.
2. **Submission parity with direct editor edits.** The JSON body and headers
   (`content-type`, `x-tenant-id`, `x-ctr-csrf`) submitted to
   `POST /workflow-versions/validate` after reordering in `WorkflowBuilder`
   match the submission produced when the same reordered JSON is entered
   directly into a standalone `WorkflowEditor`.
3. **Field preservation across invalid edits and recovery.** Node dependencies
   (`dependsOn`), model alias references (`model`), and nested `config` objects
   survive reordering, an intervening malformed JSON edit (during which the
   builder hides move controls and the editor refuses validation without sending
   a network request), and recovery back to valid JSON.

## What this does not establish

- `WorkflowBuilder` remains unmounted and is not exposed on the dashboard.
- No YAML editing or decoding is tested or added; the web package has no YAML
  decoder dependency.
- Validation responses are controlled test doubles representing incomplete
  diagnostics (`complete: false`). They do not prove live API behavior, tenant
  model availability approval, or policy enforcement.
- Preset readiness, release sequencing, and browser usability testing remain
  open and outside this test.
