# Workflow diagnostics follow the controlled draft

The workflow editor binds validation output and its preview to the exact `source`
string supplied by its controlled parent. Any parent replacement invalidates the
current preview, diagnostics, message and pending state in a layout effect. This
also applies when the parent changes the draft and later switches back to an earlier
string: each committed source transition is a new draft context.

Textarea edits keep the same invalidation behavior. Replacing a draft aborts the
active request and increments the generation before paint, so a response that
arrives later cannot restore a model availability reason, a success result or a
preview belonging to an earlier document. Explicit validation parses and submits
the current source and displays only that response's diagnostic paths.

Malformed replacement text clears prior output immediately. Validation then shows
the existing JSON size and syntax message without sending a request. Session
rechecks, cancellation and response generation checks remain in force.
