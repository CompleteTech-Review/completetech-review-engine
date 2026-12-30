# Security intensive offline acceptance corpus

The worker corpus in `apps/worker/test/fixtures/security-intensive-corpus.json` uses invented report summaries against the pinned graph in `workflow-security-intensive-v1.json`. The focused test drives `dispatchWorkflowNode` and `createScannerSpecialistHandlers`; it performs no source scan, provider call, workflow activation, or evidence-level change.

Cases cover both scanner completion orders, empty findings from successfully completed scanners, unavailable CodeQL evidence, repeated delivery of the completed deep node, and resuming deep after both scanner completions have been recorded. Assertions check that the deep specialist receives both expected scanner outputs once, the verifier receives the deep predecessor output with the pinned head, and missing required scanner work prevents deep, verifier, and finish.

This establishes local dispatch sequencing and binding behavior for the synthetic summaries only. It does not establish scanner or provider quality, production execution, or the owner's decision to activate the preset.
