# Workflow builder and editor round trip

`WorkflowBuilder` remains an offline draft surface and is not mounted in the production
dashboard. Its editor integration is exercised in jsdom by mounting the actual
`WorkflowEditor` inside the builder with a controlled JSON draft.

The round trip test checks the submitted body at `/workflow-versions/validate` after
both the move buttons and drag and drop reorder nodes. It verifies that node IDs,
types, configuration, dependency edges, and top level document fields are carried
through with the displayed order. Local session and validation responses are stubbed;
no live endpoint or policy decision is implied by this test.

The same test covers malformed JSON followed by repair, and a validation request that
finishes after its draft has been moved. The editor is remounted for the moved draft,
so diagnostics from the earlier request cannot replace the current draft's result.
A changed local session is also rejected and its diagnostics are not displayed.
