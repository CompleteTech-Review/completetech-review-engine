# Internal workflow turn context

`buildWorkflowTurnContext` is a pure internal composition boundary. Its caller must
first authorize the run, admit and consume the shared PR context, resolve the pinned
workflow and model, and explicitly supply trusted prior material. Hash and binding
checks detect inconsistent inputs; they do not establish authority or prove that a
supplied transcript or finding was produced by the claimed predecessor. The builder
makes no provider calls, storage writes, graph decisions or counterevidence searches.

The builder verifies the base artifact's domain, UTF-8 byte count, SHA-256 digest,
and tenant, run and head against the supplied binding. Fresh mode accepts no prior
material. Continued mode requires exactly one declared dependency, a distinct
predecessor ID matching the supplied transcript, the same tenant, run and head,
and the same provider, model and revision. Findings-only mode accepts only strict
core finding records for the bound head, with a matching tenant and run on the
supplied collection; transcripts and unknown fields are rejected. Callers must
ensure finding bodies contain only material authorized for the recipient.

The result is a detached immutable string prefixed `ctr-workflow-turn-context-v1`.
Its JSON payload carries the base encoded string and only the material permitted
for the selected mode. The explicitly supplied budget counts all UTF-8 bytes of
the prefix and JSON, including escaping; overflow fails without truncation. The
maximum accepted budget is 8 MiB. Independent calls keep no shared state. The
caller must choose separate inputs for independent branches and validate the pinned
workflow before invoking the builder.

This component does not implement parallel scheduling, adversarial counterevidence,
persistence, provider integration or an executable workflow interpreter. The
original specification remains unavailable as described in the workflow document
contract; no owner or live acceptance is implied.
