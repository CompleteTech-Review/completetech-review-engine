# Workflow turn base isolation

`buildWorkflowTurnContext` checks the shared PR context bytes, digest and run
binding before composing a turn. The encoded base is treated as an envelope with
two supported shapes: the minimal `formatVersion` plus `binding` fixture, and the
full `buildSharedPrContext` payload (`binding`, `captureContentHash`, `diff`,
`headFiles` and `auxiliary`). Both shapes reject undeclared keys at the envelope
and binding levels, including `transcript`, `prior` and `findings` channels. The
full payload's diff, file records and auxiliary sections remain opaque to this
boundary, so ordinary diff and requirements text is preserved.

Turn history enters only through mode-specific inputs. Fresh mode carries no
history. Continued mode requires the supplied transcript to match the sole
declared predecessor and pinned provider, model and revision. Findings-only mode
accepts structured findings through its declared `findings.records` field and
does not carry a transcript. All modes verify that the base binding agrees with
the requested tenant, run and head.

These checks enforce payload shape and consistency; they do not authenticate the
caller, authorize context sources or prove provenance for a supplied transcript
or finding. Callers remain responsible for those decisions before invoking the
builder. Artifact formats and provider integration are unchanged.
